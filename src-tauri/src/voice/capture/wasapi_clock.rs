//! WASAPI packet clocks can have origins unrelated to the current recording.
//! Only use the reported position when it fits the shared session timeline.
pub(super) const RATE: u64 = 48_000;
const TICKS_PER_SECOND: u64 = 10_000_000;
// Keep the existing 10 ms shared-mode jitter allowance.
const TIMING_TOLERANCE_SAMPLES: u64 = RATE / 100;
const TOLERANCE_TICKS: u64 = TICKS_PER_SECOND / 100;
// Match the capture worker's deadline for a missing microphone or a stalled
// drain. A discontinuity must never manufacture an unbounded run of silence.
const MAX_INTERRUPTION_TICKS: u64 = 2 * TICKS_PER_SECOND;

fn samples(ticks: u64) -> u64 {
    (u128::from(ticks) * u128::from(RATE) / u128::from(TICKS_PER_SECOND)) as u64
}

#[derive(Default, PartialEq, Eq)]
enum ClockMode {
    #[default]
    Qpc,
    Device,
    Local,
}

#[derive(Default)]
pub(super) struct PacketClock {
    stream_offset: u64,
    mode: ClockMode,
    last_end: Option<u64>,
    last_qpc_end: Option<u64>,
    batch_position: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
enum PositionError {
    Late(u64),
    InvalidDevicePosition,
}

// Reject overlapping PCM and interruptions whose timing cannot be recovered.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TimingFault {
    Late(u64),
    Interrupted,
}

#[derive(Clone, Copy)]
pub(super) struct PacketTime {
    pub started: u64,
    pub now: u64,
    pub timestamp: u64,
    pub device_frame: u64,
    pub frames: u32,
    pub discontinuity: bool,
    pub timestamp_error: bool,
}

impl PacketTime {
    fn recent_qpc_sample(self) -> Option<u64> {
        if self.timestamp_error
            || self.timestamp < self.started
            || self.timestamp > self.now
            || self.now - self.timestamp > MAX_INTERRUPTION_TICKS
        {
            return None;
        }
        Some(samples(self.timestamp - self.started))
    }
}

impl PacketClock {
    pub(super) fn is_interruption(&self, packet: PacketTime) -> bool {
        self.last_end.is_some() && packet.discontinuity
    }

    /// One arrival anchor for all packets drained together. Subtract the whole
    /// batch before placing its first packet, never each packet independently.
    pub(super) fn begin_batch(&mut self, started: u64, now: u64, frames: u64) {
        self.batch_position = Some(samples(now.saturating_sub(started)).saturating_sub(frames));
    }

    // DATA_DISCONTINUITY describes the boundary with the previous packet.
    // GetBuffer still supplied PCM. Never infer the gap from device_frame
    // across this boundary: the device counter may have changed its origin.
    pub(super) fn place(
        &mut self,
        packet: PacketTime,
        next_sample: u64,
    ) -> Result<u64, TimingFault> {
        let frames = u64::from(packet.frames);
        let resume = self.last_end.is_some_and(|end| next_sample > end);
        let interrupted = self.is_interruption(packet);
        let reported = if interrupted {
            Some(self.recover_position(packet, next_sample)?)
        } else if self.mode == ClockMode::Local || packet.timestamp_error {
            None
        } else {
            match self.position(
                packet.started,
                packet.now,
                packet.timestamp,
                packet.device_frame,
                next_sample,
            ) {
                Ok(position) => Some(position),
                // Only the loopback silence writer can advance the output past
                // the last delivered PCM. Reject a confirmed overlap there.
                Err(PositionError::Late(position))
                    if resume && self.confirmed_late(packet, position, next_sample) =>
                {
                    return Err(TimingFault::Late(position));
                }
                Err(PositionError::Late(_) | PositionError::InvalidDevicePosition) => None,
            }
        };
        let position = reported.unwrap_or_else(|| {
            // Anchor once per continuous run. Advancing by delivered frames keeps
            // buffered packets contiguous even when drained at the same instant.
            self.mode = ClockMode::Local;
            if let Some(position) = self.batch_position {
                position.max(self.stream_offset)
            } else if self.last_end.is_some() && !resume {
                next_sample
            } else {
                samples(packet.now.saturating_sub(packet.started))
                    .saturating_sub(frames)
                    .max(self.stream_offset)
            }
        });
        // A flagged gap of exactly one shared-mode period is significant.
        // Preserve the existing inclusive jitter allowance for unflagged PCM.
        let gap = position.saturating_sub(next_sample);
        let start =
            if gap > TIMING_TOLERANCE_SAMPLES || (interrupted && gap == TIMING_TOLERANCE_SAMPLES) {
                position
            } else {
                next_sample
            };
        self.batch_position = self.batch_position.map(|position| position + frames);
        self.last_end = Some(start + frames);
        self.last_qpc_end = packet.recent_qpc_sample().map(|at| at + frames);
        Ok(start)
    }

