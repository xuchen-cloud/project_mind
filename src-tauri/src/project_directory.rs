//! Read-only access to the current DB project's physical directory.
#[cfg(test)]
use crate::agent::models::Scope;
use crate::{
    agent::models::WorkspaceBinding,
    source_file_snapshot::{open_regular, FileStamp},
    source_service::BoundSourceStore,
    AppState,
};
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use tauri::{Manager, State, Webview};

const TEXT_LIMIT: usize = 2 * 1024 * 1024;
const IMAGE_LIMIT: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DirectoryEntry {
    name: String,
    relative_path: String,
    kind: &'static str,
    bytes: u64,
}

/// Identity includes the open generation and authoritative physical root. A
/// numeric Project id cannot share a listing with another Workspace or root.
#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub(crate) struct DirectoryScope {
    workspace: String,
    generation: String,
    project: Option<i64>,
    root: PathBuf,
}
impl DirectoryScope {
    pub(crate) fn new(binding: &WorkspaceBinding, project: Option<i64>, root: &Path) -> Self {
        Self {
            workspace: binding.workspace_id.clone(),
            generation: binding.generation.clone(),
            project,
            root: root.to_owned(),
        }
    }
}
enum DirectoryContents {
    Membership(bool),
    Listing(Vec<DirectoryEntry>),
}
struct CachedDirectory {
    stamp: FileStamp,
    contents: DirectoryContents,
}
#[derive(Default)]
struct ScopeListings {
    watched: bool,
    revision: u64,
    branches: BTreeMap<String, CachedDirectory>,
}
impl ScopeListings {
    // An event changes the membership of its ancestors. Only the event path
    // itself can retire a subtree, never an ancestor added for UI refresh.
    fn invalidate_path(&mut self, path: &str) {
        self.branches.remove("");
        for (end, _) in path.match_indices('/') {
            self.branches.remove(&path[..end]);
        }
        self.branches.remove(path);
        // Search by prefix so even a root file write does not walk the cache.
        let prefix = format!("{path}/");
        let descendants: Vec<_> = self
            .branches
            .range(prefix.clone()..)
            .take_while(|(key, _)| key.starts_with(&prefix))
            .map(|(key, _)| key.clone())
            .collect();
        for key in descendants {
            self.branches.remove(&key);
        }
    }
}
#[derive(Default)]
struct DirectoryCache(Mutex<HashMap<DirectoryScope, ScopeListings>>);
impl DirectoryCache {
    fn watch(&self, key: &DirectoryScope) {
        let mut scopes = self.0.lock().unwrap();
        let scope = scopes.entry(key.clone()).or_default();
        // Anything changed during a lost subscription must be read on use.
        scope.revision += 1;
        scope.branches.clear();
        scope.watched = true;
    }
    fn invalidate(&self, key: &DirectoryScope, paths: Option<&HashSet<String>>, lost_watch: bool) {
        let mut scopes = self.0.lock().unwrap();
        let Some(scope) = scopes.get_mut(key) else {
            return;
        };
        scope.revision += 1;
        if lost_watch {
            scope.watched = false;
        }
        if let Some(paths) = paths {
            for path in paths {
                scope.invalidate_path(path);
            }
        } else {
            scope.branches.clear();
        }
    }
    fn list(&self, key: &DirectoryScope, relative: &str) -> Result<Vec<DirectoryEntry>> {
        let resolved = resolve(&key.root, relative)?;
        let stamp = FileStamp::from_metadata(&fs::metadata(&resolved.canonical)?);
        let revision = {
            let scopes = self.0.lock().unwrap();
            scopes.get(key).filter(|s| s.watched).map(|s| s.revision)
        };
        let mut read = DirectoryRead {
            cache: self,
            key,
            revision,
            updates: Vec::new(),
        };
        if let Some(entries) = read.cached(relative, &stamp, |contents| match contents {
            DirectoryContents::Listing(entries) => Some(entries.clone()),
            DirectoryContents::Membership(_) => None,
        }) {
            resolved.verify()?;
            return Ok(entries);
        }
        let (entries, complete) = read.list(&resolved, relative)?;
        let after = FileStamp::from_metadata(&fs::metadata(&resolved.canonical)?);
        resolved.verify()?;
        // Publish the listing and its membership proofs together. An event
        // during I/O must survive the older read's completion.
        if stamp == after {
            let mut scopes = self.0.lock().unwrap();
            if let Some(scope) = scopes
                .get_mut(key)
                .filter(|s| s.watched && Some(s.revision) == revision)
            {
                for (path, branch) in read.updates {
                    scope.branches.insert(path, branch);
                }
                if complete {
                    scope.branches.insert(
                        relative.to_owned(),
                        CachedDirectory {
                            stamp,
                            contents: DirectoryContents::Listing(entries.clone()),
                        },
                    );
                }
            }
        }
        Ok(entries)
    }
}

struct DirectoryRead<'a> {
    cache: &'a DirectoryCache,
    key: &'a DirectoryScope,
    revision: Option<u64>,
    updates: Vec<(String, CachedDirectory)>,
}
impl DirectoryRead<'_> {
    fn cached<T>(
        &self,
        path: &str,
        stamp: &FileStamp,
        select: impl FnOnce(&DirectoryContents) -> Option<T>,
    ) -> Option<T> {
        let revision = self.revision?;
        let scopes = self.cache.0.lock().unwrap();
        let scope = scopes.get(self.key)?;
        let branch = scope.branches.get(path)?;
        if scope.revision != revision || branch.stamp != *stamp {
            return None;
        }
        select(&branch.contents)
    }
}
fn directory_cache() -> &'static DirectoryCache {
    static CACHE: OnceLock<DirectoryCache> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
pub(crate) fn watch_scope(key: &DirectoryScope) {
    directory_cache().watch(key);
}
pub(crate) fn forget_scope(key: &DirectoryScope) {
    directory_cache().0.lock().unwrap().remove(key);
}
pub(crate) fn invalidate_scope(
    key: &DirectoryScope,
    paths: Option<&HashSet<String>>,
    lost_watch: bool,
) {
    directory_cache().invalidate(key, paths, lost_watch);
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum DirectoryPreview {
    Text {
        text: String,
        bytes: u64,
    },
    Image {
        mime: String,
        base64: String,
        bytes: u64,
    },
    Open {
        reason: &'static str,
        bytes: u64,
    },
}

#[derive(Debug)]
struct ResolvedPath {
    root: PathBuf,
    requested: PathBuf,
    canonical: PathBuf,
}

fn resolve(root: &Path, relative: &str) -> Result<ResolvedPath> {
    // The IPC path format is slash-separated on every platform. Reject Windows
    // drive/UNC syntax on Unix too, rather than treating it as a filename.
    if relative.contains('\\')
        || relative.contains(':')
        || relative.contains('\0')
        || Path::new(relative)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        bail!("路径必须是项目目录内的相对路径，不能包含 .. 或绝对路径");
    }
    if relative
        .split('/')
        .any(crate::db::project_directory_files::excluded_component)
    {
        bail!("隐藏文件、隐藏目录和临时文件不属于项目业务文件");
    }
    if fs::symlink_metadata(root)
        .with_context(|| format!("无法访问项目目录：{}", root.display()))?
        .file_type()
        .is_symlink()
    {
        bail!("项目目录不能是符号链接");
    }
    let root = root
        .canonicalize()
        .with_context(|| format!("无法访问项目目录：{}", root.display()))?;
    if !root.is_dir() {
        bail!("项目根路径不是目录：{}", root.display());
    }
    let requested = root.join(relative);
    if crate::db::project_directory_files::excluded_project_path(&root, &requested)? {
        bail!("隐藏文件、隐藏目录和临时文件不属于项目业务文件");
    }
    crate::db::file_versions::relative(&root, &requested).or_else(|error| {
        if relative.is_empty() {
            Ok(String::new())
        } else {
            Err(error)
        }
    })?;
    let canonical = requested
        .canonicalize()
        .with_context(|| format!("无法访问项目路径：{relative}"))?;
    if !canonical.starts_with(&root) {
        bail!("路径或符号链接指向项目目录之外");
    }
    Ok(ResolvedPath {
        root,
        requested,
        canonical,
    })
}

