use super::*;
use crate::agent::access::{Caller, ScopeGrant};

struct Fixture {
    _root: tempfile::TempDir,
    external: tempfile::TempDir,
    db: Database,
    binding: WorkspaceBinding,
    request: RequestContext,
    root: PathBuf,
}
fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let (meta, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
    let mut db = Database::open(&paths.db_path, root.path(), None).unwrap();
    db.bind_file_commit_fence(std::sync::Arc::new(
        crate::workspace_commit_fence::WorkspaceCommitFence::new(),
    ));
    let binding = WorkspaceBinding {
        workspace_id: meta.workspace_id,
        generation: "copy-to".into(),
    };
    let request = RequestContext {
        binding: binding.clone(),
        request_id: "copy-to".into(),
        caller: Caller::Gui,
        scope_grant: ScopeGrant {
            workspace_id: binding.workspace_id.clone(),
            workspace_content: true,
            project_ids: vec![],
            operations: vec![
                "content.create".into(),
                "file.update".into(),
                "source.read".into(),
            ],
            object_keys: None,
        },
    };
    let files = db.ensure_file_scope_root(None).unwrap();
    Fixture {
        _root: root,
        external,
        db,
        binding,
        request,
        root: files,
    }
}
fn target(f: &Fixture, source: &Path, parent: &str, name: &str) -> DropTarget {
    DropTarget::CopyTo {
        owner: None,
        name: name.into(),
        parent_relative: parent.into(),
        parent_identity: crate::db::file_drop_plan::source_stamp(&f.root.join(parent)).unwrap(),
        source_stamp: crate::db::file_drop_plan::source_stamp(source).unwrap(),
    }
}
struct NoTrash;
impl SourceTrash for NoTrash {
    fn trash(&self, _: &Path) -> anyhow::Result<()> {
        panic!("Copy must retain its source")
    }
}

#[test]
fn copy_to_subdirectory_replays_and_allows_same_name_in_other_directory() {
    let mut f = fixture();
    fs::create_dir(f.root.join("a")).unwrap();
    fs::create_dir(f.root.join("b")).unwrap();
    let source = f.external.path().join("same.txt");
    fs::write(&source, b"first").unwrap();
    let first_target = target(&f, &source, "a", "same.txt");
    let intent =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, first_target.clone(), None)
            .unwrap();
    let first =
        f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap();
    let document = f.db.document_record(first.document_id).unwrap();
    assert_eq!(Path::new(&document.managed_path), f.root.join("a/same.txt"));
    assert_eq!(fs::read(&document.managed_path).unwrap(), b"first");
    assert!(Path::new(&document.history_dir_path).starts_with(f.root.join("a")));
    let mut second_request = f.request.clone();
    second_request.request_id = "copy-to-second".into();
    let second_target = target(&f, &source, "b", "same.txt");
    let second_intent =
        f.db.file_drop_prepare(&second_request, &f.binding, &source, second_target, None)
            .unwrap();
    let second =
        f.db.file_drop_commit(
            &second_request,
            &f.binding,
            &second_intent.intent_id,
            &NoTrash,
        )
        .unwrap();
    assert_ne!(first.document_id, second.document_id);
    assert_eq!(fs::read(f.root.join("b/same.txt")).unwrap(), b"first");
    fs::remove_file(&source).unwrap();
    let replay =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, first_target, None)
            .unwrap();
    assert_eq!(replay.intent_id, intent.intent_id);
    assert_eq!(
        f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap()
            .document_id,
        first.document_id
    );
    assert_eq!(
        f.db.file_drop_committed(&f.request, &f.binding, &intent.intent_id)
            .unwrap()
            .unwrap()
            .document_id,
        first.document_id
    );
}
#[test]
fn copy_to_rejects_replaced_parent_and_preserves_foreign_content() {
    let mut f = fixture();
    fs::create_dir(f.root.join("destination")).unwrap();
    let source = f.external.path().join("source.txt");
    fs::write(&source, b"source").unwrap();
    let copy = target(&f, &source, "destination", "source.txt");
    let intent =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy, None)
            .unwrap();
    fs::rename(f.root.join("destination"), f.root.join("old-destination")).unwrap();
    fs::create_dir(f.root.join("destination")).unwrap();
    fs::write(f.root.join("destination/source.txt"), b"foreign").unwrap();
    assert!(f
        .db
        .file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
        .is_err());
    assert_eq!(
        fs::read(f.root.join("destination/source.txt")).unwrap(),
        b"foreign"
    );
    assert_eq!(fs::read(source).unwrap(), b"source");
}
#[test]
fn copy_to_rejects_stale_source_and_out_of_scope_targets() {
    let mut f = fixture();
    let source = f.external.path().join("source.txt");
    fs::write(&source, b"source").unwrap();
    let stale = target(&f, &source, "", "source.txt");
    fs::write(&source, b"new external content").unwrap();
    assert_eq!(
        f.db.file_drop_prepare(&f.request, &f.binding, &source, stale, None)
            .unwrap_err()
            .code,
        ErrorCode::SourceChanged
    );
    for (index, parent, name) in [(0, "", "../escape.txt"), (1, "..", "escape.txt")] {
        let mut copy = target(&f, &source, "", name);
        if let DropTarget::CopyTo {
            parent_relative, ..
        } = &mut copy
        {
            *parent_relative = parent.into();
        }
        let mut request = f.request.clone();
        request.request_id = format!("copy-invalid-{index}");
        let prepared =
            f.db.file_drop_prepare(&request, &f.binding, &source, copy, None);
        if let Ok(prepared) = prepared {
            assert!(f
                .db
                .file_drop_commit(&request, &f.binding, &prepared.intent_id, &NoTrash)
                .is_err());
        }
    }
    assert!(!f.root.join("escape.txt").exists());
}

