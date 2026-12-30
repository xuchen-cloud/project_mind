//! Synthetic native callback boundary; real raw writers, local VAD/ASR and replay.
use super::*;
use crate::voice::{
    capture::{
        bounded_audio_frames, AudioFrame, AudioFrameSink, AudioIngressError, SourceTimeline,
    },
    contracts::{LiveTranscriptionInput, VoiceRecordLookup},
    model_package,
};
use std::{sync::atomic::AtomicBool, time::Duration};

fn push_losslessly(sink: &AudioFrameSink, mut frame: AudioFrame) {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        match sink.try_push(frame) {
            Ok(()) => return,
            Err(AudioIngressError::Backpressure(returned)) => frame = returned,
            Err(AudioIngressError::Closed(_)) => panic!("capture consumer closed"),
        }
        assert!(
            Instant::now() < deadline,
            "capture consumer stopped making progress"
        );
        std::thread::yield_now();
    }
}

fn wait_update(
    runtime: &mut VoiceRuntime,
    db: &Database,
    wanted: impl Fn(&RecognitionUpdate) -> bool,
) {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let active = runtime.active.as_ref().unwrap();
        let Some(ActiveRecognition::Local(handle)) =
            active.run.as_ref().unwrap().recognition.as_ref()
        else {
            panic!("expected real local recognition");
        };
        if let Some(update) = handle.try_result() {
            let update = update.unwrap();
            assert!(
                !matches!(update, RecognitionUpdate::LiveDegraded),
                "unexpected ASR degradation"
            );
            let ready = wanted(&update);
            persist_recognition_update(
                db,
                &active.persisted.session_id,
                active.persisted.capture_epoch,
                &update,
            )
            .unwrap();
            if ready {
                return;
            }
        } else {
            assert!(
                !handle.stopped(),
                "local recognition stopped before the requested progress signal"
            );
            assert!(
                Instant::now() < deadline,
                "no requested recognition progress signal"
            );
            std::thread::yield_now();
        }
    }
}

#[test]
fn recovered_wasapi_pcm_round_trips_through_both_wav_writers_and_local_mixer() {
    use crate::voice::live_local::Mixer;
    let out = crate::voice::capture::recovered_tracks();
    let root = tempfile::tempdir().unwrap();
    let mut live = Mixer::local_at(0);
    let mut replay = Mixer::local_at(0);
    let mut streamed = Vec::new();
    let mut saved = Vec::new();
    for (source, raw, asr, frames) in [
        (
            AudioSource::Microphone,
            out.microphone,
            out.recognition_microphone,
            3 * 480 + 4156,
        ),
        (
            AudioSource::System,
            out.system,
            out.recognition_system,
            12 * 480,
        ),
    ] {
        let writer = WriterHandle::spawn(root.path().into(), "wasapi".into(), source, 12, raw);
        let mut asr = asr.unwrap();
        let mut pcm = Vec::new();
        while let Ok(frame) = asr.try_next() {
            pcm.extend_from_slice(&frame.samples);
            streamed.extend(live.push(frame).unwrap());
        }
        let chunks = writer.finish().unwrap();
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].sample_count, frames);
        let wav = std::fs::read(root.path().join(&chunks[0].relative_path)).unwrap();
        let samples = wav[44..]
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect::<Vec<_>>();
        assert!(
            pcm.iter()
                .flat_map(|s| s.to_le_bytes())
                .eq(wav[44..].iter().copied()),
            "ASR input and stored PCM differ for {source:?}"
        );
        let mut timeline = SourceTimeline::new(source, 12, 0, 48_000, 2).unwrap();
        saved.extend(replay.push(timeline.stamp(0, samples).unwrap()).unwrap());
    }
    assert!(!saved.is_empty());
    // Filter accumulation order differs between partial callbacks and a
    // single WAV buffer. Keep positions, length and the raw bytes above exact.
    let check_mix = |a: &[f32], b: &[f32]| {
        assert_eq!(a.len(), b.len());
        assert!(a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-6));
    };
    assert_eq!(streamed.len(), saved.len());
    for ((start, block), (at, from_disk)) in streamed.iter().zip(&saved) {
        assert_eq!(start, at);
        check_mix(block, from_disk);
    }
    check_mix(&live.finish(), &replay.finish());
}