impl ResolvedPath {
    // Recheck after external filesystem I/O, before returning bytes or handing a
    // path to the opener. This also detects a parent symlink swapped during I/O.
    fn verify(&self) -> Result<()> {
        if self.root.canonicalize()? != self.root
            || self.requested.canonicalize()? != self.canonical
        {
            bail!("项目路径在读取期间发生变化，请刷新后重试");
        }
        Ok(())
    }
}

#[cfg(test)]
thread_local! {
    static DIRECTORY_READS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
fn take_directory_reads() -> Vec<String> {
    DIRECTORY_READS.take()
}

fn read_directory(resolved: &ResolvedPath, _relative: &str) -> Result<fs::ReadDir> {
    #[cfg(test)]
    DIRECTORY_READS.with(|reads| reads.borrow_mut().push(_relative.to_owned()));
    fs::read_dir(&resolved.canonical).context("无法读取项目目录")
}

// Both membership probes and expanded listings use the same document filter
// and revalidate the resolved path after filesystem I/O.
struct DirectoryChild {
    name: String,
    relative_path: String,
    path: ResolvedPath,
    metadata: fs::Metadata,
}

fn directory_child(
    root: &Path,
    relative: &str,
    entry: fs::DirEntry,
) -> Result<Option<DirectoryChild>> {
    let kind = entry.file_type()?;
    if !kind.is_dir() && !kind.is_file() {
        return Ok(None);
    }
    let name = entry
        .file_name()
        .into_string()
        .map_err(|_| anyhow::anyhow!("项目目录包含无法显示的非 UTF-8 文件名"))?;
    if crate::db::project_directory_files::excluded_component(&name)
        || (kind.is_file() && !crate::project_file_exclusions::is_project_document(&name))
        || crate::db::project_directory_files::hidden_metadata(&entry.metadata()?)
    {
        return Ok(None);
    }
    let relative_path = if relative.is_empty() {
        name.clone()
    } else {
        format!("{relative}/{name}")
    };
    let path = resolve(root, &relative_path)?;
    let metadata = fs::metadata(&path.canonical)?;
    if kind.is_file() != metadata.is_file() || kind.is_dir() != metadata.is_dir() {
        bail!("目录子项在读取期间发生变化，请刷新后重试");
    }
    Ok(Some(DirectoryChild {
        name,
        relative_path,
        path,
        metadata,
    }))
}

impl DirectoryRead<'_> {
    /// A positive result short-circuits the search. Only completed subtrees
    /// and ancestors of the first document acquire a membership result.
    fn contains_project_document(&mut self, relative: &str, stamp: FileStamp) -> Result<bool> {
        enum Visit {
            Check(String, FileStamp),
            Finish(String, FileStamp),
        }
        let mut pending = vec![Visit::Check(relative.to_owned(), stamp)];
        let mut found = false;
        while let Some(visit) = pending.pop() {
            let (relative, stamp) = match visit {
                Visit::Finish(path, stamp) => {
                    if self.revision.is_some() {
                        self.updates.push((
                            path,
                            CachedDirectory {
                                stamp,
                                contents: DirectoryContents::Membership(found),
                            },
                        ));
                    }
                    continue;
                }
                Visit::Check(..) if found => continue,
                Visit::Check(path, stamp) => (path, stamp),
            };
            if let Some(present) = self.cached(&relative, &stamp, |contents| {
                Some(match contents {
                    DirectoryContents::Listing(entries) => !entries.is_empty(),
                    DirectoryContents::Membership(present) => *present,
                })
            }) {
                found = present;
                continue;
            }
            let resolved = resolve(&self.key.root, &relative)?;
            pending.push(Visit::Finish(relative.clone(), stamp));
            for entry in read_directory(&resolved, &relative)? {
                let Some(child) = directory_child(&resolved.root, &relative, entry?)? else {
                    continue;
                };
                child.path.verify()?;
                if child.metadata.is_file() {
                    found = true;
                    break;
                }
                pending.push(Visit::Check(
                    child.relative_path,
                    FileStamp::from_metadata(&child.metadata),
                ));
            }
            resolved.verify()?;
        }
        Ok(found)
    }

    fn list(
        &mut self,
        resolved: &ResolvedPath,
        relative: &str,
    ) -> Result<(Vec<DirectoryEntry>, bool)> {
        let mut entries = Vec::new();
        let mut complete = true;
        for entry in read_directory(resolved, relative)? {
            let Some(child) = directory_child(&resolved.root, relative, entry?)? else {
                continue;
            };
            let is_dir = child.metadata.is_dir();
            let visible = !is_dir
                || self
                    .contains_project_document(
                        &child.relative_path,
                        FileStamp::from_metadata(&child.metadata),
                    )
                    .unwrap_or_else(|_| {
                        // An unreadable branch stays navigable so opening it reports
                        // the error. Cache only the successfully verified siblings.
                        complete = false;
                        true
                    });
            child.path.verify()?;
            if visible {
                entries.push(DirectoryEntry {
                    name: child.name,
                    relative_path: child.relative_path,
                    kind: if is_dir { "directory" } else { "file" },
                    bytes: if is_dir { 0 } else { child.metadata.len() },
                });
            }
        }
        entries.sort_by(|a, b| {
            (a.kind != "directory")
                .cmp(&(b.kind != "directory"))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok((entries, complete))
    }
}

fn preview(root: &Path, relative: &str) -> Result<DirectoryPreview> {
    let resolved = resolve(root, relative)?;
    let before = fs::symlink_metadata(&resolved.canonical)?;
    if !before.is_file() {
        bail!("只能预览普通文件");
    }
    let expected = FileStamp::from_metadata(&before);
    let mut file = open_regular(&resolved.canonical)
        .map_err(|error| anyhow::anyhow!("无法安全打开项目文件：{error:?}"))?;
    let opened = file.metadata()?;
    if !opened.is_file() || FileStamp::from_metadata(&opened) != expected {
        bail!("文件在打开期间发生变化，请刷新后重试");
    }
    let mime = mime_guess::from_path(&resolved.canonical)
        .first_raw()
        .unwrap_or("application/octet-stream");
    let raster = matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    );
    let limit = if raster { IMAGE_LIMIT } else { TEXT_LIMIT };
    if opened.len() > limit as u64 {
        resolved.verify()?;
        return Ok(DirectoryPreview::Open {
            reason: "tooLarge",
            bytes: opened.len(),
        });
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    resolved.verify()?;
    if FileStamp::from_metadata(&file.metadata()?) != expected
        || FileStamp::from_metadata(&fs::symlink_metadata(&resolved.canonical)?) != expected
    {
        bail!("文件在读取期间发生变化，请刷新后重试");
    }
    if bytes.len() > limit {
        return Ok(DirectoryPreview::Open {
            reason: "tooLarge",
            bytes: bytes.len() as u64,
        });
    }
    let length = bytes.len() as u64;
    if raster {
        let detected = match image::guess_format(&bytes) {
            Ok(image::ImageFormat::Png) => Some("image/png"),
            Ok(image::ImageFormat::Jpeg) => Some("image/jpeg"),
            Ok(image::ImageFormat::Gif) => Some("image/gif"),
            Ok(image::ImageFormat::WebP) => Some("image/webp"),
            _ => None,
        };
        if let Some(mime) = detected {
            return Ok(DirectoryPreview::Image {
                mime: mime.into(),
                base64: STANDARD.encode(bytes),
                bytes: length,
            });
        }
        return Ok(DirectoryPreview::Open {
            reason: "binary",
            bytes: length,
        });
    }
    // SVG is ordinary text; the frontend never embeds it as an image or HTML.
    match String::from_utf8(bytes) {
        Ok(text)
            if !text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) =>
        {
            Ok(DirectoryPreview::Text {
                text,
                bytes: length,
            })
        }
        _ => Ok(DirectoryPreview::Open {
            reason: "binary",
            bytes: length,
        }),
    }
}

pub(crate) fn authorize_identity(
    label: &str,
    window_label: &str,
    project_id: Option<i64>,
    local_origin: bool,
) -> Result<(), String> {
    if project_id.is_some_and(|id| id <= 0)
        || (label != "main" && project_id.map(|id| format!("project-{id}")).as_deref() != Some(label))
        || window_label != label
        || !local_origin
    {
        return Err("此窗口不能访问该项目目录".into());
    }
    Ok(())
}

pub(crate) fn authorize_caller(caller: &Webview, project_id: impl Into<Option<i64>>) -> Result<(), String> {
    let url = caller.url().map_err(|_| "无法验证目录浏览调用窗口")?;
    let local_origin = if cfg!(dev) {
        caller
            .app_handle()
            .config()
            .build
            .dev_url
            .as_ref()
            .is_some_and(|dev| dev.origin() == url.origin())
    } else {
        (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (matches!(url.scheme(), "http" | "https")
                && url.host_str() == Some("tauri.localhost"))
    };
    authorize_identity(
        caller.label(),
        caller.window().label(),
        project_id.into(),
        local_origin,
    )
}

/// Authorization stays on the caller thread; native directory I/O and SQLite
/// run on the blocking pool. Do not pin the Workspace DB lock while listing.
async fn directory_task<T: Send + 'static>(
    caller: Webview,
    project_id: Option<i64>,
    task: impl FnOnce(&DirectoryScope) -> Result<T> + Send + 'static,
) -> Result<T, String> {
    authorize_caller(&caller, project_id)?;
    let app = caller.app_handle().clone();
    let expected_binding = app.state::<AppState>().current_workspace()
        .map_err(|error| error.to_string())?.agent_binding.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let key = BoundSourceStore::with_current(&*state, |binding, db| {
            if binding != &expected_binding {
                return Err(crate::agent::errors::AgentError::new(
                    crate::agent::errors::ErrorCode::WorkspaceChanged,
                    "Workspace changed before reading the directory",
                ));
            }
            let root = db.ensure_file_scope_root(project_id).map_err(|error| {
                crate::agent::errors::AgentError::new(
                    crate::agent::errors::ErrorCode::IoFailed,
                    format!("{error:#}"),
                )
            })?;
            crate::project_file_maintenance::activate(binding, project_id);
            Ok(DirectoryScope::new(binding, project_id, &root))
        })
        .map_err(|error| error.message)?;
        let result = task(&key).map_err(|error| format!("{error:#}"))?;
        BoundSourceStore::with_current(&*state, |binding, db| {
            let root = db.ensure_file_scope_root(project_id).map_err(|error| {
                crate::agent::errors::AgentError::new(
                    crate::agent::errors::ErrorCode::IoFailed,
                    format!("{error:#}"),
                )
            })?;
            if DirectoryScope::new(binding, project_id, &root) != key {
                return Err(crate::agent::errors::AgentError::new(
                    crate::agent::errors::ErrorCode::IoFailed,
                    "Workspace or Project changed while reading the directory",
                ));
            }
            Ok(())
        })
        .map_err(|error| error.message)?;
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn project_directory_list(
    caller: Webview,
    project_id: Option<i64>,
    relative_path: Option<String>,
) -> Result<Vec<DirectoryEntry>, String> {
    directory_task(caller, project_id, move |key| {
        directory_cache().list(key, relative_path.as_deref().unwrap_or(""))
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_directory_preview(
    caller: Webview,
    project_id: Option<i64>,
    relative_path: String,
) -> Result<DirectoryPreview, String> {
    directory_task(caller, project_id, move |key| {
        preview(&key.root, &relative_path)
    })
    .await
}

/// Resolve an assistant link using the authoritative project directory.
fn reference_relative(root: &Path, reference: &str) -> Result<String> {
    if !Path::new(reference).is_absolute() {
        let resolved = resolve(root, reference)?;
        resolved.verify()?;
        return Ok(reference.to_owned());
    }
    let root = root.canonicalize()?;
    let path = Path::new(reference);
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        bail!("文件引用不能包含 ..");
    }
    let target = path.canonicalize()?;
    let relative = target
        .strip_prefix(&root)
        .context("文件引用位于当前项目目录之外")?;
    let relative = relative
        .to_str()
        .context("文件路径不能显示为 UTF-8")?
        .replace('\\', "/");
    let resolved = resolve(&root, &relative)?;
    resolved.verify()?;
    Ok(relative)
}

#[tauri::command]
pub(crate) async fn project_directory_resolve_reference(
    caller: Webview,
    project_id: Option<i64>,
    reference: String,
) -> Result<String, String> {
    directory_task(caller, project_id, move |key| {
        reference_relative(&key.root, &reference)
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_directory_open(
    caller: Webview,
    project_id: Option<i64>,
    relative_path: String,
) -> Result<(), String> {
    directory_task(caller, project_id, move |key| {
        let resolved = resolve(&key.root, &relative_path)?;
        resolved.verify()?;
        crate::open_path_with_system_app(&resolved.canonical)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn cached_scope(root: &Path) -> DirectoryScope {
        DirectoryScope::new(
            &WorkspaceBinding {
                workspace_id: "workspace-a".into(),
                generation: "generation-a".into(),
            },
            Some(7),
            root,
        )
    }
    fn list(root: &Path, relative: &str) -> Result<Vec<DirectoryEntry>> {
        DirectoryCache::default().list(&cached_scope(root), relative)
    }
    fn invalidate_for_test(cache: &DirectoryCache, scope: &DirectoryScope, event: &notify::Event) {
        let paths = crate::project_file_maintenance::event_paths_for_test(&scope.root, event);
        cache.invalidate(scope, Some(&paths), false);
    }
    #[test]
    fn directory_cache_root_content_change_reuses_one_hundred_warmed_subtrees() {
        use notify::{
            event::{DataChange, ModifyKind},
            Event, EventKind,
        };
        let root = tempdir().unwrap();
        for index in 0..100 {
            let directory = root.path().join(format!("unrelated-{index:03}"));
            fs::create_dir(&directory).unwrap();
            match index % 4 {
                0 => fs::write(directory.join("photo.png"), b"resource").unwrap(),
                1 => {}
                2 => fs::write(directory.join("note.md"), b"document").unwrap(),
                _ => fs::write(directory.join("~$draft.docx"), b"temporary").unwrap(),
            }
        }
        let file = root.path().join("root.md");
        fs::write(&file, b"old").unwrap();
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        take_directory_reads();
        assert_eq!(cache.list(&scope, "").unwrap().len(), 26);
        let warm_reads = take_directory_reads();
        assert_eq!(warm_reads.len(), 101);
        assert_eq!(warm_reads.iter().collect::<HashSet<_>>().len(), 101);
        assert_eq!(warm_reads.iter().filter(|path| path.is_empty()).count(), 1);
        fs::write(&file, b"updated root content").unwrap();
        let event =
            Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content))).add_path(file);
        invalidate_for_test(&cache, &scope, &event);
        let entries = cache.list(&scope, "").unwrap();
        assert_eq!(
            entries
                .iter()
                .find(|entry| entry.name == "root.md")
                .unwrap()
                .bytes,
            20
        );
        assert_eq!(take_directory_reads(), [""]);
    }
    #[test]
    fn directory_cache_deep_first_and_last_document_preserve_warmed_siblings() {
        use notify::{
            event::{CreateKind, RemoveKind},
            Event, EventKind,
        };
        let root = tempdir().unwrap();
        for path in [
            "parent/target/deep",
            "parent/resource",
            "parent/empty",
            "parent/document",
        ] {
            fs::create_dir_all(root.path().join(path)).unwrap();
        }
        fs::write(root.path().join("parent/resource/photo.png"), b"resource").unwrap();
        fs::write(root.path().join("parent/document/note.md"), b"document").unwrap();
        let scope = DirectoryScope {
            project: None,
            ..cached_scope(root.path())
        };
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        cache.list(&scope, "").unwrap();
        cache.list(&scope, "parent").unwrap();
        take_directory_reads();
        let file = root.path().join("parent/target/deep/new.md");
        fs::write(&file, b"new").unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Create(CreateKind::File)).add_path(file.clone()),
        );
        let names = cache
            .list(&scope, "parent")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        assert_eq!(names, ["document", "target"]);
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "parent");
        assert_eq!(
            take_directory_reads(),
            ["parent", "parent/target", "parent/target/deep", ""]
        );
        fs::remove_file(&file).unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Remove(RemoveKind::File)).add_path(file),
        );
        let names = cache
            .list(&scope, "parent")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        assert_eq!(names, ["document"]);
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "parent");
        assert_eq!(
            take_directory_reads(),
            ["parent", "parent/target", "parent/target/deep", ""]
        );
    }
    #[test]
    fn directory_cache_rename_and_remove_retire_descendants_before_path_reuse() {
        use notify::{
            event::{CreateKind, ModifyKind, RemoveKind, RenameMode},
            Event, EventKind,
        };
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("original/nested")).unwrap();
        fs::write(root.path().join("original/nested/old.md"), b"old").unwrap();
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        for path in ["", "original", "original/nested"] {
            cache.list(&scope, path).unwrap();
        }
        fs::rename(root.path().join("original"), root.path().join("renamed")).unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
                .add_path(root.path().join("original"))
                .add_path(root.path().join("renamed")),
        );
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "renamed");
        assert_eq!(
            cache.list(&scope, "renamed/nested").unwrap()[0].name,
            "old.md"
        );
        assert!(cache.list(&scope, "original/nested").is_err());
        fs::create_dir_all(root.path().join("original/nested")).unwrap();
        fs::write(root.path().join("original/nested/new.md"), b"new").unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Create(CreateKind::Folder))
                .add_path(root.path().join("original")),
        );
        assert_eq!(
            cache.list(&scope, "original/nested").unwrap()[0].name,
            "new.md"
        );
        fs::remove_dir_all(root.path().join("original")).unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Remove(RemoveKind::Folder))
                .add_path(root.path().join("original")),
        );
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "renamed");
        fs::create_dir_all(root.path().join("original/nested")).unwrap();
        invalidate_for_test(
            &cache,
            &scope,
            &Event::new(EventKind::Create(CreateKind::Folder))
                .add_path(root.path().join("original")),
        );
        assert!(cache.list(&scope, "original/nested").unwrap().is_empty());
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "renamed");
    }
    #[test]
    fn directory_cache_reuses_a_b_a_without_reenumerating_and_refreshes_only_dirty_branches() {
        let root = tempdir().unwrap();
        for branch in ["a", "b"] {
            fs::create_dir(root.path().join(branch)).unwrap();
            fs::write(root.path().join(branch).join("old.txt"), b"old").unwrap();
        }
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        assert_eq!(cache.list(&scope, "a").unwrap()[0].name, "old.txt");
        cache.list(&scope, "b").unwrap();
        cache.list(&scope, "a").unwrap();
        assert_eq!(take_directory_reads(), ["a", "b"]);
        // A data change does not change the parent directory stamp. The native
        // dirty path must still retire that branch while preserving its sibling.
        fs::write(root.path().join("a/old.txt"), b"longer content").unwrap();
        cache.invalidate(&scope, Some(&HashSet::from(["a".into()])), false);
        cache.list(&scope, "b").unwrap();
        assert!(take_directory_reads().is_empty());
        assert_eq!(cache.list(&scope, "a").unwrap()[0].bytes, 14);
        assert_eq!(take_directory_reads(), ["a"]);
    }
    #[test]
    fn directory_cache_discovers_additions_on_use_even_before_a_native_event() {
        let root = tempdir().unwrap();
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        assert!(cache.list(&scope, "").unwrap().is_empty());
        fs::write(root.path().join("new.txt"), b"new").unwrap();
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "new.txt");
        assert_eq!(take_directory_reads(), ["", ""]);
    }
    #[test]
    fn directory_cache_isolates_workspace_generation_root_and_project_and_distrusts_lost_watches() {
        let root = tempdir().unwrap();
        fs::write(root.path().join("file.txt"), b"old").unwrap();
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        cache.list(&scope, "").unwrap();
        for changed in [
            DirectoryScope {
                workspace: "workspace-b".into(),
                ..scope.clone()
            },
            DirectoryScope {
                generation: "generation-b".into(),
                ..scope.clone()
            },
            DirectoryScope {
                project: None,
                ..scope.clone()
            },
            DirectoryScope {
                root: root.path().join("other"),
                ..scope.clone()
            },
        ] {
            assert!(!cache.0.lock().unwrap().contains_key(&changed));
        }
        cache.invalidate(&scope, None, true);
        fs::write(root.path().join("file.txt"), b"changed content").unwrap();
        assert_eq!(cache.list(&scope, "").unwrap()[0].bytes, 15);
        cache.list(&scope, "").unwrap();
        assert_eq!(
            take_directory_reads(),
            ["", "", ""],
            "an unavailable watcher must never vouch for a cache hit"
        );
        cache.watch(&scope);
        cache.list(&scope, "").unwrap();
        cache.list(&scope, "").unwrap();
        assert_eq!(take_directory_reads(), [""]);
    }
    #[test]
    fn directory_cache_folder_invalidation_retires_descendants_but_keeps_other_subtrees() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("a/nested")).unwrap();
        fs::create_dir(root.path().join("b")).unwrap();
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        for path in ["", "a", "a/nested", "b"] {
            cache.list(&scope, path).unwrap();
        }
        cache.invalidate(&scope, Some(&HashSet::from(["".into(), "a".into()])), false);
        let scopes = cache.0.lock().unwrap();
        assert_eq!(
            scopes[&scope]
                .branches
                .keys()
                .map(String::as_str)
                .collect::<HashSet<_>>(),
            HashSet::from(["b"])
        );
    }

    #[test]
    fn document_tree_omits_resources_and_folders_without_supported_descendants() {
        let root = tempdir().unwrap();
        for directory in ["assets/deep", "docs/nested", "only-temporary", "empty"] {
            fs::create_dir_all(root.path().join(directory)).unwrap();
        }
        for relative in [
            "assets/deep/photo.png",
            "assets/style.css",
            "archive.zip",
            "recovery.asd",
            "only-temporary/~$draft.docx",
        ] {
            fs::write(root.path().join(relative), b"not a project document").unwrap();
        }
        fs::write(root.path().join("docs/nested/REPORT.DOCX"), b"document").unwrap();
        fs::write(
            root.path().join("index.HTML"),
            b"<img src='assets/deep/photo.png'>",
        )
        .unwrap();
        let entries = list(root.path(), "").unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["docs", "index.HTML"]
        );
        assert_eq!(list(root.path(), "docs").unwrap()[0].name, "nested");
        assert_eq!(
            list(root.path(), "docs/nested").unwrap()[0].name,
            "REPORT.DOCX"
        );
        assert!(resolve(root.path(), "assets/deep/photo.png").is_ok());
        assert!(matches!(
            preview(root.path(), "assets/style.css").unwrap(),
            DirectoryPreview::Text { .. }
        ));
        assert!(root.path().join("archive.zip").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn inaccessible_descendant_keeps_its_branch_without_blocking_sibling_documents() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempdir().unwrap();
        let private = root.path().join("private/deep");
        fs::create_dir_all(&private).unwrap();
        fs::write(root.path().join("visible.txt"), b"visible").unwrap();
        let original = fs::metadata(&private).unwrap().permissions();
        fs::set_permissions(&private, fs::Permissions::from_mode(0)).unwrap();
        if fs::read_dir(&private).is_ok() {
            fs::set_permissions(&private, original).unwrap();
            return; // Privileged environments cannot represent unreadable directories.
        }
        let scope = cached_scope(root.path());
        let cache = DirectoryCache::default();
        cache.watch(&scope);
        fs::create_dir(root.path().join("unrelated")).unwrap();
        let root_entries = cache.list(&scope, "");
        let branch_entries = cache.list(&scope, "private");
        let inaccessible = cache.list(&scope, "private/deep");
        fs::set_permissions(&private, original).unwrap();
        let names = root_entries
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        assert_eq!(names, ["private", "visible.txt"]);
        assert_eq!(branch_entries.unwrap()[0].name, "deep");
        assert!(inaccessible.is_err());
        // A failed probe keeps the branch visible only until it can be read.
        take_directory_reads();
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "visible.txt");
        assert!(!take_directory_reads().iter().any(|path| path == "unrelated"));
    }
    #[test]
    fn nested_document_event_retires_cached_ancestor_membership() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("parent/nested")).unwrap();
        let cache = DirectoryCache::default();
        let scope = cached_scope(root.path());
        cache.watch(&scope);
        assert!(cache.list(&scope, "").unwrap().is_empty());
        fs::write(root.path().join("parent/nested/new.md"), b"new").unwrap();
        cache.invalidate(
            &scope,
            Some(&HashSet::from(["parent/nested".into()])),
            false,
        );
        assert_eq!(cache.list(&scope, "").unwrap()[0].name, "parent");
        fs::remove_file(root.path().join("parent/nested/new.md")).unwrap();
        cache.invalidate(
            &scope,
            Some(&HashSet::from(["parent/nested".into()])),
            false,
        );
        assert!(cache.list(&scope, "").unwrap().is_empty());
    }
    fn ds_store_directory_fixture() -> tempfile::TempDir {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join("sub")).unwrap();
        for relative in [
            ".DS_Store",
            "sub/.DS_Store",
            ".env",
            "sub/.env",
            "note.txt",
            "sub/note.txt",
        ] {
            fs::write(root.path().join(relative), b"file contents").unwrap();
        }
        for directory in [".git/nested", "sub/.cache/nested"] {
            fs::create_dir_all(root.path().join(directory)).unwrap();
            fs::write(
                root.path().join(directory).join("ordinary.txt"),
                b"hidden descendant",
            )
            .unwrap();
        }
        root
    }

    #[test]
    fn temporary_directory_tree_hides_files_and_expands_similarly_named_directories() {
        let root = ds_store_directory_fixture();
        let excluded = [
            "~$报告.docx",
            "~$表.XLSX",
            "~$slides.pptx",
            "~$无扩展名",
            "scratch.tmp",
            "scratch.TEMP",
            "drawing.~vsdx",
            "#draft#",
            "draft.txt~",
            "_draft.swp",
            "_draft.swo",
            "_draft.swn",
            "THUMBS.DB",
            "ehthumbs.db",
            "ehthumbs_vista.db",
            "Desktop.ini",
        ];
        for relative in excluded {
            fs::write(root.path().join(relative), b"editor cache").unwrap();
        }
        let mut expected = vec![
            "note.txt",
            "sub",
            "data.tmp",
            "~$资料",
        ];
        for relative in ["diagram.svg", "_diagram.svg"] {
            fs::write(root.path().join(relative), b"business material").unwrap();
        }
        for directory in ["data.tmp", "~$资料"] {
            fs::create_dir(root.path().join(directory)).unwrap();
            let relative = format!("{directory}/report.docx");
            fs::write(root.path().join(&relative), b"business material").unwrap();
            fs::write(
                root.path().join(directory).join("~$report.docx"),
                b"editor cache",
            )
            .unwrap();
            let children = list(root.path(), directory).unwrap();
            assert_eq!(children.len(), 1);
            assert_eq!(children[0].relative_path, relative);
            assert_eq!(children[0].kind, "file");
            assert!(resolve(root.path(), &relative).is_ok());
        }
        let entries = list(root.path(), "").unwrap();
        for directory in ["data.tmp", "~$资料"] {
            assert_eq!(
                entries
                    .iter()
                    .find(|entry| entry.name == directory)
                    .unwrap()
                    .kind,
                "directory"
            );
        }
        let mut names: Vec<_> = entries.into_iter().map(|entry| entry.name).collect();
        names.sort();
        expected.sort();
        assert_eq!(names, expected);
        for relative in ["~$无扩展名", "data.tmp/~$report.docx", "scratch.TEMP"] {
            assert!(resolve(root.path(), relative).is_err(), "{relative}");
            assert!(preview(root.path(), relative).is_err(), "{relative}");
            assert!(root.path().join(relative).is_file());
        }
    }

    #[test]
    fn ds_store_directory_list_hides_root_and_nested_metadata_keeps_ordinary_files() {
        let root = ds_store_directory_fixture();
        let mut root_names: Vec<_> = list(root.path(), "")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        root_names.sort();
        let mut sub_names: Vec<_> = list(root.path(), "sub")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        sub_names.sort();
        assert_eq!(
            (root_names, sub_names),
            (
                vec!["note.txt".to_owned(), "sub".to_owned()],
                vec!["note.txt".to_owned()],
            )
        );
    }

    #[test]
    fn ds_store_directory_preview_rejects_metadata_keeps_ordinary_files() {
        let root = ds_store_directory_fixture();
        for relative in ["note.txt", "sub/note.txt"] {
            assert!(
                matches!(preview(root.path(), relative).unwrap(), DirectoryPreview::Text { text, .. } if text == "file contents")
            );
        }
        let rejected: Vec<_> = [".DS_Store", "sub/.DS_Store", ".env", "sub/.env"]
            .map(|relative| preview(root.path(), relative).is_err())
            .into();
        assert_eq!(rejected, [true; 4]);
    }

    #[test]
    fn ds_store_directory_resolve_rejects_metadata_keeps_ordinary_files() {
        let root = ds_store_directory_fixture();
        for relative in ["note.txt", "sub/note.txt"] {
            assert_eq!(
                resolve(root.path(), relative).unwrap().canonical,
                root.path().join(relative).canonicalize().unwrap()
            );
        }
        let rejected = [".DS_Store", "sub/.DS_Store", ".env", "sub/.env"]
            .map(|relative| resolve(root.path(), relative).is_err());
        assert_eq!(rejected, [true; 4]);
    }

    #[test]
    fn hidden_directory_ancestors_block_listing_preview_and_resolve() {
        let root = ds_store_directory_fixture();
        for relative in [".git", ".git/nested", "sub/.cache", "sub/.cache/nested"] {
            assert!(list(root.path(), relative).is_err(), "{relative}");
            assert!(resolve(root.path(), relative).is_err(), "{relative}");
        }
        for relative in [".git/nested/ordinary.txt", "sub/.cache/nested/ordinary.txt"] {
            assert!(preview(root.path(), relative).is_err(), "{relative}");
            assert!(resolve(root.path(), relative).is_err(), "{relative}");
            assert_eq!(
                fs::read(root.path().join(relative)).unwrap(),
                b"hidden descendant"
            );
        }
        assert!(preview(root.path(), "note.txt").is_ok());
        assert!(preview(root.path(), "sub/note.txt").is_ok());
    }

    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn hidden_native_attributes_hide_files_and_directory_descendants_from_business_access() {
        let root = ds_store_directory_fixture();
        fs::write(root.path().join("native-file.txt"), b"native hidden file").unwrap();
        fs::create_dir_all(root.path().join("native-folder/nested")).unwrap();
        fs::write(
            root.path().join("native-folder/nested/ordinary.txt"),
            b"native hidden descendant",
        )
        .unwrap();
        for relative in ["native-file.txt", "native-folder"] {
            #[cfg(target_os = "macos")]
            let output = std::process::Command::new("chflags")
                .arg("hidden")
                .arg(root.path().join(relative))
                .output()
                .unwrap();
            #[cfg(windows)]
            let output = std::process::Command::new("attrib")
                .arg("+h")
                .arg(root.path().join(relative))
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "could not mark {relative} hidden: {:?}",
                output
            );
        }
        let mut names: Vec<_> = list(root.path(), "")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        names.sort();
        assert_eq!(names, ["note.txt", "sub"]);
        for relative in ["native-folder", "native-folder/nested"] {
            assert!(list(root.path(), relative).is_err(), "{relative}");
        }
        for relative in ["native-file.txt", "native-folder/nested/ordinary.txt"] {
            assert!(preview(root.path(), relative).is_err(), "{relative}");
            assert!(resolve(root.path(), relative).is_err(), "{relative}");
            assert!(root.path().join(relative).is_file());
        }
        assert!(preview(root.path(), "note.txt").is_ok());
        assert!(resolve(root.path(), "sub/note.txt").is_ok());
    }

    #[test]
    fn directory_business_access_excludes_internal_data_and_all_symlinks() {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join(".project-mind")).unwrap();
        fs::write(root.path().join(".project-mind/private"), b"secret").unwrap();
        fs::write(root.path().join("visible.txt"), b"safe").unwrap();
        assert_eq!(list(root.path(), "").unwrap().len(), 1);
        assert!(preview(root.path(), ".project-mind/private").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path().join("visible.txt"), root.path().join("alias.txt"))
                .unwrap();
            assert!(preview(root.path(), "alias.txt").is_err());
        }
    }

    #[test]
    fn assistant_references_resolve_only_inside_the_actual_project() {
        let project = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(project.path().join("file.txt"), "inside").unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        assert_eq!(
            reference_relative(project.path(), "file.txt").unwrap(),
            "file.txt"
        );
        assert_eq!(
            reference_relative(
                project.path(),
                project.path().join("file.txt").to_str().unwrap()
            )
            .unwrap(),
            "file.txt"
        );
        assert!(reference_relative(
            project.path(),
            outside.path().join("secret.txt").to_str().unwrap()
        )
        .is_err());
        assert!(reference_relative(project.path(), "../secret.txt").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                outside.path().join("secret.txt"),
                project.path().join("escape.txt"),
            )
            .unwrap();
            assert!(reference_relative(project.path(), "escape.txt").is_err());
        }
    }

    #[test]
    fn only_local_business_parent_views_can_access_their_project() {
        assert!(authorize_identity("main", "main", Some(2), true).is_ok());
        assert!(authorize_identity("project-2", "project-2", Some(2), true).is_ok());
        for (label, window, project, local) in [
            ("project-1", "project-1", 2, true),
            ("dsh-assistant", "main", 2, true),
            ("main", "main", 2, false),
            ("project-2", "main", 2, true),
            ("main", "main", 0, true),
        ] {
            assert!(authorize_identity(label, window, Some(project), local).is_err());
        }
    }

    #[test]
    fn lists_real_unregistered_files_and_rejects_traversal_and_missing_roots() {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join("sub")).unwrap();
        fs::write(root.path().join("new.txt"), "new").unwrap();
        fs::write(root.path().join("sub/nested.md"), "nested").unwrap();
        let entries = list(root.path(), "").unwrap();
        assert_eq!(entries[0].kind, "directory");
        assert_eq!(entries[1].relative_path, "new.txt");
        assert_eq!(entries[1].bytes, 3);
        for input in [
            "../outside",
            "/tmp",
            "sub/../new.txt",
            "C:/file",
            "\\\\server\\file",
        ] {
            assert!(resolve(root.path(), input).is_err(), "{input}");
        }
        assert!(resolve(&root.path().join("missing"), "")
            .unwrap_err()
            .to_string()
            .contains("无法访问项目目录"));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape_and_detects_parent_swap() {
        use std::os::unix::fs::symlink;
        let root = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("secret"), "secret").unwrap();
        symlink(outside.path(), root.path().join("escape")).unwrap();
        assert!(resolve(root.path(), "escape/secret").is_err());
        assert!(list(root.path(), "").unwrap().is_empty());
        fs::create_dir(root.path().join("sub")).unwrap();
        fs::write(root.path().join("sub/secret"), "safe").unwrap();
        let resolved = resolve(root.path(), "sub/secret").unwrap();
        fs::rename(root.path().join("sub"), root.path().join("old")).unwrap();
        symlink(outside.path(), root.path().join("sub")).unwrap();
        assert!(resolved.verify().is_err());
    }

    #[test]
    fn text_svg_binary_and_budget_boundaries() {
        let root = tempdir().unwrap();
        let write = |name: &str, bytes: &[u8]| fs::write(root.path().join(name), bytes).unwrap();
        write("note.txt", &vec![b'a'; TEXT_LIMIT]);
        assert!(
            matches!(preview(root.path(), "note.txt").unwrap(), DirectoryPreview::Text { bytes, .. } if bytes == TEXT_LIMIT as u64)
        );
        write("large.txt", &vec![b'a'; TEXT_LIMIT + 1]);
        assert!(matches!(
            preview(root.path(), "large.txt").unwrap(),
            DirectoryPreview::Open {
                reason: "tooLarge",
                ..
            }
        ));
        write("binary.bin", &[0, 1, 255]);
        assert!(matches!(
            preview(root.path(), "binary.bin").unwrap(),
            DirectoryPreview::Open {
                reason: "binary",
                ..
            }
        ));
        write("unsafe.svg", b"<svg><script>alert(1)</script></svg>");
        assert!(matches!(
            preview(root.path(), "unsafe.svg").unwrap(),
            DirectoryPreview::Text { .. }
        ));
        write("photo.png", b"\x89PNG\r\n\x1a\nfixture");
        assert!(
            matches!(preview(root.path(), "photo.png").unwrap(), DirectoryPreview::Image { mime, bytes: 15, .. } if mime == "image/png")
        );
        write("huge.png", &vec![0; IMAGE_LIMIT + 1]);
        assert!(matches!(
            preview(root.path(), "huge.png").unwrap(),
            DirectoryPreview::Open {
                reason: "tooLarge",
                ..
            }
        ));
    }
}

