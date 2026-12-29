//! Long-lived native ASR isolation. Audio crosses only bounded anonymous pipes.
use super::{local_asr::LocalAsrResult, recognition::UtteranceSegment};
use anyhow::{anyhow, bail, Context, Result};
use std::{
    io::{Read, Write},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
};

const FLAG: &str = "--voice-asr-helper";
const MAX_FRAME: usize = 2_000_000;
const MAX_SAMPLES: usize = 480_000;
const DEADLINE: Duration = Duration::from_secs(60);

pub(crate) struct Process {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    failed: bool,
}

impl Process {
    pub(crate) async fn start(cache: &Path) -> Result<Self> {
        Self::launch(&serde_json::to_vec(cache)?).await
    }

    async fn launch(request: &[u8]) -> Result<Self> {
        #[cfg(test)]
        let executable = std::env::var_os("PROJECT_MIND_TEST_ASR_HELPER_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or(std::env::current_exe()?);
        #[cfg(not(test))]
        let executable = std::env::current_exe()?;
        let mut command = Command::new(executable);
        command.arg(FLAG);
        let mut process = Self::spawn(&mut command)?;
        process.exchange(request, DEADLINE).await?;
        Ok(process)
    }

    pub(super) async fn start_vad() -> Result<Self> {
        #[cfg(not(test))]
        return Self::launch(b"silero").await;
        #[cfg(test)]
        {
            let mut child = tests::fixture("silero").await;
            child.exchange(b"silero", DEADLINE).await?;
            Ok(child)
        }
    }

    pub(super) async fn detect(
        &mut self,
        samples: &[f32],
    ) -> Result<super::recognition::Detection> {
        let request = if samples.is_empty() {
            vec![0] // EOF
        } else {
            samples.iter().flat_map(|v| v.to_le_bytes()).collect()
        };
        let response = self.exchange(&request, Duration::from_secs(3)).await?;
        Ok(serde_json::from_slice(&response)?)
    }

    fn spawn(command: &mut Command) -> Result<Self> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn().context("无法启动 SenseVoice 辅助进程")?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("SenseVoice stdin unavailable"))?;
        let output = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("SenseVoice stdout unavailable"))?;
        Ok(Self {
            child,
            input,
            output,
            failed: false,
        })
    }

    pub(crate) fn failed(&self) -> bool {
        self.failed
    }

    pub(crate) async fn recognize(&mut self, segment: UtteranceSegment) -> Result<LocalAsrResult> {
        let bytes = encode_segment(&segment)?;
        let response = self.exchange(&bytes, DEADLINE).await?;
        let text: String = match serde_json::from_slice(&response) {
            Ok(text) => text,
            Err(error) => {
                self.stop().await?;
                return Err(error).context("SenseVoice helper returned invalid text");
            }
        };
        Ok(LocalAsrResult {
            start_sample: segment.start_sample,
            end_sample: segment.end_sample(),
            text,
            forced_split: segment.forced_split,
        })
    }

    async fn exchange(&mut self, request: &[u8], deadline: Duration) -> Result<Vec<u8>> {
        if self.failed {
            bail!("SenseVoice 辅助进程已停止");
        }
        let result = tokio::time::timeout(deadline, async {
            if request.len() > MAX_FRAME {
                bail!("SenseVoice request exceeds frame limit");
            }
            self.input
                .write_all(&(request.len() as u32).to_le_bytes())
                .await?;
            self.input.write_all(request).await?;
            self.input.flush().await?;
            let length = self.output.read_u32_le().await? as usize;
            if length == 0 || length > MAX_FRAME {
                bail!("SenseVoice response exceeds frame limit");
            }
            let mut response = vec![0; length];
            self.output.read_exact(&mut response).await?;
            let (success, payload) = response.split_first().unwrap();
            if *success != 1 {
                bail!("SenseVoice: {}", String::from_utf8_lossy(payload));
            }
            Ok(payload.to_vec())
        })
        .await;
        let result = match result {
            Ok(result) => result,
            Err(_) => Err(anyhow!("SenseVoice 辅助进程超时")),
        };
        if result.is_err() {
            self.failed = true;
            // Kill and reap before the caller releases INFERENCE_GATE.
            self.stop().await?;
        }
        result
    }

    pub(crate) async fn stop(&mut self) -> Result<()> {
        self.failed = true;
        if self.child.try_wait()?.is_none() {
            self.child
                .start_kill()
                .context("无法停止 SenseVoice 辅助进程")?;
        }
        self.child
            .wait()
            .await
            .context("无法回收 SenseVoice 辅助进程")?;
        Ok(())
    }
}

fn encode_segment(segment: &UtteranceSegment) -> Result<Vec<u8>> {
    if segment.samples.is_empty() || segment.samples.len() > MAX_SAMPLES {
        bail!("invalid SenseVoice sample count");
    }
    let mut bytes = Vec::with_capacity(9 + segment.samples.len() * 4);
    bytes.extend_from_slice(&segment.start_sample.to_le_bytes());
    bytes.push(u8::from(segment.forced_split));
    for sample in &segment.samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(bytes)
}

