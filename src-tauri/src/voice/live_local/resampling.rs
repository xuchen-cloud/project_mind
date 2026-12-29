use super::*;

pub(super) struct LocalResampling {
    filter: Option<sherpa_onnx::LinearResampler>,
    origin_ns: u64,
    input_frames: u64,
    output_position: u64,
}

impl LocalResampling {
    pub(super) fn new() -> Self {
        Self {
            filter: None,
            origin_ns: 0,
            input_frames: 0,
            output_position: 0,
        }
    }

    pub(super) fn push(
        &mut self,
        rate: u32,
        position_ns: u64,
        mono: &[f32],
    ) -> Result<(u64, Vec<f32>)> {
        if self.filter.is_none() {
            let rate = i32::try_from(rate).map_err(|_| anyhow!("invalid captured audio format"))?;
            self.filter = Some(
                sherpa_onnx::LinearResampler::create(rate, RATE as i32)
                    .ok_or_else(|| anyhow!("cannot create local audio resampler"))?,
            );
            self.origin_ns = position_ns;
            self.output_position = position_ns.saturating_mul(RATE) / 1_000_000_000;
        }
        let filter = self.filter.as_ref().unwrap();
        if filter.input_sample_rate() as u32 != rate {
            return Err(anyhow!("captured audio sample rate changed"));
        }
        // The filter withholds its right-hand context. Timestamp continuity must
        // therefore follow accepted source frames, never the emitted PCM count.
        let expected_ns = u128::from(self.origin_ns)
            + u128::from(self.input_frames) * 1_000_000_000 / u128::from(rate);
        let start = u128::from(position_ns) * u128::from(RATE) / 1_000_000_000;
        let expected = expected_ns * u128::from(RATE) / 1_000_000_000;
        if start > expected + 1 {
            return Err(anyhow!("recognition input has an audio gap"));
        }
        let skip = if expected > start + 1 {
            ((expected_ns - u128::from(position_ns)) * u128::from(rate))
                .div_ceil(1_000_000_000)
                .min(mono.len() as u128) as usize
        } else {
            0
        };
        let accepted = &mono[skip..];
        self.input_frames += accepted.len() as u64;
        let output = filter.resample(accepted, false);
        let position = self.output_position;
        self.output_position += output.len() as u64;
        Ok((position, output))
    }

    pub(super) fn finish(&mut self) -> (u64, Vec<f32>) {
        let position = self.output_position;
        let output = self
            .filter
            .take()
            .map(|filter| filter.resample(&[], true))
            .unwrap_or_default();
        self.output_position += output.len() as u64;
        (position, output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_stream_matches_whole_with_head_and_tail() {
        for rate in [44_100, 48_000] {
            let input: Vec<f32> = (0..rate + 137)
                .map(|i| (i as f32 * 0.13).sin() * 0.2)
                .collect();
            let mut whole = LocalResampling::new();
            let (_, mut expected) = whole.push(rate, 234_000_000, &input).unwrap();
            expected.extend(whole.finish().1);
            let mut stream = LocalResampling::new();
            let mut actual = Vec::new();
            let mut offset = 0;
            for chunk in input.chunks(137) {
                let ns = 234_000_000 + offset * 1_000_000_000 / u64::from(rate);
                let (start, output) = stream.push(rate, ns, chunk).unwrap();
                assert_eq!(start, 3744 + actual.len() as u64);
                actual.extend(output);
                offset += chunk.len() as u64;
            }
            actual.extend(stream.finish().1);
            assert_eq!(actual.len(), expected.len());
            assert!(actual
                .iter()
                .zip(expected)
                .all(|(a, b)| (a - b).abs() < 1e-5));
            assert!(
                (actual.len() as i64 - (input.len() as u64 * RATE / u64::from(rate)) as i64).abs()
                    <= 1
            );
            assert!(stream.finish().1.is_empty());
        }
    }

    #[test]
    fn gaps_use_input_clock_instead_of_filter_latency() {
        let mut stream = LocalResampling::new();
        stream.push(48_000, 0, &[0.1; 137]).unwrap();
        stream
            .push(48_000, 137 * 1_000_000_000 / 48_000, &[0.1; 137])
            .unwrap();
        assert!(stream.push(48_000, 20_000_000, &[0.1; 137]).is_err());
    }

    #[test]
    fn local_mixer_retains_media_positions_and_flushes_both_tracks() {
        use crate::voice::capture::SourceTimeline;
        for rate in [44_100, 48_000] {
            let input = vec![0.1; rate as usize + 137];
            // Begin partway through the first captured callback, as happens
            // when live recognition is enabled during an ongoing recording.
            let first = 3744;
            let mut mixer = Mixer::local_at(first + 40);
            let mut microphone =
                SourceTimeline::new(AudioSource::Microphone, 0, 0, rate, 2).unwrap();
            let mut system = SourceTimeline::new(AudioSource::System, 0, 0, rate, 2).unwrap();
            let mut actual = Vec::new();
            let mut next = first + 40;
            let mut offset = 0;
            for chunk in input.chunks(137) {
                let ns = 234_000_000 + offset * 1_000_000_000 / u64::from(rate);
                let stereo = chunk
                    .iter()
                    .flat_map(|sample| [*sample, *sample])
                    .collect::<Vec<_>>();
                for frame in [
                    microphone.stamp(ns, stereo.clone()).unwrap(),
                    system.stamp(ns, stereo).unwrap(),
                ] {
                    for (start, samples) in mixer.push(frame).unwrap() {
                        assert_eq!(start, next);
                        next += samples.len() as u64;
                        actual.extend(samples);
                    }
                }
                offset += chunk.len() as u64;
            }
            actual.extend(mixer.finish());
            let filter = sherpa_onnx::LinearResampler::create(rate as i32, RATE as i32).unwrap();
            let expected = filter.resample(&input, true);
            assert_eq!(actual.len(), expected.len() - 40);
            assert!(actual
                .iter()
                .zip(&expected[40..])
                .all(|(a, b)| (a - 2.0 * b).abs() < 1e-5));
            assert!(mixer.finish().is_empty());
        }
    }

    #[test]
    fn local_mixer_keeps_initial_silence_and_queue_limit() {
        use crate::voice::capture::SourceTimeline;
        let mut track = Track::new();
        track.local = Some(LocalResampling::new());
        let mut source = SourceTimeline::new(AudioSource::Microphone, 0, 0, 48_000, 1).unwrap();
        track
            .push(source.stamp(1_000_000, vec![0.1; 480]).unwrap())
            .unwrap();
        track.flush_local();
        assert_eq!(track.samples.len(), 176);
        assert!(track.samples.iter().take(16).all(|sample| *sample == 0.0));

        let mut mixer = Mixer::local_at(0);
        let mut source = SourceTimeline::new(AudioSource::Microphone, 0, 0, 48_000, 1).unwrap();
        assert!(mixer
            .push(source.stamp(4_000_000_000, vec![0.1; 480]).unwrap())
            .is_err());
    }
}
