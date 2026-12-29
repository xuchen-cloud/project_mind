//! Live local recognition consumes copies of the captured tracks. Raw writers
//! retain their own queues and are never modified by mixing or VAD.
use super::{
    capture::{AudioFrame, AudioFrameStream, AudioSource},
    local_asr::{LocalAsrResult, LocalAsrWorker},
    recognition::{LocalSegmenter, UtteranceSegment},
    transcript_assembly::SentenceAssembler,
};
use anyhow::{anyhow, Result};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc,
    },
    thread,
};

const RATE: u64 = 16_000;
const VAD_FRAME: usize = 480;
const MAX_PENDING_FINALS: usize = 8;
const MAX_TRACK_LAG: usize = 3 * RATE as usize;

#[derive(Clone, Debug)]
pub struct TranscriptFinal {
    pub provider_key: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

pub enum RecognitionUpdate {
    Final(TranscriptFinal),
    // Sentence timestamps within one recognition result are display estimates.
    // Only the entire group has an authoritative end on the audio timeline.
    LocalBatch(Vec<TranscriptFinal>),
    Partial(String),
    CloudConnected { start_ms: u64 },
    CloudGap(String),
    CloudComplete,
    LiveSwitch,
    LiveDegraded,
    Covered { end_ms: u64 },
}

fn local_final(result: LocalAsrResult) -> TranscriptFinal {
    TranscriptFinal {
        provider_key: format!("local:{}", result.start_sample),
        start_ms: result.start_sample * 1_000 / RATE,
        end_ms: result.end_sample * 1_000 / RATE,
        text: result.text,
    }
}

// The recovery cursor is in whole milliseconds. A callback consumed here
// cannot be replayed by the live reader, including its fractional last ms.
fn replay_through(frame: &AudioFrame) -> Option<u64> {
    let frames = (frame.samples.len() as u128).checked_div(u128::from(frame.channels))?;
    let duration_ns = (frames * 1_000_000_000).checked_div(u128::from(frame.sample_rate))?;
    let end_ns = u128::from(frame.media_position_ns()) + duration_ns;
    Some(end_ns.div_ceil(1_000_000) as u64 * (RATE / 1000))
}

pub struct LiveLocalHandle {
    send_gate: Arc<std::sync::Mutex<()>>,
    retained: std::sync::Mutex<std::collections::VecDeque<Result<RecognitionUpdate>>>,
    degraded: Arc<AtomicBool>,
    control: Arc<AtomicU64>,
    results: mpsc::Receiver<Result<RecognitionUpdate>>,
    join: Option<thread::JoinHandle<Result<()>>>,
}

impl LiveLocalHandle {
    pub fn spawn(
        worker: LocalAsrWorker,
        microphone: AudioFrameStream,
        system: AudioFrameStream,
        epoch_offset_ms: u64,
    ) -> Result<Self> {
        Self::spawn_controlled(worker, microphone, system, epoch_offset_ms, true)
    }

    pub fn spawn_controlled(
        worker: LocalAsrWorker,
        microphone: AudioFrameStream,
        system: AudioFrameStream,
        epoch_offset_ms: u64,
        live_enabled: bool,
    ) -> Result<Self> {
        Self::spawn_loading(
            move || Ok(worker),
            microphone,
            system,
            epoch_offset_ms,
            live_enabled,
        )
    }

    pub(crate) fn spawn_loading(
        load: impl FnOnce() -> Result<LocalAsrWorker> + Send + 'static,
        microphone: AudioFrameStream,
        system: AudioFrameStream,
        epoch_offset_ms: u64,
        live_enabled: bool,
    ) -> Result<Self> {
        let (send, results) = mpsc::channel();
        let control = Arc::new(AtomicU64::new(u64::from(live_enabled)));
        let worker_control = Arc::clone(&control);
        let send_gate = Arc::new(std::sync::Mutex::new(()));
        let worker_send_gate = send_gate.clone();
        let degraded = Arc::new(AtomicBool::new(false));
        let worker_degraded = degraded.clone();
        let join = thread::Builder::new()
            .name("voice-live-local".into())
            .spawn(move || {
                let result = (|| -> Result<()> {
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()?;
                    let mut capture = CaptureReader::new(microphone, system);
                    let mut position = [0, 0];
                    if !live_enabled {
                        send.send(Ok(RecognitionUpdate::LiveSwitch)).ok();
                        // An audio-only interval must not start a native helper.
                        while worker_control.load(Ordering::SeqCst) & 1 == 0 {
                            let Some(frame) = runtime.block_on(capture.next(position)) else {
                                return Ok(());
                            };
                            let track = usize::from(frame.source == AudioSource::System);
                            position[track] = replay_through(&frame)
                                .ok_or_else(|| anyhow!("invalid captured audio format"))?;
                        }
                    }
                    let mut pipeline = Pipeline::new(load()?, send.clone(), epoch_offset_ms)?;
                    pipeline.control = worker_control;
                    pipeline.send_gate = worker_send_gate;
                    pipeline.degraded = worker_degraded.clone();
                    // Audio already consumed on either track cannot be recreated
                    // from the live queues. Replay through the later boundary.
                    pipeline.mixer = Mixer::local_at(position[0].max(position[1]));
                    pipeline.consume(capture, &runtime)
                })();
                if let Err(error) = &result {
                    worker_degraded.store(true, Ordering::SeqCst);
                    let _ = send.send(Err(anyhow!("{error:#}")));
                    let _ = send.send(Ok(RecognitionUpdate::LiveDegraded));
                }
                result
            })?;
        Ok(Self {
            degraded,
            send_gate,
            retained: std::sync::Mutex::new(std::collections::VecDeque::new()),
            control,
            results,
            join: Some(join),
        })
    }

    pub(crate) fn stopped(&self) -> bool {
        self.join
            .as_ref()
            .is_some_and(|thread| thread.is_finished())
    }

    pub fn degraded(&self) -> bool {
        self.degraded.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn pending_final_for_test(worker: LocalAsrWorker) -> Self {
        let (send, results) = mpsc::channel();
        let control = Arc::new(AtomicU64::new(1));
        let worker_control = control.clone();
        let send_gate = Arc::new(std::sync::Mutex::new(()));
        let worker_gate = send_gate.clone();
        let join = thread::spawn(move || {
            let mut pipeline = Pipeline::new(worker, send, 0)?;
            pipeline.control = worker_control;
            pipeline.send_gate = worker_gate;
            pipeline.submit(UtteranceSegment {
                start_sample: 0,
                samples: vec![0.2; 480],
                forced_split: false,
            })?;
            pipeline.finish_accepted()
        });
        Self {
            results,
            join: Some(join),
            control,
            send_gate,
            retained: std::sync::Mutex::new(VecDeque::new()),
            degraded: Arc::new(AtomicBool::new(false)),
        }
    }

    #[cfg(test)]
    pub(crate) fn queued_for_test(updates: Vec<RecognitionUpdate>) -> Self {
        let (send, results) = mpsc::channel();
        for update in updates {
            send.send(Ok(update)).unwrap();
        }
        Self {
            results,
            join: None,
            control: Arc::new(AtomicU64::new(5)),
            send_gate: Arc::default(),
            retained: Default::default(),
            degraded: Arc::default(),
        }
    }

    pub fn set_live_enabled(&self, enabled: bool) {
        let _gate = self
            .send_gate
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        self.degraded.store(false, Ordering::SeqCst);
        self.control
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |old| {
                Some(((old >> 1) + 1) * 2 + u64::from(enabled))
            })
            .ok();
        let mut retained = self
            .retained
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for result in self.results.try_iter() {
            // A subsequent final must never advance an unsealed, earlier gap.
            // Manual control supersedes only transient captions and suppression.
            if !matches!(
                result,
                Ok(RecognitionUpdate::Partial(_) | RecognitionUpdate::LiveDegraded)
            ) {
                retained.push_back(result);
            }
        }
    }

    pub fn live_enabled(&self) -> bool {
        self.control.load(Ordering::SeqCst) & 1 == 1
            && self.join.as_ref().is_some_and(|join| !join.is_finished())
    }

    pub fn retire(mut self) -> Vec<Result<RecognitionUpdate>> {
        self.set_live_enabled(false);
        let mut results = Vec::new();
        while let Some(result) = self.try_result() {
            results.push(result);
        }
        drop(self.join.take());
        results
    }

