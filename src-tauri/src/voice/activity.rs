//! Voice activity is observed independently on the two original source tracks.
use super::{
    capture::{AudioFrame, AudioFrameStream, AudioSource},
    fsmn::FsmnSpeechDetector,
    live_local::{CaptureReader, Track},
};
use anyhow::{anyhow, Result};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
};

pub struct ActivityHandle {
    health: Arc<super::capture::ActivityHealth>,
    silent: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
    completed: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<Result<()>>>,
}

impl ActivityHandle {
    pub fn spawn(microphone: AudioFrameStream, system: AudioFrameStream) -> Result<Self> {
        Self::spawn_with_detectors(microphone, system, || {
            Ok([FsmnSpeechDetector::new()?, FsmnSpeechDetector::new()?])
        })
    }

    pub(crate) fn start_optional(microphone: AudioFrameStream, system: AudioFrameStream) -> Self {
        Self::start_optional_with(microphone, system, Self::spawn)
    }

    fn start_optional_with(
        microphone: AudioFrameStream,
        system: AudioFrameStream,
        spawn: impl FnOnce(AudioFrameStream, AudioFrameStream) -> Result<Self>,
    ) -> Self {
        let health = microphone.activity_health.clone().unwrap_or_default();
        match spawn(microphone, system) {
            Ok(handle) => handle,
            Err(_) => {
                health.disable(2);
                Self {
                    health,
                    silent: Arc::new(AtomicBool::new(false)),
                    failed: Arc::new(AtomicBool::new(true)),
                    completed: Arc::new(AtomicBool::new(true)),
                    join: None,
                }
            }
        }
    }

    fn spawn_with_detectors(
        microphone: AudioFrameStream,
        system: AudioFrameStream,
        initialize: impl FnOnce() -> Result<[FsmnSpeechDetector; 2]> + Send + 'static,
    ) -> Result<Self> {
        let health = microphone.activity_health.clone().unwrap_or_default();
        let worker_health = health.clone();
        let silent = Arc::new(AtomicBool::new(false));
        let failed = Arc::new(AtomicBool::new(false));
        let result_silent = silent.clone();
        let result_failed = failed.clone();
        let completed = Arc::new(AtomicBool::new(false));
        let result_completed = completed.clone();
        let join = thread::Builder::new()
            .name("voice-activity".into())
            .spawn(move || {
                let result = (|| -> Result<()> {
                    let mut detectors = initialize()?;
                    let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build()?;
                    runtime.block_on(async {
                        let mut tracks = [Track::new(), Track::new()];
                        let mut activity = SpeechActivity::default();
                        let mut capture = CaptureReader::new(microphone, system);
                        loop {
                            if worker_health.warning().is_some() { break; }
                            let frame = tokio::select! {
                                frame = capture.next([tracks[0].end(), tracks[1].end()]) => frame,
                                _ = tokio::time::sleep(std::time::Duration::from_millis(20)) => continue,
                            };
                            let Some(frame) = frame else { break; };
                            observe_frame(&mut tracks, &mut detectors, &mut activity, frame)?;
                            result_silent.store(activity.should_pause(), Ordering::Relaxed);
                        }
                        Ok(())
                    })
                })();
                result_failed.store(result.is_err(), Ordering::Relaxed);
                if result.is_err() { worker_health.disable(2); }
                result_completed.store(true, Ordering::Release);
                result
            })?;
        Ok(Self {
            health,
            silent,
            failed,
            completed,
            join: Some(join),
        })
    }
    pub fn should_pause(&self) -> bool {
        self.warning().is_none() && self.silent.load(Ordering::Relaxed)
    }
    pub fn warning(&self) -> Option<&'static str> {
        if self.join.as_ref().is_some_and(|join| join.is_finished())
            && !self.completed.load(Ordering::Acquire)
        {
            self.health.disable(2);
        }
        self.health.warning()
    }
    pub fn failed(&self) -> bool {
        self.failed.load(Ordering::Relaxed)
    }
    pub fn finish(self) -> Result<()> {
        match self.join {
            Some(join) => join
                .join()
                .map_err(|_| anyhow!("voice activity worker panicked"))?,
            None => Ok(()),
        }
    }

    /// Stop observing immediately; dropping JoinHandle detaches an in-progress model call.
    pub(crate) fn retire(self) {
        self.health.disable(2);
        self.silent.store(false, Ordering::Relaxed);
        drop(self.join);
    }
}

