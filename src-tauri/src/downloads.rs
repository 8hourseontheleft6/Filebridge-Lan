use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

use crate::hub::Meta;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Settings {
    download_dir: Option<String>,
}

pub struct DownloadState {
    hub_data_dir: PathBuf,
    settings_path: PathBuf,
    default_dir: String,
    settings: Mutex<Settings>,
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl DownloadState {
    pub fn new(hub_data_dir: PathBuf, default_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&hub_data_dir);
        let settings_path = hub_data_dir.join("settings.json");
        let settings = std::fs::read(&settings_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Settings>(&bytes).ok())
            .unwrap_or_default();
        Self {
            hub_data_dir,
            settings_path,
            default_dir: default_dir.to_string_lossy().to_string(),
            settings: Mutex::new(settings),
            active: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn current_dir(&self) -> String {
        let settings = self.settings.lock().unwrap_or_else(|error| error.into_inner());
        settings
            .download_dir
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| self.default_dir.clone())
    }

    fn register(&self, transfer_id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut active = self.active.lock().unwrap_or_else(|error| error.into_inner());
        if active.contains_key(transfer_id) {
            return Err("下载任务已存在".to_string());
        }
        let flag = Arc::new(AtomicBool::new(false));
        active.insert(transfer_id.to_string(), flag.clone());
        Ok(flag)
    }

    fn unregister(&self, transfer_id: &str) {
        let mut active = self.active.lock().unwrap_or_else(|error| error.into_inner());
        active.remove(transfer_id);
    }
}

fn persist_settings(path: &Path, settings: &Settings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("无法创建设置目录: {error}"))?;
    }
    let bytes = serde_json::to_vec_pretty(settings).map_err(|error| format!("序列化设置失败: {error}"))?;
    std::fs::write(path, bytes).map_err(|error| format!("保存设置失败: {error}"))
}

pub(crate) fn split_name(name: &str) -> (String, Option<String>) {
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem.to_string(), Some(extension.to_string())),
        _ => (name.to_string(), None),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFile {
    pub path: String,
    pub existed: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    transfer_id: String,
    loaded: u64,
    total: u64,
    status: String,
}

fn emit_progress(app: &AppHandle, transfer_id: &str, loaded: u64, total: u64, status: &str) {
    let _ = app.emit(
        "download-progress",
        DownloadProgress {
            transfer_id: transfer_id.to_string(),
            loaded,
            total,
            status: status.to_string(),
        },
    );
}

fn is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions and other reparse points may redirect a path outside Downloads.
        if metadata.file_attributes() & 0x400 != 0 { return true; }
    }
    metadata.is_symlink()
}

pub(crate) async fn destination_dir(root: &Path, meta: &Meta) -> Result<PathBuf, String> {
    let Some(path) = meta.folder.checked_path(&meta.name, meta.size)? else {
        return Ok(root.to_owned());
    };
    let base = tokio::fs::canonicalize(root).await.map_err(|_| "无法打开下载目录")?;
    let mut dir = root.to_owned();
    for part in path.rsplit_once('/').ok_or("文件夹信息无效")?.0.split('/') {
        dir.push(part);
        match tokio::fs::create_dir(&dir).await {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(format!("无法创建子目录 {part}：{e}")),
        }
        let stat = tokio::fs::symlink_metadata(&dir).await.map_err(|_| "无法检查下载子目录")?;
        if !stat.is_dir() || is_link(&stat) || !tokio::fs::canonicalize(&dir).await
            .map_err(|_| "无法检查下载子目录")?.starts_with(&base) {
            return Err(format!("目录 {part} 与文件或链接冲突，请更换下载位置"));
        }
    }
    Ok(dir)
}

async fn already_saved(path: &Path, meta: &Meta, cancel: &AtomicBool) -> bool {
    let Ok(stat) = tokio::fs::symlink_metadata(path).await else { return false };
    if !stat.is_file() || is_link(&stat) || stat.len() != meta.size { return false; }
    let Ok(mut file) = tokio::fs::File::open(path).await else { return false };
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    while !cancel.load(Ordering::Relaxed) {
        match file.read(&mut buf).await {
            Ok(0) => return format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&meta.sha256),
            Ok(n) => hash.update(&buf[..n]),
            Err(_) => return false,
        }
    }
    false
}

pub(crate) fn persist_verified(mut temp: NamedTempFile, dir: &Path, name: &str) -> Result<PathBuf, String> {
    let (stem, extension) = split_name(name);
    for index in 0..1000 {
        let path = dir.join(match (index, &extension) {
            (0, _) => name.to_owned(),
            (_, Some(ext)) => format!("{stem} ({index}).{ext}"),
            (_, None) => format!("{stem} ({index})"),
        });
        match temp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = error.file
            }
            Err(_) => return Err("无法提交已校验的文件".into()),
        }
    }
    Err("下载目录中存在过多同名文件".into())
}

