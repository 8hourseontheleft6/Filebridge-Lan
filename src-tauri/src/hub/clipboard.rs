//! Text clipboard endpoints: read, write, clear, enable.

use super::*;

#[derive(Deserialize)]
pub(super) struct ClipboardToggle {
    pub(super) enabled: bool,
}

#[derive(Deserialize)]
pub(super) struct ClipboardWrite {
    pub(super) text: String,
}
pub(super) async fn clipboard_get(State(state): State<HubState>) -> Json<ClipboardSnapshot> {
    Json(state.clipboard_snapshot().await)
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
        state.clear_clipboard().await;
    }
    Ok(Json(state.clipboard_snapshot().await))
}

pub(super) async fn clipboard_post(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<ClipboardWrite>,
) -> ApiResult<Json<ClipboardSnapshot>> {
    // The source is derived from the connection, never taken from the client:
    // a remote client must not be able to claim "desktop" and suppress the
    // host's system-clipboard write.
    let source = if addr.ip().is_loopback() {
        "desktop"
    } else {
        "phone"
    };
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
    {
        let mut data = state.inner.clipboard.lock().await;
        if data.hash.as_deref() != Some(hash.as_str()) {
            data.text = body.text;
            data.hash = Some(hash);
            data.updated_at = Some(now_ms());
            data.source = Some(source.to_string());
            data.revision += 1;
        }
    }
    Ok(Json(state.clipboard_snapshot().await))
}

pub(super) async fn clipboard_clear(State(state): State<HubState>) -> Json<ClipboardSnapshot> {
    state.clear_clipboard().await;
    Json(state.clipboard_snapshot().await)
}