    fn recover_position(&self, packet: PacketTime, next_sample: u64) -> Result<u64, TimingFault> {
        let qpc = packet.recent_qpc_sample().ok_or(TimingFault::Interrupted)?;
        let position = match (&self.mode, self.last_qpc_end, self.last_end) {
            // A fallback clock may already have drifted away from session QPC.
            // Only add the new gap. The loopback writer may have covered part
            // of it, so anchor this to the previous PCM end, not next_sample.
            (ClockMode::Local | ClockMode::Device, Some(previous), Some(end)) => {
                if previous.saturating_sub(qpc) > TIMING_TOLERANCE_SAMPLES {
                    return Err(TimingFault::Interrupted);
                }
                end + qpc.saturating_sub(previous)
            }
            _ => qpc,
        };
        if position.saturating_sub(next_sample) > samples(MAX_INTERRUPTION_TICKS) {
            return Err(TimingFault::Interrupted);
        }
        if next_sample.saturating_sub(position) > TIMING_TOLERANCE_SAMPLES {
            return Err(TimingFault::Late(position));
        }
        Ok(position)
    }

    fn confirmed_late(&self, packet: PacketTime, position: u64, next_sample: u64) -> bool {
        let device = self.stream_offset.saturating_add(packet.device_frame);
        self.mode == ClockMode::Qpc
            && device.abs_diff(position) <= TIMING_TOLERANCE_SAMPLES
            && next_sample.saturating_sub(device) > TIMING_TOLERANCE_SAMPLES
    }

    pub(super) fn uses_local_time(&self) -> bool {
        self.mode == ClockMode::Local
    }

    pub(super) fn new(session_start: u64, stream_start: u64) -> Self {
        Self {
            stream_offset: samples(stream_start.saturating_sub(session_start)),
            ..Self::default()
        }
    }

    fn position(
        &mut self,
        started: u64,
        now: u64,
        timestamp: u64,
        device_frame: u64,
        next_sample: u64,
    ) -> Result<u64, PositionError> {
        // A foreign QPC epoch would clamp every packet to zero or synthesize
        // days of silence. Check the track's frame clock before using it.
        if started.saturating_sub(timestamp) > TOLERANCE_TICKS
            || timestamp.saturating_sub(now) > TOLERANCE_TICKS
        {
            self.mode = ClockMode::Device;
        }
        let position = if self.mode == ClockMode::Device {
            let position = self.stream_offset.saturating_add(device_frame);
            if position > samples(now.saturating_sub(started)) + TIMING_TOLERANCE_SAMPLES {
                return Err(PositionError::InvalidDevicePosition);
            }
            position
        } else {
            samples(timestamp.saturating_sub(started))
        };
        if position + TIMING_TOLERANCE_SAMPLES < next_sample {
            return Err(PositionError::Late(position));
        }
        Ok(position)
    }
}

#[cfg(test)]
mod tests;
