use super::*;
fn fixture() -> (tempfile::TempDir, Database, PathBuf, ReviewedFileMove) {
    let temp = tempfile::tempdir().unwrap();
    let mut db = Database::open(&temp.path().join("test.sqlite"), temp.path(), None).unwrap();
    db.bind_native_workspace("reviewed").unwrap();
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Move".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let root = PathBuf::from(project.root_path);
    fs::create_dir(root.join("from")).unwrap();
    fs::create_dir(root.join("to")).unwrap();
    fs::write(root.join("from/file.md"), b"retained history").unwrap();
    let file = db
        .project_file_register("reviewed", project.id, "from/file.md")
        .unwrap();
    let input = ReviewedFileMove {
        object: file.object,
        generation: "g1".into(),
        source_relative: "from/file.md".into(),
        target_relative: "to/file.md".into(),
        source_stamp: source_stamp(&root.join("from/file.md")).unwrap(),
        source_parent_identity: source_stamp(&root.join("from")).unwrap(),
        target_parent_identity: source_stamp(&root.join("to")).unwrap(),
        expected_version_number: file.version_number,
        expected_content_hash: file.content_hash.unwrap(),
    };
    (temp, db, root, input)
}
fn pending(db: &Database, root: &Path, input: &ReviewedFileMove, request: &str) {
    let id: i64 = input.object.id.parse().unwrap();
    let physical = serde_json::to_string(
        &file_versions::path_identity(&root.join(&input.source_relative)).unwrap(),
    )
    .unwrap();
    db.conn.execute("INSERT INTO project_directory_moves(document_id,original_path,target_path,physical_identity,content_hash,version_number) VALUES (?1,?2,?3,?4,?5,?6)",params![id,db.encode_path_ref(&root.join(&input.source_relative)),db.encode_path_ref(&root.join(&input.target_relative)),physical,input.expected_content_hash,input.expected_version_number]).unwrap();
    db.conn.execute("INSERT INTO reviewed_file_moves(request_id,document_id,payload,state) VALUES (?1,?2,?3,'pending')",params![request,id,serde_json::to_string(input).unwrap()]).unwrap();
}
#[test]
fn reviewed_move_retains_history_and_replays_original_receipt() {
    let (_temp, db, root, input) = fixture();
    let history: Vec<(i64, String)> = db
        .conn
        .prepare("SELECT id,managed_path FROM document_versions WHERE document_id=?1")
        .unwrap()
        .query_map([&input.object.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let first = db.project_file_move_reviewed(&input, "request").unwrap();
    assert_eq!(first.relative_path, "to/file.md");
    assert_eq!(first.version_number, input.expected_version_number);
    assert_eq!(first.object.id, input.object.id);
    assert!(!root.join("from/file.md").exists());
    assert_eq!(
        db.project_file_move_reviewed(&input, "request").unwrap(),
        first
    );
    let after: Vec<(i64, String)> = db
        .conn
        .prepare("SELECT id,managed_path FROM document_versions WHERE document_id=?1")
        .unwrap()
        .query_map([&input.object.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(history, after);
    let mut different = input.clone();
    different.target_relative = "to/other.md".into();
    assert!(db
        .project_file_move_reviewed(&different, "request")
        .is_err());
}
#[test]
fn reviewed_move_refuses_occupied_target_without_intent() {
    let (_temp, db, root, input) = fixture();
    fs::write(root.join("to/file.md"), b"foreign").unwrap();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert_eq!(fs::read(root.join("to/file.md")).unwrap(), b"foreign");
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM project_directory_moves", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
#[test]
fn reviewed_move_cancels_preplacement_race_and_allows_fresh_request() {
    let (_temp, db, root, input) = fixture();
    pending(&db, &root, &input, "request");
    fs::write(root.join("to/file.md"), b"foreign").unwrap();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM project_directory_moves", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    fs::remove_file(root.join("to/file.md")).unwrap();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert!(db.project_file_move_reviewed(&input, "fresh").is_ok());
}
#[test]
fn reviewed_move_recovers_both_durable_pre_and_post_placement_states() {
    for placed in [false, true] {
        let (_temp, db, root, input) = fixture();
        pending(&db, &root, &input, "request");
        if placed {
            file_versions::move_exclusive(
                &root.join(&input.source_relative),
                &root.join(&input.target_relative),
            )
            .unwrap();
        }
        let result = db.project_file_move_reviewed(&input, "request").unwrap();
        assert_eq!(result.relative_path, "to/file.md");
        assert_eq!(
            db.project_file_move_reviewed(&input, "request").unwrap(),
            result
        );
    }
}
#[test]
fn ordinary_recovery_settles_reviewed_receipt_for_lost_response() {
    let (_temp, db, root, input) = fixture();
    pending(&db, &root, &input, "request");
    file_versions::move_exclusive(
        &root.join(&input.source_relative),
        &root.join(&input.target_relative),
    )
    .unwrap();
    db.directory_recover_move(&input.object).unwrap();
    assert_eq!(
        db.project_file_move_reviewed(&input, "request")
            .unwrap()
            .relative_path,
        "to/file.md"
    );
}
#[test]
fn reviewed_move_rejects_source_and_parent_replacements() {
    for replace_parent in [false, true] {
        let (_temp, db, root, input) = fixture();
        if replace_parent {
            fs::rename(root.join("to"), root.join("old-to")).unwrap();
            fs::create_dir(root.join("to")).unwrap();
        } else {
            fs::rename(root.join("from/file.md"), root.join("from/old.md")).unwrap();
            fs::write(root.join("from/file.md"), b"retained history").unwrap();
        }
        assert!(db.project_file_move_reviewed(&input, "request").is_err());
        assert!(!root.join("to/file.md").exists());
    }
}
#[test]
fn interrupted_parent_replacement_cancels_without_moving_into_foreign_directory() {
    let (_temp, db, root, input) = fixture();
    pending(&db, &root, &input, "request");
    fs::rename(root.join("to"), root.join("old-to")).unwrap();
    fs::create_dir(root.join("to")).unwrap();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert!(root.join("from/file.md").exists());
    assert!(!root.join("to/file.md").exists());
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM project_directory_moves", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
#[test]
fn current_editor_blocks_move_but_expired_generation_does_not() {
    let (_temp, db, root, input) = fixture();
    db.conn.execute("INSERT INTO file_working_sessions(session_id,document_id,generation,object,base_hash,name,bytes) VALUES ('s',?1,'g1',?2,?3,'file.md',?4)",params![input.object.id,serde_json::to_string(&input.object).unwrap(),input.expected_content_hash,b"retained history".as_slice()]).unwrap();
    assert!(db
        .project_file_move_reviewed(&input, "request")
        .unwrap_err()
        .to_string()
        .contains("保存并关闭"));
    assert!(root.join("from/file.md").exists());
    db.conn
        .execute("UPDATE file_working_sessions SET generation='expired'", [])
        .unwrap();
    assert!(db.project_file_move_reviewed(&input, "fresh").is_ok());
}

#[test]
fn database_failure_after_rename_is_pending_and_original_request_completes() {
    let (_temp, db, root, input) = fixture();
    db.conn.execute_batch("CREATE TEMP TRIGGER reject_move BEFORE UPDATE OF managed_path ON documents BEGIN SELECT RAISE(ABORT,'injected DB failure'); END;").unwrap();
    let error = db
        .project_file_move_reviewed(&input, "request")
        .unwrap_err();
    assert_eq!(FileServiceError::from_error(error).code, "move_pending");
    assert!(!root.join("from/file.md").exists());
    assert_eq!(
        fs::read(root.join("to/file.md")).unwrap(),
        b"retained history"
    );
    db.conn.execute_batch("DROP TRIGGER reject_move").unwrap();
    assert_eq!(
        db.project_file_move_reviewed(&input, "request")
            .unwrap()
            .relative_path,
        "to/file.md"
    );
}
#[test]
fn closed_workspace_fence_never_moves_reviewed_file() {
    let (_temp, mut db, root, input) = fixture();
    let fence = std::sync::Arc::new(crate::workspace_commit_fence::WorkspaceCommitFence::new());
    db.bind_file_commit_fence(fence.clone());
    fence.invalidate();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert!(root.join("from/file.md").exists());
    assert!(!root.join("to/file.md").exists());
}
#[test]
fn interrupted_source_replacement_is_cancelled_without_touching_foreign_bytes() {
    let (_temp, db, root, input) = fixture();
    pending(&db, &root, &input, "request");
    fs::rename(root.join("from/file.md"), root.join("from/original.md")).unwrap();
    fs::write(root.join("from/file.md"), b"foreign").unwrap();
    assert!(db.project_file_move_reviewed(&input, "request").is_err());
    assert_eq!(fs::read(root.join("from/file.md")).unwrap(), b"foreign");
    assert!(!root.join("to/file.md").exists());
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM project_directory_moves", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
        0
    );
}

#[test]
fn reopen_settles_prior_generation_only_and_reports_independent_failures() {
    for occupied in [false, true] {
        let (_temp, db, root, input) = fixture();
        pending(&db, &root, &input, "prior");
        let owner = file_id(&input.object).unwrap().0;
        if occupied {
            fs::write(root.join("to/file.md"), b"unrelated").unwrap();
        } else {
            fs::rename(root.join("from/file.md"), root.join("to/file.md")).unwrap();
        }
        assert!(db.recover_reviewed_moves(None, "g2").unwrap().is_empty());
        assert!(db.recover_reviewed_moves(owner, "g1").unwrap().is_empty());
        let results = db.recover_reviewed_moves(owner, "g2").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].error.is_some(), occupied);
        assert_eq!(results[0].destination, "to/file.md");
        assert!(db.recover_reviewed_moves(owner, "g2").unwrap().is_empty());
        if occupied {
            assert_eq!(fs::read(root.join("to/file.md")).unwrap(), b"unrelated");
            assert!(root.join("from/file.md").exists());
        } else {
            assert_eq!(
                db.project_file_move_reviewed(&input, "prior")
                    .unwrap()
                    .object
                    .id,
                input.object.id
            );
        }
    }
}

#[test]
fn reviewed_move_old_placed_asset_can_finish_but_new_asset_move_is_rejected() {
    let (_temp, db, root, mut input) = fixture();
    input.target_relative = "to/legacy.png".into();
    assert!(db.project_file_move_reviewed(&input, "new").is_err());
    assert!(root.join(&input.source_relative).exists());
    pending(&db, &root, &input, "prior");
    file_versions::move_exclusive(
        &root.join(&input.source_relative),
        &root.join(&input.target_relative),
    )
    .unwrap();
    db.directory_recover_move(&input.object).unwrap();
    let result = db.project_file_move_reviewed(&input, "prior").unwrap();
    assert_eq!(result.relative_path, input.target_relative);
    assert_eq!(result.version_number, input.expected_version_number);
    assert_eq!(fs::read(root.join(&input.target_relative)).unwrap(), b"retained history");
}