use crate::agent::models::ObjectRef;
use crate::db::project_directory_files::{
    DirectoryFile, DirectoryScan, FileBytesInput, FileBytesResult, FileServiceError, LocationCheck,
    LocationPage,
};

fn object_project(object: &ObjectRef) -> Result<Option<i64>, FileServiceError> {
    object.scope.validate().map_err(|error| FileServiceError { code: "ownership_mismatch", message: error.message })?;
    Ok(crate::db::file_scope::owner(&object.scope))
}

fn file_caller(caller: &Webview, project: Option<i64>) -> Result<(), FileServiceError> {
    authorize_caller(caller, project).map_err(|message| FileServiceError {
        code: "ownership_mismatch",
        message,
    })
}
pub(crate) fn bound_file_command<S, T>(
    store: &S,
    binding: &WorkspaceBinding,
    task: impl FnOnce(&crate::db::Database) -> Result<T>,
) -> Result<T, FileServiceError>
where
    S: crate::source_service::BoundSourceStore + crate::committed_changes::CommittedChangePublisher,
{
    use crate::agent::errors::{AgentError, ErrorCode};
    let request_id = format!("gui:{:032x}", rand::random::<u128>());
    let (result, changes) = store
        .with_current(|current, db| {
            if current != binding {
                return Err(AgentError::new(
                    ErrorCode::WorkspaceChanged,
                    "File Workspace was closed or reopened",
                ));
            }
            crate::committed_changes::capture_committed(current, db, &request_id, || {
                Ok(task(db).map_err(FileServiceError::from_error))
            })
        })
        .map_err(|error| FileServiceError {
            code: if error.code == ErrorCode::WorkspaceChanged {
                "workspace_changed"
            } else {
                "io_failed"
            },
            message: error.message,
        })?;
    if let Some(changes) = changes {
        store.publish_committed(changes);
    }
    result.map_err(|error| FileServiceError {
        code: "io_failed",
        message: error.message,
    })?
}
fn file_db<T>(
    state: State<'_, AppState>,
    binding: &WorkspaceBinding,
    task: impl FnOnce(&crate::db::Database) -> Result<T>,
) -> Result<T, FileServiceError> {
    bound_file_command(&*state, binding, task)
}

