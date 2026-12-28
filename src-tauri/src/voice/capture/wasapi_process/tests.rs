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
    pcm(AudioSource::Microphone, &[0.25; 960]).unwrap();
    pcm(AudioSource::System, &[-0.5; 480]).unwrap();
    if mode == "stream" {
        for i in 1..=2000 {
            let value = i as f32 / 2048.0;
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
        if mode == "stream" { 1999 } else { 4 },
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
        let mic = out.microphone.blocking_next().unwrap();
        let sys = out.system.blocking_next().unwrap();
        assert_eq!((mic.sequence, mic.start_sample), (i, i * 480));
        assert_eq!((sys.sequence, sys.start_sample), (i, i * 480 - 240));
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
    assert_eq!(out.microphone.try_next().unwrap().start_sample, 2001 * 480);
    assert_eq!(
        out.system.try_next(),
        Err(super::super::AudioReceiveError::Closed)
    );
}