#[test]
#[ignore = "requires official SenseVoice package and built helper; set PROJECT_MIND_TEST_MODEL_DIR and PROJECT_MIND_TEST_ASR_HELPER_BIN"]
fn official_dual_raw_tracks_survive_live_switches_stop_and_restarted_replay_once() {
    let model = std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
    assert!(std::env::var_os("PROJECT_MIND_TEST_ASR_HELPER_BIN").is_some());
    let wave = sherpa_onnx::Wave::read(model.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
    assert_eq!(wave.sample_rate(), 16_000);
    assert_eq!(wave.samples().len(), 89_472);
    let cache = tempfile::tempdir().unwrap();
    assert!(
        model_package::import_sense_voice(&model, cache.path())
            .unwrap()
            .ready
    );
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("voice.sqlite");
    let mut db = Database::open(&path, root.path(), None).unwrap();
    let mut settings = db.voice_settings_get().unwrap();
    settings.speech_profile = Some(SpeechProfile::SenseVoiceOnnx {
        model_package_id: model_package::PACKAGE_ID.into(),
    });
    settings.live_transcription_enabled = true;
    db.voice_settings_upsert(&settings).unwrap();
    let persisted = db
        .voice_session_create(&RecordTarget::Workspace, "dual-e2e", "dual-e2e", "Voice")
        .unwrap();
    db.voice_local_epoch("dual-e2e", 1, 0).unwrap();
    let persisted = db
        .voice_session_transition("dual-e2e", persisted.revision, "recording", None, 0, 1)
        .unwrap();
    let lookup = VoiceRecordLookup::Workspace {
        record_id: persisted.workspace_note_id.unwrap(),
    };

    let (raw_mic, microphone) = bounded_audio_frames(4096).unwrap();
    let (raw_sys, system) = bounded_audio_frames(4096).unwrap();
    // One queued callback per source provides consumption backpressure across
    // switches without timing assumptions about model loading or CPU speed.
    let (asr_mic, recognition_microphone) = bounded_audio_frames(1).unwrap();
    let (asr_sys, recognition_system) = bounded_audio_frames(1).unwrap();
    let (activity_mic, activity_microphone) = bounded_audio_frames(1).unwrap();
    let (activity_sys, activity_system) = bounded_audio_frames(1).unwrap();
    drop((activity_mic, activity_sys));
    let (_fault_sink, faults) = tokio::sync::mpsc::channel(1);
    let outputs = NativeCaptureOutputs {
        microphone,
        system,
        activity_microphone,
        activity_system,
        recognition_microphone: None,
        recognition_system: None,
        faults,
    };
    let mut run = build_capture_run(root.path(), "dual-e2e", 1, 0, None, None, outputs).unwrap();
    run.recognition = Some(ActiveRecognition::Local(
        LiveLocalHandle::spawn(
            LocalAsrWorker::start(cache.path()).unwrap(),
            recognition_microphone,
            recognition_system,
            0,
        )
        .unwrap(),
    ));
    let mut runtime = VoiceRuntime {
        active: Some(ActiveSession {
            live_degraded: false,
            persisted,
            recording_since: None,
            run: Some(run),
            interim_text: None,
            pending_save: None,
        }),
    };

    let mut mono = [vec![0.0f32; 24_600 * 16], vec![0.0f32; 24_600 * 16]];
    for (track, seconds) in [(0, 1), (1, 10), (0, 19)] {
        mono[track][seconds * 16_000..][..wave.samples().len()].copy_from_slice(wave.samples());
    }
    let stereo = |samples: &[f32]| {
        samples
            .iter()
            .flat_map(|x| std::iter::repeat_n(*x, 6))
            .collect::<Vec<_>>()
    };
    let expected = [stereo(&mono[0]), stereo(&mono[1])];
    let mut timelines = [
        SourceTimeline::new(AudioSource::Microphone, 1, 0, 48_000, 2).unwrap(),
        SourceTimeline::new(AudioSource::System, 1, 0, 48_000, 2).unwrap(),
    ];
    let mut feed = |first: usize, last: usize| {
        for packet in first..last {
            for (track, raw, asr) in [(0, &raw_mic, &asr_mic), (1, &raw_sys, &asr_sys)] {
                let frame = timelines[track]
                    .stamp(
                        packet as u64 * 10_000_000,
                        expected[track][packet * 960..(packet + 1) * 960].to_vec(),
                    )
                    .unwrap();
                push_losslessly(raw, frame.clone());
                push_losslessly(asr, frame);
            }
        }
    };
    feed(0, 900);
    wait_update(&mut runtime, &db, |u| {
        matches!(
            u,
            RecognitionUpdate::Final(_) | RecognitionUpdate::LocalBatch(_)
        )
    });
    let live_first = db
        .voice_transcript_list(&lookup, None, 200)
        .unwrap()
        .unwrap();
    assert_eq!(live_first.segments.len(), 1);
    let toggle = |runtime: &mut VoiceRuntime, db: &mut Database, enabled| {
        let active = runtime.active.as_ref().unwrap();
        let input = LiveTranscriptionInput {
            session_id: "dual-e2e".into(),
            expected_revision: active.persisted.revision,
            enabled,
        };
        runtime.set_live_transcription(db, &input).unwrap();
    };
    toggle(&mut runtime, &mut db, false);
    wait_update(&mut runtime, &db, |u| {
        matches!(u, RecognitionUpdate::LiveSwitch)
    });
    feed(900, 1800);
    toggle(&mut runtime, &mut db, true);
    wait_update(&mut runtime, &db, |u| {
        matches!(u, RecognitionUpdate::LiveSwitch)
    });
    feed(1800, 2460);
    // The last complete utterance has only 8ms trailing silence: no VAD final
    // yet. End must flush it while the disabled middle utterance stays replayable.
    assert_eq!(
        db.voice_transcript_list(&lookup, None, 200)
            .unwrap()
            .unwrap()
            .segments
            .len(),
        1
    );
    drop(feed);
    drop((raw_mic, raw_sys, asr_mic, asr_sys));
    let revision = runtime.active.as_ref().unwrap().persisted.revision;
    runtime.end(&mut db, "dual-e2e", revision).unwrap();
    assert_eq!(db.voice_saved_duration_ms("dual-e2e").unwrap(), 24_600);

    let playback = db.voice_playback_get(&lookup).unwrap().unwrap();
    assert_eq!(playback.chunks.len(), 2);
    for (source, original) in [("microphone", &expected[0]), ("system", &expected[1])] {
        let chunk = playback.chunks.iter().find(|c| c.source == source).unwrap();
        let bytes = std::fs::read(&chunk.path).unwrap();
        assert_eq!(u16::from_le_bytes(bytes[22..24].try_into().unwrap()), 2);
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            48_000
        );
        let pcm = bytes[44..]
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect::<Vec<_>>();
        assert_eq!(&pcm, original, "{source} raw PCM or total length changed");
    }
    assert!(!db.voice_cloud_gaps("dual-e2e").unwrap().is_empty());
    drop(db);
    let mut db = Database::open(&path, root.path(), None).unwrap();
    let mut replayed = 0;
    while let Some(gap) = db.voice_cloud_claim(10_000_000).unwrap() {
        assert_eq!(gap.session_id, "dual-e2e");
        let chunks = db.voice_cloud_audio(&gap).unwrap();
        let batch = crate::voice::recovery::replay_local_with(
            &gap,
            &chunks,
            cache.path(),
            &AtomicBool::new(false),
        )
        .unwrap()
        .unwrap();
        db.voice_cloud_commit_state(
            &gap,
            batch.end_ms,
            &batch.results,
            batch.local_state.as_ref(),
        )
        .unwrap();
        replayed += 1;
        assert!(replayed <= 8);
    }
    assert!(replayed > 0);
    drop(db);
    let db = Database::open(&path, root.path(), None).unwrap();
    let rows = db
        .voice_transcript_list(&lookup, None, 200)
        .unwrap()
        .unwrap()
        .segments;
    assert_eq!(
        rows.len(),
        3,
        "each alternating-track utterance must survive exactly once: {rows:?}"
    );
    for (row, seconds) in rows.iter().zip([1u64, 10, 19]) {
        let text = row
            .text
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect::<String>();
        assert_eq!(text, "开放时间早上9点至下午5点", "{row:?}");
        assert!(row.start_ms >= seconds * 1000 - 500 && row.start_ms < seconds * 1000 + 5_592);
        assert!(row.end_ms > seconds * 1000 && row.end_ms <= seconds * 1000 + 6_092);
    }
    assert!(rows
        .windows(2)
        .all(|pair| pair[0].end_ms <= pair[1].start_ms));
}
