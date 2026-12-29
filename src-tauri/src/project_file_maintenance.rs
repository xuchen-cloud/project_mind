//! Demand-activated native File discovery, independent of AI settings.
use crate::{
    agent::{
        errors::{AgentError, AgentResult, ErrorCode},
        models::WorkspaceBinding,
    },
    committed_changes::capture_committed,
    source_service::BoundSourceStore,
    source_file_snapshot::FileStamp,
};
use notify::{
    event::{MetadataKind, ModifyKind},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

const POLL_INTERVAL: Duration = Duration::from_secs(5);
const PAGE_FILES: u32 = 5;

#[derive(Default)]
struct Demand {
    binding: Option<WorkspaceBinding>,
    scopes: HashSet<Option<i64>>,
    rescans: HashSet<Option<i64>>,
}
impl Demand {
    fn activate(&mut self, binding: &WorkspaceBinding, scope: Option<i64>) {
        if self.binding.as_ref() != Some(binding) {
            self.binding = Some(binding.clone());
            self.scopes.clear();
            self.rescans.clear();
        }
        self.scopes.insert(scope);
    }
}
fn demand() -> &'static Arc<Mutex<Demand>> {
    static DEMAND: OnceLock<Arc<Mutex<Demand>>> = OnceLock::new();
    DEMAND.get_or_init(Default::default)
}
fn demand_wake() -> &'static Arc<tokio::sync::Notify> {
    static WAKE: OnceLock<Arc<tokio::sync::Notify>> = OnceLock::new();
    WAKE.get_or_init(Default::default)
}
/// Call under the current Workspace binding on explicit Project/Files use.
/// Merely loading the workspace or reading the project catalogue is not demand.
pub(crate) fn activate(binding: &WorkspaceBinding, project_id: Option<i64>) {
    demand().lock().unwrap().activate(binding, project_id);
    demand_wake().notify_one();
}

pub(crate) fn rescan(binding: &WorkspaceBinding, project: Option<i64>) {
    let mut current = demand().lock().unwrap();
    current.activate(binding, project);
    current.rescans.insert(project);
    demand_wake().notify_one();
}

// Only queued native changes incur this wait. A quiet interval is a hint;
// registration still verifies identity and hash before committing a snapshot.
const WRITE_QUIET: Duration = Duration::from_millis(750);

struct Observation {
    since: Instant,
    stamp: Option<FileStamp>,
}
impl Observation {
    fn read(path: &Path, now: Instant) -> Self {
        // Missing/unreadable paths still go through the scanner for diagnosis.
        let stamp = std::fs::symlink_metadata(path).ok().map(|m| FileStamp::from_metadata(&m));
        Self { since: now, stamp }
    }
}

#[derive(Default)]
struct Pending {
    dirty: bool,
    full_scan: bool,
    directory_dirty: bool,
    directory_full_scope: bool,
    directory_paths: HashSet<String>,
    paths: HashMap<String, Observation>,
    error: Option<String>,
    invalidated: bool,
}
impl Pending {
    fn next_stable(&mut self, root: &Path, now: Instant) -> Option<String> {
        let (path, observed) = self.paths.iter_mut()
            .filter(|(_, o)| now.saturating_duration_since(o.since) >= WRITE_QUIET)
            .min_by_key(|(_, o)| o.since)?;
        let next = Observation::read(&root.join(&*path), now);
        if observed.stamp != next.stamp {
            *observed = next;
            return None;
        }
        let path = path.clone();
        self.paths.remove(&path);
        self.dirty = !self.paths.is_empty();
        Some(path)
    }

    // Return the actual changed paths separately from the UI hints, which
    // include all ancestors and accumulate until the next notification.
    fn record_event(&mut self, root: &Path, event: &Event) -> Option<HashSet<String>> {
        if !business_event(root, event) { return None; }
        let mut changed = HashSet::new();
        self.dirty = true;
        self.directory_dirty = true;
        if event.need_rescan() || event.paths.is_empty() {
            self.full_scan = true;
            self.directory_full_scope = true;
        } else {
            for path in &event.paths {
                let mut single = event.clone();
                single.paths = vec![path.clone()];
                if !business_event(root, &single) { continue; }
                let Ok(relative_path) = path.strip_prefix(root) else { continue; };
                let Some(relative) = relative_path.to_str() else {
                    self.full_scan = true; self.directory_full_scope = true; break;
                };
                #[cfg(windows)]
                let relative = relative.replace('\\', "/");
                #[cfg(not(windows))]
                let relative = relative.to_owned();
                if relative.is_empty() {
                    self.full_scan = true; self.directory_full_scope = true; break;
                }
                if !self.directory_full_scope {
                    changed.insert(relative.clone());
                    let parent = relative.rsplit_once('/').map_or("", |(parent, _)| parent);
                    // A document can make every formerly empty ancestor
                    // visible, or remove the last document from that branch.
                    let mut ancestor = parent;
                    loop {
                        self.directory_paths.insert(ancestor.to_owned());
                        if ancestor.is_empty() { break; }
                        ancestor = ancestor.rsplit_once('/').map_or("", |(parent, _)| parent);
                    }
                    // Entry additions/removals/renames may affect an expanded
                    // directory itself as well as its parent's child listing.
                    if path.is_dir() || matches!(event.kind,
                        EventKind::Create(notify::event::CreateKind::Folder)
                        | EventKind::Remove(notify::event::RemoveKind::Folder)
                        | EventKind::Modify(ModifyKind::Name(_)))
                    {
                        self.directory_paths.insert(relative.clone());
                    }
                    if self.directory_paths.len() > 256 || changed.len() > 256 {
                        self.directory_full_scope = true;
                    }
                }
                if !self.full_scan {
                    // Discovery coalesces subtrees independently from the UI's
                    // exact branch hints; a root branch hint is not a full scan.
                    let now = Instant::now();
                    if let Some((_, parent)) = self.paths.iter_mut()
                        .find(|(parent, _)| relative.starts_with(&format!("{parent}/")))
                    {
                        parent.since = now;
                        continue;
                    }
                    self.paths.retain(|child, _| !child.starts_with(&format!("{relative}/")));
                    self.paths.insert(relative, Observation::read(path, now));
                    if self.paths.len() > 256 {
                        self.full_scan = true; self.directory_full_scope = true; break;
                    }
                }
            }
        }
        if self.full_scan { self.paths.clear(); }
        if self.directory_full_scope { self.directory_paths.clear(); }
        Some(changed)
    }
}

#[cfg(test)]
pub(crate) fn event_paths_for_test(root: &Path, event: &Event) -> HashSet<String> {
    let mut pending = Pending::default();
    let paths = pending.record_event(root, event).unwrap();
    assert!(!pending.directory_full_scope);
    paths
}

