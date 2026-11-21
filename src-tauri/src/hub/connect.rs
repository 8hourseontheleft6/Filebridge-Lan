//! Connect requests: create, list, status, host decision.

use super::*;

pub(super) struct ConnectRequest {
    id: String,
    secret: String,
    name: String,
    ip: String,
    created_at_ms: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    status: String,
    token: Option<String>,
    token_expires_at: Option<u64>,
}

#[derive(Deserialize)]
pub(super) struct ConnectRequestInput {
    name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectRequestCreated {
    request_id: String,
    request_secret: String,
    expires_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingConnectRequest {
    id: String,
    name: String,
    ip: String,
    created_at: u64,
    expires_at: u64,
}

#[derive(Serialize)]
pub(super) struct PendingConnectList {
    requests: Vec<PendingConnectRequest>,
}

#[derive(Deserialize)]
pub(super) struct ConnectDecision {
    #[serde(default)]
    approve: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectStatusResponse {
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn sanitize_connect_name(value: Option<&str>) -> String {
    let clean: String = value
        .unwrap_or("")
        .chars()
        .filter(|ch| !ch.is_control())
        .take(40)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() { "未命名设备".to_string() } else { clean.to_string() }
}

async fn connect_limited(state: &HubState, ip: IpAddr) -> bool {
    let now = Instant::now();
    let mut failures = state.inner.connect_failures.lock().await;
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

    let mut global = state.inner.connect_global.lock().await;
    if now >= global.1 {
        *global = (0, now + Duration::from_secs(60));
    }
    global.0 += 1;
    global.0 > 120
}

async fn clean_connect_requests(state: &HubState) {
    let now = Instant::now();
    let mut requests = state.inner.connect_requests.lock().await;
    requests.retain(|_, request| {
        request.expires_at + Duration::from_secs(5 * 60) > now
    });
}

async fn create_connect_token(state: &HubState) -> (String, u64) {
    let token = format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    let expires_at = Instant::now() + token_ttl();
    let expires_ms = now_ms() + token_ttl().as_millis() as u64;
    let mut tokens = state.inner.tokens.write().await;
    let now = Instant::now();
    tokens.retain(|entry| entry.expires_at > now);
    if tokens.len() >= 256 {
        tokens.remove(0);
    }
    tokens.push(TokenEntry { token: token.clone(), expires_at });
    (token, expires_ms)
}

fn connect_ttl() -> Duration {
    std::env::var("FILEBRIDGE_CONNECT_TTL_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or_else(|| Duration::from_secs(60))
}

pub(super) async fn create_connect_request(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<ConnectRequestInput>,
) -> ApiResult<(StatusCode, Json<ConnectRequestCreated>)> {
    if connect_limited(&state, addr.ip()).await {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "连接请求过多，请稍后再试",
        ));
    }
    clean_connect_requests(&state).await;
    let mut requests = state.inner.connect_requests.lock().await;
    let pending = requests
        .values()
        .filter(|request| request.status == "pending" && request.expires_at > Instant::now())
        .count();
    if pending >= 8 {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "主机待确认请求过多，请稍后再试",
        ));
    }
    let id = Uuid::new_v4().to_string();
    let secret = format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    let now = Instant::now();
    let ttl = connect_ttl();
    let expires_at = now + ttl;
    let expires_ms = now_ms() + ttl.as_millis() as u64;
    let request = ConnectRequest {
        id: id.clone(),
        secret: secret.clone(),
        name: sanitize_connect_name(body.name.as_deref()),
        ip: addr.ip().to_string(),
        created_at_ms: now_ms(),
        expires_at,
        expires_at_ms: expires_ms,
        status: "pending".to_string(),
        token: None,
        token_expires_at: None,
    };
    requests.insert(id.clone(), request);
    Ok((
        StatusCode::CREATED,
        Json(ConnectRequestCreated {
            request_id: id,
            request_secret: secret,
            expires_at: expires_ms,
        }),
    ))
}

pub(super) async fn list_connect_requests(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> ApiResult<Json<PendingConnectList>> {
    if !addr.ip().is_loopback() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "只有主机本机可以查看连接请求",
        ));
    }
    clean_connect_requests(&state).await;
    let requests = state.inner.connect_requests.lock().await;
    let mut list: Vec<PendingConnectRequest> = requests
        .values()
        .filter(|request| request.status == "pending" && request.expires_at > Instant::now())
        .map(|request| PendingConnectRequest {
            id: request.id.clone(),
            name: request.name.clone(),
            ip: request.ip.clone(),
            created_at: request.created_at_ms,
            expires_at: request.expires_at_ms,
        })
        .collect();
    list.sort_by_key(|request| request.created_at);
    Ok(Json(PendingConnectList { requests: list }))
}

pub(super) async fn connect_request_status(
    State(state): State<HubState>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
) -> ApiResult<Json<ConnectStatusResponse>> {
    let secret = headers
        .get("x-connect-secret")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let requests = state.inner.connect_requests.lock().await;
    let request = requests
        .get(&id)
        .filter(|request| constant_time_eq(request.secret.as_str(), secret))
        .ok_or_else(|| ApiError::not_found("连接请求不存在"))?;
    if request.status == "approved" {
        return Ok(Json(ConnectStatusResponse {
            status: "approved".to_string(),
            token: request.token.clone(),
            expires_at: request.token_expires_at,
        }));
    }
    if request.status == "denied" {
        return Ok(Json(ConnectStatusResponse {
            status: "denied".to_string(),
            token: None,
            expires_at: None,
        }));
    }
    if request.expires_at <= Instant::now() {
        return Ok(Json(ConnectStatusResponse {
            status: "expired".to_string(),
            token: None,
            expires_at: None,
        }));
    }
    Ok(Json(ConnectStatusResponse {
        status: "pending".to_string(),
        token: None,
        expires_at: Some(request.expires_at_ms),
    }))
}

pub(super) async fn decide_connect_request(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<ConnectDecision>,
) -> ApiResult<Json<ConnectStatusResponse>> {
    if !addr.ip().is_loopback() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "只有主机本机可以确认连接",
        ));
    }
    clean_connect_requests(&state).await;
    let mut requests = state.inner.connect_requests.lock().await;
    let request = requests
        .get_mut(&id)
        .ok_or_else(|| ApiError::not_found("连接请求不存在"))?;
    if request.expires_at <= Instant::now() {
        return Err(ApiError::new(StatusCode::GONE, "连接请求已过期"));
    }
    if request.status != "pending" {
        return Err(ApiError::new(StatusCode::CONFLICT, "连接请求已处理"));
    }
    if body.approve {
        let (token, expires_ms) = create_connect_token(&state).await;
        request.status = "approved".to_string();
        request.token = Some(token);
        request.token_expires_at = Some(expires_ms);
        return Ok(Json(ConnectStatusResponse {
            status: "approved".to_string(),
            token: None,
            expires_at: Some(request.expires_at_ms),
        }));
    }
    request.status = "denied".to_string();
    Ok(Json(ConnectStatusResponse {
        status: "denied".to_string(),
        token: None,
        expires_at: None,
    }))
}
