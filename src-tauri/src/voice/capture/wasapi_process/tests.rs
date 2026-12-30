use super::*;
use std::{io::Read, time::Instant};

const MODE: &str = "MIND_WASAPI_FIXTURE";

#[test]
fn helper_fixture() {
    let Ok(mode) = std::env::var(MODE) else {
        return;
    };
    let mut input = std::io::stdin().lock();
    let mut byte = [0];
    input.read_exact(&mut byte).unwrap();
    assert_eq!(byte, [START]);
    println!("WASAPI_TEST");
    packet(OPEN, &[]).unwrap();
    if mode == "startup" {
        thread::sleep(Duration::from_secs(8));
    }
    packet(READY, &[]).unwrap();
    if matches!(mode.as_str(), "recovered" | "unmeasured") {
        use super::super::wasapi_clock::PacketTime;
        // The last 10 ms before the reported packet plus its 86.5744 ms
        // offset. Rebase both tracks to zero to keep the pipe fixture small.
        let mut mic = PacketWriter::new(AudioSource::Microphone);
        let mut system = PacketWriter::new(AudioSource::System);
        let first = PacketTime {
            started: 10_000_000,
            now: 10_121_115,
            timestamp: 10_000_000,
            device_frame: 55_937_760,
            frames: 480,
            discontinuity: true,
            timestamp_error: false,
        };
        mic.write(first, 1, &[0.25; 960]).unwrap();
        for i in 0..12 {
            let packet = PacketTime {
                now: first.now + i * 100_000,
                timestamp: first.timestamp + i * 100_000,
                device_frame: i * 480,
                discontinuity: false,
                ..first
            };
            system.write(packet, 0, &[-0.5; 960]).unwrap();
        }
        let delta = if mode == "recovered" {
            965_744
        } else {
            100_000
        };
        for i in 0..2 {
            let packet = PacketTime {
                now: first.now + delta + i * 100_000,
                timestamp: first.timestamp + delta + i * 100_000,
                device_frame: 55_938_240 + i * 480,
                discontinuity: i == 0,
                ..first
            };
            mic.write(
                packet,
                u32::from(i == 0),
                &[if i == 0 { 0.5 } else { 0.75 }; 960],
            )
            .unwrap();
        }
        input.read_exact(&mut byte).unwrap();
        assert_eq!(byte, [STOP]);
        packet(DONE, &[]).unwrap();
        std::process::exit(0);
    }
    pcm(AudioSource::Microphone, &[0.25; 960]).unwrap();
    pcm(AudioSource::System, &[-0.5; 480]).unwrap();
    if mode == "maximum_gap" {
        discontinuity(
            AudioSource::Microphone,
            480,
            super::super::wasapi_clock::MAX_INTERRUPTION_FRAMES,
        )
        .unwrap();
    }
    if mode == "continuity" {
        discontinuity(AudioSource::Microphone, 480, 48).unwrap();
        pcm(AudioSource::Microphone, &[0.5; 96]).unwrap();
        discontinuity(AudioSource::System, 240, 96).unwrap();
        discontinuity(AudioSource::System, 336, 48).unwrap();
    }
    if mode == "zero_notice" {
        discontinuity(AudioSource::Microphone, 480, 0).unwrap();
    }
    if mode == "large_notice" {
        discontinuity(
            AudioSource::Microphone,
            480,
            super::super::wasapi_clock::MAX_INTERRUPTION_FRAMES + 1,
        )
        .unwrap();
    }
    if mode == "bad_notice" {
        discontinuity(AudioSource::Microphone, 479, 48).unwrap();
    }
    if mode == "bad_source" {
        packet(DISCONTINUITY, &[0; 17]).unwrap();
    }
    if mode == "short_notice" {
        packet(DISCONTINUITY, &[MIC]).unwrap();
    }
    if mode == "stream" {
        for i in 1..=2000 {
            let value = i as f32 / 2048.0;
            discontinuity(AudioSource::Microphone, (i * 960 - 480) as u64, 480).unwrap();
            discontinuity(AudioSource::System, (i * 960 - 720) as u64, 480).unwrap();
            pcm(AudioSource::Microphone, &[value; 960]).unwrap();
            pcm(AudioSource::System, &[-value; 960]).unwrap();
        }
    }
    if mode == "stall" {
        thread::sleep(Duration::from_secs(8));
    }
    if mode == "native" {
        packet(FAULT, b"Microphone disconnected").unwrap();
        std::process::exit(1);
    }
    if mode == "lost" {
        std::process::exit(1);
    }
    input.read_exact(&mut byte).unwrap();
    assert_eq!(byte, [STOP]);
    if mode == "blocked" {
        thread::sleep(Duration::from_secs(8));
    }
    pcm(AudioSource::Microphone, &[0.75; 120]).unwrap();
    packet(DONE, &[]).unwrap();
    std::process::exit(0);
}

