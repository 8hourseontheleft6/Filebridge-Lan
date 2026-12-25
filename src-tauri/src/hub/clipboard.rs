//! Text clipboard endpoints: latest text, persistent history, read, clear and
//! host-only enable/disable.

use super::*;
use axum::Extension;

#[derive(Deserialize)]
pub(super) struct ClipboardToggle {
    pub(super) enabled: bool,
}

#[derive(Deserialize)]
pub(super) struct ClipboardWrite {
    pub(super) text: String,
}

fn local_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "本机".to_string())
}

fn source_device(
    state: &HubState,
    ip: IpAddr,
    auth: Option<&AuthContext>,
    source: &str,
) -> ClipboardSourceDevice {
    if ip.is_loopback() {
        return ClipboardSourceDevice {
            id: "local".to_string(),
            name: local_device_name(),
            kind: "local".to_string(),
        };
    }
    if let Some(auth) = auth {
        if let Some(fingerprint) = auth.device_fingerprint.as_deref() {
            if let Some(record) = state.inner.identity.get_trusted(fingerprint) {
                return ClipboardSourceDevice {
                    id: fingerprint.to_string(),
                    name: record.name,
                    kind: "desktop".to_string(),
                };
            }
            return ClipboardSourceDevice {
                id: fingerprint.to_string(),
                name: auth
                    .device_label
                    .clone()
                    .unwrap_or_else(|| "已匹配电脑".to_string()),
                kind: "desktop".to_string(),
            };
        }
        if let Some(label) = auth.device_label.as_deref() {
            return ClipboardSourceDevice {
                id: format!("session:{label}"),
                name: label.to_string(),
                kind: "browser".to_string(),
            };
        }
    }
    ClipboardSourceDevice {
        id: "remote".to_string(),
        name: "连接设备".to_string(),
        kind: if source == "phone" { "browser" } else { "device" }.to_string(),
    }
}

fn append_history(
    history: &mut Vec<ClipboardHistoryEntry>,
    text: &str,
    hash: &str,
    source: &str,
    device: ClipboardSourceDevice,
    now: u64,
) {
    if let Some(index) = history.iter().position(|entry| entry.hash == hash) {
        let mut updated = history.remove(index);
        updated.text = text.to_string();
        updated.source = source.to_string();
        updated.source_device = device;
        updated.last_seen_at = now;
        history.insert(0, updated);
    } else {
        history.insert(
            0,
            ClipboardHistoryEntry {
                id: Uuid::new_v4().to_string(),
                text: text.to_string(),
                hash: hash.to_string(),
                source: source.to_string(),
                source_device: device,
                first_seen_at: now,
                last_seen_at: now,
            },
        );
    }

    while history.len() > CLIPBOARD_HISTORY_MAX_ITEMS
        || history.iter().map(|item| item.text.len()).sum::<usize>() > CLIPBOARD_HISTORY_MAX_TOTAL_BYTES
    {
        history.pop();
    }
}

pub(super) async fn load_history(path: &Path) -> Vec<ClipboardHistoryEntry> {
    let Ok(raw) = tokio::fs::read(path).await else {
        return Vec::new();
    };
    let mut items = serde_json::from_slice::<Vec<ClipboardHistoryEntry>>(&raw).unwrap_or_default();
    items.retain(|item| item.text.len() <= CLIPBOARD_MAX_BYTES && !item.hash.is_empty());
    while items.len() > CLIPBOARD_HISTORY_MAX_ITEMS
        || items.iter().map(|item| item.text.len()).sum::<usize>() > CLIPBOARD_HISTORY_MAX_TOTAL_BYTES
    {
        items.pop();
    }
    items
}

pub(super) async fn persist_history(state: &HubState) {
    let history = state.inner.clipboard.lock().await.history.clone();
    let Ok(bytes) = serde_json::to_vec_pretty(&history) else {
        return;
    };
    let path = &state.inner.clipboard_history_path;
    let temp = path.with_extension(format!("json.tmp-{}", Uuid::new_v4()));
    if tokio::fs::write(&temp, bytes).await.is_err() {
        return;
    }
    if tokio::fs::rename(&temp, path).await.is_err() {
        let _ = tokio::fs::remove_file(&temp).await;
    }
}

async fn clear_current(state: &HubState) {
    state.clear_clipboard().await;
}

async fn clear_history(state: &HubState) {
    state.inner.clipboard.lock().await.history.clear();
    persist_history(state).await;
}