    pub fn try_result(&self) -> Option<Result<RecognitionUpdate>> {
        if let Some(result) = self
            .retained
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .pop_front()
        {
            return Some(result);
        }
        self.results.try_recv().ok()
    }

    pub fn finish(mut self) -> Vec<Result<RecognitionUpdate>> {
        let joined = self.join.take().expect("joined once").join();
        let mut results = Vec::new();
        while let Some(result) = self.try_result() {
            results.push(result);
        }
        if joined.is_err() {
            results.push(Err(anyhow!("local recognition thread panicked")));
        }
        results
    }
}

pub(crate) struct CaptureReader {
    microphone: AudioFrameStream,
    system: AudioFrameStream,
    microphone_open: bool,
    system_open: bool,
}

impl CaptureReader {
    pub(crate) fn new(microphone: AudioFrameStream, system: AudioFrameStream) -> Self {
        Self {
            microphone,
            system,
            microphone_open: true,
            system_open: true,
        }
    }

    pub(crate) async fn next(&mut self, track_ends: [u64; 2]) -> Option<AudioFrame> {
        while self.microphone_open || self.system_open {
            // Native callback sizes differ between tracks. Equal-probability
            // consumption of ready queues can advance one track by seconds
            // while the other track's matching audio is already queued.
            let microphone_first = track_ends[0] <= track_ends[1];
            let (source, frame) = if microphone_first {
                tokio::select! {
                    biased;
                    frame = self.microphone.next(), if self.microphone_open => (AudioSource::Microphone, frame),
                    frame = self.system.next(), if self.system_open => (AudioSource::System, frame),
                }
            } else {
                tokio::select! {
                    biased;
                    frame = self.system.next(), if self.system_open => (AudioSource::System, frame),
                    frame = self.microphone.next(), if self.microphone_open => (AudioSource::Microphone, frame),
                }
            };
            match (source, frame) {
                (_, Some(frame)) => return Some(frame),
                (AudioSource::Microphone, None) => self.microphone_open = false,
                (AudioSource::System, None) => self.system_open = false,
            }
        }
        None
    }
}

mod resampling;

pub(crate) struct Track {
    base: u64,
    samples: VecDeque<f32>,
    seen: bool,
    local: Option<resampling::LocalResampling>,
}

impl Track {
    pub(crate) fn new() -> Self {
        Self {
            base: 0,
            samples: VecDeque::new(),
            seen: false,
            local: None,
        }
    }
    pub(crate) fn end(&self) -> u64 {
        self.base + self.samples.len() as u64
    }

    pub(crate) fn push(&mut self, frame: AudioFrame) -> Result<()> {
        if frame.sample_rate == 0 || frame.channels == 0 {
            return Err(anyhow!("invalid captured audio format"));
        }
        let channels = usize::from(frame.channels);
        if !frame.samples.len().is_multiple_of(channels) {
            return Err(anyhow!("incomplete captured audio frame"));
        }
        if let Some(local) = &mut self.local {
            let mono: Vec<f32> = frame
                .samples
                .chunks_exact(channels)
                .map(|samples| samples.iter().sum::<f32>() / channels as f32)
                .collect();
            let (start, output) =
                local.push(frame.sample_rate, frame.media_position_ns(), &mono)?;
            self.append_local(start, output)?;
            self.seen = true;
            return Ok(());
        }
        let start = frame.media_position_ns().saturating_mul(RATE) / 1_000_000_000;
        let frames = frame.samples.len() / channels;
        let output_len = (frames as u64 * RATE / u64::from(frame.sample_rate)) as usize;
        let expected = self.end();
        if self.seen && start > expected.saturating_add(1) {
            return Err(anyhow!("recognition input has an audio gap"));
        }
        if start > expected {
            let gap = (start - expected) as usize;
            if gap > MAX_TRACK_LAG {
                return Err(anyhow!("capture track has a timestamp gap"));
            }
            self.samples.extend(std::iter::repeat_n(0.0, gap));
        }
        let skip = self.end().saturating_sub(start) as usize;
        for index in skip..output_len {
            let input = index * frame.sample_rate as usize / RATE as usize;
            let input = input.min(frames.saturating_sub(1));
            let mono = frame.samples[input * channels..(input + 1) * channels]
                .iter()
                .sum::<f32>()
                / channels as f32;
            self.samples.push_back(mono);
        }
        self.seen = true;
        if self.samples.len() > MAX_TRACK_LAG {
            return Err(anyhow!(
                "local recognition cannot keep up with both capture tracks"
            ));
        }
        Ok(())
    }

    fn append_local(&mut self, start: u64, output: Vec<f32>) -> Result<()> {
        let gap = start.saturating_sub(self.end());
        let skip = self.end().saturating_sub(start).min(output.len() as u64) as usize;
        if gap + self.samples.len() as u64 + (output.len() - skip) as u64 > MAX_TRACK_LAG as u64 {
            return Err(anyhow!(
                "local recognition cannot keep up with both capture tracks"
            ));
        }
        self.samples.extend(std::iter::repeat_n(0.0, gap as usize));
        self.samples.extend(output.into_iter().skip(skip));
        Ok(())
    }

    fn flush_local(&mut self) {
        if let Some(local) = &mut self.local {
            let (start, output) = local.finish();
            // Input push already enforces the queue budget. Only the bounded
            // filter context remains here, and finish immediately drains it.
            let skip = self.end().saturating_sub(start).min(output.len() as u64) as usize;
            self.samples.extend(output.into_iter().skip(skip));
        }
    }

    pub(crate) fn take_vad_frame(&mut self) -> Option<(u64, Vec<f32>)> {
        if self.samples.len() < VAD_FRAME {
            return None;
        }
        let samples = self.take(VAD_FRAME);
        Some((self.base * 1_000 / RATE, samples))
    }

    fn take(&mut self, count: usize) -> Vec<f32> {
        self.base += count as u64;
        self.samples.drain(..count).collect()
    }
}

pub(crate) struct Mixer {
    microphone: Track,
    system: Track,
    next_sample: u64,
}

impl Mixer {
    pub(crate) fn new() -> Self {
        Self {
            microphone: Track::new(),
            system: Track::new(),
            next_sample: 0,
        }
    }
    pub(crate) fn new_at(start: u64) -> Self {
        let mut mixer = Self::new();
        mixer.microphone.base = start;
        mixer.system.base = start;
        mixer.next_sample = start;
        mixer
    }
    pub(crate) fn local_at(start: u64) -> Self {
        let mut mixer = Self::new_at(start);
        mixer.microphone.local = Some(resampling::LocalResampling::new());
        mixer.system.local = Some(resampling::LocalResampling::new());
        mixer
    }
    pub(crate) fn finish(&mut self) -> Vec<f32> {
        self.finish_tracks()
            .iter()
            .map(super::recognition::mix)
            .collect()
    }

    fn finish_tracks(&mut self) -> Vec<[f32; 2]> {
        self.microphone.flush_local();
        self.system.flush_local();
        let count = self.microphone.samples.len().max(self.system.samples.len());
        (0..count)
            .map(|_| {
                [
                    self.microphone.samples.pop_front().unwrap_or(0.0),
                    self.system.samples.pop_front().unwrap_or(0.0),
                ]
            })
            .collect()
    }

    pub(crate) fn push(&mut self, frame: AudioFrame) -> Result<Vec<(u64, Vec<f32>)>> {
        self.push_with(frame, |pair| super::recognition::mix(&pair))
    }

