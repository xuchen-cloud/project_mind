//! Workspace roots are displayed and persisted without the extended prefix
//! for ordinary drives and shares. Other namespaces must never become relative.
use std::path::{Component, PathBuf, Prefix};

pub(super) fn workspace_root(canonical: PathBuf) -> PathBuf {
    if let (Some(Component::Prefix(prefix)), Some(text)) =
        (canonical.components().next(), canonical.to_str())
    {
        match prefix.kind() {
            Prefix::VerbatimDisk(_) => return PathBuf::from(&text[4..]),
            Prefix::VerbatimUNC(_, _) => return PathBuf::from(format!(r"\\{}", &text[8..])),
            _ => {}
        }
    }
    canonical
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_root_keeps_drive_share_and_volume_semantics() {
        let long = "工作区 ".repeat(90);
        let drive = format!(r"C:\{}\资料", long);
        assert_eq!(
            workspace_root(format!(r"\\?\{}", drive).into()),
            PathBuf::from(drive)
        );
        assert_eq!(
            workspace_root(r"\\?\UNC\host\share\子目录".into()),
            PathBuf::from(r"\\host\share\子目录")
        );
        let volume = PathBuf::from(r"\\?\Volume{00000000-0000-0000-0000-000000000001}\资料");
        assert_eq!(workspace_root(volume.clone()), volume);
    }
}
