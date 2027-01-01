//! Connect requests: create, list, status, host decision.

use super::*;
use super::device_auth;
use crate::identity::{self, DevicePublicIdentity};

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
    client_identity: Option<DevicePublicIdentity>,
    remembered: bool,
    host_signature: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectRequestInput {
    name: Option<String>,
    challenge_id: Option<String>,
    client_signature: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectRequestCreated {
    request_id: String,
    request_secret: String,
    expires_at: u64,
    ttl_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingConnectRequest {
    id: String,
    name: String,
    ip: String,
    created_at: u64,
    expires_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    identity: Option<DevicePublicIdentity>,
    can_remember: bool,
}

#[derive(Serialize)]
pub(super) struct PendingConnectList {
    requests: Vec<PendingConnectRequest>,
}

#[derive(Deserialize)]
pub(super) struct ConnectDecision {
    #[serde(default)]
    approve: bool,
    #[serde(default)]
    remember: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectStatusResponse {
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_identity: Option<DevicePublicIdentity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remembered: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_signature: Option<String>,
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

pub(super) async fn create_token_for(
    state: &HubState,
    ttl: Duration,
    device_fingerprint: Option<String>,
    device_label: Option<String>,
) -> (String, u64) {
    let token = identity::b64(&identity::random_bytes::<32>());
    let expires_at = Instant::now() + ttl;
    let expires_ms = now_ms() + ttl.as_millis() as u64;
    let mut tokens = state.inner.tokens.write().await;
    let now = Instant::now();
    tokens.retain(|entry| entry.expires_at > now);
    if tokens.len() >= 256 {
        tokens.remove(0);
    }
    tokens.push(TokenEntry {
        token: token.clone(),
        expires_at,
        device_fingerprint,
        device_label,
    });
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
    let clean_name = sanitize_connect_name(body.name.as_deref());
    let client_identity = match (body.challenge_id.as_deref(), body.client_signature.as_deref()) {
        (Some(challenge_id), Some(signature)) => {
            let challenge = device_auth::consume_challenge(&state, challenge_id).await?;
            let transcript = identity::connect_request_transcript(
                &state.inner.identity.public_identity(),
                &challenge.client_identity,
                &challenge.client_nonce,
                &challenge.host_nonce,
                &challenge.client_ephemeral,
                &challenge.host_ephemeral,
                &clean_name,
            );
            identity::verify_signature(&challenge.client_identity, &transcript, signature)
                .map_err(|_| ApiError::new(StatusCode::UNAUTHORIZED, "设备身份校验失败"))?;
            Some(challenge.client_identity)
        }
        (None, None) => None,
        _ => return Err(ApiError::bad_request("认证挑战参数不完整")),
    };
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
        name: clean_name,
        ip: addr.ip().to_string(),
        created_at_ms: now_ms(),
        expires_at,
        expires_at_ms: expires_ms,
        status: "pending".to_string(),
        token: None,
        token_expires_at: None,
        client_identity,
        remembered: false,
        host_signature: None,
    };
    requests.insert(id.clone(), request);
    Ok((
        StatusCode::CREATED,
        Json(ConnectRequestCreated {
            request_id: id,
            request_secret: secret,
            expires_at: expires_ms,
            ttl_ms: ttl.as_millis() as u64,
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
            identity: request.client_identity.clone(),
            can_remember: request.client_identity.is_some(),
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
            host_identity: request
                .client_identity
                .as_ref()
                .map(|_| state.inner.identity.public_identity()),
            remembered: request
                .client_identity
                .as_ref()
                .map(|_| request.remembered),
            host_signature: request.host_signature.clone(),
        }));
    }
    if request.status == "denied" {
        return Ok(Json(ConnectStatusResponse {
            status: "denied".to_string(),
            token: None,
            expires_at: None,
            host_identity: None,
            remembered: None,
            host_signature: None,
        }));
    }
    if request.expires_at <= Instant::now() {
        return Ok(Json(ConnectStatusResponse {
            status: "expired".to_string(),
            token: None,
            expires_at: None,
            host_identity: None,
            remembered: None,
            host_signature: None,
        }));
    }
    Ok(Json(ConnectStatusResponse {
        status: "pending".to_string(),
        token: None,
        expires_at: Some(request.expires_at_ms),
        host_identity: None,
        remembered: None,
        host_signature: None,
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
        let remember = body.remember && request.client_identity.is_some();
        if remember {
            if let Some(client) = request.client_identity.as_ref() {
                state
                    .inner
                    .identity
                    .remember(client, &request.name, true)
                    .map_err(ApiError::internal)?;
                let _ = state.inner.identity.touch_connected(&client.fingerprint);
            }
        }
        let (token, expires_ms) = create_token_for(
            &state,
            token_ttl(),
            request
                .client_identity
                .as_ref()
                .map(|client| client.fingerprint.clone()),
            request
                .client_identity
                .as_ref()
                .map(|_| request.name.clone()),
        )
        .await;
        if let Some(client) = request.client_identity.as_ref() {
            let host = state.inner.identity.public_identity();
            let transcript = identity::approved_transcript(
                &host,
                client,
                &request.id,
                remember,
                &identity::token_hash(&token),
                expires_ms,
            );
            request.host_signature = Some(state.inner.identity.sign(&transcript));
            request.remembered = remember;
        }
        request.status = "approved".to_string();
        request.token = Some(token);
        request.token_expires_at = Some(expires_ms);
        return Ok(Json(ConnectStatusResponse {
            status: "approved".to_string(),
            token: None,
            expires_at: Some(request.expires_at_ms),
            host_identity: None,
            remembered: None,
            host_signature: None,
        }));
    }
    request.status = "denied".to_string();
    Ok(Json(ConnectStatusResponse {
        status: "denied".to_string(),
        token: None,
        expires_at: None,
        host_identity: None,
        remembered: None,
        host_signature: None,
    }))
}
