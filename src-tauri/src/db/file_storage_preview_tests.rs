use super::Database;
use crate::agent::{
    access::{Caller, RequestContext, ScopeGrant},
    errors::ErrorCode,
    models::{ObjectRef, Scope, WorkspaceBinding},
};
use crate::db::{file_versions, project_directory_files::DirectoryFile};
use rusqlite::params;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

struct Fixture {
    _temp: tempfile::TempDir,
    db: Database,
    binding: WorkspaceBinding,
    request: RequestContext,
    project: i64,
    other_project: i64,
}
fn fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let (metadata, paths) = crate::workspace::create_workspace(&root, "password").unwrap();
    let mut db = Database::open(&paths.db_path, &root, None).unwrap();
    db.bind_file_commit_fence(Arc::new(
        crate::workspace_commit_fence::WorkspaceCommitFence::new(),
    ));
    let project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Preview".into(),
            summary: None,
            status: None,
        })
        .unwrap()
        .id;
    let other_project = db
        .project_create(crate::models::ProjectCreateInput {
            name: "Other".into(),
            summary: None,
            status: None,
        })
        .unwrap()
        .id;
    let binding = WorkspaceBinding {
        workspace_id: metadata.workspace_id,
        generation: "storage-preview".into(),
    };
    let request = RequestContext {
        binding: binding.clone(),
        request_id: "storage-preview".into(),
        caller: Caller::Gui,
        scope_grant: ScopeGrant {
            workspace_id: binding.workspace_id.clone(),
            workspace_content: false,
            project_ids: vec![project],
            operations: vec!["source.read".into()],
            object_keys: None,
        },
    };
    Fixture {
        _temp: temp,
        db,
        binding,
        request,
        project,
        other_project,
    }
}
fn register(f: &Fixture, owner: Option<i64>, relative: &str, bytes: &[u8]) -> DirectoryFile {
    let root = f.db.ensure_file_scope_root(owner).unwrap();
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, bytes).unwrap();
    f.db.project_file_register(&f.binding.workspace_id, owner, relative)
        .unwrap()
}
fn id(file: &DirectoryFile) -> i64 {
    file.object.id.parse().unwrap()
}
fn version_path(f: &Fixture, file: &DirectoryFile, number: u32) -> PathBuf {
    let stored: String = f
        .db
        .conn
        .query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=?2",
            params![id(file), number],
            |r| r.get(0),
        )
        .unwrap();
    f.db.decode_path_ref(&stored)
}
fn append_version(
    f: &Fixture,
    file: &DirectoryFile,
    number: u32,
    bytes: &[u8],
) -> (i64, PathBuf, String) {
    let doc = f.db.document_record(id(file)).unwrap();
    let history = Path::new(&doc.history_dir_path);
    fs::create_dir_all(history).unwrap();
    let path = history.join(format!("preview-v{number}"));
    fs::write(&path, bytes).unwrap();
    let hash = file_versions::checksum(&path).unwrap();
    f.db.conn.execute("INSERT INTO document_versions(document_id,version_number,name,source_path,managed_path,created_at) VALUES (?1,?2,'sample.txt','',?3,'fixture')",params![doc.id,number,f.db.encode_path_ref(&path)]).unwrap();
    let version = f.db.conn.last_insert_rowid();
    f.db.conn.execute("INSERT INTO source_file_version_hashes(document_version_id,content_hash) VALUES (?1,?2)",params![version,hash]).unwrap();
    f.db.conn.execute("UPDATE documents SET current_version_number=?1,version_count=version_count+1 WHERE id=?2",params![number,doc.id]).unwrap();
    (version, path, hash)
}
fn schema(f: &Fixture) -> Vec<(String, String, Option<String>)> {
    f.db.conn
        .prepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}
