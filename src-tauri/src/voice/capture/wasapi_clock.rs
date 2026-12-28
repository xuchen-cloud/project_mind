//! WASAPI reports both a packet QPC in 100 ns units and a stream-relative frame index.
pub(super) const RATE: u64 = 48_000;
const TICKS_PER_SECOND: u64 = 10_000_000;
// Keep the existing 10 ms shared-mode jitter allowance.
pub(super) const TIMING_TOLERANCE_SAMPLES: u64 = RATE / 100;
const TOLERANCE_TICKS: u64 = TICKS_PER_SECOND / 100;

fn samples(ticks: u64) -> u64 {
    (u128::from(ticks) * u128::from(RATE) / u128::from(TICKS_PER_SECOND)) as u64
}

#[derive(Default)]
pub(super) struct PacketClock {
    stream_offset: u64,
    use_device_position: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum TimingFault {
    Late(u64),
    InvalidDevicePosition,
}

impl PacketClock {
    pub(super) fn new(session_start: u64, stream_start: u64) -> Self {
        Self {
            stream_offset: samples(stream_start.saturating_sub(session_start)),
            use_device_position: false,
        }
    }

    pub(super) fn position(
        &mut self,
        started: u64,
        now: u64,
        timestamp: u64,
        device_frame: u64,
        next_sample: u64,
    ) -> Result<u64, TimingFault> {
        // A foreign QPC epoch would clamp every packet to zero or synthesize
        // days of silence. Stay on this track's frame clock until it restarts.
        if started.saturating_sub(timestamp) > TOLERANCE_TICKS
            || timestamp.saturating_sub(now) > TOLERANCE_TICKS
        {
            self.use_device_position = true;
        }
        let position = if self.use_device_position {
            let position = self.stream_offset.saturating_add(device_frame);
            if position > samples(now.saturating_sub(started)) + TIMING_TOLERANCE_SAMPLES {
                return Err(TimingFault::InvalidDevicePosition);
            }
            position
        } else {
            samples(timestamp.saturating_sub(started))
        };
        if position + TIMING_TOLERANCE_SAMPLES < next_sample {
            return Err(TimingFault::Late(position));
        }
        Ok(position)
    }
}

#[cfg(test)]
mod tests;
