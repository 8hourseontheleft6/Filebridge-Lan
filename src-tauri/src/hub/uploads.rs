//! Upload endpoints: streaming create and resumable chunks.

use super::*;
use folders::FolderFields;

async fn publish(state: &HubState, meta: &Meta) -> ApiResult<()> {
    let bytes = serde_json::to_vec_pretty(meta).map_err(ApiError::internal)?;
    let mut files = state.inner.files.write().await;
    meta.folder.check_group(meta.size, &files)?;
    tokio::fs::write(state.meta_path(&meta.id), bytes).await.map_err(ApiError::internal)?;
    files.insert(meta.id.clone(), meta.clone());
    Ok(())
}

// Flattened URL query values are strings. Keep JSON metadata's count numeric.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FolderQuery {
    relative_path: Option<String>,
    folder_id: Option<String>,
    folder_count: Option<String>,
}

impl FolderQuery {
    fn validate(self, name: &str, size: u64) -> ApiResult<FolderFields> {
        let folder_count = self.folder_count.map(|s| s.parse::<u16>().ok()
            .filter(|n| n.to_string() == s).ok_or_else(|| ApiError::bad_request("文件夹信息无效"))).transpose()?;
        let fields = FolderFields { relative_path: self.relative_path, folder_id: self.folder_id, folder_count };
        fields.checked_path(name, size).map_err(ApiError::bad_request)?;
        Ok(fields)
    }
}

#[derive(Deserialize)]
pub(super) struct UploadQuery {
    #[serde(flatten)]
    pub(super) folder: FolderQuery,
    pub(super) name: Option<String>,
}

pub(super) async fn upload(
    State(state): State<HubState>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<(StatusCode, Json<Meta>)> {
    let raw_name = query
        .name
        .ok_or_else(|| ApiError::bad_request("缺少 name 参数"))?;
    let name = sanitize_name(&raw_name);
    let id = Uuid::new_v4().to_string();
    let part = state.inner.tmp_dir.join(format!("{id}.part"));
    let total = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);

    let folder = query.folder.validate(&raw_name, total)?;
    state.emit_upload(&id, &name, 0, total, "started");
    let outcome = store_upload(&state, &id, &name, &part, &headers, total, body, folder).await;
    match &outcome {
        Ok(meta) => state.emit_upload(&id, &name, meta.size, meta.size, "completed"),
        Err(_) => state.emit_upload(&id, &name, 0, total, "failed"),
    }
    if outcome.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }

    // Created: the Node Hub answers 201 here too, and clients branch on the status.
    outcome.map(|meta| (StatusCode::CREATED, Json(meta)))
}

async fn store_upload(
    state: &HubState,
    id: &str,
    name: &str,
    part: &Path,
    headers: &HeaderMap,
    total: u64,
    body: Body,
    folder: FolderFields,
) -> ApiResult<Meta> {
    let mut file = BufWriter::with_capacity(
        1024 * 1024,
        File::create(part).await.map_err(ApiError::internal)?,
    );
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut stream = body.into_data_stream();
    let mut read_nanos: u128 = 0;
    let mut write_nanos: u128 = 0;
    let mut hash_nanos: u128 = 0;
    let mut last_emit = Instant::now() - Duration::from_millis(250);

    while let Some(chunk) = stream.next().await {
        let read_start = Instant::now();
        let chunk = chunk.map_err(|error| ApiError::bad_request(format!("读取请求体失败: {error}")))?;
        read_nanos += read_start.elapsed().as_nanos();

        let hash_start = Instant::now();
        hasher.update(&chunk[..]);
        hash_nanos += hash_start.elapsed().as_nanos();

        received += chunk.len() as u64;
        if folder.relative_path.is_some() && received > folders::MAX_FOLDER_BYTES {
            return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "文件超过文件夹传输限制"));
        }

        let write_start = Instant::now();
        file.write_all(&chunk).await.map_err(ApiError::internal)?;
        write_nanos += write_start.elapsed().as_nanos();

        if last_emit.elapsed() >= Duration::from_millis(200) {
            state.emit_upload(id, name, received, total, "progress");
            last_emit = Instant::now();
        }
    }

    let flush_start = Instant::now();
    file.flush().await.map_err(ApiError::internal)?;
    let flush_nanos = flush_start.elapsed().as_nanos();
    drop(file);

    if std::env::var_os("FILEBRIDGE_LAN_HUB_PROFILE").is_some() {
        hub_log!(
            "[hub] profile {} bytes: read {} ms, write {} ms, hash {} ms, flush {} ms",
            received,
            read_nanos / 1_000_000,
            write_nanos / 1_000_000,
            hash_nanos / 1_000_000,
            flush_nanos / 1_000_000
        );
    }

    let expected = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);

    if expected > 0 && expected != received {
        return Err(ApiError::bad_request(format!(
            "上传不完整：期望 {expected}，实际 {received}"
        )));
    }

    let final_path = state.file_path(id);
    tokio::fs::rename(part, &final_path)
        .await
        .map_err(ApiError::internal)?;

    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or(value).trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string());

    let meta = Meta {
        id: id.to_string(),
        name: name.to_string(),
        folder,
        size: received,
        sha256: format!("{:x}", hasher.finalize()),
        mime,
        created_at: now_millis(),
    };

    if let Err(error) = publish(state, &meta).await {
        let _ = tokio::fs::remove_file(&final_path).await;
        return Err(error);
    }
    hub_log!("[hub] 上传完成: {} ({} bytes)", meta.name, meta.size);
    Ok(meta)
}