fn merge_directory_notice(
    notices: &mut HashMap<Option<i64>, Option<HashSet<String>>>,
    scope: Option<i64>, paths: Option<HashSet<String>>,
) {
    use std::collections::hash_map::Entry;
    match notices.entry(scope) {
        Entry::Vacant(entry) => { entry.insert(paths); }
        Entry::Occupied(mut entry) => {
            if let (Some(current), Some(paths)) = (entry.get_mut().as_mut(), paths) {
                current.extend(paths);
                if current.len() > 256 { *entry.get_mut() = None; }
            } else { *entry.get_mut() = None; }
        }
    }
}
#[derive(Hash, PartialEq, Eq)]
struct DiscoveryFailure {
    path: String,
    state: String,
    reason: String,
}
impl DiscoveryFailure {
    fn message(&self) -> String {
        if self.state.is_empty() {
            format!("{}: {}", self.path, self.reason)
        } else {
            format!("{} [{}]: {}", self.path, self.state, self.reason)
        }
    }
}
struct ProjectProgress {
    root: Option<PathBuf>,
    cache_key: Option<crate::project_directory::DirectoryScope>,
    watcher: Option<RecommendedWatcher>,
    pending: Arc<Mutex<Pending>>,
    watch_error: Option<String>,
    reported_issue: Option<String>,
    cursor: Option<String>,
    scan_path: Option<String>,
    observed: VecDeque<(String, Observation)>,
    errors: HashSet<DiscoveryFailure>,
    scan_errors: HashSet<DiscoveryFailure>,
}
impl Default for ProjectProgress {
    fn default() -> Self {
        Self {
            root: None,
            cache_key: None,
            watcher: None,
            pending: Arc::new(Mutex::new(Pending::default())),
            watch_error: None,
            reported_issue: None,
            cursor: None,
            scan_path: None,
            observed: VecDeque::new(),
            errors: HashSet::new(),
            scan_errors: HashSet::new(),
        }
    }
}
impl ProjectProgress {
    // Registered Files already have their own actionable recovery list.
    // Notify only for subscription and scan failures without a File state.
    fn issue_change(&mut self) -> Option<Option<String>> {
        let issue = if self.watch_error.is_some() {
            Some("文件夹监听中断。请检查目录和访问权限，可手动刷新，恢复连接后会自动补查。".to_owned())
        } else {
            self.errors.iter().filter(|e| e.state.is_empty() || e.state == "scan")
                .min_by_key(|e| &e.path).map(|e| format!("部分文件未能核对，请检查后刷新。{}", e.message()))
        };
        if self.reported_issue == issue { return None; }
        self.reported_issue = issue.clone();
        Some(issue)
    }

    fn busy(&self) -> bool {
        self.cursor.is_some() || !self.observed.is_empty() || self.pending.lock().unwrap().dirty
    }

    // Keep only one bounded page per active scope. A slow writer moves to
    // the ordinary event queue so unrelated files can keep making progress.
    fn stable_batch(&mut self, now: Instant) -> Vec<String> {
        let root = self.root.as_ref().unwrap();
        let mut paths = Vec::new();
        let limit = crate::file_text_patch::MAX_FILE_BYTES as u64;
        let mut remaining = limit;
        while let Some((path, observed)) = self.observed.front() {
            if now.saturating_duration_since(observed.since) < WRITE_QUIET || paths.len() >= PAGE_FILES as usize {
                break;
            }
            let full = root.join(path);
            let next = Observation::read(&full, now);
            if next.stamp != observed.stamp {
                let mut pending = self.pending.lock().unwrap();
                pending.dirty = true;
                if !pending.full_scan {
                    pending.paths.insert(path.clone(), next);
                    if pending.paths.len() > 256 {
                        pending.paths.clear();
                        pending.full_scan = true;
                    }
                }
                self.observed.pop_front();
                continue;
            }
            let bytes = std::fs::symlink_metadata(&full).map(|m| m.len()).unwrap_or_default();
            if bytes <= limit {
                if bytes > remaining { break; }
                remaining -= bytes;
            }
            paths.push(self.observed.pop_front().unwrap().0);
        }
        paths
    }
}
impl Drop for ProjectProgress {
    fn drop(&mut self) {
        if let Some(key) = &self.cache_key {
            crate::project_directory::forget_scope(key);
        }
        if let Some(cursor) = &self.cursor {
            crate::db::project_directory_files::discard_scan_cursor(cursor);
        }
    }
}
#[derive(Default)]
struct Driver {
    binding: Option<WorkspaceBinding>,
    demand: Arc<Mutex<Demand>>,
    activated: HashSet<Option<i64>>,
    projects: HashMap<Option<i64>, ProjectProgress>,
    scopes: Vec<Option<i64>>,
    next_scope: usize,
    next_catalogue: Option<Instant>,
    wake: Arc<tokio::sync::Notify>,
    directory_notices: HashMap<Option<i64>, Option<HashSet<String>>>,
    #[cfg(test)]
    scanned_pages: HashMap<Option<i64>, usize>,
}
fn io_error(error: anyhow::Error) -> AgentError {
    AgentError::new(ErrorCode::IoFailed, format!("{error:#}"))
}
/// Ignore reads and internal writes, including directory timestamps caused by
/// snapshot creation. Native backends deliver entry changes separately.
fn business_event(root: &Path, event: &Event) -> bool {
    if matches!(
        event.kind,
        EventKind::Access(_)
            | EventKind::Modify(ModifyKind::Metadata(
                MetadataKind::AccessTime | MetadataKind::WriteTime
            ))
    ) {
        return false;
    }
    if event.need_rescan() {
        return true;
    }
    event.paths.iter().any(|path| {
        let Ok(relative) = path.strip_prefix(root) else {
            return false;
        };
        if relative.components().any(|part| {
            part.as_os_str()
                .to_str()
                .is_some_and(|name| name.starts_with('.') || name.ends_with(".pm-versions"))
        }) {
            return false;
        }
        match crate::db::project_directory_files::excluded_project_path(root, path) {
            Ok(true) => return false,
            // Missing entries still have their surviving ancestors checked.
            // Other I/O errors must wake discovery so the scan reports them.
            Err(_) => return true,
            Ok(false) => {}
        }
        let is_directory = path.is_dir();
        let explicitly_file = matches!(event.kind,
            EventKind::Create(notify::event::CreateKind::File)
                | EventKind::Remove(notify::event::RemoveKind::File));
        if !relative.as_os_str().is_empty() && !is_directory
            && (explicitly_file || path.is_file())
            && !path.file_name().and_then(|name| name.to_str())
                .is_some_and(crate::project_file_exclusions::is_project_document)
        {
            return false;
        }
        if (relative.as_os_str().is_empty() || is_directory)
            && matches!(
                event.kind,
                EventKind::Modify(
                    ModifyKind::Any | ModifyKind::Data(_) | ModifyKind::Metadata(MetadataKind::Any)
                )
            )
        {
            return false;
        }
        !relative.as_os_str().is_empty()
            || matches!(
                event.kind,
                EventKind::Create(_)
                    | EventKind::Remove(_)
                    | EventKind::Modify(
                        ModifyKind::Name(_) | ModifyKind::Metadata(MetadataKind::Permissions)
                    )
            )
    })
}

#[cfg(target_os = "macos")]
fn watch_root_identity(root: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(root)?;
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(target_os = "macos")]
fn root_event_invalidates_watch(root: &Path, identity: &(u64, u64), event: &Event) -> bool {
    root_subscription_event(root, event)
        // FSEvents can deliver the rename that restored this root after the
        // replacement subscription starts. Retire only a missing/replaced
        // directory, not the still-current subscription receiving that event.
        && !watch_root_identity(root).is_ok_and(|current| &current == identity)
}

#[cfg(not(target_os = "macos"))]
fn root_event_invalidates_watch(root: &Path, event: &Event) -> bool {
    root_subscription_event(root, event)
}

fn root_subscription_event(root: &Path, event: &Event) -> bool {
    event.paths.iter().any(|path| path == root)
        && matches!(
            event.kind,
            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
        )
}

