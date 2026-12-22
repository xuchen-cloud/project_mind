use super::*;
use crate::agent::{
    access::{Caller, ScopeGrant},
    models::Scope,
};
use std::sync::Arc;

struct Fixture {
    workspace: tempfile::TempDir,
    outside: tempfile::TempDir,
    db: Database,
    binding: WorkspaceBinding,
    request: RequestContext,
    input: FileHistoryExport,
    live: PathBuf,
    archive: PathBuf,
    fence: Arc<crate::workspace_commit_fence::WorkspaceCommitFence>,
}
fn fixture(project_scope: bool) -> Fixture {
    let workspace = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let (meta, paths) = crate::workspace::create_workspace(workspace.path(), "password").unwrap();
    let mut db = Database::open(&paths.db_path, workspace.path(), None).unwrap();
    let fence = Arc::new(crate::workspace_commit_fence::WorkspaceCommitFence::new());
    db.bind_file_commit_fence(fence.clone());
    let owner = project_scope.then(|| {
        db.project_create(crate::models::ProjectCreateInput {
            name: "Export".into(),
            summary: None,
            status: None,
        })
        .unwrap()
        .id
    });
    let binding = WorkspaceBinding {
        workspace_id: meta.workspace_id,
        generation: "export-fixture".into(),
    };
    let request = RequestContext {
        binding: binding.clone(),
        request_id: "archive-export".into(),
        caller: Caller::Gui,
        scope_grant: ScopeGrant {
            workspace_id: binding.workspace_id.clone(),
            workspace_content: !project_scope,
            project_ids: owner.into_iter().collect(),
            operations: vec!["source.read".into(), "file.update".into()],
            object_keys: None,
        },
    };
    let source = outside.path().join("sample.txt");
    std::fs::write(&source, b"initial").unwrap();
    let doc = db
        .document_import(crate::models::DocumentImportInput {
            project_id: owner,
            source_path: source.to_string_lossy().into(),
            is_starred: false,
            tag_ids: None,
        })
        .unwrap();
    let object = ObjectRef {
        workspace_id: binding.workspace_id.clone(),
        scope: owner.map_or(Scope::Workspace, |project_id| Scope::Project { project_id }),
        kind: ObjectKind::File,
        id: doc.id.to_string(),
    };
    let opened = db
        .file_working_begin_session(&request, &binding, &object)
        .unwrap();
    let session = crate::file_working::WorkingSession {
        object: object.clone(),
        session_id: opened.session_id,
    };
    let saved = db
        .file_working_save(
            &request,
            &binding,
            &session,
            opened.status.revision,
            &opened.status.content_hash,
            &serde_json::json!({"text":"selected archive"}),
            b"selected archive",
            1,
        )
        .unwrap();
    db.file_working_archive(&request, &binding, &object, 2, true)
        .unwrap();
    let (id,path):(i64,String)=db.conn.query_row("SELECT id,managed_path FROM document_versions WHERE document_id=?1 AND version_number=2",[doc.id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    let archive = db.decode_path_ref(&path);
    let live = PathBuf::from(db.document_record(doc.id).unwrap().managed_path);
    assert_ne!(archive, live);
    let input = FileHistoryExport {
        object,
        version_id: id.to_string(),
        version_number: 2,
        expected_content_hash: saved.content_hash,
        destination: outside.path().join("export.txt").to_string_lossy().into(),
    };
    Fixture {
        workspace,
        outside,
        db,
        binding,
        request,
        input,
        live,
        archive,
        fence,
    }
}
#[test]
fn history_export_fixed_archive_survives_missing_original_without_db_changes() {
    for project in [false, true] {
        let f = fixture(project);
        std::fs::remove_file(&f.live).unwrap();
        let changes = f.db.conn.total_changes();
        let output =
            f.db.file_history_export(&f.request, &f.binding, &f.input)
                .unwrap();
        assert_eq!(std::fs::read(output).unwrap(), b"selected archive");
        assert_eq!(f.db.conn.total_changes(), changes);
        assert!(!f.live.exists());
        assert_eq!(std::fs::read(&f.archive).unwrap(), b"selected archive");
    }
}
#[test]
fn history_export_rejects_wrong_version_scope_hash_or_generation() {
    let f = fixture(true);
    for case in 0..5 {
        let mut input = f.input.clone();
        let mut binding = f.binding.clone();
        let mut request = f.request.clone();
        match case {
            0 => input.version_number = 1,
            1 => input.expected_content_hash = format!("sha256:{}", "0".repeat(64)),
            2 => input.object.scope = Scope::Workspace,
            3 => binding.generation = "other".into(),
            _ => request.scope_grant.operations.clear(),
        }
        assert!(f
            .db
            .file_history_export(&request, &binding, &input)
            .is_err());
        assert!(!Path::new(&input.destination).exists());
    }
    let mut other = f.input.clone();
    other.version_id = "9223372036854775807".into();
    assert!(f
        .db
        .file_history_export(&f.request, &f.binding, &other)
        .is_err());
}
#[test]
fn history_export_rejects_corrupt_archive_existing_destination_and_workspace_paths() {
    let f = fixture(false);
    std::fs::write(&f.input.destination, b"existing user file").unwrap();
    assert!(f
        .db
        .file_history_export(&f.request, &f.binding, &f.input)
        .is_err());
    assert_eq!(
        std::fs::read(&f.input.destination).unwrap(),
        b"existing user file"
    );
    let mut internal = f.input.clone();
    internal.destination = f
        .workspace
        .path()
        .join("files/forbidden.txt")
        .to_string_lossy()
        .into();
    assert!(f
        .db
        .file_history_export(&f.request, &f.binding, &internal)
        .is_err());
    assert!(!Path::new(&internal.destination).exists());
    std::fs::remove_file(&f.input.destination).unwrap();
    std::fs::write(&f.archive, b"damaged").unwrap();
    assert!(f
        .db
        .file_history_export(&f.request, &f.binding, &f.input)
        .is_err());
    assert!(!Path::new(&f.input.destination).exists());
    assert_eq!(
        std::fs::read_dir(f.outside.path()).unwrap().count(),
        1,
        "failed export cleans its temporary output"
    );
}
#[test]
fn history_export_rejects_closed_fence_and_linked_destination() {
    let f = fixture(false);
    #[cfg(unix)]
    {
        let link = f.outside.path().join("workspace-alias");
        std::os::unix::fs::symlink(f.workspace.path(), &link).unwrap();
        let mut input = f.input.clone();
        input.destination = link.join("hidden-export.txt").to_string_lossy().into();
        assert!(f
            .db
            .file_history_export(&f.request, &f.binding, &input)
            .is_err());
        assert!(!f.workspace.path().join("hidden-export.txt").exists());
    }
    f.fence.invalidate();
    assert_eq!(
        f.db.file_history_export(&f.request, &f.binding, &f.input)
            .unwrap_err()
            .code,
        ErrorCode::WorkspaceChanged
    );
    assert!(!Path::new(&f.input.destination).exists());
}