    fn push_with<T>(
        &mut self,
        frame: AudioFrame,
        convert: impl Fn([f32; 2]) -> T,
    ) -> Result<Vec<(u64, Vec<T>)>> {
        match frame.source {
            AudioSource::Microphone => self.microphone.push(frame)?,
            AudioSource::System => self.system.push(frame)?,
        }
        let mut ready = Vec::new();
        while self.microphone.seen
            && self.system.seen
            && self.microphone.samples.len() >= VAD_FRAME
            && self.system.samples.len() >= VAD_FRAME
        {
            let mic = self.microphone.take(VAD_FRAME);
            let system = self.system.take(VAD_FRAME);
            let mixed = mic
                .into_iter()
                .zip(system)
                .map(|(a, b)| convert([a, b]))
                .collect();
            ready.push((self.next_sample, mixed));
            self.next_sample += VAD_FRAME as u64;
        }
        Ok(ready)
    }
}

struct Inference {
    answer: mpsc::Receiver<Result<LocalAsrResult>>,
    generation: u64,
}

struct Pipeline {
    send_gate: Arc<std::sync::Mutex<()>>,
    degraded: Arc<AtomicBool>,
    control: Arc<AtomicU64>,
    generation: u64,
    connected_pending: bool,
    covered_ms: u64,
    mixer: Mixer,
    segmenter: Option<LocalSegmenter>,
    worker: LocalAsrWorker,
    in_flight: Option<Inference>,
    pending_finals: VecDeque<UtteranceSegment>,
    assembler: SentenceAssembler,
    staged: Vec<LocalAsrResult>,
    results: mpsc::Sender<Result<RecognitionUpdate>>,
    epoch_offset_ms: u64,
}

impl Pipeline {
    fn new(
        worker: LocalAsrWorker,
        results: mpsc::Sender<Result<RecognitionUpdate>>,
        epoch_offset_ms: u64,
    ) -> Result<Self> {
        Ok(Self {
            send_gate: Arc::new(std::sync::Mutex::new(())),
            degraded: Arc::new(AtomicBool::new(false)),
            control: Arc::new(AtomicU64::new(1)),
            generation: 1,
            connected_pending: true,
            covered_ms: 0,
            mixer: Mixer::local_at(0),
            segmenter: None,
            worker,
            in_flight: None,
            pending_finals: VecDeque::new(),
            assembler: SentenceAssembler::new(),
            staged: Vec::new(),
            results,
            epoch_offset_ms,
        })
    }

    fn consume(
        mut self,
        mut capture: CaptureReader,
        runtime: &tokio::runtime::Runtime,
    ) -> Result<()> {
        loop {
            let ends = [self.mixer.microphone.end(), self.mixer.system.end()];
            let frame = match runtime.block_on(async {
                tokio::time::timeout(std::time::Duration::from_millis(20), capture.next(ends)).await
            }) {
                Ok(frame) => frame,
                Err(_) => {
                    if let Err(error) = self.poll() {
                        self.degrade(error)?;
                    }
                    continue;
                }
            };
            let Some(frame) = frame else { break };
            let consumed = replay_through(&frame);
            if let Err(error) = self.feed(frame) {
                self.degrade(error)?;
                // Track::push reports malformed PCM. Without a duration only
                // the previous, valid track boundaries are known.
                let end = consumed.unwrap_or_default().max(ends[0]).max(ends[1]);
                self.mixer = Mixer::local_at(end.div_ceil(16) * 16);
            }
        }
        self.finish()
    }

    fn feed(&mut self, frame: AudioFrame) -> Result<()> {
        self.poll()?;
        for (start_sample, samples) in self.mixer.push_with(frame, |pair| pair)? {
            self.feed_mixed(start_sample, &samples)?;
        }
        Ok(())
    }

    fn feed_mixed(&mut self, start_sample: u64, samples: &[[f32; 2]]) -> Result<()> {
        self.sync_control()?;
        if self.generation & 1 == 0 {
            return Ok(());
        }
        if self.connected_pending {
            let _gate = self.send_gate.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation != self.control.load(Ordering::SeqCst) {
                return Ok(());
            }
            self.results
                .send(Ok(RecognitionUpdate::CloudConnected {
                    start_ms: self.epoch_offset_ms + start_sample * 1000 / RATE,
                }))
                .ok();
            self.connected_pending = false;
        }
        if self.segmenter.is_none() {
            self.segmenter = Some(LocalSegmenter::new()?);
        }
        let detector = self.segmenter.as_mut().unwrap();
        let segment = detector.push_tracks(start_sample, samples)?;
        let end_ms = self.epoch_offset_ms + detector.resume_at() / 16;
        if let Some(segment) = segment {
            self.submit(segment)?;
        } else if self.in_flight.is_none() && self.pending_finals.is_empty() {
            let gate = self.send_gate.clone();
            let _gate = gate.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation != self.control.load(Ordering::SeqCst) {
                return Ok(());
            }
            // No subsequent segment can overlap the cut once its samples
            // have left VAD lookback. Don't wait for another speaker to flush.
            if self
                .assembler
                .pending_end()
                .is_some_and(|cut| end_ms * 16 >= cut)
            {
                self.publish_complete()?;
            }
            if self.assembler.pending_start().is_none() && end_ms >= self.covered_ms + 1000 {
                self.results
                    .send(Ok(RecognitionUpdate::Covered { end_ms }))
                    .ok();
                self.covered_ms = end_ms;
            }
        }
        Ok(())
    }

    fn submit(&mut self, mut segment: UtteranceSegment) -> Result<()> {
        // A control change during VAD I/O must not relabel an old segment.
        let generation = self.generation;
        self.poll()?;
        if self.generation != generation || self.generation & 1 == 0 {
            return Ok(());
        }
        if self.pending_finals.len() >= MAX_PENDING_FINALS {
            return self.disable_generation(None);
        }
        segment.start_sample += self.epoch_offset_ms * RATE / 1_000;
        self.pending_finals.push_back(segment);
        self.dispatch()
    }

    fn dispatch(&mut self) -> Result<()> {
        if self.in_flight.is_some() {
            return Ok(());
        }
        if let Some(segment) = self.pending_finals.pop_front() {
            self.in_flight = Some(Inference {
                answer: self
                    .worker
                    .submit_controlled(segment, Some((self.control.clone(), self.generation)))?,
                generation: self.generation,
            });
        }
        Ok(())
    }

    fn sync_control(&mut self) -> Result<()> {
        let generation = self.control.load(Ordering::SeqCst);
        if generation != self.generation {
            self.assembler = SentenceAssembler::new();
            self.staged.clear();
            self.segmenter = None;
            self.pending_finals.clear();
            self.generation = generation;
            self.connected_pending = generation & 1 == 1;
            self.results.send(Ok(RecognitionUpdate::LiveSwitch)).ok();
            self.results
                .send(Ok(RecognitionUpdate::Partial(String::new())))
                .ok();
        }
        Ok(())
    }

    fn poll(&mut self) -> Result<()> {
        self.sync_control()?;
        let result = match self.in_flight.as_ref() {
            Some(work) => match work.answer.try_recv() {
                Ok(result) => Some(result),
                Err(mpsc::TryRecvError::Empty) => None,
                Err(mpsc::TryRecvError::Disconnected) => {
                    if self
                        .in_flight
                        .as_ref()
                        .is_some_and(|work| work.generation != self.generation)
                    {
                        self.in_flight = None;
                        None
                    } else {
                        return Err(anyhow!("SenseVoice worker closed"));
                    }
                }
            },
            None => None,
        };
        if let Some(result) = result {
            let work = self
                .in_flight
                .take()
                .expect("result has an in-flight request");
            self.accept(work, result)?;
        }
        self.dispatch()
    }

    fn degrade(&mut self, error: anyhow::Error) -> Result<()> {
        self.disable_generation(Some(error))
    }

    fn disable_generation(&mut self, error: Option<anyhow::Error>) -> Result<()> {
        {
            // Serialize with manual toggles, including publication. Never hold
            // this lock while stopping a helper or waiting on its pipe.
            let _gate = self.send_gate.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation & 1 == 0 || self.control.load(Ordering::SeqCst) != self.generation {
                return Ok(());
            }
            self.control.store(self.generation & !1, Ordering::SeqCst);
            self.degraded.store(true, Ordering::SeqCst);
            if let Some(error) = error {
                self.results
                    .send(Err(error))
                    .map_err(|_| anyhow!("Transcript receiver closed"))?;
            }
            self.results
                .send(Ok(RecognitionUpdate::LiveDegraded))
                .map_err(|_| anyhow!("Transcript receiver closed"))?;
        }
        self.sync_control()
    }

    fn accept(&mut self, work: Inference, result: Result<LocalAsrResult>) -> Result<()> {
        if work.generation != self.generation {
            return Ok(());
        }
        match result {
            Ok(result) => {
                let gate = self.send_gate.clone();
                let _gate = gate.lock().unwrap_or_else(|error| error.into_inner());
                if work.generation != self.control.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let end = result.end_sample;
                self.staged.extend(self.assembler.push(result));
                // Do not acknowledge a character-proportional timestamp while
                // the rest of the same audio is still in memory. A switch can
                // safely discard this group and replay it from the saved WAV.
                let bounded = self.staged.first().is_some_and(|first| {
                    end.saturating_sub(first.start_sample)
                        >= super::transcript_assembly::HARD_LIMIT_SAMPLES
                });
                if bounded || self.assembler.pending_start().is_none() {
                    self.publish_complete()?;
                }
            }
            Err(error) => self.degrade(error)?,
        }
        Ok(())
    }