fn observe_frame(
    tracks: &mut [Track; 2],
    detectors: &mut [FsmnSpeechDetector; 2],
    activity: &mut SpeechActivity,
    frame: AudioFrame,
) -> Result<()> {
    let track = if frame.source == AudioSource::Microphone {
        0
    } else {
        1
    };
    tracks[track].push(frame)?;
    while let Some((end_ms, samples)) = tracks[track].take_vad_frame() {
        activity.observe(track, end_ms, detectors[track].is_speech(&samples)?);
    }
    Ok(())
}

#[derive(Default)]
pub struct SpeechActivity {
    observed_ms: [u64; 2],
    last_speech_ms: [u64; 2],
}

impl SpeechActivity {
    pub fn observe(&mut self, track: usize, end_ms: u64, speech: bool) {
        self.observed_ms[track] = self.observed_ms[track].max(end_ms);
        if speech {
            self.last_speech_ms[track] = self.last_speech_ms[track].max(end_ms);
        }
    }
    pub fn should_pause(&self) -> bool {
        self.observed_ms
            .iter()
            .copied()
            .min()
            .unwrap_or(0)
            .saturating_sub(self.last_speech_ms.iter().copied().max().unwrap_or(0))
            >= 300_000
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_streams() -> (AudioFrameStream, AudioFrameStream) {
        let (_, microphone) = crate::voice::capture::bounded_audio_frames(1).unwrap();
        let (_, system) = crate::voice::capture::bounded_audio_frames(1).unwrap();
        (microphone, system)
    }

    #[test]
    fn detector_initialization_failure_disables_activity_in_the_worker() {
        let (microphone, system) = empty_streams();
        let mut handle = ActivityHandle::spawn_with_detectors(microphone, system, || {
            Err(anyhow!("injected detector initialization failure"))
        })
        .unwrap();
        let result = handle.join.take().unwrap().join().unwrap();
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("injected detector"));
        assert!(handle.failed());
        assert!(handle.warning().is_some());
        assert!(!handle.should_pause());
    }

    #[test]
    fn optional_thread_creation_failure_returns_a_disabled_handle() {
        let (microphone, system) = empty_streams();
        let handle = ActivityHandle::start_optional_with(microphone, system, |_, _| {
            Err(anyhow!("injected thread creation failure"))
        });
        assert!(handle.failed());
        assert!(handle.warning().is_some());
        assert!(!handle.should_pause());
        assert!(handle.finish().is_ok());
    }

    #[test]
    fn startup_and_retirement_do_not_wait_for_detector_initialization() {
        use std::sync::mpsc;
        use std::time::Duration;
        let (microphone, system) = empty_streams();
        let (entered, started) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let (returned, handle_receive) = mpsc::channel();
        let launcher = thread::spawn(move || {
            let handle = ActivityHandle::spawn_with_detectors(microphone, system, move || {
                entered.send(()).unwrap();
                wait.recv().unwrap();
                Err(anyhow!("injected stopped initialization"))
            })
            .unwrap();
            returned.send(handle).unwrap();
        });
        started.recv_timeout(Duration::from_secs(1)).unwrap();
        let result = handle_receive.recv_timeout(Duration::from_secs(1));
        if result.is_err() {
            release.send(()).unwrap();
            launcher.join().unwrap();
            panic!("activity startup waited for detector initialization");
        }
        let handle = result.unwrap();
        let health = handle.health.clone();
        let (retired, done) = mpsc::channel();
        let retire = thread::spawn(move || {
            handle.retire();
            retired.send(()).unwrap();
        });
        let result = done.recv_timeout(Duration::from_secs(1));
        release.send(()).unwrap();
        launcher.join().unwrap();
        retire.join().unwrap();
        assert!(
            result.is_ok(),
            "retirement waited for detector initialization"
        );
        assert!(health.warning().is_some());
    }

    struct ReplayTrack {
        source: AudioSource,
        rate: u32,
        channels: u16,
        start: u64,
        samples: Vec<f32>,
    }

