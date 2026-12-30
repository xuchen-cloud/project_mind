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
    clock.begin_batch(packet.started, packet.now, PACKET_FRAMES, false);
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
    clock.begin_batch(packet.started, packet.now, 960, false);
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
        clock.begin_batch(packet.started, packet.now, PACKET_FRAMES, false);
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
    clock.begin_batch(packet.started, packet.now, PACKET_FRAMES, false);
    assert_eq!(
        clock.place(packet, 360_000 * PACKET_FRAMES),
        Ok(360_006 * PACKET_FRAMES)
    );
}

// Reported 0x1 packet. The preceding callback is synthetic, since the log
// records the written cursor but not the preceding packet's timestamp.
const LONG_MIC: PacketTime = PacketTime {
    started: 50_077_200_940_313,
    now: 50_083_953_527_172,
    timestamp: 50_083_953_406_057,
    device_frame: 55_938_240,
    frames: 480,
    discontinuity: true,
    timestamp_error: false,
};

#[test]
fn microphone_discontinuity_at_packet_67516_keeps_pcm_and_preserves_the_short_gap() {
    let mut clock = PacketClock::default();
    let next = 32_407_680;
    let previous = PacketTime {
        timestamp: LONG_MIC.started + 67_515 * PACKET_TICKS,
        now: LONG_MIC.started + 67_516 * PACKET_TICKS,
        device_frame: LONG_MIC.device_frame - PACKET_FRAMES,
        discontinuity: false,
        ..LONG_MIC
    };
    assert_eq!(clock.place(previous, next - 480), Ok(next - 480));
    // The reported QPC is 675.2465744 s after session start. Do not read
    // the foreign absolute device frame as ~490 seconds of missing sound.
    let start = clock.place(LONG_MIC, next).unwrap();
    assert_eq!(start, 32_411_836);
    let following = PacketTime {
        timestamp: LONG_MIC.timestamp + PACKET_TICKS,
        now: LONG_MIC.now + PACKET_TICKS,
        device_frame: LONG_MIC.device_frame + PACKET_FRAMES,
        discontinuity: false,
        ..LONG_MIC
    };
    assert_eq!(clock.place(following, start + 480), Ok(start + 480));
}

#[test]
fn local_pcm_clock_does_not_turn_existing_drift_into_a_gap_on_a_flagged_packet() {
    let mut clock = PacketClock::default();
    let next = 32_407_680;
    // Already on the PCM clock after an unreliable timestamp earlier in the run.
    let setup = PacketTime {
        now: LONG_MIC.started + 67_515 * PACKET_TICKS,
        timestamp_error: true,
        discontinuity: false,
        ..LONG_MIC
    };
    assert_eq!(clock.place(setup, next - 960), Ok(next - 960));
    let previous = PacketTime {
        timestamp: LONG_MIC.timestamp - PACKET_TICKS,
        now: LONG_MIC.now - PACKET_TICKS,
        discontinuity: false,
        ..LONG_MIC
    };
    assert_eq!(clock.place(previous, next - 480), Ok(next - 480));
    // The same absolute report, but adjacent QPCs prove the 86 ms skew
    // already existed. A continuous microphone must not gain 86 ms of zeros.
    assert_eq!(clock.place(LONG_MIC, next), Ok(next));
    // A subsequent true one-packet gap is preserved even in PCM clock mode.
    let gap = PacketTime {
        now: LONG_MIC.now + 2 * PACKET_TICKS,
        timestamp: LONG_MIC.timestamp + 2 * PACKET_TICKS,
        ..LONG_MIC
    };
    assert_eq!(clock.place(gap, next + 480), Ok(next + 960));
}

#[test]
fn flagged_packets_reject_unreliable_or_unbounded_time_and_keep_the_old_cursor() {
    let mut clock = PacketClock::default();
    let start = LONG_MIC.started;
    let first = PacketTime {
        now: start + PACKET_TICKS,
        timestamp: start,
        device_frame: 0,
        ..LONG_MIC
    };
    assert_eq!(clock.place(first, 0), Ok(0));
    let valid = PacketTime {
        now: start + 2 * PACKET_TICKS,
        timestamp: start + PACKET_TICKS,
        device_frame: 480,
        ..first
    };
    for invalid in [
        PacketTime {
            timestamp_error: true,
            ..valid
        },
        PacketTime {
            timestamp: FIRST.timestamp,
            ..valid
        },
        PacketTime {
            timestamp: valid.now + 1,
            ..valid
        },
        PacketTime {
            now: start + 3 * TICKS_PER_SECOND,
            ..valid
        },
        PacketTime {
            timestamp: start + 3 * TICKS_PER_SECOND,
            now: start + 3 * TICKS_PER_SECOND + PACKET_TICKS,
            ..valid
        },
    ] {
        assert_eq!(clock.place(invalid, 480), Err(TimingFault::Interrupted));
    }
    assert_eq!(clock.place(valid, 480), Ok(480));
    assert_eq!(clock.place(valid, 1920), Err(TimingFault::Late(480)));
}

