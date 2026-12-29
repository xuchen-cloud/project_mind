//! WASAPI shared capture. COM objects stay on one owner thread; raw tracks have
//! independent bounded queues. Real Windows device/installer acceptance is pending.
pub use super::wasapi_process::{
    WindowsCaptureFault, WindowsCaptureOutputs, WindowsCaptureSession,
};
use super::{
    wasapi_clock::{PacketClock, PacketTime, TimingFault, RATE},
    wasapi_process::{self as wire, packet, pcm},
    AudioSource,
};
use anyhow::{anyhow, Context, Result};
use std::{
    io::Read,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Media::Audio::*,
    System::{Com::*, Performance::*},
};

const CHANNELS: u16 = 2;

impl WindowsCaptureSession {
    // Only enumerate endpoints here. Opening either stream belongs to the helper.
    pub fn preflight() -> Result<()> {
        static GATE: super::preflight::PreflightGate = super::preflight::PreflightGate::new();
        let permit = GATE
            .enter()
            .context("Windows audio preflight is still in progress")?;
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("voice-endpoints".into())
            .spawn(move || {
                let result = (|| -> Result<()> {
                    let _com = Com::new()?;
                    unsafe {
                        let devices = CoCreateInstance::<_, IMMDeviceEnumerator>(
                            &MMDeviceEnumerator,
                            None,
                            CLSCTX_ALL,
                        )?;
                        devices.GetDefaultAudioEndpoint(eCapture, eConsole)?;
                        devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
                    }
                    Ok(())
                })();
                drop(permit);
                let _ = tx.send(result);
            })?;
        rx.recv_timeout(wire::STARTUP)
            .context("Windows audio preflight timed out or stopped")?
    }
}

pub fn helper_main() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(wire::FLAG)) {
        return None;
    }
    if args.next().is_some() {
        return Some(2);
    }
    Some(match execute() {
        Ok(()) => {
            if packet(wire::DONE, &[]).is_ok() {
                0
            } else {
                1
            }
        }
        Err(error) => {
            let detail = format!("{error:#}");
            let _ = packet(wire::FAULT, detail.as_bytes());
            1
        }
    })
}

