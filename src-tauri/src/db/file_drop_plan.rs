//! Read-only, bounded previews for native folder and file drops.
use super::{
    file_drop::DropTarget, file_versions, project_directory_changes::directory_identity, Database,
};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const MAX_ENTRIES: usize = 4096;
const MAX_DEPTH: usize = 64;
const MAX_BYTES: u64 = crate::file_content::MAX_CONTENT;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DropPlan {
    pub parent_identity: String,
    pub entries: Vec<DropPlanEntry>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DropPlanEntry {
    pub source_path: String,
    pub relative_path: String,
    pub directory: bool,
    pub can_move: bool,
    pub move_proof: Option<String>,
    pub source_stamp: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
    pub problem: Option<String>,
    pub no_documents: bool,
    pub conflict: Option<DropConflict>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DropConflict {
    pub suggested_name: String,
    pub reason: String,
    pub size: Option<u64>,
    pub modified_ms: Option<u64>,
    pub update: Option<DropTarget>,
}
fn modified(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}
pub(crate) fn source_stamp(path: &Path) -> Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        bail!("不支持符号链接");
    }
    if metadata.is_dir() {
        return Ok(serde_json::to_string(
            &serde_json::json!({"directory":directory_identity(path)?}),
        )?);
    }
    if !metadata.is_file() {
        bail!("只支持普通文件与目录");
    }
    let input =
        crate::source_file_snapshot::open_regular(path).map_err(|error| anyhow!(error.message))?;
    let opened = input.metadata()?;
    let identity = file_versions::identity(&input)?;
    if crate::source_file_snapshot::FileStamp::from_metadata(&metadata)
        != crate::source_file_snapshot::FileStamp::from_metadata(&opened)
        || file_versions::path_identity(path)? != identity
    {
        bail!("源文件在核对时发生变化");
    }
    let modified = opened.modified()?.duration_since(UNIX_EPOCH)?;
    Ok(serde_json::to_string(
        &serde_json::json!({"file":identity,"size":metadata.len(),"modifiedSeconds":modified.as_secs(),"modifiedNanos":modified.subsec_nanos()}),
    )?)
}
pub(crate) fn validate_drop_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.trim().is_empty()
        || name.contains(['/', '\\', ':', '\0'])
        || matches!(name, "." | "..")
        || name.starts_with('.')
        || name.ends_with(".pm-versions")
    {
        bail!("名称包含隐藏、保留或无效路径");
    }
    Ok(())
}
pub(super) fn parent_path(db: &Database, owner: Option<i64>, relative: &str) -> Result<PathBuf> {
    if db.file_scope_archived(owner)? {
        bail!("项目已归档");
    }
    let root = db.file_scope_root(owner)?;
    if !relative.is_empty() {
        for part in relative.split('/') {
            validate_drop_name(part)?;
        }
    }
    let parent = if relative.is_empty() {
        root.clone()
    } else {
        root.join(relative)
    };
    file_versions::relative(&db.workspace_root, &parent)?;
    if relative.is_empty()
        && fs::symlink_metadata(&root).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        if owner.is_some() {
            bail!("项目根目录暂不可用，请先恢复项目位置");
        }
        // Only a missing Workspace root can be materialized. Its existing parent is checked
        // without creating any directory during preflight.
        directory_identity(root.parent().ok_or_else(|| anyhow!("根目录不可用"))?)?;
        return Ok(parent);
    }
    if super::project_directory_files::excluded_project_path(&root, &parent)? {
        bail!("目标目录已隐藏或保留");
    }
    directory_identity(&parent)?;
    Ok(parent)
}
pub(crate) fn checked_parent(
    db: &Database,
    owner: Option<i64>,
    relative: &str,
    identity: &str,
) -> Result<PathBuf> {
    let parent = parent_path(db, owner, relative)?;
    match source_stamp(&parent) {
        Ok(current) if current == identity => Ok(parent),
        Err(_)
            if identity.is_empty()
                && relative.is_empty()
                && fs::symlink_metadata(&parent)
                    .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            Ok(parent)
        }
        _ => bail!("目标目录已变化，请重新预检"),
    }
}
pub(super) fn key(name: &str) -> String {
    name.to_lowercase()
}
pub(super) fn suggestion(
    parent: &Path,
    name: &str,
    reserved: &mut HashSet<String>,
    directory: bool,
) -> Result<String> {
    let path = Path::new(name);
    let stem = if directory {
        name
    } else {
        path.file_stem().and_then(|v| v.to_str()).unwrap_or(name)
    };
    let extension = if directory {
        None
    } else {
        path.extension().and_then(|v| v.to_str())
    };
    for number in 2..=MAX_ENTRIES + 2 {
        let candidate = format!(
            "{stem} ({number}){}",
            extension.map(|e| format!(".{e}")).unwrap_or_default()
        );
        if reserved.contains(&key(&candidate)) {
            continue;
        }
        match fs::symlink_metadata(parent.join(&candidate)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                reserved.insert(key(&candidate));
                return Ok(candidate);
            }
            Ok(_) => (),
            Err(e) => return Err(e.into()),
        }
    }
    bail!("可用副本名称超过预检上限")
}
struct MoveReview {
    proof: String,
    workspace: String,
    workspace_root: PathBuf,
    binding: Option<crate::agent::models::WorkspaceBinding>,
    source: PathBuf,
    stamp: String,
}
static MOVE_REVIEWS: std::sync::OnceLock<std::sync::Mutex<std::collections::VecDeque<MoveReview>>> =
    std::sync::OnceLock::new();