pub(super) async fn clipboard_get(State(state): State<HubState>) -> Json<ClipboardSnapshot> {
    Json(state.clipboard_snapshot().await)
}

pub(super) async fn clipboard_history_get(
    State(state): State<HubState>,
) -> Json<ClipboardHistoryResponse> {
    let history = state.inner.clipboard.lock().await.history.clone();
    Json(ClipboardHistoryResponse {
        items: history,
        max_items: CLIPBOARD_HISTORY_MAX_ITEMS,
        max_total_bytes: CLIPBOARD_HISTORY_MAX_TOTAL_BYTES,
    })
}

pub(super) async fn clipboard_history_clear(
    State(state): State<HubState>,
) -> Json<ClipboardHistoryResponse> {
    clear_history(&state).await;
    Json(ClipboardHistoryResponse {
        items: Vec::new(),
        max_items: CLIPBOARD_HISTORY_MAX_ITEMS,
        max_total_bytes: CLIPBOARD_HISTORY_MAX_TOTAL_BYTES,
    })
}

pub(super) async fn clipboard_enable(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<ClipboardToggle>,
) -> ApiResult<Json<ClipboardSnapshot>> {
    if !addr.ip().is_loopback() {
        return Err(ApiError::with_code(
            StatusCode::FORBIDDEN,
            "只有主机本机可以开启文字同步",
            "clipboard_host_only",
        ));
    }
    {
        let mut data = state.inner.clipboard.lock().await;
        data.enabled = body.enabled;
    }
    if !body.enabled {
        clear_current(&state).await;
        clear_history(&state).await;
    }
    Ok(Json(state.clipboard_snapshot().await))
}

async fn clipboard_post_inner(
    state: HubState,
    addr: SocketAddr,
    auth: Option<&AuthContext>,
    body: ClipboardWrite,
) -> ApiResult<Json<ClipboardSnapshot>> {
    // The source is derived from the connection, never taken from the client:
    // a remote client must not be able to claim "desktop" and suppress the
    // host's system-clipboard write.
    let source = if addr.ip().is_loopback() {
        "desktop"
    } else {
        "phone"
    };
    let device = source_device(&state, addr.ip(), auth, source);
    // Same order as the Node Hub: rate limit -> enabled -> size, so both
    // implementations answer the same code for the same state.
    if state.clipboard_rate_limited(addr.ip()).await {
        return Err(ApiError::with_code(
            StatusCode::TOO_MANY_REQUESTS,
            "文字同步过于频繁，请稍后再试",
            "clipboard_rate_limited",
        ));
    }
    {
        let data = state.inner.clipboard.lock().await;
        if !data.enabled {
            return Err(ApiError::with_code(
                StatusCode::CONFLICT,
                "文字同步未开启",
                "clipboard_disabled",
            ));
        }
    }
    if body.text.len() > CLIPBOARD_MAX_BYTES {
        return Err(ApiError::with_code(
            StatusCode::PAYLOAD_TOO_LARGE,
            "文本超过 256 KiB 限制",
            "clipboard_too_large",
        ));
    }
    let hash = format!("{:x}", Sha256::digest(body.text.as_bytes()));
    let now = now_ms();
    {
        let mut data = state.inner.clipboard.lock().await;
        if data.hash.as_deref() != Some(hash.as_str()) {
            data.text = body.text.clone();
            data.hash = Some(hash.clone());
            data.updated_at = Some(now);
            data.source = Some(source.to_string());
            data.source_device = Some(device.clone());
            data.revision += 1;
        }
        append_history(
            &mut data.history,
            &body.text,
            &hash,
            source,
            device,
            now,
        );
    }
    persist_history(&state).await;
    Ok(Json(state.clipboard_snapshot().await))
}

#[cfg(test)]
pub(super) async fn clipboard_post(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<ClipboardWrite>,
) -> ApiResult<Json<ClipboardSnapshot>> {
    clipboard_post_inner(state, addr, None, body).await
}

pub(super) async fn clipboard_post_authed(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Extension(auth): Extension<AuthContext>,
    Json(body): Json<ClipboardWrite>,
) -> ApiResult<Json<ClipboardSnapshot>> {
    clipboard_post_inner(state, addr, Some(&auth), body).await
}

pub(super) async fn clipboard_clear(State(state): State<HubState>) -> Json<ClipboardSnapshot> {
    clear_current(&state).await;
    Json(state.clipboard_snapshot().await)
}
