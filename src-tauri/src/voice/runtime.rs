use super::{
    contracts::{RecordTarget, SpeechProfile, VoiceSessionSnapshot},
    live_local::{LiveLocalHandle, RecognitionUpdate},
    live_paraformer::LiveParaformerHandle,
    local_asr::LocalAsrWorker,
    storage::{
        preflight_storage, recover_partial_tracks, AudioChunkManifest, PersistedVoiceSession,
        WriterHandle,
    },
};
use crate::db::Database;
use anyhow::{anyhow, Result};
use chrono::Local;
use rand::RngCore;
use std::{path::Path, time::Instant};

#[cfg(target_os = "macos")]
use super::capture::macos::{
    MacCaptureFault as NativeCaptureFault, MacCaptureOutputs as NativeCaptureOutputs,
    MacCaptureSession as NativeCaptureSession,
};
#[cfg(target_os = "windows")]
use super::capture::windows::{
    WindowsCaptureFault as NativeCaptureFault, WindowsCaptureOutputs as NativeCaptureOutputs,
    WindowsCaptureSession as NativeCaptureSession,
};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use super::capture::AudioSource;

const AUDIO_QUEUE_CAPACITY: usize = 256;

#[derive(Default)]
pub struct VoiceRuntime {
    active: Option<ActiveSession>,
}

struct ActiveSession {
    live_degraded: bool,
    persisted: PersistedVoiceSession,
    recording_since: Option<Instant>,
    run: Option<CaptureRun>,
    interim_text: Option<String>,
    pending_save: Option<StoppedRun>,
    pending_updates: Vec<RecognitionUpdate>,
}

enum PreparedRecognition {
    Local {
        worker: LocalAsrWorker,
        preview_enabled: bool,
        live_enabled: bool,
    },
    Paraformer {
        endpoint: String,
        api_key: String,
        credential_profile_id: i64,
        preview_enabled: bool,
        live_enabled: bool,
    },
}

enum ActiveRecognition {
    Local(LiveLocalHandle),
    Paraformer(LiveParaformerHandle),
}

impl ActiveRecognition {
    fn degraded(&self) -> bool {
        match self {
            Self::Local(handle) => handle.degraded(),
            Self::Paraformer(handle) => handle.degraded(),
        }
    }
    fn set_live_enabled(&self, enabled: bool) {
        match self {
            Self::Local(handle) => handle.set_live_enabled(enabled),
            Self::Paraformer(handle) => handle.set_live_enabled(enabled),
        }
    }
    fn live_enabled(&self) -> bool {
        match self {
            Self::Local(handle) => handle.live_enabled(),
            Self::Paraformer(handle) => handle.live_enabled(),
        }
    }

    fn try_result(&self) -> Option<Result<RecognitionUpdate>> {
        match self {
            Self::Local(handle) => handle.try_result(),
            Self::Paraformer(handle) => handle.try_result(),
        }
    }

    fn finish(self) -> Vec<Result<RecognitionUpdate>> {
        match self {
            Self::Local(handle) => handle.retire(),
            Self::Paraformer(handle) => handle.retire(),
        }
    }
}

struct CaptureRun {
    activity: super::activity::ActivityHandle,
    workspace_root: std::path::PathBuf,
    session_id: String,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    capture: Option<NativeCaptureSession>,
    microphone_writer: WriterHandle,
    system_writer: WriterHandle,
    recognition: Option<ActiveRecognition>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    faults: tokio::sync::mpsc::Receiver<NativeCaptureFault>,
}

/// The voice owner serializes lifecycle transitions. Authorization only holds
/// current_workspace long enough to compare its generation; slow work then uses
/// the capture connection, leaving the application's shared DB available.
pub(crate) fn with_serialized_storage<T>(
    runtime: &std::sync::Mutex<VoiceRuntime>,
    storage: &std::sync::Mutex<Database>,
    authorize: impl FnOnce() -> Result<()>,
    action: impl FnOnce(&mut VoiceRuntime, &mut Database) -> Result<T>,
) -> Result<T> {
    let mut voice = crate::lock_mutex(runtime);
    authorize()?;
    action(&mut voice, &mut crate::lock_mutex(storage))
}

impl VoiceRuntime {
    pub fn apply_live_transcription_setting(
        &mut self,
        db: &mut Database,
        settings: &super::contracts::VoiceSettings,
    ) -> Result<()> {
        if let Some(active) = self.active.as_ref() {
            let input = super::contracts::LiveTranscriptionInput {
                session_id: active.persisted.session_id.clone(),
                expected_revision: active.persisted.revision,
                enabled: settings.live_transcription_enabled,
            };
            self.set_live_transcription_settings(db, &input, Some(settings.clone()))?;
        } else {
            db.voice_settings_upsert(settings)?;
        }
        Ok(())
    }

    pub fn set_live_transcription(
        &mut self,
        db: &mut Database,
        input: &super::contracts::LiveTranscriptionInput,
    ) -> Result<VoiceSessionSnapshot> {
        self.set_live_transcription_settings(db, input, None)
    }

