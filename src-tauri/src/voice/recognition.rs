//! Local SenseVoice uses sherpa-onnx endpointing. Only the helper loads Silero.
//! The parent retains original PCM for padding and durable recovery positions.
use super::asr_process::Process;
use anyhow::{anyhow, ensure, Result};
use sherpa_onnx::{VadModelConfig, VoiceActivityDetector};
use std::collections::VecDeque;

mod level;
pub(crate) use level::{TrackLevels, HISTORY_MS};

#[derive(Debug)]
pub struct TranscriptSegment {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub language: Option<String>,
}
#[derive(Debug, PartialEq)]
pub struct UtteranceSegment {
    pub start_sample: u64,
    pub samples: Vec<f32>,
    pub forced_split: bool,
}

impl UtteranceSegment {
    pub fn end_sample(&self) -> u64 {
        self.start_sample + self.samples.len() as u64
    }
}

const MODEL: &[u8] = include_bytes!("../../resources/silero/silero_vad.onnx");
const RATE: u64 = 16_000;
const MAX_CONTINUOUS: u64 = RATE * 12;
const LOOKBACK: u64 = RATE * 8 / 10;
const PADDING: u64 = RATE / 4;
const OVERLAP: u64 = RATE * 350 / 1000;

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct Detection {
    active: bool,
    // Relative to the first input sample of this detector.
    segment: Option<(u64, u64)>,
    forced: bool,
}

pub(super) struct Silero {
    detector: VoiceActivityDetector,
    seen: u64,
    active_since: Option<u64>,
}

impl Silero {
    pub(super) fn new() -> Result<Self> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("silero_vad.onnx");
        std::fs::write(&path, MODEL)?;
        let mut config = VadModelConfig::default();
        config.sample_rate = RATE as i32;
        config.num_threads = 1;
        config.silero_vad.model = Some(
            path.to_str()
                .ok_or_else(|| anyhow!("invalid Silero path"))?
                .into(),
        );
        config.silero_vad.threshold = 0.5;
        config.silero_vad.min_silence_duration = 0.8;
        config.silero_vad.min_speech_duration = 0.25;
        config.silero_vad.window_size = 512;
        config.silero_vad.max_speech_duration = 10.;
        let detector = VoiceActivityDetector::create(&config, 20.)
            .ok_or_else(|| anyhow!("Silero VAD failed to load"))?;
        Ok(Self {
            detector,
            seen: 0,
            active_since: None,
        })
    }

    pub(super) fn detect(&mut self, bytes: &[u8]) -> Result<Detection> {
        let eof = bytes == [0];
        let mut forced = false;
        if eof {
            // Let the normal 800 ms endpoint settle at stop, just as it would
            // between sentences. Only the detector sees zero extension. The
            // emitted interval is clipped to actual input below.
            for _ in 0..28 {
                self.detector.accept_waveform(&[0.; 512]);
                if !self.detector.is_empty() {
                    break;
                }
            }
            self.detector.flush();
        } else {
            ensure!(
                !bytes.is_empty() && bytes.len() <= 480 * 4 && bytes.len() % 4 == 0,
                "invalid Silero frame"
            );
            let pcm = bytes
                .chunks_exact(4)
                .map(|s| f32::from_le_bytes(s.try_into().unwrap()))
                .collect::<Vec<_>>();
            ensure!(pcm.iter().all(|v| v.is_finite()), "non-finite Silero input");
            self.seen += pcm.len() as u64;
            self.detector.accept_waveform(&pcm);
            if self.detector.detected() {
                let start = *self.active_since.get_or_insert(self.seen);
                // sherpa's max_speech_duration changes thresholds, not a hard cap.
                if self.seen - start >= MAX_CONTINUOUS {
                    self.detector.flush();
                    forced = true;
                }
            }
        }
        let active = self.detector.detected();
        if !active {
            self.active_since = None;
        }
        let segment = if !self.detector.is_empty() {
            let speech = self
                .detector
                .front()
                .ok_or_else(|| anyhow!("missing Silero segment"))?;
            let start = u64::try_from(speech.start())?;
            let end = if forced {
                self.seen
            } else {
                (start + speech.samples().len() as u64).min(self.seen)
            };
            self.detector.pop();
            if forced {
                // Flush alone leaves Silero triggered. A short pause immediately
                // after the cut could then produce an end before the new start.
                self.detector.reset();
                self.seen = 0;
            }
            ensure!(
                self.detector.is_empty() && end > start,
                "invalid Silero boundary"
            );
            Some((start, end))
        } else {
            None
        };
        Ok(Detection {
            active,
            segment,
            forced,
        })
    }
}