#[derive(Deserialize)]
pub(super) struct UploadChunkQuery {
    #[serde(flatten)]
    pub(super) folder: FolderQuery,
    pub(super) name: Option<String>,
    pub(super) id: Option<String>,
    pub(super) offset: Option<u64>,
    pub(super) total: Option<u64>,
}

#[derive(Serialize)]
pub(super) struct UploadChunkResponse {
    pub(super) id: String,
    pub(super) offset: u64,
    pub(super) complete: bool,
    pub(super) file: Option<Meta>,
}

fn upload_part_path(state: &HubState, id: &str) -> ApiResult<PathBuf> {
    Uuid::parse_str(id)
        .map_err(|_| ApiError::bad_request("upload id 不合法"))?;
    Ok(state.inner.tmp_dir.join(format!("{id}.part")))
}

async fn hash_file(path: &Path) -> ApiResult<String> {
    let mut reader = BufReader::with_capacity(1024 * 1024, File::open(path).await.map_err(ApiError::internal)?);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let read = reader.read(&mut buffer).await.map_err(ApiError::internal)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub(super) async fn upload_chunk(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<UploadChunkQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<(StatusCode, Json<UploadChunkResponse>)> {
    let raw_name = query
        .name
        .ok_or_else(|| ApiError::bad_request("缺少 name 参数"))?;
    let id = query
        .id
        .ok_or_else(|| ApiError::bad_request("缺少 upload id"))?;
    let total = query
        .total
        .ok_or_else(|| ApiError::bad_request("缺少 total"))?;
    let offset = query.offset.unwrap_or(0);
    let folder = query.folder.validate(&raw_name, total)?;
    let name = sanitize_name(&raw_name);
    let part = upload_part_path(&state, &id)?;
    if let Some(meta) = state.inner.files.read().await.get(&id) {
        return Err(ApiError::new(StatusCode::CONFLICT, "上传已完成").with_field("offset", meta.size));
    }
    let existing = if offset == 0 { 0 } else { tokio::fs::metadata(&part).await.map(|meta| meta.len()).unwrap_or(0) };
    let started_at_ms = now_millis();
    state.diag_start(ChunkDiag {
        id: id.clone(),
        remote_ip: addr.ip().to_string(),
        offset,
        total,
        content_length: headers
            .get(header::CONTENT_LENGTH)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse().ok()),
        transfer_encoding: headers
            .get(header::TRANSFER_ENCODING)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string),
        expect: headers
            .get(header::EXPECT)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string),
        body_read: 0,
        part_size: existing,
        body_state: "reading".to_string(),
        last_error: None,
        started_at_ms,
        duration_ms: 0,
        status_code: None,
    }).await;

    if offset > 0 && existing != offset {
        state.diag_finish(&id, "error", Some(409), Some(format!("offset mismatch: {existing}"))).await;
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!("offset mismatch: {existing}"),
        )
        .with_field("offset", existing));
    }

    folder.match_chunk(&part, total, offset).await?;
    let mut options = OpenOptions::new();
    options
        .create(true)
        .write(true)
        .append(offset > 0)
        .truncate(offset == 0);
    let file = options.open(&part).await.map_err(ApiError::internal)?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, file);
    let mut received = 0_u64;
    let mut stream = body.into_data_stream();
    let mut last_emit = Instant::now() - Duration::from_millis(250);

    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                state.diag_finish(&id, "error", Some(400), Some(error.to_string())).await;
                return Err(ApiError::bad_request(format!("读取请求体失败: {error}")));
            }
        };
        writer.write_all(&chunk).await.map_err(ApiError::internal)?;
        received += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(200) {
            state.diag_update(&id, received, existing + received).await;
            state.emit_upload(&id, &name, offset + received, total, "progress");
            last_emit = Instant::now();
        }
    }
    writer.flush().await.map_err(ApiError::internal)?;
    drop(writer);
    state.diag_update(&id, received, existing + received).await;

    let new_offset = offset + received;
    if new_offset > total {
        if let Ok(file) = OpenOptions::new().write(true).open(&part).await {
            let _ = file.set_len(offset).await;
        }
        state.diag_finish(&id, "error", Some(400), Some("chunk exceeds total".to_string())).await;
        return Err(ApiError::bad_request("上传分块超过总大小"));
    }
    if new_offset < total {
        state.diag_finish(&id, "ended", Some(200), None).await;
        state.emit_upload(&id, &name, new_offset, total, "progress");
        return Ok((StatusCode::OK, Json(UploadChunkResponse {
            id,
            offset: new_offset,
            complete: false,
            file: None,
        })));
    }

    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or(value).trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string());

    let sha256 = hash_file(&part).await?;
    let final_path = state.file_path(&id);
    tokio::fs::rename(&part, &final_path)
        .await
        .map_err(ApiError::internal)?;
    let meta = Meta {
        id: id.clone(),
        name,
        folder,
        size: total,
        sha256,
        mime,
        created_at: now_millis(),
    };
    if meta.folder.folder_id.is_some() {
        let _ = tokio::fs::remove_file(part.with_extension("part.folder")).await;
    }
    if let Err(error) = publish(&state, &meta).await {
        let _ = tokio::fs::remove_file(&final_path).await;
        return Err(error);
    }
    state.diag_finish(&id, "ended", Some(201), None).await;
    state.emit_upload(&id, &meta.name, total, total, "completed");
    hub_log!("[hub] 分块上传完成: {} ({} bytes)", meta.name, total);
    // Created: matches the Node Hub and /api/upload, so a client can branch on 201 alone.
    Ok((StatusCode::CREATED, Json(UploadChunkResponse {
        id,
        offset: total,
        complete: true,
        file: Some(meta),
    })))
}

pub(super) async fn upload_chunk_status(
    State(state): State<HubState>,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    upload_part_path(&state, &id)?;
    if let Some(meta) = state.inner.files.read().await.get(&id).cloned() {
        return Ok(Json(serde_json::json!({
            "id": meta.id,
            "offset": meta.size,
            "complete": true,
            "file": meta
        })));
    }
    let part = state.inner.tmp_dir.join(format!("{id}.part"));
    let offset = tokio::fs::metadata(&part).await.map(|meta| meta.len()).unwrap_or(0);
    let diagnostics = state.diag_snapshot(&id).await;
    Ok(Json(serde_json::json!({
        "id": id,
        "offset": offset,
        "complete": false,
        "diagnostics": diagnostics
    })))
}

pub(super) async fn cancel_upload_chunk(
    State(state): State<HubState>,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<StatusCode> {
    let part = upload_part_path(&state, &id)?;
    let _ = tokio::fs::remove_file(part.with_extension("part.folder")).await;
    let _ = tokio::fs::remove_file(part).await;
    Ok(StatusCode::NO_CONTENT)
}
