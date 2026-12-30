//! Keep WASAPI calls out of the process that owns the durable writers.
//! A blocked COM call cannot be cancelled safely by detaching its thread.
use super::{
    bounded_activity_frames, bounded_audio_frames, wasapi_clock::RATE, ActivityFrameSink,
    ActivityHealth, AudioFrame, AudioFrameSink, AudioFrameStream, AudioSource,
};
use anyhow::{anyhow, bail, Context, Result};
use std::{
    io::Write,
    process::Stdio,
    sync::{mpsc, Arc},
    thread,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdout, Command},
    sync::oneshot,
    time::timeout,
};

mod output;
pub(super) use output::PacketWriter;

#[cfg(windows)]
pub(super) const FLAG: &str = "--voice-wasapi-helper";
pub(super) const START: u8 = 1;
pub(super) const STOP: u8 = 2;
pub(super) const OPEN: u8 = b'O';
pub(super) const READY: u8 = b'R';
pub(super) const DONE: u8 = b'D';
pub(super) const LOCAL_CLOCK: u8 = b'L';
pub(super) const FAULT: u8 = b'E';
const DISCONTINUITY: u8 = b'C';
const MIC: u8 = b'M';
const SYSTEM: u8 = b'S';
const LIMIT: usize = 480 * 2 * 4;
const GRACE: Duration = Duration::from_secs(2);
#[cfg(windows)]
pub(super) const STARTUP: Duration = Duration::from_secs(10);

pub(super) fn packet(kind: u8, bytes: &[u8]) -> Result<()> {
    let mut out = std::io::stdout().lock();
    let len = u16::try_from(bytes.len())?.to_le_bytes();
    out.write_all(&[kind, len[0], len[1]])?;
    out.write_all(bytes)?;
    out.flush()?;
    Ok(())
}

pub(super) fn pcm(source: AudioSource, samples: &[f32]) -> Result<()> {
    let mut bytes = [0u8; LIMIT];
    for (slot, sample) in bytes.chunks_exact_mut(4).zip(samples) {
        slot.copy_from_slice(&sample.to_le_bytes());
    }
    packet(source_tag(source), &bytes[..samples.len() * 4])
}

fn source_tag(source: AudioSource) -> u8 {
    match source {
        AudioSource::Microphone => MIC,
        AudioSource::System => SYSTEM,
    }
}

// A fixed payload keeps the control stream bounded independently of recording length.
fn discontinuity(source: AudioSource, at_sample: u64, padded_frames: u64) -> Result<()> {
    let mut bytes = [0; 17];
    bytes[0] = source_tag(source);
    bytes[1..9].copy_from_slice(&at_sample.to_le_bytes());
    bytes[9..17].copy_from_slice(&padded_frames.to_le_bytes());
    packet(DISCONTINUITY, &bytes)
}

pub type WindowsCaptureFault = String;
pub struct WindowsCaptureOutputs {
    pub microphone: AudioFrameStream,
    pub system: AudioFrameStream,
    pub activity_microphone: AudioFrameStream,
    pub activity_system: AudioFrameStream,
    pub recognition_microphone: Option<AudioFrameStream>,
    pub recognition_system: Option<AudioFrameStream>,
    pub faults: tokio::sync::mpsc::Receiver<WindowsCaptureFault>,
}

struct Track {
    source: AudioSource,
    raw: AudioFrameSink,
    activity: ActivityFrameSink,
    asr: Option<AudioFrameSink>,
    sequence: u64,
    next: u64,
}
impl Track {
    fn push(&mut self, epoch: u64, bytes: &[u8]) -> Result<()> {
        if bytes.is_empty() || bytes.len() % 8 != 0 {
            bail!("invalid WASAPI stereo packet");
        }
        let samples = bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.push_samples(epoch, samples)
    }