    fn publish_complete(&mut self) -> Result<()> {
        self.staged.extend(self.assembler.finish());
        let update = match self.staged.len() {
            0 => return Ok(()),
            1 => RecognitionUpdate::Final(local_final(self.staged.pop().unwrap())),
            _ => RecognitionUpdate::LocalBatch(self.staged.drain(..).map(local_final).collect()),
        };
        self.results
            .send(Ok(update))
            .map_err(|_| anyhow!("Transcript receiver closed"))
    }

    fn finish(mut self) -> Result<()> {
        let finalization: Result<()> = (|| {
            let tail_start = self.mixer.next_sample;
            let tail = self.mixer.finish_tracks();
            for (index, samples) in tail.chunks(VAD_FRAME).enumerate() {
                self.feed_mixed(tail_start + (index * VAD_FRAME) as u64, samples)?;
            }
            self.sync_control()?;
            if let Some(mut detector) = self.segmenter.take() {
                if let Some(segment) = detector.flush()? {
                    self.submit(segment)?;
                }
            }
            Ok(())
        })();
        let drained = self.finish_accepted();
        match (finalization, drained) {
            (Ok(()), result) | (result, Ok(())) => result,
            (Err(error), Err(drain_error)) => Err(anyhow!(
                "{error}; draining accepted Transcript also failed: {drain_error}"
            )),
        }
    }

    fn finish_accepted(mut self) -> Result<()> {
        let outcome = (|| -> Result<()> {
            while self.in_flight.is_some() || !self.pending_finals.is_empty() {
                self.sync_control()?;
                self.dispatch()?;
                if let Some(work) = self.in_flight.take() {
                    match work.answer.recv() {
                        Ok(result) => self.accept(work, result)?,
                        Err(_) if work.generation != self.control.load(Ordering::SeqCst) => {}
                        Err(_) => {
                            return Err(anyhow!(
                                "SenseVoice worker closed while draining Transcript"
                            ))
                        }
                    }
                }
            }
            let gate = self.send_gate.clone();
            let _gate = gate.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation == self.control.load(Ordering::SeqCst) {
                self.publish_complete()?;
            }
            self.results
                .send(Ok(RecognitionUpdate::Partial(String::new())))
                .map_err(|_| anyhow!("Transcript receiver closed"))?;
            Ok(())
        })();
        let shutdown = self.worker.shutdown_and_wait();
        outcome.and(shutdown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::capture::SourceTimeline;

    fn callback_frames(
        source: AudioSource,
        sample_rate: u32,
        channels: u16,
        start_sample: u64,
        samples: &[f32],
        callback_samples: usize,
    ) -> Vec<AudioFrame> {
        let mut timeline = SourceTimeline::new(source, 1, 0, sample_rate, channels).unwrap();
        let mut consumed = 0;
        samples
            .chunks(callback_samples * usize::from(channels))
            .map(|chunk| {
                let captured_at =
                    (start_sample + consumed) * 1_000_000_000 / u64::from(sample_rate);
                let frame = timeline.stamp(captured_at, chunk.to_vec()).unwrap();
                consumed += (chunk.len() / usize::from(channels)) as u64;
                frame
            })
            .collect()
    }

    fn interleave_callbacks(mut frames: Vec<AudioFrame>) -> Vec<AudioFrame> {
        frames.sort_by_key(|frame| {
            frame.media_position_ns()
                + (frame.samples.len() / usize::from(frame.channels)) as u64 * 1_000_000_000
                    / u64::from(frame.sample_rate)
        });
        frames
    }

    #[test]
    fn confirmed_sentences_are_published_together_at_the_actual_end_of_speech() {
        let mut result_texts = ["大家好。预算不要改。", "要改之前先开会。"].into_iter();
        let worker = LocalAsrWorker::for_test(move |segment| {
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: result_texts.next().unwrap().into(),
                forced_split: segment.forced_split,
            })
        });
        let (send, receive) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        for (start, end, forced) in [(0, 198400, true), (192800, 256000, false)] {
            pipeline
                .submit(UtteranceSegment {
                    start_sample: start,
                    samples: vec![0.1; (end - start) as usize],
                    forced_split: forced,
                })
                .unwrap();
        }
        pipeline.finish_accepted().unwrap();
        let RecognitionUpdate::LocalBatch(rows) = receive.recv().unwrap().unwrap() else {
            panic!("expected a single atomic group");
        };
        assert_eq!(
            rows.iter().map(|row| row.text.as_str()).collect::<Vec<_>>(),
            ["大家好。", "预算不要改之前先开会。"]
        );
        assert_eq!((rows[0].start_ms, rows[1].end_ms), (0, 16000));
        assert_eq!(rows[0].end_ms, rows[1].start_ms);
    }

    #[test]
    fn first_enable_leaves_both_discarded_prefixes_to_replay() {
        use super::super::capture::{bounded_audio_frames, AudioIngressError};
        for first in [AudioSource::Microphone, AudioSource::System] {
            let (mic, microphone) = bounded_audio_frames(1).unwrap();
            let (sys, system) = bounded_audio_frames(1).unwrap();
            let (ahead, behind, other) = if first == AudioSource::Microphone {
                (mic, sys, AudioSource::System)
            } else {
                (sys, mic, AudioSource::Microphone)
            };
            let worker = LocalAsrWorker::for_test(|_| panic!("silent suffix"));
            let live =
                LiveLocalHandle::spawn_controlled(worker, microphone, system, 0, false).unwrap();
            let mut a = SourceTimeline::new(first, 1, 0, 48000, 2).unwrap();
            let mut b = SourceTimeline::new(other, 1, 0, 48000, 2).unwrap();
            let send = |tx: &super::super::capture::AudioFrameSink, mut frame: AudioFrame| {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                loop {
                    match tx.try_push(frame) {
                        Ok(()) => break,
                        Err(AudioIngressError::Backpressure(item)) => {
                            assert!(std::time::Instant::now() < deadline);
                            frame = item;
                            std::thread::yield_now();
                        }
                        Err(_) => panic!("ASR stopped"),
                    }
                }
            };
            // Capacity one proves the first callback has been consumed while off.
            send(&ahead, a.stamp(0, vec![0.25; 96000]).unwrap());
            send(&ahead, a.stamp(1_000_000_000, vec![0.; 960]).unwrap());
            live.set_live_enabled(true);
            send(&behind, b.stamp(0, vec![0.; 87360]).unwrap());
            send(&behind, b.stamp(910_000_000, vec![0.; 19200]).unwrap());
            send(&ahead, a.stamp(1_010_000_000, vec![0.; 9600]).unwrap());
            drop((ahead, behind));
            let boundaries = live
                .finish()
                .into_iter()
                .map(Result::unwrap)
                .filter_map(|u| match u {
                    RecognitionUpdate::CloudConnected { start_ms } => Some(start_ms),
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(boundaries.len(), 1);
            assert!(
                (1000..=1010).contains(&boundaries[0]),
                "{first:?} {boundaries:?}"
            );
        }
    }

    #[test]
    fn invalid_callback_cannot_panic_or_advance_recovery() {
        let mut timeline = SourceTimeline::new(AudioSource::Microphone, 1, 0, 48_000, 2).unwrap();
        let mut frame = timeline.stamp(0, vec![0.; 1024]).unwrap();
        assert_eq!(replay_through(&frame), Some(11 * 16));
        frame.sample_rate = 0;
        assert_eq!(replay_through(&frame), None);
        frame.sample_rate = 48_000;
        frame.channels = 0;
        assert_eq!(replay_through(&frame), None);
    }

    #[test]
    fn stale_detector_timeout_cannot_disable_reenabled_transcription() {
        let worker = LocalAsrWorker::for_test(|_| panic!("no speech"));
        let (tx, rx) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, tx, 0).unwrap();
        pipeline.control.store(5, Ordering::SeqCst);
        pipeline.degrade(anyhow!("old detector timeout")).unwrap();
        assert_eq!(pipeline.control.load(Ordering::SeqCst), 5);
        assert!(!pipeline.degraded.load(Ordering::SeqCst));
        pipeline.feed_mixed(16000, &[[0., 0.]; VAD_FRAME]).unwrap();
        assert!(rx
            .try_iter()
            .map(Result::unwrap)
            .all(|u| !matches!(u, RecognitionUpdate::LiveDegraded)));
    }

    #[test]
    fn live_switch_cannot_acknowledge_an_estimated_sentence_boundary() {
        let worker = LocalAsrWorker::for_test(|_| panic!("injected result"));
        let (tx, rx) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, tx, 0).unwrap();
        let (_, answer) = mpsc::channel();
        pipeline
            .accept(
                Inference {
                    answer,
                    generation: 1,
                },
                Ok(LocalAsrResult {
                    start_sample: 0,
                    end_sample: 198400,
                    text: "大家好。预算不要改。".into(),
                    forced_split: true,
                }),
            )
            .unwrap();
        pipeline.control.store(2, Ordering::SeqCst);
        pipeline.finish_accepted().unwrap();
        assert!(rx.try_iter().map(Result::unwrap).all(|u| !matches!(
            u,
            RecognitionUpdate::Final(_)
                | RecognitionUpdate::LocalBatch(_)
                | RecognitionUpdate::Covered { .. }
        )));
    }