async fn copy_to_temp(
    source: &Path,
    temp: &NamedTempFile,
    meta: &Meta,
    cancel: &AtomicBool,
    app: &AppHandle,
    transfer_id: &str,
) -> Result<(), String> {
    let mut source_file = tokio::fs::File::open(source)
        .await
        .map_err(|error| format!("读取源文件失败: {error}"))?;
    let total = meta.size;
    let mut hash = Sha256::new();
    let mut target_file = tokio::fs::File::from_std(temp.as_file().try_clone()
        .map_err(|error| format!("打开临时文件失败: {error}"))?);

    let mut buffer = vec![0u8; 1024 * 1024];
    let mut loaded = 0u64;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }

        let read = source_file
            .read(&mut buffer)
            .await
            .map_err(|error| format!("读取源文件失败: {error}"))?;
        if read == 0 {
            break;
        }

        target_file
            .write_all(&buffer[..read])
            .await
            .map_err(|error| format!("写入下载文件失败: {error}"))?;
        loaded += read as u64;
        hash.update(&buffer[..read]);

        if last_emit.elapsed() >= Duration::from_millis(150) || loaded >= total {
            emit_progress(app, transfer_id, loaded, total, "copying");
            last_emit = Instant::now();
        }
    }

    target_file
        .flush()
        .await
        .map_err(|error| format!("刷新下载文件失败: {error}"))?;
    target_file
        .sync_all()
        .await
        .map_err(|error| format!("同步下载文件失败: {error}"))?;
    drop(target_file);

    if loaded != total {
        return Err(format!("文件大小不一致：期望 {total}，实际 {loaded}"));
    }
    if !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&meta.sha256) {
        return Err("文件 SHA-256 校验失败，未保存".into());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn get_download_dir(state: State<'_, DownloadState>) -> String {
    state.current_dir()
}

#[tauri::command]
pub fn default_download_dir(state: State<'_, DownloadState>) -> String {
    state.default_dir.clone()
}

#[tauri::command]
pub fn set_download_dir(state: State<'_, DownloadState>, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    let resolved = if trimmed.is_empty() {
        None
    } else {
        let candidate = PathBuf::from(trimmed);
        let absolute = if candidate.is_absolute() {
            candidate
        } else {
            std::env::current_dir()
                .map_err(|error| format!("无法获取当前目录: {error}"))?
                .join(candidate)
        };
        std::fs::create_dir_all(&absolute)
            .map_err(|error| format!("无法创建下载目录: {error}"))?;
        if !absolute.is_dir() {
            return Err("下载路径不是文件夹".to_string());
        }
        Some(absolute.to_string_lossy().to_string())
    };

    let mut settings = state.settings.lock().unwrap_or_else(|error| error.into_inner());
    settings.download_dir = resolved.clone();
    persist_settings(&state.settings_path, &settings)?;
    Ok(resolved.unwrap_or_else(|| state.default_dir.clone()))
}

