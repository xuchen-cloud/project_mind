//! WASAPI packet clocks can have origins unrelated to the current recording.
//! Only use the reported position when it fits the shared session timeline.
pub(super) const RATE: u64 = 48_000;
const TICKS_PER_SECOND: u64 = 10_000_000;
// Keep the existing 10 ms shared-mode jitter allowance.
const TIMING_TOLERANCE_SAMPLES: u64 = RATE / 100;
const TOLERANCE_TICKS: u64 = TICKS_PER_SECOND / 100;
// Match the capture worker's deadline for a missing microphone or a stalled
// drain. A discontinuity must never manufacture an unbounded run of silence.
pub(super) const MAX_INTERRUPTION_FRAMES: u64 = 2 * RATE;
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

// Pair the last reliable packet timestamp with where its PCM was actually
// written. A later TIMESTAMP_ERROR must not erase this correspondence.
struct QpcAnchor {
    timestamp: u64,
    start_sample: u64,
}

enum BatchHead {
    ArrivalEstimate(u64),
    BeforeDiscontinuity,
}

#[derive(Default)]
pub(super) struct PacketClock {
    stream_offset: u64,
    mode: ClockMode,
    last_end: Option<u64>,
    last_qpc: Option<QpcAnchor>,
    batch_head: Option<BatchHead>,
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
    fn recent_qpc(self) -> Option<u64> {
        if self.timestamp_error
            || self.timestamp < self.started
            || self.timestamp > self.now
            || self.now - self.timestamp > MAX_INTERRUPTION_TICKS
        {
            return None;
        }
        Some(self.timestamp)
    }
}

impl PacketClock {
    pub(super) fn is_interruption(&self, packet: PacketTime) -> bool {
        self.last_end.is_some() && packet.discontinuity
    }

    /// Arrival minus PCM duration can locate a continuous loopback batch.
    /// This estimate would move a gap inside the batch ahead of its first PCM.
    pub(super) fn begin_batch(&mut self, started: u64, now: u64, frames: u64, gap_inside: bool) {
        self.batch_head = Some(if gap_inside {
            BatchHead::BeforeDiscontinuity
        } else {
            BatchHead::ArrivalEstimate(samples(now.saturating_sub(started)).saturating_sub(frames))
        });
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
        let timestamp = packet.recent_qpc();
        // Frozen or regressing metadata does not relocate an earlier anchor
        // to PCM that was actually captured later.
        let advancing =
            timestamp.filter(|&t| self.last_qpc.as_ref().is_none_or(|last| t > last.timestamp));
        let reported = if interrupted {
            let at = timestamp
                .and_then(|t| self.project_qpc(packet.started, t))
                .ok_or(TimingFault::Interrupted)?;
            if at.saturating_sub(next_sample) > MAX_INTERRUPTION_FRAMES {
                return Err(TimingFault::Interrupted);
            }
            if next_sample.saturating_sub(at) > TIMING_TOLERANCE_SAMPLES {
                return Err(TimingFault::Late(at));
            }
            // The device counter may restart at this boundary. Do not reuse
            // its old origin for the very next packet.
            if self.mode == ClockMode::Device {
                self.mode = ClockMode::Local;
            }
            Some(at)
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
            let position = match self.batch_head {
                Some(ref head) => {
                    let projected = advancing.and_then(|t| self.project_qpc(packet.started, t));
                    match *head {
                        // Let the flagged packet locate and report its own gap.
                        BatchHead::BeforeDiscontinuity => projected.unwrap_or(next_sample),
                        // A delayed drain must not add another gap when the
                        // packet time still follows the accepted PCM.
                        BatchHead::ArrivalEstimate(arrival) => projected
                            .filter(|&at| {
                                next_sample.saturating_sub(at) <= TIMING_TOLERANCE_SAMPLES
                            })
                            .map_or(arrival, |at| arrival.min(at)),
                    }
                }
                None if self.last_end.is_some() && !resume => next_sample,
                None => samples(packet.now.saturating_sub(packet.started)).saturating_sub(frames),
            };
            position.max(self.stream_offset)
        });
        // A measured discontinuity can be shorter than the normal 10 ms
        // tolerance. Never replay audio or fill over existing loopback silence.
        let start =
            if interrupted || position.saturating_sub(next_sample) > TIMING_TOLERANCE_SAMPLES {
                position.max(next_sample)
            } else {
                next_sample
            };
        // The arrival estimate only locates the head of the batch. Subsequent
        // packets continue from the actual cursor, including any correction.
        self.batch_head = None;
        self.last_end = Some(start + frames);
        if let Some(timestamp) = advancing {
            self.last_qpc = Some(QpcAnchor {
                timestamp,
                start_sample: start,
            });
        }
        Ok(start)
    }

    fn project_qpc(&self, started: u64, timestamp: u64) -> Option<u64> {
        let Some(anchor) = &self.last_qpc else {
            return Some(samples(timestamp - started));
        };
        let ticks = timestamp.checked_sub(anchor.timestamp)?;
        // Round the interval once. A 100 ns quantization error at a callback
        // boundary must not turn a lost 480-frame period into 479 frames.
        let frames = (u128::from(ticks) * u128::from(RATE) + u128::from(TICKS_PER_SECOND / 2))
            / u128::from(TICKS_PER_SECOND);
        Some(anchor.start_sample + frames as u64)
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
