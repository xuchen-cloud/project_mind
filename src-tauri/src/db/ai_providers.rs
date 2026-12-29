use super::*;
use crate::models::AiProviderSaveInput;

impl Database {
    pub(super) fn ensure_ai_provider_groups(&self) -> Result<()> {
        // Never infer account identity from a matching URL or a key suffix.
        // Preserve the old provider route IDs, including holes from deletions.
        self.conn.execute_batch("
            CREATE TABLE IF NOT EXISTS ai_providers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL, provider_family TEXT NOT NULL, base_url TEXT NOT NULL,
                api_key_ciphertext TEXT NOT NULL, api_key_nonce TEXT NOT NULL,
                api_key_salt TEXT NOT NULL, api_key_last4 TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ai_model_providers (
                model_id INTEGER PRIMARY KEY REFERENCES ai_provider_profiles(id) ON DELETE CASCADE,
                provider_id INTEGER NOT NULL REFERENCES ai_providers(id)
            );
            CREATE INDEX IF NOT EXISTS idx_ai_model_provider ON ai_model_providers(provider_id);
            INSERT INTO ai_providers
              SELECT id,name,provider_family,base_url,api_key_ciphertext,api_key_nonce,api_key_salt,api_key_last4
              FROM ai_provider_profiles WHERE id NOT IN (SELECT model_id FROM ai_model_providers);
            INSERT INTO ai_model_providers
              SELECT id,id FROM ai_provider_profiles WHERE id NOT IN (SELECT model_id FROM ai_model_providers);
            UPDATE ai_provider_profiles SET name='',provider_family='',base_url='',api_key_ciphertext='',
              api_key_nonce='',api_key_salt='',api_key_last4='';
        ")?;
        let overrides = {
            let mut stmt=self.conn.prepare("SELECT b.capability,b.profile_id,b.model FROM ai_capability_bindings b JOIN ai_provider_profiles p ON p.id=b.profile_id WHERE b.model IS NOT NULL AND trim(b.model)<>'' AND trim(b.model)<>p.default_model")?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for (capability, id, model) in overrides {
            let provider_id = self.provider_id_for_model(id)?;
            let existing=self.conn.query_row("SELECT p.id FROM ai_provider_profiles p JOIN ai_model_providers m ON m.model_id=p.id WHERE m.provider_id=?1 AND p.default_model=?2",params![provider_id,model.trim()],|r|r.get::<_,i64>(0)).optional()?;
            let child = if let Some(child) = existing {
                child
            } else {
                self.conn.execute("INSERT INTO ai_provider_profiles(name,provider_family,base_url,api_key_ciphertext,api_key_nonce,api_key_salt,api_key_last4,default_model,supports_text,supports_image,supports_file,enabled,created_at,updated_at) SELECT name,provider_family,base_url,'','','',api_key_last4,?1,supports_text,supports_image,supports_file,enabled,created_at,updated_at FROM ai_provider_profiles WHERE id=?2",params![model.trim(),id])?;
                let child = self.conn.last_insert_rowid();
                self.conn.execute(
                    "INSERT INTO ai_model_providers VALUES(?1,?2)",
                    params![child, provider_id],
                )?;
                child
            };
            self.conn.execute(
                "UPDATE ai_capability_bindings SET profile_id=?1,model=NULL WHERE capability=?2",
                params![child, capability],
            )?;
        }
        self.conn.execute(
            "UPDATE ai_capability_bindings SET model=NULL WHERE profile_id IS NOT NULL",
            [],
        )?;
        Ok(())
    }
    pub(super) fn provider_id_for_model(&self, id: i64) -> Result<i64> {
        Ok(self
            .conn
            .query_row(
                "SELECT provider_id FROM ai_model_providers WHERE model_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| anyhow!("model has no provider"))?)
    }
    pub(crate) fn assistant_binding(&self) -> Result<AiCapabilityBindingRecord> {
        let binding = self.ai_binding_record("assistant_default")?;
        if binding.use_default {
            self.ai_binding_record("default")
        } else {
            Ok(binding)
        }
    }
    pub(crate) fn provider_request_key(
        &self,
        id: Option<i64>,
        family: &str,
        base: &str,
        provided: Option<&str>,
    ) -> Result<String> {
        if let Some(key) = provided.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(key.to_owned());
        }
        let id = id.ok_or_else(|| anyhow!("请先填写 API 密钥"))?;
        let saved = self.ai_profile_storage(id)?;
        if normalize_base_url(base) != saved.base_url || family.trim() != saved.provider_family {
            anyhow::bail!("服务地址或协议已变更，请重新填写 API 密钥");
        }
        self.decrypt_api_key_for_profile(id)
            .map_err(|_| anyhow!("密钥不可读，请重新填写 API 密钥"))
    }

    /// A cloud epoch owns its original credentials until capture and replay finish.
    /// Refuse destructive edits rather than forwarding saved audio to another account.
    fn ensure_voice_credential_unused(&self, id: i64) -> Result<()> {
        self.ensure_voice_credential_editable(id, true)
    }

    fn ensure_voice_credential_editable(&self, id: i64, deleting: bool) -> Result<()> {
        let used: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_cloud_epochs e WHERE e.backend='paraformer' AND e.credential_profile_id=?1 AND (e.finalized=0 OR EXISTS(SELECT 1 FROM voice_cloud_gaps g WHERE g.session_id=e.session_id AND g.epoch=e.epoch AND (g.end_ms IS NULL OR g.cursor_ms < g.end_ms) AND (?2 OR g.status='running'))))",
            params![id, deleting], |row| row.get(0),
        )?;
        if used {
            if deleting {
                anyhow::bail!(
                    "该配置仍用于语音录制或待补转写，请先结束录制并完成补转写后再删除或禁用"
                );
            }
            anyhow::bail!("该配置仍用于语音上传，请先结束录制或等待本次补转写结束后再更换凭据");
        }
        Ok(())
    }

    pub(super) fn remove_model(&mut self, id: i64) -> Result<()> {
        let provider = self.provider_id_for_model(id)?;
        self.detach_ai_model(id)?;
        self.conn
            .execute("DELETE FROM ai_provider_profiles WHERE id=?1", [id])?;
        self.conn.execute("DELETE FROM ai_providers WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM ai_model_providers WHERE provider_id=?1)",[provider])?;
        Ok(())
    }

    pub(super) fn detach_ai_model(&mut self, id: i64) -> Result<()> {
        self.ensure_voice_credential_unused(id)?;
        self.conn.execute("UPDATE ai_capability_bindings SET profile_id=NULL,model=NULL,use_default=0,updated_at=?2 WHERE profile_id=?1",params![id,now_iso()])?;
        let mut skills = self.ai_editor_skills_get()?;
        for skill in &mut skills {
            if skill.profile_id == Some(id) {
                skill.profile_id = None;
                skill.enabled = false;
                skill.updated_at = now_iso();
            }
        }
        self.persist_ai_editor_skills(&skills)?;
        let mut voice = self.voice_settings_get()?;
        if voice.text_profile_id == Some(id) {
            voice.text_profile_id = None;
        }
        if voice.translation_profile_id == Some(id) {
            voice.translation_profile_id = None;
        }
        if let Some(SpeechProfile::Paraformer {
            credential_profile_id,
            ..
        }) = &mut voice.speech_profile
        {
            if *credential_profile_id == Some(id) {
                *credential_profile_id = None;
                voice.live_transcription_enabled = false;
            }
        }
        self.voice_settings_upsert(&voice)?;
        Ok(())
    }
    pub fn ai_provider_save(&mut self, input: AiProviderSaveInput) -> Result<AiSettingsSnapshot> {
        self.conn.execute_batch("SAVEPOINT save_provider")?;
        let result = self
            .save_provider_inner(input)
            .and_then(|_| self.ai_settings_get());
        match result {
            Ok(snapshot) => {
                self.conn.execute_batch("RELEASE save_provider")?;
                return Ok(snapshot);
            }
            Err(error) => {
                self.conn
                    .execute_batch("ROLLBACK TO save_provider; RELEASE save_provider")?;
                return Err(error);
            }
        }
    }
    fn save_provider_inner(&mut self, input: AiProviderSaveInput) -> Result<i64> {
        let current = if let Some(id) = input.provider_id {
            self.provider_models_for_edit(id)?
        } else {
            Vec::new()
        };
        if input.provider_id.is_some() {
            if current.is_empty() {
                return Err(anyhow!("provider does not exist"));
            }
            let expected = input
                .expected_models
                .as_ref()
                .ok_or_else(|| anyhow!("expectedModels is required"))?;
            if expected.len() != current.len()
                || current.iter().any(|p| {
                    !expected
                        .iter()
                        .any(|e| e.id == p.id && e.updated_at == p.updated_at)
                })
            {
                return Err(anyhow!("服务商已被修改，请重新打开设置后再编辑"));
            }
        }
        let mut seen = std::collections::HashSet::new();
        let mut model_names = std::collections::HashSet::new();
        for model in &input.models {
            if !model_names.insert(model.default_model.trim()) {
                return Err(anyhow!("模型 ID 重复"));
            }
            if let Some(id) = model.id {
                if !seen.insert(id) || !current.iter().any(|p| p.id == id) {
                    return Err(anyhow!("model does not belong to provider"));
                }
            }
            validate_ai_profile_fields(
                &input.name,
                &input.provider_family,
                &input.base_url,
                &model.default_model,
            )?;
        }
        let key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if !input.models.is_empty()
            && key.is_none()
            && current.first().is_some_and(|p| {
                p.base_url != normalize_base_url(&input.base_url)
                    || p.provider_family != input.provider_family.trim()
            })
        {
            return Err(anyhow!("更改地址或协议后请重新填写 API 密钥"));
        }
        if key.is_some()
            || current.first().is_some_and(|old| {
                old.base_url != normalize_base_url(&input.base_url)
                    || old.provider_family != input.provider_family.trim()
            })
        {
            for old in &current {
                self.ensure_voice_credential_editable(old.id, false)?;
            }
        }
        let encrypted = if let Some(key) = key {
            Some(secret_crypto::encrypt_secret(
                key,
                self.require_secret_password()?,
            )?)
        } else {
            None
        };
        let base = normalize_base_url(&input.base_url);
        let name = input.name.trim();
        let family = input.provider_family.trim();
        let provider_id = if let Some(id) = input.provider_id {
            if !input.models.is_empty() {
                self.conn.execute(
                    "UPDATE ai_providers SET name=?1,provider_family=?2,base_url=?3 WHERE id=?4",
                    params![name, family, base, id],
                )?;
                if let Some(secret) = encrypted {
                    self.conn.execute("UPDATE ai_providers SET api_key_ciphertext=?1,api_key_nonce=?2,api_key_salt=?3,api_key_last4=?4 WHERE id=?5",
                        params![secret.ciphertext_b64,secret.nonce_b64,secret.salt_b64,secret.last4,id])?;
                }
            }
            id
        } else {
            if input.models.is_empty() {
                anyhow::bail!("请至少添加一个模型");
            }
            let secret = encrypted.ok_or_else(|| anyhow!("新服务商需要填写 API 密钥"))?;
            self.conn.execute("INSERT INTO ai_providers(name,provider_family,base_url,api_key_ciphertext,api_key_nonce,api_key_salt,api_key_last4) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![name,family,base,secret.ciphertext_b64,secret.nonce_b64,secret.salt_b64,secret.last4])?;
            self.conn.last_insert_rowid()
        };
        for model in input.models {
            let now = now_iso();
            let id = if let Some(id) = model.id {
                id
            } else {
                self.conn.execute("INSERT INTO ai_provider_profiles(name,provider_family,base_url,api_key_ciphertext,api_key_nonce,api_key_salt,api_key_last4,default_model,supports_text,supports_image,supports_file,enabled,created_at,updated_at) VALUES('','','','','','','',?1,?2,?3,?4,?5,?6,?6)",params![model.default_model.trim(),bool_to_int(model.supports_text),bool_to_int(model.supports_image),bool_to_int(model.supports_file),bool_to_int(model.enabled),now])?;
                let id = self.conn.last_insert_rowid();
                self.conn.execute(
                    "INSERT INTO ai_model_providers VALUES(?1,?2)",
                    params![id, provider_id],
                )?;
                id
            };
            if model.id.is_some() {
                let old = current
                    .iter()
                    .find(|old| old.id == id)
                    .expect("validated provider member");
                if (old.enabled && !model.enabled) || (old.supports_text && !model.supports_text) {
                    self.detach_ai_model(id)?;
                } else if old.supports_image && !model.supports_image {
                    self.conn.execute("UPDATE ai_capability_bindings SET profile_id=NULL,model=NULL,use_default=0,updated_at=?2 WHERE profile_id=?1 AND capability='image_default'",params![id,now])?;
                    let mut skills = self.ai_editor_skills_get()?;
                    for skill in &mut skills {
                        if skill.profile_id == Some(id) && skill.show_in_image_menu {
                            skill.profile_id = None;
                            skill.enabled = false;
                            skill.updated_at = now.clone();
                        }
                    }
                    self.persist_ai_editor_skills(&skills)?;
                }
                if family != "openai_compatible" {
                    self.conn.execute("UPDATE ai_capability_bindings SET profile_id=NULL,model=NULL,use_default=0,updated_at=?2 WHERE profile_id=?1 AND capability='assistant_default'",params![id,now])?;
                }
                self.conn.execute("UPDATE ai_provider_profiles SET default_model=?1,supports_text=?2,supports_image=?3,supports_file=?4,enabled=?5,updated_at=?6 WHERE id=?7",
                    params![model.default_model.trim(),bool_to_int(model.supports_text),bool_to_int(model.supports_image),bool_to_int(model.supports_file),bool_to_int(model.enabled),now,id])?;
            }
        }
        for old in &current {
            if !seen.contains(&old.id) {
                self.remove_model(old.id)?;
            }
        }
        Ok(provider_id)
    }

    fn provider_models_for_edit(&self, provider_id: i64) -> Result<Vec<AiProfileStorage>> {
        let mut stmt = self.conn.prepare(
            "SELECT model_id FROM ai_model_providers WHERE provider_id=?1 ORDER BY model_id",
        )?;
        let ids = stmt
            .query_map([provider_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        ids.into_iter()
            .map(|id| self.ai_profile_storage(id))
            .collect()
    }

    // The single-model command is also used by local fixtures. Keep the same
    // validation, credential and binding rules as the settings editor.
    pub fn ai_profile_upsert(
        &mut self,
        input: AiProviderProfileUpsertInput,
    ) -> Result<AiProviderProfileRecord> {
        use crate::models::{AiProviderExpectedModel, AiProviderModelInput};
        let provider_id = input
            .id
            .map(|id| self.provider_id_for_model(id))
            .transpose()?;
        let current = provider_id
            .map(|id| self.provider_models_for_edit(id))
            .transpose()?
            .unwrap_or_default();
        let expected_models = Some(
            current
                .iter()
                .map(|p| AiProviderExpectedModel {
                    id: p.id,
                    updated_at: p.updated_at.clone(),
                })
                .collect(),
        );
        let mut models = current
            .into_iter()
            .filter(|p| Some(p.id) != input.id)
            .map(|p| AiProviderModelInput {
                id: Some(p.id),
                default_model: p.default_model,
                supports_text: p.supports_text,
                supports_image: p.supports_image,
                supports_file: p.supports_file,
                enabled: p.enabled,
            })
            .collect::<Vec<_>>();
        models.push(AiProviderModelInput {
            id: input.id,
            default_model: input.default_model,
            supports_text: input.supports_text,
            supports_image: input.supports_image,
            supports_file: input.supports_file,
            enabled: input.enabled,
        });
        self.conn.execute_batch("SAVEPOINT upsert_ai_model")?;
        let result = self
            .save_provider_inner(AiProviderSaveInput {
                provider_id,
                expected_models,
                name: input.name,
                provider_family: input.provider_family,
                base_url: input.base_url,
                api_key: input.api_key,
                models,
            })
            .and_then(|provider| {
                let id = match input.id {
                    Some(id) => id,
                    None => self.conn.query_row(
                        "SELECT model_id FROM ai_model_providers WHERE provider_id=?1",
                        [provider],
                        |r| r.get(0),
                    )?,
                };
                self.ai_profile_record(id)
            });
        if result.is_err() {
            self.conn.execute_batch("ROLLBACK TO upsert_ai_model")?;
        }
        self.conn.execute_batch("RELEASE upsert_ai_model")?;
        result
    }
}

impl Database {
    pub(crate) fn assistant_profiles(
        &self,
    ) -> Result<Vec<(i64, crate::ai_provider::ResolvedAiProfile)>> {
        let mut stmt=self.conn.prepare("SELECT p.id FROM ai_provider_profiles p JOIN ai_model_providers m ON m.model_id=p.id JOIN ai_providers c ON c.id=m.provider_id WHERE p.enabled=1 AND p.supports_text=1 AND c.provider_family='openai_compatible' ORDER BY p.id")?;
        let ids = stmt
            .query_map([], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut keys = std::collections::HashMap::<i64, Option<String>>::new();
        let mut result = Vec::new();
        let network = self.resolve_ai_network()?;
        for id in ids {
            let provider_id = self.provider_id_for_model(id)?;
            let key = keys
                .entry(provider_id)
                .or_insert_with(|| self.decrypt_api_key_for_profile(id).ok());
            let Some(api_key) = key.clone() else { continue };
            let p = self.ai_profile_storage(id)?;
            result.push((
                provider_id,
                crate::ai_provider::ResolvedAiProfile {
                    network: network.clone(),
                    profile_name: p.name,
                    provider_family: p.provider_family,
                    base_url: p.base_url,
                    api_key,
                    model: p.default_model,
                    supports_text: p.supports_text,
                    supports_image: p.supports_image,
                },
            ));
        }
        Ok(result)
    }
    pub(crate) fn assistant_selection(&self) -> Result<Option<(i64, String)>> {
        let binding = self.assistant_binding()?;
        let Some(id) = binding.profile_id else {
            return Ok(None);
        };
        let p = match self.ai_profile_storage(id) {
            Ok(p) => p,
            Err(e)
                if matches!(
                    e.downcast_ref::<rusqlite::Error>(),
                    Some(rusqlite::Error::QueryReturnedNoRows)
                ) =>
            {
                return Ok(None)
            }
            Err(e) => return Err(e),
        };
        if !p.enabled || !p.supports_text || p.provider_family != "openai_compatible" {
            return Ok(None);
        }
        let model = binding
            .model
            .filter(|m| !m.trim().is_empty())
            .unwrap_or(p.default_model);
        Ok(Some((self.provider_id_for_model(id)?, model)))
    }
}

#[cfg(test)]
mod voice_credential_tests {
    use super::*;

    #[test]
    fn cloud_credentials_cannot_be_deleted_or_replaced_during_upload_but_failed_replay_can_be_repaired(
    ) {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("db.sqlite"), root.path(), None).unwrap();
        db.voice_session_create(
            &RecordTarget::Workspace,
            "credential-owner",
            "credential-owner",
            "Voice",
        )
        .unwrap();
        db.voice_cloud_epoch("credential-owner", 1, 0, "wss://example", 7)
            .unwrap();
        assert!(db.ensure_voice_credential_unused(7).is_err());
        assert!(db.ensure_voice_credential_editable(7, false).is_err());
        assert!(db.ensure_voice_credential_unused(8).is_ok());
        db.voice_cloud_connected("credential-owner", 1, 1000)
            .unwrap();
        db.conn
            .execute("UPDATE voice_cloud_epochs SET finalized=1", [])
            .unwrap();
        for status in ["pending", "failed"] {
            db.conn
                .execute("UPDATE voice_cloud_gaps SET status=?1", [status])
                .unwrap();
            assert!(db.ensure_voice_credential_unused(7).is_err());
            assert!(db.ensure_voice_credential_editable(7, false).is_ok());
        }
        db.conn
            .execute("UPDATE voice_cloud_gaps SET status='running'", [])
            .unwrap();
        assert!(db.ensure_voice_credential_editable(7, false).is_err());
        db.conn
            .execute(
                "UPDATE voice_cloud_gaps SET cursor_ms=end_ms,status='ready'",
                [],
            )
            .unwrap();
        assert!(db.ensure_voice_credential_unused(7).is_ok());
    }
}
