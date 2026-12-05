//! File index, download/Range, delete and filename safety.

use super::*;

pub(super) async fn list_files(State(state): State<HubState>) -> Json<Vec<Meta>> {
    let mut files: Vec<Meta> = state.inner.files.read().await.values().cloned().collect();
    files.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Json(files)
}

pub(super) async fn download(
    State(state): State<HubState>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let meta = state
        .inner
        .files
        .read()
        .await
        .get(&id)
        .cloned()
        .ok_or_else(|| ApiError::not_found("文件不存在"))?;

    let path = state.file_path(&id);
    let file_meta = tokio::fs::metadata(&path)
        .await
        .map_err(|_| ApiError::not_found("文件已丢失"))?;
    let len = file_meta.len();

    let disposition = HeaderValue::from_str(&content_disposition(&meta.name))
        .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
    let content_type = HeaderValue::from_str(&meta.mime)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));

    let range = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());

    if let Some(range) = range {
        let (start, end) = parse_range(range, len)?;
        let mut file = File::open(&path).await.map_err(ApiError::internal)?;
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(ApiError::internal)?;
        let stream = ReaderStream::with_capacity(file.take(end - start + 1), 1024 * 1024);
        let body = Body::from_stream(stream);

        Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_DISPOSITION, disposition)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
            .header(header::CONTENT_LENGTH, (end - start + 1).to_string())
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .map_err(ApiError::internal)
    } else {
        let file = File::open(&path).await.map_err(ApiError::internal)?;
        let stream = ReaderStream::with_capacity(file, 1024 * 1024);
        let body = Body::from_stream(stream);

        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_DISPOSITION, disposition)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, len.to_string())
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .map_err(ApiError::internal)
    }
}

pub(super) async fn delete_file(
    State(state): State<HubState>,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<StatusCode> {
    let removed = state.inner.files.write().await.remove(&id);
    let Some(meta) = removed else {
        return Err(ApiError::not_found("文件不存在"));
    };

    let _ = tokio::fs::remove_file(state.file_path(&id)).await;
    let _ = tokio::fs::remove_file(state.meta_path(&id)).await;
    hub_log!("[hub] 删除文件: {}", meta.name);
    Ok(StatusCode::NO_CONTENT)
}

pub(super) fn parse_range(value: &str, len: u64) -> ApiResult<(u64, u64)> {
    let spec = value
        .strip_prefix("bytes=")
        .ok_or_else(ApiError::range_not_satisfiable)?;
    let (start_text, end_text) = spec
        .split_once('-')
        .ok_or_else(ApiError::range_not_satisfiable)?;

    if len == 0 {
        return Err(ApiError::range_not_satisfiable());
    }

    let last = len - 1;

    if start_text.is_empty() {
        let suffix: u64 = end_text
            .parse::<u64>()
            .map_err(|_| ApiError::range_not_satisfiable())?;
        if suffix == 0 {
            return Err(ApiError::range_not_satisfiable());
        }
        Ok((len.saturating_sub(suffix), last))
    } else {
        let start: u64 = start_text
            .parse::<u64>()
            .map_err(|_| ApiError::range_not_satisfiable())?;
        let end: u64 = if end_text.is_empty() {
            last
        } else {
            end_text
                .parse::<u64>()
                .map_err(|_| ApiError::range_not_satisfiable())?
                .min(last)
        };

        if start > end || start >= len {
            return Err(ApiError::range_not_satisfiable());
        }
        Ok((start, end))
    }
}

pub(crate) fn sanitize_name(raw: &str) -> String {
    let base = raw
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or("file");

    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();

    let trimmed = cleaned
        .trim()
        .trim_end_matches(|c| c == '.' || c == ' ');

    let mut safe: String = if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.chars().take(200).collect()
    };

    let lower = safe.to_lowercase();
    let reserved = [
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
        "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    if reserved
        .iter()
        .any(|name| lower == *name || lower.starts_with(&format!("{name}.")))
    {
        safe = format!("_{safe}");
    }

    safe
}

pub(super) fn content_disposition(name: &str) -> String {
    let ascii: String = name
        .chars()
        .map(|c| if c.is_ascii_graphic() || c == ' ' { c } else { '_' })
        .collect();
    let ascii = ascii.replace('"', "_").replace('\\', "_");
    let encoded = percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC)
        .to_string();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}