    #[test]
    fn disabled_interval_never_starts_a_model() {
        let (mic, microphone) = super::super::capture::bounded_audio_frames(1).unwrap();
        let (sys, system) = super::super::capture::bounded_audio_frames(1).unwrap();
        let handle = LiveLocalHandle::spawn_loading(
            || panic!("disabled ASR was loaded"),
            microphone,
            system,
            0,
            false,
        )
        .unwrap();
        drop((mic, sys));
        let results = handle.finish();
        assert!(matches!(
            results.as_slice(),
            [Ok(RecognitionUpdate::LiveSwitch)]
        ));
    }

    #[test]
    fn failed_final_disables_later_finals_so_acknowledgement_cannot_skip_failed_audio() {
        let (release, wait) = mpsc::channel();
        let (started, starts) = mpsc::channel();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = calls.clone();
        let worker = LocalAsrWorker::for_test(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            started.send(()).unwrap();
            wait.recv().unwrap();
            Err(anyhow!("real inference failure"))
        });
        let (send, results) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        pipeline
            .submit(UtteranceSegment {
                start_sample: 0,
                samples: vec![0.2; 16000],
                forced_split: false,
            })
            .unwrap();
        starts
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        pipeline
            .submit(UtteranceSegment {
                start_sample: 16000,
                samples: vec![0.2; 16000],
                forced_split: false,
            })
            .unwrap();
        release.send(()).unwrap();
        pipeline.finish_accepted().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let updates = results.try_iter().collect::<Vec<_>>();
        assert!(updates.iter().any(|update| matches!(update, Err(error) if error.to_string().contains("real inference failure"))));
        assert!(updates
            .iter()
            .any(|update| matches!(update, Ok(RecognitionUpdate::LiveSwitch))));
        assert!(updates
            .iter()
            .any(|update| matches!(update, Ok(RecognitionUpdate::LiveDegraded))));
        assert!(!updates
            .iter()
            .any(|update| matches!(update, Ok(RecognitionUpdate::Final(_)))));
    }

