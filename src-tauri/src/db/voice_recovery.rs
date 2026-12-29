use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub(crate) enum RecoveryBackend {
    Paraformer,
    SenseVoice,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudGap {
    pub id: i64,
    pub session_id: String,
    pub epoch: u64,
    pub start_ms: u64,
    pub end_ms: Option<u64>,
    pub cursor_ms: u64,
    pub status: String,
    pub error: Option<String>,
    pub credential_missing: bool,
    #[serde(skip)]
    pub endpoint: String,
    #[serde(skip)]
    pub credential_profile_id: i64,
    #[serde(skip)]
    pub epoch_offset_ms: u64,
    #[serde(skip)]
    pub backend: RecoveryBackend,
    #[serde(skip)]
    lease: i64,
    #[serde(skip)]
    pub local_state: Option<String>,
}

fn unsigned(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<u64> {
    let value: i64 = row.get(column)?;
    u64::try_from(value).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(column, value))
}

impl Database {
    /// Final minutes belong to the completed Transcript, not each replay batch.
    /// Keep one stable key across retries and only queue after every gap is closed.
    pub(crate) fn voice_minutes_enqueue_final(&self, session: &str) -> Result<bool> {
        let ready: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM recording_sessions s WHERE s.id=?1 AND s.lifecycle='ended'
                AND NOT EXISTS(SELECT 1 FROM voice_cloud_epochs e WHERE e.session_id=s.id AND e.finalized=0)
                AND NOT EXISTS(SELECT 1 FROM voice_cloud_gaps g WHERE g.session_id=s.id AND (g.end_ms IS NULL OR g.cursor_ms < g.end_ms)))",
            [session], |row| row.get(0),
        )?;
        if !ready { return Ok(false); }
        // An unclaimed periodic job must not race the final job after stop.
        self.conn.execute(
            "UPDATE voice_minutes_jobs SET status='ready',preview='',error=NULL WHERE session_id=?1 AND status='pending' AND (request_key LIKE 'auto:%' OR request_key LIKE 'recovery:%')",
            [session],
        )?;
        self.voice_minutes_enqueue(session, "final")
    }

    pub(crate) fn voice_minutes_job_can_apply(&self, job_id: i64) -> Result<bool> {
        self.conn.query_row(
            "SELECT NOT (s.lifecycle IN ('ending','ended') AND (j.request_key LIKE 'auto:%' OR j.request_key LIKE 'recovery:%')) FROM voice_minutes_jobs j JOIN recording_sessions s ON s.id=j.session_id WHERE j.id=?1",
            [job_id], |row| row.get(0),
        ).map_err(Into::into)
    }

    /// Keep the existing atomic claim and capture its lease for cancellation.
    pub(crate) fn voice_minutes_claim_owned(&mut self) -> Result<Option<(i64, String, String)>> {
        let Some((id, session)) = self.voice_minutes_claim_next()? else {
            return Ok(None);
        };
        let lease = self.conn.query_row(
            "SELECT started_at FROM voice_minutes_jobs WHERE id=?1 AND status='running'",
            [id],
            |row| row.get(0),
        )?;
        Ok(Some((id, session, lease)))
    }

    /// Release only an in-flight minutes job on Workspace cancellation. Keep
    /// its idempotency key and the applied minutes/Transcript watermark intact.
    pub(crate) fn voice_minutes_release_job(&self, job_id: i64, lease: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE voice_minutes_jobs SET status='pending', preview='', error=NULL, started_at=NULL WHERE id=?1 AND status='running' AND started_at=?2",
            params![job_id, lease],
        )?;
        Ok(())
    }

    pub(super) fn ensure_cloud_recovery_schema(&self) -> Result<()> {
        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS voice_cloud_epochs (
              session_id TEXT NOT NULL REFERENCES recording_sessions(id) ON DELETE CASCADE,
              epoch INTEGER NOT NULL, offset_ms INTEGER NOT NULL, endpoint TEXT NOT NULL,
              credential_profile_id INTEGER NOT NULL, clean INTEGER NOT NULL DEFAULT 0,
              finalized INTEGER NOT NULL DEFAULT 0, acknowledged_ms INTEGER NOT NULL,
              PRIMARY KEY(session_id, epoch)
            );
            CREATE TABLE IF NOT EXISTS voice_cloud_gaps (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              session_id TEXT NOT NULL, epoch INTEGER NOT NULL,
              start_ms INTEGER NOT NULL, end_ms INTEGER, cursor_ms INTEGER NOT NULL,
              status TEXT NOT NULL DEFAULT 'waiting', error TEXT,
              attempt INTEGER NOT NULL DEFAULT 0, next_retry_ms INTEGER NOT NULL DEFAULT 0,
              UNIQUE(session_id, epoch, start_ms),
              FOREIGN KEY(session_id, epoch) REFERENCES voice_cloud_epochs(session_id, epoch) ON DELETE CASCADE
            );
        "#)?;
        self.ensure_column("voice_cloud_epochs", "backend", "ALTER TABLE voice_cloud_epochs ADD COLUMN backend TEXT NOT NULL DEFAULT 'paraformer' CHECK(backend IN ('paraformer','sense_voice'))")?;
        self.ensure_column(
            "voice_cloud_gaps",
            "lease",
            "ALTER TABLE voice_cloud_gaps ADD COLUMN lease INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column(
            "voice_cloud_gaps",
            "local_state",
            "ALTER TABLE voice_cloud_gaps ADD COLUMN local_state TEXT",
        )?;
        Ok(())
    }

    pub fn voice_local_epoch(&self, session: &str, epoch: u64, offset_ms: u64) -> Result<()> {
        self.conn.execute("INSERT INTO voice_cloud_epochs(session_id,epoch,offset_ms,endpoint,credential_profile_id,acknowledged_ms,backend) VALUES (?1,?2,?3,'',0,?3,'sense_voice') ON CONFLICT DO NOTHING", params![session,i64::try_from(epoch)?,i64::try_from(offset_ms)?])?;
        Ok(())
    }

    pub fn voice_cloud_epoch(
        &self,
        session: &str,
        epoch: u64,
        offset_ms: u64,
        endpoint: &str,
        credential: i64,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO voice_cloud_epochs(session_id, epoch, offset_ms, endpoint, credential_profile_id, acknowledged_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?3) ON CONFLICT DO NOTHING",
            params![session, i64::try_from(epoch)?, i64::try_from(offset_ms)?, endpoint, credential])?;
        self.open_voice_gap(session, epoch, None)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn voice_recognition_failed(
        &self,
        session: &str,
        epoch: u64,
        error: &str,
    ) -> Result<()> {
        let registered: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_cloud_epochs WHERE session_id=?1 AND epoch=?2)",
            params![session, i64::try_from(epoch)?],
            |row| row.get(0),
        )?;
        if registered {
            let transaction = self.conn.unchecked_transaction()?;
            self.voice_cloud_open_gap(session, epoch, error)?;
            transaction.execute(
                "UPDATE voice_cloud_gaps SET error=?3 WHERE session_id=?1 AND epoch=?2 AND end_ms IS NULL",
                params![session, i64::try_from(epoch)?, error],
            )?;
            transaction.commit()?;
            return Ok(());
        }
        // Older unregistered epochs retain their error history independently
        // from capture/storage faults, including after recording has ended.
        self.conn.execute(
            "INSERT INTO voice_timeline_events(session_id, epoch, kind, media_position_ms, reason, created_at)
             SELECT id, ?2, 'recognition_error', active_ms, ?3, ?4 FROM recording_sessions
             WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM voice_timeline_events WHERE session_id=?1 AND epoch=?2 AND kind='recognition_error')",
            params![session, i64::try_from(epoch)?, error, now_iso()],
        )?;
        Ok(())
    }

    pub(crate) fn voice_recognition_error(
        &self,
        session: &str,
        epoch: Option<u64>,
    ) -> Result<Option<String>> {
        self.conn.query_row(
            "SELECT reason FROM voice_timeline_events WHERE session_id=?1 AND kind='recognition_error' AND (?2 IS NULL OR epoch=?2) ORDER BY id DESC LIMIT 1",
            params![session, epoch.map(i64::try_from).transpose()?],
            |row| row.get(0),
        ).optional().map_err(Into::into)
    }

    /// Diagnostics belong to the current interruption, never a closed replay task.
    pub(crate) fn voice_live_gap_error(&self, session: &str, epoch: u64) -> Result<Option<String>> {
        self.conn.query_row(
            "SELECT g.error FROM voice_cloud_gaps g JOIN voice_cloud_epochs e ON e.session_id=g.session_id AND e.epoch=g.epoch WHERE g.session_id=?1 AND g.epoch=?2 AND g.end_ms IS NULL AND e.finalized=0 ORDER BY g.id DESC LIMIT 1",
            params![session, i64::try_from(epoch)?],
            |row| row.get::<_, Option<String>>(0),
        ).optional().map(Option::flatten).map_err(Into::into)
    }

    pub fn voice_cloud_open_gap(&self, session: &str, epoch: u64, error: &str) -> Result<()> {
        self.open_voice_gap(session, epoch, Some(error))
    }

    pub(crate) fn voice_control_gap(&self, session: &str, epoch: u64) -> Result<()> {
        self.open_voice_gap(session, epoch, None)
    }

    fn open_voice_gap(&self, session: &str, epoch: u64, error: Option<&str>) -> Result<()> {
        // Only an unfinished capture epoch can acquire new live gaps. Paused
        // control changes and late callbacks cannot reopen a finalized interval.
        self.conn.execute(r#"INSERT INTO voice_cloud_gaps(session_id, epoch, start_ms, cursor_ms, error)
            SELECT e.session_id, e.epoch,
              MAX(e.acknowledged_ms, COALESCE((SELECT MAX(end_ms) FROM voice_cloud_gaps prior WHERE prior.session_id=e.session_id AND prior.epoch=e.epoch), e.offset_ms)),
              MAX(e.acknowledged_ms, COALESCE((SELECT MAX(end_ms) FROM voice_cloud_gaps prior WHERE prior.session_id=e.session_id AND prior.epoch=e.epoch), e.offset_ms)), ?3
            FROM voice_cloud_epochs e WHERE session_id=?1 AND epoch=?2 AND e.finalized=0
              AND NOT EXISTS (SELECT 1 FROM voice_cloud_gaps g WHERE g.session_id=e.session_id AND g.epoch=e.epoch AND g.end_ms IS NULL)
            ON CONFLICT(session_id,epoch,start_ms) DO UPDATE SET end_ms=NULL,status='waiting',error=excluded.error
              WHERE voice_cloud_gaps.end_ms=voice_cloud_gaps.start_ms AND voice_cloud_gaps.cursor_ms=voice_cloud_gaps.start_ms"#, params![session, i64::try_from(epoch)?, error])?;
        Ok(())
    }

    pub fn voice_cloud_connected(&self, session: &str, epoch: u64, start_ms: u64) -> Result<()> {
        self.conn.execute("UPDATE voice_cloud_gaps SET end_ms=MAX(start_ms, ?3), status=CASE WHEN start_ms < ?3 THEN 'pending' ELSE 'ready' END WHERE session_id=?1 AND epoch=?2 AND end_ms IS NULL", params![session, i64::try_from(epoch)?, i64::try_from(start_ms)?])?;
        Ok(())
    }

    pub fn voice_cloud_complete(&self, session: &str, epoch: u64) -> Result<()> {
        self.conn.execute(
            "UPDATE voice_cloud_epochs SET clean=1 WHERE session_id=?1 AND epoch=?2",
            params![session, i64::try_from(epoch)?],
        )?;
        Ok(())
    }

    pub fn voice_cloud_finish_epochs(&self, session: &str) -> Result<()> {
        let epochs = self.conn.prepare("SELECT epoch,offset_ms,clean FROM voice_cloud_epochs WHERE session_id=?1 AND finalized=0")?
            .query_map([session], |row| Ok((unsigned(row, 0)?, unsigned(row, 1)?, row.get::<_, bool>(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (epoch, offset, clean) in epochs {
            if !clean {
                self.voice_cloud_open_gap(session, epoch, "待从已保存音频补齐")?;
            }
            let duration: u64 = self.conn.query_row("SELECT COALESCE(MAX((start_sample+sample_count)*1000/sample_rate),0) FROM voice_audio_chunks WHERE session_id=?1 AND epoch=?2", params![session, i64::try_from(epoch)?], |row| unsigned(row, 0))?;
            self.voice_cloud_connected(session, epoch, offset + duration)?;
            self.conn.execute(
                "UPDATE voice_cloud_epochs SET finalized=1 WHERE session_id=?1 AND epoch=?2",
                params![session, i64::try_from(epoch)?],
            )?;
        }
        Ok(())
    }

    /// Final text and its acknowledged audio prefix must survive or roll back together.
    pub(crate) fn voice_live_finals(
        &self,
        session: &str,
        epoch: u64,
        results: &[crate::voice::live_local::TranscriptFinal],
    ) -> Result<()> {
        let Some(last) = results.last() else {
            return Ok(());
        };
        let transaction = self.conn.unchecked_transaction()?;
        for result in results {
            self.voice_transcript_append_final_in_transaction(
                session,
                &result.provider_key,
                result.start_ms,
                result.end_ms,
                &result.text,
                None,
            )?;
        }
        self.voice_cloud_acknowledge_in_transaction(session, epoch, last.end_ms)?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn voice_cloud_acknowledge(
        &self,
        session: &str,
        epoch: u64,
        end_ms: u64,
    ) -> Result<()> {
        let transaction = self.conn.unchecked_transaction()?;
        self.voice_cloud_acknowledge_in_transaction(session, epoch, end_ms)?;
        transaction.commit()?;
        Ok(())
    }

    fn voice_cloud_acknowledge_in_transaction(
        &self,
        session: &str,
        epoch: u64,
        end_ms: u64,
    ) -> Result<()> {
        self.conn.execute("UPDATE voice_cloud_epochs SET acknowledged_ms=MAX(acknowledged_ms, ?3) WHERE session_id=?1 AND epoch=?2", params![session, i64::try_from(epoch)?, i64::try_from(end_ms)?])?;
        // A stop can open the gap before accepted inference drains. Its late final
        // remains authoritative; never replay that already acknowledged prefix.
        self.conn.execute("UPDATE voice_cloud_gaps SET start_ms=MAX(start_ms,?3),cursor_ms=MAX(cursor_ms,?3) WHERE session_id=?1 AND epoch=?2 AND end_ms IS NULL", params![session, i64::try_from(epoch)?, i64::try_from(end_ms)?])?;
        Ok(())
    }

    pub(crate) fn voice_cloud_audio(
        &self,
        gap: &CloudGap,
    ) -> Result<Vec<crate::voice::recovery::SavedChunk>> {
        let mut statement = self.conn.prepare("SELECT relative_path,start_sample,sample_count,sample_rate,channels,source FROM voice_audio_chunks WHERE session_id=?1 AND epoch=?2 AND state='complete' ORDER BY source,start_sample")?;
        let rows = statement
            .query_map(params![gap.session_id, i64::try_from(gap.epoch)?], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    unsigned(row, 1)?,
                    unsigned(row, 2)?,
                    row.get::<_, u32>(3)?,
                    row.get::<_, u16>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            return Err(anyhow!("补转写音频尚未保存"));
        }
        rows.into_iter()
            .map(
                |(path, start_sample, sample_count, sample_rate, channels, source)| {
                    Ok(crate::voice::recovery::SavedChunk {
                        path: crate::voice::recovery::managed_path(&self.workspace_root, &path)?,
                        source,
                        start_sample,
                        sample_count,
                        sample_rate,
                        channels,
                    })
                },
            )
            .collect()
    }

    /// The supervisor sleeps until the next durable retry deadline, or a new
    /// voice mutation wakes it. Empty workspaces need no 250ms scan.
    pub(crate) fn voice_cloud_next_retry_ms(&self) -> Result<Option<i64>> {
        Ok(self.conn.query_row(
            "SELECT MIN(next_retry_ms) FROM voice_cloud_gaps WHERE end_ms > cursor_ms AND status IN ('pending','running') AND EXISTS (SELECT 1 FROM voice_cloud_epochs e WHERE e.session_id=voice_cloud_gaps.session_id AND e.epoch=voice_cloud_gaps.epoch AND e.finalized=1)",
            [], |row| row.get(0),
        )?)
    }

    pub(crate) fn voice_cloud_claim(&mut self, now_ms: i64) -> Result<Option<CloudGap>> {
        let transaction = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let candidate = transaction.query_row(
            "SELECT id,session_id FROM voice_cloud_gaps WHERE end_ms > cursor_ms AND EXISTS (SELECT 1 FROM voice_cloud_epochs e WHERE e.session_id=voice_cloud_gaps.session_id AND e.epoch=voice_cloud_gaps.epoch AND e.finalized=1) AND next_retry_ms <= ?1 AND (status='pending' OR status='running') AND NOT EXISTS (SELECT 1 FROM recording_sessions WHERE lifecycle='recording') ORDER BY id LIMIT 1",
            [now_ms], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))).optional()?;
        if let Some((id, _)) = &candidate {
            transaction.execute(
                "UPDATE voice_cloud_gaps SET status='running',next_retry_ms=?2,lease=lease+1 WHERE id=?1",
                params![id, now_ms + 120_000],
            )?;
        }
        transaction.commit()?;
        candidate
            .map(|(id, session)| {
                self.voice_cloud_gaps(&session)?
                    .into_iter()
                    .find(|gap| gap.id == id)
                    .ok_or_else(|| anyhow!("recovery task disappeared"))
            })
            .transpose()
    }

    #[cfg(test)]
    pub(crate) fn voice_cloud_commit(
        &mut self,
        gap: &CloudGap,
        end_ms: u64,
        results: &[crate::voice::live_local::TranscriptFinal],
    ) -> Result<()> {
        self.voice_cloud_commit_state(gap, end_ms, results, None)
    }

    pub(crate) fn voice_cloud_commit_state(
        &mut self,
        gap: &CloudGap,
        end_ms: u64,
        results: &[crate::voice::live_local::TranscriptFinal],
        state: Option<&crate::voice::recovery::LocalReplayState>,
    ) -> Result<()> {
        let scan_ms = state.map(|s| s.scan_ms).unwrap_or(end_ms);
        let previous_scan = gap
            .local_state
            .as_deref()
            .map(serde_json::from_str::<serde_json::Value>)
            .transpose()?
            .and_then(|value| value.get("scan_ms").and_then(|v| v.as_u64()))
            .unwrap_or(gap.cursor_ms);
        if end_ms < gap.cursor_ms
            || scan_ms <= previous_scan
            || scan_ms < end_ms
            || Some(scan_ms) > gap.end_ms
        {
            return Err(anyhow!("invalid recovery progress"));
        }
        let checkpoint = state.map(serde_json::to_string).transpose()?;
        if checkpoint.as_ref().is_some_and(|s| s.len() > 5_000_000) {
            return Err(anyhow!("local replay checkpoint exceeds budget"));
        }
        let transaction = self.conn.unchecked_transaction()?;
        for (index, result) in results.iter().enumerate() {
            let earliest = if state.is_some() {
                gap.start_ms
            } else {
                gap.cursor_ms
            };
            if result.start_ms < earliest || result.end_ms > scan_ms {
                return Err(anyhow!("recovered text escaped its interval"));
            }
            self.voice_transcript_append_final_in_transaction(
                &gap.session_id,
                &format!("recovery:{}:{}:{index}", gap.id, previous_scan),
                result.start_ms,
                result.end_ms,
                &result.text,
                None,
            )?;
        }
        let updated = transaction.execute("UPDATE voice_cloud_gaps SET cursor_ms=?2,status=CASE WHEN end_ms=?2 THEN 'ready' ELSE 'pending' END,error=NULL,attempt=0,next_retry_ms=0,local_state=?5 WHERE id=?1 AND cursor_ms=?3 AND status='running' AND lease=?4", params![gap.id, i64::try_from(end_ms)?, i64::try_from(gap.cursor_ms)?, gap.lease, checkpoint])?;
        if updated != 1 {
            return Err(anyhow!("stale recovery task"));
        }
        if self.voice_settings_get()?.text_profile_id.is_some() {
            self.voice_minutes_enqueue_final(&gap.session_id)?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn voice_cloud_release(
        &self,
        gap: &CloudGap,
        error: Option<&str>,
        now_ms: i64,
    ) -> Result<()> {
        if let Some(error) = error {
            self.conn.execute("UPDATE voice_cloud_gaps SET attempt=attempt+1,status=CASE WHEN attempt>=4 THEN 'failed' ELSE 'pending' END,error=?2,next_retry_ms=?3+MIN(300000,5000*(1 << attempt)) WHERE id=?1 AND status='running' AND lease=?4", params![gap.id, error, now_ms, gap.lease])?;
        } else {
            self.conn.execute("UPDATE voice_cloud_gaps SET status='pending',next_retry_ms=0 WHERE id=?1 AND status='running' AND lease=?2", params![gap.id, gap.lease])?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn voice_cloud_retry(&self, target: &VoiceRecordLookup) -> Result<()> {
        self.voice_cloud_retry_authorized(target, None)
    }

    pub(crate) fn voice_cloud_retry_authorized(
        &self,
        target: &VoiceRecordLookup,
        replacement_credential_profile_id: Option<i64>,
    ) -> Result<()> {
        let transaction = self.conn.unchecked_transaction()?;
        let Some((session, _)) = self.voice_session_for_target(target)? else {
            return Err(anyhow!("Voice Record not found"));
        };
        let missing: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_cloud_epochs e JOIN voice_cloud_gaps g ON g.session_id=e.session_id AND g.epoch=e.epoch WHERE e.session_id=?1 AND e.backend='paraformer' AND g.status='failed' AND NOT EXISTS(SELECT 1 FROM ai_provider_profiles p WHERE p.id=e.credential_profile_id))",
            [&session], |row| row.get(0),
        )?;
        if missing {
            let id = replacement_credential_profile_id.ok_or_else(|| {
                anyhow!("原补转写凭据已删除，请明确选择使用当前 Paraformer 凭据重试")
            })?;
            let Some(SpeechProfile::Paraformer {
                endpoint,
                credential_profile_id: Some(current),
                ..
            }) = self.voice_settings_get()?.speech_profile
            else {
                return Err(anyhow!("请先在语音设置中选择 Paraformer 凭据"));
            };
            if current != id {
                return Err(anyhow!("Paraformer 凭据选择已变更，请刷新后重新确认"));
            }
            crate::voice::paraformer::validate_endpoint(&endpoint)?;
            self.voice_credential_from_ai_profile(id)?;
            let uploading: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM voice_cloud_epochs e WHERE e.session_id=?1 AND e.backend='paraformer' AND NOT EXISTS(SELECT 1 FROM ai_provider_profiles p WHERE p.id=e.credential_profile_id) AND (e.finalized=0 OR EXISTS(SELECT 1 FROM voice_cloud_gaps g WHERE g.session_id=e.session_id AND g.epoch=e.epoch AND g.status='running')))",
                [&session], |row| row.get(0),
            )?;
            if uploading {
                return Err(anyhow!("原凭据仍有语音任务运行，请等待结束后重试"));
            }
            transaction.execute(
                "UPDATE voice_cloud_epochs SET credential_profile_id=?2,endpoint=?3 WHERE session_id=?1 AND backend='paraformer' AND NOT EXISTS(SELECT 1 FROM ai_provider_profiles p WHERE p.id=voice_cloud_epochs.credential_profile_id) AND EXISTS(SELECT 1 FROM voice_cloud_gaps g WHERE g.session_id=voice_cloud_epochs.session_id AND g.epoch=voice_cloud_epochs.epoch AND g.status='failed')",
                params![session, id, endpoint],
            )?;
        }
        transaction.execute("UPDATE voice_cloud_gaps SET status='pending',attempt=0,next_retry_ms=0,error=NULL WHERE session_id=?1 AND status='failed'", [&session])?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn voice_cloud_status(&self, target: &VoiceRecordLookup) -> Result<Vec<CloudGap>> {
        match self.voice_session_for_target(target)? {
            Some((session, _)) => self.voice_cloud_gaps(&session),
            None => Ok(Vec::new()),
        }
    }

    pub(crate) fn voice_cloud_gaps(&self, session: &str) -> Result<Vec<CloudGap>> {
        let mut statement = self.conn.prepare("SELECT g.id,g.session_id,g.epoch,g.start_ms,g.end_ms,g.cursor_ms,g.status,g.error,e.endpoint,e.credential_profile_id,e.offset_ms,e.backend,g.lease,g.local_state,(e.backend='paraformer' AND NOT EXISTS(SELECT 1 FROM ai_provider_profiles p WHERE p.id=e.credential_profile_id)) FROM voice_cloud_gaps g JOIN voice_cloud_epochs e ON e.session_id=g.session_id AND e.epoch=g.epoch WHERE g.session_id=?1 ORDER BY g.start_ms,g.id")?;
        let rows = statement
            .query_map([session], |row| {
                Ok(CloudGap {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    epoch: unsigned(row, 2)?,
                    start_ms: unsigned(row, 3)?,
                    end_ms: row
                        .get::<_, Option<i64>>(4)?
                        .map(|value| {
                            u64::try_from(value)
                                .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(4, value))
                        })
                        .transpose()?,
                    cursor_ms: unsigned(row, 5)?,
                    status: row.get(6)?,
                    error: row.get(7)?,
                    endpoint: row.get(8)?,
                    credential_profile_id: row.get(9)?,
                    epoch_offset_ms: unsigned(row, 10)?,
                    backend: match row.get::<_, String>(11)?.as_str() {
                        "sense_voice" => RecoveryBackend::SenseVoice,
                        "paraformer" => RecoveryBackend::Paraformer,
                        value => {
                            return Err(rusqlite::Error::InvalidParameterName(format!(
                                "unknown recovery backend: {value}"
                            )))
                        }
                    },
                    lease: row.get(12)?,
                    local_state: row.get(13)?,
                    credential_missing: row.get(14)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deleted_cloud_credential_requires_explicit_current_selection_and_rebinds_atomically() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(
            &root.path().join("db.sqlite"),
            root.path(),
            Some("test-password".into()),
        )
        .unwrap();
        let profile = db
            .ai_profile_upsert(AiProviderProfileUpsertInput {
                id: None,
                name: "replacement".into(),
                provider_family: "openai_compatible".into(),
                base_url: "https://example.com/v1".into(),
                api_key: Some("replacement-key".into()),
                default_model: "test-model".into(),
                supports_text: true,
                supports_image: false,
                supports_file: false,
                enabled: true,
            })
            .unwrap();
        let existing = db
            .ai_profile_upsert(AiProviderProfileUpsertInput {
                id: None,
                name: "existing-account".into(),
                provider_family: "openai_compatible".into(),
                base_url: "https://example.org/v1".into(),
                api_key: Some("existing-key".into()),
                default_model: "other-model".into(),
                supports_text: true,
                supports_image: false,
                supports_file: false,
                enabled: true,
            })
            .unwrap();
        let endpoint = "wss://dashscope.aliyuncs.com/api-ws/v1/inference";
        let mut settings = db.voice_settings_get().unwrap();
        settings.speech_profile = Some(SpeechProfile::Paraformer {
            endpoint: endpoint.into(),
            model: "paraformer-realtime-v2".into(),
            credential_profile_id: Some(profile.id),
        });
        db.voice_settings_upsert(&settings).unwrap();
        let session = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "missing-key",
                "missing-key",
                "Voice",
            )
            .unwrap();
        let target = VoiceRecordLookup::Workspace {
            record_id: session.workspace_note_id.unwrap(),
        };
        // Keep one existing profile epoch beside one historical deleted profile.
        for (epoch, credential) in [(1, 99), (2, existing.id)] {
            db.voice_cloud_epoch("missing-key", epoch, 0, endpoint, credential)
                .unwrap();
            db.voice_cloud_connected("missing-key", epoch, 1000)
                .unwrap();
        }
        db.voice_cloud_finish_epochs("missing-key").unwrap();
        db.conn
            .execute("UPDATE voice_cloud_gaps SET status='failed'", [])
            .unwrap();
        assert!(db.voice_cloud_gaps("missing-key").unwrap()[0].credential_missing);
        assert!(db
            .voice_cloud_retry(&target)
            .unwrap_err()
            .to_string()
            .contains("明确选择"));
        assert!(db
            .voice_cloud_retry_authorized(&target, Some(profile.id + 1))
            .is_err());
        db.conn.execute_batch("CREATE TEMP TRIGGER fail_retry BEFORE UPDATE ON voice_cloud_gaps BEGIN SELECT RAISE(ABORT, 'injected retry failure'); END;").unwrap();
        assert!(db
            .voice_cloud_retry_authorized(&target, Some(profile.id))
            .is_err());
        db.conn.execute_batch("DROP TRIGGER fail_retry").unwrap();
        assert_eq!(
            db.voice_cloud_gaps("missing-key").unwrap()[0].credential_profile_id,
            99
        );
        db.voice_cloud_retry_authorized(&target, Some(profile.id))
            .unwrap();
        let gaps = db.voice_cloud_gaps("missing-key").unwrap();
        assert!(gaps
            .iter()
            .all(|gap| !gap.credential_missing && gap.status == "pending"));
        assert!(gaps
            .iter()
            .filter(|gap| gap.epoch == 1)
            .all(|gap| gap.credential_profile_id == profile.id));
        assert!(
            gaps.iter()
                .filter(|gap| gap.epoch == 2)
                .all(|gap| gap.credential_profile_id == existing.id),
            "ordinary failure must retain its original account"
        );
    }

    #[test]
    fn initial_cloud_connection_preserves_prefix_for_recovery() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        db.voice_session_create(
            &RecordTarget::Workspace,
            "cloud-prefix",
            "cloud-prefix",
            "Voice",
        )
        .unwrap();
        db.voice_cloud_epoch("cloud-prefix", 1, 100, "wss://example", 7)
            .unwrap();
        db.voice_cloud_connected("cloud-prefix", 1, 200).unwrap();
        let gaps = db.voice_cloud_gaps("cloud-prefix").unwrap();
        assert_eq!((gaps[0].start_ms, gaps[0].end_ms), (100, Some(200)));
    }

    #[test]
    fn live_final_rolls_back_text_ack_and_gap_on_sql_failure() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        db.voice_session_create(&RecordTarget::Workspace, "atomic-live", "atomic-live", "Voice").unwrap();
        db.voice_local_epoch("atomic-live", 1, 0).unwrap();
        db.voice_cloud_open_gap("atomic-live", 1, "off").unwrap();
        let line = crate::voice::live_local::TranscriptFinal {
            provider_key: "first".into(), start_ms: 0, end_ms: 500, text: "重复发言".into(),
        };
        let next = crate::voice::live_local::TranscriptFinal {
            provider_key: "second".into(),
            start_ms: 500,
            end_ms: 1000,
            text: "预算不要改。".into(),
        };
        db.conn.execute_batch("CREATE TEMP TRIGGER fail_second BEFORE INSERT ON voice_transcript_segments WHEN NEW.provider_key='second' BEGIN SELECT RAISE(ABORT, 'injected second sentence failure'); END;").unwrap();
        assert!(db
            .voice_live_finals("atomic-live", 1, &[line.clone(), next])
            .is_err());
        db.conn.execute_batch("DROP TRIGGER fail_second").unwrap();
        assert!(db
            .voice_minutes_input("atomic-live")
            .unwrap()
            .segments
            .is_empty());
        assert_eq!(db.voice_cloud_gaps("atomic-live").unwrap()[0].start_ms, 0);
        // Each durable write can fail independently; no earlier write may survive.
        for table in ["voice_transcript_segments", "voice_cloud_epochs", "voice_cloud_gaps"] {
            let action = if table == "voice_transcript_segments" { "INSERT" } else { "UPDATE" };
            db.conn.execute_batch(&format!("CREATE TEMP TRIGGER fail_live BEFORE {action} ON {table} BEGIN SELECT RAISE(ABORT, 'injected live failure'); END;")).unwrap();
            assert!(db
                .voice_live_finals("atomic-live", 1, std::slice::from_ref(&line))
                .is_err());
            db.conn.execute_batch("DROP TRIGGER fail_live").unwrap();
            assert!(db.voice_minutes_input("atomic-live").unwrap().segments.is_empty());
            let acknowledged: i64 = db.conn.query_row("SELECT acknowledged_ms FROM voice_cloud_epochs WHERE session_id='atomic-live'", [], |r| r.get(0)).unwrap();
            assert_eq!(acknowledged, 0);
            let gaps = db.voice_cloud_gaps("atomic-live").unwrap();
            assert_eq!((gaps[0].start_ms, gaps[0].cursor_ms), (0, 0));
        }
        drop(db);
        let db = Database::open(&path, root.path(), None).unwrap();
        assert!(db
            .voice_minutes_input("atomic-live")
            .unwrap()
            .segments
            .is_empty());
        db.voice_live_finals("atomic-live", 1, std::slice::from_ref(&line))
            .unwrap();
        drop(db);
        let db = Database::open(&path, root.path(), None).unwrap();
        db.voice_live_finals("atomic-live", 1, std::slice::from_ref(&line))
            .unwrap();
        let repeated = crate::voice::live_local::TranscriptFinal {
            provider_key: "second".into(), start_ms: 500, end_ms: 1000, text: line.text.clone(),
        };
        db.voice_live_finals("atomic-live", 1, std::slice::from_ref(&repeated))
            .unwrap();
        db.voice_live_finals("atomic-live", 1, std::slice::from_ref(&line))
            .unwrap();
        let input = db.voice_minutes_input("atomic-live").unwrap();
        assert_eq!(input.segments.len(), 2, "distinct repeated speech must survive idempotent delivery");
        assert!(input.segments.iter().all(|s| s.text == "重复发言"));
        let gaps = db.voice_cloud_gaps("atomic-live").unwrap();
        assert_eq!((gaps[0].start_ms, gaps[0].cursor_ms), (1000, 1000));
        let acknowledged: i64 = db.conn.query_row("SELECT acknowledged_ms FROM voice_cloud_epochs WHERE session_id='atomic-live'", [], |r| r.get(0)).unwrap();
        assert_eq!(acknowledged, 1000);
    }

    #[test]
    fn live_gap_error_tracks_current_failure_without_control_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        db.voice_session_create(&RecordTarget::Workspace, "diagnostic", "diagnostic", "Voice").unwrap();
        db.voice_local_epoch("diagnostic", 1, 0).unwrap();
        db.voice_cloud_open_gap("diagnostic", 1, "实时转写已关闭，音频保留用于补转写").unwrap();
        assert_eq!(db.voice_live_gap_error("diagnostic", 1).unwrap().as_deref(), Some("实时转写已关闭，音频保留用于补转写"));
        db.voice_recognition_failed("diagnostic", 1, "first real error").unwrap();
        db.voice_recognition_failed("diagnostic", 1, "latest real error").unwrap();
        db.voice_cloud_open_gap("diagnostic", 1, "实时转写积压，已自动关闭；音频已保留用于补转写").unwrap();
        drop(db);
        let db = Database::open(&path, root.path(), None).unwrap();
        assert_eq!(db.voice_live_gap_error("diagnostic", 1).unwrap().as_deref(), Some("latest real error"));
        assert_eq!(db.voice_cloud_gaps("diagnostic").unwrap()[0].error.as_deref(), Some("latest real error"));
        assert_eq!(db.voice_live_gap_error("diagnostic", 2).unwrap(), None);
        db.voice_cloud_connected("diagnostic", 1, 100).unwrap();
        assert_eq!(db.voice_live_gap_error("diagnostic", 1).unwrap(), None);
        db.voice_cloud_open_gap("diagnostic", 1, "manual close").unwrap();
        assert_eq!(db.voice_live_gap_error("diagnostic", 1).unwrap().as_deref(), Some("manual close"));
        db.voice_recognition_failed("diagnostic", 1, "new failure").unwrap();
        db.voice_cloud_connected("diagnostic", 1, 100).unwrap();
        db.voice_cloud_open_gap("diagnostic", 1, "switch engine").unwrap();
        assert_eq!(db.voice_live_gap_error("diagnostic", 1).unwrap().as_deref(), Some("switch engine"), "reopened zero-length gap cannot retain an old live error");
    }

    #[test]
    fn final_minutes_wait_for_all_recovery_batches_and_queue_once_after_silence() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db.voice_session_create(&RecordTarget::Workspace, "final-once", "final-once", "Voice").unwrap();
        let id = &session.session_id;
        let mut settings = db.voice_settings_get().unwrap();
        settings.text_profile_id = Some(1);
        db.voice_settings_upsert(&settings).unwrap();
        db.voice_transcript_append_final(id, "live", 0, 100, "live fact", None).unwrap();
        db.voice_minutes_enqueue(id, "auto:1").unwrap();
        db.voice_local_epoch(id, 1, 0).unwrap();
        db.voice_cloud_open_gap(id, 1, "recover").unwrap();
        db.voice_cloud_connected(id, 1, 1000).unwrap();
        db.voice_session_transition(id, session.revision, "ended", None, 1000, 1).unwrap();
        db.conn.execute("UPDATE voice_cloud_epochs SET finalized=1 WHERE session_id=?1", [id]).unwrap();
        assert!(!db.voice_minutes_enqueue_final(id).unwrap());
        assert!(db.voice_minutes_claim_next().unwrap().is_none(), "old periodic jobs cannot run during recovery");
        let gap = db.voice_cloud_claim(0).unwrap().unwrap();
        let line = crate::voice::live_local::TranscriptFinal { provider_key: "recovered".into(), start_ms: 100, end_ms: 500, text: "recovered fact".into() };
        db.voice_cloud_commit(&gap, 500, &[line]).unwrap();
        assert!(db.voice_minutes_claim_next().unwrap().is_none());
        // A trailing silent batch must still release the single final job.
        let gap = db.voice_cloud_claim(0).unwrap().unwrap();
        db.voice_cloud_commit(&gap, 1000, &[]).unwrap();
        assert!(!db.voice_minutes_enqueue_final(id).unwrap(), "repeated completion is idempotent");
        let (job, _) = db.voice_minutes_claim_next().unwrap().unwrap();
        let key: String = db.conn.query_row("SELECT request_key FROM voice_minutes_jobs WHERE id=?1", [job], |row| row.get(0)).unwrap();
        assert_eq!(key, "final");
        assert_eq!(db.voice_minutes_input(id).unwrap().segments.len(), 2);
        db.voice_minutes_finish_job(job, None).unwrap();
        assert!(db.voice_minutes_claim_next().unwrap().is_none());
    }

    #[test]
    fn stopping_supersedes_in_flight_periodic_minutes_but_not_manual_requests() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db.voice_session_create(&RecordTarget::Workspace, "in-flight", "in-flight", "Voice").unwrap();
        let id = &session.session_id;
        db.voice_transcript_append_final(id, "live", 0, 100, "fact", None).unwrap();
        db.voice_minutes_enqueue(id, "auto:1").unwrap();
        let (job, _) = db.voice_minutes_claim_next().unwrap().unwrap();
        assert!(db.voice_minutes_job_can_apply(job).unwrap());
        db.voice_session_transition(id, session.revision, "ended", None, 1000, 1).unwrap();
        assert!(!db.voice_minutes_job_can_apply(job).unwrap());
        db.voice_minutes_finish_job(job, None).unwrap();
        db.voice_minutes_enqueue(id, "manual:1").unwrap();
        let (manual, _) = db.voice_minutes_claim_next().unwrap().unwrap();
        assert!(db.voice_minutes_job_can_apply(manual).unwrap());
    }

    #[test]
    fn final_minutes_do_not_run_before_end_or_with_failed_recovery() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db.voice_session_create(&RecordTarget::Workspace, "incomplete", "incomplete", "Voice").unwrap();
        let id = &session.session_id;
        db.voice_transcript_append_final(id, "live", 0, 100, "fact", None).unwrap();
        assert!(!db.voice_minutes_enqueue_final(id).unwrap());
        db.voice_local_epoch(id, 1, 0).unwrap();
        db.voice_cloud_open_gap(id, 1, "recover").unwrap();
        db.voice_cloud_connected(id, 1, 1000).unwrap();
        db.voice_session_transition(id, session.revision, "ended", None, 1000, 1).unwrap();
        db.conn.execute("UPDATE voice_cloud_epochs SET finalized=1 WHERE session_id=?1", [id]).unwrap();
        db.conn.execute("UPDATE voice_cloud_gaps SET status='failed' WHERE session_id=?1", [id]).unwrap();
        assert!(!db.voice_minutes_enqueue_final(id).unwrap());
        db.voice_minutes_enqueue(id, "auto:1").unwrap();
        assert!(
            !db.voice_minutes_has_pending().unwrap(),
            "blocked recovery must not spin the minutes scheduler"
        );
        assert!(db.voice_minutes_claim_next().unwrap().is_none());
    }

    type ActualRecoveryResult = (String, usize, u64, String, usize, Vec<(i64, i64, String)>);

    fn run_actual_local_recovery(
        restart: bool,
        cache: &std::path::Path,
        wavs: [&std::path::Path; 2],
    ) -> ActualRecoveryResult {
        run_actual_local_recovery_from(restart, cache, wavs, 0)
    }

    fn run_actual_local_recovery_from(
        restart: bool,
        cache: &std::path::Path,
        wavs: [&std::path::Path; 2],
        acknowledged_ms: u64,
    ) -> ActualRecoveryResult {
        use sha2::{Digest, Sha256};
        use std::sync::atomic::AtomicBool;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let session = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "actual-local",
                "actual-local",
                "Voice",
            )
            .unwrap();
        let id = session.workspace_note_id.unwrap();
        let edited = db
            .workspace_record_upsert(WorkspaceRecordUpsertInput {
                note_id: Some(id),
                title: Some("Edited Voice Record".into()),
                markdown: "User edited durable body".into(),
                html: "<p>User edited durable body</p>".into(),
                tag_ids: vec![],
                default_code_language: None,
            })
            .unwrap();
        let before = serde_json::to_string(&edited).unwrap();
        db.voice_local_epoch("actual-local", 1, 0).unwrap();
        let directory = root
            .path()
            .join(crate::voice::storage::VOICE_ASSET_DIR)
            .join("actual-local/epoch-1");
        std::fs::create_dir_all(&directory).unwrap();
        let mut duration = 0;
        for (source, original) in [("microphone", wavs[0]), ("system", wavs[1])] {
            let bytes = std::fs::read(&original).unwrap();
            let sample_rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
            let channels = u16::from_le_bytes(bytes[22..24].try_into().unwrap());
            let sample_count = (bytes.len() as u64 - 44) / 4 / u64::from(channels);
            let start_sample = original
                .file_stem()
                .unwrap()
                .to_str()
                .unwrap()
                .rsplit('-')
                .next()
                .unwrap()
                .parse::<u64>()
                .unwrap();
            duration = duration.max((start_sample + sample_count) * 1000 / u64::from(sample_rate));
            let destination = directory.join(original.file_name().unwrap());
            std::fs::write(&destination, &bytes).unwrap();
            db.voice_audio_chunk_insert(
                "actual-local",
                &AudioChunkManifest {
                    source,
                    epoch: 1,
                    chunk_index: 0,
                    start_sample,
                    sample_count,
                    sample_rate,
                    channels,
                    relative_path: destination
                        .strip_prefix(root.path())
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .into(),
                    byte_size: bytes.len() as u64,
                },
            )
            .unwrap();
        }
        if acknowledged_ms > 0 {
            db.voice_cloud_acknowledge("actual-local", 1, acknowledged_ms).unwrap();
        }
        db.voice_cloud_open_gap("actual-local", 1, "live disabled")
            .unwrap();
        db.voice_cloud_finish_epochs("actual-local").unwrap();
        db.voice_session_transition("actual-local", session.revision, "ended", None, duration, 1)
            .unwrap();
        let mut blocks = 0;
        while let Some(gap) = db.voice_cloud_claim(10_000_000).unwrap() {
            let chunks = db.voice_cloud_audio(&gap).unwrap();
            // Cancellation cannot advance a cursor or persist a provisional checkpoint.
            assert!(crate::voice::recovery::replay_local_with(
                &gap,
                &chunks,
                cache,
                &AtomicBool::new(true)
            )
            .unwrap()
            .is_none());
            let batch = crate::voice::recovery::replay_local_with(
                &gap,
                &chunks,
                cache,
                &AtomicBool::new(false),
            )
            .unwrap()
            .unwrap();
            db.voice_cloud_commit_state(
                &gap,
                batch.end_ms,
                &batch.results,
                batch.local_state.as_ref(),
            )
            .unwrap();
            assert!(
                db.voice_cloud_commit_state(
                    &gap,
                    batch.end_ms,
                    &batch.results,
                    batch.local_state.as_ref()
                )
                .is_err(),
                "stale second commit must fail atomically"
            );
            blocks += 1;
            if restart && blocks == 1 {
                drop(db);
                db = Database::open(&path, root.path(), None).unwrap();
            }
            assert!(blocks <= 3);
        }
        let rows = db.conn.prepare("SELECT start_ms,end_ms,text FROM voice_transcript_segments WHERE session_id='actual-local' ORDER BY start_ms,end_ms,provider_key").unwrap().query_map([], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,String>(2)?))).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert!(!rows.is_empty());
        assert!(rows
            .iter()
            .all(|(start, end, _)| *start >= 0 && *end >= *start && *end <= duration as i64));
        let after = serde_json::to_string(&db.workspace_note_record(id).unwrap()).unwrap();
        assert_eq!(
            before, after,
            "background replay cannot edit Record body or metadata"
        );
        let hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&rows).unwrap()));
        let normalized = rows
            .iter()
            .flat_map(|(_, _, text)| text.chars())
            .filter(|ch| {
                !ch.is_whitespace()
                    && !ch.is_ascii_punctuation()
                    && !matches!(
                        ch,
                        '，' | '。' | '！' | '？' | '；' | '：' | '、' | '“' | '”' | '（' | '）'
                    )
            })
            .collect::<String>();
        let normalized_hash = format!("{:x}", Sha256::digest(normalized.as_bytes()));
        #[cfg(unix)]
        if !restart {
            if let Ok(export) = std::env::var("PROJECT_MIND_TEST_RECOVERY_FINALS_JSON") {
                use std::os::unix::fs::OpenOptionsExt;
                let file = std::fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .mode(0o600)
                    .open(export)
                    .unwrap();
                use std::os::unix::fs::PermissionsExt;
                file.set_permissions(std::fs::Permissions::from_mode(0o600))
                    .unwrap();
                serde_json::to_writer(file, &rows).unwrap();
            }
        }
        let gaps = db.voice_cloud_gaps("actual-local").unwrap();
        assert_eq!(
            (gaps[0].cursor_ms, gaps[0].status.as_str()),
            (duration, "ready")
        );
        (
            hash,
            rows.len(),
            duration,
            normalized_hash,
            normalized.chars().count(),
            rows,
        )
    }

    #[test]
    #[cfg(unix)]
    #[ignore = "requires private read-only WAV/model fixtures; set PROJECT_MIND_TEST_MIC_WAV, PROJECT_MIND_TEST_SYSTEM_WAV, PROJECT_MIND_TEST_MODEL_DIR"]
    fn actual_local_off_recovery_matches_restart_and_preserves_edited_record() {
        let cache = tempfile::tempdir().unwrap();
        let models = cache.path().join("voice-models");
        std::fs::create_dir(&models).unwrap();
        std::os::unix::fs::symlink(
            std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap(),
            models.join(crate::voice::model_package::PACKAGE_ID),
        )
        .unwrap();
        let microphone =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MIC_WAV").unwrap());
        let system =
            std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_SYSTEM_WAV").unwrap());
        let reference = run_actual_local_recovery(false, cache.path(), [&microphone, &system]);
        let resumed = run_actual_local_recovery(true, cache.path(), [&microphone, &system]);
        assert_eq!(reference, resumed);
        eprintln!("actual-local-recovery sha256={} segments={} duration_ms={} normalized_text_sha256={} normalized_chars={} uninterrupted=restart stale_commit=rejected edited_record=unchanged", reference.0,reference.1,reference.2,reference.3,reference.4);
    }

    fn write_repeated_fixture_wav(path: &std::path::Path, mono: &[f32], silent: bool) {
        use std::io::Write;
        // 16 kHz mono -> 48 kHz stereo: preserve each input sample three times
        // on both channels, including the leading/trailing one-second silence.
        let data_size = u32::try_from(mono.len() * 3 * 2 * 4).unwrap();
        let mut file = std::fs::File::create(path).unwrap();
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt ").unwrap();
        file.write_all(&16u32.to_le_bytes()).unwrap();
        file.write_all(&3u16.to_le_bytes()).unwrap(); // IEEE float
        file.write_all(&2u16.to_le_bytes()).unwrap();
        file.write_all(&48_000u32.to_le_bytes()).unwrap();
        file.write_all(&(48_000u32 * 8).to_le_bytes()).unwrap();
        file.write_all(&8u16.to_le_bytes()).unwrap();
        file.write_all(&32u16.to_le_bytes()).unwrap();
        file.write_all(b"data").unwrap();
        file.write_all(&data_size.to_le_bytes()).unwrap();
        let mut bytes = Vec::with_capacity(data_size as usize);
        for sample in mono {
            let sample = if silent { 0.0f32 } else { *sample };
            for _ in 0..6 {
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
        }
        file.write_all(&bytes).unwrap();
    }

    #[test]
    #[ignore = "requires official SenseVoice model package and built helper; set PROJECT_MIND_TEST_MODEL_DIR and PROJECT_MIND_TEST_ASR_HELPER_BIN"]
    fn official_repeated_chinese_recovery() {
        let model = std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let wave =
            sherpa_onnx::Wave::read(model.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        assert_eq!(wave.sample_rate(), 16_000);
        let mut mono = Vec::new();
        for _ in 0..8 {
            mono.extend(std::iter::repeat_n(0.0f32, 16_000));
            mono.extend_from_slice(wave.samples());
        }
        mono.extend(std::iter::repeat_n(0.0f32, 16_000));
        assert_eq!(mono.len() as u64 * 1000 / 16_000, 53_736);
        let fixtures = tempfile::tempdir().unwrap();
        let microphone = fixtures.path().join("microphone-0.wav");
        let system = fixtures.path().join("system-0.wav");
        write_repeated_fixture_wav(&microphone, &mono, false);
        write_repeated_fixture_wav(&system, &mono, true);
        let cache = tempfile::tempdir().unwrap();
        assert!(
            crate::voice::model_package::import_sense_voice(&model, cache.path())
                .unwrap()
                .ready
        );
        let reference = run_actual_local_recovery(false, cache.path(), [&microphone, &system]);
        let resumed = run_actual_local_recovery(true, cache.path(), [&microphone, &system]);
        assert_eq!(
            reference, resumed,
            "continuous and restarted official replay must match exactly"
        );
        assert_eq!(reference.2, 53_736);
        assert_eq!(reference.5.len(), 8, "official replay must produce exactly eight utterances: {:?}", reference.5);
        let phrase = "时间早上9点至下午5点";
        let sentences = reference.5.iter().map(|(start, end, text)| {
            let normalized = text.chars().filter(|ch| ch.is_alphanumeric()).collect::<String>();
            assert_eq!(normalized.matches(phrase).count(), 1,
                "each repeated sentence must occur exactly once in its segment: {text}");
            (*start, *end)
        }).collect::<Vec<_>>();
        assert!(
            sentences.windows(2).all(|pair| pair[0].1 <= pair[1].0),
            "repeated utterances must occupy separate time intervals: {sentences:?}"
        );
    }

    #[test]
    #[ignore = "requires official SenseVoice model and ASR helper"]
    fn official_independent_quiet_track_survives_live_and_restarted_recovery() {
        use crate::voice::{
            capture::{bounded_audio_frames, AudioSource, SourceTimeline},
            live_local::{LiveLocalHandle, RecognitionUpdate},
            local_asr::LocalAsrWorker,
        };
        let model = std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let wave =
            sherpa_onnx::Wave::read(model.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        let cache = tempfile::tempdir().unwrap();
        crate::voice::model_package::import_sense_voice(&model, cache.path()).unwrap();
        let mut strong = vec![0.0; 38 * 16_000];
        let mut quiet = strong.clone();
        strong[24 * 16_000..][..wave.samples().len()].copy_from_slice(wave.samples());
        let second = 25 * 16_000 + wave.samples().len();
        for (out, value) in quiet[second..].iter_mut().zip(wave.samples()) {
            *out = *value * 10f32.powf(-30. / 20.);
        }
        // Only one track speaks at a time. Repeat the exact sentence on the
        // other track at -30 dB, across a persisted recovery checkpoint.
        for (mic, sys) in [(&strong, &quiet), (&quiet, &strong)] {
            let (tx, microphone) = bounded_audio_frames(4096).unwrap();
            let (ty, system) = bounded_audio_frames(4096).unwrap();
            let worker = LocalAsrWorker::start(cache.path()).unwrap();
            let live = LiveLocalHandle::spawn(worker, microphone, system, 0).unwrap();
            let mut m = SourceTimeline::new(AudioSource::Microphone, 1, 0, 48000, 2).unwrap();
            let mut s = SourceTimeline::new(AudioSource::System, 1, 0, 48000, 2).unwrap();
            let stereo = |pcm: &[f32]| {
                pcm.iter()
                    .flat_map(|x| std::iter::repeat_n(*x, 6))
                    .collect()
            };
            for (i, (a, b)) in mic.chunks(160).zip(sys.chunks(160)).enumerate() {
                let ts = i as u64 * 10_000_000;
                tx.try_push(m.stamp(ts, stereo(a)).unwrap()).unwrap();
                ty.try_push(s.stamp(ts, stereo(b)).unwrap()).unwrap();
            }
            drop((tx, ty));
            let mut texts = vec![];
            for update in live.finish().into_iter().map(Result::unwrap) {
                match update {
                    RecognitionUpdate::Final(row) => texts.push(row.text),
                    RecognitionUpdate::LocalBatch(rows) => {
                        texts.extend(rows.into_iter().map(|row| row.text))
                    }
                    RecognitionUpdate::LiveDegraded => panic!("live degraded"),
                    _ => {}
                }
            }
            assert_eq!(texts.len(), 2, "live {texts:?}");
            assert!(
                texts.iter().all(|s| s.contains("时间早上9点至下午5点")),
                "{texts:?}"
            );
            let files = tempfile::tempdir().unwrap();
            let a = files.path().join("microphone-0.wav");
            let b = files.path().join("system-0.wav");
            write_repeated_fixture_wav(&a, mic, false);
            write_repeated_fixture_wav(&b, sys, false);
            let rows = run_actual_local_recovery(true, cache.path(), [&a, &b]).5;
            assert_eq!(rows.len(), 2, "replayed {rows:?}");
            assert!(rows[0].1 < rows[1].0 && rows[1].0 >= 30_000);
            assert_eq!(rows.into_iter().map(|r| r.2).collect::<Vec<_>>(), texts);
        }
    }

    #[test]
    #[ignore = "requires official SenseVoice model package and built helper; set PROJECT_MIND_TEST_MODEL_DIR and PROJECT_MIND_TEST_ASR_HELPER_BIN"]
    fn official_adaptive_level_recovery_filters_weak_speech_after_checkpoint() {
        let model = std::path::PathBuf::from(std::env::var("PROJECT_MIND_TEST_MODEL_DIR").unwrap());
        let wave =
            sherpa_onnx::Wave::read(model.join("test_wavs/zh.wav").to_str().unwrap()).unwrap();
        assert_eq!(wave.sample_rate(), 16_000);
        let speech = wave.samples();
        assert_eq!(speech.len(), 89_472);
        let strong_starts = [1usize, 8, 15, 23, 39];
        let mut mono = vec![0.0f32; 46 * 16_000];
        for start in strong_starts {
            mono[start * 16_000..start * 16_000 + speech.len()].copy_from_slice(speech);
        }
        // The preceding strong sentence ends at 28.592s. This independent weak
        // sentence starts 2.408s later, wholly after the 30s recovery checkpoint:
        // filtering it cannot be explained by cutting speech at a block boundary.
        let weak_start = 31 * 16_000;
        for (output, sample) in mono[weak_start..weak_start + speech.len()].iter_mut().zip(speech) {
            *output = *sample * 0.01; // -40 dB relative to the established speaker.
        }
        let fixtures = tempfile::tempdir().unwrap();
        let microphone = fixtures.path().join("microphone-0.wav");
        let system = fixtures.path().join("system-0.wav");
        write_repeated_fixture_wav(&microphone, &mono, false);
        write_repeated_fixture_wav(&system, &mono, true);
        let cache = tempfile::tempdir().unwrap();
        assert!(
            crate::voice::model_package::import_sense_voice(&model, cache.path())
                .unwrap()
                .ready
        );
        let reference = run_actual_local_recovery(false, cache.path(), [&microphone, &system]);
        let resumed = run_actual_local_recovery(true, cache.path(), [&microphone, &system]);
        assert_eq!(reference, resumed, "adaptive speaker level and absolute timestamps must survive the checkpoint restart");
        assert_eq!(reference.2, 46_000);
        // End a live recording just after the last loud sentence. Only the
        // unacknowledged tail is eligible for replay, with no saved checkpoint.
        let tail = run_actual_local_recovery_from(false, cache.path(), [&microphone, &system], 30_000);
        assert_eq!(tail.5.len(), 1, "the weak first segment of a gap must stay filtered");
        assert!(tail.5[0].0 >= 38_500);
        assert_eq!(reference.5.len(), strong_starts.len(), "only the five normal-level utterances should survive: {:?}", reference.5);
        for ((start, end, text), expected_seconds) in reference.5.iter().zip(strong_starts) {
            let expected_start = expected_seconds as i64 * 1000;
            let expected_end = expected_start + 5_592;
            assert!(!text.trim().is_empty());
            assert!(
                *start >= expected_start - 500 && *start < expected_end
                    && *end > expected_start && *end <= expected_end + 500,
                "normal speech must retain its original timeline: expected {expected_start}..{expected_end}, got {start}..{end}"
            );
        }
        assert!(reference.5.iter().all(|(start, end, _)| *end <= 30_000 || *start >= 38_000),
            "the independent weak utterance at 31..36.592s must be filtered: {:?}", reference.5);
    }

    #[test]
    fn cancelled_minutes_job_resumes_without_advancing_transcript_or_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let session = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "minutes-cancel",
                "minutes-cancel",
                "Voice",
            )
            .unwrap();
        db.voice_transcript_append_final(
            &session.session_id,
            "first",
            100,
            200,
            "first fact",
            None,
        )
        .unwrap();
        assert!(db
            .voice_minutes_enqueue(&session.session_id, "same-request")
            .unwrap());
        let (job, _, lease) = db.voice_minutes_claim_owned().unwrap().unwrap();
        db.voice_minutes_update_preview(job, "provisional").unwrap();
        db.voice_minutes_release_job(job, &lease).unwrap();
        drop(db);
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let lookup = VoiceRecordLookup::Workspace {
            record_id: session.workspace_note_id.unwrap(),
        };
        let snapshot = db.voice_minutes_get(&lookup).unwrap().unwrap();
        assert_eq!(snapshot.status, "pending");
        assert_eq!(snapshot.version, 0);
        assert!(snapshot.preview.is_empty());
        assert!(
            !db.voice_minutes_enqueue(&session.session_id, "same-request")
                .unwrap(),
            "cancellation retains the request key"
        );
        let (resumed, _, resumed_lease) = db.voice_minutes_claim_owned().unwrap().unwrap();
        assert_eq!(resumed, job);
        let input = db.voice_minutes_input(&session.session_id).unwrap();
        assert_eq!(input.segments.len(), 1);
        db.voice_minutes_apply(
            &session.session_id,
            input.expected_version,
            input.source_max_rowid,
            "cumulative minutes",
            "title",
        )
        .unwrap();
        db.voice_minutes_finish_job(job, None).unwrap();
        db.voice_minutes_release_job(job, &resumed_lease).unwrap(); // a late release cannot reopen completed work
        assert_eq!(
            db.voice_minutes_get(&lookup).unwrap().unwrap().status,
            "ready"
        );
        assert!(db
            .voice_minutes_input(&session.session_id)
            .unwrap()
            .segments
            .is_empty());
        // Late recovery inserts may have earlier timestamps; rowid still wins.
        db.voice_transcript_append_final(&session.session_id, "late", 0, 100, "late fact", None)
            .unwrap();
        let next = db.voice_minutes_input(&session.session_id).unwrap();
        assert_eq!(next.segments.len(), 1);
        assert_eq!(next.segments[0].text, "late fact");
        assert!(db
            .voice_minutes_apply(
                &session.session_id,
                input.expected_version,
                next.source_max_rowid,
                "stale",
                "stale"
            )
            .is_err());
    }

    #[test]
    fn recognition_failures_keep_local_history_and_cloud_recovery_separate() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        db.voice_session_create(&RecordTarget::Workspace, "local", "local", "Voice")
            .unwrap();
        db.voice_recognition_failed("local", 1, "local inference failed")
            .unwrap();
        db.voice_recognition_failed("local", 1, "local inference failed")
            .unwrap();
        assert!(db.voice_cloud_gaps("local").unwrap().is_empty());
        drop(db);
        let db = Database::open(&path, root.path(), None).unwrap();
        assert_eq!(
            db.voice_recognition_error("local", Some(1))
                .unwrap()
                .as_deref(),
            Some("local inference failed")
        );
        assert!(db
            .voice_recognition_error("local", Some(2))
            .unwrap()
            .is_none());
        let count: i64 = db.conn.query_row("SELECT COUNT(*) FROM voice_timeline_events WHERE session_id='local' AND kind='recognition_error'", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
        // A repeated cloud failure must remain a cloud gap even when a gap is already open.
        db.voice_cloud_epoch("local", 2, 1000, "wss://example.invalid/", 1)
            .unwrap();
        db.voice_recognition_failed("local", 2, "offline").unwrap();
        db.voice_recognition_failed("local", 2, "still offline")
            .unwrap();
        assert_eq!(db.voice_cloud_gaps("local").unwrap().len(), 1);
        assert!(db
            .voice_recognition_error("local", Some(2))
            .unwrap()
            .is_none());
        assert_eq!(
            db.voice_recognition_error("local", None)
                .unwrap()
                .as_deref(),
            Some("local inference failed")
        );
    }

    #[test]
    fn finalized_epochs_cannot_reopen_live_gaps_while_paused() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db
            .voice_session_create(
                &RecordTarget::Workspace,
                "paused-local",
                "paused-local",
                "Voice",
            )
            .unwrap();
        db.voice_local_epoch("paused-local", 1, 0).unwrap();
        db.voice_cloud_finish_epochs("paused-local").unwrap();
        // Finalization created a zero-length ready row. OFF must not reopen it.
        db.voice_cloud_open_gap("paused-local", 1, "off while paused")
            .unwrap();
        let first = db.voice_cloud_gaps("paused-local").unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(
            (first[0].end_ms, first[0].status.as_str()),
            (Some(0), "ready")
        );

        db.voice_local_epoch("paused-local", 2, 1000).unwrap();
        db.voice_cloud_open_gap("paused-local", 2, "off").unwrap();
        db.voice_cloud_connected("paused-local", 2, 1500).unwrap();
        db.voice_cloud_finish_epochs("paused-local").unwrap();
        db.voice_session_transition(
            "paused-local",
            session.revision,
            "paused",
            Some("user"),
            1500,
            2,
        )
        .unwrap();
        let gap = db.voice_cloud_claim(0).unwrap().unwrap();
        db.voice_cloud_commit(&gap, 1500, &[]).unwrap();
        // A completed nonempty gap must not grow an unsealed successor either.
        let finalized_count = db.voice_cloud_gaps("paused-local").unwrap().len();
        db.voice_cloud_open_gap("paused-local", 2, "off while paused")
            .unwrap();
        let completed = db.voice_cloud_gaps("paused-local").unwrap();
        assert_eq!(completed.len(), finalized_count);
        assert!(completed
            .iter()
            .all(|gap| gap.end_ms.is_some() && gap.status == "ready"));

        // Resuming capture registers a new unfinished epoch; its OFF gap is valid.
        db.voice_local_epoch("paused-local", 3, 2000).unwrap();
        db.voice_cloud_open_gap("paused-local", 3, "off after resume")
            .unwrap();
        let resumed = db.voice_cloud_gaps("paused-local").unwrap();
        assert_eq!(resumed.len(), finalized_count + 1);
        let last = resumed.last().unwrap();
        assert_eq!(
            (last.epoch, last.end_ms, last.status.as_str()),
            (3, None, "waiting")
        );
    }

    #[test]
    fn local_epochs_recover_gaps_after_restart_and_reject_stale_leases() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "local", "local", "Voice")
            .unwrap();
        db.voice_local_epoch("local", 1, 0).unwrap();
        db.voice_cloud_acknowledge("local", 1, 500).unwrap();
        db.voice_cloud_open_gap("local", 1, "disabled").unwrap();
        db.voice_cloud_connected("local", 1, 500).unwrap();
        db.voice_cloud_open_gap("local", 1, "disabled immediately again")
            .unwrap();
        db.voice_cloud_acknowledge("local", 1, 600).unwrap();
        db.voice_cloud_connected("local", 1, 1000).unwrap();
        db.voice_cloud_acknowledge("local", 1, 900).unwrap(); // closed gap stays intact
                                                              // No final was produced during the brief enabled interval.
        db.voice_cloud_open_gap("local", 1, "disabled again")
            .unwrap();
        db.voice_cloud_connected("local", 1, 1500).unwrap();
        let gaps = db.voice_cloud_gaps("local").unwrap();
        assert_eq!(
            gaps.iter()
                .map(|g| (g.start_ms, g.end_ms))
                .collect::<Vec<_>>(),
            vec![(600, Some(1000)), (1000, Some(1500))]
        );
        assert!(db.voice_cloud_claim(0).unwrap().is_none());
        db.voice_cloud_finish_epochs("local").unwrap();
        db.voice_session_transition("local", session.revision, "ended", None, 1500, 1)
            .unwrap();
        let old = db.voice_cloud_claim(0).unwrap().unwrap();
        drop(db);
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let current = db.voice_cloud_claim(120_001).unwrap().unwrap();
        assert_eq!(current.id, old.id);
        assert_eq!(current.backend, RecoveryBackend::SenseVoice);
        db.voice_cloud_release(&old, Some("late error"), 120_002)
            .unwrap();
        assert!(db.voice_cloud_commit(&old, 1000, &[]).is_err());
        db.voice_cloud_commit(&current, 1000, &[]).unwrap();
        assert_eq!(db.voice_cloud_gaps("local").unwrap()[0].status, "ready");
    }

    #[test]
    fn failed_recovery_has_bounded_retries_and_can_be_retried_manually() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), Some("test-password".into())).unwrap();
        db.ai_profile_upsert(AiProviderProfileUpsertInput {
            id: None,
            name: "cloud".into(),
            provider_family: "openai_compatible".into(),
            base_url: "https://example.com/v1".into(),
            api_key: Some("test-key".into()),
            default_model: "test-model".into(),
            supports_text: true,
            supports_image: false,
            supports_file: false,
            enabled: true,
        })
        .unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "cloud", "cloud", "Voice")
            .unwrap();
        db.voice_cloud_epoch(
            "cloud",
            1,
            0,
            "wss://dashscope.aliyuncs.com/api-ws/v1/inference/",
            1,
        )
        .unwrap();
        db.voice_cloud_open_gap("cloud", 1, "offline").unwrap();
        db.voice_cloud_connected("cloud", 1, 2000).unwrap();
        db.voice_cloud_finish_epochs("cloud").unwrap();
        for attempt in 0..5 {
            let now = attempt * 400_000;
            let gap = db.voice_cloud_claim(now).unwrap().unwrap();
            db.voice_cloud_release(&gap, Some("network"), now).unwrap();
            assert!(db.voice_cloud_claim(now + 1).unwrap().is_none());
            if attempt == 0 {
                assert_eq!(db.voice_cloud_next_retry_ms().unwrap(), Some(5_000));
            }
        }
        assert_eq!(db.voice_cloud_gaps("cloud").unwrap()[0].status, "failed");
        drop(db);
        let mut db = Database::open(&path, root.path(), Some("test-password".into())).unwrap();
        assert!(db.voice_cloud_claim(10_000_000).unwrap().is_none());
        db.voice_cloud_retry(&VoiceRecordLookup::Workspace {
            record_id: session.workspace_note_id.unwrap(),
        })
        .unwrap();
        assert!(db.voice_cloud_claim(10_000_000).unwrap().is_some());
    }

    #[test]
    fn recovery_progress_and_transcripts_commit_together() {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "cloud", "cloud", "Voice")
            .unwrap();
        db.voice_cloud_epoch(
            "cloud",
            1,
            0,
            "wss://dashscope.aliyuncs.com/api-ws/v1/inference/",
            1,
        )
        .unwrap();
        db.voice_cloud_open_gap("cloud", 1, "offline").unwrap();
        db.voice_cloud_connected("cloud", 1, 2000).unwrap();
        db.voice_cloud_finish_epochs("cloud").unwrap();
        db.voice_session_transition("cloud", session.revision, "ended", None, 2000, 1)
            .unwrap();
        let gap = db.voice_cloud_claim(1000).unwrap().unwrap();
        assert!(db.voice_cloud_claim(1001).unwrap().is_none());
        let valid = crate::voice::live_local::TranscriptFinal {
            provider_key: "a".into(),
            start_ms: 0,
            end_ms: 1000,
            text: "恢复".into(),
        };
        let invalid = crate::voice::live_local::TranscriptFinal {
            provider_key: "b".into(),
            start_ms: 1000,
            end_ms: 2000,
            text: "".into(),
        };
        assert!(db
            .voice_cloud_commit(&gap, 2000, &[valid.clone(), invalid])
            .is_err());
        assert!(db.voice_minutes_input("cloud").unwrap().segments.is_empty());
        assert_eq!(db.voice_cloud_gaps("cloud").unwrap()[0].cursor_ms, 0);
        db.voice_cloud_commit(&gap, 2000, &[valid]).unwrap();
        assert_eq!(db.voice_cloud_gaps("cloud").unwrap()[0].status, "ready");
        assert_eq!(db.voice_minutes_input("cloud").unwrap().segments.len(), 1);
        assert!(db.voice_cloud_claim(200_000).unwrap().is_none());
    }

    #[test]
    fn cloud_gap_survives_restart_and_late_results_reach_final_minutes() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("db.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let session = db
            .voice_session_create(&RecordTarget::Workspace, "cloud", "cloud", "Voice")
            .unwrap();
        db.voice_cloud_epoch(
            "cloud",
            1,
            0,
            "wss://dashscope.aliyuncs.com/api-ws/v1/inference/",
            1,
        )
        .unwrap();
        db.voice_transcript_append_final("cloud", "first", 0, 500, "先说的话", None)
            .unwrap();
        db.voice_cloud_acknowledge("cloud", 1, 500).unwrap();
        db.voice_cloud_open_gap("cloud", 1, "network failed")
            .unwrap();
        db.voice_cloud_connected("cloud", 1, 2_000).unwrap();
        db.voice_session_transition("cloud", session.revision, "ended", None, 3_000, 1)
            .unwrap();
        drop(db);
        let db = Database::open(&path, root.path(), None).unwrap();
        let gaps = db.voice_cloud_gaps("cloud").unwrap();
        assert_eq!(gaps.len(), 1);
        assert_eq!((gaps[0].start_ms, gaps[0].end_ms), (500, Some(2_000)));
        db.voice_transcript_append_final("cloud", "later", 2_000, 3_000, "后来的话", None)
            .unwrap();
        db.voice_transcript_append_final("cloud", "recovery", 500, 1_900, "断网时的话", None)
            .unwrap();
        let input = db.voice_minutes_input("cloud").unwrap();
        assert_eq!(
            input
                .segments
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            vec!["先说的话", "断网时的话", "后来的话"]
        );
    }
}