pub(super) fn mix(pair: &[f32; 2]) -> f32 {
    (pair[0] + pair[1]).clamp(-1., 1.)
}

pub(crate) struct LocalSegmenter {
    process: Process,
    runtime: tokio::runtime::Runtime,
    origin: Option<u64>,
    end: u64,
    buffered: VecDeque<[f32; 2]>,
    continuation: Option<u64>,
    pub(super) levels: TrackLevels,
}

impl LocalSegmenter {
    pub fn new() -> Result<Self> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let process = runtime.block_on(Process::start_vad())?;
        Ok(Self {
            process,
            runtime,
            origin: None,
            end: 0,
            buffered: VecDeque::new(),
            continuation: None,
            levels: TrackLevels::default(),
        })
    }

    // Audio before this position has either been emitted or confirmed silent.
    pub fn resume_at(&self) -> u64 {
        self.end - self.buffered.len() as u64
    }

    #[cfg(test)]
    pub fn push(&mut self, start: u64, pcm: &[f32]) -> Result<Option<UtteranceSegment>> {
        self.push_tracks(start, &pcm.iter().map(|s| [*s, 0.]).collect::<Vec<_>>())
    }

    pub fn push_tracks(
        &mut self,
        start: u64,
        pcm: &[[f32; 2]],
    ) -> Result<Option<UtteranceSegment>> {
        ensure!(
            !pcm.is_empty() && pcm.len() <= 480,
            "invalid local ASR frame"
        );
        if self.origin.is_none() {
            self.origin = Some(start);
            self.end = start;
        }
        ensure!(self.end == start, "discontinuous local ASR audio");
        self.end = start
            .checked_add(pcm.len() as u64)
            .ok_or_else(|| anyhow!("ASR position overflow"))?;
        self.buffered.extend(pcm);
        self.update(&pcm.iter().map(mix).collect::<Vec<_>>())
    }

    pub fn flush(&mut self) -> Result<Option<UtteranceSegment>> {
        if self.origin.is_none() {
            return Ok(None);
        }
        self.update(&[])
    }

    fn update(&mut self, pcm: &[f32]) -> Result<Option<UtteranceSegment>> {
        let detection = self.runtime.block_on(self.process.detect(pcm))?;
        let base = self.resume_at();
        if let Some((start, end)) = detection.segment {
            let origin = self.origin.unwrap();
            let start = origin
                .checked_add(start)
                .ok_or_else(|| anyhow!("Silero start overflow"))?;
            let end = origin
                .checked_add(end)
                .ok_or_else(|| anyhow!("Silero end overflow"))?;
            ensure!(
                start < end && end <= self.end && end > base,
                "invalid Silero range"
            );
            let continued = self
                .continuation
                .take()
                .is_some_and(|cut| start <= cut + PADDING);
            let core_start = start.max(base);
            let core = &self.buffered.make_contiguous()
                [(core_start - base) as usize..(end - base) as usize];
            let accepted = self
                .levels
                .accept(core_start, end, core, detection.forced || continued);
            let start = if continued {
                base
            } else {
                start.saturating_sub(PADDING).max(base)
            };
            let end = if detection.forced {
                end
            } else {
                (end + PADDING).min(self.end)
            };
            // Advance coverage even for deliberately skipped speech. It must
            // not be decoded again when the saved audio is replayed.
            if !accepted {
                self.buffered.drain(..(end - base) as usize);
                return Ok(None);
            }
            let samples = self
                .buffered
                .range((start - base) as usize..(end - base) as usize)
                .map(mix)
                .collect();
            let keep = if detection.forced {
                self.origin = Some(end);
                self.continuation = Some(end);
                end.saturating_sub(OVERLAP).max(base)
            } else {
                end
            };
            self.buffered.drain(..(keep - base) as usize);
            return Ok(Some(UtteranceSegment {
                start_sample: start,
                samples,
                forced_split: detection.forced,
            }));
        }
        if !detection.active && self.buffered.len() > LOOKBACK as usize {
            let expired = self.buffered.len() - LOOKBACK as usize;
            let (front, back) = self.buffered.as_slices();
            self.levels
                .observe_silence(&front[..expired.min(front.len())]);
            self.levels
                .observe_silence(&back[..expired.saturating_sub(front.len())]);
            self.buffered.drain(..expired);
        }
        ensure!(
            self.buffered.len() <= (MAX_CONTINUOUS + 2 * RATE) as usize,
            "local VAD exceeded audio budget"
        );
        Ok(None)
    }
}

