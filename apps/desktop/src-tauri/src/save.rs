//! Writing exported playbooks into a folder the user chose.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path};

/// Writes every file, or none when one is there already and `replace` does not name it: returns the names of those.
/// A file that appears between the check and the write is an error, never replaced.
pub fn write_files(folder: &Path, files: &[(String, String)], replace: &[String]) -> Result<Vec<String>, String> {
    let plain = |name: &str| matches!(Path::new(name).components().collect::<Vec<_>>()[..], [Component::Normal(n)] if n == name);
    if let Some((name, _)) = files.iter().find(|(name, _)| !plain(name)) {
        return Err(format!("not a file name: {name}"));
    }
    let there: Vec<String> = files
        .iter()
        .filter(|(name, _)| !replace.contains(name) && folder.join(name).symlink_metadata().is_ok())
        .map(|(name, _)| name.clone())
        .collect();
    if !there.is_empty() {
        return Ok(there);
    }
    for (name, text) in files {
        let path = folder.join(name);
        let written = if replace.contains(name) {
            fs::write(&path, text)
        } else {
            OpenOptions::new().write(true).create_new(true).open(&path).and_then(|mut f| f.write_all(text.as_bytes()))
        };
        written.map_err(|e| format!("{}: {e}", path.display()))?;
    }
    Ok(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_only_what_it_was_told_to() {
        let dir = std::env::temp_dir().join(format!("jlm-save-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let files = |t: &str| vec![("a.md".to_string(), t.to_string()), ("b.md".to_string(), t.to_string())];
        let read = |n: &str| fs::read_to_string(dir.join(n)).unwrap();
        fs::write(dir.join("b.md"), "mine").unwrap();

        // One is there: nothing is written, not even the other.
        assert_eq!(write_files(&dir, &files("new"), &[]), Ok(vec!["b.md".to_string()]));
        assert!(!dir.join("a.md").exists());
        assert_eq!(read("b.md"), "mine");

        assert_eq!(write_files(&dir, &files("new"), &["b.md".to_string()]), Ok(vec![]));
        assert_eq!((read("a.md"), read("b.md")), ("new".to_string(), "new".to_string()));

        // Allowed to replace one, not the other.
        assert_eq!(write_files(&dir, &files("newer"), &["b.md".to_string()]), Ok(vec!["a.md".to_string()]));
        assert_eq!(read("b.md"), "new");

        for name in ["../x.md", "/x.md", "sub/x.md", "..", ""] {
            assert!(write_files(&dir, &[(name.to_string(), String::new())], &[]).is_err(), "{name}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
