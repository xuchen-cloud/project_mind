//! Compare complete, independent utterances, never gate individual PCM frames.
use super::RATE;

const FRAME: usize = 320; // 20 ms of mono 16 kHz audio
pub(crate) const HISTORY_MS: u64 = 15_000;

#[derive(Default, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub(crate) struct AdaptiveLevel {
    speech: Option<(u64, f32)>, // end sample and recent speech level in dBFS
    noise_db: Option<f32>,
}

fn db(samples: &[f32]) -> f32 {
    let power = samples.iter().map(|x| x * x).sum::<f32>() / samples.len() as f32;
    10. * power.max(1e-9).log10()
}

impl AdaptiveLevel {
    // Only PCM leaving the detector's silent lookback is eligible. Averaging in
    // dB limits the influence of an occasional loud click in a quiet room.
    pub(super) fn observe_silence(&mut self, pcm: &[f32]) {
        if pcm.is_empty() {
            return;
        }
        let level = db(pcm);
        let previous = self.noise_db.unwrap_or(level);
        let weight = (pcm.len() as f32 / RATE as f32).min(1.);
        self.noise_db = Some(previous + weight * (level - previous));
    }

    pub(super) fn accept(&mut self, start: u64, end: u64, core: &[f32], continuous: bool) -> bool {
        // The upper quartile is insensitive to pauses and isolated transients.
        // Measure only Silero's speech interval, excluding padding and overlap.
        let mut frames = core.chunks_exact(FRAME).map(db).collect::<Vec<_>>();
        if frames.is_empty() {
            return true;
        }
        let rank = frames.len() * 3 / 4;
        let level = *frames.select_nth_unstable_by(rank, f32::total_cmp).1;
        let mut next = level;
        if let Some((last, reference)) = self.speech {
            let elapsed = start.saturating_sub(last) as f32 / RATE as f32;
            if elapsed < HISTORY_MS as f32 / 1000. {
                // Allow at least 24 dB of speaker variation, more when the
                // candidate stands well above the noise. Let stale levels fade.
                let margin = (reference - self.noise_db.unwrap_or(-90.) - 10.).clamp(24., 28.);
                let threshold = reference - margin - (elapsed - 5.).max(0.) * 2.;
                if !continuous && start >= last && level < threshold {
                    return false;
                }
                // Learn a louder voice immediately. Follow a softer speaker
                // gradually so one weak accepted utterance cannot set the floor.
                next = level.max((level + reference) * 0.5);
            }
        }
        self.speech = Some((end, next));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tone(level: f32) -> Vec<f32> {
        vec![10f32.powf(level / 20.); RATE as usize]
    }

    #[test]
    fn noise_adapts_within_limits_and_a_click_cannot_promote_background() {
        let mut quiet = AdaptiveLevel::default();
        quiet.observe_silence(&tone(-75.));
        assert!(quiet.accept(0, RATE, &tone(-15.), false));
        let mut noisy = quiet;
        noisy.observe_silence(&tone(-45.));
        assert!(quiet.accept(2 * RATE, 3 * RATE, &tone(-41.), false));
        assert!(!noisy.accept(2 * RATE, 3 * RATE, &tone(-41.), false));
        let mut weak = tone(-50.);
        weak[..FRAME].fill(1.);
        assert!(!noisy.accept(4 * RATE, 5 * RATE, &weak, false));
        assert!(noisy.accept(6 * RATE, 7 * RATE, &tone(-35.), false));
    }

    #[test]
    fn forced_splits_and_their_tails_survive_even_when_quiet() {
        let mut levels = AdaptiveLevel::default();
        assert!(levels.accept(0, RATE, &tone(-10.), false));
        assert!(levels.accept(RATE, 13 * RATE, &tone(-50.), true));
        assert!(levels.accept(13 * RATE, 14 * RATE, &tone(-65.), true));
    }

    #[test]
    fn weak_segments_do_not_refresh_the_speaker_reference() {
        let mut levels = AdaptiveLevel::default();
        assert!(levels.accept(0, RATE, &tone(-15.), false));
        for i in 1..=5 {
            assert!(!levels.accept(i * RATE, (i + 1) * RATE, &tone(-45.), false));
        }
        assert!(levels.accept(10 * RATE, 11 * RATE, &tone(-45.), false));
        assert!(levels.accept(30 * RATE, 31 * RATE, &tone(-65.), false));
    }
}
