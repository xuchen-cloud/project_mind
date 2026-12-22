use super::*;
fn fixture() -> (tempfile::TempDir, Database, i64, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let mut db = Database::open(&temp.path().join("test.sqlite"), temp.path(), None).unwrap();
    db.bind_native_workspace("drop-plan").unwrap();
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Plan".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let root = PathBuf::from(project.root_path);
    (temp, db, project.id, root)
}
#[test]
fn plan_is_read_only_preorder_and_preserves_empty_directories() {
    let (temp, db, project, root) = fixture();
    let source = temp.path().join("source");
    fs::create_dir(&source).unwrap();
    fs::create_dir(source.join("empty")).unwrap();
    fs::write(source.join("note.md"), b"note").unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![source.to_string_lossy().into_owned()],
        )
        .unwrap();
    assert_eq!(
        plan.entries
            .iter()
            .map(|e| e.relative_path.as_str())
            .collect::<Vec<_>>(),
        vec!["source", "source/empty", "source/note.md"]
    );
    assert!(plan.entries.iter().all(|e| e.problem.is_none()));
    assert!(!root.join("source").exists());
    assert_eq!(
        checked_parent(&db, Some(project), "", &plan.parent_identity).unwrap(),
        root
    );
}
#[test]
fn directory_conflicts_apply_only_to_top_and_reserve_batch_names() {
    let (temp, db, project, root) = fixture();
    let source = temp.path().join("folder");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("note"), b"one").unwrap();
    fs::create_dir(root.join("folder")).unwrap();
    fs::create_dir(root.join("folder (2)")).unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![
                source.to_string_lossy().into_owned(),
                source.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
    assert_eq!(
        plan.entries[0].conflict.as_ref().unwrap().suggested_name,
        "folder (3)"
    );
    assert!(plan.entries[1].conflict.is_none());
    assert_eq!(
        plan.entries[2].conflict.as_ref().unwrap().suggested_name,
        "folder (4)"
    );
    assert!(plan.entries[0].conflict.as_ref().unwrap().update.is_none());
}
#[test]
fn missing_workspace_root_uses_empty_token_without_materializing() {
    let (_temp, db, _project, _root) = fixture();
    let root = db.file_scope_root(None).unwrap();
    if root.exists() {
        fs::remove_dir(&root).unwrap();
    }
    let plan = db.file_drop_plan(None, "", vec![]).unwrap();
    assert_eq!(plan.parent_identity, "");
    assert!(!root.exists());
    assert_eq!(checked_parent(&db, None, "", "").unwrap(), root);
    fs::create_dir(&root).unwrap();
    assert!(checked_parent(&db, None, "", "").is_err());
}
#[test]
fn stamp_tracks_file_changes_but_directory_contents_do_not_change_identity() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("file");
    fs::write(&file, b"a").unwrap();
    let before = source_stamp(&file).unwrap();
    let directory = source_stamp(temp.path()).unwrap();
    fs::write(&file, b"longer").unwrap();
    assert_ne!(source_stamp(&file).unwrap(), before);
    assert_eq!(source_stamp(temp.path()).unwrap(), directory);
}
#[test]
fn plan_reports_oversize_hidden_and_recursive_sources() {
    let (temp, db, project, root) = fixture();
    let large = temp.path().join("large.bin");
    fs::File::create(&large)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    let hidden = temp.path().join(".hidden");
    fs::write(&hidden, b"secret").unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![
                large.to_string_lossy().into_owned(),
                hidden.to_string_lossy().into_owned(),
                root.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
    assert_eq!(plan.entries.len(), 3, "{:?}", plan.entries);
    assert!(plan.entries[0]
        .problem
        .as_deref()
        .unwrap()
        .contains("100 MiB"));
    assert!(plan.entries[1].problem.as_deref().unwrap().contains("隐藏"));
    assert!(plan.entries[2].problem.as_deref().unwrap().contains("循环"));
    assert!(checked_parent(&db, Some(project), "../escape", "").is_err());
}
#[cfg(unix)]
#[test]
fn links_are_individual_problems_and_never_update_targets() {
    let (temp, db, project, root) = fixture();
    let file = temp.path().join("source");
    fs::write(&file, b"source").unwrap();
    let link = temp.path().join("link");
    std::os::unix::fs::symlink(&file, &link).unwrap();
    fs::write(root.join("link"), b"target").unwrap();
    let plan = db
        .file_drop_plan(Some(project), "", vec![link.to_string_lossy().into_owned()])
        .unwrap();
    assert!(plan.entries[0].problem.is_some());
    assert!(plan.entries[0].conflict.as_ref().unwrap().update.is_none());
    assert!(source_stamp(&link).is_err());
}
#[test]
fn registered_file_conflict_offers_update_but_self_does_not() {
    let (temp, db, project, root) = fixture();
    let target = root.join("same.md");
    fs::write(&target, b"old").unwrap();
    db.project_file_register("drop-plan", project, "same.md")
        .unwrap();
    let source = temp.path().join("same.md");
    fs::write(&source, b"new").unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![source.to_string_lossy().into_owned()],
        )
        .unwrap();
    assert!(matches!(
        plan.entries[0].conflict.as_ref().unwrap().update,
        Some(DropTarget::Update { .. })
    ));
    let own = db
        .file_drop_plan(
            Some(project),
            "",
            vec![target.to_string_lossy().into_owned()],
        )
        .unwrap();
    assert!(own.entries[0].conflict.as_ref().unwrap().update.is_none());
}

#[test]
fn imported_copy_can_be_updated_without_waiting_for_directory_registration() {
    let (temp, mut db, project, _root) = fixture();
    let first = temp.path().join("repeat.md");
    fs::write(&first, b"first").unwrap();
    let imported = db
        .document_import(crate::models::DocumentImportInput {
            project_id: Some(project),
            source_path: first.to_string_lossy().into_owned(),
            is_starred: false,
            tag_ids: None,
        })
        .unwrap();
    fs::write(&first, b"second").unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![
                first.to_string_lossy().into_owned(),
                first.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
    assert!(
        matches!(plan.entries[0].conflict.as_ref().unwrap().update,Some(DropTarget::Update{document_id,..}) if document_id==imported.id)
    );
    assert!(plan.entries[1].conflict.as_ref().unwrap().update.is_none());
}
#[test]
fn missing_registered_names_and_future_batch_names_are_reserved() {
    let (temp, db, project, root) = fixture();
    fs::write(root.join("name.md"), b"old").unwrap();
    db.project_file_register("drop-plan", project, "name.md")
        .unwrap();
    fs::remove_file(root.join("name.md")).unwrap();
    let source = temp.path().join("name.md");
    let second = temp.path().join("name (2).md");
    fs::write(&source, b"new").unwrap();
    fs::write(&second, b"new").unwrap();
    let plan = db
        .file_drop_plan(
            Some(project),
            "",
            vec![
                source.to_string_lossy().into_owned(),
                second.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
    assert_eq!(
        plan.entries[0].conflict.as_ref().unwrap().suggested_name,
        "name (3).md"
    );
    assert!(plan.entries[0].conflict.as_ref().unwrap().update.is_none());
    assert!(plan.entries[1].conflict.is_none());
}
#[test]
fn missing_project_root_is_not_a_creation_target() {
    let (_temp, db, project, root) = fixture();
    fs::rename(&root, root.with_extension("offline")).unwrap();
    assert!(db.file_drop_plan(Some(project), "", vec![]).is_err());
    assert!(checked_parent(&db, Some(project), "", "").is_err());
    assert!(!root.exists());
}