    fn set_live_transcription_settings(
        &mut self,
        db: &mut Database,
        input: &super::contracts::LiveTranscriptionInput,
        settings: Option<super::contracts::VoiceSettings>,
    ) -> Result<VoiceSessionSnapshot> {
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| anyhow!("no active recording session"))?;
        verify(active, &input.session_id, input.expected_revision)?;
        if active.pending_save.is_some()
            || matches!(active.persisted.lifecycle.as_str(), "ending" | "ended")
        {
            return Err(anyhow!("录音正在结束或等待保存，无法修改实时转写"));
        }
        if let Some(run) = active.run.as_ref() {
            persist_available_transcripts(
                db,
                &active.persisted.session_id,
                active.persisted.capture_epoch,
                run,
                &mut active.interim_text,
                &mut active.pending_updates,
            )?;
        }
        let mut settings = settings.unwrap_or(db.voice_settings_get()?);
        settings.live_transcription_enabled = input.enabled;
        let persisted = db.voice_live_transcription_control(
            &input.session_id,
            input.expected_revision,
            active.persisted.capture_epoch,
            &settings,
        )?;
        if let Some(recognition) = active.run.as_ref().and_then(|run| run.recognition.as_ref()) {
            recognition.set_live_enabled(input.enabled);
        }
        active.persisted = persisted;
        active.live_degraded = false;
        active.interim_text = None;
        let mut result = snapshot_active(db, active)?;
        result.live_transcription_enabled =
            input.enabled && db.voice_settings_get()?.speech_profile.is_some();
        result.live_transcription_degraded = false;
        Ok(result)
    }

    pub fn set_live_preview_enabled(&mut self, enabled: bool) {
        if let Some(active) = self.active.as_mut() {
            if !enabled {
                active.interim_text = None;
            }
            if let Some(recognition) = active.run.as_ref().and_then(|run| run.recognition.as_ref())
            {
                match recognition {
                    ActiveRecognition::Local(handle) => handle.set_preview_enabled(enabled),
                    ActiveRecognition::Paraformer(handle) => handle.set_preview_enabled(enabled),
                }
            }
        }
    }

    pub fn reset(&mut self) {
        debug_assert!(self.active.is_none());
        self.active = None;
    }

    pub fn start(
        &mut self,
        db: &mut Database,
        workspace_root: &Path,
        target: &RecordTarget,
        request_id: &str,
    ) -> Result<VoiceSessionSnapshot> {
        if let Some(active) = &self.active {
            let _persisted = db
                .voice_session_by_request(request_id)?
                .filter(|session| session.session_id == active.persisted.session_id)
                .ok_or_else(|| anyhow!("another recording session already owns audio capture"))?;
            return snapshot_active(db, active);
        }
        preflight_storage(workspace_root)?;
        preflight_capture()?;
        let recognition = prepare_recognition(db)?;
        let session_id = new_session_id();
        let title = format!("语音记录 · {}", Local::now().format("%Y-%m-%d %H:%M"));
        let persisted = db.voice_session_create(target, request_id, &session_id, &title)?;
        if persisted.lifecycle != "preparing" {
            return snapshot(db, &persisted, None, None);
        }
        register_cloud_epoch(db, &persisted, recognition.as_ref())?;
        let run = match start_capture_run(
            workspace_root,
            &persisted.session_id,
            persisted.capture_epoch,
            persisted.active_ms,
            recognition,
        ) {
            Ok(run) => run,
            Err(error) => {
                let persisted = db.voice_session_transition(
                    &persisted.session_id,
                    persisted.revision,
                    "paused",
                    Some("capture_start_failed"),
                    persisted.active_ms,
                    persisted.capture_epoch,
                )?;
                self.active = Some(ActiveSession {
                    live_degraded: false,
                    persisted,
                    recording_since: None,
                    run: None,
                    interim_text: None,
                    pending_save: None,
                    pending_updates: Vec::new(),
                });
                return Err(error);
            }
        };
        let mut active = ActiveSession {
            live_degraded: false,
            persisted,
            recording_since: Some(Instant::now()),
            run: Some(run),
            interim_text: None,
            pending_save: None,
            pending_updates: Vec::new(),
        };
        match db.voice_session_transition(
            &active.persisted.session_id,
            active.persisted.revision,
            "recording",
            None,
            active.persisted.active_ms,
            active.persisted.capture_epoch,
        ) {
            Ok(persisted) => active.persisted = persisted,
            Err(error) => {
                stop_for_save(&mut active, "paused", "storage_fault")?;
                self.active = Some(active);
                return Err(error);
            }
        }
        let result = snapshot_active(db, &active);
        self.active = Some(active);
        result
    }

    pub fn pause(
        &mut self,
        db: &mut Database,
        session_id: &str,
        expected_revision: u64,
    ) -> Result<VoiceSessionSnapshot> {
        self.load_if_needed(db, session_id)?;
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| anyhow!("voice session not found"))?;
        verify(active, session_id, expected_revision)?;
        if active.persisted.lifecycle == "paused" {
            return snapshot_active(db, active);
        }
        if active.persisted.lifecycle != "recording" {
            return Err(anyhow!("voice session cannot be paused from current state"));
        }
        stop_for_save(active, "paused", "user")?;
        save_stopped_session(db, active)?;
        snapshot_active(db, active)
    }

    pub fn resume(
        &mut self,
        db: &mut Database,
        workspace_root: &Path,
        session_id: &str,
        expected_revision: u64,
    ) -> Result<VoiceSessionSnapshot> {
        self.load_if_needed(db, session_id)?;
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| anyhow!("voice session not found"))?;
        verify(active, session_id, expected_revision)?;
        if active.pending_save.is_some() {
            return Err(anyhow!("音频保存待重试，完成后才能继续录音"));
        }
        if active.persisted.lifecycle != "paused" {
            return Err(anyhow!("voice session is not paused"));
        }
        preflight_storage(workspace_root)?;
        preflight_capture()?;
        let mut recognition = prepare_recognition(db)?;
        if active.live_degraded {
            if let Some(prepared) = recognition.as_mut() {
                match prepared {
                    PreparedRecognition::Local { live_enabled, .. }
                    | PreparedRecognition::Paraformer { live_enabled, .. } => *live_enabled = false,
                }
            }
        }
        let epoch = active
            .persisted
            .capture_epoch
            .checked_add(1)
            .ok_or_else(|| anyhow!("capture epoch exhausted"))?;
        // Reserve the epoch before creating files, including failed start attempts.
        active.persisted = db.voice_session_transition(
            session_id,
            expected_revision,
            "paused",
            Some("capture_start_pending"),
            active.persisted.active_ms,
            epoch,
        )?;
        register_cloud_epoch(db, &active.persisted, recognition.as_ref())?;
        let run = start_capture_run(
            workspace_root,
            session_id,
            epoch,
            active.persisted.active_ms,
            recognition,
        )?;
        active.recording_since = Some(Instant::now());
        active.run = Some(run);
        active.interim_text = None;
        match db.voice_session_transition(
            session_id,
            active.persisted.revision,
            "recording",
            None,
            active.persisted.active_ms,
            epoch,
        ) {
            Ok(persisted) => active.persisted = persisted,
            Err(error) => {
                stop_for_save(active, "paused", "storage_fault")?;
                return Err(error);
            }
        }
        snapshot_active(db, active)
    }

    pub fn end(
        &mut self,
        db: &mut Database,
        session_id: &str,
        expected_revision: u64,
    ) -> Result<VoiceSessionSnapshot> {
        self.load_if_needed(db, session_id)?;
        verify(
            self.active
                .as_ref()
                .ok_or_else(|| anyhow!("voice session not found"))?,
            session_id,
            expected_revision,
        )?;
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| anyhow!("voice session not found"))?;
        if active.persisted.lifecycle == "ended" {
            return snapshot_active(db, active);
        }
        stop_for_save(active, "ending", "user")?;
        save_stopped_session(db, active)?;
        let result = snapshot_active(db, active);
        self.active = None;
        result
    }

    pub fn snapshot(
        &mut self,
        db: &mut Database,
        workspace_root: &Path,
    ) -> Result<Option<VoiceSessionSnapshot>> {
        let mut storage_fault = None;
        if let Some(active) = self.active.as_mut() {
            if active.pending_save.is_some() {
                // Disk/database failures must not leave a stopped capture looking live.
                // Keep its recoverable save operation and retry on the next supervisor tick.
                if let Err(error) = save_stopped_session(db, active) {
                    active.persisted.pause_reason = Some(format!("保存待重试：{error}"));
                }
            }
            if active.persisted.lifecycle == "ended" {
                self.active = None;
            }
        }
        if let Some(active) = self.active.as_mut() {
            if let Some(run) = &active.run {
                let persisted = persist_manifests(
                    db,
                    &active.persisted.session_id,
                    &run.microphone_writer.take_completed(),
                )
                .and_then(|_| {
                    persist_manifests(
                        db,
                        &active.persisted.session_id,
                        &run.system_writer.take_completed(),
                    )
                });
                if let Err(error) = persisted {
                    storage_fault = Some(format!("storage_fault: {error}"));
                }
                // Recognition failures are independent of capture/storage health.
                if let Err(error) = persist_available_transcripts(
                    db,
                    &active.persisted.session_id,
                    active.persisted.capture_epoch,
                    run,
                    &mut active.interim_text,
                    &mut active.pending_updates,
                ) {
                    storage_fault = Some(format!("storage_fault: {error}"));
                }
            }
        }
        if self.active.is_none() {
            if let Some(mut persisted) = db.voice_current_session()? {
                if persisted.lifecycle != "ended" {
                    for manifest in recover_partial_tracks(workspace_root, &persisted.session_id)? {
                        db.voice_audio_chunk_insert(&persisted.session_id, &manifest)?;
                    }
                    db.voice_cloud_finish_epochs(&persisted.session_id)?;
                    persisted = db.voice_session_transition(
                        &persisted.session_id,
                        persisted.revision,
                        "paused",
                        Some("recovered"),
                        persisted
                            .active_ms
                            .max(db.voice_saved_duration_ms(&persisted.session_id)?),
                        persisted.capture_epoch,
                    )?;
                }
                self.active = Some(ActiveSession {
                    live_degraded: false,
                    persisted,
                    recording_since: None,
                    run: None,
                    interim_text: None,
                    pending_save: None,
                    pending_updates: Vec::new(),
                });
            }
        }
        let capture_fault = self
            .active
            .as_mut()
            .and_then(|active| active.run.as_mut())
            .and_then(capture_run_fault);
        let silent = self
            .active
            .as_ref()
            .and_then(|active| active.run.as_ref())
            .is_some_and(|run| run.activity.should_pause());
        let pause_reason = storage_fault
            .as_deref()
            .or(capture_fault.as_deref())
            .or(silent.then_some("silence"));
        if let Some(reason) = pause_reason {
            let active = self.active.as_mut().expect("checked active session");
            stop_for_save(active, "paused", reason)?;
            if let Err(error) = save_stopped_session(db, active) {
                active.persisted.pause_reason = Some(format!("保存待重试：{error}"));
            }
        }
        self.active
            .as_ref()
            .map(|active| snapshot_active(db, active))
            .transpose()
    }

    pub fn has_unfinished_session(
        &mut self,
        db: &mut Database,
        _workspace_root: &Path,
    ) -> Result<bool> {
        // Checking the switch fence must never initialize models, recover files,
        // or drain a capture run while holding current_workspace.
        if self.active.as_ref().is_some_and(|active| {
            active.persisted.lifecycle == "ended"
                && active.run.is_none()
                && active.pending_save.is_none()
        }) {
            self.active = None;
        }
        Ok(self.active.is_some() || db.voice_current_session()?.is_some())
    }

    pub(crate) fn needs_supervision(&self) -> bool {
        self.active
            .as_ref()
            .is_some_and(|active| active.run.is_some() || active.pending_save.is_some())
    }

    fn load_if_needed(&mut self, db: &mut Database, session_id: &str) -> Result<()> {
        if self.active.is_none() {
            let persisted = db
                .voice_session_get(session_id)?
                .ok_or_else(|| anyhow!("voice session not found"))?;
            self.active = Some(ActiveSession {
                live_degraded: false,
                persisted,
                recording_since: None,
                run: None,
                interim_text: None,
                pending_save: None,
                pending_updates: Vec::new(),
            });
        }
        Ok(())
    }
}

