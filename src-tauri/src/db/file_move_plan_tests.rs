use super::*;
use crate::models::{DocumentImportInput, ProjectCreateInput};
use std::path::PathBuf;
fn source(id: i64, path: &str) -> MoveSource {
    MoveSource {
        document_id: id,
        source_relative: path.into(),
        expected_version_number: 1,
    }
}
fn fixture() -> (tempfile::TempDir, Database, WorkspaceBinding, i64, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let (meta, paths) = crate::workspace::create_workspace(dir.path(), "password").unwrap();
    let mut db = Database::open(&paths.db_path, dir.path(), None).unwrap();
    db.bind_native_workspace(&meta.workspace_id).unwrap();
    let project = db
        .project_create(ProjectCreateInput {
            name: "_move_test".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let binding = WorkspaceBinding {
        workspace_id: meta.workspace_id,
        generation: "move-gui".into(),
    };
    (dir, db, binding, project.id, project.root_path.into())
}
fn registered(
    db: &Database,
    binding: &WorkspaceBinding,
    project: i64,
    path: &str,
    root: &Path,
) -> MoveSource {
    let live = root.join(path);
    fs::create_dir_all(live.parent().unwrap()).unwrap();
    fs::write(live, path).unwrap();
    let file = db
        .project_file_register(&binding.workspace_id, project, path)
        .unwrap();
    source(file.object.id.parse().unwrap(), path)
}
#[test]
fn move_preview_reserves_disk_missing_registered_and_batch_names_and_isolates_invalid_entries() {
    let (_dir, db, binding, project, root) = fixture();
    let old = registered(&db, &binding, project, "out/same.md", &root);
    fs::remove_file(root.join("out/same.md")).unwrap();
    fs::write(root.join("out/same (2).md"), "occupied").unwrap();
    let a = registered(&db, &binding, project, "a/same.md", &root);
    let b = registered(&db, &binding, project, "b/same.md", &root);
    let c = registered(&db, &binding, project, "same (3).md", &root);
    let plan = db
        .plan_file_moves(&binding, Some(project), "out", vec![a, b, c, old])
        .unwrap();
    assert_eq!(
        plan[0].operation.as_ref().unwrap().target_relative,
        "out/same (4).md"
    );
    assert_eq!(
        plan[1].operation.as_ref().unwrap().target_relative,
        "out/same (5).md"
    );
    assert!(!plan[2].renamed);
    assert!(plan[3].problem.is_some());
    assert!(!root.join("out/same (4).md").exists());
    assert!(root.join("a/same.md").is_file());
}
#[test]
fn move_preview_rejects_stale_paths_versions_edits_and_wrong_owners() {
    let (_dir, db, binding, project, root) = fixture();
    fs::create_dir(root.join("out")).unwrap();
    let a = registered(&db, &binding, project, "source.md", &root);
    db.ensure_file_scope_root(None).unwrap();
    let mut stale = a.clone();
    stale.expected_version_number = 2;
    let id = a.document_id;
    for (owner, parent, source) in [
        (Some(project), "out", stale),
        (Some(project), "", a.clone()),
        (Some(project), "out", source(id, "wrong.md")),
        (None, "", a.clone()),
    ] {
        assert!(db
            .plan_file_moves(&binding, owner, parent, vec![source])
            .unwrap()[0]
            .operation
            .is_none());
    }
    assert!(db
        .plan_file_moves(&binding, Some(project), "../out", vec![a.clone()])
        .is_err());
    fs::write(root.join("source.md"), "changed").unwrap();
    assert!(db
        .plan_file_moves(&binding, Some(project), "out", vec![a])
        .unwrap()[0]
        .operation
        .is_none());
    assert_eq!(db.document_record(id).unwrap().current_version_number, 1);
}
#[test]
fn fresh_import_can_move_and_replay_with_original_identity_and_frozen_bytes() {
    let (dir, mut db, binding, project, root) = fixture();
    let input = dir.path().join("fresh.txt");
    fs::write(&input, b"fresh").unwrap();
    let doc = db
        .document_import(DocumentImportInput {
            project_id: Some(project),
            source_path: input.to_string_lossy().into(),
            is_starred: false,
            tag_ids: None,
        })
        .unwrap();
    fs::create_dir(root.join("out")).unwrap();
    let plan = db
        .plan_file_moves(
            &binding,
            Some(project),
            "out",
            vec![source(doc.id, "fresh.txt")],
        )
        .unwrap();
    let op = plan[0].operation.as_ref().unwrap();
    let moved = db.project_file_move_reviewed(op, "move-fresh").unwrap();
    assert_eq!(moved.object.id, doc.id.to_string());
    assert_eq!(moved.relative_path, "out/fresh.txt");
    assert_eq!(moved.version_number, 1);
    assert_eq!(
        moved.content_hash.as_deref(),
        Some(op.expected_content_hash.as_str())
    );
    assert_eq!(
        db.project_file_move_reviewed(op, "move-fresh").unwrap(),
        moved
    );
    assert_eq!(fs::read(root.join("out/fresh.txt")).unwrap(), b"fresh");
    assert_eq!(fs::read(input).unwrap(), b"fresh");
    assert!(!root.join("fresh.txt").exists());
}

#[test]
fn quiet_archive_reviewed_move_preserves_timer_and_rejects_a_later_edit() {
    let (_dir, db, binding, project, root) = fixture();
    fs::create_dir(root.join("out")).unwrap();
    let item = registered(&db, &binding, project, "draft.md", &root);
    let path = root.join("draft.md");
    let plan = || {
        db.plan_file_moves(&binding, Some(project), "out", vec![item.clone()])
            .unwrap()
            .remove(0)
            .operation
            .unwrap()
    };
    fs::write(&path, b"pending").unwrap();
    let pending = db
        .project_file_register(&binding.workspace_id, project, "draft.md")
        .unwrap();
    let stale = plan();
    fs::write(&path, b"newer").unwrap();
    let current = db.project_file_resolve(&pending.object).unwrap();
    assert!(db.project_file_move_reviewed(&stale, "stale").is_err());
    assert!(path.exists());
    let before = db.working_state(item.document_id).unwrap().unwrap();
    let operation = plan();
    let result = db.project_file_move_reviewed(&operation, "fresh").unwrap();
    assert_eq!(result.working_hash, current.working_hash);
    assert_eq!(result.version_number, 1);
    let after = db.working_state(item.document_id).unwrap().unwrap();
    assert_eq!(after.activity, before.activity);
    assert!(after.pending);
    assert_eq!(fs::read(root.join("out/draft.md")).unwrap(), b"newer");
    assert_eq!(
        db.project_file_move_reviewed(&operation, "fresh").unwrap(),
        result
    );
}
