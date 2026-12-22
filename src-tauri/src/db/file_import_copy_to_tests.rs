use super::*;

#[test]
fn copy_to_import_journal_recovers_nested_owned_target_and_retains_replaced_parent() {
    for replaced in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (_, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
        let db = Database::open(&paths.db_path, root.path(), None).unwrap();
        let owner_root = db.ensure_file_scope_root(None).unwrap();
        let parent = owner_root.join("nested");
        fs::create_dir(&parent).unwrap();
        let parent_identity = crate::db::file_drop_plan::source_stamp(&parent).unwrap();
        let target = parent.join("copy.txt");
        fs::write(&target, b"owned captured bytes").unwrap();
        let request_id = token();
        let directory = root
            .path()
            .join(IMPORT_JOURNALS)
            .join(format!("workspace-{request_id}"));
        fs::create_dir_all(&directory).unwrap();
        let journal = ImportJournal {
            schema_version: 1,
            first_snapshot: None,
            workspace_id: db.native_workspace_id.clone(),
            request_id,
            project_id: None,
            document_id: 1,
            name: "copy.txt".into(),
            parent: Some(ImportParent {
                relative: "nested".into(),
                identity: parent_identity,
            }),
            target: relative(root.path(), &target).unwrap(),
            source_ref: String::new(),
            mime_type: "text/plain".into(),
            content_hash: checksum(&target).unwrap(),
            identity: path_identity(&target).unwrap(),
            adopt_existing: false,
            storage_mode: "managed_copy".into(),
            is_starred: false,
            tag_ids: vec![],
            agent_intent: None,
        };
        if replaced {
            fs::rename(&parent, owner_root.join("retained")).unwrap();
            fs::create_dir(&parent).unwrap();
            fs::write(&target, b"foreign user bytes").unwrap();
            assert!(db.file_import_recover(&directory, &journal).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"foreign user bytes");
            assert_eq!(
                fs::read(owner_root.join("retained/copy.txt")).unwrap(),
                b"owned captured bytes"
            );
            assert!(directory.exists());
            fs::write(
                directory.join("journal.json"),
                serde_json::to_vec(&journal).unwrap(),
            )
            .unwrap();
            // A foreign live path must not prevent an unrelated File from recovering.
            db.file_import_recover_pending().unwrap();
            db.file_version_recover_pending().unwrap();
            assert!(root
                .path()
                .join(".project-mind/file-import-conflicts")
                .join(directory.file_name().unwrap())
                .join("journal.json")
                .is_file());
            assert_eq!(fs::read(&target).unwrap(), b"foreign user bytes");
            assert_eq!(
                fs::read(owner_root.join("retained/copy.txt")).unwrap(),
                b"owned captured bytes"
            );
        } else {
            db.file_import_recover(&directory, &journal).unwrap();
            assert!(!target.exists());
            assert!(!directory.exists());
        }
    }
}

#[test]
fn occupied_before_placement_only_clears_staging_and_does_not_block_other_imports() {
    let root = tempfile::tempdir().unwrap();
    let (_, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
    let db = Database::open(&paths.db_path, root.path(), None).unwrap();
    let parent = db.ensure_file_scope_root(None).unwrap();
    let target = parent.join("occupied.txt");
    let request_id = token();
    let directory = root
        .path()
        .join(IMPORT_JOURNALS)
        .join(format!("workspace-{request_id}"));
    fs::create_dir_all(&directory).unwrap();
    let staged = directory.join("new.bin");
    fs::write(&staged, b"copy").unwrap();
    let journal = ImportJournal {
        schema_version: 1,
        first_snapshot: None,
        workspace_id: db.native_workspace_id.clone(),
        request_id,
        project_id: None,
        document_id: 1,
        name: "occupied.txt".into(),
        parent: Some(ImportParent {
            relative: String::new(),
            identity: crate::db::file_drop_plan::source_stamp(&parent).unwrap(),
        }),
        target: relative(root.path(), &target).unwrap(),
        source_ref: String::new(),
        mime_type: "text/plain".into(),
        content_hash: checksum(&staged).unwrap(),
        identity: path_identity(&staged).unwrap(),
        adopt_existing: false,
        storage_mode: "managed_copy".into(),
        is_starred: false,
        tag_ids: vec![],
        agent_intent: None,
    };
    fs::write(
        directory.join("journal.json"),
        serde_json::to_vec(&journal).unwrap(),
    )
    .unwrap();
    fs::write(&target, b"unrelated").unwrap();
    db.file_import_recover_pending().unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"unrelated");
    assert!(!directory.exists());
    db.file_version_recover_pending().unwrap();
}
