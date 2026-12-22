use super::*;

fn missing() -> (tempfile::TempDir, Database, PathBuf, DirectoryFile) {
    let temp = tempfile::tempdir().unwrap();
    let mut db = Database::open(&temp.path().join("test.sqlite"), temp.path(), None).unwrap();
    db.bind_native_workspace("recovery-workspace").unwrap();
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Recovery".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let path = PathBuf::from(&project.root_path).join("original.txt");
    fs::write(&path, b"trusted history").unwrap();
    let file = db
        .project_file_register("recovery-workspace", project.id, "original.txt")
        .unwrap();
    fs::remove_file(&path).unwrap();
    db.directory_state(&file.object, "missing", "File removed")
        .unwrap();
    (temp, db, path, file)
}

#[test]
fn missing_recovery_restores_independent_bytes_without_new_version() {
    let (_temp, db, path, file) = missing();
    let result = db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap(),
        )
        .unwrap();
    assert_eq!(result.state, "ready");
    assert_eq!(result.object.id, file.object.id);
    assert_eq!(result.version_number, file.version_number);
    assert_eq!(fs::read(&path).unwrap(), b"trusted history");
    let stored: String = db
        .conn
        .query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=?2",
            params![file.object.id, file.version_number],
            |r| r.get(0),
        )
        .unwrap();
    let snapshot = db.decode_path_ref(&stored);
    assert_ne!(
        file_versions::path_identity(&path).unwrap(),
        file_versions::path_identity(&snapshot).unwrap()
    );
}

#[test]
fn missing_recovery_preserves_occupied_target() {
    let (_temp, db, path, file) = missing();
    fs::write(&path, b"foreign bytes").unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert_eq!(fs::read(path).unwrap(), b"foreign bytes");
}

#[test]
fn missing_recovery_rejects_corrupt_history_and_can_retry() {
    let (_temp, db, path, file) = missing();
    let stored: String = db
        .conn
        .query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=?2",
            params![file.object.id, file.version_number],
            |r| r.get(0),
        )
        .unwrap();
    let snapshot = db.decode_path_ref(&stored);
    fs::write(&snapshot, b"corrupt").unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.exists());
    fs::write(snapshot, b"trusted history").unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_ok());
}

#[test]
fn missing_recovery_rejects_stale_baseline_and_wrong_owner() {
    let (_temp, db, path, file) = missing();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number + 1,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(db
        .project_file_recover_missing(&file.object, file.version_number, "sha256:wrong")
        .is_err());
    let mut foreign = file.object.clone();
    foreign.scope = crate::agent::models::Scope::Workspace;
    assert!(db
        .project_file_recover_missing(
            &foreign,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.exists());
}

#[test]
fn missing_recovery_does_not_recreate_disconnected_parent() {
    let (_temp, db, path, file) = missing();
    fs::rename(
        path.parent().unwrap(),
        path.parent().unwrap().with_extension("disconnected"),
    )
    .unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.parent().unwrap().exists());
}

#[cfg(unix)]
#[test]
fn missing_recovery_rejects_symbolic_target_and_history() {
    let (temp, db, path, file) = missing();
    let foreign = temp.path().join("foreign.txt");
    fs::write(&foreign, b"foreign").unwrap();
    std::os::unix::fs::symlink(&foreign, &path).unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    fs::remove_file(&path).unwrap();
    let stored: String = db
        .conn
        .query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=?2",
            params![file.object.id, file.version_number],
            |r| r.get(0),
        )
        .unwrap();
    let snapshot = db.decode_path_ref(&stored);
    fs::remove_file(&snapshot).unwrap();
    std::os::unix::fs::symlink(&foreign, snapshot).unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.exists());
    assert_eq!(fs::read(foreign).unwrap(), b"foreign");
}

#[test]
fn missing_recovery_rejects_pending_directory_write() {
    let (_temp, db, path, file) = missing();
    db.conn
        .execute(
            "INSERT INTO project_directory_metadata_intents(document_id,payload) VALUES (?1,'{}')",
            [&file.object.id],
        )
        .unwrap();
    assert!(db
        .directory_has_pending_write(file.object.id.parse().unwrap())
        .unwrap());
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.exists());
}

#[test]
fn missing_recovery_preserves_unarchived_working_copy() {
    let (_temp, db, path, file) = missing();
    let identity: String = db
        .conn
        .query_row(
            "SELECT physical_identity FROM project_directory_files WHERE document_id=?1",
            [&file.object.id],
            |r| r.get(0),
        )
        .unwrap();
    let state = serde_json::json!({"revision": 2, "hash": file.content_hash, "identity": serde_json::from_str::<serde_json::Value>(&identity).unwrap(), "activity": 1, "pending": true});
    db.conn.execute("INSERT INTO file_working_contents(document_id,state,bytes,journal) VALUES (?1,?2,?3,NULL)", params![file.object.id, state.to_string(), b"working copy".as_slice()]).unwrap();
    assert!(db
        .project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap()
        )
        .is_err());
    assert!(!path.exists());
    let bytes: Vec<u8> = db
        .conn
        .query_row(
            "SELECT bytes FROM file_working_contents WHERE document_id=?1",
            [&file.object.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(bytes, b"working copy");
}

#[test]
fn published_recovery_after_database_failure_can_be_confirmed_without_overwriting() {
    let (_temp, db, path, file) = missing();
    db.conn
        .execute_batch(
            "CREATE TEMP TRIGGER fail_finish BEFORE UPDATE ON project_directory_files
        BEGIN SELECT RAISE(ABORT,'test interrupted commit'); END;",
        )
        .unwrap();
    let recover = || {
        db.project_file_recover_missing(
            &file.object,
            file.version_number,
            file.content_hash.as_deref().unwrap(),
        )
    };
    assert!(recover().is_err());
    db.conn.execute_batch("DROP TRIGGER fail_finish").unwrap();
    let identity = file_versions::path_identity(&path).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"trusted history");
    assert_eq!(
        db.project_file_resolve(&file.object).unwrap().state,
        "missing"
    );
    assert!(recover().is_err());
    let confirmed = db
        .project_file_reconcile(
            &file.object,
            &file.relative_path,
            file.version_number,
            file.content_hash.as_deref(),
            "location",
        )
        .unwrap();
    assert_eq!(confirmed.state, "ready");
    assert_eq!(confirmed.version_number, file.version_number);
    assert_eq!(file_versions::path_identity(&path).unwrap(), identity);
}

#[cfg(unix)]
#[test]
fn missing_history_cannot_be_reclaimed_by_replacing_a_symlink() {
    let (_temp, db, path, file) = missing();
    std::os::unix::fs::symlink("untrusted", &path).unwrap();
    let _ = db.project_file_resolve(&file.object);
    fs::remove_file(&path).unwrap();
    fs::write(&path, b"different").unwrap();
    let current = db.project_file_resolve(&file.object).unwrap();
    assert_eq!(current.state, "missing");
    assert_eq!(current.content_hash, file.content_hash);
    assert_eq!(current.version_number, file.version_number);
}
