//! Browser batch downloads: one authenticated, streaming ZIP attachment.

use super::*;
use async_zip::{base::write::ZipFileWriter, Compression, ZipEntryBuilder};
use std::{collections::HashSet, io};
use tokio::sync::Semaphore;
use tokio_util::compat::FuturesAsyncWriteCompatExt;

const MAX_FILES: usize = 100;
const ZIP_NAME: &str = "FileBridge-selected.zip";
static ACTIVE_ZIPS: Semaphore = Semaphore::const_new(4);

fn archive_name(entries: &[Meta]) -> String {
    let Some(folder_id) = entries.first().and_then(|meta| meta.folder.folder_id.as_deref()) else {
        return ZIP_NAME.to_string();
    };
    let Some(root) = entries
        .first()
        .and_then(|meta| meta.folder.relative_path.as_deref())
        .and_then(|path| path.split('/').next())
    else {
        return ZIP_NAME.to_string();
    };
    if entries.iter().any(|meta| {
        meta.folder.folder_id.as_deref() != Some(folder_id)
            || meta.folder.relative_path.as_deref()
                .and_then(|path| path.split('/').next()) != Some(root)
    }) {
        return ZIP_NAME.to_string();
    }
    if root.to_ascii_lowercase().ends_with(".zip") {
        root.to_string()
    } else {
        format!("{root}.zip")
    }
}

pub(crate) fn parse_ids(raw: &str) -> Option<Vec<Uuid>> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for value in raw.split(',') {
        let id = Uuid::parse_str(value).ok()?;
        if ids.len() == MAX_FILES || id.to_string() != value || !seen.insert(id) {
            return None;
        }
        ids.push(id);
    }
    (!ids.is_empty()).then_some(ids)
}

#[derive(Deserialize)]
pub(super) struct BatchQuery {
    ids: String,
}

fn entry_name(name: &str, prefix: &str, used: &mut HashSet<String>) -> String {
    let safe = sanitize_name(name).trim_end_matches(['.', ' ']).to_owned();
    let safe = if safe.is_empty() { "file" } else { &safe };
    let (stem, ext) = safe
        .rfind('.')
        .filter(|&dot| dot > 0)
        .map_or((safe, ""), |dot| safe.split_at(dot));
    for index in 0.. {
        let candidate = if index == 0 {
            format!("{prefix}{safe}")
        } else {
            format!("{prefix}{stem} ({index}){ext}")
        };
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

pub(super) async fn download_batch(
    State(state): State<HubState>,
    query: Result<Query<BatchQuery>, axum::extract::rejection::QueryRejection>,
    method: axum::http::Method,
) -> ApiResult<Response> {
    let ids = query
        .ok()
        .and_then(|Query(query)| parse_ids(&query.ids))
        .ok_or_else(|| ApiError::bad_request("请选择 1–100 个不同的有效文件"))?;
    if method != axum::http::Method::GET {
        return Err(ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "方法不允许"));
    }
    let permit = ACTIVE_ZIPS.try_acquire().map_err(|_| {
        ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "正在打包的下载过多，请稍后再试",
        )
    })?;
    let entries = {
        let files = state.inner.files.read().await;
        ids.into_iter()
            .map(|id| {
                files
                    .get(&id.to_string())
                    .cloned()
                    .ok_or_else(|| ApiError::not_found("所选文件不存在"))
            })
            .collect::<ApiResult<Vec<_>>>()?
    };
    let mut sources = Vec::with_capacity(entries.len());
    let mut names = HashSet::new();
    // Reserve directory names first, even if a regular file is selected before the folder.
    for meta in &entries {
        if let Some(path) = meta.folder.checked_path(&meta.name, meta.size).map_err(ApiError::bad_request)? {
            for (index, _) in path.match_indices('/') {
                names.insert(path[..index].to_lowercase());
            }
        }
    }
    let zip_name = archive_name(&entries);
    // Open every indexed file before sending attachment headers. A missing file
    // invalidates the batch instead of silently delivering a partial selection.
    for meta in entries {
        let file = File::open(state.file_path(&meta.id))
            .await
            .map_err(|_| ApiError::not_found("所选文件已丢失"))?;
        let stat = file.metadata().await.map_err(ApiError::internal)?;
        if !stat.is_file() || stat.len() != meta.size {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "所选文件已变化，请刷新后重试",
            ));
        }
        let prefix = meta.folder.relative_path.as_deref().and_then(|p| p.strip_suffix(&meta.name)).unwrap_or("");
        let path = entry_name(&meta.name, prefix, &mut names);
        sources.push((meta, file, path));
    }
    let (writer, reader) = tokio::io::duplex(128 * 1024);
    let task = tokio::spawn(write_zip(writer, sources));
    let completion = futures_util::stream::once(async move {
        let _permit = permit;
        match task.await {
            Ok(Ok(())) => None,
            Ok(Err(_)) | Err(_) => Some(Err(io::Error::other("无法完成 ZIP 下载"))),
        }
    })
    .filter_map(futures_util::future::ready);
    // Pass errors through as an interrupted HTTP body, not a successful short ZIP.
    let stream = ReaderStream::new(reader).chain(completion);
    Response::builder()
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            super::files::content_disposition(&zip_name),
        )
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(stream))
        .map_err(ApiError::internal)
}

async fn write_zip(
    writer: tokio::io::DuplexStream,
    sources: Vec<(Meta, File, String)>,
) -> anyhow::Result<()> {
    let mut archive = ZipFileWriter::with_tokio(writer);
    let mut buffer = vec![0u8; 128 * 1024];
    for (meta, mut file, path) in sources {
        let entry = ZipEntryBuilder::new(path.into(), Compression::Stored);
        let mut entry = archive.write_entry_stream(entry).await?.compat_write();
        let mut hash = Sha256::new();
        let mut length = 0u64;
        loop {
            let count = file.read(&mut buffer).await?;
            if count == 0 {
                break;
            }
            length += count as u64;
            anyhow::ensure!(length <= meta.size, "file size changed");
            hash.update(&buffer[..count]);
            entry.write_all(&buffer[..count]).await?;
        }
        anyhow::ensure!(
            length == meta.size
                && format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&meta.sha256),
            "file checksum changed"
        );
        entry.into_inner().close().await?;
    }
    archive.close().await?;
    Ok(())
}
