use super::*;
#[test]
fn directory_patch_cas_replay_no_change_and_immutable_v1() {
    let root = tempfile::tempdir().unwrap();
    let (metadata, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
    let mut db = crate::workspace_initialization::open_workspace_database(
        &paths.db_path,
        root.path(),
        None,
        &metadata.workspace_id,
    )
    .unwrap()
    .db;
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Patch".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let live = Path::new(&project.root_path).join("report.txt");
    fs::write(&live, b"original").unwrap();
    let first = db
        .project_file_register(&metadata.workspace_id, project.id, "report.txt")
        .unwrap();
    let binding = WorkspaceBinding {
        workspace_id: metadata.workspace_id,
        generation: "real-open".into(),
    };
    let grant = "abcdefabcdefabcdefabcdefabcdefab";
    let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    db.agent_connection_create(
        &binding,
        &crate::agent::connections::ConnectionCreateInput {
            all_projects: false,
            client_label: "Patch".into(),
            workspace_content: false,
            project_ids: vec![project.id],
            write_operations: vec!["file.update".into()],
        },
        grant,
        token,
    )
    .unwrap();
    let request = db
        .agent_connection_authenticate(&binding, grant, token, "patch-directory")
        .unwrap();
    let hash = |bytes: &[u8]| format!("sha256:{:x}", Sha256::digest(bytes));
    let update = FileVersionUpdate {
        object: first.object.clone(),
        expected_version_number: first.version_number,
        expected_content_hash: first.content_hash.clone().unwrap(),
        new_content_hash: hash(b"patched"),
    };
    let fence = crate::workspace_commit_fence::WorkspaceCommitFence::new();
    let patch_hash = hash(b"patch intent");
    let result = db
        .file_version_patch_registered_bound(
            &request,
            &binding,
            &update,
            &patch_hash,
            b"patched",
            &fence,
        )
        .unwrap();
    assert!(!result.receipt.no_change);
    assert_eq!(fs::read(&live).unwrap(), b"patched");
    let replay = db
        .file_version_patch_registered_bound(
            &request,
            &binding,
            &update,
            &patch_hash,
            b"patched",
            &fence,
        )
        .unwrap();
    assert!(!replay.committed);
    assert_eq!(replay.receipt.version_number, result.receipt.version_number);
    let stale = db
        .agent_connection_authenticate(&binding, grant, token, "patch-stale")
        .unwrap();
    assert!(db
        .file_version_patch_registered_bound(
            &stale,
            &binding,
            &update,
            &patch_hash,
            b"patched",
            &fence
        )
        .is_err());
    let current = db.project_file_resolve(&first.object).unwrap();
    let same = FileVersionUpdate {
        expected_version_number: current.version_number,
        expected_content_hash: current.content_hash.clone().unwrap(),
        ..update
    };
    let request = db
        .agent_connection_authenticate(&binding, grant, token, "patch-no-change")
        .unwrap();
    assert!(
        db.file_version_patch_registered_bound(
            &request,
            &binding,
            &same,
            &hash(b"no-change"),
            b"patched",
            &fence
        )
        .unwrap()
        .receipt
        .no_change
    );
    let closed = crate::workspace_commit_fence::WorkspaceCommitFence::new();
    closed.invalidate();
    let request = db
        .agent_connection_authenticate(&binding, grant, token, "patch-closed")
        .unwrap();
    let rejected = FileVersionUpdate {
        new_content_hash: hash(b"rejected"),
        ..same
    };
    assert!(db
        .file_version_patch_registered_bound(
            &request,
            &binding,
            &rejected,
            &hash(b"closed"),
            b"rejected",
            &closed
        )
        .is_err());
    assert_eq!(fs::read(&live).unwrap(), b"patched");
    assert!(fs::read_dir(live.parent().unwrap())
        .unwrap()
        .all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".pm-restore-")));
    db.agent_connection_revoke(&binding, grant).unwrap();
    assert!(db
        .file_version_patch_registered_bound(
            &request,
            &binding,
            &rejected,
            &hash(b"revoked"),
            b"rejected",
            &fence
        )
        .is_err());
    assert_eq!(fs::read(&live).unwrap(), b"patched");
    let v1 = db
        .conn
        .query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=1",
            [first.object.id.parse::<i64>().unwrap()],
            |r| r.get::<_, String>(0),
        )
        .unwrap();
    assert_eq!(fs::read(db.decode_path_ref(&v1)).unwrap(), b"original");
}
