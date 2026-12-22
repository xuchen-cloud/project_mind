//! Exclusive directory creation. A lost response can only be retried with
//! the same receipt. A pre-existing directory is never adopted as our own.
use super::{
    file_drop_plan::{checked_parent, source_stamp, validate_drop_name},
    file_versions::sync_directory,
    Database,
};
use crate::agent::{
    access::RequestContext,
    errors::{AgentError, AgentResult, ErrorCode},
    models::WorkspaceBinding,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DropDirectory {
    pub owner: Option<i64>,
    parent_relative: String,
    parent_identity: String,
    name: String,
    source_path: String,
    source_stamp: String,
}

fn io(error: impl std::fmt::Display) -> AgentError {
    AgentError::new(
        ErrorCode::IoFailed,
        format!("无法创建目录，请重新检查。{error}"),
    )
}

impl Database {
    pub(crate) fn authorize_drop_location(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        owner: Option<i64>,
    ) -> AgentResult<()> {
        self.file_flow_gui(request, binding)?;
        request.authorize(binding, &super::file_scope::scope(owner), "content.create")?;
        request.require_scope_context()
    }

    pub(crate) fn file_drop_create_directory(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        input: &DropDirectory,
    ) -> AgentResult<String> {
        let owner = input.owner;
        self.authorize_drop_location(request, binding, owner)?;
        let _lock = self.file_project_lock(owner, true).map_err(io)?;
        let _permit = self.file_commit_permit()?;
        if self.file_scope_archived(owner).map_err(io)? {
            return Err(io("项目已归档"));
        }
        self.agent_atomic_operation(
            "gui",
            &request.request_id,
            "file.drop.directory",
            input,
            |tx| {
                let parent =
                    checked_parent(self, owner, &input.parent_relative, &input.parent_identity)
                        .map_err(io)?;
                let target = if input.name.is_empty()
                    && owner.is_none()
                    && input.parent_relative.is_empty()
                    && input.parent_identity.is_empty()
                {
                    parent
                } else {
                    validate_drop_name(&input.name).map_err(io)?;
                    let source = Path::new(&input.source_path);
                    if !source.is_absolute()
                        || !source.is_dir()
                        || source_stamp(source).map_err(io)? != input.source_stamp
                    {
                        return Err(io("源目录已变化"));
                    }
                    if parent
                        .canonicalize()
                        .map_err(io)?
                        .starts_with(source.canonicalize().map_err(io)?)
                    {
                        return Err(io("不能将目录复制到它自身或子目录"));
                    }
                    let target = parent.join(&input.name);
                    let registered: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM documents WHERE managed_path=?1)",
                            [self.encode_path_ref(&target)],
                            |r| r.get(0),
                        )
                        .map_err(io)?;
                    if registered {
                        return Err(io("目标名已登记"));
                    }
                    target
                };
                fs::create_dir(&target).map_err(|error| {
                    if error.kind() == std::io::ErrorKind::AlreadyExists {
                        AgentError::new(ErrorCode::RevisionConflict, "同名项已出现，请重新检查。")
                    } else {
                        io(error)
                    }
                })?;
                sync_directory(target.parent().ok_or_else(|| io("上级目录不可用"))?).map_err(io)?;
                Ok((source_stamp(&target).map_err(io)?, None))
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::access::{Caller, ScopeGrant};
    #[test]
    fn directory_receipt_is_exclusive_and_never_rebinds_to_a_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let (meta, paths) = crate::workspace::create_workspace(&root, "password").unwrap();
        let mut db = Database::open(&paths.db_path, &root, None).unwrap();
        db.bind_native_workspace(&meta.workspace_id).unwrap();
        let binding = WorkspaceBinding {
            workspace_id: meta.workspace_id,
            generation: "test".into(),
        };
        let mut request = RequestContext {
            binding: binding.clone(),
            request_id: "create".into(),
            caller: Caller::Gui,
            scope_grant: ScopeGrant {
                workspace_id: binding.workspace_id.clone(),
                workspace_content: true,
                project_ids: vec![],
                operations: vec!["content.create".into()],
                object_keys: None,
            },
        };
        let parent = db.ensure_file_scope_root(None).unwrap();
        let source = root.join("source");
        fs::create_dir(&source).unwrap();
        let mut input = DropDirectory {
            owner: None,
            parent_relative: String::new(),
            parent_identity: source_stamp(&parent).unwrap(),
            name: "folder".into(),
            source_path: source.to_string_lossy().into(),
            source_stamp: source_stamp(&source).unwrap(),
        };
        let token = db
            .file_drop_create_directory(&request, &binding, &input)
            .unwrap();
        assert_eq!(
            db.file_drop_create_directory(&request, &binding, &input)
                .unwrap(),
            token
        );
        request.request_id = "conflict".into();
        assert!(db
            .file_drop_create_directory(&request, &binding, &input)
            .is_err());
        fs::rename(parent.join("folder"), parent.join("original")).unwrap();
        fs::create_dir(parent.join("folder")).unwrap();
        input.parent_relative = "folder".into();
        input.parent_identity = token;
        assert!(db
            .file_drop_create_directory(&request, &binding, &input)
            .is_err());
        assert!(!parent.join("folder/folder").exists());
        input.name = "../escape".into();
        input.parent_identity = source_stamp(&parent.join("folder")).unwrap();
        assert!(db
            .file_drop_create_directory(&request, &binding, &input)
            .is_err());
    }
}