#[tauri::command]
pub async fn pick_download_dir(current: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new();
        if let Some(dir) = current {
            if !dir.trim().is_empty() {
                dialog = dialog.set_directory(dir);
            }
        }
        dialog
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub fn open_download_dir(state: State<'_, DownloadState>) -> Result<(), String> {
    let dir = state.current_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建下载目录: {error}"))?;
    open_dir(Path::new(&dir))
}

#[cfg(target_os = "windows")]
fn explorer_select_arg(path: &Path) -> String {
    format!("/select,\"{}\"", path.display())
}

#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err("只能打开绝对路径".to_string());
    }
    if !path.exists() {
        return Err("文件不存在".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe")
            // Explorer 的 /select, 后必须跟带引号的完整路径；拆成普通 arg
            // 或漏掉引号时，Explorer 可能退回到“文档”默认目录。
            .raw_arg(explorer_select_arg(&path))
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
    #[cfg(target_os = "linux")]
    {
        let dir = path.parent().unwrap_or(&path);
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
}

fn open_dir(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败: {error}"))
    }
}

#[tauri::command]
pub fn cancel_download(state: State<'_, DownloadState>, transfer_id: String) -> bool {
    let active = state.active.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(flag) = active.get(&transfer_id) {
        flag.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

#[tauri::command]
pub async fn save_download(
    app: AppHandle,
    state: State<'_, DownloadState>,
    id: String,
    transfer_id: String,
) -> Result<SavedFile, String> {
    Uuid::parse_str(&id).map_err(|_| "无效的文件 ID".to_string())?;
    Uuid::parse_str(&transfer_id).map_err(|_| "无效的下载任务 ID".to_string())?;

    let cancel = state.register(&transfer_id)?;
    let result = run_save_download(&app, &state, &id, &transfer_id, &cancel).await;
    state.unregister(&transfer_id);
    result
}

async fn run_save_download(
    app: &AppHandle,
    state: &DownloadState,
    id: &str,
    transfer_id: &str,
    cancel: &AtomicBool,
) -> Result<SavedFile, String> {
    let meta_path = state.hub_data_dir.join("meta").join(format!("{id}.json"));
    let source = state.hub_data_dir.join("files").join(format!("{id}.bin"));
    let bytes = tokio::fs::read(&meta_path)
        .await
        .map_err(|error| format!("读取文件信息失败: {error}"))?;
    let meta: Meta = serde_json::from_slice(&bytes)
        .map_err(|error| format!("解析文件信息失败: {error}"))?;

    let target_dir = PathBuf::from(state.current_dir());
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|error| format!("无法创建下载目录: {error}"))?;

    let safe_name = crate::hub::sanitize_name(&meta.name);
    let target_dir = destination_dir(&target_dir, &meta).await?;
    let target = target_dir.join(&safe_name);
    if already_saved(&target, &meta, cancel).await {
        emit_progress(app, transfer_id, meta.size, meta.size, "completed");
        return Ok(SavedFile {
            path: target.to_string_lossy().to_string(),
            existed: true,
        });
    }

    let temp = tempfile::Builder::new().prefix(".filebridge-").suffix(".part")
        .tempfile_in(&target_dir).map_err(|e| format!("创建临时文件失败：{e}"))?;
    emit_progress(app, transfer_id, 0, meta.size, "copying");

    if let Err(error) = copy_to_temp(&source, &temp, &meta, cancel, app, transfer_id).await {
        let status = if error == "已取消" { "cancelled" } else { "failed" };
        emit_progress(app, transfer_id, 0, meta.size, status);
        return Err(error);
    }

    let target = persist_verified(temp, &target_dir, &safe_name).map_err(|error| {
        emit_progress(app, transfer_id, meta.size, meta.size, "failed");
        error
    })?;

    emit_progress(app, transfer_id, meta.size, meta.size, "completed");
    Ok(SavedFile {
        path: target.to_string_lossy().to_string(),
        existed: false,
    })
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    #[tokio::test]
    async fn restores_nested_paths_and_keeps_equal_length_conflicts() {
        let temp = tempfile::tempdir_in("target").unwrap();
        let root = temp.path();
        let mut meta: Meta = serde_json::from_value(serde_json::json!({
            "id": Uuid::new_v4().to_string(), "name": "笔记.txt", "size": 3,
            "sha256": format!("{:x}", Sha256::digest(b"new")), "mime": "text/plain", "createdAt": 0,
            "relativePath": "作业/语文/笔记.txt", "folderId": Uuid::new_v4().to_string(), "folderCount": 2
        })).unwrap();
        let dir = destination_dir(root, &meta).await.unwrap();
        assert_eq!(dir, root.join("作业").join("语文"));
        let existing = dir.join(&meta.name);
        std::fs::write(&existing, b"old").unwrap();
        let cancel = AtomicBool::new(false);
        assert!(!already_saved(&existing, &meta, &cancel).await);
        let file = NamedTempFile::new_in(&dir).unwrap();
        std::fs::write(file.path(), b"new").unwrap();
        let saved = persist_verified(file, &dir, &meta.name).unwrap();
        assert!(already_saved(&saved, &meta, &cancel).await);
        assert_eq!(saved, dir.join("笔记 (1).txt"));
        assert_eq!(std::fs::read(existing).unwrap(), b"old");
        meta.folder.relative_path = Some("作业/语文/笔记.txt/笔记.txt".into());
        assert!(destination_dir(root, &meta).await.is_err());
        meta.folder.relative_path = Some("作业/../笔记.txt".into());
        assert!(destination_dir(root, &meta).await.is_err());
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn explorer_select_arg_keeps_quoted_absolute_path() {
        let path = Path::new(r"C:\Users\demo\Downloads\a b\测试 文件.txt");
        let arg = explorer_select_arg(path);
        assert!(arg.starts_with("/select,\""));
        assert!(arg.ends_with('"'));
        assert!(arg.contains("a b\\测试 文件.txt"));
    }
}