    fn push_samples(&mut self, epoch: u64, samples: Vec<f32>) -> Result<()> {
        let frames = (samples.len() / 2) as u64;
        let ns = (u128::from(self.next) * 1_000_000_000 / u128::from(RATE)) as u64;
        let frame = AudioFrame {
            source: self.source,
            epoch,
            sequence: self.sequence,
            start_sample: self.next,
            captured_at_ns: ns,
            clock_error_ns: 0,
            media_position_ns: ns,
            sample_rate: RATE as u32,
            channels: 2,
            samples,
        };
        self.raw
            .try_push(frame.clone())
            .map_err(|_| anyhow!("{:?} raw audio queue unavailable", self.source))?;
        self.activity.push(&frame);
        if let Some(asr) = &self.asr {
            asr.try_push_recognition(frame);
        }
        self.sequence += 1;
        self.next += frames;
        Ok(())
    }
}

enum Shutdown {
    CancelStartup,
    Drain,
}

pub struct WindowsCaptureSession {
    padded_frames: [u64; 2],
    stop: Option<oneshot::Sender<Shutdown>>,
    finished: mpsc::Receiver<Result<[u64; 2]>>,
}

impl WindowsCaptureSession {
    #[cfg(windows)]
    pub fn start(
        epoch: u64,
        capacity: usize,
        recognize: bool,
    ) -> Result<(Self, WindowsCaptureOutputs)> {
        let mut command = Command::new(std::env::current_exe()?);
        command.arg(FLAG);
        Self::spawn(command, epoch, capacity, recognize, STARTUP)
    }
    fn spawn(
        command: Command,
        epoch: u64,
        capacity: usize,
        recognize: bool,
        startup: Duration,
    ) -> Result<(Self, WindowsCaptureOutputs)> {
        let health = Arc::new(ActivityHealth::default());
        let track = |source| {
            let queue = || bounded_audio_frames(capacity).map_err(|e| anyhow!("{e:?}"));
            let (raw, stream) = queue()?;
            let (activity, observer) =
                bounded_activity_frames(capacity, health.clone()).map_err(|e| anyhow!("{e:?}"))?;
            let (asr, recognition) = if recognize {
                let (s, r) = queue()?;
                (Some(s), Some(r))
            } else {
                (None, None)
            };
            Ok::<_, anyhow::Error>((
                Track {
                    source,
                    raw,
                    activity,
                    asr,
                    sequence: 0,
                    next: 0,
                },
                stream,
                observer,
                recognition,
            ))
        };
        let (mic, microphone, activity_microphone, recognition_microphone) =
            track(AudioSource::Microphone)?;
        let (sys, system, activity_system, recognition_system) = track(AudioSource::System)?;
        let (fault, faults) = tokio::sync::mpsc::channel(1);
        let (ready, started) = mpsc::channel();
        let (stop, request) = oneshot::channel();
        let (done, finished) = mpsc::channel();
        thread::Builder::new()
            .name("voice-wasapi-owner".into())
            .spawn(move || {
                // Only the owner updates these totals. Hand them back with the
                // normal drain acknowledgement, without locking the audio path.
                let mut padded_frames = [0; 2];
                let result = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(anyhow::Error::from)
                    .and_then(|rt| {
                        let result = rt.block_on(supervise(
                            command,
                            epoch,
                            [mic, sys],
                            &ready,
                            request,
                            &mut padded_frames,
                        ));
                        rt.shutdown_background();
                        result
                    });
                if let Err(error) = &result {
                    let detail = format!("{error:#}");
                    let _ = ready.send(Err(detail.clone()));
                    let _ = fault.try_send(detail);
                }
                let _ = done.send(result.map(|_| padded_frames));
            })?;
        let mut session = Self {
            padded_frames: [0; 2],
            stop: Some(stop),
            finished,
        };
        match started.recv_timeout(startup) {
            Ok(Ok(())) => Ok((
                session,
                WindowsCaptureOutputs {
                    microphone,
                    system,
                    activity_microphone,
                    activity_system,
                    recognition_microphone,
                    recognition_system,
                    faults,
                },
            )),
            Ok(Err(error)) => Err(anyhow!("Windows audio startup failed: {error}")),
            Err(reason) => {
                let cleanup = session.shutdown(Shutdown::CancelStartup);
                bail!(
                    "Windows audio startup timeout or owner lost ({reason:?}), cleanup={cleanup:?}"
                )
            }
        }
    }

