//! Session pairing, bearer tokens and Host/Origin guards.

use super::*;

pub(super) fn generate_session_code() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    let value = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) % 1_000_000;
    format!("{value:06}")
}

pub(super) fn browser_device_label() -> String {
    let id = Uuid::new_v4().simple().to_string();
    format!("浏览器 {}", id[..4].to_ascii_uppercase())
}

#[derive(Serialize)]
pub(super) struct SessionInfo {
    code: String,
}

#[derive(Deserialize)]
pub(super) struct PairRequest {
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PairResponse {
    token: String,
    expires_at: u64,
}

fn host_parts(value: &str) -> (String, Option<u16>) {
    if let Some(rest) = value.strip_prefix('[') {
        if let Some((host, tail)) = rest.split_once(']') {
            let port = tail.strip_prefix(':').and_then(|port| port.parse().ok());
            return (host.to_ascii_lowercase(), port);
        }
    }
    if let Some((host, port)) = value.rsplit_once(':') {
        if let Ok(port) = port.parse::<u16>() {
            return (host.to_ascii_lowercase(), Some(port));
        }
    }
    (value.to_ascii_lowercase(), None)
}

fn allowed_host(state: &HubState, host: &str) -> bool {
    let (name, port) = host_parts(host);
    if port.is_some_and(|port| port != state.inner.port) {
        return false;
    }
    if name == "localhost" || name == "127.0.0.1" || name == "::1" {
        return true;
    }
    state.inner.local_ips.iter().any(|ip| ip == &name)
}

fn allowed_origin(state: &HubState, origin: &str) -> bool {
    if origin == "http://tauri.localhost" {
        return true;
    }
    let Some(rest) = origin.strip_prefix("http://") else {
        return false;
    };
    let (host, port) = host_parts(rest);
    let port = port.unwrap_or(80);
    let local = host == "localhost" || host == "127.0.0.1" || host == "::1";
    let lan = state.inner.local_ips.iter().any(|ip| ip == &host);
    if !(local || lan) {
        return false;
    }
    port == state.inner.port || port == 5173
}

pub(super) async fn security_guard(
    State(state): State<HubState>,
    request: Request,
    next: Next,
) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !allowed_host(&state, host) {
        return ApiError::new(StatusCode::FORBIDDEN, "Host 不允许").into_response();
    }

    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let close_after_response = request.uri().path().starts_with("/api/upload/chunk");
    if let Some(origin) = origin.as_deref() {
        if origin == "null" || !allowed_origin(&state, origin) {
            return ApiError::new(StatusCode::FORBIDDEN, "Origin 不允许").into_response();
        }
    }

    let mut response = if request.method() == axum::http::Method::OPTIONS {
        Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::NO_CONTENT.into_response())
    } else {
        next.run(request).await
    };

    if close_after_response {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }

    if let Some(origin) = origin.as_deref() {
        if let Ok(value) = HeaderValue::from_str(origin) {
            response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
            response.headers_mut().insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
            );
            response.headers_mut().insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(
                    "Content-Type, Range, Authorization, X-Filebridge-Token, X-Connect-Secret",
                ),
            );
            response.headers_mut().insert(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                HeaderValue::from_static(
                    "Content-Disposition, Content-Range, Content-Length",
                ),
            );
            response.headers_mut().insert(header::VARY, HeaderValue::from_static("Origin"));
        }
    }

    response
}

fn request_token(request: &Request) -> Option<String> {
    if let Some(value) = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return Some(value.to_string());
    }
    if let Some(value) = request
        .headers()
        .get("x-filebridge-token")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return Some(value.to_string());
    }
    request.uri().query().and_then(|query| {
        query.split('&').find_map(|pair| {
            let (key, value) = pair.split_once('=')?;
            if key == "token" && !value.is_empty() {
                Some(value.to_string())
            } else {
                None
            }
        })
    })
}

pub(super) async fn require_token(
    State(state): State<HubState>,
    mut request: Request,
    next: Next,
) -> Response {
    let Some(provided) = request_token(&request) else {
        return ApiError::new(StatusCode::UNAUTHORIZED, "未授权").into_response();
    };
    let now = Instant::now();
    let mut tokens = state.inner.tokens.write().await;
    tokens.retain(|entry| {
        entry.expires_at > now
            && entry
                .device_fingerprint
                .as_deref()
                .map_or(true, |fingerprint| state.inner.identity.is_trusted(fingerprint))
    });
    let authorized = tokens
        .iter()
        .find(|entry| constant_time_eq(&entry.token, &provided))
        .map(|entry| AuthContext {
            device_fingerprint: entry.device_fingerprint.clone(),
            device_label: entry.device_label.clone(),
        });
    drop(tokens);
    let Some(auth) = authorized else {
        return ApiError::new(StatusCode::UNAUTHORIZED, "未授权").into_response();
    };
    request.extensions_mut().insert(auth);
    next.run(request).await
}

async fn pair_limited(state: &HubState, ip: IpAddr) -> bool {
    let now = Instant::now();
    let mut failures = state.inner.pair_failures.lock().await;
    let window = failures
        .entry(ip)
        .or_insert((0, now + Duration::from_secs(60)));
    if now >= window.1 {
        *window = (0, now + Duration::from_secs(60));
    }
    if window.0 >= 10 {
        return true;
    }
    window.0 += 1;
    drop(failures);

    let mut global = state.inner.pair_global.lock().await;
    if now >= global.1 {
        *global = (0, now + Duration::from_secs(60));
    }
    global.0 += 1;
    global.0 > 300
}

pub(super) async fn pair(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<PairRequest>,
) -> ApiResult<Json<PairResponse>> {
    if pair_limited(&state, addr.ip()).await {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "配对尝试次数过多，请稍后再试",
        ));
    }

    let expected = state.inner.session_code.read().await.clone();
    if !constant_time_eq(body.code.trim(), &expected) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "配对失败"));
    }

    state.inner.pair_failures.lock().await.remove(&addr.ip());
    let token = format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    let expires_at = Instant::now() + token_ttl();
    {
        let mut tokens = state.inner.tokens.write().await;
        let now = Instant::now();
        tokens.retain(|entry| {
            entry.expires_at > now
                && entry
                    .device_fingerprint
                    .as_deref()
                    .map_or(true, |fingerprint| state.inner.identity.is_trusted(fingerprint))
        });
        if tokens.len() >= 256 {
            tokens.remove(0);
        }
        tokens.push(TokenEntry {
            token: token.clone(),
            expires_at,
            device_fingerprint: None,
            device_label: Some(browser_device_label()),
        });
    }
    let expires_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .saturating_add(token_ttl())
        .as_millis() as u64;

    Ok(Json(PairResponse { token, expires_at: expires_ms }))
}
pub(super) async fn get_session(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> ApiResult<Json<SessionInfo>> {
    if !addr.ip().is_loopback() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "会话码只允许本机读取",
        ));
    }
    let code = state.inner.session_code.read().await.clone();
    Ok(Json(SessionInfo { code }))
}

pub(super) async fn rotate_session(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> ApiResult<Json<SessionInfo>> {
    if !addr.ip().is_loopback() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "会话码只允许本机轮换",
        ));
    }
    let code = generate_session_code();
    *state.inner.session_code.write().await = code.clone();
    let mut tokens = state.inner.tokens.write().await;
    tokens.clear();
    state.inner.inboxes.lock().await.clear();
    Ok(Json(SessionInfo { code }))
}