#[test]
fn flagged_loopback_resume_only_fills_remaining_silence_once() {
    let mut clock = PacketClock::default();
    let start = LONG_MIC.started;
    let first = PacketTime {
        now: start + PACKET_TICKS,
        timestamp: start,
        ..LONG_MIC
    };
    assert_eq!(clock.place(first, 0), Ok(0));
    let resumed = PacketTime {
        now: start + 60 * TICKS_PER_SECOND + PACKET_TICKS,
        timestamp: start + 60 * TICKS_PER_SECOND,
        ..first
    };
    let cursor = 60 * RATE - 4_800;
    assert_eq!(clock.place(resumed, cursor), Ok(60 * RATE));
    let following = PacketTime {
        now: resumed.now + PACKET_TICKS,
        timestamp: resumed.timestamp + PACKET_TICKS,
        discontinuity: false,
        ..resumed
    };
    assert_eq!(clock.place(following, 60 * RATE + 480), Ok(60 * RATE + 480));
}

#[test]
fn hour_of_repeated_discontinuities_never_shifts_the_clean_track_or_counts_a_gap_twice() {
    let mut mic = PacketClock::default();
    let mut system = PacketClock::default();
    let mut mic_next = 0;
    let mut gaps = 0;
    for i in 0..360_000 {
        let time = LONG_MIC.started + i * PACKET_TICKS;
        let packet = PacketTime {
            now: time + PACKET_TICKS,
            timestamp: time,
            device_frame: i * 480,
            discontinuity: false,
            ..LONG_MIC
        };
        let clean_next = i * 480;
        assert_eq!(system.place(packet, clean_next), Ok(clean_next));
        // Each minute omit three microphone callbacks, then send a flagged
        // packet followed by a second flag on a fully contiguous callback.
        let minute_frame = i % 6000;
        if (1500..1503).contains(&minute_frame) {
            continue;
        }
        let mic_packet = PacketTime {
            discontinuity: matches!(minute_frame, 1503 | 1504),
            device_frame: 31_128_326_880 + clean_next,
            ..packet
        };
        let placed = mic.place(mic_packet, mic_next).unwrap();
        assert_eq!(placed, clean_next);
        gaps += placed - mic_next;
        mic_next = placed + 480;
    }
    assert_eq!(gaps, 60 * 3 * 480);
    assert_eq!(mic_next, 3_600 * RATE);
}

#[test]
fn flagged_fractional_period_is_not_hidden_by_normal_clock_jitter_allowance() {
    for (gap_ticks, expected_frames) in [(50_000, 240), (99_999, 480)] {
        let mut clock = PacketClock::default();
        let first = PacketTime {
            now: STARTED + PACKET_TICKS,
            started: STARTED,
            timestamp: STARTED,
            device_frame: 0,
            discontinuity: false,
            ..LONG_MIC
        };
        let flagged = PacketTime {
            timestamp: first.timestamp + PACKET_TICKS + gap_ticks,
            now: first.now + PACKET_TICKS + gap_ticks,
            device_frame: PACKET_FRAMES + expected_frames,
            discontinuity: true,
            ..first
        };
        assert_eq!(clock.place(first, 0), Ok(0));
        assert_eq!(
            clock.place(flagged, PACKET_FRAMES),
            Ok(PACKET_FRAMES + expected_frames)
        );
    }
}

#[test]
fn a_flag_does_not_relabel_earlier_qpc_skew_as_lost_pcm() {
    let mut clock = PacketClock::default();
    let first = PacketTime {
        started: STARTED,
        timestamp: STARTED + 50_000,
        now: STARTED + 150_000,
        device_frame: 0,
        discontinuity: false,
        ..LONG_MIC
    };
    assert_eq!(clock.place(first, 0), Ok(0));
    let second = PacketTime {
        timestamp: first.timestamp + PACKET_TICKS,
        now: first.now + PACKET_TICKS,
        device_frame: 480,
        discontinuity: true,
        ..first
    };
    assert_eq!(clock.place(second, 480), Ok(480));
}

fn timed(ms: u64, now_ms: u64, discontinuity: bool) -> PacketTime {
    PacketTime {
        started: STARTED,
        timestamp: STARTED + ms * 10_000,
        now: STARTED + now_ms * 10_000,
        device_frame: ms * 48,
        discontinuity,
        ..LONG_MIC
    }
}

