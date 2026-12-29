# 本地字幕按语段确认

[#404](https://github.com/xuchen-cloud/project_mind/issues/404) 使用 [sherpa-onnx 1.13.8 的 Rust 示例](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/rust-api-examples/examples/sense_voice_simulate_streaming_microphone.rs) 中的 LinearResampler 和 VoiceActivityDetector。模型来源、固定版本和许可见 [Silero 资源说明](../../src-tauri/resources/silero/README.md)。继续使用原来的 SenseVoice Small int8、双轨采集和补转写数据库。

## 行为

- 麦克风和系统音频的副本各自重采样再混音。Silero 和 SenseVoice 分别在独立辅助进程中运行。停顿后对确认的语段做一次识别。本地不再滚动预览，云端预览偏好保留。双轨原音与五分钟静音暂停链路不变。
- 正常句尾等待 800 ms，最短语音 250 ms，两侧各保留最多 250 ms 上下文。长语段超过约 10 秒后 SDK 会缩短静音判定并提高阈值。确认持续讲话达到 12 秒仍未结束时强制切段，重置检测状态，连续语音保留 350 ms 重叠供拼接。字幕延迟还包括推理和排队时间。
- 结束时用静音让检测器完成句尾判定。送入识别的样本与时间都限于实际音频。补转写从未确认音频的起点重读，保留跨段待合并文字。旧 FSMN 检查点使用保存的活动段起点恢复。

## 2026-12-29 对照

在 macOS 使用同一份官方 zh.wav 和 SenseVoice 模型，对照 8e0fdc93 的旧分段流程。把不同长度的静音插到 16 kHz 音频第 52000 个样本处，原音中的“九点”和“至下午”之间另有自然停顿。表中时长仅指额外静音。

| 额外静音 | 旧版段数 | 新版段数 | 新版文字 |
| --- | --- | --- | --- |
| 0、200 ms | 1 | 1 | 开放时间早上9点至下午5点。 |
| 400、500、600 ms | 2 | 1 | 开放时间早上9点至下午5点。 |
| 800 ms | 2 | 2 | 开放时间早上9点。至下午5点。 |
| 1000 ms | 2 | 2 | 开放时间早上9点。是下午5点。 |

同一中文样本生成 53.736 秒、48 kHz 双轨 WAV，重复八次。旧版两次把“开放”识别为“开饭”，新版八次均为“开放”，两版都得到八段。新版断点重启前后逐段时间和文字一致。另测 24 秒裁片连续重复，六次目标短语均保留，长句仍可能在短语中间分段。30 秒连续发音触发两次强制切分，检查了重叠样本和时间轴。慢推理测试、检测器拒绝无效输入、Windows 格式双轨原音保存回归通过。

复测时将 `PROJECT_MIND_TEST_MODEL_DIR` 设为含 `test_wavs/zh.wav` 的官方模型目录，将 `PROJECT_MIND_TEST_ASR_HELPER_BIN` 设为构建出的桌面可执行文件。运行以下命令，测试只启动无窗口辅助进程。

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --test-threads=1 official_pause_boundaries live_mixed_capture_generates_chinese_transcript official_repeated_chinese_recovery
```

## 微弱背景人声对照

从官方 zh.wav 和 en.wav 中分别取一条作主讲、另一条作背景，再交换角色。背景取 0.8 到 4.8 秒，按主讲对应四秒的 RMS 对齐后衰减。中文主讲参考电平约为 −16.2 dBFS，英文为 −14.2 dBFS。每条录音先让两人同时说话，再在主讲停顿期间单独播放背景，最后只播放主讲作对照。用每个样本复制三次的方式生成 48 kHz 双声道、10 ms 回调，送入新旧 LiveLocalHandle 和真实 SenseVoice 辅助进程。没有打开真实录音设备。

表内为主讲停顿期间出现背景字幕的次数，每档包含中、英文互换的两次试验。干净双轨把主讲放在麦克风轨、背景放在系统轨。同轨试验将两人混入麦克风轨，加入 RMS 为 −55 dBFS 的白噪声，系统轨为静音。

| 背景比主讲低 | 旧版干净双轨 | 新版干净双轨 | 新版同轨加底噪 |
| --- | --- | --- | --- |
| 20 dB | 2/2 | 2/2 | 2/2 |
| 30 dB | 2/2 | 2/2 | 2/2 |
| 40 dB | 2/2 | 2/2 | 0/2 |
| 50 dB | 2/2 | 0/2 | 0/2 |
| 60 dB | 0/2 | 0/2 | 0/2 |

同时讲话时，低 20 到 60 dB 的背景没有单独成句，但主讲词可能受干扰。新版在干净双轨的 20 dB 档把“开放”听成“开饭”，英文主讲的 40 dB 档也有错词。两人等响时有一次完全转写成背景语言。以上仅为两条公开音频的有限对照，不能推断产品截断阈值或总体准确率。Silero 区分语音和非语音，无法判断发言者身份。本次没有增加音量硬门限，以免丢失远场参会者的内容。

## 平台验证范围

Windows x86_64 MSVC 的独立模块类型检查覆盖 WASAPI、进程管道、本地实时链路和实际 sherpa Rust 接口，跳过原生库链接。整机声卡、远场会议、背景人声及打包启动仍待 [#294](https://github.com/xuchen-cloud/project_mind/issues/294) 实机验证。
