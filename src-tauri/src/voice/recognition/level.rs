//! Compare complete, independent utterances, never gate individual PCM frames.
use super::RATE;

const FRAME: usize = 320; // 20 ms of mono 16 kHz audio
pub(crate) const HISTORY_MS: u64 = 15_000;

#[derive(Default, Clone, Copy, serde::Serialize, serde::Deserialize)]
struct AdaptiveLevel {
    speech: Option<(u64, f32)>, // end sample and recent speech level in dBFS
    noise_db: Option<f32>,
}

// A level learned on one physical input must not gate the other. Keep a
// single detector and decoder: simultaneous copies of speech are mixed once.
#[derive(Default, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub(crate) struct TrackLevels {
    #[serde(default)]
    tracks: [AdaptiveLevel; 2],
}

impl TrackLevels {
    pub(super) fn observe_silence(&mut self, pcm: &[[f32; 2]]) {
        if pcm.is_empty() {
            return;
        }
        for (i, history) in self.tracks.iter_mut().enumerate() {
            let sum = pcm.iter().map(|pair| pair[i] * pair[i]).sum::<f32>();
            history.learn_noise(power_db(sum, pcm.len()), pcm.len());
        }
    }

    pub(super) fn accept(
        &mut self,
        start: u64,
        end: u64,
        core: &[[f32; 2]],
        continuous: bool,
    ) -> bool {
        // Attribute the complete speech interval, excluding padding and overlap.
        // A silent channel must never override a rejection on the active one.
        let mut levels = [0.; 2];
        for (i, level) in levels.iter_mut().enumerate() {
            let mut frames = core
                .chunks_exact(FRAME)
                .map(|frame| {
                    power_db(
                        frame.iter().map(|pair| pair[i] * pair[i]).sum(),
                        frame.len(),
                    )
                })
                .collect::<Vec<_>>();
            if frames.is_empty() {
                return true;
            }
            let rank = frames.len() * 3 / 4;
            *level = *frames.select_nth_unstable_by(rank, f32::total_cmp).1;
        }
        // Compare power above each input's own noise floor. A steady fan
        // on the microphone can be louder than speech on the other input.
        let speech_power = |i: usize| {
            let floor = self.tracks[i].noise_db.unwrap_or(-90.);
            (10f32.powf(levels[i] / 10.) - 10f32.powf(floor / 10.)).max(0.)
        };
        let source = match speech_power(0).total_cmp(&speech_power(1)) {
            std::cmp::Ordering::Less => 1,
            std::cmp::Ordering::Greater => 0,
            std::cmp::Ordering::Equal => usize::from(levels[1] > levels[0]),
        };
        self.tracks[source].accept_level(start, end, levels[source], continuous)
    }
}

fn power_db(sum: f32, len: usize) -> f32 {
    10. * (sum / len as f32).max(1e-9).log10()
}

impl AdaptiveLevel {
    // Only PCM leaving the detector's silent lookback is eligible. Averaging in
    // dB limits the influence of an occasional loud click in a quiet room.
    fn learn_noise(&mut self, level: f32, count: usize) {
        let previous = self.noise_db.unwrap_or(level);
        let weight = (count as f32 / RATE as f32).min(1.);
        self.noise_db = Some(previous + weight * (level - previous));
    }

    fn accept_level(&mut self, start: u64, end: u64, level: f32, continuous: bool) -> bool {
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
    fn tone(level: f32) -> Vec<[f32; 2]> {
        vec![[10f32.powf(level / 20.), 0.]; RATE as usize]
    }

    #[test]
    fn steady_microphone_noise_does_not_take_ownership_of_quiet_system_speech() {
        let mut levels = TrackLevels::default();
        let mut floor = tone(-45.);
        levels.observe_silence(&floor);
        assert!(levels.accept(0, RATE, &tone(-10.), false));
        for frame in &mut floor {
            frame[1] = 10f32.powf(-50. / 20.);
        }
        assert!(levels.accept(2 * RATE, 3 * RATE, &floor, false));
    }

    #[test]
    fn noise_adapts_within_limits_and_a_click_cannot_promote_background() {
        let mut quiet = TrackLevels::default();
        quiet.observe_silence(&tone(-75.));
        assert!(quiet.accept(0, RATE, &tone(-15.), false));
        let mut noisy = quiet;
        noisy.observe_silence(&tone(-45.));
        assert!(quiet.accept(2 * RATE, 3 * RATE, &tone(-41.), false));
        assert!(!noisy.accept(2 * RATE, 3 * RATE, &tone(-41.), false));
        let mut weak = tone(-50.);
        weak[..FRAME].fill([1., 0.]);
        assert!(!noisy.accept(4 * RATE, 5 * RATE, &weak, false));
        assert!(noisy.accept(6 * RATE, 7 * RATE, &tone(-35.), false));
    }

    #[test]
    fn forced_splits_and_their_tails_survive_even_when_quiet() {
        let mut levels = TrackLevels::default();
        assert!(levels.accept(0, RATE, &tone(-10.), false));
        assert!(levels.accept(RATE, 13 * RATE, &tone(-50.), true));
        assert!(levels.accept(13 * RATE, 14 * RATE, &tone(-65.), true));
    }

    #[test]
    fn weak_segments_do_not_refresh_the_speaker_reference() {
        let mut levels = TrackLevels::default();
        assert!(levels.accept(0, RATE, &tone(-15.), false));
        for i in 1..=5 {
            assert!(!levels.accept(i * RATE, (i + 1) * RATE, &tone(-45.), false));
        }
        assert!(levels.accept(10 * RATE, 11 * RATE, &tone(-45.), false));
        assert!(levels.accept(30 * RATE, 31 * RATE, &tone(-65.), false));
    }
}