fn reviews() -> &'static std::sync::Mutex<std::collections::VecDeque<MoveReview>> {
    MOVE_REVIEWS.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()))
}
pub(super) fn check_move_proof(
    db: &Database,
    binding: &crate::agent::models::WorkspaceBinding,
    source: &Path,
    stamp: &str,
    proof: &str,
) -> Result<()> {
    let reviews = reviews()
        .lock()
        .map_err(|_| anyhow!("移入预检状态不可用，请重新检查"))?;
    if !reviews.iter().any(|r| {
        r.proof == proof
            && r.source == source
            && r.stamp == stamp
            && r.workspace == binding.workspace_id
            && r.workspace_root == db.workspace_root
            && r.binding.as_ref() == Some(binding)
    }) {
        bail!("移入来源未作为独立文件核对，请重新检查");
    }
    Ok(())
}
pub(super) fn independent_move_source(db: &Database, source: &Path) -> Result<bool> {
    let metadata = fs::symlink_metadata(source)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_BYTES {
        return Ok(false);
    }
    let canonical = source.canonicalize()?;
    if canonical.starts_with(db.workspace_root.canonicalize()?) {
        return Ok(false);
    }
    #[cfg(unix)]
    if canonical != source {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        if source
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
        {
            return Ok(false);
        }
        let mut parent = source.parent();
        while let Some(path) = parent {
            if fs::symlink_metadata(path)?.file_type().is_symlink() {
                return Ok(false);
            }
            parent = path.parent();
        }
        let file =
            crate::source_file_snapshot::open_regular(source).map_err(|e| anyhow!(e.message))?;
        let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if information.nNumberOfLinks != 1 {
            return Ok(false);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Ok(false);
        }
    }
    Ok(true)
}
impl Database {
    fn drop_plan_update(
        &self,
        owner: Option<i64>,
        source: &Path,
        target: &Path,
        parent_identity: &str,
    ) -> Result<Option<DropTarget>> {
        if !crate::project_file_exclusions::is_project_document(
                source.file_name().and_then(|name| name.to_str()).unwrap_or(""),
            )
            || !super::file_drop::equivalent_extension(source, target)
            || !fs::symlink_metadata(target)
                .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink() && m.len() <= MAX_BYTES)
        {
            return Ok(None);
        }
        if file_versions::path_identity(target)? == file_versions::path_identity(source)? {
            return Ok(None);
        }
        let row: Option<(i64, i64, String)> = self.conn.query_row(
            "SELECT d.id,d.current_version_number,p.physical_identity FROM agent_visible_files d JOIN project_directory_files p ON p.document_id=d.id WHERE d.project_id IS ?1 AND d.managed_path=?2 AND ((d.storage_mode='project_directory' AND p.state='ready') OR (d.storage_mode IN ('managed_copy','managed_existing','managed_clipboard') AND p.state='unavailable' AND p.reason='Initial snapshot pending'))",
            params![owner,self.encode_path_ref(target)], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        let Some((id, version, identity)) = row else {
            return Ok(None);
        };
        if version <= 0
            || serde_json::to_string(&file_versions::path_identity(target)?)? != identity
            || self.directory_has_pending_write(id)?
        {
            return Ok(None);
        }
        if let Err(error) = self.file_working_require_recovered(id) {
            use crate::agent::errors::ErrorCode;
            if matches!(
                error.code,
                ErrorCode::RevisionConflict | ErrorCode::FileChangedUnregistered
            ) {
                return Ok(None);
            }
            return Err(anyhow!(error.message));
        }
        let trusted: Option<String> = self.conn.query_row("SELECT h.content_hash FROM document_versions v JOIN source_file_version_hashes h ON h.document_version_id=v.id WHERE v.document_id=?1 AND v.version_number=?2",params![id,version],|r|r.get(0)).optional()?;
        // A path and inode can still match after an in-place external edit.
        // The preview is read-only; prepare will repeat the CAS under lock.
        // Explicit overwrite preparation archives pending working content under
        // its own lock/CAS. Preview only validates the persisted live baseline.
        let working = self.working_state(id).map_err(|error| anyhow!(error.message))?;
        let pending = working.as_ref().filter(|state| state.pending);
        let expected_hash = pending.map(|state| state.hash.as_str()).or(trusted.as_deref());
        if pending.is_some_and(|state| file_versions::path_identity(target).ok().as_ref() != Some(&state.identity))
            || !expected_hash.is_some_and(|hash| {
                file_versions::valid_hash(hash)
                    && file_versions::checksum(target).is_ok_and(|live| live == hash)
            }) {
            return Ok(None);
        }
        Ok(Some(DropTarget::Update {
            document_id: id,
            project_id: owner,
            managed_path: target.to_string_lossy().into_owned(),
            expected_version_number: version.try_into()?,
            reviewed_location: Some(super::file_drop::ReviewedLocation {
                parent_identity: parent_identity.into(),
                file_stamp: source_stamp(target)?,
            }),
        }))
    }
    pub(crate) fn file_drop_plan(
        &self,
        owner: Option<i64>,
        parent_relative: &str,
        paths: Vec<String>,
    ) -> Result<DropPlan> {
        self.file_drop_plan_inner(None, owner, parent_relative, paths)
    }
    pub(crate) fn file_drop_plan_bound(
        &self,
        binding: &crate::agent::models::WorkspaceBinding,
        owner: Option<i64>,
        parent_relative: &str,
        paths: Vec<String>,
    ) -> Result<DropPlan> {
        if self.native_workspace_id.as_deref() != Some(binding.workspace_id.as_str()) {
            bail!("工作区已变化");
        }
        self.file_drop_plan_inner(Some(binding), owner, parent_relative, paths)
    }
    fn file_drop_plan_inner(
        &self,
        binding: Option<&crate::agent::models::WorkspaceBinding>,
        owner: Option<i64>,
        parent_relative: &str,
        paths: Vec<String>,
    ) -> Result<DropPlan> {
        let parent = parent_path(self, owner, parent_relative)?;
        let parent_identity = match source_stamp(&parent) {
            Ok(stamp) => stamp,
            Err(_)
                if parent_relative.is_empty()
                    && fs::symlink_metadata(&parent)
                        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
            {
                String::new()
            }
            Err(error) => return Err(error),
        };
        if paths.len() > MAX_ENTRIES {
            bail!("拖入项超过 4096 项，请分批操作");
        }
        let mut reserved = HashSet::new();
        let requested: HashSet<_> = paths
            .iter()
            .filter_map(|source| Path::new(source).file_name()?.to_str().map(key))
            .collect();
        // Probe only the requested destinations, respecting volume aliases
        // without walking unrelated entries in large target directories.
        for path in &paths {
            let source = Path::new(path);
            if !source.is_absolute() {
                bail!("拖入来源必须是本地绝对路径");
            }
            if let Some(name) = source.file_name().and_then(|name| name.to_str()) {
                match fs::symlink_metadata(parent.join(name)) {
                    Ok(_) => {
                        reserved.insert(key(name));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                    Err(error) => return Err(error.into()),
                }
            }
        }
        // Registered missing locations also reserve names: a new drop must not
        // steal a retained File's path merely because its bytes are absent.
        let mut statement = self
            .conn
            .prepare("SELECT managed_path FROM agent_visible_files WHERE project_id IS ?1")?;
        for stored in statement.query_map([owner], |row| row.get::<_, String>(0))? {
            let path = self.decode_path_ref(&stored?);
            if path.parent() == Some(parent.as_path()) {
                if let Some(name) = path.file_name().and_then(|value| value.to_str()) {
                    reserved.insert(key(name));
                }
            }
        }
        let existing = reserved.clone();
        // Future input basenames must be reserved before choosing any suggestions.
        reserved.extend(requested);
        let mut plan = DropPlan {
            parent_identity,
            entries: vec![],
        };
        let mut batch = HashSet::new();
        let actual_parent = if parent.exists() {
            parent.canonicalize()?
        } else {
            parent
                .parent()
                .ok_or_else(|| anyhow!("目标父目录不可用"))?
                .canonicalize()?
                .join(
                    parent
                        .file_name()
                        .ok_or_else(|| anyhow!("目标名称不可用"))?,
                )
        };
        let selected: HashSet<_> = paths.iter().map(PathBuf::from).collect();
        for input in paths {
            let first_entry = plan.entries.len();
            let source = PathBuf::from(&input);
            let name = source
                .file_name()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .to_owned();
            let directory = fs::symlink_metadata(&source)
                .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink());
            let batch_collision = !batch.insert(key(&name));
            let collision = batch_collision || existing.contains(&key(&name));
            let mut conflict = None;
            if collision && validate_drop_name(&name).is_ok() {
                let target = parent.join(&name);
                let metadata = fs::symlink_metadata(&target).ok();
                let update = if !batch_collision
                    && fs::symlink_metadata(&source)
                        .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
                {
                    self.drop_plan_update(owner, &source, &target, &plan.parent_identity)?
                } else {
                    None
                };
                conflict = Some(DropConflict {
                    suggested_name: suggestion(&parent, &name, &mut reserved, directory)?,
                    reason: if batch_collision {
                        "本批次已有同名项，可保留两份或跳过"
                    } else if directory {
                        "同名目录仅可整棵保留两份或跳过"
                    } else if update.is_some() {
                        "目标中已有同名文件，可保留两份或更新版本"
                    } else {
                        "目标同名，无法安全更新。请保留两份或跳过，核对原文件后再试"
                    }
                    .into(),
                    size: metadata.as_ref().filter(|m| m.is_file()).map(|m| m.len()),
                    modified_ms: metadata.as_ref().and_then(modified),
                    update,
                });
            }
            reserved.insert(key(&name));
            let canonical = source.canonicalize().ok();
            let recursive = directory
                && canonical
                    .as_ref()
                    .is_some_and(|root| actual_parent.starts_with(root));
            let mut stack = vec![(source, name, 0usize)];
            while let Some((path, relative, depth)) = stack.pop() {
                if plan.entries.len() >= MAX_ENTRIES {
                    bail!("展开项目超过 4096 项，请分批操作");
                }
                let metadata = fs::symlink_metadata(&path);
                let mut problem = None;
                let mut no_documents = false;
                let mut directory = false;
                let mut size = 0;
                let mut modified_ms = None;
                match &metadata {
                    Ok(m) => {
                        directory = m.is_dir() && !m.file_type().is_symlink();
                        size = if directory { 0 } else { m.len() };
                        modified_ms = modified(m);
                        if m.file_type().is_symlink() {
                            problem = Some("不支持符号链接".into());
                        } else if !directory && !m.is_file() {
                            problem = Some("不支持此文件类型".into());
                        } else if super::project_directory_files::hidden_metadata(m)
                            || relative
                                .split('/')
                                .any(|part| validate_drop_name(part).is_err())
                        {
                            problem = Some("隐藏、保留或无效名称不可导入".into());
                        } else if !directory
                            && crate::project_file_exclusions::is_temporary_file_name(
                                path.file_name().and_then(|v| v.to_str()).unwrap_or(""),
                            )
                        {
                            problem = Some("临时文件不可导入".into());
                        } else if !directory
                            && !crate::project_file_exclusions::is_project_document(
                                path.file_name().and_then(|v| v.to_str()).unwrap_or(""),
                            )
                        {
                            no_documents = true;
                            problem = Some("不支持此文档格式".into());
                        } else if size > MAX_BYTES {
                            problem = Some("文件超过 100 MiB 上限".into());
                        } else if canonical.as_ref().is_some_and(|root| {
                            path.canonicalize()
                                .map_or(true, |actual| !actual.starts_with(root))
                        }) {
                            problem = Some("源目录已变化或项目越出原始范围".into());
                        } else if recursive {
                            problem = Some("目标位于源目录内，不能循环导入".into());
                        } else if depth >= MAX_DEPTH {
                            problem = Some("目录层级超过 64 层上限".into());
                        }
                    }
                    Err(_) => problem = Some("无法读取源项目".into()),
                }
                let stamp = if problem.is_none() {
                    match source_stamp(&path) {
                        Ok(value) => value,
                        Err(_) => {
                            problem = Some("无法核对源项目身份".into());
                            String::new()
                        }
                    }
                } else {
                    String::new()
                };
                if problem.is_none() && directory {
                    match fs::read_dir(&path).and_then(|entries| {
                        entries
                            .take(MAX_ENTRIES + 1)
                            .collect::<std::io::Result<Vec<_>>>()
                    }) {
                        Ok(mut children) => {
                            if children.len() + stack.len() + plan.entries.len() >= MAX_ENTRIES {
                                problem = Some("目录项目超过 4096 项上限，请分批操作".into());
                            } else {
                                children.sort_by_key(|entry| entry.file_name());
                                for child in children.into_iter().rev() {
                                    let child_name = child.file_name();
                                    if let Some(name) = child_name.to_str() {
                                        stack.push((
                                            child.path(),
                                            format!("{relative}/{name}"),
                                            depth + 1,
                                        ));
                                    } else {
                                        problem = Some("目录包含非 UTF-8 名称".into());
                                    }
                                }
                            }
                        }
                        Err(_) => problem = Some("无法读取源目录".into()),
                    }
                }
                let can_move = binding.is_some()
                    && depth == 0
                    && !directory
                    && problem.is_none()
                    && !path
                        .ancestors()
                        .skip(1)
                        .any(|parent| selected.contains(parent))
                    && independent_move_source(self, &path)?;
                let move_proof = if can_move {
                    let proof = file_versions::token();
                    let mut reviews = reviews()
                        .lock()
                        .map_err(|_| anyhow!("移入预检状态不可用"))?;
                    while reviews.len() >= 8192 {
                        reviews.pop_front();
                    }
                    reviews.push_back(MoveReview {
                        proof: proof.clone(),
                        workspace: self.native_workspace_id.clone().unwrap_or_default(),
                        workspace_root: self.workspace_root.clone(),
                        binding: binding.cloned(),
                        source: path.clone(),
                        stamp: stamp.clone(),
                    });
                    Some(proof)
                } else {
                    None
                };
                plan.entries.push(DropPlanEntry {
                    source_path: path.to_string_lossy().into_owned(),
                    relative_path: relative,
                    directory,
                    can_move,
                    move_proof,
                    source_stamp: stamp,
                    size,
                    modified_ms,
                    problem,
                    no_documents,
                    conflict: if depth == 0 { conflict.take() } else { None },
                });
            }
            // A directory is useful only when at least one descendant can be imported.
            // Keep skipped entries in the preview so users can see what remains at source.
            let mut document_parents = HashSet::new();
            for entry in plan.entries[first_entry..].iter().filter(|entry| !entry.directory && entry.problem.is_none()) {
                let mut relative = entry.relative_path.as_str();
                while let Some((parent, _)) = relative.rsplit_once('/') {
                    document_parents.insert(parent.to_owned());
                    relative = parent;
                }
            }
            for entry in &mut plan.entries[first_entry..] {
                if entry.directory && entry.problem.is_none() && !document_parents.contains(&entry.relative_path) {
                    entry.no_documents = true;
                    entry.problem = Some("目录内没有可导入的文档".into());
                    entry.source_stamp.clear();
                }
            }
        }
        Ok(plan)
    }
}
#[cfg(test)]
#[path = "file_drop_plan_tests.rs"]
mod tests;
