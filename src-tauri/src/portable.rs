use serde::Serialize;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct PortableConfig {
    pub is_portable: bool,
    pub data_dir: Option<String>,
    pub db_url: String,
}

/// Determine whether Portable Mode is active based on CLI flags or markers next to the executable.
///
/// Portable Mode activates when any of these holds:
/// - `--portable` flag is passed on the command line
/// - `portable.txt`, `portable`, or `.portable` file exists next to the executable
/// - A `data` directory already exists next to the executable
pub fn detect_portable_dir_from(exe_dir: &Path, args: &[String]) -> Option<PathBuf> {
    let has_flag = args.iter().any(|a| a == "--portable");
    let has_marker = exe_dir.join("portable.txt").is_file()
        || exe_dir.join("portable").is_file()
        || exe_dir.join(".portable").is_file();
    let has_data_dir = exe_dir.join("data").is_dir();

    if has_flag || has_marker || has_data_dir {
        Some(exe_dir.join("data"))
    } else {
        None
    }
}

/// Resolve the portable data directory for the current executable, if Portable Mode is active.
pub fn portable_data_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let args: Vec<String> = std::env::args().collect();
    detect_portable_dir_from(exe_dir, &args)
}

/// Ensure portable subdirectories exist and return the data directory.
pub fn init_portable_dirs() -> Option<PathBuf> {
    let data_dir = portable_data_dir()?;
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::create_dir_all(data_dir.join("attachment_cache"));
    let _ = std::fs::create_dir_all(data_dir.join("logs"));
    Some(data_dir)
}

fn require_portable_dir() -> Result<PathBuf, String> {
    init_portable_dirs().ok_or_else(|| "Portable mode is not active".to_string())
}

fn clean_path_string(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .map(|s| s.to_string())
        .unwrap_or_else(|| raw.into_owned())
}

/// Resolve a cache file path inside `<data_dir>/attachment_cache`, rejecting path traversal.
fn resolve_cache_path(data_dir: &Path, rel_or_name: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel_or_name);
    let mut parts: Vec<String> = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            _ => return Err(format!("Invalid cache path: {rel_or_name}")),
        }
    }

    let file_name = match parts.as_slice() {
        [name] => name.as_str(),
        [dir, name] if dir == "attachment_cache" => name.as_str(),
        _ => return Err(format!("Invalid cache path: {rel_or_name}")),
    };

    if file_name.is_empty() {
        return Err("Empty cache file name".to_string());
    }

    Ok(data_dir.join("attachment_cache").join(file_name))
}

#[tauri::command]
pub fn get_portable_config() -> PortableConfig {
    match init_portable_dirs() {
        Some(dir) => {
            let db_path = clean_path_string(&dir.join("velo.db"));
            PortableConfig {
                is_portable: true,
                data_dir: Some(clean_path_string(&dir)),
                db_url: format!("sqlite:{db_path}"),
            }
        }
        None => PortableConfig {
            is_portable: false,
            data_dir: None,
            db_url: "sqlite:velo.db".to_string(),
        },
    }
}

#[tauri::command]
pub fn portable_read_key() -> Result<Option<String>, String> {
    let dir = require_portable_dir()?;
    let key_path = dir.join("velo.key");
    if !key_path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&key_path)
        .map(Some)
        .map_err(|e| format!("Failed to read portable key: {e}"))
}

#[tauri::command]
pub fn portable_write_key(content: String) -> Result<(), String> {
    let dir = require_portable_dir()?;
    let key_path = dir.join("velo.key");
    std::fs::write(&key_path, content)
        .map_err(|e| format!("Failed to write portable key: {e}"))
}

#[tauri::command]
pub fn portable_cache_write(path: String, data: Vec<u8>) -> Result<(), String> {
    let dir = require_portable_dir()?;
    let target = resolve_cache_path(&dir, &path)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create cache dir: {e}"))?;
    }
    std::fs::write(&target, data).map_err(|e| format!("Failed to write cache file: {e}"))
}

#[tauri::command]
pub fn portable_cache_read(path: String) -> Result<Option<Vec<u8>>, String> {
    let dir = require_portable_dir()?;
    let target = resolve_cache_path(&dir, &path)?;
    if !target.exists() {
        return Ok(None);
    }
    std::fs::read(&target)
        .map(Some)
        .map_err(|e| format!("Failed to read cache file: {e}"))
}

#[tauri::command]
pub fn portable_cache_remove(path: String) -> Result<(), String> {
    let dir = require_portable_dir()?;
    let target = resolve_cache_path(&dir, &path)?;
    if target.exists() {
        std::fs::remove_file(&target)
            .map_err(|e| format!("Failed to remove cache file: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn portable_cache_clear() -> Result<(), String> {
    let dir = require_portable_dir()?;
    let cache_dir = dir.join("attachment_cache");
    if cache_dir.exists() {
        std::fs::remove_dir_all(&cache_dir)
            .map_err(|e| format!("Failed to clear portable cache: {e}"))?;
    }
    std::fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Failed to recreate portable cache dir: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "velo_portable_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_detect_portable_by_flag() {
        let dir = temp_dir("flag");
        let args = vec!["velo.exe".to_string(), "--portable".to_string()];
        assert_eq!(
            detect_portable_dir_from(&dir, &args),
            Some(dir.join("data"))
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_detect_portable_by_marker_file() {
        let dir = temp_dir("marker");
        fs::write(dir.join("portable.txt"), "").unwrap();
        assert_eq!(
            detect_portable_dir_from(&dir, &[]),
            Some(dir.join("data"))
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_detect_portable_by_data_dir() {
        let dir = temp_dir("datadir");
        fs::create_dir_all(dir.join("data")).unwrap();
        assert_eq!(
            detect_portable_dir_from(&dir, &[]),
            Some(dir.join("data"))
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_detect_standard_mode_when_no_markers() {
        let dir = temp_dir("standard");
        assert_eq!(detect_portable_dir_from(&dir, &[]), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_resolve_cache_path_accepts_valid_and_rejects_traversal() {
        let data_dir = Path::new("D:\\Velo\\data");
        assert_eq!(
            resolve_cache_path(data_dir, "attachment_cache/abc_123").unwrap(),
            data_dir.join("attachment_cache").join("abc_123")
        );
        assert_eq!(
            resolve_cache_path(data_dir, "abc_123").unwrap(),
            data_dir.join("attachment_cache").join("abc_123")
        );
        assert!(resolve_cache_path(data_dir, "../velo.key").is_err());
        assert!(resolve_cache_path(data_dir, "attachment_cache/../../secret").is_err());
        assert!(resolve_cache_path(data_dir, "/etc/passwd").is_err());
    }
}