fn start(mode: &str) -> Result<(WindowsCaptureSession, WindowsCaptureOutputs)> {
    let module = module_path!().split_once("::").unwrap().1;
    let mut command = Command::new(std::env::current_exe()?);
    command
        .args([
            "--exact",
            &format!("{module}::helper_fixture"),
            "--nocapture",
        ])
        .env(MODE, mode);
    WindowsCaptureSession::spawn(
        command,
        12,
        match mode {
            "stream" => 1999,
            "recovered" | "unmeasured" => 16,
            "maximum_gap" => 256,
            _ => 4,
        },
        true,
        if mode == "startup" {
            Duration::from_millis(900)
        } else {
            Duration::from_secs(5)
        },
    )
}

#[test]
fn stuck_start_is_reaped_before_return() {
    let now = Instant::now();
    let error = start("startup").err().unwrap();
    assert!(error.to_string().contains("timeout"), "{error:#}");
    assert!(now.elapsed() < Duration::from_secs(4));
}

#[test]
fn stuck_stop_keeps_delivered_pcm_and_closes_writers() {
    let (mut capture, mut out) = start("blocked").unwrap();
    let now = Instant::now();
    assert!(capture.stop().unwrap_err().to_string().contains("timeout"));
    assert!(now.elapsed() < Duration::from_secs(4));
    assert_eq!(out.microphone.try_next().unwrap().samples, vec![0.25; 960]);
    assert_eq!(
        out.microphone.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
    assert!(out.faults.try_recv().is_ok());
}

#[test]
fn graceful_stop_drains_both_tracks_even_with_closed_asr() {
    let (mut capture, mut out) = start("ok").unwrap();
    drop(out.recognition_microphone.take());
    capture.stop().unwrap();
    capture.stop().unwrap();
    let a = out.microphone.try_next().unwrap();
    let b = out.microphone.try_next().unwrap();
    assert_eq!((a.epoch, a.sequence, a.start_sample), (12, 0, 0));
    assert_eq!((b.epoch, b.sequence, b.start_sample), (12, 1, 480));
    assert_eq!(b.samples, vec![0.75; 120]);
    assert_eq!(out.system.try_next().unwrap().samples, vec![-0.5; 480]);
    assert_eq!(out.activity_microphone.try_next().unwrap(), a);
    let sys = out.activity_system.try_next().unwrap();
    assert_eq!(
        out.recognition_system.take().unwrap().try_next().unwrap(),
        sys
    );
    assert!(out.faults.try_recv().is_err());
    assert_eq!(
        out.microphone.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
}

#[test]
fn abrupt_exit_reports_fault_without_hanging() {
    let (mut capture, mut out) = start("lost").unwrap();
    assert!(out.faults.blocking_recv().is_some());
    assert!(capture.stop().is_err());
    assert!(out.microphone.try_next().is_ok());
    assert_eq!(
        out.microphone.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
}

#[test]
fn stalled_read_stops_without_waiting_for_user() {
    let (mut capture, mut out) = start("stall").unwrap();
    let now = Instant::now();
    assert!(out
        .faults
        .blocking_recv()
        .unwrap()
        .contains("packet timeout"));
    assert!(now.elapsed() < Duration::from_secs(6));
    assert!(capture.stop().is_err());
    assert_eq!(out.microphone.try_next().unwrap().samples.len(), 960);
    assert_eq!(
        out.microphone.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
}
#[test]
fn native_fault_reaches_caller_before_writer_cleanup() {
    let (mut capture, mut out) = start("native").unwrap();
    assert!(out
        .faults
        .blocking_recv()
        .unwrap()
        .contains("Microphone disconnected"));
    assert!(capture
        .stop()
        .unwrap_err()
        .to_string()
        .contains("Microphone disconnected"));
}

#[test]
fn closed_and_full_asr_queues_do_not_drop_or_repeat_raw_packets() {
    let (mut capture, mut out) = start("stream").unwrap();
    // Close one ASR receiver and let the other fill while both raw writers drain.
    drop(out.recognition_microphone.take());
    drop(out.activity_microphone);
    drop(out.activity_system);
    let _ = out.microphone.blocking_next().unwrap();
    let _ = out.system.blocking_next().unwrap();
    for i in 1..=2000 {
        let value = i as f32 / 2048.0;
        for (track, start) in [
            (&mut out.microphone, i * 960 - 480),
            (&mut out.system, i * 960 - 720),
        ] {
            let silence = track.blocking_next().unwrap();
            assert_eq!((silence.sequence, silence.start_sample), (i * 2 - 1, start));
            assert_eq!(silence.samples, vec![0.; 960]);
        }
        let mic = out.microphone.blocking_next().unwrap();
        let sys = out.system.blocking_next().unwrap();
        assert_eq!((mic.sequence, mic.start_sample), (i * 2, i * 960));
        assert_eq!((sys.sequence, sys.start_sample), (i * 2, i * 960 - 240));
        assert!(mic.samples.iter().all(|&v| v == value));
        assert!(sys.samples.iter().all(|&v| v == -value));
    }
    capture.stop().unwrap();
    assert!(out
        .recognition_system
        .as_ref()
        .unwrap()
        .ingress_failure()
        .unwrap()
        .contains("overflow"));
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 4001 * 480);
    assert_eq!(
        out.system.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
}

#[test]
fn continuity_notice_preserves_all_consumers_and_survives_stop() {
    let (mut capture, mut out) = start("continuity").unwrap();
    capture.stop().unwrap();
    let warning = capture.continuity_warning().unwrap();
    assert!(warning.contains("麦克风 1 毫秒"), "{warning}");
    assert!(warning.contains("系统音频 3 毫秒"), "{warning}");
    assert!(warning.contains("已继续采集"), "{warning}");
    assert!(!warning.contains("capture_fault"));
    for (sequence, start, value, count) in [
        (0, 0, 0.25, 960),
        (1, 480, 0.0, 96),
        (2, 528, 0.5, 96),
        (3, 576, 0.75, 120),
    ] {
        let raw = out.microphone.try_next().unwrap();
        assert_eq!((raw.sequence, raw.start_sample), (sequence, start));
        assert_eq!(raw.samples, vec![value; count]);
        assert_eq!(raw, out.activity_microphone.try_next().unwrap());
        assert_eq!(
            raw,
            out.recognition_microphone
                .as_mut()
                .unwrap()
                .try_next()
                .unwrap()
        );
    }
    for (sequence, start, value, count) in
        [(0, 0, -0.5, 480), (1, 240, 0.0, 192), (2, 336, 0.0, 96)]
    {
        let raw = out.system.try_next().unwrap();
        assert_eq!((raw.sequence, raw.start_sample), (sequence, start));
        assert_eq!(raw.samples, vec![value; count]);
        assert_eq!(raw, out.activity_system.try_next().unwrap());
        assert_eq!(
            raw,
            out.recognition_system.as_mut().unwrap().try_next().unwrap()
        );
    }
    assert!(out.faults.try_recv().is_err());
}

#[test]
fn unmeasured_notice_does_not_invent_missing_audio() {
    let (mut capture, mut out) = start("unmeasured").unwrap();
    capture.stop().unwrap();
    assert!(capture.continuity_warning().is_none());
    assert!(out.faults.try_recv().is_err());
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 0);
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 480);
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 960);
    assert!(out.microphone.try_next().is_err());
}

#[test]
fn malformed_continuity_notice_is_fatal() {
    for mode in [
        "bad_notice",
        "bad_source",
        "short_notice",
        "zero_notice",
        "large_notice",
    ] {
        let (mut capture, mut out) = start(mode).unwrap();
        assert!(out
            .faults
            .blocking_recv()
            .unwrap()
            .contains("discontinuity"));
        assert!(capture.stop().is_err());
        assert!(capture.continuity_warning().is_none());
    }
}

pub(crate) fn recovered_tracks() -> WindowsCaptureOutputs {
    let (mut capture, mut out) = start("recovered").unwrap();
    capture.stop().unwrap();
    assert!(out.faults.try_recv().is_err());
    let warning = capture.continuity_warning().expect("preserve measured gap");
    assert!(warning.contains("麦克风 86.6 毫秒"), "{warning}");
    assert!(!warning.contains("系统音频"));
    out
}

#[test]
fn recovered_microphone_packet_and_next_pcm_reach_both_writers_and_asr_once() {
    let mut out = recovered_tracks();
    for (raw, activity, asr, expected) in [
        (
            &mut out.microphone,
            &mut out.activity_microphone,
            out.recognition_microphone.as_mut().unwrap(),
            [
                vec![0.25; 960],
                vec![0.; 4156 * 2],
                vec![0.5; 960],
                vec![0.75; 960],
            ]
            .concat(),
        ),
        (
            &mut out.system,
            &mut out.activity_system,
            out.recognition_system.as_mut().unwrap(),
            vec![-0.5; 12 * 960],
        ),
    ] {
        let mut actual = Vec::new();
        while let Ok(frame) = raw.try_next() {
            assert_eq!(frame.start_sample as usize * 2, actual.len());
            assert_eq!(frame, activity.try_next().unwrap());
            assert_eq!(frame, asr.try_next().unwrap());
            actual.extend(frame.samples);
        }
        assert_eq!(actual.len(), expected.len());
        assert!(actual == expected);
        assert!(activity.try_next().is_err());
        assert!(asr.try_next().is_err());
    }
}

#[test]
fn maximum_gap_is_bounded_and_drains_without_extra_wait() {
    let (mut capture, mut out) = start("maximum_gap").unwrap();
    let now = Instant::now();
    capture.stop().unwrap();
    assert!(now.elapsed() < Duration::from_secs(1));
    assert_eq!(out.microphone.try_next().unwrap().samples, vec![0.25; 960]);
    for i in 0..200 {
        let frame = out.microphone.try_next().unwrap();
        assert_eq!((frame.sequence, frame.start_sample), (i + 1, 480 + i * 480));
        assert_eq!(frame.samples, vec![0.; 960]);
    }
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 96480);
    assert!(capture.continuity_warning().unwrap().contains("2000 毫秒"));
    assert!(out.faults.try_recv().is_err());
}