impl Driver {
    /// Catalogue checks read SQLite only. Only explicitly activated scopes
    /// subscribe and start discovery; subsequent scans require native events.
    fn refresh_catalogue(
        &mut self,
        binding: &WorkspaceBinding,
        db: &crate::db::Database,
        now: Instant,
        report: &mut impl FnMut(&WorkspaceBinding, Option<i64>, &str),
    ) -> AgentResult<()> {
        let catalogue = db
            .project_file_discovery_catalogue(&binding.workspace_id)
            .map_err(io_error)?;
        let catalogue: Vec<_> = catalogue
            .into_iter()
            .filter(|(scope, _)| self.activated.contains(scope))
            .collect();
        let scopes: Vec<_> = catalogue.iter().map(|(scope, _)| *scope).collect();
        let active: HashSet<_> = scopes.iter().copied().collect();
        self.projects.retain(|scope, _| active.contains(scope));
        for (scope, root) in catalogue {
            let progress = self.projects.entry(scope).or_default();
            if progress.root.as_ref() == Some(&root) && progress.watcher.is_some() {
                continue;
            }
            if progress.root.as_ref() != Some(&root) {
                let mut next = ProjectProgress::default();
                next.cache_key = Some(crate::project_directory::DirectoryScope::new(
                    binding, scope, &root,
                ));
                next.root = Some(root);
                {
                    let mut pending = next.pending.lock().unwrap();
                    pending.dirty = true;
                    pending.full_scan = true;
                }
                *progress = next;
            }
            let subscribed = (|| -> anyhow::Result<()> {
                let root = db.project_file_discovery_root(&binding.workspace_id, scope)?;
                // Canonical paths match native events on macOS (/var versus
                // /private/var). Canonicalization also reports a missing root.
                let watched_root = root.canonicalize()?;
                #[cfg(target_os = "macos")]
                let root_identity = watch_root_identity(&watched_root)?;
                let pending = Arc::clone(&progress.pending);
                let wake = Arc::clone(&self.wake);
                let callback_root = watched_root.clone();
                let cache_key = progress.cache_key.clone().unwrap();
                let mut watcher =
                    notify::recommended_watcher(move |event: notify::Result<Event>| {
                        let mut pending = pending.lock().unwrap();
                        let changed_paths = match event {
                            Ok(event) => {
                                let changed = pending.record_event(&callback_root, &event);
                                #[cfg(target_os = "macos")]
                                let invalidated = root_event_invalidates_watch(
                                    &callback_root, &root_identity, &event,
                                );
                                #[cfg(not(target_os = "macos"))]
                                let invalidated = root_event_invalidates_watch(&callback_root, &event);
                                pending.invalidated |= invalidated;
                                changed
                            }
                            Err(error) => {
                                pending.error = Some(error.to_string());
                                pending.invalidated = true;
                                None
                            }
                        };
                        if changed_paths.is_some() || pending.invalidated {
                            if pending.invalidated {
                                pending.directory_dirty = true;
                                pending.directory_full_scope = true;
                                pending.directory_paths.clear();
                            }
                            crate::project_directory::invalidate_scope(
                                &cache_key,
                                if pending.invalidated || pending.directory_full_scope {
                                    None
                                } else {
                                    changed_paths.as_ref()
                                },
                                pending.invalidated,
                            );
                            wake.notify_one();
                        }
                    })?;
                watcher.watch(&watched_root, RecursiveMode::Recursive)?;
                progress.watcher = Some(watcher);
                crate::project_directory::watch_scope(progress.cache_key.as_ref().unwrap());
                // Recover the gap if the root was unavailable on initial setup.
                {
                    let mut pending = progress.pending.lock().unwrap();
                    pending.dirty = true;
                    pending.full_scan = true;
                    pending.paths.clear();
                }
                Ok(())
            })();
            match subscribed {
                Ok(()) => {
                    progress.watch_error = None;
                }
                Err(error) => {
                    let error = format!("Watch setup failed: {error:#}");
                    if progress.watch_error.as_ref() != Some(&error) {
                        report(binding, scope, &error);
                        progress.watch_error = Some(error);
                    }
                }
            }
        }
        self.scopes = scopes;
        if !self.scopes.is_empty() {
            self.next_scope %= self.scopes.len();
        }
        self.next_catalogue = Some(now + POLL_INTERVAL);
        Ok(())
    }
    fn step(&mut self, store: &impl BoundSourceStore, now: Instant) -> AgentResult<bool> {
        self.step_with_report(store, now, |binding, project, error| {
            eprintln!(
                "Project File discovery workspace={} generation={} project={project:?}: {error}",
                binding.workspace_id, binding.generation
            );
        })
    }
    fn step_with_report(
        &mut self,
        store: &impl BoundSourceStore,
        now: Instant,
        mut report: impl FnMut(&WorkspaceBinding, Option<i64>, &str),
    ) -> AgentResult<bool> {
        let outcome = store.with_current(|binding, db| {
            if self.binding.as_ref() != Some(binding) {
                *self = Self {
                    binding: Some(binding.clone()),
                    demand: Arc::clone(&self.demand),
                    wake: Arc::clone(&self.wake),
                    ..Self::default()
                };
            }
            let (activated, rescans) = {
                let mut demand = self.demand.lock().unwrap();
                if demand.binding.as_ref() == Some(binding) {
                    (demand.scopes.clone(), std::mem::take(&mut demand.rescans))
                } else {
                    (HashSet::new(), HashSet::new())
                }
            };
            if activated != self.activated || !rescans.is_empty() {
                self.activated = activated;
                self.next_catalogue = None;
            }
            for (&scope, progress) in &mut self.projects {
                let (invalidated, error, directory_dirty, directory_full_scope, directory_paths) = {
                    let mut pending = progress.pending.lock().unwrap();
                    (
                        std::mem::take(&mut pending.invalidated),
                        pending.error.take(),
                        std::mem::take(&mut pending.directory_dirty),
                        std::mem::take(&mut pending.directory_full_scope),
                        std::mem::take(&mut pending.directory_paths),
                    )
                };
                if directory_dirty {
                    merge_directory_notice(&mut self.directory_notices, scope, (!directory_full_scope).then_some(directory_paths));
                }
                if let Some(error) = error {
                    let error = format!("Watch failed: {error}");
                    if progress.watch_error.as_ref() != Some(&error) {
                        report(binding, scope, &error);
                        progress.watch_error = Some(error);
                    }
                }
                if invalidated || rescans.contains(&scope) {
                    crate::project_directory::invalidate_scope(progress.cache_key.as_ref().unwrap(), None, invalidated);
                    if invalidated { progress.watcher = None; }
                    progress.observed.clear();
                    if let Some(cursor) = progress.cursor.take() {
                        crate::db::project_directory_files::discard_scan_cursor(&cursor);
                    }
                    progress.scan_path = None;
                    let mut pending = progress.pending.lock().unwrap();
                    pending.dirty = true;
                    pending.full_scan = true;
                    pending.paths.clear();
                }
            }
            if self.next_catalogue.is_none_or(|due| now >= due) {
                self.refresh_catalogue(binding, db, now, &mut report)?;
            }
            for offset in 0..self.scopes.len() {
                let index = (self.next_scope + offset) % self.scopes.len();
                let project = self.scopes[index];
                let progress = self.projects.get_mut(&project).unwrap();
                let draining = !progress.observed.is_empty();
                let batch = progress.stable_batch(now);
                if draining && batch.is_empty() && !progress.observed.is_empty() { continue; }
                if !draining {
                    let mut pending = progress.pending.lock().unwrap();
                    if progress.cursor.is_none() {
                        if !pending.dirty {
                            continue;
                        }
                        // Events arriving during any page remain queued for a
                        // subsequent targeted pass, including already-read dirs.
                        if pending.full_scan {
                            pending.full_scan = false;
                            pending.paths.clear();
                            progress.scan_path = None;
                            pending.dirty = false;
                        } else {
                            let Some(path) = pending.next_stable(progress.root.as_ref().unwrap(), now) else {
                                continue;
                            };
                            progress.scan_path = Some(path);
                        }
                        progress.scan_errors.clear();
                    }
                }
                #[cfg(test)]
                {
                    *self.scanned_pages.entry(project).or_default() += 1;
                }
                let captured = capture_committed(binding, db, "project-file-discovery", || {
                    let scan = if draining {
                        use crate::db::project_directory_files::{DirectoryScan, ScanFailure};
                        let mut result = DirectoryScan { next_cursor: progress.cursor.clone(), ..Default::default() };
                        for path in batch {
                            // Never consume another directory cursor as a file if
                            // the path was replaced with a folder during I/O.
                            match db.project_file_scan_new_at(&binding.workspace_id, project, &path, None) {
                                Ok(mut entry) => {
                                    result.files.append(&mut entry.files);
                                    result.failures.append(&mut entry.failures);
                                    if entry.next_cursor.is_some() || !entry.observed.is_empty() {
                                        if let Some(cursor) = entry.next_cursor {
                                            crate::db::project_directory_files::discard_scan_cursor(&cursor);
                                        }
                                        let mut pending = progress.pending.lock().unwrap();
                                        pending.dirty = true;
                                        pending.full_scan = true;
                                        pending.paths.clear();
                                    }
                                }
                                Err(error) => result.failures.push(ScanFailure { relative_path: path, reason: error.to_string() }),
                            }
                        }
                        Ok(result)
                    } else if let Some(path) = &progress.scan_path {
                        db.project_file_scan_new_at(&binding.workspace_id, project, path, progress.cursor.as_deref())
                    } else {
                        db.project_file_observe_page(&binding.workspace_id, project, progress.cursor.as_deref(), "")
                    };
                    scan.map_err(|error| {
                        let error = crate::db::project_directory_files::FileServiceError::from_error(error);
                        if matches!(error.code, "scan_capacity" | "scan_expired") {
                            let mut pending = progress.pending.lock().unwrap();
                            pending.dirty = true;
                            if let Some(path) = &progress.scan_path {
                                pending.paths.insert(path.clone(), Observation::read(&progress.root.as_ref().unwrap().join(path), now));
                            }
                            else { pending.full_scan = true; }
                        }
                        io_error(anyhow::anyhow!(error.message))
                    })
                });
                let (result, changes) = match captured {
                    Ok(result) => result,
                    Err(error) => (Err(error), None),
                };
                let mut errors = vec![];
                progress.cursor = match result {
                    Ok(scan) => {
                        let root = progress.root.as_ref().unwrap();
                        progress.observed.extend(scan.observed.into_iter().map(|path| {
                            let observation = Observation::read(&root.join(&path), now);
                            (path, observation)
                        }));
                        for failure in scan.failures {
                            errors.push(DiscoveryFailure {
                                path: failure.relative_path,
                                state: String::new(),
                                reason: failure.reason,
                            });
                        }
                        for file in scan.files.into_iter().filter(|f| f.state != "ready") {
                            errors.push(DiscoveryFailure {
                                path: file.relative_path,
                                state: file.state,
                                reason: file.reason.unwrap_or_else(|| "File is not ready".into()),
                            });
                        }
                        scan.next_cursor
                    }
                    Err(error) => {
                        errors.push(DiscoveryFailure {
                            path: String::new(),
                            state: "scan".into(),
                            reason: error.message,
                        });
                        None
                    }
                };
                for error in errors {
                    if !progress.errors.contains(&error) && !progress.scan_errors.contains(&error) {
                        report(binding, project, &error.message());
                    }
                    progress.scan_errors.insert(error);
                }
                if progress.cursor.is_none() && progress.observed.is_empty() {
                    // Keep only this complete scan's failures, so recovery
                    // rearms reporting without retaining an unbounded history.
                    if let Some(path) = &progress.scan_path {
                        progress.errors.retain(|error| error.path != *path && !error.path.starts_with(&format!("{path}/")));
                        progress.errors.extend(std::mem::take(&mut progress.scan_errors));
                    } else {
                        progress.errors = std::mem::take(&mut progress.scan_errors);
                    }
                }
                self.next_scope = (index + 1) % self.scopes.len();
                let busy = self
                    .projects
                    .values()
                    .any(ProjectProgress::busy);
                return Ok((busy, changes));
            }
            // All remaining paths are waiting for the next observation.
            Ok((self.projects.values().any(ProjectProgress::busy), None))
        });
        let (busy, changes) = match outcome {
            Ok(outcome) => outcome,
            Err(error) => {
                if error.code == ErrorCode::WorkspaceNotOpen {
                    *self = Self {
                        demand: Arc::clone(&self.demand),
                        wake: Arc::clone(&self.wake),
                        ..Self::default()
                    };
                }
                return Err(error);
            }
        };
        if let Some(changes) = changes {
            store.publish_committed(changes);
        }
        Ok(busy)
    }
}