    pub(crate) fn continuity_warning(&self) -> Option<String> {
        let mut tracks = Vec::new();
        for (name, frames) in ["麦克风", "系统音频"].into_iter().zip(self.padded_frames) {
            if frames > 0 {
                let ms = frames as f64 * 1000.0 / RATE as f64;
                let tenths = (ms * 10.0).round();
                tracks.push(if tenths == 0.0 {
                    format!("{name} 不足 0.1 毫秒")
                } else {
                    format!("{name} {} 毫秒", tenths / 10.0)
                });
            }
        }
        (!tracks.is_empty()).then(|| {
            format!(
                "音频短暂断续后已继续采集。为保持两路同步，已补入静音（{}）。",
                tracks.join("、")
            )
        })
    }

    pub fn stop(&mut self) -> Result<()> {
        self.shutdown(Shutdown::Drain)
    }
    fn shutdown(&mut self, request: Shutdown) -> Result<()> {
        let Some(stop) = self.stop.take() else {
            return Ok(());
        };
        let _ = stop.send(request);
        self.padded_frames = self
            .finished
            .recv_timeout(GRACE + Duration::from_secs(2))
            .context("WASAPI owner did not confirm shutdown")??;
        Ok(())
    }
}
impl Drop for WindowsCaptureSession {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

async fn supervise(
    mut command: Command,
    epoch: u64,
    mut tracks: [Track; 2],
    ready: &mpsc::Sender<Result<(), String>>,
    mut stop: oneshot::Receiver<Shutdown>,
    padded_frames: &mut [u64; 2],
) -> Result<()> {
    crate::office_process::configure(&mut command);
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .context("launch WASAPI helper")?;
    let pid = child.id().context("missing WASAPI child id")?;
    // The helper cannot open the microphone before the kill-on-close job owns it.
    let _owner = crate::office_process::ProcessTree::attach(&child)
        .map_err(|e| anyhow!("WASAPI process ownership: {}", e.message))?;
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    // Process creation may have finished after the caller's startup deadline.
    if !matches!(stop.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        bail!("WASAPI startup cancelled before opening devices");
    }
    diagnostic(pid, "start requested");
    input.write_all(&[START]).await?;
    input.flush().await?;
    let result = async {
        #[cfg(test)]
        {
            let mut banner = Vec::new();
            while !banner.ends_with(b"WASAPI_TEST\n") {
                banner.push(output.read_u8().await?);
                if banner.len() > 4096 {
                    bail!("unexpected test banner");
                }
            }
        }
        let mut bytes = [0; LIMIT];
        let (kind, len) = read_packet(&mut output, &mut bytes).await?;
        if kind != OPEN || len != 0 {
            bail!("missing WASAPI microphone start");
        }
        diagnostic(pid, "microphone opened");
        let (kind, len) = read_packet(&mut output, &mut bytes).await?;
        if kind != READY || len != 0 {
            bail!("missing WASAPI ready");
        }
        ready
            .send(Ok(()))
            .map_err(|_| anyhow!("WASAPI startup cancelled"))?;
        diagnostic(pid, "both tracks ready");
        loop {
            let (kind, len) = timeout(Duration::from_secs(3), read_packet(&mut output, &mut bytes))
                .await
                .context("WASAPI packet timeout")??;
            match kind {
                MIC => tracks[0].push(epoch, &bytes[..len])?,
                SYSTEM => tracks[1].push(epoch, &bytes[..len])?,
                DISCONTINUITY => {
                    if len != 17 {
                        bail!("invalid WASAPI discontinuity packet length");
                    }
                    let index = match bytes[0] {
                        MIC => 0,
                        SYSTEM => 1,
                        _ => bail!("invalid WASAPI discontinuity source"),
                    };
                    let at = u64::from_le_bytes(bytes[1..9].try_into().unwrap());
                    let padded = u64::from_le_bytes(bytes[9..17].try_into().unwrap());
                    if padded == 0
                        || padded > super::wasapi_clock::MAX_INTERRUPTION_FRAMES
                        || at != tracks[index].next
                        || at.checked_add(padded).is_none()
                    {
                        bail!("invalid WASAPI discontinuity position");
                    }
                    padded_frames[index] = padded_frames[index]
                        .checked_add(padded)
                        .context("WASAPI discontinuity total overflow")?;
                    // The helper sends one bounded run instead of up to 200
                    // synchronous pipe writes while it also owns the other device.
                    let mut remaining = padded;
                    while remaining > 0 {
                        let frames = remaining.min(480);
                        tracks[index].push_samples(epoch, vec![0.; frames as usize * 2])?;
                        remaining -= frames;
                    }
                }
                LOCAL_CLOCK if len == 1 => diagnostic(
                    pid,
                    if bytes[0] == 0 {
                        "microphone local clock"
                    } else {
                        "system local clock"
                    },
                ),
                DONE if len == 0 => return Ok::<(), anyhow::Error>(()),
                _ => bail!("invalid WASAPI packet type"),
            }
        }
    };
    tokio::pin!(result);
    let outcome = tokio::select! {
        completed = &mut result => completed.and_then(|_| Err(anyhow!("unexpected WASAPI shutdown"))),
        request = stop => {
            if matches!(request, Ok(Shutdown::Drain)) {
                diagnostic(pid, "stop requested");
                // Keep polling the same future: a partially read PCM frame must
                // not be lost or reinterpreted as a new header at stop time.
                timeout(GRACE, async {
                    input.write_all(&[STOP]).await?;
                    input.flush().await?;
                    result.await?;
                    let status = child.wait().await?;
                    if !status.success() { bail!("WASAPI exit {status}"); }
                    Ok(())
                }).await.unwrap_or_else(|_| Err(anyhow!("WASAPI shutdown timeout")))
            } else {
                Err(anyhow!("WASAPI startup cancelled"))
            }
        }
    };
    if outcome.is_err() && child.try_wait()?.is_none() {
        diagnostic(pid, "forced shutdown");
        timeout(Duration::from_secs(1), child.kill())
            .await
            .context("WASAPI reap timeout")??;
    }
    diagnostic(pid, "process exited, microphone released");
    outcome
}

async fn read_packet(
    output: &mut BufReader<ChildStdout>,
    bytes: &mut [u8; LIMIT],
) -> Result<(u8, usize)> {
    let kind = output.read_u8().await.context("WASAPI pipe closed")?;
    let len = output.read_u16_le().await? as usize;
    if len > LIMIT {
        bail!("oversized WASAPI packet");
    }
    output.read_exact(&mut bytes[..len]).await?;
    if kind == FAULT {
        bail!("{}", String::from_utf8_lossy(&bytes[..len]));
    }
    Ok((kind, len))
}

// Keep log I/O off the reader, particularly while the writer is under disk pressure.
// Only fixed lifecycle labels and process metadata are recorded, never PCM or device ids.
#[cfg(not(test))]
fn diagnostic(pid: u32, event: &'static str) {
    use std::{fs::OpenOptions, sync::LazyLock, time::SystemTime};
    static LOG: LazyLock<mpsc::SyncSender<String>> = LazyLock::new(|| {
        let (sender, lines) = mpsc::sync_channel::<String>(32);
        let _ = thread::Builder::new()
            .name("voice-device-log".into())
            .spawn(move || {
                let Ok(root) = crate::default_app_data_dir() else {
                    return;
                };
                let path = root.join("voice-device.log");
                for line in lines {
                    let append = path.metadata().is_ok_and(|m| m.len() < 256 * 1024);
                    if let Ok(mut file) = OpenOptions::new()
                        .create(true)
                        .write(true)
                        .append(append)
                        .truncate(!append)
                        .open(&path)
                    {
                        let _ = writeln!(file, "{line}");
                    }
                }
            });
        sender
    });
    let ms = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let _ = LOG.try_send(format!("{ms} WASAPI helper={pid} {event}"));
}

#[cfg(test)]
fn diagnostic(pid: u32, event: &'static str) {
    let _ = writeln!(std::io::stderr(), "WASAPI helper {pid} {event}");
}

#[cfg(test)]
pub(super) mod tests;