fn execute() -> Result<()> {
    let mut byte = [0];
    std::io::stdin().read_exact(&mut byte)?;
    if byte != [wire::START] {
        return Err(anyhow!("invalid WASAPI start"));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    thread::Builder::new()
        .name("voice-wasapi-control".into())
        .spawn(move || {
            if std::io::stdin().read_exact(&mut byte).is_err() || byte != [wire::STOP] {
                std::process::exit(1);
            }
            signal.store(true, Ordering::Release);
        })?;
    run(&stop)
}

struct Com;
impl Com {
    fn new() -> Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        }
        Ok(Self)
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}
struct Track {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    device_id: String,
    source: AudioSource,
    started: bool,
    clock: PacketClock,
    next_sample: u64,
    sequence: u64,
    last_packet: Instant,
}
impl Drop for Track {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
fn device_id(device: &IMMDevice) -> Result<String> {
    unsafe {
        let id = device.GetId()?;
        let result = id.to_string();
        CoTaskMemFree(Some(id.0.cast()));
        Ok(result?)
    }
}
impl Track {
    fn new(devices: &IMMDeviceEnumerator, source: AudioSource) -> Result<Self> {
        unsafe {
            let device = devices
                .GetDefaultAudioEndpoint(
                    if source == AudioSource::Microphone {
                        eCapture
                    } else {
                        eRender
                    },
                    eConsole,
                )
                .with_context(|| format!("WASAPI {source:?} GetDefaultAudioEndpoint"))?;
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .with_context(|| format!("WASAPI {source:?} Activate"))?;
            let format = WAVEFORMATEX {
                wFormatTag: 3,
                nChannels: CHANNELS,
                nSamplesPerSec: RATE as u32,
                nAvgBytesPerSec: RATE as u32 * 8,
                nBlockAlign: 8,
                wBitsPerSample: 32,
                cbSize: 0,
            };
            let flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
                | if source == AudioSource::System {
                    AUDCLNT_STREAMFLAGS_LOOPBACK
                } else {
                    0
                };
            client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1_000_000, 0, &format, None)
                .with_context(|| format!("WASAPI {source:?} Initialize shared 48000 Hz stereo"))?;
            let capture = client
                .GetService::<IAudioCaptureClient>()
                .with_context(|| format!("WASAPI {source:?} GetService"))?;
            Ok(Self {
                client,
                capture,
                device_id: device_id(&device)?,
                source,
                started: false,
                clock: PacketClock::default(),
                next_sample: 0,
                sequence: 0,
                last_packet: Instant::now(),
            })
        }
    }
    fn stop(&mut self) -> Result<()> {
        if std::mem::take(&mut self.started) {
            unsafe { self.client.Stop() }
                .with_context(|| format!("WASAPI {:?} Stop", self.source))?;
        }
        Ok(())
    }
    fn send(&mut self, samples: &[f32]) -> Result<()> {
        for chunk in samples.chunks(480 * usize::from(CHANNELS)) {
            pcm(self.source, chunk)?;
            self.next_sample += chunk.len() as u64 / u64::from(CHANNELS);
            self.sequence += 1;
        }
        Ok(())
    }
    fn silence_to(&mut self, sample: u64) -> Result<()> {
        while self.next_sample < sample {
            self.send(&vec![
                0.0;
                (sample - self.next_sample).min(480) as usize
                    * usize::from(CHANNELS)
            ])?;
        }
        Ok(())
    }
    fn drain(&mut self, started: u64, frequency: i64) -> Result<()> {
        let mut batch = Vec::new();
        let mut batch_frames = 0_u64;
        unsafe {
            while self
                .capture
                .GetNextPacketSize()
                .with_context(|| format!("WASAPI {:?} GetNextPacketSize", self.source))?
                > 0
            {
                let (mut data, mut frames, mut flags, mut device_frame, mut timestamp) =
                    (std::ptr::null_mut(), 0, 0, 0, 0);
                self.capture
                    .GetBuffer(
                        &mut data,
                        &mut frames,
                        &mut flags,
                        Some(&mut device_frame),
                        Some(&mut timestamp),
                    )
                    .with_context(|| format!("WASAPI {:?} GetBuffer", self.source))?;
                // Silent WASAPI packets can have a null data pointer. Never dereference it.
                let samples = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    vec![0.0; frames as usize * 2]
                } else if data.is_null() {
                    self.capture
                        .ReleaseBuffer(frames)
                        .with_context(|| format!("WASAPI {:?} ReleaseBuffer", self.source))?;
                    return Err(anyhow!(
                        "WASAPI {:?} returned a null audio buffer (frames={frames}, flags={flags:#x})",
                        self.source
                    ));
                } else {
                    std::slice::from_raw_parts(data.cast::<f32>(), frames as usize * 2).to_vec()
                };
                self.capture
                    .ReleaseBuffer(frames)
                    .with_context(|| format!("WASAPI {:?} ReleaseBuffer", self.source))?;
                let now = qpc(frequency)?;
                let timing = PacketTime {
                    started,
                    now,
                    timestamp,
                    device_frame,
                    frames,
                    discontinuity: flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0,
                    timestamp_error: flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0,
                };
                batch_frames += u64::from(frames);
                if batch_frames > RATE * 2 {
                    return Err(anyhow!(
                        "WASAPI {:?} capture backlog exceeds two seconds",
                        self.source
                    ));
                }
                batch.push((timing, samples, flags));
            }
        }
        // Loopback omits silent periods. Microphone callbacks are continuous:
        // a delayed wakeup alone must not insert zeros into microphone PCM.
        if self.source == AudioSource::System && !batch.is_empty() {
            self.clock
                .begin_batch(started, qpc(frequency)?, batch_frames);
        }
        for (timing, samples, flags) in batch {
            let PacketTime {
                now,
                timestamp,
                device_frame,
                frames,
                ..
            } = timing;
            let was_local = self.clock.uses_local_time();
            let position = self.clock.place(timing, self.next_sample)
                    .map_err(|fault| {
                        let reason = match fault {
                            TimingFault::Interrupted => "audio timeline interrupted".into(),
                            TimingFault::Late(position) => format!("late audio packet at {position}"),
                        };
                        anyhow!(
                            "{:?} {reason} (now_qpc_100ns={now}, next_sample={}, frames={frames}, flags={flags:#x}, sequence={}, qpc_100ns={timestamp}, start_qpc_100ns={started}, device_frame={device_frame})",
                            self.source, self.next_sample, self.sequence
                        )
                    })?;
            if !was_local && self.clock.uses_local_time() {
                packet(
                    wire::LOCAL_CLOCK,
                    &[if self.source == AudioSource::Microphone {
                        0
                    } else {
                        1
                    }],
                )?;
            }
            self.silence_to(position)?;
            self.send(&samples)?;
            self.last_packet = Instant::now();
        }
        Ok(())
    }
}
fn qpc(frequency: i64) -> Result<u64> {
    let mut value = 0;
    unsafe {
        QueryPerformanceCounter(&mut value)?;
    }
    Ok((value as u128 * 10_000_000 / frequency as u128) as u64)
}
fn run(stop: &AtomicBool) -> Result<()> {
    let _com = Com::new()?;
    let devices = unsafe {
        CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)?
    };
    let mut mic = Track::new(&devices, AudioSource::Microphone)?;
    let mut sys = Track::new(&devices, AudioSource::System)?;
    let mut frequency = 0;
    unsafe {
        QueryPerformanceFrequency(&mut frequency)?;
    }
    let started = qpc(frequency)?;
    unsafe {
        mic.client.Start().context("WASAPI Microphone Start")?;
        mic.started = true;
        packet(wire::OPEN, &[])?;
        sys.clock = PacketClock::new(started, qpc(frequency)?);
        sys.client.Start().context("WASAPI System Start")?;
        sys.started = true;
    }
    packet(wire::READY, &[])?;
    let mut last_check = Instant::now();
    let mut last_tick = Instant::now();
    while !stop.load(Ordering::Acquire) {
        if last_tick.elapsed() > Duration::from_secs(2) {
            return Err(anyhow!(
                "Windows audio interrupted by sleep or scheduling delay"
            ));
        }
        last_tick = Instant::now();
        mic.drain(started, frequency)?;
        sys.drain(started, frequency)?;
        // Render endpoints may emit no callbacks while silent. Leave 100 ms for packet delivery.
        let elapsed = qpc(frequency)?.saturating_sub(started);
        sys.silence_to(elapsed.saturating_sub(1_000_000) * RATE / 10_000_000)?;
        if mic.last_packet.elapsed() > Duration::from_secs(2) {
            return Err(anyhow!("Windows microphone stopped delivering audio"));
        }
        if last_check.elapsed() > Duration::from_secs(1) {
            for track in [&mic, &sys] {
                let device = unsafe {
                    devices
                        .GetDefaultAudioEndpoint(
                            if track.source == AudioSource::Microphone {
                                eCapture
                            } else {
                                eRender
                            },
                            eConsole,
                        )
                        .with_context(|| {
                            format!("WASAPI {:?} check GetDefaultAudioEndpoint", track.source)
                        })?
                };
                if device_id(&device)? != track.device_id
                    || unsafe { device.GetState() }
                        .with_context(|| format!("WASAPI {:?} GetState", track.source))?
                        != DEVICE_STATE_ACTIVE
                {
                    return Err(anyhow!(
                        "Windows {:?} default audio device changed or disconnected",
                        track.source
                    ));
                }
            }
            last_check = Instant::now();
        }
        thread::sleep(Duration::from_millis(10));
    }
    mic.drain(started, frequency)?;
    sys.drain(started, frequency)?;
    mic.stop()?;
    sys.stop()?;
    Ok(())
}