pub(crate) fn start(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut driver = Driver {
            demand: Arc::clone(demand()),
            wake: Arc::clone(demand_wake()),
            ..Driver::default()
        };
        let mut last_error = None;
        loop {
            let handle = app.clone();
            // Directory enumeration, hashing and SQLite are synchronous. Keep
            // them off the async executor; at most one page is in flight.
            let joined = tauri::async_runtime::spawn_blocking(move || {
                let state = handle.state::<crate::AppState>();
                let result = driver.step(&*state, Instant::now());
                (driver, result)
            })
            .await;
            let result;
            match joined {
                Ok((next, outcome)) => {
                    driver = next;
                    result = outcome;
                }
                Err(error) => {
                    eprintln!("Project File discovery worker stopped: {error}");
                    return;
                }
            }
            // A notification is a UI invalidation hint, including empty-dir
            // edits. Emit after with_current released DB/workspace locks.
            if let Some(binding) = driver.binding.as_ref() {
                for (project, progress) in &mut driver.projects {
                    if let Some(issue) = progress.issue_change() {
                        let payload = serde_json::json!({"binding": binding, "projectId": project,
                            "relativePaths": [], "discoveryError": issue});
                        if let Err(error) = app.emit("mind:project-directory-dirty", payload) {
                            eprintln!("Cannot publish File discovery status: {error}");
                        }
                    }
                }
                for (project, paths) in std::mem::take(&mut driver.directory_notices) {
                    let mut payload = serde_json::json!({"binding": binding, "projectId": project});
                    if let Some(paths) = paths {
                        let mut paths: Vec<_> = paths.into_iter().collect();
                        paths.sort();
                        payload["relativePaths"] = serde_json::json!(paths);
                    }
                    if let Err(error) = app.emit("mind:project-directory-dirty", payload) {
                        eprintln!("Cannot publish directory dirty notification: {error}");
                    }
                }
            }
            let busy = match result {
                Ok(busy) => {
                    last_error = None;
                    busy
                }
                Err(error) if error.code == ErrorCode::WorkspaceNotOpen => false,
                Err(error) => {
                    if last_error.as_ref() != Some(&error.message) {
                        eprintln!("Project File discovery: {}", error.message);
                        last_error = Some(error.message);
                    }
                    false
                }
            };
            let wake = Arc::clone(&driver.wake);
            tokio::select! {
                _ = tokio::time::sleep(if busy { Duration::from_millis(250) } else { POLL_INTERVAL }) => {},
                _ = wake.notified() => {},
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        committed_changes::{CommittedChangePublisher, CommittedChanges},
        db::Database,
        models::ProjectCreateInput,
    };
    use std::{fs, sync::Mutex};

    struct Store {
        current: Mutex<(WorkspaceBinding, Database)>,
        events: Mutex<Vec<CommittedChanges>>,
    }
    impl CommittedChangePublisher for Store {
        fn publish_committed(&self, changes: CommittedChanges) {
            assert!(
                self.current.try_lock().is_ok(),
                "publish after releasing storage"
            );
            self.events.lock().unwrap().push(changes);
        }
    }
    impl BoundSourceStore for Store {
        fn with_current<T>(
            &self,
            action: impl FnOnce(&WorkspaceBinding, &Database) -> AgentResult<T>,
        ) -> AgentResult<T> {
            let guard = self.current.lock().unwrap();
            action(&guard.0, &guard.1)
        }
    }
    fn fixture() -> (tempfile::TempDir, Store, Vec<crate::models::ProjectRecord>) {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("test.sqlite"), root.path(), None).unwrap();
        db.bind_native_workspace("w").unwrap();
        let projects = ["First", "Second"]
            .into_iter()
            .map(|name| {
                db.project_create(ProjectCreateInput {
                    name: name.into(),
                    summary: None,
                    status: None,
                })
                .unwrap()
            })
            .collect();
        let store = Store {
            current: Mutex::new((
                WorkspaceBinding {
                    workspace_id: "w".into(),
                    generation: "g1".into(),
                },
                db,
            )),
            events: Mutex::new(vec![]),
        };
        (root, store, projects)
    }
    fn activated_driver(store: &Store) -> Driver {
        let driver = Driver::default();
        let current = store.current.lock().unwrap();
        for (scope, _) in current
            .1
            .project_file_discovery_catalogue(&current.0.workspace_id)
            .unwrap()
        {
            driver.demand.lock().unwrap().activate(&current.0, scope);
        }
        driver
    }
    #[test]
    fn unopened_scopes_never_watch_or_scan_and_files_are_discovered_on_use() {
        let (_root, store, projects) = fixture();
        for project in &projects {
            fs::write(
                Path::new(&project.root_path).join("new.txt"),
                b"discovered on use",
            )
            .unwrap();
        }
        let mut driver = Driver::default();
        let now = Instant::now();
        for hour in 0..4 {
            drain(&mut driver, &store, now + Duration::from_secs(hour * 3600));
        }
        assert!(driver.projects.is_empty());
        assert!(driver.scanned_pages.is_empty());
        assert!(store.events.lock().unwrap().is_empty());
        let binding = store.current.lock().unwrap().0.clone();
        driver
            .demand
            .lock()
            .unwrap()
            .activate(&binding, Some(projects[1].id));
        drain(&mut driver, &store, now);
        assert_eq!(driver.projects.len(), 1);
        assert!(driver.projects[&Some(projects[1].id)].watcher.is_some());
        assert_eq!(
            driver.scanned_pages.keys().copied().collect::<HashSet<_>>(),
            HashSet::from([Some(projects[1].id)])
        );
        let mut current = store.current.lock().unwrap();
        assert!(current
            .1
            .project_page_get(crate::models::ProjectIdInput {
                project_id: projects[0].id
            })
            .unwrap()
            .project_documents
            .is_empty());
        assert_eq!(
            current
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: projects[1].id
                })
                .unwrap()
                .project_documents[0]
                .name,
            "new.txt"
        );
    }
    fn wait_for_native_dirty(driver: &Driver, scope: Option<i64>) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !driver.projects[&scope].pending.lock().unwrap().dirty {
            assert!(
                Instant::now() < deadline,
                "native event was not delivered for {scope:?}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    fn drain(driver: &mut Driver, store: &Store, now: Instant) {
        for tick in 0..512 {
            let simulated = now.max(Instant::now()) + WRITE_QUIET * tick;
            if !driver.step(store, simulated).unwrap() {
                return;
            }
        }
        panic!("dirty scopes did not finish their bounded scans");
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn root_rename_notifications_only_retire_missing_or_replaced_directories() {
        use notify::event::RenameMode;
        let workspace = tempfile::tempdir().unwrap();
        let root = workspace.path().join("project");
        let offline = workspace.path().join("offline");
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let identity = watch_root_identity(&root).unwrap();
        let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Any)))
            .add_path(root.clone());
        let removed = Event::new(EventKind::Remove(notify::event::RemoveKind::Folder))
            .add_path(root.clone());
        assert!(!root_event_invalidates_watch(&root, &identity, &rename));
        fs::rename(&root, &offline).unwrap();
        assert!(root_event_invalidates_watch(&root, &identity, &rename));
        assert!(root_event_invalidates_watch(&root, &identity, &removed));
        fs::rename(&offline, &root).unwrap();
        assert!(
            !root_event_invalidates_watch(&root, &identity, &rename),
            "a delayed restore event must not retire the recovered subscription"
        );
        fs::rename(&root, &offline).unwrap();
        fs::create_dir(&root).unwrap();
        assert!(
            root_event_invalidates_watch(&root, &identity, &rename),
            "a replacement at the same path still needs a new subscription"
        );
    }
    fn finish_project_scan(
        driver: &mut Driver,
        store: &Store,
        project: i64,
        now: Instant,
        reports: &mut Vec<String>,
    ) {
        let before = driver
            .scanned_pages
            .get(&Some(project))
            .copied()
            .unwrap_or(0);
        for tick in 0..512 {
            driver
                .step_with_report(store, now + WRITE_QUIET * tick, |_, owner, error| {
                    if owner == Some(project) {
                        reports.push(error.to_owned());
                    }
                })
                .unwrap();
            if driver
                .scanned_pages
                .get(&Some(project))
                .copied()
                .unwrap_or(0)
                > before
                && driver
                    .projects
                    .get(&Some(project))
                    .is_some_and(|p| !p.busy())
            {
                return;
            }
        }
        panic!("Project discovery did not finish its bounded pages");
    }
    #[test]
    fn discovery_notices_only_change_on_failure_and_recovery() {
        let mut progress = ProjectProgress::default();
        assert_eq!(progress.issue_change(), None);
        progress.watch_error = Some("offline".into());
        assert!(progress.issue_change().unwrap().is_some());
        assert_eq!(progress.issue_change(), None);
        progress.watch_error = None;
        progress.errors.insert(DiscoveryFailure { path: "removed".into(), state:"missing".into(), reason: "gone".into() });
        assert_eq!(progress.issue_change(), Some(None));
        progress.errors.insert(DiscoveryFailure { path:"private".into(), state:String::new(), reason:"denied".into() });
        assert!(progress.issue_change().unwrap().unwrap().contains("private"));
        progress.errors.clear();
        assert_eq!(progress.issue_change(), Some(None));
    }

    #[test]
    fn initial_discovery_observes_each_file_before_archiving() {
        let (_root, store, projects) = fixture();
        let path = Path::new(&projects[0].root_path).join("slow.md");
        fs::write(&path, "part").unwrap();
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        driver.step(&store, now).unwrap();
        assert!(store.events.lock().unwrap().is_empty(), "no partial v1");
        fs::write(&path, "complete").unwrap();
        drain(&mut driver, &store, now + WRITE_QUIET);
        let first = store.current.lock().unwrap().1.project_file_register("w", projects[0].id, "slow.md").unwrap();
        assert_eq!(first.version_number, 1);
    }

    #[test]
    fn targeted_copy_waits_for_stable_bytes_before_first_version() {
        let (_root, store, projects) = fixture();
        let project = projects[0].id;
        let root = Path::new(&projects[0].root_path);
        let path = root.join("partial.txt");
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        drain(&mut driver, &store, now);
        // Drive the same queue as notify, without relying on OS delivery timing.
        let progress = driver.projects.get_mut(&Some(project)).unwrap();
        progress.watcher = None;
        fs::write(&path, b"part").unwrap();
        let event = Event::new(EventKind::Create(notify::event::CreateKind::File)).add_path(path.clone());
        assert!(progress.pending.lock().unwrap().record_event(root, &event).is_some());
        let page = || store.current.lock().unwrap().1
            .project_page_get(crate::models::ProjectIdInput { project_id: project })
            .unwrap().project_documents;
        let start = Instant::now();
        driver.step(&store, start).unwrap();
        assert!(page().is_empty(), "first event arrived before the copy completed");
        fs::write(&path, b"part finished").unwrap();
        driver.step(&store, start + Duration::from_secs(1)).unwrap();
        assert!(page().is_empty(), "a changed stamp needs another observation");
        driver.step(&store, start + Duration::from_secs(2)).unwrap();
        assert_eq!(page()[0].current_version_number, 1);
        let result = store.current.lock().unwrap().1
            .project_file_register("w", project, "partial.txt").unwrap();
        assert_eq!(result.version_number, 1, "opening must not correct a partial V1");
    }

    #[test]
    fn event_paths_coalesce_without_marking_the_whole_scope_dirty() {
        use notify::event::{CreateKind, DataChange};
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("copied")).unwrap();
        let mut pending = Pending::default();
        let event = Event::new(EventKind::Create(CreateKind::File)).add_path(root.path().join("copied/new.txt"));
        assert!(pending.record_event(root.path(), &event).is_some());
        assert!(pending.record_event(root.path(), &event).is_some());
        assert!(!pending.full_scan);
        assert!(pending.directory_dirty, "empty directory changes must invalidate the UI too");
        assert_eq!(pending.paths.len(), 1);
        assert_eq!(pending.directory_paths, HashSet::from(["".to_string(), "copied".to_string()]));
        let directory = Event::new(EventKind::Create(CreateKind::Folder)).add_path(root.path().join("copied"));
        pending.record_event(root.path(), &directory);
        assert_eq!(pending.paths.keys().collect::<Vec<_>>(), ["copied"]);
        let modified = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content))).add_path(root.path().join("copied/new.txt"));
        pending.record_event(root.path(), &modified);
        assert!(!pending.full_scan);
        assert_eq!(pending.paths.len(), 1);
        let root_change = Event::new(EventKind::Remove(notify::event::RemoveKind::Folder)).add_path(root.path().to_path_buf());
        pending.record_event(root.path(), &root_change);
        assert!(pending.full_scan);
        assert!(pending.directory_full_scope);
        assert!(pending.directory_paths.is_empty());
        assert!(pending.paths.is_empty());
    }

    #[test]
    fn directory_hints_merge_exact_branches_and_only_overflow_to_full_scope() {
        use notify::event::{DataChange, ModifyKind};
        let root = tempfile::tempdir().unwrap();
        let mut pending = Pending::default();
        for path in ["a/nested/file.txt", "a/nested/other.txt", "b/file.txt"] {
            let event = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content))).add_path(root.path().join(path));
            pending.record_event(root.path(), &event);
        }
        assert_eq!(pending.directory_paths, HashSet::from(["".to_string(), "a".to_string(), "a/nested".to_string(), "b".to_string()]));
        assert!(!pending.directory_full_scope);
        let mut notices = HashMap::new();
        merge_directory_notice(&mut notices, Some(7), Some(pending.directory_paths));
        merge_directory_notice(&mut notices, Some(7), Some(HashSet::from(["a/nested".into(), "c".into()])));
        assert_eq!(notices[&Some(7)].as_ref().unwrap().len(), 5);
        merge_directory_notice(&mut notices, Some(7), Some((0..257).map(|i| format!("wide-{i}")).collect()));
        assert!(notices[&Some(7)].is_none());
        merge_directory_notice(&mut notices, Some(7), Some(HashSet::from(["later".into()])));
        assert!(notices[&Some(7)].is_none(), "a later narrow event cannot erase full-scope invalidation");
        merge_directory_notice(&mut notices, Some(8), Some(HashSet::from(["separate".into()])));
        assert!(notices[&Some(8)].is_some());
    }

    #[test]
    fn empty_directory_events_publish_scope_hints_without_business_writes() {
        let (_root, store, projects) = fixture();
        let project = projects[0].id;
        let path = Path::new(&projects[0].root_path);
        let now = Instant::now();
        let mut driver = activated_driver(&store);
        drain(&mut driver, &store, now);
        driver.directory_notices.clear();
        let before = store.current.lock().unwrap().1.committed_change_watermark().unwrap();
        fs::create_dir(path.join("empty-event-directory")).unwrap();
        wait_for_native_dirty(&driver, Some(project));
        drain(&mut driver, &store, now);
        assert_eq!(driver.directory_notices.keys().copied().collect::<HashSet<_>>(), HashSet::from([Some(project)]));
        assert!(driver.directory_notices[&Some(project)].as_ref().unwrap().contains(""));
        assert_eq!(store.current.lock().unwrap().1.committed_change_watermark().unwrap(), before);
        driver.directory_notices.clear();
        fs::remove_dir(path.join("empty-event-directory")).unwrap();
        wait_for_native_dirty(&driver, Some(project));
        drain(&mut driver, &store, now);
        assert_eq!(driver.directory_notices.keys().copied().collect::<HashSet<_>>(), HashSet::from([Some(project)]));
        assert!(driver.directory_notices[&Some(project)].as_ref().unwrap().contains(""));
        assert_eq!(store.current.lock().unwrap().1.committed_change_watermark().unwrap(), before);
    }

    #[test]
    fn driver_finishes_initial_pages_then_never_rescans_static_scopes() {
        let (_root, store, projects) = fixture();
        let project = projects[0].id;
        let path = std::path::Path::new(&projects[0].root_path);
        // Empty directories keep even an unchanged scan paginated by the
        // enumeration budget; known Files alone no longer consume file slots.
        for i in 0..260 {
            fs::create_dir(path.join(format!("{i:03}"))).unwrap();
        }
        fs::write(path.join("000/new.txt"), b"first page change").unwrap();
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        let mut reports = vec![];
        driver.step(&store, now).unwrap();
        assert!(driver.projects[&Some(project)].cursor.is_some());
        finish_project_scan(&mut driver, &store, project, now, &mut reports);

        while driver.step(&store, now).unwrap() {}
        let scanned = driver.scanned_pages.clone();
        fs::read(path.join("000/new.txt")).unwrap();
        fs::write(path.join(".hidden-log"), b"internal write").unwrap();
        fs::write(path.join("pending.tmp"), b"temporary write").unwrap();
        for hour in 1..=4 {
            let later = now + Duration::from_secs(hour * 3600);
            while driver.step(&store, later).unwrap() {}
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            driver
                .step(&store, now + Duration::from_secs(4 * 3600))
                .unwrap();
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            driver.scanned_pages, scanned,
            "catalogue checks must never enumerate a static file tree again"
        );
    }
    #[test]
    fn driver_native_events_preserve_mid_scan_changes_and_only_wake_the_affected_scope() {
        let (_root, store, projects) = fixture();
        let first = std::path::Path::new(&projects[0].root_path);
        let second = std::path::Path::new(&projects[1].root_path);
        for i in 0..260 {
            fs::create_dir(first.join(format!("{i:03}"))).unwrap();
        }
        let now = Instant::now();
        let mut driver = activated_driver(&store);
        driver.step(&store, now).unwrap();
        assert!(driver.projects[&Some(projects[0].id)].cursor.is_some());
        // This directory was already enumerated by the first page. Only a
        // second full pass can discover this real native event's new File.
        fs::write(first.join("000/during.txt"), b"during scan").unwrap();
        wait_for_native_dirty(&driver, Some(projects[0].id));
        drain(&mut driver, &store, now);
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: projects[0].id,
                })
                .unwrap()
                .project_documents[0]
                .name,
            "during.txt"
        );

        let scanned = driver.scanned_pages.clone();
        fs::write(second.join("created.txt"), b"created").unwrap();
        wait_for_native_dirty(&driver, Some(projects[1].id));
        drain(&mut driver, &store, now);
        assert_eq!(
            driver.scanned_pages[&Some(projects[0].id)],
            scanned[&Some(projects[0].id)]
        );
        assert_eq!(driver.scanned_pages[&None], scanned[&None]);
        assert!(driver.scanned_pages[&Some(projects[1].id)] > scanned[&Some(projects[1].id)]);

        fs::write(second.join("pending.tmp"), b"renamed into view").unwrap();
        fs::rename(second.join("pending.tmp"), second.join("renamed.txt")).unwrap();
        wait_for_native_dirty(&driver, Some(projects[1].id));
        drain(&mut driver, &store, now);
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: projects[1].id,
                })
                .unwrap()
                .project_documents
                .len(),
            2
        );

        let before_mutation = driver.scanned_pages[&Some(projects[1].id)];
        fs::write(second.join("created.txt"), b"visible mutation").unwrap();
        wait_for_native_dirty(&driver, Some(projects[1].id));
        drain(&mut driver, &store, now);
        assert!(driver.scanned_pages[&Some(projects[1].id)] > before_mutation);
    }
    #[test]
    fn driver_catalogue_discovers_new_projects_and_workspace_files_and_removes_archived_watches() {
        let (root, store, projects) = fixture();
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        drain(&mut driver, &store, now);
        let scanned = driver.scanned_pages.clone();
        let old_signal = Arc::downgrade(&driver.projects[&Some(projects[0].id)].pending);
        let new_project = {
            let current = store.current.lock().unwrap();
            current
                .1
                .project_set_archive(crate::models::ProjectArchiveInput {
                    project_id: projects[0].id,
                    is_archived: true,
                })
                .unwrap();
            current
                .1
                .project_create(ProjectCreateInput {
                    name: "New Project".into(),
                    summary: None,
                    status: None,
                })
                .unwrap()
        };
        fs::write(
            std::path::Path::new(&new_project.root_path).join("new.txt"),
            b"new project",
        )
        .unwrap();
        driver
            .demand
            .lock()
            .unwrap()
            .activate(&store.current.lock().unwrap().0, Some(new_project.id));
        fs::write(root.path().join("files/workspace.txt"), b"workspace file").unwrap();
        wait_for_native_dirty(&driver, None);
        drain(&mut driver, &store, now + POLL_INTERVAL);
        assert!(!driver.projects.contains_key(&Some(projects[0].id)));
        assert!(
            old_signal.upgrade().is_none(),
            "archived scope's native callback must be cancelled"
        );
        assert_eq!(
            driver.scanned_pages[&Some(projects[1].id)],
            scanned[&Some(projects[1].id)]
        );
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: new_project.id,
                })
                .unwrap()
                .project_documents[0]
                .name,
            "new.txt"
        );
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .workspace_page_get()
                .unwrap()
                .workspace_documents[0]
                .name,
            "workspace.txt"
        );
    }
    #[test]
    fn driver_reinstalls_a_native_watch_after_its_root_disappears_and_returns() {
        let (_root, store, projects) = fixture();
        let path = std::path::Path::new(&projects[0].root_path);
        let offline = path.with_extension("offline");
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        drain(&mut driver, &store, now);
        fs::rename(path, &offline).unwrap();
        wait_for_native_dirty(&driver, Some(projects[0].id));
        drain(&mut driver, &store, now + POLL_INTERVAL);
        assert!(driver.projects[&Some(projects[0].id)].watcher.is_none());
        let scanned = driver.scanned_pages.clone();
        for minute in 1..=3 {
            drain(&mut driver, &store, now + Duration::from_secs(minute * 60));
        }
        assert_eq!(
            driver.scanned_pages, scanned,
            "watch setup failures must not cause repeated tree scans"
        );
        fs::rename(&offline, path).unwrap();
        fs::write(path.join("recovered.txt"), b"while subscription was absent").unwrap();
        drain(&mut driver, &store, now + Duration::from_secs(240));
        assert!(driver.projects[&Some(projects[0].id)].watcher.is_some());
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: projects[0].id,
                })
                .unwrap()
                .project_documents[0]
                .name,
            "recovered.txt"
        );
    }
    #[cfg(unix)]
    #[test]
    fn driver_reports_each_persistent_directory_failure_once_across_pages_and_scans() {
        let (_root, store, projects) = fixture();
        let project = projects[0].id;
        let path = std::path::Path::new(&projects[0].root_path);
        for i in 0..260 {
            // Unix permits backslashes in names, while the real business path
            // validator rejects them. These deterministic failures survive
            // discovery and do not rely on permissions or legacy DB rows.
            let name = if [0, 130, 259].contains(&i) {
                format!("{i:03}\\invalid")
            } else {
                format!("{i:03}")
            };
            fs::create_dir(path.join(name)).unwrap();
        }
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        let mut reports = vec![];
        finish_project_scan(&mut driver, &store, project, now, &mut reports);
        assert_eq!(
            reports.len(),
            3,
            "fixture must report three independent real failures"
        );
        fs::write(path.join("wake.txt"), b"first wake").unwrap();
        wait_for_native_dirty(&driver, Some(project));
        finish_project_scan(
            &mut driver,
            &store,
            project,
            now + Duration::from_secs(60),
            &mut reports,
        );
        assert_eq!(
            reports.len(),
            3,
            "different page aggregates must not re-report persistent failures"
        );

        for i in [0, 130, 259] {
            fs::remove_dir(path.join(format!("{i:03}\\invalid"))).unwrap();
        }
        driver.projects[&Some(project)].pending.lock().unwrap().record_event(path,
            &Event::new(EventKind::Remove(notify::event::RemoveKind::Folder)).add_path(path.join("000\\invalid")).add_path(path.join("130\\invalid")).add_path(path.join("259\\invalid")));
        finish_project_scan(
            &mut driver,
            &store,
            project,
            now + Duration::from_secs(120),
            &mut reports,
        );
        assert!(driver.projects[&Some(project)].errors.is_empty(), "all three removed failure paths must be cleared before recurrence");
        for i in [0, 130, 259] {
            fs::create_dir(path.join(format!("{i:03}\\invalid"))).unwrap();
        }
        driver.projects[&Some(project)].pending.lock().unwrap().record_event(path,
            &Event::new(EventKind::Create(notify::event::CreateKind::Folder)).add_path(path.join("000\\invalid")).add_path(path.join("130\\invalid")).add_path(path.join("259\\invalid")));
        finish_project_scan(
            &mut driver,
            &store,
            project,
            now + Duration::from_secs(180),
            &mut reports,
        );
        assert_eq!(
            reports.len(),
            6,
            "resolved failures must be reported if they recur"
        );
    }
    #[test]
    fn explicit_rescan_recovers_known_update_and_missing_after_lost_events() {
        let (_root, store, projects) = fixture();
        let project = projects[0].id;
        let root = Path::new(&projects[0].root_path);
        fs::write(root.join("update.txt"), b"before").unwrap();
        fs::write(root.join("remove.txt"), b"retained").unwrap();
        let mut driver = activated_driver(&store);
        drain(&mut driver, &store, Instant::now());
        // Detach the native watch and discard queued hints to model a lost event.
        driver.projects.get_mut(&Some(project)).unwrap().watcher = None;
        fs::write(root.join("update.txt"), b"after").unwrap();
        fs::remove_file(root.join("remove.txt")).unwrap();
        *driver.projects[&Some(project)].pending.lock().unwrap() = Pending::default();
        driver.next_catalogue = Some(Instant::now() + Duration::from_secs(3600));
        driver.demand.lock().unwrap().rescans.insert(Some(project));
        drain(&mut driver, &store, Instant::now());
        let mut current = store.current.lock().unwrap();
        let documents = current.1.project_page_get(crate::models::ProjectIdInput { project_id: project }).unwrap().project_documents;
        let updated = documents.iter().find(|file| file.name == "update.txt").unwrap();
        assert_eq!(updated.current_version_number, 1);
        let working: Vec<u8> = rusqlite::Connection::open(_root.path().join("test.sqlite")).unwrap().query_row(
            "SELECT bytes FROM file_working_contents WHERE document_id=?1", [updated.id], |r| r.get(0),
        ).unwrap();
        assert_eq!(working,b"after");
        let removed = documents.iter().find(|file| file.name == "remove.txt").unwrap();
        assert_eq!(removed.health, "missing");
        assert_eq!(removed.current_version_number, 1);
    }

    #[test]
    fn supported_document_events_invalidate_ancestors_and_skip_resources() {
        use notify::event::{CreateKind, DataChange, RemoveKind, RenameMode};
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("a/nested")).unwrap();
        for name in ["image.png", "styles.css", "archive.zip", "recovery.asd"] {
            let path = root.path().join(name);
            fs::write(&path, b"resource").unwrap();
            assert!(!business_event(
                root.path(),
                &Event::new(EventKind::Create(CreateKind::File)).add_path(path.clone())
            ));
            fs::remove_file(&path).unwrap();
            assert!(!business_event(
                root.path(),
                &Event::new(EventKind::Remove(RemoveKind::File)).add_path(path)
            ));
        }
        let document = root.path().join("a/nested/document.md");
        fs::write(&document, b"document").unwrap();
        let mut pending = Pending::default();
        assert!(pending.record_event(
            root.path(),
            &Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content)))
                .add_path(document)
        ).is_some());
        assert_eq!(
            pending.directory_paths,
            HashSet::from(["".into(), "a".into(), "a/nested".into()])
        );
        let old = root.path().join("a");
        let new = root.path().join("renamed");
        fs::rename(&old, &new).unwrap();
        let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(old)
            .add_path(new);
        assert!(pending.record_event(root.path(), &rename).is_some());
        assert!(pending.directory_paths.contains("renamed"));
        assert!(pending.directory_paths.contains("a"));
    }
    #[test]
    fn business_event_preserves_real_temporary_named_directories() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("draft.tmp");
        fs::create_dir(&directory).unwrap();
        assert!(business_event(root.path(), &Event::new(EventKind::Create(notify::event::CreateKind::Folder)).add_path(directory.clone())));
        let child = directory.join("document.md");
        fs::write(&child, b"business content").unwrap();
        assert!(business_event(root.path(), &Event::new(EventKind::Create(notify::event::CreateKind::File)).add_path(child)));
        let temporary = root.path().join("scratch.tmp");
        fs::write(&temporary, b"temporary bytes").unwrap();
        assert!(!business_event(root.path(), &Event::new(EventKind::Create(notify::event::CreateKind::File)).add_path(temporary)));
    }

    #[tokio::test]
    async fn workspace_discovery_uses_only_files_root_and_shared_source_catalogue() {
        use crate::agent::{
            access::{Caller, RequestContext, ScopeGrant},
            models::{ObjectKind, Scope},
        };
        let (root, store, _) = fixture();
        fs::create_dir(root.path().join("files")).unwrap();
        fs::write(
            root.path().join("files/copied.md"),
            b"uniqueworkspacecontenttoken",
        )
        .unwrap();
        fs::write(root.path().join("never-register.md"), b"private root bytes").unwrap();
        let mut driver = activated_driver(&store);
        drain(&mut driver, &store, Instant::now());
        let mut current = store.current.lock().unwrap();
        let binding = current.0.clone();
        let page = current.1.workspace_page_get().unwrap();
        assert_eq!(page.workspace_documents.len(), 1);
        let id = page.workspace_documents[0].id.to_string();
        assert_eq!(page.workspace_documents[0].name, "copied.md");
        drop(current);
        assert!(store
            .events
            .lock()
            .unwrap()
            .iter()
            .flat_map(|event| &event.changed_refs)
            .any(|object| object.scope == Scope::Workspace
                && object.kind == ObjectKind::File
                && object.id == id));
        let request = RequestContext {
            binding: binding.clone(),
            caller: Caller::Gui,
            request_id: "workspace-file-index".into(),
            scope_grant: ScopeGrant {
                workspace_id: binding.workspace_id.clone(),
                workspace_content: true,
                project_ids: vec![],
                object_keys: None,
                operations: vec!["source.read".into()],
            },
        };
        let service = crate::source_service::SourceService::new(&store);
        let progress = service
            .backfill_index_queue(&request, &Scope::Workspace, 200)
            .unwrap();
        assert!(progress.queued >= 1);
        let file_worker = crate::source_extraction_worker::SourceExtractionWorker::bundled(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
        )
        .unwrap();
        let record_worker =
            crate::record_document_worker::RecordDocumentWorker::development().unwrap();
        let mut indexed_file = false;
        for _ in 0..3 {
            if let Some(object) = service
                .index_next_queued(
                    &request,
                    &Scope::Workspace,
                    crate::source_service::SourceIndexBudget::default(),
                    &record_worker,
                    &file_worker,
                )
                .await
                .unwrap()
            {
                indexed_file |= object.kind == ObjectKind::File && object.id == id;
            }
        }
        assert!(
            indexed_file,
            "Workspace File must participate in the shared source catalogue"
        );
        let input = serde_json::from_value(serde_json::json!({"scope":{"kind":"workspace"},"query":"uniqueworkspacecontenttoken","kinds":["file"]})).unwrap();
        let found = service.search(&request, &input).await.unwrap();
        assert!(found
            .items
            .iter()
            .any(|item| item.source_ref.object.id == id
                && item.source_ref.object.scope == Scope::Workspace));
    }
    #[test]
    fn background_discovers_copied_folders_fairly_without_ai_and_idle_passes_do_not_write() {
        let (root, store, projects) = fixture();
        let first = std::path::Path::new(&projects[0].root_path).join("copied");
        fs::create_dir(&first).unwrap();
        for i in 0..12 {
            let name = format!("{i:02}.txt");
            fs::write(first.join(&name), &name).unwrap();
        }
        fs::write(
            std::path::Path::new(&projects[1].root_path).join("other.txt"),
            b"other",
        )
        .unwrap();
        let mut driver = activated_driver(&store);
        let now = Instant::now();
        for tick in 0..5 {
            driver.step(&store, now + WRITE_QUIET * tick).unwrap();
        }
        let events = store.events.lock().unwrap();
        assert!(
            events.iter().flat_map(|e| &e.changed_refs).any(|r| r.scope
                == crate::agent::models::Scope::Project {
                    project_id: projects[1].id
                }),
            "second Project must progress before first finishes"
        );
        drop(events);
        drain(&mut driver, &store, now + WRITE_QUIET * 5);
        let events = store.events.lock().unwrap();
        let refs: std::collections::HashSet<_> = events
            .iter()
            .flat_map(|e| &e.changed_refs)
            .map(|r| r.key().unwrap())
            .collect();
        assert_eq!(refs.len(), 13);
        let count = events.len();
        drop(events);
        let observer = rusqlite::Connection::open(root.path().join("test.sqlite")).unwrap();
        let before: i64 = observer
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .unwrap();
        // Reads on an idle scope must not write to either history or SQLite.
        fs::read(first.join("00.txt")).unwrap();
        for _ in 0..16 {
            driver.step(&store, now + Duration::from_secs(10)).unwrap();
        }
        assert_eq!(
            observer
                .query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            before
        );
        assert_eq!(store.events.lock().unwrap().len(), count);
    }
    #[test]
    fn reopening_same_workspace_discards_old_project_cursors() {
        let (_root, store, projects) = fixture();
        let path = std::path::Path::new(&projects[0].root_path);
        for name in [
            "a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt", "g.txt",
        ] {
            fs::write(path.join(name), name).unwrap();
        }
        let now = Instant::now();
        let mut driver = activated_driver(&store);
        driver.step(&store, now).unwrap();
        assert!(!driver.projects[&Some(projects[0].id)].observed.is_empty());
        fs::write(path.join("0.txt"), b"new generation").unwrap();
        store.current.lock().unwrap().0.generation = "g2".into();
        driver
            .demand
            .lock()
            .unwrap()
            .activate(&store.current.lock().unwrap().0, Some(projects[0].id));
        store.events.lock().unwrap().clear();
        drain(&mut driver, &store, now);
        let events = store.events.lock().unwrap();
        assert!(events.iter().all(|event| event.binding.generation == "g2"));
        let ids: HashSet<i64> = events.iter().flat_map(|e| &e.changed_refs).map(|r| r.id.parse().unwrap()).collect();
        assert_eq!(
            store
                .current
                .lock()
                .unwrap()
                .1
                .project_page_get(crate::models::ProjectIdInput {
                    project_id: projects[0].id
                })
                .unwrap()
                .project_documents
                .into_iter()
                .find(|file| file.name == "0.txt" && ids.contains(&file.id))
                .unwrap()
                .name,
            "0.txt"
        );
    }
    #[test]
    fn unavailable_project_does_not_block_discovery_in_other_projects() {
        let (_root, store, projects) = fixture();
        fs::rename(
            &projects[0].root_path,
            format!("{}.offline", projects[0].root_path),
        )
        .unwrap();
        fs::write(
            std::path::Path::new(&projects[1].root_path).join("visible.txt"),
            b"next",
        )
        .unwrap();
        let now = Instant::now();
        let mut driver = activated_driver(&store);
        for tick in 0..5 {
            driver.step(&store, now + WRITE_QUIET * tick).unwrap();
        }
        let events = store.events.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].changed_refs[0].scope,
            crate::agent::models::Scope::Project {
                project_id: projects[1].id
            }
        );
    }
}