// Caller authorization is completed before dispatch. Recheck the supplied
// Workspace binding inside the worker before filesystem or database access.
async fn file_task<T: Send + 'static>(
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    task: impl FnOnce(&crate::db::Database, &WorkspaceBinding) -> Result<T> + Send + 'static,
) -> Result<T, FileServiceError> {
    let app = state.app_handle.clone();
    tauri::async_runtime::spawn_blocking(move || {
        file_db(app.state::<AppState>(), &binding, |db| task(db, &binding))
    })
    .await
    .map_err(|error| FileServiceError {
        code: "io_failed",
        message: error.to_string(),
    })?
}

#[tauri::command]
pub(crate) async fn project_file_register(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    project_id: Option<i64>,
    relative_path: String,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, project_id)?;
    file_task(state, binding, move |db, binding| {
        db.project_file_register(&binding.workspace_id, project_id, &relative_path)
    })
    .await
}
#[tauri::command]
pub(crate) async fn project_file_resolve(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| db.project_file_resolve(&object)).await
}
#[tauri::command]
pub(crate) async fn project_file_read_bytes(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    input: FileBytesInput,
) -> Result<FileBytesResult, FileServiceError> {
    file_caller(&caller, object_project(&input.object)?)?;
    file_task(state, binding, move |db, _binding| db.project_file_preview_bytes(&input)).await
}
#[tauri::command]
pub(crate) async fn project_file_move(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    relative_path: String,
    expected_version_number: u32,
    expected_content_hash: String,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_move(
            &object,
            &relative_path,
            expected_version_number,
            &expected_content_hash,
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn project_file_rename(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    name: String,
    expected_version_number: u32,
    expected_content_hash: String,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_rename(
            &object,
            &name,
            expected_version_number,
            &expected_content_hash,
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn project_file_check_location(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    relative_path: String,
    expected_version_number: u32,
    expected_content_hash: String,
    candidate_stamp: Option<String>,
) -> Result<LocationCheck, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_check_location(
            &object,
            &relative_path,
            expected_version_number,
            &expected_content_hash,
            candidate_stamp.as_deref(),
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn project_file_location_candidates(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    expected_version_number: u32,
    expected_content_hash: String,
    cursor: Option<String>,
    discard: Option<bool>,
) -> Result<LocationPage, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_location_candidates(&object, expected_version_number, &expected_content_hash,
            cursor.as_deref(), discard.unwrap_or(false))
    }).await
}
#[tauri::command]
pub(crate) async fn project_file_reconcile(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    relative_path: String,
    expected_version_number: u32,
    expected_content_hash: Option<String>,
    confirmation: String,
    candidate_stamp: Option<String>,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_reconcile_checked(
            &object,
            &relative_path,
            expected_version_number,
            expected_content_hash.as_deref(),
            &confirmation,
            candidate_stamp.as_deref(),
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn project_file_rescan(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    project_id: Option<i64>,
) -> Result<(), FileServiceError> {
    file_caller(&caller, project_id)?;
    file_task(state, binding, move |db, binding| {
        let root = db.project_file_discovery_root(&binding.workspace_id, project_id)?;
        invalidate_scope(&DirectoryScope::new(binding, project_id, &root), None, false);
        crate::project_file_maintenance::rescan(binding, project_id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_file_recover_missing(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    expected_version_number: u32,
    expected_content_hash: String,
) -> Result<DirectoryFile, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_recover_missing(&object, expected_version_number, &expected_content_hash)
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_file_scan(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    project_id: Option<i64>,
    cursor: Option<String>,
    limit: Option<u32>,
    cancelled: Option<bool>,
) -> Result<DirectoryScan, FileServiceError> {
    file_caller(&caller, project_id)?;
    file_task(state, binding, move |db, binding| {
        db.project_file_scan(
            &binding.workspace_id,
            project_id,
            cursor.as_deref(),
            limit.unwrap_or(50),
            cancelled.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_file_resolve_related(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    relative_reference: String,
) -> Result<crate::db::project_directory_files::RelatedResource, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_resolve_related(&object, &relative_reference)
    })
    .await
}

#[tauri::command]
pub(crate) async fn project_file_open_local(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
) -> Result<(), FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    file_task(state, binding, move |db, _binding| {
        db.project_file_open_local_with(&object, crate::open_path_with_system_app)
    })
    .await
}

// The plan is obtained through the same identity/path guard as opening. OS
// enumeration runs without the DB lock, then the async boundary is revalidated.
fn native_application_error(message: String) -> FileServiceError {
    FileServiceError {
        code: "io_failed",
        message,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn native_file_path(db: &crate::db::Database, object: &ObjectRef) -> Result<PathBuf> {
    let mut path = None;
    db.project_file_open_local_with(object, |current| {
        path = Some(current.to_path_buf());
        Ok(())
    })?;
    Ok(path.expect("validated local File callback"))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn revalidate_native_file<T>(
    db: &crate::db::Database,
    object: &ObjectRef,
    planned_path: &Path,
    action: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let mut result = None;
    db.project_file_open_local_with(object, |current| {
        if current != planned_path {
            return Err(FileServiceError {
                code: "revision_conflict",
                message: "Current File location changed during application lookup".into(),
            }
            .into());
        }
        result = Some(action(current)?);
        Ok(())
    })?;
    Ok(result.expect("validated local File callback"))
}

#[tauri::command]
pub(crate) async fn project_file_applications(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
) -> Result<Vec<crate::native_file_icons::NativeFileApplication>, FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    let permit = crate::native_file_icons::native_icon_permit()
        .await
        .map_err(native_application_error)?;
    let _ = state;
    let app = caller.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let state = app.state::<AppState>();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let path = file_db(state.clone(), &binding, |db| native_file_path(db, &object))?;
            let applications = crate::native_file_icons::Applications::load(&path)
                .map_err(native_application_error)?;
            file_db(state, &binding, |db| {
                revalidate_native_file(db, &object, &path, |_| Ok(applications.list()))
            })
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        file_db(state, &binding, |db| {
            db.project_file_open_local_with(&object, |_| Ok(()))?;
            Ok(Vec::new())
        })
    })
    .await
    .map_err(|error| native_application_error(error.to_string()))?
}

#[tauri::command]
pub(crate) async fn project_file_open_with(
    caller: Webview,
    state: State<'_, AppState>,
    binding: WorkspaceBinding,
    object: ObjectRef,
    application_id: String,
) -> Result<(), FileServiceError> {
    file_caller(&caller, object_project(&object)?)?;
    let permit = crate::native_file_icons::native_icon_permit()
        .await
        .map_err(native_application_error)?;
    let _ = state;
    let app = caller.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let state = app.state::<AppState>();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let path = file_db(state.clone(), &binding, |db| native_file_path(db, &object))?;
            let applications = crate::native_file_icons::Applications::load(&path)
                .map_err(native_application_error)?;
            crate::native_file_icons::select_application(&applications.list(), &application_id)?;
            file_db(state, &binding, |db| {
                revalidate_native_file(db, &object, &path, |current| {
                    applications.open(&application_id, current)
                })
            })
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (state, binding, object, application_id);
            Err(native_application_error(
                "Open with is unsupported on this platform".into(),
            ))
        }
    })
    .await
    .map_err(|error| native_application_error(error.to_string()))?
}

#[cfg(test)]
mod bound_tests {
    use super::*;
    use crate::{
        agent::errors::AgentResult,
        committed_changes::{CommittedChangePublisher, CommittedChanges},
        models::ProjectCreateInput,
        source_service::BoundSourceStore,
    };
    struct Store {
        db: crate::db::Database,
        binding: WorkspaceBinding,
    }
    impl BoundSourceStore for Store {
        fn with_current<T>(
            &self,
            action: impl FnOnce(&WorkspaceBinding, &crate::db::Database) -> AgentResult<T>,
        ) -> AgentResult<T> {
            action(&self.binding, &self.db)
        }
    }
    impl CommittedChangePublisher for Store {
        fn publish_committed(&self, _changes: CommittedChanges) {}
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn native_fixture() -> (tempfile::TempDir, Store, DirectoryFile) {
        let root = tempfile::tempdir().unwrap();
        let mut db =
            crate::db::Database::open(&root.path().join("test.sqlite"), root.path(), None).unwrap();
        db.bind_native_workspace("workspace").unwrap();
        let project = db
            .project_create(ProjectCreateInput {
                name: "Native application guard".into(),
                summary: None,
                status: None,
            })
            .unwrap();
        fs::write(
            Path::new(&project.root_path).join("current.txt"),
            "current original",
        )
        .unwrap();
        let file = db
            .project_file_register("workspace", project.id, "current.txt")
            .unwrap();
        (
            root,
            Store {
                db,
                binding: WorkspaceBinding {
                    workspace_id: "workspace".into(),
                    generation: "open".into(),
                },
            },
            file,
        )
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn native_file_icons_guard_revalidates_generation_and_original_location_after_lookup() {
        let (_root, mut store, file) = native_fixture();
        let binding = store.binding.clone();
        let path =
            bound_file_command(&store, &binding, |db| native_file_path(db, &file.object)).unwrap();
        let current = bound_file_command(&store, &binding, |db| {
            revalidate_native_file(db, &file.object, &path, |actual| Ok(actual.to_path_buf()))
        })
        .unwrap();
        assert_eq!(current, path);
        store.binding.generation = "reopened".into();
        assert_eq!(
            bound_file_command(&store, &binding, |db| revalidate_native_file(
                db,
                &file.object,
                &path,
                |_| -> Result<()> { panic!("stale workspace must not launch") }
            ))
            .unwrap_err()
            .code,
            "workspace_changed"
        );
        store.binding = binding.clone();
        store
            .db
            .project_file_rename(
                &file.object,
                "renamed.txt",
                file.version_number,
                file.content_hash.as_deref().unwrap(),
            )
            .unwrap();
        assert_eq!(
            bound_file_command(&store, &binding, |db| revalidate_native_file(
                db,
                &file.object,
                &path,
                |_| -> Result<()> { panic!("changed location must not launch") }
            ))
            .unwrap_err()
            .code,
            "revision_conflict"
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn native_file_icons_guard_accepts_same_path_replacement_but_rejects_foreign_ownership_and_missing_original() {
        let (_root, store, file) = native_fixture();
        let binding = store.binding.clone();
        let path =
            bound_file_command(&store, &binding, |db| native_file_path(db, &file.object)).unwrap();
        let mut foreign = file.object.clone();
        foreign.workspace_id = "another-workspace".into();
        assert!(bound_file_command(&store, &binding, |db| native_file_path(db, &foreign)).is_err());
        foreign = file.object.clone();
        foreign.scope = Scope::Project {
            project_id: object_project(&file.object).unwrap().unwrap() + 1,
        };
        assert!(bound_file_command(&store, &binding, |db| native_file_path(db, &foreign)).is_err());
        let replacement = path.with_file_name("replacement.txt");
        for content in ["current original", "externally saved"] {
            fs::write(&replacement, content).unwrap();
            fs::rename(&replacement, &path).unwrap();
            bound_file_command(&store, &binding, |db| revalidate_native_file(
                db,
                &file.object,
                &path,
                |actual| -> Result<()> {
                    assert_eq!(actual, path);
                    assert_eq!(fs::read_to_string(actual).unwrap(), content);
                    Ok(())
                }
            ))
            .unwrap();
            let current = store.db.project_file_resolve(&file.object).unwrap();
            assert_eq!(current.state, "ready");
            // External saves update working bytes without archiving immediately.
            assert_eq!(current.object, file.object);
            assert_eq!(current.version_number, file.version_number);
            assert_eq!(current.content_hash, file.content_hash);
            let live_hash = crate::db::file_versions::checksum(&path).unwrap();
            assert_eq!(
                current.working_hash,
                (content == "externally saved").then_some(live_hash)
            );
        }
        fs::remove_file(&path).unwrap();
        assert!(
            bound_file_command(&store, &binding, |db| revalidate_native_file(
                db,
                &file.object,
                &path,
                |_| -> Result<()> { panic!("historical snapshot must not launch") }
            ))
            .is_err()
        );
    }
    #[test]
    fn directory_file_bound_commands_reject_old_generation_after_same_workspace_reopens() {
        let root = tempfile::tempdir().unwrap();
        let mut db =
            crate::db::Database::open(&root.path().join("test.sqlite"), root.path(), None).unwrap();
        db.bind_native_workspace("workspace").unwrap();
        let project = db
            .project_create(ProjectCreateInput {
                name: "Generation".into(),
                summary: None,
                status: None,
            })
            .unwrap();
        fs::write(Path::new(&project.root_path).join("data.pdf"), [0, 255]).unwrap();
        let current = WorkspaceBinding {
            workspace_id: "workspace".into(),
            generation: "reopened".into(),
        };
        let stale = WorkspaceBinding {
            workspace_id: "workspace".into(),
            generation: "closed".into(),
        };
        let store = Store {
            db,
            binding: current.clone(),
        };
        let rejected = bound_file_command(&store, &stale, |db| {
            db.project_file_register("workspace", project.id, "data.pdf")
        })
        .unwrap_err();
        assert_eq!(rejected.code, "workspace_changed");
        let allowed = bound_file_command(&store, &current, |db| {
            db.project_file_register("workspace", project.id, "data.pdf")
        })
        .unwrap();
        assert_eq!(allowed.version_number, 1);
    }
}
