use super::*;

pub(super) fn read(chunks: &[SavedChunk], start_ms: u64, end_ms: u64) -> Result<Vec<f32>> {
    if end_ms <= start_ms || end_ms - start_ms > 30_000 {
        return Err(anyhow!("invalid replay interval"));
    }
    for chunk in chunks {
        if chunk.sample_rate == 0 || chunk.sample_rate > i32::MAX as u32 || chunk.channels == 0 {
            return Err(anyhow!("invalid saved audio format"));
        }
        chunk
            .start_sample
            .checked_add(chunk.sample_count)
            .ok_or_else(|| anyhow!("saved audio sample range overflow"))?;
        if !matches!(chunk.source.as_str(), "microphone" | "system") {
            return Err(anyhow!("unknown saved audio source"));
        }
    }
    let output_start = u128::from(start_ms) * 16;
    let output_end = u128::from(end_ms) * 16;
    let mut mixed = vec![0.0; ((end_ms - start_ms) * 16) as usize];
    for name in ["microphone", "system"] {
        let track: Vec<_> = chunks.iter().filter(|chunk| chunk.source == name).collect();
        if track.is_empty() {
            return Err(anyhow!("saved audio source manifest is missing"));
        }
        let first_tick = track
            .iter()
            .map(|chunk| tick(chunk.start_sample, chunk.sample_rate))
            .min()
            .unwrap();
        let last_tick = track
            .iter()
            .map(|chunk| tick(chunk.start_sample + chunk.sample_count, chunk.sample_rate))
            .max()
            .unwrap();
        let mut covered: Vec<_> = (output_start..output_end)
            .map(|position| position < first_tick || position >= last_tick)
            .collect();
        let mut rates: Vec<_> = track.iter().map(|chunk| chunk.sample_rate).collect();
        rates.sort_unstable();
        rates.dedup();
        for rate in rates {
            // Six zero crossings are used by sherpa's filter. Include context
            // on both sides, then align to the shared input/output phase so a
            // nonintegral 44.1 kHz crop retains its original media position.
            let context = (u128::from(rate) * 7).div_ceil(16_000.min(rate) as u128);
            let period = u128::from(rate / gcd(rate, 16_000));
            let first = (output_start * u128::from(rate) / 16_000).saturating_sub(context) / period
                * period;
            let last = (output_end * u128::from(rate)).div_ceil(16_000) + context;
            let first =
                u64::try_from(first).map_err(|_| anyhow!("saved audio sample range overflow"))?;
            let last =
                u64::try_from(last).map_err(|_| anyhow!("saved audio sample range overflow"))?;
            let mut mono = vec![0.0; (last - first) as usize];
            for chunk in track.iter().filter(|chunk| chunk.sample_rate == rate) {
                let begin = first.max(chunk.start_sample);
                let end = last.min(chunk.start_sample + chunk.sample_count);
                if begin >= end {
                    continue;
                }
                let samples = read_saved_mono(chunk, begin, end)?;
                if samples.iter().any(|sample| !sample.is_finite()) {
                    return Err(anyhow!("non-finite saved audio"));
                }
                for (index, sample) in samples.into_iter().enumerate() {
                    mono[(begin - first) as usize + index] += sample;
                }
                let begin_tick = tick(chunk.start_sample, rate).max(output_start);
                let end_tick = tick(chunk.start_sample + chunk.sample_count, rate).min(output_end);
                for position in begin_tick..end_tick {
                    covered[(position - output_start) as usize] = true;
                }
            }
            let filter = sherpa_onnx::LinearResampler::create(rate as i32, 16_000)
                .ok_or_else(|| anyhow!("cannot create local audio resampler"))?;
            let samples = filter.resample(&mono, true);
            let first_output = u128::from(first) * 16_000 / u128::from(rate);
            let offset = (output_start - first_output) as usize;
            for (index, output) in mixed.iter_mut().enumerate() {
                let position = output_start + index as u128;
                if position >= first_tick && position < last_tick {
                    *output += samples[offset + index];
                }
            }
        }
        if covered.iter().any(|value| !value) {
            return Err(anyhow!("saved audio source has an uncovered interval"));
        }
    }
    for sample in &mut mixed {
        *sample = sample.clamp(-1.0, 1.0);
    }
    Ok(mixed)
}

