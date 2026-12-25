//! Portable distribution path isolation. Installed builds keep the existing
//! Downloads/AppData behavior; a marker file or explicit env override opts in.

use std::path::{Path, PathBuf};

pub fn resolve_portable_root(
    executable: &Path,
    marker_exists: bool,
    env_override: Option<&str>,
) -> Option<PathBuf> {
    if let Some(value) = env_override.map(str::trim).filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(value));
    }
    if !marker_exists {
        return None;
    }
    executable
        .parent()
        .map(|directory| directory.join("Filebridge-Lan-Data"))
}

pub fn data_dir() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    let marker = executable
        .parent()
        .map(|directory| directory.join("portable.mode").is_file())
        .unwrap_or(false);
    let override_value = std::env::var("FILEBRIDGE_LAN_PORTABLE_ROOT").ok();
    resolve_portable_root(&executable, marker, override_value.as_deref())
}

/// Isolate WebView2 cache/profile data when running from a portable package.
/// Must run before the Tauri builder creates WebView2.
pub fn configure_webview2_user_data_dir() {
    let Some(root) = data_dir() else {
        return;
    };
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview2"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_mode_has_no_portable_root() {
        let exe = Path::new("C:/Program Files/Filebridge-Lan/filebridge-lan.exe");
        assert_eq!(resolve_portable_root(exe, false, None), None);
    }

    #[test]
    fn marker_and_env_isolate_data_next_to_the_portable_exe() {
        let exe = Path::new("D:/Portable/filebridge-lan.exe");
        assert_eq!(
            resolve_portable_root(exe, true, None),
            Some(PathBuf::from("D:/Portable/Filebridge-Lan-Data"))
        );
        assert_eq!(
            resolve_portable_root(exe, false, Some("E:/Isolated")),
            Some(PathBuf::from("E:/Isolated"))
        );
        assert_eq!(resolve_portable_root(exe, true, Some("  ")), Some(PathBuf::from("D:/Portable/Filebridge-Lan-Data")));
    }
}