#[test]
fn storage_preview_counts_real_bytes_in_actual_project_without_modifying_storage() {
    let f = fixture();
    let file = register(&f, Some(f.project), "sample.txt", b"original");
    register(
        &f,
        Some(f.other_project),
        "sample.txt",
        b"other owner has much more content",
    );
    register(&f, None, "workspace.txt", b"workspace is separate");
    let original = PathBuf::from(f.db.document_record(id(&file)).unwrap().managed_path);
    let archive = version_path(&f, &file, 1);
    assert_ne!(
        file_versions::path_identity(&original).unwrap(),
        file_versions::path_identity(&archive).unwrap()
    );
    let before = f.db.conn.total_changes();
    let before_schema = schema(&f);
    let original_bytes = fs::read(&original).unwrap();
    let history_bytes = fs::read(&archive).unwrap();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!(report.document_count, 1);
    assert_eq!(report.version_count, 1);
    assert_eq!(report.original_bytes, 8);
    assert_eq!(report.history_bytes, 8);
    assert_eq!(report.working_bytes, 0);
    assert_eq!(report.current_count, 1);
    assert_eq!(report.other_count, 0);
    assert_eq!(
        (
            report.missing_count,
            report.unavailable_count,
            report.shared_count
        ),
        (0, 0, 0)
    );
    assert_eq!(f.db.conn.total_changes(), before);
    assert_eq!(schema(&f), before_schema);
    assert_eq!(fs::read(original).unwrap(), original_bytes);
    assert_eq!(fs::read(archive).unwrap(), history_bytes);
}
#[test]
fn storage_preview_rejects_cross_scope_missing_permission_non_gui_and_stale_binding() {
    let f = fixture();
    register(&f, Some(f.project), "visible.txt", b"data");
    assert_eq!(
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.other_project))
            .unwrap_err()
            .code,
        ErrorCode::ScopeDenied
    );
    assert!(f
        .db
        .file_storage_preview(&f.request, &f.binding, None)
        .is_err());
    let mut denied = f.request.clone();
    denied.scope_grant.operations.clear();
    assert!(f
        .db
        .file_storage_preview(&denied, &f.binding, Some(f.project))
        .is_err());
    let mut connection = f.request.clone();
    connection.caller = Caller::Connection {
        grant_id: "not-gui".into(),
    };
    assert!(f
        .db
        .file_storage_preview(&connection, &f.binding, Some(f.project))
        .is_err());
    let mut stale = f.binding.clone();
    stale.generation = "reopened".into();
    assert_eq!(
        f.db.file_storage_preview(&f.request, &stale, Some(f.project))
            .unwrap_err()
            .code,
        ErrorCode::WorkspaceChanged
    );
    let mut request = f.request.clone();
    request.scope_grant.workspace_content = true;
    request.scope_grant.project_ids.clear();
    register(&f, None, "workspace.txt", b"scope");
    let report =
        f.db.file_storage_preview(&request, &f.binding, None)
            .unwrap();
    assert_eq!(report.document_count, 1);
    assert_eq!(report.original_bytes, 5);
}
#[test]
fn storage_preview_deduplicates_physical_originals_before_history_despite_same_names() {
    let f = fixture();
    let first = register(&f, Some(f.project), "one/same.txt", b"same");
    let second = register(&f, Some(f.project), "two/same.txt", b"second");
    let first_live = PathBuf::from(f.db.document_record(id(&first)).unwrap().managed_path);
    let second_live = PathBuf::from(f.db.document_record(id(&second)).unwrap().managed_path);
    let first_history = version_path(&f, &first, 1);
    let second_history = version_path(&f, &second, 1);
    fs::remove_file(&second_live).unwrap();
    fs::hard_link(&first_live, &second_live).unwrap();
    fs::remove_file(&first_history).unwrap();
    fs::hard_link(&first_live, &first_history).unwrap();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!((report.document_count, report.version_count), (2, 2));
    assert_eq!(report.original_bytes, 4);
    assert_eq!(
        report.history_bytes,
        fs::metadata(second_history).unwrap().len()
    );
    assert_eq!(
        report.shared_count, 2,
        "second original and first history each repeat an existing physical identity"
    );
}
#[test]
fn storage_preview_deduplicates_missing_and_unavailable_paths_and_protects_recovery_versions() {
    let f = fixture();
    let missing = register(&f, Some(f.project), "missing.txt", b"lost");
    let broken = register(&f, Some(f.project), "broken.txt", b"archive");
    let missing_live = PathBuf::from(f.db.document_record(id(&missing)).unwrap().managed_path);
    fs::remove_file(&missing_live).unwrap();
    // The same absent path appears as an original and as its version: one missing path.
    f.db.conn
        .execute(
            "UPDATE document_versions SET managed_path=?1 WHERE document_id=?2",
            params![f.db.encode_path_ref(&missing_live), id(&missing)],
        )
        .unwrap();
    let broken_history = version_path(&f, &broken, 1);
    fs::remove_file(&broken_history).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        f.db.document_record(id(&broken)).unwrap().managed_path,
        &broken_history,
    )
    .unwrap();
    #[cfg(not(unix))]
    fs::create_dir(&broken_history).unwrap();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!(report.missing_count, 1);
    assert_eq!(report.unavailable_count, 1);
    assert_eq!(report.recovery_count, 2);
    assert_eq!(report.other_count, 0);
}
#[test]
fn storage_preview_counts_both_working_tables_and_keeps_pending_recovery_versions() {
    let f = fixture();
    let file = register(&f, Some(f.project), "working.txt", b"base");
    let mut writer = f.request.clone();
    writer.scope_grant.operations.push("file.update".into());
    writer.request_id = "open-working".into();
    let opened =
        f.db.file_working_begin_session(&writer, &f.binding, &file.object)
            .unwrap();
    let session = crate::file_working::WorkingSession {
        object: file.object.clone(),
        session_id: opened.session_id,
    };
    writer.request_id = "save-working".into();
    f.db.file_working_save(
        &writer,
        &f.binding,
        &session,
        opened.status.revision,
        &opened.status.content_hash,
        &serde_json::json!({"text":"pending"}),
        b"pending",
        1,
    )
    .unwrap();
    writer.request_id = "second-session".into();
    f.db.file_working_begin_session(&writer, &f.binding, &file.object)
        .unwrap();
    let before = f.db.conn.total_changes();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!(report.working_bytes, 7 + 4 + 7);
    assert_eq!(report.recovery_count, 1);
    assert_eq!(report.current_count, 1);
    assert_eq!(f.db.conn.total_changes(), before);
}
#[test]
fn storage_preview_retention_flags_overlap_and_references_match_object_and_hash() {
    let f = fixture();
    let file = register(&f, Some(f.project), "protected.txt", b"first");
    let (_, _, second_hash) = append_version(&f, &file, 2, b"second");
    let (_, _, third_hash) = append_version(&f, &file, 3, b"third");
    append_version(&f, &file, 4, b"unmarked");
    // Deliberately make the authoritative current pointer differ from MAX(version_number).
    f.db.conn
        .execute(
            "UPDATE documents SET current_version_number=2 WHERE id=?1",
            [id(&file)],
        )
        .unwrap();
    f.db.conn.execute("UPDATE document_versions SET display_name='Important named version',is_important=1 WHERE document_id=?1 AND version_number=1",[id(&file)]).unwrap();
    let key = file.object.key().unwrap();
    f.db.conn.execute("INSERT INTO content_reference_edges(source_object_key,target_object_key,relation,target_revision) VALUES ('consumer',?1,'internal_reference',?2)",params![key,second_hash]).unwrap();
    f.db.conn.execute("INSERT INTO content_reference_edges(source_object_key,target_object_key,relation,target_revision) VALUES ('wrong-hash',?1,'internal_reference','not-a-version-hash')",[&key]).unwrap();
    let foreign = ObjectRef {
        scope: Scope::Project {
            project_id: f.other_project,
        },
        ..file.object.clone()
    };
    f.db.conn.execute("INSERT INTO content_reference_edges(source_object_key,target_object_key,relation,target_revision) VALUES ('wrong-object',?1,'evidence',?2)",params![foreign.key().unwrap(),file.content_hash]).unwrap();
    let evidence = serde_json::json!({"object":file.object,"revision":third_hash,"fileVersion":3,"title":"retained","excerpt":""});
    f.db.conn.execute("INSERT INTO agent_evidence(id,owner_kind,owner_id,source_ref_json,excerpt) VALUES ('retained-preview','overview','saved',?1,'')",[evidence.to_string()]).unwrap();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!(report.version_count, 4);
    assert_eq!(report.current_count, 1);
    assert_eq!(report.important_count, 1);
    assert_eq!(report.named_count, 1);
    assert_eq!(report.referenced_count, 2);
    assert_eq!(report.recovery_count, 0);
    assert_eq!(report.other_count, 1);
}

#[test]
fn storage_preview_protects_all_versions_of_file_with_unavailable_archive() {
    let f = fixture();
    let file = register(&f, Some(f.project), "recovery.txt", b"first");
    append_version(&f, &file, 2, b"second archive");
    let damaged = version_path(&f, &file, 1);
    fs::remove_file(&damaged).unwrap();
    fs::create_dir(&damaged).unwrap();
    let report =
        f.db.file_storage_preview(&f.request, &f.binding, Some(f.project))
            .unwrap();
    assert_eq!(report.version_count, 2);
    assert_eq!(report.unavailable_count, 1);
    assert_eq!(report.recovery_count,2,"an unavailable archive makes this File recovery material, including its remaining healthy version");
}
