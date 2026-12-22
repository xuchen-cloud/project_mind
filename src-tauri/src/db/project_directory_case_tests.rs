use super::*;
fn fixture() -> (tempfile::TempDir, Database, i64, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let mut db = Database::open(&root.path().join("test.sqlite"), root.path(), None).unwrap();
    db.bind_native_workspace("wp1-workspace").unwrap();
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Case rename".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    (root, db, project.id, PathBuf::from(project.root_path))
}
#[test]
fn case_rename_preserves_file_and_history() {
    let (_temp, db, project, root) = fixture();
    fs::write(root.join("report.txt"), b"original").unwrap();
    let first = db
        .project_file_register("wp1-workspace", project, "report.txt")
        .unwrap();
    let moved = db
        .project_file_rename(
            &first.object,
            "Report.txt",
            first.version_number,
            first.content_hash.as_deref().unwrap(),
        )
        .unwrap();
    assert_eq!(moved.object, first.object);
    assert_eq!(moved.version_number, first.version_number);
    assert_eq!(moved.content_hash, first.content_hash);
    assert_eq!(moved.relative_path, "Report.txt");
    assert_eq!(
        db.project_file_resolve(&first.object)
            .unwrap()
            .version_number,
        first.version_number
    );
}
#[test]
fn case_rename_denied_move_clears_intent() {
    let (_temp, db, project, root) = fixture();
    fs::write(root.join("report.txt"), b"original").unwrap();
    let first = db
        .project_file_register("wp1-workspace", project, "report.txt")
        .unwrap();
    FAIL_NEXT_DIRECTORY_MOVE.with(|fail| fail.set(true));
    assert!(db
        .project_file_rename(
            &first.object,
            "Report.txt",
            first.version_number,
            first.content_hash.as_deref().unwrap()
        )
        .is_err());
    let count: i64 = db
        .conn
        .query_row("SELECT count(*) FROM project_directory_moves", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(
        db.project_file_resolve(&first.object)
            .unwrap()
            .relative_path,
        "report.txt"
    );
}
#[test]
fn case_rename_recovers_durable_intent_before_and_after_move() {
    for moved in [false, true] {
        let (_temp, db, project, root) = fixture();
        let source = root.join("report.txt");
        let target = root.join("Report.txt");
        fs::write(&source, b"original").unwrap();
        let first = db
            .project_file_register("wp1-workspace", project, "report.txt")
            .unwrap();
        let physical =
            serde_json::to_string(&file_versions::path_identity(&source).unwrap()).unwrap();
        db.conn.execute("INSERT INTO project_directory_moves(document_id,original_path,target_path,physical_identity,content_hash,version_number) VALUES (?1,?2,?3,?4,?5,?6)", params![first.object.id.parse::<i64>().unwrap(),db.encode_path_ref(&source),db.encode_path_ref(&target),physical,first.content_hash,first.version_number]).unwrap();
        if moved {
            directory_move_exclusive(&source, &target).unwrap();
        }
        let recovered = db.project_file_resolve(&first.object).unwrap();
        assert_eq!(recovered.relative_path, "Report.txt");
        assert_eq!(recovered.version_number, first.version_number);
        assert_eq!(recovered.object, first.object);
        assert_eq!(fs::read(&target).unwrap(), b"original");
    }
}

#[test]
fn case_alias_rejects_separate_hard_link_entries() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("report.txt");
    let target = root.path().join("Report.txt");
    fs::write(&source, b"case identity").unwrap();
    let other = root.path().join("other.txt");
    fs::hard_link(&source, &other).unwrap();
    assert!(directory_case_alias(&source, &other).unwrap().is_none());
    if target.exists() {
        assert!(directory_case_alias(&source, &target).unwrap().is_some());
    } else {
        fs::hard_link(&source, &target).unwrap();
        assert!(directory_case_alias(&source, &target).unwrap().is_none());
    }
}

#[test]
fn case_only_exclusive_move_retains_physical_identity() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("report.txt");
    let target = root.path().join("Report.txt");
    fs::write(&source, b"original bytes").unwrap();
    let identity = file_versions::path_identity(&source).unwrap();
    directory_move_exclusive(&source, &target).unwrap();
    assert_eq!(file_versions::path_identity(&target).unwrap(), identity);
    assert_eq!(fs::read(&target).unwrap(), b"original bytes");
    let names = fs::read_dir(root.path())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect::<Vec<_>>();
    assert_eq!(names, vec![std::ffi::OsString::from("Report.txt")]);
}
