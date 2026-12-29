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
        Err(PositionError::Late(960))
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
        Err(PositionError::InvalidDevicePosition)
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
fn device_clock_detects_a_stale_reported_position() {
    let mut clock = PacketClock::default();
    assert_eq!(
        clock.position(STARTED, STARTED + 300_000, FOREIGN_TIMESTAMP, 0, 960),
        Err(PositionError::Late(0))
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

// Real Windows startup packet (0x1). Subsequent packets below are synthetic.
const FIRST: PacketTime = PacketTime {
    started: 48_689_017_724_336,
    now: 48_689_017_804_198,
    timestamp: 11_482_162_819_164,
    device_frame: 31_128_326_880,
    frames: 480,
    discontinuity: true,
    timestamp_error: false,
};

#[test]
fn both_foreign_clocks_keep_one_hour_of_pcm_contiguous() {
    let mut clock = PacketClock::default();
    assert_eq!(clock.place(FIRST, 0), Ok(0));
    assert!(clock.uses_local_time());
    for i in 1..360_000 {
        let packet = PacketTime {
            now: FIRST.now + i * PACKET_TICKS,
            timestamp: FIRST.timestamp + 2 * i * PACKET_TICKS,
            device_frame: match i % 4 {
                0 => FIRST.device_frame + i * PACKET_FRAMES,
                1 => FIRST.device_frame,
                2 => 0,
                _ => u64::MAX,
            },
            discontinuity: false,
            ..FIRST
        };
        let next = i * PACKET_FRAMES;
        assert_eq!(clock.place(packet, next), Ok(next), "packet {i}");
    }
}

#[test]
fn buffered_packets_use_pcm_length_and_resume_after_loopback_silence() {
    let mut clock = PacketClock::default();
    assert_eq!(clock.place(FIRST, 0), Ok(0));
    let packet = PacketTime {
        now: FIRST.now + 6 * PACKET_TICKS,
        frames: 240,
        discontinuity: false,
        ..FIRST
    };
    assert_eq!(clock.place(packet, 480), Ok(480));
    assert_eq!(clock.place(packet, 720), Ok(720));
    let resumed = PacketTime {
        now: FIRST.started + 60 * 10_000_000,
        ..packet
    };
    assert_eq!(clock.place(resumed, 60 * RATE - 4_800), Ok(60 * RATE - 240));
    let mut new_session = PacketClock::default();
    assert_eq!(new_session.place(FIRST, 0), Ok(0));
}

#[test]
fn untrusted_timestamp_does_not_mask_data_loss() {
    let mut clock = PacketClock::default();
    let packet = PacketTime {
        timestamp_error: true,
        ..FIRST
    };
    assert_eq!(clock.place(packet, 0), Ok(0));
    assert_eq!(clock.place(packet, 480), Err(TimingFault::Interrupted));
}

#[test]
fn frozen_metadata_switches_to_pcm_but_corroborated_late_packets_fail() {
    let packet = PacketTime {
        timestamp: FIRST.started,
        device_frame: 0,
        discontinuity: false,
        ..FIRST
    };
    let mut clock = PacketClock::default();
    assert_eq!(clock.place(packet, 0), Ok(0));
    assert_eq!(clock.place(packet, 480), Ok(480));
    assert_eq!(clock.place(packet, 960), Ok(960));
    let mut delayed = PacketClock::default();
    assert_eq!(delayed.place(packet, 0), Ok(0));
    let late = PacketTime {
        now: FIRST.now + 5 * PACKET_TICKS,
        timestamp: FIRST.started + PACKET_TICKS,
        device_frame: 480,
        ..packet
    };
    assert_eq!(delayed.place(late, 1920), Err(TimingFault::Late(480)));
}

#[test]
fn continuously_delivered_pcm_survives_drift_in_both_reported_clocks() {
    let mut mic = PacketClock::default();
    let mut system = PacketClock::new(FIRST.started, FIRST.started + 2 * PACKET_TICKS);
    for i in 0..2_000 {
        let next = i * PACKET_FRAMES;
        let packet = PacketTime {
            now: FIRST.now + i * PACKET_TICKS,
            timestamp: FIRST.started + i * 99_000,
            device_frame: i * 475,
            discontinuity: false,
            ..FIRST
        };
        assert_eq!(mic.place(packet, next), Ok(next));
        let system_packet = PacketTime {
            now: packet.now + 2 * PACKET_TICKS,
            timestamp: FIRST.started + (i + 2) * PACKET_TICKS,
            device_frame: next,
            ..packet
        };
        let system_next = if i == 0 { 0 } else { next + 960 };
        assert_eq!(system.place(system_packet, system_next), Ok(next + 960));
    }
}

// The earlier sequence=2 report did not include the device position.
// Exercise both a progressing counter and one that stays at zero.
#[test]
fn third_packet_with_foreign_qpc_keeps_pcm_with_either_counter() {
    for stride in [0, PACKET_FRAMES] {
        let mut clock = PacketClock::default();
        for i in 0..3 {
            let packet = PacketTime {
                started: STARTED,
                now: STARTED + (i + 1) * PACKET_TICKS,
                timestamp: FOREIGN_TIMESTAMP - (2 - i) * PACKET_TICKS,
                device_frame: i * stride,
                discontinuity: false,
                ..FIRST
            };
            let next = i * PACKET_FRAMES;
            assert_eq!(clock.place(packet, next), Ok(next));
        }
        assert_eq!(clock.uses_local_time(), stride == 0);
    }
}

#[test]
fn local_loopback_inserts_sixty_ms_of_silence_before_an_isolated_packet() {
    let mut clock = PacketClock::default();
    assert_eq!(clock.place(FIRST, 0), Ok(0));
    let packet = PacketTime {
        now: FIRST.started + 800_000,
        discontinuity: false,
        ..FIRST
    };
    clock.begin_batch(packet.started, packet.now, PACKET_FRAMES);
    assert_eq!(clock.place(packet, 480), Ok(3360));
}

#[test]
fn local_batch_keeps_short_silence_and_buffered_packets_contiguous() {
    let mut clock = PacketClock::default();
    assert_eq!(clock.place(FIRST, 0), Ok(0));
    let packet = PacketTime {
        now: FIRST.started + 800_000,
        discontinuity: false,
        ..FIRST
    };
    clock.begin_batch(packet.started, packet.now, 960);
    assert_eq!(clock.place(packet, 480), Ok(2880));
    assert_eq!(clock.place(packet, 3360), Ok(3360));
}

#[test]
fn local_batches_keep_one_hour_of_pcm_contiguous_and_short_silence_afterwards() {
    let mut clock = PacketClock::default();
    for i in 0..360_000 {
        let packet = PacketTime {
            now: FIRST.started + (i + 1) * PACKET_TICKS,
            discontinuity: false,
            ..FIRST
        };
        clock.begin_batch(packet.started, packet.now, PACKET_FRAMES);
        assert_eq!(
            clock.place(packet, i * PACKET_FRAMES),
            Ok(i * PACKET_FRAMES)
        );
    }
    let packet = PacketTime {
        now: FIRST.started + 360_007 * PACKET_TICKS,
        discontinuity: false,
        ..FIRST
    };
    clock.begin_batch(packet.started, packet.now, PACKET_FRAMES);
    assert_eq!(
        clock.place(packet, 360_000 * PACKET_FRAMES),
        Ok(360_006 * PACKET_FRAMES)
    );
}