fn stop_for_save(active: &mut ActiveSession, phase: &str, reason: &str) -> Result<()> {
    if let Some(recognition) = active.run.as_ref().and_then(|run| run.recognition.as_ref()) {
        active.live_degraded |= recognition.degraded();
    }
    if active.pending_save.is_none() {
        let elapsed = active
            .recording_since
            .take()
            .map(|start| start.elapsed().as_millis() as u64)
            .unwrap_or(0);
        active.persisted.active_ms = active.persisted.active_ms.saturating_add(elapsed);
        active.pending_save = Some(stop_capture_run(active.run.take())?);
    }
    active.persisted.lifecycle = phase.into();
    active.persisted.pause_reason = Some(
        active
            .pending_save
            .as_ref()
            .and_then(|saved| saved.storage_error.clone())
            .unwrap_or_else(|| reason.into()),
    );
    active.interim_text = None;
    Ok(())
}

fn save_stopped_session(db: &Database, active: &mut ActiveSession) -> Result<()> {
    if active.live_degraded {
        db.voice_live_transcription_suppress(true)?;
    }
    let Some(saved) = &active.pending_save else {
        return Ok(());
    };
    let id = &active.persisted.session_id;
    persist_manifests(db, id, &saved.manifests)?;
    db.voice_recover_audio(id)?;
    // Keep final text in memory until all database writes succeed; a retry is idempotent.
    for update in &active.pending_updates {
        persist_recognition_update(db, id, active.persisted.capture_epoch, update)?;
    }
    for update in &saved.results {
        match update {
            Ok(update) => {
                persist_recognition_update(db, id, active.persisted.capture_epoch, update)?
            }
            Err(error) => {
                db.voice_recognition_failed(id, active.persisted.capture_epoch, &error.to_string())?
            }
        }
    }
    db.voice_cloud_finish_epochs(id)?;
    let phase = if active.persisted.lifecycle == "ending" {
        "ended"
    } else {
        "paused"
    };
    let auto_diarization = phase == "ended"
        && matches!(
            db.voice_settings_get()?.speech_profile,
            Some(super::contracts::SpeechProfile::SenseVoiceOnnx { .. })
        )
        && super::diarization_model::status(&crate::default_app_data_dir()?).ready;
    active.persisted = db.voice_session_save_stopped(
        id,
        active.persisted.revision,
        phase,
        active.persisted.pause_reason.as_deref(),
        db.voice_saved_duration_ms(id)?,
        active.persisted.capture_epoch,
        auto_diarization,
    )?;
    active.pending_save = None;
    active.pending_updates.clear();
    Ok(())
}

fn verify(active: &ActiveSession, session_id: &str, expected_revision: u64) -> Result<()> {
    if active.persisted.session_id != session_id {
        return Err(anyhow!(
            "another recording session owns the capture runtime"
        ));
    }
    if active.persisted.revision != expected_revision {
        return Err(anyhow!("voice session revision conflict"));
    }
    Ok(())
}

fn snapshot_active(db: &Database, active: &ActiveSession) -> Result<VoiceSessionSnapshot> {
    let mut result = snapshot(
        db,
        &active.persisted,
        active.recording_since,
        active.interim_text.as_deref(),
    )?;
    let recognition = active.run.as_ref().and_then(|run| run.recognition.as_ref());
    result.live_transcription_degraded = active.live_degraded
        || db.voice_live_transcription_suppressed()?
        || recognition.is_some_and(ActiveRecognition::degraded);
    result.live_transcription_enabled = recognition
        .map(ActiveRecognition::live_enabled)
        .unwrap_or(result.live_transcription_enabled && !result.live_transcription_degraded);
    result.activity_warning = active
        .run
        .as_ref()
        .and_then(|run| run.activity.warning())
        .map(str::to_owned);
    Ok(result)
}

fn snapshot(
    db: &Database,
    session: &PersistedVoiceSession,
    recording_since: Option<Instant>,
    interim_text: Option<&str>,
) -> Result<VoiceSessionSnapshot> {
    let elapsed = recording_since
        .map(|started| started.elapsed().as_millis() as u64)
        .unwrap_or_default();
    Ok(VoiceSessionSnapshot {
        live_transcription_enabled: {
            let settings = db.voice_settings_get()?;
            settings.live_transcription_enabled
                && !db.voice_live_transcription_suppressed()?
                && settings.speech_profile.is_some()
        },
        live_transcription_degraded: db.voice_live_transcription_suppressed()?,
        activity_warning: None,
        project_id: db.voice_session_project_id(session.project_note_id)?,
        recognition_error: db
            .voice_recognition_error(&session.session_id, Some(session.capture_epoch))?,
        session_id: session.session_id.clone(),
        revision: session.revision,
        phase: session.lifecycle.clone(),
        active_ms: session.active_ms.saturating_add(elapsed),
        pause_reason: session.pause_reason.clone(),
        interim_text: interim_text.map(str::to_string),
        project_note_id: session.project_note_id,
        workspace_note_id: session.workspace_note_id,
    })
}