    fn read_replay_track(variable: &str, source: AudioSource) -> ReplayTrack {
        let path = std::path::PathBuf::from(std::env::var(variable).expect(variable));
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(&bytes[20..22], &3_u16.to_le_bytes());
        assert_eq!(&bytes[36..40], b"data");
        ReplayTrack {
            source,
            rate: u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            channels: u16::from_le_bytes(bytes[22..24].try_into().unwrap()),
            start: path
                .file_stem()
                .unwrap()
                .to_str()
                .unwrap()
                .rsplit('-')
                .next()
                .unwrap()
                .parse()
                .unwrap_or(0),
            samples: bytes[44..]
                .chunks_exact(4)
                .map(|value| f32::from_le_bytes(value.try_into().unwrap()))
                .collect(),
        }
    }

    fn replay_setting(name: &str, default: usize) -> usize {
        let value = std::env::var(name)
            .map(|value| value.parse::<usize>().unwrap())
            .unwrap_or(default);
        assert!(value > 0, "{name} must be positive");
        value
    }

    #[test]
    #[ignore = "read-only private WAV performance measurement; set PROJECT_MIND_TEST_MIC_WAV and PROJECT_MIND_TEST_SYSTEM_WAV"]
    fn measures_saved_audio_fsmn_throughput() {
        for track in [
            read_replay_track("PROJECT_MIND_TEST_MIC_WAV", AudioSource::Microphone),
            read_replay_track("PROJECT_MIND_TEST_SYSTEM_WAV", AudioSource::System),
        ] {
            assert_eq!(track.rate, 48_000);
            let channels = usize::from(track.channels);
            let mono: Vec<f32> = track
                .samples
                .chunks_exact(channels)
                .take(15 * track.rate as usize)
                .step_by(3)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32)
                .collect();
            let mut detector = FsmnSpeechDetector::new().unwrap();
            let mut timings = Vec::new();
            let mut active = 0;
            let mut supported = 0;
            let started = std::time::Instant::now();
            for frame in mono.chunks_exact(480) {
                supported += usize::from(
                    frame
                        .chunks_exact(160)
                        .filter(|chunk| {
                            chunk.iter().map(|v| v * v).sum::<f32>() / 160.0 >= 0.0005_f32.powi(2)
                        })
                        .count()
                        >= 2,
                );
                let before = std::time::Instant::now();
                active += usize::from(detector.is_speech(frame).unwrap());
                timings.push(before.elapsed().as_secs_f64() * 1000.0);
            }
            let elapsed = started.elapsed().as_secs_f64();
            timings.sort_by(f64::total_cmp);
            eprintln!("ACTIVITY_PERF source={:?} audio_s={:.3} frames={} supported={} active={} wall_s={elapsed:.3} rtf={:.3} frame_ms_min={:.3} p50={:.3} p95={:.3} max={:.3}", track.source, mono.len() as f64 / 16_000.0, timings.len(), supported, active, elapsed / (mono.len() as f64 / 16_000.0), timings[0], timings[timings.len()/2], timings[timings.len()*95/100], timings[timings.len()-1]);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "read-only private WAV real-time activity and ASR replay; set PROJECT_MIND_TEST_MIC_WAV, PROJECT_MIND_TEST_SYSTEM_WAV, PROJECT_MIND_TEST_MODEL_DIR"]
    fn replays_saved_audio_activity_with_live_local_at_capture_rate() {
        use crate::voice::{
            capture::{bounded_audio_frames, SourceTimeline},
            live_local::{LiveLocalHandle, RecognitionUpdate},
            local_asr::LocalAsrWorker,
        };
        use sha2::{Digest, Sha256};
        let queue_capacity = replay_setting("PROJECT_MIND_TEST_QUEUE_CAPACITY", 1024);
        let mic_callback = replay_setting("PROJECT_MIND_TEST_MIC_CALLBACK", 1024);
        let system_callback = replay_setting("PROJECT_MIND_TEST_SYSTEM_CALLBACK", 480);
        let both_voiced = std::env::var_os("PROJECT_MIND_TEST_BOTH_VOICED").is_some();
        let mut frames = Vec::new();
        let mut input_hasher = Sha256::new();
        for (mut track, callback) in [
            (
                read_replay_track("PROJECT_MIND_TEST_MIC_WAV", AudioSource::Microphone),
                mic_callback,
            ),
            (
                read_replay_track("PROJECT_MIND_TEST_SYSTEM_WAV", AudioSource::System),
                system_callback,
            ),
        ] {
            // Duplicate the real voiced microphone onto the system source to exercise
            // microphone, system and mixed recognition concurrently. Original WAVs stay read-only.
            if both_voiced && track.source == AudioSource::System {
                track = read_replay_track("PROJECT_MIND_TEST_MIC_WAV", AudioSource::System);
            }
            input_hasher.update(track.rate.to_le_bytes());
            input_hasher.update(track.channels.to_le_bytes());
            input_hasher.update(track.start.to_le_bytes());
            for sample in &track.samples {
                input_hasher.update(sample.to_le_bytes());
            }
            let mut timeline =
                SourceTimeline::new(track.source, 1, 0, track.rate, track.channels).unwrap();
            let mut consumed = 0;
            for chunk in track.samples.chunks(callback * usize::from(track.channels)) {
                let at = (track.start + consumed) * 1_000_000_000 / u64::from(track.rate);
                let frame = timeline.stamp(at, chunk.to_vec()).unwrap();
                consumed += (chunk.len() / usize::from(track.channels)) as u64;
                let end = frame.media_position_ns()
                    + chunk.len() as u64 / u64::from(track.channels) * 1_000_000_000
                        / u64::from(track.rate);
                frames.push((end, frame));
            }
        }
        frames.sort_by_key(|(end, _)| *end);
        let expected_callbacks = frames.len();
        let expected_end_ms = frames.last().unwrap().0 / 1_000_000;
        let input_hash = format!("{:x}", input_hasher.finalize());
        let cache = tempfile::tempdir().unwrap();
        let models = cache.path().join("voice-models");
        std::fs::create_dir(&models).unwrap();
        std::os::unix::fs::symlink(
            std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap(),
            models.join(crate::voice::model_package::PACKAGE_ID),
        )
        .unwrap();
        let (activity_mic_send, activity_mic) = bounded_audio_frames(queue_capacity).unwrap();
        let (activity_sys_send, activity_sys) = bounded_audio_frames(queue_capacity).unwrap();
        let (live_mic_send, live_mic) = bounded_audio_frames(queue_capacity).unwrap();
        let (live_sys_send, live_sys) = bounded_audio_frames(queue_capacity).unwrap();
        let activity_only = std::env::var_os("PROJECT_MIND_TEST_ACTIVITY_ONLY").is_some();
        let live_enabled = std::env::var_os("PROJECT_MIND_TEST_LIVE_OFF").is_none();
        let live = if activity_only {
            None
        } else {
            Some(
                LiveLocalHandle::spawn_controlled(
                    LocalAsrWorker::start(cache.path()).unwrap(),
                    live_mic,
                    live_sys,
                    0,
                    live_enabled,
                )
                .unwrap(),
            )
        };
        let activity = ActivityHandle::spawn(activity_mic, activity_sys).unwrap();
        let started = std::time::Instant::now();
        let mut submitted = 0;
        let mut activity_ingress_error = None;
        let mut live_ingress_error = None;
        let mut failed_at = None;
        for (end, frame) in frames {
            let due = std::time::Duration::from_nanos(end);
            if let Some(wait) = due.checked_sub(started.elapsed()) {
                thread::sleep(wait);
            }
            let (activity_sink, live_sink) = if frame.source == AudioSource::Microphone {
                (&activity_mic_send, &live_mic_send)
            } else {
                (&activity_sys_send, &live_sys_send)
            };
            if let Err(error) = activity_sink.try_push(frame.clone()) {
                activity_ingress_error = Some((
                    frame.source,
                    end / 1_000_000,
                    match error {
                        crate::voice::capture::AudioIngressError::Backpressure(_) => "backpressure",
                        crate::voice::capture::AudioIngressError::Closed(_) => "closed",
                    },
                ));
                break;
            }
            if !activity_only {
                if let Err(error) = live_sink.try_push(frame) {
                    live_ingress_error = Some((
                        end / 1_000_000,
                        match error {
                            crate::voice::capture::AudioIngressError::Backpressure(_) => {
                                "backpressure"
                            }
                            crate::voice::capture::AudioIngressError::Closed(_) => "closed",
                        },
                    ));
                    break;
                }
            }
            submitted += 1;
            if activity.failed() {
                failed_at = Some(end / 1_000_000);
                break;
            }
        }
        drop((
            activity_mic_send,
            activity_sys_send,
            live_mic_send,
            live_sys_send,
        ));
        let feed_wall = started.elapsed();
        let failed = activity.failed();
        let activity_result = activity.finish();
        let activity_wall = started.elapsed();
        let mut final_count = 0;
        let mut final_end = 0;
        let mut live_errors = Vec::new();
        let mut transcript_hasher = Sha256::new();
        let mut boundaries = Vec::new();
        let mut private_finals = Vec::new();
        for update in live.map(LiveLocalHandle::finish).unwrap_or_default() {
            let rows = match update {
                Ok(RecognitionUpdate::Final(value)) => vec![value],
                Ok(RecognitionUpdate::LocalBatch(rows)) => rows,
                Err(error) => {
                    live_errors.push(error.to_string());
                    continue;
                }
                _ => continue,
            };
            for value in rows {
                final_count += 1;
                final_end = final_end.max(value.end_ms);
                boundaries.push((value.start_ms, value.end_ms));
                let record = serde_json::json!({
                    "provider_key": value.provider_key,
                    "start_ms": value.start_ms,
                    "end_ms": value.end_ms,
                    "text": value.text,
                });
                let encoded = serde_json::to_vec(&record).unwrap();
                transcript_hasher.update((encoded.len() as u64).to_le_bytes());
                transcript_hasher.update(encoded);
                private_finals.push(record);
            }
        }
        if let Some(path) = std::env::var_os("PROJECT_MIND_TEST_FINALS_JSON") {
            // Caller must choose a local temporary destination; never use workspace Transcript files.
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut output = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)
                .unwrap();
            output
                .write_all(&serde_json::to_vec(&private_finals).unwrap())
                .unwrap();
        }
        eprintln!("REPLAY_INTEGRITY queue_capacity={queue_capacity} mic_callback={mic_callback} system_callback={system_callback} both_voiced={both_voiced} expected_callbacks={expected_callbacks} accepted_callbacks={submitted} expected_end_ms={expected_end_ms} input_sha256={input_hash} transcript_sha256={:x} boundaries={boundaries:?}", transcript_hasher.finalize());
        eprintln!("ACTIVITY_REPLAY activity_only={activity_only} live_enabled={live_enabled} submitted={submitted} feed_wall_s={:.3} activity_finish_wall_s={:.3} total_wall_s={:.3} failed={failed} failed_at_ms={failed_at:?} activity_ingress={activity_ingress_error:?} live_ingress={live_ingress_error:?} activity_result={activity_result:?} finals={final_count} final_end_ms={final_end} live_errors={live_errors:?}", feed_wall.as_secs_f64(), activity_wall.as_secs_f64(), started.elapsed().as_secs_f64());
        assert_eq!(
            submitted, expected_callbacks,
            "replay must deliver every input callback"
        );
        assert!(
            !failed && failed_at.is_none(),
            "activity worker failed during replay"
        );
        if !activity_only && live_enabled {
            assert!(
                final_count > 0,
                "voiced fixture must produce final transcript"
            );
        }
        if !live_enabled {
            assert_eq!(final_count, 0, "disabled live ASR must not generate finals");
        }
        assert!(
            activity_result.is_ok(),
            "activity replay failed: {activity_result:?}"
        );
        assert!(
            activity_ingress_error.is_none() && live_ingress_error.is_none(),
            "production queue rejected audio"
        );
        assert!(
            live_errors.is_empty(),
            "live replay failed: {live_errors:?}"
        );
    }

    #[test]
    fn both_tracks_need_five_minutes_of_observed_silence_and_speech_resets_the_clock() {
        let mut activity = SpeechActivity::default();
        activity.observe(0, 300_000, false);
        assert!(!activity.should_pause()); // No system audio observation is not silence.
        activity.observe(1, 300_000, false);
        assert!(activity.should_pause());
        activity.observe(0, 300_001, true);
        activity.observe(1, 600_000, false);
        assert!(!activity.should_pause());
        activity.observe(0, 600_001, false);
        assert!(!activity.should_pause());
        activity.observe(1, 600_001, false);
        assert!(activity.should_pause());
    }
}
