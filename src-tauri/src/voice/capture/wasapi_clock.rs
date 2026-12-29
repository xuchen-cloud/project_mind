//! WASAPI packet clocks can have origins unrelated to the current recording.
//! Only use the reported position when it fits the shared session timeline.
pub(super) const RATE: u64 = 48_000;
const TICKS_PER_SECOND: u64 = 10_000_000;
// Keep the existing 10 ms shared-mode jitter allowance.
const TIMING_TOLERANCE_SAMPLES: u64 = RATE / 100;
const TOLERANCE_TICKS: u64 = TICKS_PER_SECOND / 100;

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
    batch_position: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
enum PositionError {
    Late(u64),
    InvalidDevicePosition,
}

// Only verified audio continuity failures may leave the clock as capture faults.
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

impl PacketClock {
    /// One arrival anchor for all packets drained together. Subtract the whole
    /// batch before placing its first packet, never each packet independently.
    pub(super) fn begin_batch(&mut self, started: u64, now: u64, frames: u64) {
        self.batch_position = Some(samples(now.saturating_sub(started)).saturating_sub(frames));
    }

    // Timing metadata can be unusable even when GetBuffer returned valid PCM.
    // A discontinuity after our first packet is a separate, real loss signal.
    pub(super) fn place(
        &mut self,
        packet: PacketTime,
        next_sample: u64,
    ) -> Result<u64, TimingFault> {
        if self.last_end.is_some() && packet.discontinuity {
            return Err(TimingFault::Interrupted);
        }

        let frames = u64::from(packet.frames);
        let resume = self.last_end.is_some_and(|end| next_sample > end);
        let reported = if self.mode == ClockMode::Local || packet.timestamp_error {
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
        let start = if position > next_sample + TIMING_TOLERANCE_SAMPLES {
            position
        } else {
            next_sample
        };
        self.batch_position = self.batch_position.map(|position| position + frames);
        self.last_end = Some(start + frames);
        Ok(start)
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