fn decode_segment(bytes: &[u8]) -> Result<UtteranceSegment> {
    if bytes.len() <= 9
        || (bytes.len() - 9) % 4 != 0
        || (bytes.len() - 9) / 4 > MAX_SAMPLES
        || bytes[8] > 1
    {
        bail!("invalid SenseVoice audio frame");
    }
    let samples = bytes[9..]
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
        .collect::<Vec<_>>();
    if samples.iter().any(|sample| !sample.is_finite()) {
        bail!("invalid SenseVoice audio sample");
    }
    let start_sample = u64::from_le_bytes(bytes[..8].try_into().unwrap());
    start_sample
        .checked_add(samples.len() as u64)
        .ok_or_else(|| anyhow!("SenseVoice sample position overflow"))?;
    Ok(UtteranceSegment {
        start_sample,
        forced_split: bytes[8] == 1,
        samples,
    })
}

fn read_frame(input: &mut impl Read) -> Result<Vec<u8>> {
    let mut length = [0; 4];
    input.read_exact(&mut length)?;
    let length = u32::from_le_bytes(length) as usize;
    if length == 0 || length > MAX_FRAME {
        bail!("SenseVoice frame exceeds limit");
    }
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn respond(output: &mut impl Write, result: Result<Vec<u8>>) -> Result<()> {
    let (status, payload) = match result {
        Ok(payload) => (1u8, payload),
        Err(error) => (0, format!("{error:#}").into_bytes()),
    };
    if payload.len() + 1 > MAX_FRAME {
        bail!("SenseVoice response exceeds limit");
    }
    output.write_all(&((payload.len() + 1) as u32).to_le_bytes())?;
    output.write_all(&[status])?;
    output.write_all(&payload)?;
    output.flush()?;
    Ok(())
}

fn read_requests() -> Result<std::sync::mpsc::Receiver<Vec<u8>>> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("voice-asr-parent".into())
        .spawn(move || {
            let stdin = std::io::stdin();
            let mut input = stdin.lock();
            loop {
                match read_frame(&mut input) {
                    Ok(frame) => {
                        if sender.send(frame).is_err() {
                            return;
                        }
                    }
                    // EOF on parent crash must stop even a hung native decoder.
                    Err(_) => std::process::exit(1),
                }
            }
        })?;
    Ok(receiver)
}

fn execute() -> Result<()> {
    let receiver = read_requests()?;
    let request = receiver.recv()?;
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    if request == b"silero" {
        let mut vad = match super::recognition::Silero::new() {
            Ok(vad) => vad,
            Err(error) => return respond(&mut output, Err(error)),
        };
        respond(&mut output, Ok(Vec::new()))?;
        while let Ok(bytes) = receiver.recv() {
            let result = vad.detect(&bytes).and_then(|d| Ok(serde_json::to_vec(&d)?));
            respond(&mut output, result)?;
        }
        return Ok(());
    }
    let cache: std::path::PathBuf = serde_json::from_slice(&request)?;
    let recognizer = (|| {
        if !super::model_package::status(&cache).ready {
            bail!("SenseVoice model package is not verified");
        }
        super::local_asr::create_recognizer(&super::model_package::package_directory(&cache))
    })();
    let recognizer = match recognizer {
        Ok(recognizer) => {
            respond(&mut output, Ok(Vec::new()))?;
            recognizer
        }
        Err(error) => {
            respond(&mut output, Err(error))?;
            return Ok(());
        }
    };
    while let Ok(bytes) = receiver.recv() {
        let result = decode_segment(&bytes)
            .and_then(|segment| super::local_asr::recognize(&recognizer, segment))
            .and_then(|result| Ok(serde_json::to_vec(&result.text)?));
        respond(&mut output, result)?;
    }
    Ok(())
}

