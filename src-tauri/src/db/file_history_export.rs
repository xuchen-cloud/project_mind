//! Export a verified, explicitly selected File Version without changing native history.
use super::{file_versions as files, project_directory_changes::directory_identity, Database};
use crate::agent::{
    access::RequestContext,
    errors::{AgentError, AgentResult, ErrorCode},
    models::{ObjectKind, ObjectRef, WorkspaceBinding},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileHistoryExport {
    pub object: ObjectRef,
    pub version_id: String,
    pub version_number: u32,
    pub expected_content_hash: String,
    pub destination: String,
}
fn io(error: impl std::fmt::Display) -> AgentError {
    AgentError::new(
        ErrorCode::IoFailed,
        format!("无法导出所选文件版本：{error}"),
    )
}
fn changed() -> AgentError {
    AgentError::new(
        ErrorCode::SourceChanged,
        "所选归档或版本登记已变化，请重新选择",
    )
}

impl Database {
    fn history_export_authorize(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        object: &ObjectRef,
    ) -> AgentResult<()> {
        self.file_flow_gui(request, binding)?;
        let resolved = self.source_read_historical_file(request, binding, object)?;
        if &resolved != object {
            return Err(AgentError::new(
                ErrorCode::ScopeDenied,
                "文件归属发生变化，请重新打开版本历史",
            ));
        }
        super::agent_file_undo::require_file_visible(&self.conn, object.id.parse().map_err(io)?)?;
        Ok(())
    }
    pub(crate) fn file_history_export(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        input: &FileHistoryExport,
    ) -> AgentResult<String> {
        input.object.key()?;
        if input.object.kind != ObjectKind::File
            || !crate::file_version_restore::valid_version_id(&input.version_id)
            || input.version_number == 0
            || !files::valid_hash(&input.expected_content_hash)
        {
            return Err(AgentError::new(
                ErrorCode::InvalidArgument,
                "请选择有效的固定文件版本",
            ));
        }
        self.history_export_authorize(request, binding, &input.object)?;
        let owner = super::file_scope::owner(&input.object.scope);
        let id: i64 = input.object.id.parse().map_err(io)?;
        let _project = self.file_project_lock(owner, false).map_err(io)?;
        let _file = self.file_version_lock(id).map_err(io)?;
        self.history_export_authorize(request, binding, &input.object)?;
        let version_id: i64 = input.version_id.parse().map_err(io)?;
        let version = self.history_export_version(id, version_id, input)?;
        let source = self.decode_path_ref(&version);
        files::relative(&self.workspace_root, &source).map_err(io)?;
        let destination = Path::new(&input.destination);
        if !destination.is_absolute()
            || destination
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err(AgentError::new(
                ErrorCode::InvalidArgument,
                "导出位置必须是工作区外的完整文件路径",
            ));
        }
        let name = destination
            .file_name()
            .ok_or_else(|| AgentError::new(ErrorCode::InvalidArgument, "请选择导出文件名"))?;
        let parent = destination
            .parent()
            .ok_or_else(|| AgentError::new(ErrorCode::InvalidArgument, "请选择导出目录"))?
            .canonicalize()
            .map_err(io)?;
        let workspace = self.workspace_root.canonicalize().map_err(io)?;
        let directory = ExportDirectory::new(parent).map_err(io)?;
        directory.validate(&workspace).map_err(io)?;
        let output = directory.path.join(name);
        let output_string = output
            .to_str()
            .ok_or_else(|| AgentError::new(ErrorCode::InvalidArgument, "导出位置不是有效文本路径"))?
            .to_owned();
        match fs::symlink_metadata(&output) {
            Ok(_) => {
                return Err(AgentError::new(
                    ErrorCode::RevisionConflict,
                    "导出位置已存在文件，请重新选择；不会覆盖原文件",
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(io(e)),
        }
        let temporary_name = format!(".pm-history-export-{}", files::token());
        let mut temporary = directory.create(&temporary_name).map_err(io)?;
        let temporary_identity = files::identity(&temporary).map_err(io)?;
        let result = (|| -> AgentResult<String> {
            copy_archive(&source, &mut temporary, &input.expected_content_hash)?;
            temporary.sync_all().map_err(io)?;
            let fence = self
                .file_commit_fence
                .as_ref()
                .ok_or_else(|| AgentError::new(ErrorCode::WorkspaceChanged, "当前工作区已关闭"))?;
            let _permit = fence.enter()?;
            self.history_export_authorize(request, binding, &input.object)?;
            if self.history_export_version(id, version_id, input)? != version {
                return Err(changed());
            }
            directory.validate(&workspace).map_err(io)?;
            let staged = directory.path.join(&temporary_name);
            if files::path_identity(&staged).map_err(io)? != temporary_identity
                || files::checksum(&staged).map_err(io)? != input.expected_content_hash
            {
                return Err(changed());
            }
            directory.publish(&temporary_name, name).map_err(|e| {
                if e.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::AlreadyExists)
                {
                    AgentError::new(
                        ErrorCode::RevisionConflict,
                        "导出位置已被占用，请重新选择；不会覆盖原文件",
                    )
                } else {
                    io(e)
                }
            })?;
            directory.sync().map_err(|e| {
                io(format!(
                    "副本已写到 {output_string}，目录同步失败，请核对文件。{e}"
                ))
            })?;
            Ok(output_string)
        })();
        if result.is_err() {
            if let Err(cleanup) = directory.remove_temporary(&temporary_name, &temporary_identity) {
                return Err(io(format!(
                    "{}；临时副本保留在 {}：{cleanup}",
                    result.as_ref().err().unwrap().message,
                    directory.path.join(&temporary_name).display()
                )));
            }
        }
        result
    }
    fn history_export_version(
        &self,
        document: i64,
        version: i64,
        input: &FileHistoryExport,
    ) -> AgentResult<String> {
        let row:Option<(i64,String,Option<String>,i64)>=self.conn.query_row("SELECT v.version_number,v.managed_path,h.content_hash,d.current_version_number FROM document_versions v JOIN documents d ON d.id=v.document_id LEFT JOIN source_file_version_hashes h ON h.document_version_id=v.id WHERE v.id=?1 AND v.document_id=?2",params![version,document],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(io)?;
        let (number, path, hash, head) = row.ok_or_else(|| {
            AgentError::new(ErrorCode::NotFound, "所选归档不属于此文件或已不可用")
        })?;
        if number != i64::from(input.version_number)
            || number > head
            || hash.as_deref() != Some(input.expected_content_hash.as_str())
        {
            return Err(changed());
        }
        Ok(path)
    }
}
fn copy_archive(source: &Path, output: &mut File, expected: &str) -> AgentResult<()> {
    files::regular(source).map_err(io)?;
    let mut input = crate::source_file_snapshot::open_regular(source)?;
    let before =
        crate::source_file_snapshot::FileStamp::from_metadata(&input.metadata().map_err(io)?);
    let identity = files::identity(&input).map_err(io)?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 65536];
    let mut total = 0_u64;
    loop {
        let count = input.read(&mut buffer).map_err(io)?;
        if count == 0 {
            break;
        }
        total = total
            .checked_add(count as u64)
            .ok_or_else(|| AgentError::new(ErrorCode::BudgetExceeded, "所选归档超出导出上限"))?;
        if total > crate::file_content::MAX_CONTENT {
            return Err(AgentError::new(
                ErrorCode::BudgetExceeded,
                "所选归档超过 100 MiB 导出上限",
            ));
        }
        output.write_all(&buffer[..count]).map_err(io)?;
        hash.update(&buffer[..count]);
    }
    if before
        != crate::source_file_snapshot::FileStamp::from_metadata(&input.metadata().map_err(io)?)
        || before
            != crate::source_file_snapshot::FileStamp::from_metadata(
                &fs::symlink_metadata(source).map_err(io)?,
            )
        || files::path_identity(source).map_err(io)? != identity
        || format!("sha256:{:x}", hash.finalize()) != expected
    {
        return Err(changed());
    }
    Ok(())
}
struct ExportDirectory {
    path: PathBuf,
    identity: files::FileIdentity,
    #[cfg(unix)]
    handle: File,
}
impl ExportDirectory {
    fn new(path: PathBuf) -> anyhow::Result<Self> {
        let identity = directory_identity(&path)?;
        #[cfg(unix)]
        let handle = File::open(&path)?;
        #[cfg(unix)]
        if files::identity(&handle)? != identity {
            anyhow::bail!("导出目录在打开时发生变化");
        }
        Ok(Self {
            path,
            identity,
            #[cfg(unix)]
            handle,
        })
    }
    fn validate(&self, workspace: &Path) -> anyhow::Result<()> {
        if self.path.canonicalize()? != self.path
            || self.path.starts_with(workspace)
            || directory_identity(&self.path)? != self.identity
        {
            anyhow::bail!("导出目录已变化或位于工作区内，请重新选择");
        }
        Ok(())
    }
    fn create(&self, name: &str) -> anyhow::Result<File> {
        #[cfg(unix)]
        {
            Ok(rustix::fs::openat(
                &self.handle,
                name,
                rustix::fs::OFlags::WRONLY
                    | rustix::fs::OFlags::CREATE
                    | rustix::fs::OFlags::EXCL
                    | rustix::fs::OFlags::NOFOLLOW,
                rustix::fs::Mode::from_raw_mode(0o600),
            )?
            .into())
        }
        #[cfg(not(unix))]
        {
            Ok(fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(self.path.join(name))?)
        }
    }
    fn publish(&self, temporary: &str, name: &std::ffi::OsStr) -> anyhow::Result<()> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            rustix::fs::renameat_with(
                &self.handle,
                temporary,
                &self.handle,
                name,
                rustix::fs::RenameFlags::NOREPLACE,
            )?;
            Ok(())
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            files::move_exclusive(&self.path.join(temporary), &self.path.join(name))
        }
    }
    fn sync(&self) -> anyhow::Result<()> {
        #[cfg(unix)]
        {
            self.handle.sync_all()?;
            Ok(())
        }
        #[cfg(not(unix))]
        {
            files::sync_directory(&self.path)
        }
    }
    fn remove_temporary(&self, name: &str, identity: &files::FileIdentity) -> anyhow::Result<()> {
        #[cfg(unix)]
        {
            let file = match rustix::fs::openat(
                &self.handle,
                name,
                rustix::fs::OFlags::RDONLY | rustix::fs::OFlags::NOFOLLOW,
                rustix::fs::Mode::empty(),
            ) {
                Ok(file) => File::from(file),
                Err(e) if e == rustix::io::Errno::NOENT => return Ok(()),
                Err(e) => return Err(e.into()),
            };
            if files::identity(&file)? != *identity {
                anyhow::bail!("临时副本身份已变化，未删除");
            }
            rustix::fs::unlinkat(&self.handle, name, rustix::fs::AtFlags::empty())?;
        }
        #[cfg(not(unix))]
        {
            let path = self.path.join(name);
            if fs::symlink_metadata(&path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            {
                return Ok(());
            }
            if files::path_identity(&path)? != *identity {
                anyhow::bail!("临时副本身份已变化，未删除");
            }
            fs::remove_file(path)?;
        }
        self.sync()
    }
}
#[cfg(test)]
#[path = "file_history_export_tests.rs"]
mod tests;