impl Drop for LocalSegmenter {
    fn drop(&mut self) {
        if let Err(error) = self.runtime.block_on(self.process.stop()) {
            eprintln!("Silero helper cleanup: {error:#}");
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn silence_does_not_advance_past_unconfirmed_audio_or_emit_text() {
        let mut vad = LocalSegmenter::new().unwrap();
        for i in 0..100 {
            assert!(vad.push(32000 + i * 480, &[0.; 480]).unwrap().is_none());
        }
        assert!(vad.resume_at() > 32000 && vad.resume_at() < 80000);
        assert!(vad.push(80001, &[0.; 480]).is_err());
        assert!(vad.flush().unwrap().is_none());
    }

    #[test]
    #[ignore = "requires official test_wavs/zh.wav under PROJECT_MIND_TEST_MODEL_DIR"]
    fn official_pause_boundaries_continuous_speech_and_stop_tail() {
        fn segment(pcm: &[f32]) -> Vec<UtteranceSegment> {
            let mut vad = LocalSegmenter::new().unwrap();
            let mut result = Vec::new();
            for (index, frame) in pcm.chunks(480).enumerate() {
                result.extend(vad.push(index as u64 * 480, frame).unwrap());
            }
            result.extend(vad.flush().unwrap());
            result
        }
        let source =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let wave =
            sherpa_onnx::Wave::read(source.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        assert_eq!(wave.sample_rate(), 16000);
        for (pause_ms, count) in [
            (0, 1),
            (200, 1),
            (400, 1),
            (500, 1),
            (600, 1),
            (800, 2),
            (1000, 2),
        ] {
            let mut pcm = wave.samples().to_vec();
            // Pause between 九点 and 至下午. All original speech is retained.
            pcm.splice(52000..52000, std::iter::repeat_n(0., 16 * pause_ms));
            let segments = segment(&pcm);
            assert_eq!(segments.len(), count, "extra pause {pause_ms} ms");
            assert!(segments
                .windows(2)
                .all(|s| s[0].end_sample() <= s[1].start_sample));
        }
        let continuous = wave.samples()[16000..40000].repeat(20);
        let segments = segment(&continuous);
        assert_eq!(segments.len(), 3);
        for pair in segments.windows(2) {
            assert!(pair[0].forced_split);
            assert_eq!(pair[0].end_sample() - pair[1].start_sample, OVERLAP);
        }
        for part in &segments {
            assert_eq!(
                part.samples,
                continuous[part.start_sample as usize..part.end_sample() as usize]
            );
        }
        let tail = segment(&wave.samples()[..73501]);
        assert_eq!(tail.last().unwrap().end_sample(), 73501);
    }

    #[test]
    #[ignore = "requires official test_wavs/zh.wav under PROJECT_MIND_TEST_MODEL_DIR"]
    fn official_adaptive_level_keeps_quiet_speakers_and_rejects_isolated_background() {
        let source =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let wave =
            sherpa_onnx::Wave::read(source.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        let phrase = wave.samples();
        let run = |gains: &[f32], gap: usize| {
            let mut vad = LocalSegmenter::new().unwrap();
            let mut pcm = Vec::new();
            for &gain in gains {
                if !pcm.is_empty() {
                    pcm.extend(std::iter::repeat_n(0., gap));
                }
                pcm.extend(phrase.iter().map(|x| x * gain));
            }
            let mut kept = Vec::new();
            for (i, frame) in pcm.chunks(480).enumerate() {
                kept.extend(vad.push(i as u64 * 480, frame).unwrap());
            }
            kept.extend(vad.flush().unwrap());
            kept.into_iter()
                .map(|s| {
                    assert_eq!(
                        s.samples,
                        pcm[s.start_sample as usize..s.end_sample() as usize]
                    );
                    s.start_sample as usize / (phrase.len() + gap)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(run(&[1., 0.01, 1., 0.01], 16000), [0, 2]);
        assert_eq!(run(&[0.01, 0.01, 1.], 16000), [0, 1, 2]);
        assert_eq!(run(&[1., 0.1, 0.05, 0.025], 16000), [0, 1, 2, 3]);
        assert_eq!(run(&[1., 0.01], 20 * 16000), [0, 1]);
    }

    #[test]
    fn model_bytes_are_the_pinned_release() {
        use sha2::{Digest, Sha256};
        assert_eq!(
            format!("{:x}", Sha256::digest(MODEL)),
            "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"
        );
    }
}
