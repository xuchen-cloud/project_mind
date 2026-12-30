//! Turn shared-mode stereo callbacks into the same PCM stream on both sides
//! of a clock correction. Keep COM and device ownership in the native adapter.
use super::super::wasapi_clock::{PacketClock, PacketTime, TimingFault};
use super::{packet, pcm, AudioSource, Result, LOCAL_CLOCK};
use anyhow::anyhow;

pub struct PacketWriter {
    pub source: AudioSource,
    pub clock: PacketClock,
    next_sample: u64,
    sequence: u64,
}

impl PacketWriter {
    pub fn new(source: AudioSource) -> Self {
        Self {
            source,
            clock: PacketClock::default(),
            next_sample: 0,
            sequence: 0,
        }
    }

    fn send(&mut self, samples: &[f32]) -> Result<()> {
        for chunk in samples.chunks(480 * 2) {
            pcm(self.source, chunk)?;
            self.next_sample += chunk.len() as u64 / 2;
            self.sequence += 1;
        }
        Ok(())
    }

    pub fn silence_to(&mut self, sample: u64) -> Result<()> {
        const SILENCE: [f32; 480 * 2] = [0.0; 480 * 2];
        while self.next_sample < sample {
            let frames = (sample - self.next_sample).min(480) as usize;
            self.send(&SILENCE[..frames * 2])?;
        }
        Ok(())
    }

    pub fn write(&mut self, timing: PacketTime, flags: u32, samples: &[f32]) -> Result<()> {
        let PacketTime {
            started,
            now,
            timestamp,
            device_frame,
            frames,
            ..
        } = timing;
        let was_local = self.clock.uses_local_time();
        let interrupted = self.clock.is_interruption(timing);
        let position = self.clock.place(timing, self.next_sample).map_err(|fault| {
            let reason = match fault {
                TimingFault::Interrupted => "audio timeline interrupted".into(),
                TimingFault::Late(position) => format!("late audio packet at {position}"),
            };
            anyhow!(
                "{:?} {reason} (now_qpc_100ns={now}, next_sample={}, frames={frames}, flags={flags:#x}, sequence={}, qpc_100ns={timestamp}, start_qpc_100ns={started}, device_frame={device_frame})",
                self.source, self.next_sample, self.sequence
            )
        })?;
        if !interrupted && !was_local && self.clock.uses_local_time() {
            packet(LOCAL_CLOCK, &[u8::from(self.source == AudioSource::System)])?;
        }
        if interrupted && position > self.next_sample {
            super::discontinuity(self.source, self.next_sample, position - self.next_sample)?;
            self.sequence += (position - self.next_sample).div_ceil(480);
            self.next_sample = position;
        } else {
            self.silence_to(position)?;
        }
        self.send(samples)
    }
}