/// Runs before Tauri initialization; no devices or application windows are opened.
#[doc(hidden)]
pub fn helper_main() -> Option<i32> {
    let mut arguments = std::env::args_os().skip(1);
    if arguments.next().as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        return None;
    }
    if arguments.next().is_some() {
        return Some(2);
    }
    Some(match execute() {
        Ok(()) => 0,
        Err(_) => 1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const MODE: &str = "PROJECT_MIND_ASR_PROCESS_FIXTURE";

    #[test]
    fn helper_fixture() {
        let Ok(mode) = std::env::var(MODE) else {
            return;
        };
        let stdout = std::io::stdout();
        let mut output = stdout.lock();
        output.write_all(b"ASR_READY\n").unwrap();
        output.flush().unwrap();
        if mode == "silero" {
            drop(output);
            execute().unwrap();
            std::process::exit(0);
        }
        if mode == "parent-loss" {
            let requests = read_requests().unwrap();
            requests.recv().unwrap();
            std::thread::sleep(Duration::from_secs(10));
            std::process::exit(9);
        }
        let mut input = std::io::stdin().lock();
        if mode == "blocked-write" {
            std::thread::sleep(Duration::from_secs(10));
            std::process::exit(0);
        }
        let frame = read_frame(&mut input).unwrap();
        match mode.as_str() {
            "hang" => std::thread::sleep(Duration::from_secs(10)),
            "exit" => std::process::exit(7),
            "echo" => {
                decode_segment(&frame).unwrap();
                respond(&mut output, Ok(frame)).unwrap();
                // Pipe closure also reaches helpers while no model is running.
                let mut byte = [0];
                let _ = input.read(&mut byte);
            }
            _ => panic!("unknown fixture"),
        }
        std::process::exit(0);
    }

    pub(super) async fn fixture(mode: &str) -> Process {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "voice::asr_process::tests::helper_fixture",
                "--nocapture",
            ])
            .env(MODE, mode);
        let mut process = Process::spawn(&mut command).unwrap();
        // The Rust test harness writes its banner before entering the fixture.
        let mut banner = Vec::new();
        tokio::time::timeout(Duration::from_secs(3), async {
            while !banner.ends_with(b"ASR_READY\n") {
                banner.push(process.output.read_u8().await.unwrap());
                assert!(banner.len() < 4096);
            }
        })
        .await
        .unwrap();
        process
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    #[test]
    fn helper_timeout_kills_and_reaps_before_returning() {
        runtime().block_on(async {
            for mode in ["hang", "blocked-write"] {
                let mut process = fixture(mode).await;
                let request = if mode == "blocked-write" {
                    vec![0; MAX_FRAME]
                } else {
                    vec![0]
                };
                let started = std::time::Instant::now();
                let error = process
                    .exchange(&request, Duration::from_millis(150))
                    .await
                    .unwrap_err();
                assert!(error.to_string().contains("超时"));
                assert!(started.elapsed() < Duration::from_secs(3));
                assert!(
                    process.child.try_wait().unwrap().is_some(),
                    "must reap before releasing inference ownership"
                );
                assert!(process
                    .exchange(b"again", Duration::from_secs(1))
                    .await
                    .is_err());
            }
        });
    }

    #[test]
    fn helper_exit_propagates_without_waiting_for_inference_deadline() {
        runtime().block_on(async {
            let mut process = fixture("exit").await;
            let started = std::time::Instant::now();
            assert!(process
                .exchange(b"request", Duration::from_secs(5))
                .await
                .is_err());
            assert!(started.elapsed() < Duration::from_secs(3));
            assert_eq!(process.child.try_wait().unwrap().unwrap().code(), Some(7));
        });
    }

    #[test]
    fn bounded_pipe_transfers_samples_without_files_and_observes_parent_eof() {
        runtime().block_on(async {
            let mut process = fixture("echo").await;
            let segment = UtteranceSegment {
                start_sample: 123456,
                forced_split: true,
                samples: (0..MAX_SAMPLES)
                    .map(|i| (i as f32 / MAX_SAMPLES as f32) - 0.5)
                    .collect(),
            };
            let request = encode_segment(&segment).unwrap();
            let response = process
                .exchange(&request, Duration::from_secs(5))
                .await
                .unwrap();
            let received = decode_segment(&response).unwrap();
            assert_eq!(received.start_sample, segment.start_sample);
            assert_eq!(received.forced_split, segment.forced_split);
            assert_eq!(received.samples, segment.samples);
            drop(process.input);
            assert!(
                tokio::time::timeout(Duration::from_secs(2), process.child.wait())
                    .await
                    .unwrap()
                    .unwrap()
                    .success()
            );
        });
    }

    #[test]
    fn parent_pipe_loss_stops_helper_during_native_work() {
        runtime().block_on(async {
            let mut process = fixture("parent-loss").await;
            process.input.write_all(&1u32.to_le_bytes()).await.unwrap();
            process.input.write_all(&[0]).await.unwrap();
            process.input.flush().await.unwrap();
            drop(process.input);
            let status = tokio::time::timeout(Duration::from_secs(2), process.child.wait())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(
                status.code(),
                Some(1),
                "EOF watcher must stop a blocked native inference"
            );
        });
    }

    #[test]
    fn invalid_audio_frames_and_frame_budgets_are_rejected() {
        assert!(decode_segment(&[0; 9]).is_err());
        assert!(decode_segment(&[0; 10]).is_err());
        let mut bytes = vec![0; 9];
        bytes.extend_from_slice(&f32::NAN.to_le_bytes());
        assert!(decode_segment(&bytes).is_err());
        let mut frame = std::io::Cursor::new(((MAX_FRAME + 1) as u32).to_le_bytes());
        assert!(read_frame(&mut frame).is_err());
        assert!(encode_segment(&UtteranceSegment {
            start_sample: 0,
            forced_split: false,
            samples: vec![0.0; MAX_SAMPLES + 1]
        })
        .is_err());
    }
}