#[test]
fn flagged_loopback_inside_a_batch_does_not_move_the_first_or_following_packet() {
    for middle in [true, false] {
        let mut clock = PacketClock::default();
        let mut cursor = 0;
        for t in [0, 10] {
            if middle && t == 10 {
                break;
            }
            let mut packet = timed(t, t + 10, false);
            packet.timestamp_error = t == 0;
            clock.begin_batch(STARTED, packet.now, 480, false);
            cursor = clock.place(packet, cursor).unwrap() + 480;
        }
        let (now, times) = if middle {
            (70, &[10, 50, 60][..])
        } else {
            (95, &[50, 60][..])
        };
        clock.begin_batch(
            STARTED,
            STARTED + now * 10_000,
            times.len() as u64 * 480,
            middle,
        );
        for &t in times {
            let placed = clock.place(timed(t, now, t == 50), cursor).unwrap();
            assert_eq!(placed, t * 48);
            cursor = placed + 480;
        }
        // The next drain is still 25 ms late, with no new discontinuity.
        clock.begin_batch(STARTED, STARTED + 1_050_000, 480, false);
        assert_eq!(clock.place(timed(70, 105, false), cursor), Ok(70 * 48));
    }
}

#[test]
fn device_counter_origin_is_not_reused_after_a_discontinuity() {
    let mut clock = PacketClock::default();
    let mut cursor = 0;
    for (t, device_frame) in [(0, 0), (10, 480), (40, 3840), (50, 4320), (60, 4800)] {
        let mut packet = timed(t, 100, t == 40);
        packet.device_frame = device_frame;
        if t == 0 {
            packet.timestamp = 1;
        }
        let pos = clock.place(packet, cursor).unwrap();
        assert_eq!(pos, t * 48);
        cursor = pos + 480;
    }
}

#[test]
fn a_bad_timestamp_before_a_discontinuity_preserves_the_prior_clock_anchor() {
    for sign in [-1i64, 1] {
        let mut clock = PacketClock::default();
        for i in 0..=67_516 {
            let timestamp =
                (LONG_MIC.started as i64 + i * 100_000 + sign * (i * 865_744 / 67_516)) as u64;
            let packet = PacketTime {
                timestamp,
                now: timestamp + 121_115,
                timestamp_error: i == 0 || i == 67_515,
                discontinuity: i == 67_516,
                ..LONG_MIC
            };
            let cursor = i as u64 * 480;
            assert_eq!(clock.place(packet, cursor), Ok(cursor));
        }
    }
}

#[test]
fn one_tick_early_after_each_lost_period_does_not_accumulate_skew_over_an_hour() {
    let mut clock = PacketClock::default();
    let mut next = 0;
    let mut missing = 0;
    for i in 0..360_000 {
        let flagged = i % 6000 == 1501;
        if i % 6000 == 1500 {
            missing += 480;
            continue;
        }
        let timestamp = STARTED + i * PACKET_TICKS - u64::from(flagged);
        let packet = PacketTime {
            started: STARTED,
            timestamp,
            now: timestamp + 121_115,
            timestamp_error: i == 0,
            discontinuity: flagged,
            ..LONG_MIC
        };
        let at = clock.place(packet, next).unwrap();
        assert_eq!(at, i * 480);
        next = at + 480;
    }
    assert_eq!(missing, 60 * 480);
    assert_eq!(next, 3600 * RATE);
}

#[test]
fn loopback_batch_with_slightly_early_qpc_only_inserts_the_measured_gap() {
    for early_ticks in [0, 105, 208, 1000] {
        let mut clock = PacketClock::default();
        let mut cursor = 0;
        for t in [0, 10] {
            let mut packet = timed(t, t + 10, false);
            packet.timestamp_error = t == 0;
            clock.begin_batch(STARTED, packet.now, 480, false);
            cursor = clock.place(packet, cursor).unwrap() + 480;
        }
        clock.begin_batch(STARTED, STARTED + 800_000, 3 * 480, true);
        for t in [20, 60, 70] {
            let mut packet = timed(t, 80, t == 60);
            packet.timestamp -= early_ticks;
            let at = clock.place(packet, cursor).unwrap();
            assert_eq!(at, t * 48);
            cursor = at + 480;
        }
    }
}

#[test]
fn frozen_or_backwards_qpc_cannot_replace_the_last_progressing_anchor() {
    for bad in [1..3, 20..21] {
        let mut clock = PacketClock::default();
        for i in 0..bad.end + 2 {
            let mut packet = timed(i * 10, (i + 1) * 10, i == bad.end);
            if bad.contains(&i) {
                packet.timestamp = STARTED;
            }
            let cursor = i * 480;
            assert_eq!(clock.place(packet, cursor), Ok(cursor));
        }
    }
}

#[test]
fn invalid_loopback_head_does_not_consume_a_later_discontinuity() {
    for now in [70, 95] {
        let mut clock = PacketClock::default();
        assert_eq!(clock.place(timed(0, 10, false), 0), Ok(0));
        let mut cursor = 480;
        clock.begin_batch(STARTED, STARTED + now * 10_000, 1440, true);
        for t in [10, 50, 60] {
            let mut packet = timed(t, now, t == 50);
            packet.timestamp_error = t == 10;
            let at = clock.place(packet, cursor).unwrap();
            assert_eq!(at, t * 48);
            cursor = at + 480;
        }
    }
}