fn new_session_id() -> String {
    let mut bytes = [0_u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

fn persist_manifests(
    db: &Database,
    session_id: &str,
    manifests: &[AudioChunkManifest],
) -> Result<()> {
    for manifest in manifests {
        db.voice_audio_chunk_insert(session_id, manifest)?;
    }
    Ok(())
}

fn prepare_recognition(db: &Database) -> Result<Option<PreparedRecognition>> {
    let settings = db.voice_settings_get()?;
    match settings.speech_profile {
        Some(SpeechProfile::SenseVoiceOnnx { .. }) => {
            let cache = crate::default_app_data_dir()?;
            Ok(Some(PreparedRecognition::Local {
                worker: LocalAsrWorker::start(&cache)?,
                preview_enabled: settings.live_preview_enabled,
                live_enabled: settings.live_transcription_enabled
                    && !db.voice_live_transcription_suppressed()?,
            }))
        }
        Some(SpeechProfile::Paraformer {
            endpoint,
            model,
            credential_profile_id,
        }) => {
            if model != "paraformer-realtime-v2" {
                return Err(anyhow!("unsupported Paraformer model"));
            }
            super::paraformer::validate_endpoint(&endpoint)?;
            let profile_id =
                credential_profile_id.ok_or_else(|| anyhow!("请先选择 Paraformer 凭据"))?;
            let api_key = db.voice_credential_from_ai_profile(profile_id)?;
            Ok(Some(PreparedRecognition::Paraformer {
                endpoint,
                api_key,
                credential_profile_id: profile_id,
                preview_enabled: settings.live_preview_enabled,
                live_enabled: settings.live_transcription_enabled
                    && !db.voice_live_transcription_suppressed()?,
            }))
        }
        None => Ok(None),
    }
}

#[cfg(test)]
fn persist_transcripts(
    db: &Database,
    session_id: &str,
    results: Vec<Result<RecognitionUpdate>>,
) -> Result<()> {
    let mut first_error = None;
    for result in results {
        let result = match result {
            Ok(RecognitionUpdate::Final(result)) => result,
            Ok(_) => continue,
            Err(error) => {
                if first_error.is_none() {
                    first_error = Some(error);
                }
                continue;
            }
        };
        if result.text.trim().is_empty() {
            continue;
        }
        if let Err(error) = db.voice_transcript_append_final(
            session_id,
            &result.provider_key,
            result.start_ms,
            result.end_ms,
            &result.text,
            None,
        ) {
            if first_error.is_none() {
                first_error = Some(error);
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn register_cloud_epoch(
    db: &Database,
    session: &PersistedVoiceSession,
    recognition: Option<&PreparedRecognition>,
) -> Result<()> {
    if matches!(recognition, Some(PreparedRecognition::Local { .. })) {
        db.voice_local_epoch(
            &session.session_id,
            session.capture_epoch,
            session.active_ms,
        )?;
    }
    if let Some(PreparedRecognition::Paraformer {
        endpoint,
        credential_profile_id,
        ..
    }) = recognition
    {
        db.voice_cloud_epoch(
            &session.session_id,
            session.capture_epoch,
            session.active_ms,
            endpoint,
            *credential_profile_id,
        )?;
    }
    Ok(())
}

fn persist_recognition_update(
    db: &Database,
    session: &str,
    epoch: u64,
    update: &RecognitionUpdate,
) -> Result<()> {
    match update {
        RecognitionUpdate::Final(result) if !result.text.trim().is_empty() => {
            db.voice_live_final(session, epoch, result)?;
        }
        RecognitionUpdate::LiveSwitch => {
            db.voice_cloud_open_gap(session, epoch, "实时转写发生切换，音频保留用于补转写")?
        }
        RecognitionUpdate::Covered { end_ms } => {
            db.voice_cloud_acknowledge(session, epoch, *end_ms)?
        }
        RecognitionUpdate::LiveDegraded => {
            db.voice_live_transcription_suppress(true)?;
            db.voice_cloud_open_gap(
                session,
                epoch,
                "实时转写积压，已自动关闭；音频已保留用于补转写",
            )?;
        }
        RecognitionUpdate::CloudGap(error) => db.voice_recognition_failed(session, epoch, error)?,
        RecognitionUpdate::CloudConnected { start_ms } => {
            db.voice_cloud_connected(session, epoch, *start_ms)?
        }
        RecognitionUpdate::CloudComplete => db.voice_cloud_complete(session, epoch)?,
        _ => {}
    }
    Ok(())
}

fn persist_available_transcripts(
    db: &Database,
    session_id: &str,
    epoch: u64,
    run: &CaptureRun,
    interim_text: &mut Option<String>,
    pending: &mut Vec<RecognitionUpdate>,
) -> Result<()> {
    let Some(recognition) = &run.recognition else {
        return Ok(());
    };
    while let Some(result) = recognition.try_result() {
        match result {
            Ok(RecognitionUpdate::Partial(text)) => {
                *interim_text = (!text.is_empty()).then_some(text)
            }
            Ok(update) => pending.push(update),
            Err(error) => {
                *interim_text = None;
                pending.push(RecognitionUpdate::CloudGap(error.to_string()));
            }
        }
    }
    for update in pending.iter() {
        persist_recognition_update(db, session_id, epoch, update)?;
    }
    pending.clear();
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn preflight_capture() -> Result<()> {
    NativeCaptureSession::preflight().map_err(|error| anyhow!(error))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn preflight_capture() -> Result<()> {
    Err(anyhow!(
        "voice capture is not implemented on this platform yet"
    ))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn start_capture_run(
    workspace_root: &Path,
    session_id: &str,
    epoch: u64,
    epoch_offset_ms: u64,
    recognition: Option<PreparedRecognition>,
) -> Result<CaptureRun> {
    let (capture, outputs) =
        NativeCaptureSession::start(epoch, AUDIO_QUEUE_CAPACITY, recognition.is_some())
            .map_err(|error| anyhow!(error))?;
    build_capture_run(
        workspace_root,
        session_id,
        epoch,
        epoch_offset_ms,
        recognition,
        capture,
        outputs,
    )
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn build_capture_run(
    workspace_root: &Path,
    session_id: &str,
    epoch: u64,
    epoch_offset_ms: u64,
    recognition: Option<PreparedRecognition>,
    capture: NativeCaptureSession,
    outputs: NativeCaptureOutputs,
) -> Result<CaptureRun> {
    let recognition = match recognition {
        None => None,
        Some(recognition) => {
            let microphone = outputs
                .recognition_microphone
                .ok_or_else(|| anyhow!("missing recognition microphone"))?;
            let system = outputs
                .recognition_system
                .ok_or_else(|| anyhow!("missing recognition system audio"))?;
            Some(match recognition {
                PreparedRecognition::Local {
                    worker,
                    preview_enabled,
                    live_enabled,
                } => ActiveRecognition::Local(LiveLocalHandle::spawn_controlled(
                    worker,
                    microphone,
                    system,
                    epoch_offset_ms,
                    preview_enabled,
                    live_enabled,
                )?),
                PreparedRecognition::Paraformer {
                    endpoint,
                    api_key,
                    credential_profile_id: _,
                    preview_enabled,
                    live_enabled,
                } => ActiveRecognition::Paraformer(LiveParaformerHandle::spawn_controlled(
                    endpoint,
                    api_key,
                    microphone,
                    system,
                    epoch_offset_ms,
                    preview_enabled,
                    live_enabled,
                )?),
            })
        }
    };
    let activity = super::activity::ActivityHandle::spawn(
        outputs.activity_microphone,
        outputs.activity_system,
    )?;
    Ok(CaptureRun {
        activity,
        workspace_root: workspace_root.to_path_buf(),
        session_id: session_id.to_owned(),
        capture: Some(capture),
        microphone_writer: WriterHandle::spawn(
            workspace_root.to_path_buf(),
            session_id.to_string(),
            AudioSource::Microphone,
            epoch,
            outputs.microphone,
        ),
        system_writer: WriterHandle::spawn(
            workspace_root.to_path_buf(),
            session_id.to_string(),
            AudioSource::System,
            epoch,
            outputs.system,
        ),
        recognition,
        faults: outputs.faults,
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn start_capture_run(
    _workspace_root: &Path,
    _session_id: &str,
    _epoch: u64,
    _epoch_offset_ms: u64,
    _recognition: Option<PreparedRecognition>,
) -> Result<CaptureRun> {
    Err(anyhow!(
        "voice capture is not implemented on this platform yet"
    ))
}

struct StoppedRun {
    manifests: Vec<AudioChunkManifest>,
    results: Vec<Result<RecognitionUpdate>>,
    storage_error: Option<String>,
}

fn stop_capture_run(run: Option<CaptureRun>) -> Result<StoppedRun> {
    let Some(mut run) = run else {
        return Ok(StoppedRun {
            manifests: Vec::new(),
            results: Vec::new(),
            storage_error: None,
        });
    };
    let mut storage_error = None;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(mut capture) = run.capture.take() {
        if let Err(error) = capture.stop() {
            storage_error = Some(format!("capture_fault: {error}"));
        }
        drop(capture);
    }
    // Joining capture also joins its final fault report. On Windows, run() can
    // close the audio queues just before the owner thread sends that report.
    if let Some(fault) = take_native_capture_fault(&mut run) {
        storage_error.get_or_insert(fault);
    }
    let _ = run.activity.finish();
    let microphone = run.microphone_writer.finish();
    let system = run.system_writer.finish();
    let mut manifests = Vec::new();
    for result in [microphone, system] {
        match result {
            Ok(saved) => manifests.extend(saved),
            Err(error) => {
                storage_error = Some(format!("storage_fault: {error}"));
            }
        }
    }
    if storage_error.is_some() {
        // Recover both tracks even if one writer failed; never discard its peer's valid audio.
        match recover_partial_tracks(&run.workspace_root, &run.session_id) {
            Ok(recovered) => manifests.extend(recovered),
            Err(error) => storage_error = Some(format!("storage_fault: {error}")),
        }
    }
    let results = run
        .recognition
        .take()
        .map(ActiveRecognition::finish)
        .unwrap_or_default();
    Ok(StoppedRun {
        manifests,
        storage_error,
        results,
    })
}

fn capture_run_fault(run: &mut CaptureRun) -> Option<String> {
    // A native fault and worker shutdown can be observed in the same check.
    // Prefer the reported cause to the resulting change in worker liveness.
    if let Some(fault) = take_native_capture_fault(run) {
        return Some(fault);
    }

    if run.microphone_writer.has_stopped() {
        return Some("capture_fault: microphone writer stopped".into());
    }
    if run.system_writer.has_stopped() {
        return Some("capture_fault: system writer stopped".into());
    }
    None
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn take_native_capture_fault(run: &mut CaptureRun) -> Option<String> {
    let fault = run.faults.try_recv().ok()?;
    #[cfg(target_os = "macos")]
    let detail = format!("{fault:?}");
    #[cfg(target_os = "windows")]
    let detail = fault;
    Some(format!("capture_fault: {detail}"))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn take_native_capture_fault(_run: &mut CaptureRun) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shutdown_lease_rejects_start_during_await_and_failed_exit_restores_start() {
        use std::sync::{Arc, Mutex};
        let root = tempfile::tempdir().unwrap();
        let storage = Mutex::new(
            Database::open(&root.path().join("voice.sqlite"), root.path(), None).unwrap(),
        );
        let runtime = Mutex::new(VoiceRuntime::default());
        let closing = Arc::new(super::super::shutdown::ClosingFlag::default());
        let lease = {
            let _voice = crate::lock_mutex(&runtime);
            closing.reserve().unwrap()
        };
        // Teardown is now awaiting outside the voice mutex. This is the exact
        // gap where start used to succeed and break final exit authorization.
        let start = || {
            with_serialized_storage(
                &runtime,
                &storage,
                || {
                    if closing.is_closing() {
                        anyhow::bail!("应用正在退出");
                    }
                    Ok(())
                },
                |_, db| {
                    db.voice_session_create(
                        &RecordTarget::Workspace,
                        "after-failed-exit",
                        "after-failed-exit",
                        "Voice",
                    )
                },
            )
        };
        assert!(start().is_err());
        assert!(crate::lock_mutex(&storage)
            .voice_current_session()
            .unwrap()
            .is_none());
        drop(lease); // an asynchronous teardown error unwinds the exit request
        assert_eq!(start().unwrap().session_id, "after-failed-exit");
    }

    #[test]
    fn lifecycle_wait_releases_shared_storage_and_identity_but_keeps_voice_serial() {
        use std::sync::{mpsc, Mutex};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("voice.sqlite");
        let shared = Mutex::new(Database::open(&path, root.path(), None).unwrap());
        let storage =
            Mutex::new(Database::open_runtime_connection(&path, root.path(), None).unwrap());
        let runtime = Mutex::new(VoiceRuntime::default());
        let current = Mutex::new("generation-a");
        let (entered, started) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        std::thread::scope(|scope| {
            let runtime = &runtime;
            let storage = &storage;
            let current = &current;
            let pending = scope.spawn(move || {
                with_serialized_storage(
                    runtime,
                    storage,
                    || {
                        assert_eq!(*crate::lock_mutex(&current), "generation-a");
                        Ok(())
                    },
                    |_, db| {
                        db.voice_session_create(&RecordTarget::Workspace, "wait", "wait", "Voice")?;
                        entered.send(()).unwrap();
                        wait.recv().unwrap(); // synthetic model initialization/drain
                        Ok(())
                    },
                )
            });
            started
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap();
            assert!(
                current.try_lock().is_ok(),
                "slow voice work pinned Workspace identity"
            );
            let db = shared.try_lock().expect("slow voice work pinned shared DB");
            assert!(db.voice_session_get("wait").unwrap().is_some());
            assert!(
                runtime.try_lock().is_err(),
                "pause/end must remain serial during a start/drain"
            );
            release.send(()).unwrap();
            pending.join().unwrap().unwrap();
        });
        let mut ran = false;
        assert!(with_serialized_storage(
            &runtime,
            &storage,
            || anyhow::bail!("Workspace changed"),
            |_, _| {
                ran = true;
                Ok(())
            }
        )
        .is_err());
        assert!(
            !ran,
            "stale Workspace command must not access capture storage"
        );
    }

    #[test]
    fn idle_check_does_not_recover_or_mutate_a_persisted_session() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("voice.sqlite"), root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "idle", "idle", "Voice")
            .unwrap();
        let mut runtime = VoiceRuntime::default();
        assert!(runtime
            .has_unfinished_session(&mut db, root.path())
            .unwrap());
        let persisted = db.voice_session_get(&session.session_id).unwrap().unwrap();
        assert_eq!(persisted.lifecycle, "preparing");
        assert_eq!(persisted.revision, session.revision);
        assert!(runtime.active.is_none());
    }

    #[test]
    fn repeated_terminal_end_does_not_block_workspace_close() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("voice.sqlite"), root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "ended", "ended", "Voice")
            .unwrap();
        let ended = db
            .voice_session_transition(
                &session.session_id,
                session.revision,
                "ended",
                None,
                0,
                session.capture_epoch,
            )
            .unwrap();
        let mut runtime = VoiceRuntime::default();
        assert_eq!(
            runtime
                .end(&mut db, &ended.session_id, ended.revision)
                .unwrap()
                .phase,
            "ended"
        );
        assert!(!runtime
            .has_unfinished_session(&mut db, root.path())
            .unwrap());
        runtime.reset();
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn stopped_capture_runtime(
        db: &mut Database,
        root: &Path,
        invalid_microphone: bool,
        silence_ms: usize,
    ) -> (VoiceRuntime, tokio::sync::mpsc::Sender<NativeCaptureFault>) {
        use crate::voice::capture::{bounded_audio_frames, SourceTimeline};

        let session = db
            .voice_session_create(&RecordTarget::Workspace, "fault", "fault", "Voice")
            .unwrap();
        let persisted = db
            .voice_session_transition(
                &session.session_id,
                session.revision,
                "recording",
                None,
                0,
                session.capture_epoch,
            )
            .unwrap();
        let (mic_send, microphone) = bounded_audio_frames(1).unwrap();
        let (sys_send, system) = bounded_audio_frames(1).unwrap();
        let activity_frames = silence_ms / 30;
        let (activity_mic_send, activity_microphone) =
            bounded_audio_frames(activity_frames.max(1)).unwrap();
        let (activity_sys_send, activity_system) =
            bounded_audio_frames(activity_frames.max(1)).unwrap();
        let activity =
            super::super::activity::ActivityHandle::spawn(activity_microphone, activity_system)
                .unwrap();
        for (source, sink) in [
            (AudioSource::Microphone, mic_send),
            (AudioSource::System, sys_send),
        ] {
            let mut timeline =
                SourceTimeline::new(source, persisted.capture_epoch, 0, 16_000, 1).unwrap();
            let mut frame = timeline.stamp(0, vec![0.0; 480]).unwrap();
            if invalid_microphone && source == AudioSource::Microphone {
                frame.sample_rate = 0;
            }
            sink.try_push(frame).unwrap();
            // Closing raw senders reproduces the native thread exiting after a fault.
        }
        for (source, sink) in [
            (AudioSource::Microphone, activity_mic_send),
            (AudioSource::System, activity_sys_send),
        ] {
            let mut timeline =
                SourceTimeline::new(source, persisted.capture_epoch, 0, 16_000, 1).unwrap();
            for index in 0..activity_frames {
                sink.try_push(
                    timeline
                        .stamp(index as u64 * 30_000_000, vec![0.0; 480])
                        .unwrap(),
                )
                .unwrap();
            }
        }
        let (fault_send, faults) = tokio::sync::mpsc::channel(1);
        let run = CaptureRun {
            activity,
            workspace_root: root.to_path_buf(),
            session_id: persisted.session_id.clone(),
            capture: None,
            microphone_writer: WriterHandle::spawn(
                root.into(),
                persisted.session_id.clone(),
                AudioSource::Microphone,
                persisted.capture_epoch,
                microphone,
            ),
            system_writer: WriterHandle::spawn(
                root.into(),
                persisted.session_id.clone(),
                AudioSource::System,
                persisted.capture_epoch,
                system,
            ),
            recognition: None,
            faults,
        };
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        while !run.microphone_writer.has_stopped()
            || !run.system_writer.has_stopped()
            || (silence_ms >= 300_000 && !run.activity.should_pause())
        {
            assert!(Instant::now() < deadline, "capture workers did not settle");
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        (
            VoiceRuntime {
                active: Some(ActiveSession {
                    live_degraded: false,
                    persisted,
                    recording_since: None,
                    run: Some(run),
                    interim_text: None,
                    pending_save: None,
                    pending_updates: Vec::new(),
                }),
            },
            fault_send,
        )
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn runtime_end_saves_audio_without_waiting_for_slow_live_inference() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let (mut runtime, _) = stopped_capture_runtime(&mut db, root.path(), false, 0);
        let (started, starts) = std::sync::mpsc::channel();
        let (done, finished) = std::sync::mpsc::channel();
        let worker = LocalAsrWorker::for_test(move |segment| {
            started.send(()).unwrap();
            std::thread::sleep(std::time::Duration::from_secs(5));
            done.send(()).unwrap();
            Ok(super::super::local_asr::LocalAsrResult {
                start_sample: segment.start_sample,
                end_sample: segment.end_sample(),
                text: "迟到结果。".into(),
                forced_split: false,
            })
        });
        let active = runtime.active.as_mut().unwrap();
        db.voice_local_epoch(
            &active.persisted.session_id,
            active.persisted.capture_epoch,
            0,
        )
        .unwrap();
        active.run.as_mut().unwrap().recognition = Some(ActiveRecognition::Local(
            LiveLocalHandle::pending_final_for_test(worker),
        ));
        let session = active.persisted.session_id.clone();
        let revision = active.persisted.revision;
        starts
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        let start = Instant::now();
        let result = runtime.end(&mut db, &session, revision).unwrap();
        assert!(start.elapsed() < std::time::Duration::from_millis(500));
        assert_eq!(result.phase, "ended");
        assert_eq!(db.voice_saved_duration_ms(&session).unwrap(), 30);
        assert!(!db.voice_cloud_gaps(&session).unwrap().is_empty());
        finished
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn immediate_stop_after_reenable_keeps_earlier_gap_and_new_final() {
        use super::super::live_local::TranscriptFinal;
        for pause in [true, false] {
            let root = tempfile::tempdir().unwrap();
            let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
            let (mut runtime, _) = stopped_capture_runtime(&mut db, root.path(), false, 0);
            let active = runtime.active.as_mut().unwrap();
            let epoch = active.persisted.capture_epoch;
            let revision = active.persisted.revision;
            db.voice_local_epoch("fault", epoch, 0).unwrap();
            db.voice_cloud_acknowledge("fault", epoch, 2).unwrap();
            db.voice_cloud_open_gap("fault", epoch, "off").unwrap();
            active.run.as_mut().unwrap().recognition = Some(ActiveRecognition::Local(
                LiveLocalHandle::queued_for_test(vec![
                    RecognitionUpdate::CloudConnected { start_ms: 20 },
                    RecognitionUpdate::Partial("旧字幕".into()),
                    RecognitionUpdate::Final(TranscriptFinal {
                        provider_key: "local:320".into(),
                        start_ms: 20,
                        end_ms: 28,
                        text: "再次开启".into(),
                    }),
                ]),
            ));
            let saved = if pause {
                runtime.pause(&mut db, "fault", revision)
            } else {
                runtime.end(&mut db, "fault", revision)
            }
            .unwrap();
            assert!(saved.interim_text.is_none());
            let gaps = db.voice_cloud_gaps("fault").unwrap();
            assert_eq!(
                gaps.iter()
                    .map(|g| (g.start_ms, g.end_ms))
                    .collect::<Vec<_>>(),
                [(2, Some(20)), (28, Some(30))]
            );
            let lines = db.voice_transcript_tail("fault", 4).unwrap();
            assert_eq!(lines.len(), 1);
            assert_eq!(lines[0].text, "再次开启");
        }
    }

    #[test]
    fn automatic_suppression_survives_reopen_and_new_session_without_changing_preference() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let old = db
            .voice_session_create(&RecordTarget::Workspace, "old", "old", "语音")
            .unwrap();
        db.voice_local_epoch("old", old.capture_epoch, 0).unwrap();
        persist_recognition_update(
            &db,
            "old",
            old.capture_epoch,
            &RecognitionUpdate::LiveDegraded,
        )
        .unwrap();
        assert!(db.voice_settings_get().unwrap().live_transcription_enabled);
        db.voice_session_transition("old", old.revision, "ended", None, 0, old.capture_epoch)
            .unwrap();
        drop(db);
        let mut db = Database::open(&path, root.path(), None).unwrap();
        assert!(db.voice_live_transcription_suppressed().unwrap());
        assert!(db.voice_settings_get().unwrap().live_transcription_enabled);
        let persisted = db
            .voice_session_create(&RecordTarget::Workspace, "new", "new", "语音")
            .unwrap();
        let mut runtime = VoiceRuntime {
            active: Some(ActiveSession {
                live_degraded: false,
                persisted: persisted.clone(),
                recording_since: None,
                run: None,
                interim_text: None,
                pending_save: None,
                pending_updates: Vec::new(),
            }),
        };
        let current = snapshot_active(&db, runtime.active.as_ref().unwrap()).unwrap();
        assert!(!current.live_transcription_enabled);
        assert!(current.live_transcription_degraded);
        runtime
            .set_live_transcription(
                &mut db,
                &super::super::contracts::LiveTranscriptionInput {
                    session_id: "new".into(),
                    expected_revision: persisted.revision,
                    enabled: true,
                },
            )
            .unwrap();
        assert!(!db.voice_live_transcription_suppressed().unwrap());
        assert!(db.voice_settings_get().unwrap().live_transcription_enabled);
    }

    #[test]
    fn stale_live_control_never_changes_manual_preference_or_revision() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let persisted = db
            .voice_session_create(&RecordTarget::Workspace, "control", "control", "语音")
            .unwrap();
        let mut runtime = VoiceRuntime {
            active: Some(ActiveSession {
                live_degraded: true,
                persisted: persisted.clone(),
                recording_since: None,
                run: None,
                interim_text: None,
                pending_save: None,
                pending_updates: Vec::new(),
            }),
        };
        let toggled = runtime
            .set_live_transcription(
                &mut db,
                &super::super::contracts::LiveTranscriptionInput {
                    session_id: "control".into(),
                    expected_revision: persisted.revision,
                    enabled: false,
                },
            )
            .unwrap();
        assert!(toggled.revision > persisted.revision);
        assert!(!db.voice_settings_get().unwrap().live_transcription_enabled);
        assert!(runtime
            .set_live_transcription(
                &mut db,
                &super::super::contracts::LiveTranscriptionInput {
                    session_id: "control".into(),
                    expected_revision: persisted.revision,
                    enabled: true
                }
            )
            .is_err());
        assert!(!db.voice_settings_get().unwrap().live_transcription_enabled);
        assert_eq!(
            runtime.active.as_ref().unwrap().persisted.revision,
            toggled.revision
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn native_test_fault() -> (NativeCaptureFault, &'static str) {
        #[cfg(target_os = "macos")]
        return (
            NativeCaptureFault::StreamStopped("native diagnostic detail".into()),
            "capture_fault: StreamStopped(\"native diagnostic detail\")",
        );
        #[cfg(target_os = "windows")]
        return (
            "native diagnostic detail".into(),
            "capture_fault: native diagnostic detail",
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn snapshot_preserves_native_fault_after_raw_writers_stop() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        // Both tracks have reached the automatic-silence threshold as well.
        let (mut runtime, faults) = stopped_capture_runtime(&mut db, root.path(), false, 300_000);
        assert!(runtime
            .active
            .as_ref()
            .unwrap()
            .run
            .as_ref()
            .unwrap()
            .activity
            .should_pause());
        let (fault, expected) = native_test_fault();
        faults.try_send(fault).unwrap();

        let paused = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert_eq!(paused.phase, "paused");
        assert_eq!(paused.pause_reason.as_deref(), Some(expected));
        let persisted = db.voice_session_get("fault").unwrap().unwrap();
        assert_eq!(persisted.lifecycle, "paused");
        assert_eq!(persisted.pause_reason.as_deref(), Some(expected));
        assert_eq!(db.voice_saved_duration_ms("fault").unwrap(), 30);
        assert!(runtime.active.as_ref().unwrap().run.is_none());
        assert!(runtime.active.as_ref().unwrap().pending_save.is_none());
        let tracks = recover_partial_tracks(root.path(), "fault").unwrap();
        assert_eq!(
            tracks.iter().map(|chunk| chunk.source).collect::<Vec<_>>(),
            ["microphone", "system"]
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn snapshot_reports_stopped_writer_without_inventing_an_io_error() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let (mut runtime, _faults) = stopped_capture_runtime(&mut db, root.path(), false, 0);

        let paused = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert_eq!(paused.phase, "paused");
        assert_eq!(
            paused.pause_reason.as_deref(),
            Some("capture_fault: microphone writer stopped")
        );
        assert_eq!(
            db.voice_session_get("fault").unwrap().unwrap().pause_reason,
            paused.pause_reason
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn stopping_rechecks_native_fault_after_observing_worker_shutdown() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let (mut runtime, faults) = stopped_capture_runtime(&mut db, root.path(), false, 0);
        let active = runtime.active.as_mut().unwrap();
        let observed = capture_run_fault(active.run.as_mut().unwrap()).unwrap();
        assert_eq!(observed, "capture_fault: microphone writer stopped");
        // The Windows owner reports its error after run() drops the track senders.
        // It may become available between the health check and joining capture.
        let (fault, expected) = native_test_fault();
        faults.try_send(fault).unwrap();
        stop_for_save(active, "paused", &observed).unwrap();
        save_stopped_session(&db, active).unwrap();

        assert_eq!(active.persisted.pause_reason.as_deref(), Some(expected));
        assert_eq!(
            db.voice_session_get("fault")
                .unwrap()
                .unwrap()
                .pause_reason
                .as_deref(),
            Some(expected)
        );
        assert_eq!(db.voice_saved_duration_ms("fault").unwrap(), 30);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn snapshot_keeps_storage_failure_ahead_of_native_capture_fault() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let (mut runtime, faults) = stopped_capture_runtime(&mut db, root.path(), true, 0);
        faults.try_send(native_test_fault().0).unwrap();

        let paused = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert_eq!(paused.phase, "paused");
        assert_eq!(
            paused.pause_reason.as_deref(),
            Some("storage_fault: invalid audio frame")
        );
        assert_eq!(
            db.voice_session_get("fault").unwrap().unwrap().pause_reason,
            paused.pause_reason
        );
        // The healthy peer is saved even when the microphone writer fails.
        assert_eq!(db.voice_saved_duration_ms("fault").unwrap(), 30);
    }

    #[test]
    fn live_control_rejects_pending_terminal_save_without_mutating_ending_session() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let created = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "ending-control",
                "ending-control",
                "Voice",
            )
            .unwrap();
        let session = db
            .voice_session_transition(
                "ending-control",
                created.revision,
                "recording",
                None,
                0,
                created.capture_epoch,
            )
            .unwrap();
        db.voice_live_transcription_suppress(true).unwrap();
        let fault = rusqlite::Connection::open(&path).unwrap();
        fault.execute_batch("CREATE TRIGGER fail_terminal_save BEFORE UPDATE ON recording_sessions BEGIN SELECT RAISE(FAIL, 'disk full'); END;").unwrap();
        let mut runtime = VoiceRuntime::default();
        assert!(runtime
            .end(&mut db, "ending-control", session.revision)
            .is_err());
        assert!(runtime.active.as_ref().unwrap().pending_save.is_some());
        assert_eq!(
            runtime.active.as_ref().unwrap().persisted.lifecycle,
            "ending"
        );
        fault
            .execute_batch("DROP TRIGGER fail_terminal_save")
            .unwrap();
        let result = runtime.set_live_transcription(
            &mut db,
            &super::super::contracts::LiveTranscriptionInput {
                session_id: "ending-control".into(),
                expected_revision: session.revision,
                enabled: false,
            },
        );
        assert!(
            result.is_err(),
            "a pending terminal save must reject live controls"
        );
        assert!(db.voice_settings_get().unwrap().live_transcription_enabled);
        assert!(db.voice_live_transcription_suppressed().unwrap());
        assert_eq!(
            db.voice_session_get("ending-control")
                .unwrap()
                .unwrap()
                .revision,
            session.revision
        );
        let active = runtime.active.as_ref().unwrap();
        assert_eq!(active.persisted.revision, session.revision);
        assert_eq!(active.persisted.lifecycle, "ending");
        assert!(active.pending_save.is_some());
        assert!(runtime.snapshot(&mut db, root.path()).unwrap().is_none());
        assert_eq!(
            db.voice_session_get("ending-control")
                .unwrap()
                .unwrap()
                .lifecycle,
            "ended"
        );
    }

    #[test]
    fn failed_database_save_keeps_a_stopped_session_and_retries_without_recapturing() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "failure", "failure", "Voice")
            .unwrap();
        let fault = rusqlite::Connection::open(&path).unwrap();
        fault.execute_batch("CREATE TRIGGER fail_save BEFORE UPDATE ON recording_sessions BEGIN SELECT RAISE(FAIL, 'disk full'); END;").unwrap();
        let mut runtime = VoiceRuntime::default();
        assert!(runtime.end(&mut db, "failure", session.revision).is_err());
        let stopped = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert_eq!(stopped.phase, "ending");
        assert!(stopped.pause_reason.unwrap().contains("保存待重试"));
        fault.execute_batch("DROP TRIGGER fail_save").unwrap();
        assert!(runtime.snapshot(&mut db, root.path()).unwrap().is_none());
        assert_eq!(
            db.voice_session_get("failure").unwrap().unwrap().lifecycle,
            "ended"
        );
    }

    #[test]
    fn recovery_after_file_rename_restores_audio_duration_before_resuming() {
        use crate::voice::capture::{bounded_audio_frames, AudioSource, SourceTimeline};
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        db.voice_session_create(&RecordTarget::Workspace, "crash", "crash", "Voice")
            .unwrap();
        let (sink, stream) = bounded_audio_frames(1).unwrap();
        let writer = WriterHandle::spawn(
            root.path().into(),
            "crash".into(),
            AudioSource::Microphone,
            1,
            stream,
        );
        let mut timeline = SourceTimeline::new(AudioSource::Microphone, 1, 0, 10, 1).unwrap();
        sink.try_push(timeline.stamp(200_000_000, vec![0.5; 601]).unwrap())
            .unwrap();
        drop(sink);
        writer.finish().unwrap(); // Crash before database registration.
        let snapshot = VoiceRuntime::default()
            .snapshot(&mut db, root.path())
            .unwrap()
            .unwrap();
        assert_eq!(snapshot.phase, "paused");
        assert_eq!(snapshot.active_ms, 60_300);
    }

    #[test]
    fn no_speech_profile_allows_audio_capture_without_recognition() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(
            &root.path().join("app.sqlite3"),
            root.path(),
            Some("test-secret".to_string()),
        )
        .unwrap();
        assert!(prepare_recognition(&db).unwrap().is_none());
    }

    #[test]
    fn completed_local_sentence_is_saved_for_captions_and_record_transcript() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(
            &root.path().join("app.sqlite3"),
            root.path(),
            Some("test-secret".to_string()),
        )
        .unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "request", "session", "Voice")
            .unwrap();
        persist_transcripts(
            &db,
            &session.session_id,
            vec![
                Ok(RecognitionUpdate::Partial("临时内容".into())),
                Ok(RecognitionUpdate::Final(
                    super::super::live_local::TranscriptFinal {
                        provider_key: "local:16000".into(),
                        start_ms: 1_000,
                        end_ms: 3_000,
                        text: "第一句话。".into(),
                    },
                )),
            ],
        )
        .unwrap();
        let captions = db.voice_transcript_tail(&session.session_id, 4).unwrap();
        assert_eq!(captions.len(), 1);
        assert_eq!(captions[0].text, "第一句话。");
        assert_eq!((captions[0].start_ms, captions[0].end_ms), (1_000, 3_000));
    }

    #[test]
    fn local_recognition_failure_stays_visible_without_stopping_audio_and_survives_resume() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "local-error",
                "local-error",
                "Voice",
            )
            .unwrap();
        let persisted = db
            .voice_session_transition(
                &session.session_id,
                session.revision,
                "recording",
                None,
                1000,
                1,
            )
            .unwrap();
        persist_recognition_update(
            &db,
            &session.session_id,
            1,
            &RecognitionUpdate::CloudGap("local inference failed".into()),
        )
        .unwrap();
        let mut runtime = VoiceRuntime {
            active: Some(ActiveSession {
                live_degraded: false,
                persisted,
                recording_since: None,
                run: None,
                interim_text: None,
                pending_save: None,
                pending_updates: Vec::new(),
            }),
        };
        let live = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert_eq!(live.phase, "recording");
        assert_eq!(live.pause_reason, None);
        assert_eq!(
            serde_json::to_value(live).unwrap()["recognitionError"],
            "local inference failed"
        );
        let active = runtime.active.as_mut().unwrap();
        active.persisted = db
            .voice_session_transition(
                &session.session_id,
                active.persisted.revision,
                "recording",
                None,
                1000,
                2,
            )
            .unwrap();
        let resumed = runtime.snapshot(&mut db, root.path()).unwrap().unwrap();
        assert!(serde_json::to_value(resumed).unwrap()["recognitionError"].is_null());
        let revision = runtime.active.as_ref().unwrap().persisted.revision;
        runtime.end(&mut db, &session.session_id, revision).unwrap();
        let playback = db
            .voice_playback_get(&super::super::contracts::VoiceRecordLookup::Workspace {
                record_id: session.workspace_note_id.unwrap(),
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_value(playback).unwrap()["recognitionError"],
            "local inference failed"
        );
        assert!(db.voice_cloud_gaps(&session.session_id).unwrap().is_empty());
    }

    #[test]
    fn disabling_preview_clears_the_provisional_line_without_ending_the_session() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(
            &root.path().join("app.sqlite3"),
            root.path(),
            Some("test-secret".to_string()),
        )
        .unwrap();
        let persisted = db
            .voice_session_create(&RecordTarget::Workspace, "request", "session", "Voice")
            .unwrap();
        let mut runtime = VoiceRuntime {
            active: Some(ActiveSession {
                live_degraded: false,
                persisted,
                recording_since: None,
                run: None,
                interim_text: Some("正在识别".into()),
                pending_save: None,
                pending_updates: Vec::new(),
            }),
        };
        runtime.set_live_preview_enabled(false);
        let active = runtime.active.unwrap();
        assert!(active.interim_text.is_none());
        assert_eq!(active.persisted.lifecycle, "preparing");
    }

    #[test]
    fn stale_end_request_keeps_the_owned_session() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(
            &root.path().join("app.sqlite3"),
            root.path(),
            Some("test-secret".to_string()),
        )
        .unwrap();
        let persisted = db
            .voice_session_create(&RecordTarget::Workspace, "request", "session", "Voice")
            .unwrap();
        let mut runtime = VoiceRuntime {
            active: Some(ActiveSession {
                live_degraded: false,
                persisted: persisted.clone(),
                recording_since: None,
                run: None,
                interim_text: None,
                pending_save: None,
                pending_updates: Vec::new(),
            }),
        };

        assert!(runtime
            .end(&mut db, "session", persisted.revision + 1)
            .is_err());
        assert_eq!(
            runtime.active.as_ref().unwrap().persisted.session_id,
            "session"
        );
        assert_eq!(
            db.voice_session_get("session").unwrap().unwrap().lifecycle,
            "preparing"
        );
    }
}