fn tick(sample: u64, rate: u32) -> u128 {
    (u128::from(sample) * 16_000).div_ceil(u128::from(rate))
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path, rate: u32, start: u64, input: &[f32], index: usize) -> Vec<SavedChunk> {
        let path = root.join(format!("{rate}-{index}.wav"));
        let mut bytes = vec![0; 44];
        bytes[..4].copy_from_slice(b"RIFF");
        bytes[8..16].copy_from_slice(b"WAVEfmt ");
        bytes[20..22].copy_from_slice(&3_u16.to_le_bytes());
        bytes[22..24].copy_from_slice(&2_u16.to_le_bytes());
        bytes[24..28].copy_from_slice(&rate.to_le_bytes());
        bytes[36..40].copy_from_slice(b"data");
        bytes[40..44].copy_from_slice(&(input.len() as u32 * 8).to_le_bytes());
        for sample in input {
            bytes.extend_from_slice(&sample.to_le_bytes());
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        std::fs::write(&path, bytes).unwrap();
        ["microphone", "system"]
            .into_iter()
            .map(|source| SavedChunk {
                path: path.clone(),
                source: source.into(),
                start_sample: start,
                sample_count: input.len() as u64,
                sample_rate: rate,
                channels: 2,
            })
            .collect()
    }

    #[test]
    fn sliced_replay_matches_whole_filter_across_saved_chunk_boundaries() {
        let root = tempfile::tempdir().unwrap();
        for rate in [44_100, 48_000] {
            let input: Vec<f32> = (0..rate)
                .map(|index| (index as f32 * 0.17).sin() * 0.2)
                .collect();
            let boundary = 25_137;
            let mut chunks = fixture(root.path(), rate, 0, &input[..boundary], 0);
            chunks.extend(fixture(
                root.path(),
                rate,
                boundary as u64,
                &input[boundary..],
                1,
            ));
            let filter = sherpa_onnx::LinearResampler::create(rate as i32, 16_000).unwrap();
            let whole = filter.resample(&input, true);
            for (start, end) in [(0, 30), (567, 601), (570, 571), (970, 1000)] {
                let actual = read_local_mix(&chunks, start, end).unwrap();
                assert_eq!(actual.len(), ((end - start) * 16) as usize);
                assert!(
                    actual
                        .iter()
                        .zip(&whole[(start * 16) as usize..(end * 16) as usize])
                        .all(|(a, b)| (a - 2.0 * b).abs() < 1e-5),
                    "{rate} Hz at {start} ms"
                );
            }
        }
    }

    #[test]
    fn replay_attenuates_high_frequency_aliases() {
        let root = tempfile::tempdir().unwrap();
        for rate in [44_100, 48_000] {
            let input: Vec<f32> = (0..rate)
                .map(|index| {
                    (index as f64 * std::f64::consts::TAU * 12_000.0 / f64::from(rate)).sin() as f32
                        * 0.2
                })
                .collect();
            let chunks = fixture(root.path(), rate, 0, &input, 0);
            let local = read_local_mix(&chunks, 100, 900).unwrap();
            let cloud = read_mix(&chunks, 100, 900).unwrap();
            let power = |samples: &[f32]| {
                samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32
            };
            assert!(power(&local) < power(&cloud) * 0.01);
        }
    }

    #[test]
    fn replay_preserves_exterior_silence_and_rejects_gaps_and_bad_wav() {
        let root = tempfile::tempdir().unwrap();
        let chunks = fixture(root.path(), 44_100, 4_411, &[0.1; 4_410], 0);
        let actual = read_local_mix(&chunks, 0, 300).unwrap();
        assert!(actual[..1601].iter().all(|sample| *sample == 0.0));
        assert!(actual[3201..].iter().all(|sample| *sample == 0.0));
        assert!(actual[1601..3201].iter().any(|sample| *sample > 0.1));
        assert!(read_local_mix(&chunks[..1], 0, 300).is_err());
        let mut gap = fixture(root.path(), 48_000, 0, &[0.1; 480], 1);
        gap.extend(fixture(root.path(), 48_000, 500, &[0.1; 480], 2));
        assert!(read_local_mix(&gap, 0, 20)
            .unwrap_err()
            .to_string()
            .contains("uncovered"));
        std::fs::OpenOptions::new()
            .write(true)
            .open(&chunks[0].path)
            .unwrap()
            .set_len(45)
            .unwrap();
        assert!(read_local_mix(&chunks, 100, 150).is_err());
    }
}