    #[test]
    fn rapid_off_on_records_gap_before_resuming_and_discards_old_work() {
        let worker = LocalAsrWorker::for_test(|_| panic!("disabled work must not run"));
        let (send, receive) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 2000).unwrap();
        pipeline.control.store(4, Ordering::SeqCst);
        pipeline.control.store(7, Ordering::SeqCst);
        pipeline.feed_mixed(16000, &[[0., 0.]; VAD_FRAME]).unwrap();
        let updates = receive.try_iter().map(Result::unwrap).collect::<Vec<_>>();
        assert!(matches!(
            updates.first(),
            Some(RecognitionUpdate::LiveSwitch)
        ));
        assert!(updates
            .iter()
            .any(|update| matches!(update, RecognitionUpdate::CloudConnected { start_ms: 3000 })));
        pipeline.finish().unwrap();
    }

    #[test]
    fn disabled_live_runs_no_final_or_preview_inference() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = calls.clone();
        let worker = LocalAsrWorker::for_test(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            unreachable!()
        });
        let (send, _receive) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        pipeline.control.store(0, Ordering::SeqCst);
        for index in 0..200 {
            pipeline
                .feed_mixed(index * VAD_FRAME as u64, &[[0.8, 0.]; VAD_FRAME])
                .unwrap();
        }
        pipeline.finish().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn slow_recognition_does_not_block_capture_pipeline_and_drains_at_eof() {
        let worker = LocalAsrWorker::for_test(|segment| {
            thread::sleep(std::time::Duration::from_millis(200));
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: "保留转写。".into(),
                forced_split: false,
            })
        });
        let (send, results) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        let started = std::time::Instant::now();
        pipeline
            .submit(UtteranceSegment {
                start_sample: 0,
                samples: vec![0.0; 16000],
                forced_split: false,
            })
            .unwrap();
        let elapsed = started.elapsed();
        pipeline.finish().unwrap();
        assert!(
            elapsed < std::time::Duration::from_millis(100),
            "capture blocked for {elapsed:?}"
        );
        let updates = results.try_iter().map(Result::unwrap).collect::<Vec<_>>();
        assert!(updates.iter().any(|update| matches!(update, RecognitionUpdate::Final(result) if result.text == "保留转写。")));
    }

    #[test]
    #[ignore = "requires private float WAV speech fixture; set PROJECT_MIND_TEST_MIC_WAV"]
    fn slow_asr_keeps_live_capture_queues_consuming_and_finishes_transcript() {
        let (rate, channels, samples) = private_speech_fixture(36);
        let mut first = true;
        let (started_send, started_receive) = mpsc::channel();
        let worker = LocalAsrWorker::for_test(move |segment| {
            if first {
                first = false;
                started_send.send(()).unwrap();
                thread::sleep(std::time::Duration::from_secs(6));
            }
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: "保留转写。".into(),
                forced_split: segment.forced_split,
            })
        });
        let (mic_send, microphone) = super::super::capture::bounded_audio_frames(256).unwrap();
        let (sys_send, system) = super::super::capture::bounded_audio_frames(256).unwrap();
        let handle = LiveLocalHandle::spawn(worker, microphone, system, 0).unwrap();
        let mut mic = SourceTimeline::new(AudioSource::Microphone, 0, 0, rate, channels).unwrap();
        let mut sys = SourceTimeline::new(AudioSource::System, 0, 0, rate, channels).unwrap();
        let mut capture_error = None;
        let mut live_updates = Vec::new();
        let started = std::time::Instant::now();
        for (index, chunk) in samples
            .chunks(rate as usize / 100 * usize::from(channels))
            .enumerate()
        {
            let deadline = started + std::time::Duration::from_millis(index as u64 * 10);
            if let Some(wait) = deadline.checked_duration_since(std::time::Instant::now()) {
                thread::sleep(wait);
            }
            while let Some(update) = handle.try_result() {
                live_updates.push(update);
            }
            if index >= 1_200
                && live_updates.iter().any(|update| {
                    matches!(update,
                Ok(RecognitionUpdate::Final(result)) if !result.text.is_empty())
                })
            {
                break;
            }
            let captured_at_ns = index as u64 * 10_000_000;
            let mic_frame = mic.stamp(captured_at_ns, chunk.to_vec()).unwrap();
            let sys_frame = sys.stamp(captured_at_ns, vec![0.0; chunk.len()]).unwrap();
            if let Err(error) = mic_send
                .try_push(mic_frame)
                .and_then(|_| sys_send.try_push(sys_frame))
            {
                capture_error = Some(error);
                break;
            }
        }
        drop((mic_send, sys_send));
        let had_live_caption = live_updates.iter().any(
            |update| matches!(update, Ok(RecognitionUpdate::Final(result)) if !result.text.is_empty()),
        );
        live_updates.extend(handle.finish());
        let updates = live_updates;
        assert!(
            had_live_caption,
            "confirmed captions must remain visible while recording is open"
        );
        assert!(
            started_receive.try_recv().is_ok(),
            "fixture must start an ASR task"
        );
        assert!(
            capture_error.is_none(),
            "capture overflowed while ASR was slow: {capture_error:?}"
        );
        let updates = updates.into_iter().map(Result::unwrap).collect::<Vec<_>>();
        let finals = updates
            .iter()
            .filter_map(|update| match update {
                RecognitionUpdate::Final(result) => Some(result),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert!(
            !finals.is_empty(),
            "EOF must publish the accepted Transcript"
        );
        assert!(
            finals.last().unwrap().end_ms > 8_000,
            "late speech must survive the slow task"
        );
        assert!(finals
            .windows(2)
            .all(|pair| pair[0].start_ms <= pair[1].start_ms));
    }

    #[test]
    fn transcription_overload_disables_live_and_marks_unfinished_audio_for_recovery() {
        let (release, wait) = mpsc::channel();
        let (started, starts) = mpsc::channel();
        let worker = LocalAsrWorker::for_test(move |segment| {
            started.send(()).unwrap();
            wait.recv().unwrap();
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: "过期结果。".into(),
                forced_split: false,
            })
        });
        let (send, results) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        pipeline
            .submit(UtteranceSegment {
                start_sample: 0,
                samples: vec![0.0; 160],
                forced_split: false,
            })
            .unwrap();
        starts
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        for index in 1..=9 {
            pipeline
                .submit(UtteranceSegment {
                    start_sample: index * RATE,
                    samples: vec![0.0; 160],
                    forced_split: false,
                })
                .unwrap();
        }
        assert!(pipeline.degraded.load(Ordering::SeqCst));
        assert_eq!(pipeline.control.load(Ordering::SeqCst) & 1, 0);
        release.send(()).unwrap();
        pipeline.finish_accepted().unwrap();
        let updates = results.try_iter().map(Result::unwrap).collect::<Vec<_>>();
        assert!(updates
            .iter()
            .any(|update| matches!(update, RecognitionUpdate::LiveSwitch)));
        assert!(updates
            .iter()
            .any(|update| matches!(update, RecognitionUpdate::LiveDegraded)));
        assert!(!updates
            .iter()
            .any(|update| matches!(update, RecognitionUpdate::Final(_))));
    }

    #[test]
    fn confirmed_segments_are_decoded_once_in_order_without_partial_text() {
        let worker = LocalAsrWorker::for_test(|segment| {
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: format!("字幕{}。", segment.start_sample),
                forced_split: false,
            })
        });
        let (send, receive) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        for start_sample in [0, 16000] {
            pipeline
                .submit(UtteranceSegment {
                    start_sample,
                    samples: vec![0.1; 16000],
                    forced_split: false,
                })
                .unwrap();
        }
        pipeline.finish().unwrap();
        let mut texts = vec![];
        for update in receive.try_iter() {
            match update.unwrap() {
                RecognitionUpdate::Final(val) => texts.push(val.text),
                RecognitionUpdate::Partial(text) => assert!(text.is_empty()),
                _ => (),
            }
        }
        assert_eq!(texts, ["字幕0。", "字幕16000。"]);
    }

    fn private_speech_fixture(seconds: usize) -> (u32, u16, Vec<f32>) {
        let bytes = std::fs::read(std::env::var("PROJECT_MIND_TEST_MIC_WAV").unwrap()).unwrap();
        assert_eq!(&bytes[20..22], &3_u16.to_le_bytes());
        let channels = u16::from_le_bytes(bytes[22..24].try_into().unwrap());
        let rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
        let samples = bytes[44..]
            .chunks_exact(4)
            .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
            .take(rate as usize * usize::from(channels) * seconds)
            .collect::<Vec<_>>();
        (rate, channels, samples)
    }

    #[test]
    #[ignore = "requires private float WAV speech fixture; set PROJECT_MIND_TEST_MIC_WAV"]
    fn live_input_failure_is_reported_before_slow_accepted_finals_finish() {
        let (rate, channels, samples) = private_speech_fixture(12);
        let (started, starts) = mpsc::channel();
        let mut first = true;
        let worker = LocalAsrWorker::for_test(move |segment| {
            if first {
                first = false;
                started.send(()).unwrap();
                thread::sleep(std::time::Duration::from_secs(6));
            }
            Ok(LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: "已接受的转写。".into(),
                forced_split: segment.forced_split,
            })
        });
        let (mic_send, microphone) = super::super::capture::bounded_audio_frames(4096).unwrap();
        let (sys_send, system) = super::super::capture::bounded_audio_frames(4096).unwrap();
        let handle = LiveLocalHandle::spawn(worker, microphone, system, 0).unwrap();
        let mut mic = SourceTimeline::new(AudioSource::Microphone, 0, 0, rate, channels).unwrap();
        let mut sys = SourceTimeline::new(AudioSource::System, 0, 0, rate, channels).unwrap();
        for (index, chunk) in samples
            .chunks(rate as usize / 100 * usize::from(channels))
            .enumerate()
        {
            let captured_at_ns = index as u64 * 10_000_000;
            mic_send
                .try_push(mic.stamp(captured_at_ns, chunk.to_vec()).unwrap())
                .unwrap();
            sys_send
                .try_push(sys.stamp(captured_at_ns, vec![0.0; chunk.len()]).unwrap())
                .unwrap();
        }
        let mut invalid = mic
            .stamp(
                12_000_000_000,
                vec![0.0; rate as usize / 100 * usize::from(channels)],
            )
            .unwrap();
        invalid.sample_rate = 0;
        mic_send.try_push(invalid).unwrap();
        starts
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("speech fixture starts slow ASR");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
        let mut updates = Vec::new();
        let mut early_error = false;
        while std::time::Instant::now() < deadline && !early_error {
            if let Some(update) = handle.try_result() {
                early_error = update.as_ref().is_err_and(|error| {
                    error.to_string().contains("invalid captured audio format")
                });
                updates.push(update);
            } else {
                thread::sleep(std::time::Duration::from_millis(1));
            }
        }
        drop((mic_send, sys_send));
        updates.extend(handle.finish());
        assert!(
            early_error,
            "input failure must be reported without waiting six seconds for ASR"
        );
        assert_eq!(
            updates.iter().filter(|update| update.is_err()).count(),
            1,
            "do not duplicate the original failure"
        );
        assert!(
            updates
                .iter()
                .any(|update| matches!(update, Ok(RecognitionUpdate::LiveDegraded))),
            "input failure must disable live recognition for durable replay"
        );
        assert!(!updates.iter().any(|update| matches!(update, Ok(RecognitionUpdate::Final(result)) if result.end_ms > 8_000)), "late work after failure is recovered from saved audio");
    }

    #[test]
    fn native_callback_sizes_and_initial_offsets_remain_contiguous() {
        // Native capture does not deliver 16 kHz VAD-sized callbacks. These
        // fractional conversion boundaries and offsets come from device audio.
        for (sample_rate, microphone_callback) in [(48_000, 512), (48_000, 1024), (44_100, 512)] {
            let microphone = vec![0.25; sample_rate as usize * 4];
            let system = vec![0.0; 48_000 * 4 * 2];
            let mut frames = callback_frames(
                AudioSource::Microphone,
                sample_rate,
                1,
                22195 * u64::from(sample_rate) / 48_000,
                &microphone,
                microphone_callback,
            );
            frames.extend(callback_frames(
                AudioSource::System,
                48_000,
                2,
                14464,
                &system,
                480,
            ));
            let mut mixer = Mixer::new();
            let mut mixed_samples = 0;
            for frame in interleave_callbacks(frames) {
                let position_ms = frame.media_position_ns() / 1_000_000;
                let source = frame.source;
                let ready = mixer.push(frame).unwrap_or_else(|error| {
                    panic!("{sample_rate} Hz, callback {microphone_callback}, {source:?} at {position_ms} ms: {error}")
                });
                mixed_samples += ready.len() * VAD_FRAME;
            }
            mixed_samples += mixer.finish().len();
            assert!(mixed_samples >= RATE as usize * 4);
        }
    }

    #[test]
    fn backlogged_native_callbacks_do_not_exceed_track_lag() {
        let microphone = vec![0.0; 48_000 * 20];
        let system = vec![0.0; 48_000 * 20 * 2];
        let microphone =
            callback_frames(AudioSource::Microphone, 48_000, 1, 22195, &microphone, 1024);
        let system = callback_frames(AudioSource::System, 48_000, 2, 14464, &system, 480);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (mic_send, mic) = super::super::capture::bounded_audio_frames(4096).unwrap();
            let (sys_send, sys) = super::super::capture::bounded_audio_frames(4096).unwrap();
            for frame in microphone {
                mic_send.try_push(frame).unwrap();
            }
            for frame in system {
                sys_send.try_push(frame).unwrap();
            }
            drop(mic_send);
            drop(sys_send);
            let mut mixer = Mixer::new();
            let mut capture = CaptureReader::new(mic, sys);
            while let Some(frame) = capture
                .next([mixer.microphone.end(), mixer.system.end()])
                .await
            {
                let position = frame.media_position_ns() / 1_000_000;
                let source = frame.source;
                mixer.push(frame).unwrap_or_else(|error| {
                    panic!("backlogged {source:?} at {position} ms: {error}")
                });
            }
        });
    }

    #[test]
    fn shared_capture_reader_balances_media_progress_after_each_activity_callback() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (mic_send, mic) = super::super::capture::bounded_audio_frames(1024).unwrap();
            let (sys_send, sys) = super::super::capture::bounded_audio_frames(1024).unwrap();
            for frame in callback_frames(
                AudioSource::Microphone,
                48_000,
                1,
                0,
                &vec![0.0; 48_000 * 4],
                1024,
            ) {
                mic_send.try_push(frame).unwrap();
            }
            for frame in callback_frames(
                AudioSource::System,
                48_000,
                2,
                0,
                &vec![0.0; 48_000 * 4 * 2],
                480,
            ) {
                sys_send.try_push(frame).unwrap();
            }
            drop((mic_send, sys_send));
            let mut capture = CaptureReader::new(mic, sys);
            let mut tracks = [Track::new(), Track::new()];
            while let Some(frame) = capture.next([tracks[0].end(), tracks[1].end()]).await {
                let track = usize::from(frame.source == AudioSource::System);
                tracks[track].push(frame).unwrap();
                // Activity drains its own VAD frames after each callback, so
                // queue fairness must use total media progress, not buffer size.
                while tracks[track].take_vad_frame().is_some() {}
                assert!(
                    tracks[0].end().abs_diff(tracks[1].end()) <= 342,
                    "ready tracks drifted beyond one microphone callback: {:?}",
                    [tracks[0].end(), tracks[1].end()]
                );
            }
            assert!(tracks.iter().all(|track| track.end() >= 63_999));
        });
    }

    #[test]
    fn shared_capture_reader_drains_remaining_source_after_other_source_eof() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (mic_send, mic) = super::super::capture::bounded_audio_frames(256).unwrap();
            let (sys_send, sys) = super::super::capture::bounded_audio_frames(256).unwrap();
            for frame in callback_frames(
                AudioSource::Microphone,
                48_000,
                1,
                0,
                &vec![0.0; 48_000],
                1024,
            ) {
                mic_send.try_push(frame).unwrap();
            }
            for frame in callback_frames(
                AudioSource::System,
                48_000,
                2,
                0,
                &vec![0.0; 48_000 * 2 * 2],
                480,
            ) {
                sys_send.try_push(frame).unwrap();
            }
            drop((mic_send, sys_send));
            let mut capture = CaptureReader::new(mic, sys);
            let mut tracks = [Track::new(), Track::new()];
            let mut callbacks = [0; 2];
            while let Some(frame) = capture.next([tracks[0].end(), tracks[1].end()]).await {
                let track = usize::from(frame.source == AudioSource::System);
                callbacks[track] += 1;
                tracks[track].push(frame).unwrap();
                while tracks[track].take_vad_frame().is_some() {}
            }
            assert_eq!(callbacks, [47, 200]);
            assert!(tracks[0].end() >= 15_999);
            assert!(tracks[1].end() >= 31_999);
        });
    }

    #[test]
    fn missing_capture_track_still_reaches_the_lag_limit() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (mic_send, mic) = super::super::capture::bounded_audio_frames(256).unwrap();
            let (_sys_send, sys) = super::super::capture::bounded_audio_frames(256).unwrap();
            for frame in callback_frames(
                AudioSource::Microphone,
                48_000,
                1,
                0,
                &vec![0.0; 48_000 * 4],
                1024,
            ) {
                mic_send.try_push(frame).unwrap();
            }
            drop(mic_send);
            let mut mixer = Mixer::new();
            let mut capture = CaptureReader::new(mic, sys);
            while let Some(frame) = capture
                .next([mixer.microphone.end(), mixer.system.end()])
                .await
            {
                if let Err(error) = mixer.push(frame) {
                    assert_eq!(
                        error.to_string(),
                        "local recognition cannot keep up with both capture tracks"
                    );
                    return;
                }
            }
            panic!("a missing source must retain the track lag bound");
        });
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires private read-only WAV fixtures and verified model; set PROJECT_MIND_TEST_MIC_WAV, PROJECT_MIND_TEST_SYSTEM_WAV, PROJECT_MIND_TEST_MODEL_DIR"]
    fn replays_saved_native_callbacks_through_live_pipeline() {
        fn read_track(variable: &str, source: AudioSource, callback: usize) -> Vec<AudioFrame> {
            let path = std::path::PathBuf::from(std::env::var(variable).expect(variable));
            let bytes = std::fs::read(&path).unwrap();
            assert_eq!(&bytes[..4], b"RIFF");
            assert_eq!(&bytes[8..16], b"WAVEfmt ");
            assert_eq!(&bytes[20..22], &3_u16.to_le_bytes());
            assert_eq!(&bytes[36..40], b"data");
            let channels = u16::from_le_bytes(bytes[22..24].try_into().unwrap());
            let rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
            let start = path
                .file_stem()
                .unwrap()
                .to_str()
                .unwrap()
                .rsplit('-')
                .next()
                .unwrap()
                .parse()
                .unwrap();
            let samples = bytes[44..]
                .chunks_exact(4)
                .map(|value| f32::from_le_bytes(value.try_into().unwrap()))
                .collect::<Vec<_>>();
            callback_frames(source, rate, channels, start, &samples, callback)
        }
        let mut frames = read_track("PROJECT_MIND_TEST_MIC_WAV", AudioSource::Microphone, 1024);
        frames.extend(read_track(
            "PROJECT_MIND_TEST_SYSTEM_WAV",
            AudioSource::System,
            480,
        ));
        let frames = interleave_callbacks(frames);
        let backlogged_frames = frames.clone();
        let mut mixer = Mixer::new();
        for frame in &frames {
            mixer.push(frame.clone()).unwrap_or_else(|error| {
                panic!(
                    "mixer {:?} at {} ms: {error}",
                    frame.source,
                    frame.media_position_ns() / 1_000_000
                )
            });
        }
        eprintln!("Mixer consumed {} native callbacks", frames.len());

        let source =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let cache = tempfile::tempdir().unwrap();
        let models = cache.path().join("voice-models");
        std::fs::create_dir(&models).unwrap();
        std::os::unix::fs::symlink(
            &source,
            models.join(super::super::model_package::PACKAGE_ID),
        )
        .unwrap();
        let worker = LocalAsrWorker::start(cache.path()).unwrap();
        let (send, results) = mpsc::channel();
        let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
        let mut final_count = 0;
        let mut final_end_ms = 0;
        let mut partial_count = 0;
        let started = std::time::Instant::now();
        for frame in frames {
            let position = frame.media_position_ns() / 1_000_000;
            pipeline
                .feed(frame)
                .unwrap_or_else(|error| panic!("pipeline at {position} ms: {error}"));
            for result in results.try_iter() {
                match result.unwrap() {
                    RecognitionUpdate::LocalBatch(rows) => {
                        final_count += rows.len();
                        final_end_ms = final_end_ms.max(rows.last().unwrap().end_ms);
                    }
                    RecognitionUpdate::Final(result) => {
                        final_count += 1;
                        final_end_ms = final_end_ms.max(result.end_ms);
                    }
                    RecognitionUpdate::Partial(text) if !text.is_empty() => partial_count += 1,
                    _ => (),
                }
            }
        }
        pipeline.finish().unwrap();
        for result in results.try_iter() {
            match result.unwrap() {
                RecognitionUpdate::LocalBatch(rows) => {
                    final_count += rows.len();
                    final_end_ms = final_end_ms.max(rows.last().unwrap().end_ms);
                }
                RecognitionUpdate::Final(row) => {
                    final_count += 1;
                    final_end_ms = final_end_ms.max(row.end_ms);
                }
                _ => {}
            }
        }
        eprintln!(
            "Pipeline finished in {:?}; final count {final_count}, partial count {partial_count}",
            started.elapsed()
        );
        assert!(
            final_count > 0,
            "recorded speech must produce durable final results"
        );
        assert!(final_end_ms > 20_000, "recognition stopped before sustained recorded speech ended: final end {final_end_ms} ms");

        // Both queues can be ready during final inference.
        // Exercise the product consumer rather than only ordered Pipeline::feed.
        // This case preloads the entire recording before the reader starts.
        // Size only the fixture queues by source, including inputs >40.96 s.
        let mic_count = backlogged_frames
            .iter()
            .filter(|f| f.source == AudioSource::Microphone)
            .count();
        let (mic_send, microphone) =
            super::super::capture::bounded_audio_frames(mic_count).unwrap();
        let (sys_send, system) =
            super::super::capture::bounded_audio_frames(backlogged_frames.len() - mic_count)
                .unwrap();
        for frame in backlogged_frames {
            match frame.source {
                AudioSource::Microphone => mic_send.try_push(frame).unwrap(),
                AudioSource::System => sys_send.try_push(frame).unwrap(),
            }
        }
        drop(mic_send);
        drop(sys_send);
        let handle = LiveLocalHandle::spawn(
            LocalAsrWorker::start(cache.path()).unwrap(),
            microphone,
            system,
            0,
        )
        .unwrap();
        let mut live_final_end_ms = 0;
        for update in handle.finish() {
            match update.unwrap_or_else(|error| panic!("backlogged live handle: {error}")) {
                RecognitionUpdate::LocalBatch(rows) => {
                    live_final_end_ms = live_final_end_ms.max(rows.last().unwrap().end_ms)
                }
                RecognitionUpdate::Final(result) => {
                    live_final_end_ms = live_final_end_ms.max(result.end_ms)
                }
                _ => (),
            }
        }
        assert!(
            live_final_end_ms > 20_000,
            "backlogged live recognition stopped at {live_final_end_ms} ms"
        );
    }

    #[test]
    fn quiet_clicks_do_not_reach_preview_or_transcription() {
        for (spacing, offset) in [(7, 0), (20, 0), (40, 0), (7, 100), (7, 430)] {
            let mut segmenter = LocalSegmenter::new().unwrap();
            let mut seed = 17_u32;
            for frame in 0..400 {
                let samples = (0..VAD_FRAME)
                    .map(|index| {
                        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                        let noise = (seed as i32 as f32) / i32::MAX as f32;
                        let position = (frame * VAD_FRAME + index + spacing * VAD_FRAME - offset)
                            % (spacing * VAD_FRAME);
                        let click = if position < 128 {
                            0.04 * (1.0 - position as f32 / 128.0)
                        } else {
                            0.0
                        };
                        noise * (0.00005 + click)
                    })
                    .collect::<Vec<_>>();
                assert!(
                    segmenter
                        .push((frame * VAD_FRAME) as u64, &samples)
                        .unwrap()
                        .is_none(),
                    "click spacing {spacing}, frame {frame}"
                );
            }
            assert!(segmenter.flush().unwrap().is_none());
        }
    }

    #[test]
    #[ignore = "requires verified external SenseVoice package and zh.wav; set PROJECT_MIND_TEST_MODEL_DIR and PROJECT_MIND_TEST_ASR_HELPER_BIN"]
    fn live_mixed_capture_generates_chinese_transcript() {
        let source =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let cache = tempfile::tempdir().unwrap();
        super::super::model_package::import_sense_voice(&source, cache.path()).unwrap();
        let wave =
            sherpa_onnx::Wave::read(source.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        let mut pair = wave.samples().to_vec();
        pair.extend(vec![0.; 16000]);
        pair.extend_from_slice(wave.samples());
        let long = wave.samples()[16000..80000].repeat(6);
        for (input, gain, count) in [
            (wave.samples(), 1., 1),
            (wave.samples(), 0.05, 1),
            (&pair, 1., 2),
            (&pair, 0.1, 2),
            (&long, 1., 6),
        ] {
            let worker = LocalAsrWorker::start(cache.path()).unwrap();
            let (send, results) = mpsc::channel();
            let mut pipeline = Pipeline::new(worker, send, 0).unwrap();
            let mut mic = SourceTimeline::new(AudioSource::Microphone, 0, 0, 16000, 1).unwrap();
            let mut system = SourceTimeline::new(AudioSource::System, 0, 0, 16000, 1).unwrap();
            for chunk in input.chunks(VAD_FRAME) {
                pipeline
                    .feed(
                        mic.stamp(0, chunk.iter().map(|v| v * gain).collect())
                            .unwrap(),
                    )
                    .unwrap();
                pipeline
                    .feed(system.stamp(0, vec![0.; chunk.len()]).unwrap())
                    .unwrap();
            }
            pipeline.finish().unwrap();
            let mut texts = Vec::new();
            for update in results.try_iter().map(Result::unwrap) {
                match update {
                    RecognitionUpdate::LocalBatch(rows) => {
                        for row in rows {
                            assert!(row.end_ms <= input.len() as u64 / 16);
                            texts.push(row.text);
                        }
                    }
                    RecognitionUpdate::Final(row) => {
                        assert!(row.end_ms <= input.len() as u64 / 16);
                        texts.push(row.text);
                    }
                    RecognitionUpdate::Partial(text) => assert!(text.is_empty()),
                    RecognitionUpdate::LiveDegraded => panic!("local transcription degraded"),
                    _ => (),
                }
            }
            eprintln!("zh.wav {} samples gain {gain}: {texts:?}", input.len());
            if count <= 2 {
                assert_eq!(texts.len(), count);
                assert!(
                    texts.iter().all(|text| text.starts_with("开放时间")),
                    "{texts:?}"
                );
            }
            let normalized = texts
                .concat()
                .chars()
                .filter(|c| c.is_alphanumeric())
                .collect::<String>();
            assert_eq!(
                normalized.matches("时间早上9点至下午5点").count(),
                count,
                "{texts:?}"
            );
        }
    }

    #[test]
    fn vad_failure_disables_transcription_without_closing_the_capture_queues() {
        let worker = LocalAsrWorker::for_test(|_| panic!("invalid audio must not reach ASR"));
        let (mic_send, microphone) = super::super::capture::bounded_audio_frames(32).unwrap();
        let (sys_send, system) = super::super::capture::bounded_audio_frames(32).unwrap();
        let handle = LiveLocalHandle::spawn(worker, microphone, system, 0).unwrap();
        let mut mic = SourceTimeline::new(AudioSource::Microphone, 0, 0, 48000, 2).unwrap();
        let mut sys = SourceTimeline::new(AudioSource::System, 0, 0, 48000, 2).unwrap();
        for i in 0..8 {
            mic_send
                .try_push(mic.stamp(i * 10_000_000, vec![f32::NAN; 960]).unwrap())
                .unwrap();
            sys_send
                .try_push(sys.stamp(i * 10_000_000, vec![0.; 960]).unwrap())
                .unwrap();
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !handle.degraded() {
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(std::time::Duration::from_millis(5));
        }
        for i in 8..16 {
            mic_send
                .try_push(mic.stamp(i * 10_000_000, vec![0.1; 960]).unwrap())
                .unwrap();
            sys_send
                .try_push(sys.stamp(i * 10_000_000, vec![0.; 960]).unwrap())
                .unwrap();
        }
        drop((mic_send, sys_send));
        let updates = handle.finish();
        assert!(updates.iter().any(|v| v
            .as_ref()
            .is_err_and(|e| e.to_string().contains("non-finite Silero input"))));
        assert!(updates
            .iter()
            .any(|v| matches!(v, Ok(RecognitionUpdate::LiveDegraded))));
        assert!(!updates.iter().any(|v| matches!(
            v,
            Ok(RecognitionUpdate::Final(_)
                | RecognitionUpdate::LocalBatch(_)
                | RecognitionUpdate::Covered { .. })
        )));
    }

    #[test]
    fn aligns_two_tracks_before_mixing_without_mutating_original_frames() {
        let mut mixer = Mixer::new();
        let mut mic = SourceTimeline::new(AudioSource::Microphone, 0, 0, 16_000, 1).unwrap();
        let mut system = SourceTimeline::new(AudioSource::System, 0, 0, 16_000, 1).unwrap();
        let microphone = mic.stamp(0, vec![0.25; VAD_FRAME]).unwrap();
        let system_audio = system.stamp(0, vec![0.5; VAD_FRAME]).unwrap();
        assert_eq!(mixer.push(microphone).unwrap().len(), 0);
        let ready = mixer.push(system_audio).unwrap();
        assert_eq!(ready.len(), 1);
        assert_eq!(ready[0].0, 0);
        assert!(ready[0]
            .1
            .iter()
            .all(|sample| (*sample - 0.75).abs() < 1e-6));
    }
}
