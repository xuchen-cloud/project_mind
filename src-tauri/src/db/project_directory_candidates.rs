//! A page only observes files. A match is a hint, never permission to bind.
use super::*;
use crate::db::file_drop_plan::source_stamp;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocationPage {
    pub(super) candidates: Vec<LocationCandidate>,
    pub(super) next_cursor: Option<String>,
    skipped: usize,
    pub(super) claimed: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocationCandidate {
    pub(super) relative_path: String,
    bytes: u64,
    modified_at_ms: Option<u64>,
    pub(super) same_identity: bool,
    pub(super) same_name: bool,
    pub(super) stamp: String,
}

pub(super) fn check_selected(
    path: &Path,
    original: &Path,
    mode: DirectoryPublish<'_>,
) -> Result<()> {
    let DirectoryPublish::Selected { stamp, .. } = mode else {
        return Ok(());
    };
    if original != path
        && !fs::symlink_metadata(original).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        return Err(failure(
            "revision_conflict",
            "原位置已有文件或暂时无法访问，请重新检查原位置。",
        ));
    }
    if source_stamp(path).as_deref().ok() != Some(stamp) {
        return Err(failure(
            "source_changed",
            "候选文件已变化或无法读取，请重新查找并核对。",
        ));
    }
    Ok(())
}

impl Database {
    pub(crate) fn project_file_location_candidates(
        &self,
        object: &ObjectRef,
        version: u32,
        hash: &str,
        cursor: Option<&str>,
        discard: bool,
    ) -> Result<LocationPage> {
        self.directory_schema()?;
        let (document, root) = self.directory_target(object)?;
        if discard {
            // Validate the cursor's owner without advancing the enumeration.
            self.project_file_scan_page(
                &object.workspace_id,
                document.project_id,
                cursor,
                1,
                true,
                ScanMode::Observe,
                "",
            )?;
            if let Some(cursor) = cursor {
                discard_scan_cursor(cursor);
            }
            return Ok(LocationPage::default());
        }
        self.directory_baseline(object, version, hash)?;
        if !matches!(
            self.directory_projection(object)?.state.as_str(),
            "missing" | "ambiguous"
        ) {
            return Err(failure("revision_conflict", "文件状态已变化，请重新检查。"));
        }
        let (identity,stored):(String,String) = self.conn.query_row(
            "SELECT p.physical_identity,v.managed_path FROM project_directory_files p JOIN document_versions v ON v.document_id=p.document_id WHERE p.document_id=?1 AND v.version_number=?2",
            params![document.id,version],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let archive = self.decode_path_ref(&stored);
        file_versions::relative(&self.workspace_root, &archive)?;
        let size = fs::symlink_metadata(archive)
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len());
        let name = document.name.to_lowercase();
        let scan =
            self.project_file_observe_page(&object.workspace_id, document.project_id, cursor, "")?;
        let mut page = LocationPage {
            skipped: scan.failures.len(),
            next_cursor: scan.next_cursor,
            ..Default::default()
        };
        for relative in scan.observed {
            let inspect = || -> Result<Option<LocationCandidate>> {
                let path = business_path(&root, &relative)?;
                let metadata = fs::symlink_metadata(&path)?;
                if !metadata.is_file()
                    || metadata.len() > crate::file_text_patch::MAX_FILE_BYTES as u64
                {
                    return Err(failure("unavailable", "文件无法登记"));
                }
                let physical = file_versions::path_identity(&path)?;
                let same_identity = serde_json::to_string(&physical)? == identity;
                let filename = path.file_name().unwrap().to_string_lossy().to_lowercase();
                let same_name = name == filename;
                if !same_identity
                    && !same_name
                    && !(Some(metadata.len()) == size
                        && Path::new(&filename).extension() == Path::new(&name).extension())
                {
                    return Ok(None);
                }
                let modified_at_ms = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .and_then(|duration| duration.as_millis().try_into().ok());
                Ok(Some(LocationCandidate {
                    relative_path: relative.clone(),
                    bytes: metadata.len(),
                    modified_at_ms,
                    same_identity,
                    same_name,
                    stamp: source_stamp(&path)?,
                }))
            };
            match inspect() {
                Ok(Some(item)) => {
                    match self.directory_claimants(&root.join(&relative), Some(document.id)) {
                        Ok(claimants) if claimants.is_empty() => page.candidates.push(item),
                        Ok(_) => page.claimed += 1,
                        Err(error) => {
                            if let Some(cursor) = &page.next_cursor {
                                discard_scan_cursor(cursor);
                            }
                            return Err(error);
                        }
                    }
                }
                Ok(None) => {}
                Err(_) => page.skipped += 1,
            }
        }
        page.candidates
            .sort_by_key(|item| (!item.same_identity, !item.same_name));
        Ok(page)
    }
}
