//! Verified File inputs for a read-only website rooted at the HTML directory.
use crate::{db::project_directory_files::FileBytesInput, db::Database};
use anyhow::{bail, Result};
use base64::{engine::general_purpose::STANDARD, Engine};

pub(crate) struct PreparedFile {
    pub name: String,
    pub bytes: Vec<u8>,
    input: FileBytesInput,
    relative_path: Option<String>,
}
fn matches_current(
    current: &crate::db::project_directory_files::DirectoryFile,
    input: &FileBytesInput,
) -> bool {
    match &current.working_hash {
        Some(hash) => input.version_number == 0 && *hash == input.expected_content_hash,
        None => {
            current.version_number == input.version_number
                && current.content_hash.as_ref() == Some(&input.expected_content_hash)
        }
    }
}

impl PreparedFile {
    pub fn read(db: &Database, input: FileBytesInput, historical: bool) -> Result<Self> {
        if historical && input.version_number == 0 {
            bail!("历史版本不能引用当前工作内容");
        }
        let original = db.project_file_preview_bytes(&input)?;
        if !original.name.to_ascii_lowercase().ends_with(".html")
            && !original.name.to_ascii_lowercase().ends_with(".htm")
            && original.mime != "text/html"
        {
            bail!("此文件不是 HTML 网页");
        }
        let relative_path = if historical {
            None
        } else {
            let current = db.project_file_resolve(&input.object)?;
            if current.state != "ready" || !matches_current(&current, &input) {
                bail!("网页文件已变化，请刷新后打开");
            }
            Some(current.relative_path)
        };
        let bytes = STANDARD.decode(&original.base64)?;
        if bytes.len() != original.byte_length {
            bail!("网页原件不完整");
        }
        Ok(Self {
            name: original.name,
            bytes,
            input,
            relative_path,
        })
    }
    pub fn validate(&self, db: &Database) -> Result<()> {
        if let Some(path) = &self.relative_path {
            let current = db.project_file_resolve(&self.input.object)?;
            if current.state != "ready"
                || current.relative_path != *path
                || !matches_current(&current, &self.input)
            {
                bail!("网页文件已变化，请刷新后打开");
            }
        }
        Ok(())
    }
    pub fn read_related(&self, db: &Database, path: &str) -> Result<(String, Vec<u8>)> {
        let Some(root_file) = &self.relative_path else {
            bail!("历史版本未保留关联资源快照");
        };
        if path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
            || path.contains(['\\', ':', '\0'])
        {
            bail!("资源超出网页目录");
        }
        self.validate(db)?;
        let reference =
            percent_encoding::utf8_percent_encode(path, percent_encoding::NON_ALPHANUMERIC)
                .to_string();
        let related = db.project_file_resolve_related(&self.input.object, &reference)?;
        let root_prefix = root_file.rsplit_once('/').map_or("", |(parent, _)| parent);
        if !root_prefix.is_empty()
            && !related
                .relative_path
                .starts_with(&format!("{root_prefix}/"))
        {
            bail!("资源超出网页目录");
        }
        Ok((related.mime, STANDARD.decode(related.base64)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db::Database, models::ProjectCreateInput};
    use std::{fs, path::PathBuf};
    fn fixture() -> (tempfile::TempDir, Database, i64, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let mut db = Database::open(&root.path().join("test.sqlite"), root.path(), None).unwrap();
        db.bind_native_workspace("web-workspace").unwrap();
        let project = db
            .project_create(ProjectCreateInput {
                name: "Website".into(),
                summary: None,
                status: None,
            })
            .unwrap();
        let path = PathBuf::from(project.root_path);
        fs::create_dir(path.join("网页 空格")).unwrap();
        fs::write(
            path.join("网页 空格/index.html"),
            b"<script src='app.js'></script>",
        )
        .unwrap();
        fs::write(path.join("网页 空格/app.js"), b"document.title = 'working'").unwrap();
        (root, db, project.id, path)
    }
    fn input(db: &Database, project: i64) -> FileBytesInput {
        let file = db
            .project_file_register("web-workspace", project, "网页 空格/index.html")
            .unwrap();
        FileBytesInput {
            object: file.object,
            version_number: file.version_number,
            expected_content_hash: file.content_hash.unwrap(),
        }
    }
    #[test]
    fn html_site_reads_original_script_and_relative_project_file() {
        let (_root, db, project, path) = fixture();
        let site = PreparedFile::read(&db, input(&db, project), false).unwrap();
        assert_eq!(site.bytes, b"<script src='app.js'></script>");
        let (mime, bytes) = site.read_related(&db, "app.js").unwrap();
        assert!(mime.contains("javascript"));
        fs::write(path.join("网页 空格/main.css"), b"body{color:blue}").unwrap();
        let (style_mime, css) = site.read_related(&db, "main.css").unwrap();
        assert_eq!(style_mime, "text/css");
        assert_eq!(css, b"body{color:blue}");
        let conn = rusqlite::Connection::open(_root.path().join("test.sqlite")).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM documents", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(bytes, b"document.title = 'working'");
    }
    #[test]
    fn pending_html_uses_current_bytes_only_for_live_previews() {
        let (_root, db, project, path) = fixture();
        let first = input(&db, project);
        let page = path.join("网页 空格/index.html");
        fs::write(&page, b"<h1>new</h1>").unwrap();
        let live = db.project_file_resolve(&first.object).unwrap();
        let pending = FileBytesInput {
            object: first.object.clone(),
            version_number: 0,
            expected_content_hash: live.working_hash.unwrap(),
        };
        assert!(PreparedFile::read(&db, pending.clone(), true).is_err());
        assert!(PreparedFile::read(&db, first.clone(), false).is_err());
        let site = PreparedFile::read(&db, pending, false).unwrap();
        assert_eq!(site.bytes, b"<h1>new</h1>");
        site.validate(&db).unwrap();
        assert_eq!(
            PreparedFile::read(&db, first, true).unwrap().bytes,
            b"<script src='app.js'></script>"
        );
        fs::write(&page, b"next").unwrap();
        assert!(site.validate(&db).is_err());
    }

    #[test]
    fn historical_html_never_loads_current_dependencies() {
        let (_root, db, project, path) = fixture();
        let original = input(&db, project);
        fs::write(path.join("网页 空格/index.html"), b"<h1>new</h1>").unwrap();
        db.project_file_resolve(&original.object).unwrap();
        let site = PreparedFile::read(&db, original, true).unwrap();
        assert!(site
            .read_related(&db, "app.js")
            .unwrap_err()
            .to_string()
            .contains("历史"));
        assert_eq!(site.bytes, b"<script src='app.js'></script>");
    }
    #[test]
    fn changed_root_retires_the_old_site_before_reading_assets() {
        let (_root, db, project, path) = fixture();
        let site = PreparedFile::read(&db, input(&db, project), false).unwrap();
        fs::write(path.join("网页 空格/index.html"), b"<h1>changed</h1>").unwrap();
        assert!(site.read_related(&db, "app.js").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn site_cannot_read_a_symlink_outside_its_root() {
        let (_root, db, project, path) = fixture();
        fs::write(path.join("private.js"), b"private project bytes").unwrap();
        std::os::unix::fs::symlink(path.join("private.js"), path.join("网页 空格/link.js"))
            .unwrap();
        let site = PreparedFile::read(&db, input(&db, project), false).unwrap();
        assert!(site.read_related(&db, "link.js").is_err());
    }
}
