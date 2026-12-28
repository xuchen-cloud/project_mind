use super::*;

const STARTED: u64 = 48_668_262_737_952;
const FOREIGN_TIMESTAMP: u64 = 11_440_653_211_871;
const PACKET_TICKS: u64 = 100_000;
const PACKET_FRAMES: u64 = 480;

#[test]
fn foreign_qpc_epoch_preserves_device_progress_for_a_long_stream() {
    let mut clock = PacketClock::default();
    for packet in 0..360_000 {
        let sample = packet * PACKET_FRAMES;
        assert_eq!(
            clock.position(
                STARTED,
                STARTED + (packet + 1) * PACKET_TICKS,
                FOREIGN_TIMESTAMP - 2 * PACKET_TICKS + packet * PACKET_TICKS,
                sample,
                sample,
            ),
            Ok(sample),
            "packet {packet}"
        );
    }
}

#[test]
fn valid_qpc_takes_priority_over_device_frame_drift() {
    let mut clock = PacketClock::default();
    for packet in 0..3 {
        let sample = packet * PACKET_FRAMES;
        assert_eq!(
            clock.position(
                STARTED,
                STARTED + (packet + 1) * PACKET_TICKS,
                STARTED + packet * PACKET_TICKS,
                sample + 123,
                sample,
            ),
            Ok(sample)
        );
    }
}

#[test]
fn genuine_lateness_keeps_the_480_frame_boundary() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, STARTED + 200_000, 960, 1_440),
        Ok(960)
    );
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, STARTED + 200_000, 960, 1_441),
        Err(TimingFault::Late(960))
    );
}

#[test]
fn future_qpc_uses_a_plausible_device_position() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(
            STARTED,
            STARTED + 300_000,
            STARTED + 100_000_000_000,
            960,
            960
        ),
        Ok(960)
    );
}

#[test]
fn foreign_qpc_cannot_turn_an_impossible_device_position_into_silence() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, FOREIGN_TIMESTAMP, u64::MAX, 960),
        Err(TimingFault::InvalidDevicePosition)
    );
}

#[test]
fn first_packet_after_long_system_silence_keeps_its_real_offset() {
    let mut clock = PacketClock::default();
    let silent_seconds = 3_600;
    let sample = silent_seconds * 48_000;
    assert_eq!(
        clock.position(
            STARTED,
            STARTED + silent_seconds * 10_000_000 + PACKET_TICKS,
            FOREIGN_TIMESTAMP,
            sample,
            sample - 4_800,
        ),
        Ok(sample)
    );
}

#[test]
fn tracks_keep_independent_clock_progress() {
    let mut microphone = PacketClock::default();
    let mut system = PacketClock::default();
    for packet in 0..3 {
        let microphone_sample = packet * PACKET_FRAMES;
        let system_sample = (packet + 10) * PACKET_FRAMES;
        let now = STARTED + (packet + 11) * PACKET_TICKS;
        assert_eq!(
            microphone.position(
                STARTED,
                now,
                FOREIGN_TIMESTAMP - 2 * PACKET_TICKS + packet * PACKET_TICKS,
                microphone_sample,
                microphone_sample,
            ),
            Ok(microphone_sample)
        );
        assert_eq!(
            system.position(
                STARTED,
                now,
                STARTED + (packet + 10) * PACKET_TICKS,
                0,
                system_sample,
            ),
            Ok(system_sample)
        );
    }
}

#[test]
fn reported_microphone_packet_is_not_late_with_continuous_device_frames() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, FOREIGN_TIMESTAMP, 960, 960),
        Ok(960)
    );
}

#[test]
fn device_clock_still_rejects_real_late_audio() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, FOREIGN_TIMESTAMP, 0, 960),
        Err(TimingFault::Late(0))
    );
}

#[test]
fn delayed_stream_start_and_recovery_of_qpc_do_not_move_the_track() {
    let mut clock = PacketClock::new(STARTED, STARTED + 2 * PACKET_TICKS);
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, FOREIGN_TIMESTAMP, 0, 0),
        Ok(960)
    );
    assert_eq!(
        clock.position(STARTED, STARTED + 400_000, STARTED, 480, 1_440),
        Ok(1_440)
    );
}