#[test]
fn copy_to_does_not_reclaim_registered_missing_path() {
    let mut f = fixture();
    let source = f.external.path().join("copy.txt");
    fs::write(&source, b"captured").unwrap();
    let copy = target(&f, &source, "", "copy.txt");
    let intent =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy.clone(), None)
            .unwrap();
    f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
        .unwrap();
    fs::remove_file(f.root.join("copy.txt")).unwrap();
    let mut request = f.request.clone();
    request.request_id = "second-path-owner".into();
    let intent =
        f.db.file_drop_prepare(&request, &f.binding, &source, copy, None)
            .unwrap();
    assert!(f
        .db
        .file_drop_commit(&request, &f.binding, &intent.intent_id, &NoTrash)
        .is_err());
    assert!(!f.root.join("copy.txt").exists());
    assert!(source.exists());
}

#[test]
fn checked_update_rejects_source_changed_since_plan_before_preparing() {
    let mut f = fixture();
    let original = f.external.path().join("original.txt");
    fs::write(&original, b"original").unwrap();
    let document =
        f.db.document_import(crate::models::DocumentImportInput {
            project_id: None,
            source_path: original.to_string_lossy().into(),
            is_starred: false,
            tag_ids: None,
        })
        .unwrap();
    let source = f.external.path().join("update.txt");
    fs::write(&source, b"candidate").unwrap();
    let stamp = crate::db::file_drop_plan::source_stamp(&source).unwrap();
    fs::write(&source, b"changed external source").unwrap();
    let update = DropTarget::Update {
        document_id: document.id,
        project_id: None,
        managed_path: document.managed_path.clone(),
        reviewed_location: None,
        expected_version_number: 1,
    };
    assert_eq!(
        f.db.file_drop_prepare_checked(
            &f.request,
            &f.binding,
            &source,
            update,
            None,
            Some(stamp),
            None
        )
        .unwrap_err()
        .code,
        ErrorCode::SourceChanged
    );
    assert_eq!(
        f.db.document_record(document.id)
            .unwrap()
            .current_version_number,
        1
    );
    assert_eq!(fs::read(document.managed_path).unwrap(), b"original");
}

#[test]
fn same_name_plan_updates_a_nested_import_only_with_its_current_version() {
    let mut f = fixture();
    fs::create_dir(f.root.join("nested")).unwrap();
    let source = f.external.path().join("offer.md");
    fs::write(&source, b"old").unwrap();
    let copy = target(&f, &source, "nested", "offer.md");
    let intent =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy, None)
            .unwrap();
    let first =
        f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap();
    fs::write(&source, b"new").unwrap();
    let plan =
        f.db.file_drop_plan(None, "nested", vec![source.to_string_lossy().into()])
            .unwrap();
    let entry = &plan.entries[0];
    let update = entry.conflict.as_ref().unwrap().update.clone().unwrap();
    let mut request = f.request.clone();
    request.request_id = "confirmed".into();
    let intent =
        f.db.file_drop_prepare_checked(
            &request,
            &f.binding,
            &source,
            update.clone(),
            None,
            Some(entry.source_stamp.clone()),
            None,
        )
        .unwrap();
    let next =
        f.db.file_drop_commit(&request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap();
    assert_eq!(first.document_id, next.document_id);
    assert_eq!(next.version_number, 2);
    request.request_id = "stale-review".into();
    assert!(f
        .db
        .file_drop_prepare_checked(
            &request,
            &f.binding,
            &source,
            update,
            None,
            Some(entry.source_stamp.clone()),
            None
        )
        .is_err());
    let destination = f.root.join("nested/offer.md");
    assert_eq!(fs::read(&destination).unwrap(), b"new");
    fs::write(&destination, b"not registered").unwrap();
    let plan =
        f.db.file_drop_plan(None, "nested", vec![source.to_string_lossy().into()])
            .unwrap();
    assert!(plan.entries[0].conflict.as_ref().unwrap().update.is_none());
}

#[test]
fn replacing_the_reviewed_folder_while_keeping_the_same_file_blocks_update() {
    let mut f = fixture();
    let dir = f.root.join("destination");
    fs::create_dir(&dir).unwrap();
    let source = f.external.path().join("same.md");
    fs::write(&source, b"old").unwrap();
    let copy = target(&f, &source, "destination", "same.md");
    let intent =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy, None)
            .unwrap();
    f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
        .unwrap();
    fs::write(&source, b"new").unwrap();
    let entry =
        f.db.file_drop_plan(None, "destination", vec![source.to_string_lossy().into()])
            .unwrap()
            .entries
            .remove(0);
    let update = entry.conflict.unwrap().update.unwrap();
    let moved = f.root.join("moved");
    fs::rename(&dir, &moved).unwrap();
    fs::create_dir(&dir).unwrap();
    fs::rename(moved.join("same.md"), dir.join("same.md")).unwrap();
    f.request.request_id = "wrong-folder".into();
    assert!(f
        .db
        .file_drop_prepare_checked(
            &f.request,
            &f.binding,
            &source,
            update,
            None,
            Some(entry.source_stamp),
            None
        )
        .is_err());
    assert_eq!(fs::read(dir.join("same.md")).unwrap(), b"old");
}
