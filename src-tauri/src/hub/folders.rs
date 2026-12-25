//! Portable relative paths for folder uploads. Mirrors src/lib/folderPath.mjs.
use super::*;

pub(super) const MAX_FOLDER_BYTES: u64 = 100 * 1024 * 1024 * 1024;
pub(super) const MAX_FOLDER_FILES: u16 = 2000;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFields {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_count: Option<u16>,
}

fn valid_component(part: &str) -> bool {
    if part.is_empty()
        || part.encode_utf16().count() > 200
        || part.ends_with('.')
        || part.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}') != part
        || part.chars().any(|ch| {
            ch.is_control()
                || matches!(ch,
            '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\u{fffd}' |
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return false;
    }
    let stem = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
        .to_ascii_lowercase();
    if matches!(
        stem.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) {
        return false;
    }
    !matches!(
        stem.strip_prefix("com")
            .or_else(|| stem.strip_prefix("lpt")),
        Some("0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
    )
}

impl FolderFields {
    pub(super) async fn match_chunk(&self, part: &Path, total: u64, offset: u64) -> ApiResult<()> {
        let sidecar = part.with_extension("part.folder");
        let expected = self
            .folder_id
            .as_ref()
            .map(|_| {
                serde_json::to_vec(&serde_json::json!({
                    "folderCount": self.folder_count, "folderId": self.folder_id,
                    "relativePath": self.relative_path, "total": total
                }))
            })
            .transpose()
            .map_err(ApiError::internal)?;
        if let Some(bytes) = &expected {
            if offset == 0 {
                match OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&sidecar)
                    .await
                {
                    Ok(mut file) => {
                        file.write_all(bytes).await.map_err(ApiError::internal)?;
                        return file.flush().await.map_err(ApiError::internal);
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                    Err(error) => return Err(ApiError::internal(error)),
                }
            }
        }
        let stored = match tokio::fs::read(sidecar).await {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(ApiError::internal(e)),
        };
        if stored != expected {
            return Err(ApiError::bad_request("续传目录信息不一致"));
        }
        Ok(())
    }

    pub(super) fn check_group(&self, size: u64, files: &HashMap<String, Meta>) -> ApiResult<()> {
        let Some(path) = &self.relative_path else {
            return Ok(());
        };
        let key = path.to_lowercase();
        let prefix = format!("{key}/");
        let mut count = 1;
        let mut bytes = size;
        for file in files
            .values()
            .filter(|file| file.folder.folder_id == self.folder_id)
        {
            count += 1;
            bytes = bytes.saturating_add(file.size);
            let other = file.folder.relative_path.as_deref().unwrap_or("");
            let other_key = other.to_lowercase();
            if count > self.folder_count.unwrap_or_default()
                || bytes > MAX_FOLDER_BYTES
                || file.folder.folder_count != self.folder_count
                || path.split('/').next() != other.split('/').next()
                || key == other_key
                || other_key.starts_with(&prefix)
                || key.strip_prefix(&other_key).is_some_and(|rest| rest.starts_with('/'))
            {
                return Err(ApiError::bad_request("文件夹数量、路径或大小与清单不符"));
            }
        }
        Ok(())
    }

    // Validate again when reading disk metadata or a remote peer's untrusted file list.
    pub(crate) fn checked_path(&self, name: &str, size: u64) -> Result<Option<&str>, &'static str> {
        match (&self.relative_path, &self.folder_id, self.folder_count) {
            (None, None, None) => Ok(None),
            (Some(path), Some(id), Some(1..=MAX_FOLDER_FILES))
                if size <= MAX_FOLDER_BYTES
                    && Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == *id)
                    && path.encode_utf16().count() <= 512
                    && (2..=17).contains(&path.split('/').count())
                    && path.rsplit('/').next() == Some(name)
                    && path.split('/').all(valid_component) =>
            {
                Ok(Some(path))
            }
            _ => Err("文件夹信息无效"),
        }
    }
}
