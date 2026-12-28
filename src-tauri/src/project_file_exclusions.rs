//! Names reserved by external editors and the OS for transient working files.
//! Sources and intentional omissions are recorded in the requirement document.

/// Project and workspace Files use the same leaf-name policy. Keep directories
/// and resources referenced from a document out of this classification.
pub(crate) fn is_project_document(name: &str) -> bool {
    let Some((_, extension)) = name.rsplit_once('.') else {
        return false;
    };
    !name.starts_with('.')
        && !is_temporary_file_name(name)
        && matches!(
            extension.to_ascii_lowercase().as_str(),
            "docx" | "xlsx" | "pptx" | "pdf" | "html" | "htm" | "md" | "markdown" | "txt"
        )
}

pub(crate) fn is_temporary_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let extension = lower.rsplit_once('.').map(|(_, extension)| extension);
    let vim_swap = |suffix: &str| {
        suffix.len() == 3 && suffix.starts_with("sw") && matches!(suffix.as_bytes()[2], b'a'..=b'p')
    };
    name.starts_with("~$")
        || name.ends_with('~')
        || (name.len() > 1 && name.starts_with('#') && name.ends_with('#'))
        || extension.is_some_and(|extension| {
            matches!(extension, "tmp" | "temp") || extension.starts_with("~vsd")
        })
        || lower
            .strip_prefix('_')
            .is_some_and(|suffix| extension.map(vim_swap).unwrap_or_else(|| vim_swap(suffix)))
        || matches!(
            lower.as_str(),
            "thumbs.db"
                | "thumbs.db:encryptable"
                | "ehthumbs.db"
                | "ehthumbs_vista.db"
                | "desktop.ini"
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_scope_uses_only_the_final_extension_and_ignores_office_locks() {
        for name in [
            "表.XLSX",
            "a.PptX",
            "b.docx",
            "1.PDF",
            "a.htm",
            "a.HTML",
            "note.md",
            "x.Markdown",
            "a.txt",
        ] {
            assert!(is_project_document(name), "{name}");
        }
        for name in [
            "~$a.docx",
            ".hidden.md",
            ".TXT",
            "a.doc",
            "a.ppt",
            "a.xls",
            "a.asd",
            "a.wbk",
            "b.md.png",
            "a.css",
            "a.mdown",
            "README",
            "a.txt~",
        ] {
            assert!(!is_project_document(name), "{name}");
        }
    }

    #[test]
    fn temporary_file_patterns_cover_office_editors_and_system_caches() {
        for name in [
            "~$解除终止劳动关系.docx",
            "~$book.XLSX",
            "~$slides.pptx",
            "~$owner",
            "~WRD1234.tmp",
            "scratch.TEMP",
            "drawing.~vsdx",
            "#draft#",
            "draft.txt~",
            "_draft.swp",
            "_draft.SWO",
            "_draft.swn",
            "_swp",
            "Thumbs.db",
            "THUMBS.DB",
            "ehthumbs.db",
            "ehthumbs_vista.db",
            "Desktop.INI",
        ] {
            assert!(is_temporary_file_name(name), "{name}");
        }
    }

    #[test]
    fn temporary_rules_keep_documents_recovery_backups_and_business_lock_files() {
        for name in [
            "劳动关系.docx",
            "book.xlsx",
            "slides.pptx",
            "report.tmp.docx",
            "draft.temp.pdf",
            "document.asd",
            "document.wbk",
            "book.xlk",
            "document.bak",
            "Backup of draft.docx",
            "Cargo.lock",
            "package-lock.json",
            "yarn.lock",
            "diagram.svg",
            "_diagram.svg",
            "macro.swp",
            "_draft.swq",
            "#heading.docx",
            "draft~final.docx",
            "Thumbs.db.txt",
        ] {
            assert!(!is_temporary_file_name(name), "{name}");
        }
    }
}
