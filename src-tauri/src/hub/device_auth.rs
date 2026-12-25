//! Device identity, challenge-response authentication and trusted-device
//! management endpoints shared with the Node Hub.

use super::*;
use crate::identity::{
    self, DevicePublicIdentity, TrustedDevice, PROTOCOL_VERSION,
};
use x25519_dalek::StaticSecret;

const CHALLENGE_TTL: Duration = Duration::from_secs(30);
const AUTO_TOKEN_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_CHALLENGES: usize = 128;
const AUTH_WINDOW: Duration = Duration::from_secs(60);
const AUTH_PER_IP: u32 = 60;
const AUTH_GLOBAL: u32 = 600;

pub(super) struct AuthChallenge {
    pub client_identity: DevicePublicIdentity,
    pub client_nonce: String,
    pub host_nonce: String,
    pub client_ephemeral: String,
    pub host_ephemeral: String,
    pub host_ephemeral_secret: StaticSecret,
    pub expires_at: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChallengeInput {
    protocol: u8,
    client_identity: DevicePublicIdentity,
    client_nonce: String,
    client_ephemeral_public_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChallengeResponse {
    protocol: u8,
    challenge_id: String,
    expires_at: u64,
    host_nonce: String,
    host_ephemeral_public_key: String,
    host_identity: DevicePublicIdentity,
    host_signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoConnectInput {
    protocol: u8,
    challenge_id: String,
    client_signature: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoConnectResponse {
    protocol: u8,
    nonce: String,
    ciphertext: String,
    host_signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrustUpdateInput {
    name: Option<String>,
    auto_connect: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrustSettingsResponse {
    auto_connect_enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrustSettingsInput {
    enabled: bool,
}

fn loopback_only(addr: SocketAddr) -> ApiResult<()> {
    if addr.ip().is_loopback() {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "只有主机本机可以管理已匹配设备",
        ))
    }
}

async fn auth_limited(state: &HubState, ip: IpAddr) -> bool {
    let now = Instant::now();
    let mut per_ip = state.inner.auth_requests.lock().await;
    let entry = per_ip
        .entry(ip)
        .or_insert((0, now + AUTH_WINDOW));
    if now >= entry.1 {
        *entry = (0, now + AUTH_WINDOW);
    }
    if entry.0 >= AUTH_PER_IP {
        return true;
    }
    entry.0 += 1;
    drop(per_ip);

    let mut global = state.inner.auth_global.lock().await;
    if now >= global.1 {
        *global = (0, now + AUTH_WINDOW);
    }
    if global.0 >= AUTH_GLOBAL {
        return true;
    }
    global.0 += 1;
    false
}

async fn clean_challenges(state: &HubState) {
    let now = Instant::now();
    state
        .inner
        .auth_challenges
        .lock()
        .await
        .retain(|_, challenge| challenge.expires_at > now);
}

pub(super) async fn consume_challenge(
    state: &HubState,
    challenge_id: &str,
) -> ApiResult<AuthChallenge> {
    let challenge = state
        .inner
        .auth_challenges
        .lock()
        .await
        .remove(challenge_id)
        .ok_or_else(|| ApiError::not_found("认证挑战不存在或已使用"))?;
    if challenge.expires_at <= Instant::now() {
        return Err(ApiError::new(StatusCode::GONE, "认证挑战已过期"));
    }
    Ok(challenge)
}

pub(super) async fn get_identity(State(state): State<HubState>) -> Json<DevicePublicIdentity> {
    Json(state.inner.identity.public_identity())
}

pub(super) async fn create_challenge(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<ChallengeInput>,
) -> ApiResult<(StatusCode, Json<ChallengeResponse>)> {
    if auth_limited(&state, addr.ip()).await {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "认证请求过多，请稍后再试",
        ));
    }
    if body.protocol != PROTOCOL_VERSION {
        return Err(ApiError::bad_request("不支持的认证协议"));
    }
    identity::validate_public_identity(&body.client_identity)
        .map_err(ApiError::bad_request)?;
    let client_nonce = identity::canonical_b64(&body.client_nonce, 32)
        .map_err(ApiError::bad_request)?;
    let client_ephemeral = identity::canonical_b64(&body.client_ephemeral_public_key, 32)
        .map_err(ApiError::bad_request)?;

    clean_challenges(&state).await;
    let mut challenges = state.inner.auth_challenges.lock().await;
    if challenges.len() >= MAX_CHALLENGES {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "待处理认证挑战过多，请稍后再试",
        ));
    }
    let host_identity = state.inner.identity.public_identity();
    let host_nonce = identity::b64(&identity::random_bytes::<32>());
    let host_secret = identity::ephemeral_secret();
    let host_ephemeral = identity::b64(&identity::x25519_public(&host_secret));
    let hello = identity::hello_transcript(
        &host_identity,
        &body.client_identity,
        &client_nonce,
        &host_nonce,
        &client_ephemeral,
        &host_ephemeral,
    );
    let host_signature = state.inner.identity.sign(&hello);
    let challenge_id = Uuid::new_v4().to_string();
    let expires_at = Instant::now() + CHALLENGE_TTL;
    let expires_at_ms = identity::now_ms() + CHALLENGE_TTL.as_millis() as u64;
    challenges.insert(
        challenge_id.clone(),
        AuthChallenge {
            client_identity: body.client_identity,
            client_nonce,
            host_nonce: host_nonce.clone(),
            client_ephemeral,
            host_ephemeral: host_ephemeral.clone(),
            host_ephemeral_secret: host_secret,
            expires_at,
        },
    );
    Ok((
        StatusCode::CREATED,
        Json(ChallengeResponse {
            protocol: PROTOCOL_VERSION,
            challenge_id,
            expires_at: expires_at_ms,
            host_nonce,
            host_ephemeral_public_key: host_ephemeral,
            host_identity,
            host_signature,
        }),
    ))
}

pub(super) async fn auto_connect(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<AutoConnectInput>,
) -> ApiResult<Json<AutoConnectResponse>> {
    if auth_limited(&state, addr.ip()).await {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "认证请求过多，请稍后再试",
        ));
    }
    if body.protocol != PROTOCOL_VERSION {
        return Err(ApiError::bad_request("不支持的认证协议"));
    }
    let challenge = consume_challenge(&state, &body.challenge_id).await?;
    let host_identity = state.inner.identity.public_identity();
    let proof = identity::client_proof_transcript(
        &host_identity,
        &challenge.client_identity,
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
    );
    identity::verify_signature(
        &challenge.client_identity,
        &proof,
        &body.client_signature,
    )
    .map_err(|_| ApiError::new(StatusCode::UNAUTHORIZED, "设备身份校验失败"))?;

    let record = state
        .inner
        .identity
        .get_trusted(&challenge.client_identity.fingerprint)
        .ok_or_else(|| ApiError::with_code(StatusCode::FORBIDDEN, "此设备尚未被主机记住", "not_trusted"))?;
    if record.public_key != challenge.client_identity.public_key {
        return Err(ApiError::with_code(
            StatusCode::FORBIDDEN,
            "设备公钥已变化，请重新配对",
            "identity_changed",
        ));
    }
    if !state.inner.identity.auto_connect_enabled() || !record.auto_connect {
        return Err(ApiError::with_code(
            StatusCode::FORBIDDEN,
            "此设备的自动连接已关闭",
            "auto_connect_disabled",
        ));
    }

    let client_ephemeral_raw: [u8; 32] = identity::decode_b64_exact(
        &challenge.client_ephemeral,
        32,
    )
    .map_err(ApiError::bad_request)?
    .try_into()
    .map_err(|_| ApiError::bad_request("客户端临时公钥无效"))?;
    let shared = identity::x25519_shared(
        &challenge.host_ephemeral_secret,
        &client_ephemeral_raw,
    );
    let key = identity::derive_session_key(
        &shared,
        &host_identity,
        &challenge.client_identity,
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
    )
    .map_err(ApiError::internal)?;

    let (token, expires_at) = super::connect::create_token_for(
        &state,
        AUTO_TOKEN_TTL,
        Some(challenge.client_identity.fingerprint.clone()),
        None,
    )
    .await;
    let (ciphertext, nonce) = identity::encrypt_session_token(
        &key,
        &proof,
        &token,
        expires_at,
    )
    .map_err(ApiError::internal)?;
    let result_transcript = identity::auto_result_transcript(
        &host_identity,
        &challenge.client_identity,
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
        &nonce,
        &ciphertext,
    );
    let host_signature = state.inner.identity.sign(&result_transcript);
    let _ = state
        .inner
        .identity
        .touch_connected(&challenge.client_identity.fingerprint);
    Ok(Json(AutoConnectResponse {
        protocol: PROTOCOL_VERSION,
        nonce,
        ciphertext,
        host_signature,
    }))
}

pub(super) async fn get_trust_settings(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> ApiResult<Json<TrustSettingsResponse>> {
    loopback_only(addr)?;
    Ok(Json(TrustSettingsResponse {
        auto_connect_enabled: state.inner.identity.auto_connect_enabled(),
    }))
}

pub(super) async fn update_trust_settings(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<TrustSettingsInput>,
) -> ApiResult<Json<TrustSettingsResponse>> {
    loopback_only(addr)?;
    let auto_connect_enabled = state
        .inner
        .identity
        .set_auto_connect_enabled(body.enabled)
        .map_err(ApiError::internal)?;
    Ok(Json(TrustSettingsResponse {
        auto_connect_enabled,
    }))
}

pub(super) async fn list_trusted_devices(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> ApiResult<Json<Vec<TrustedDevice>>> {
    loopback_only(addr)?;
    Ok(Json(state.inner.identity.list_trusted()))
}

pub(super) async fn update_trusted_device(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    AxumPath(fingerprint): AxumPath<String>,
    Json(body): Json<TrustUpdateInput>,
) -> ApiResult<Json<TrustedDevice>> {
    loopback_only(addr)?;
    if fingerprint.len() != 64 || !fingerprint.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ApiError::not_found("已匹配设备不存在"));
    }
    if body.name.is_none() && body.auto_connect.is_none() {
        return Err(ApiError::bad_request("没有需要更新的字段"));
    }
    state
        .inner
        .identity
        .update_trusted(
            &fingerprint.to_ascii_lowercase(),
            body.name.as_deref(),
            body.auto_connect,
        )
        .map(Json)
        .map_err(|error| {
            if error.contains("不存在") {
                ApiError::not_found(error)
            } else {
                ApiError::internal(error)
            }
        })
}

pub(super) async fn forget_trusted_device(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    AxumPath(fingerprint): AxumPath<String>,
) -> ApiResult<StatusCode> {
    loopback_only(addr)?;
    let fingerprint = fingerprint.to_ascii_lowercase();
    state
        .inner
        .identity
        .forget(&fingerprint)
        .map_err(ApiError::internal)?;
    let mut tokens = state.inner.tokens.write().await;
    tokens.retain(|entry| entry.device_fingerprint.as_deref() != Some(fingerprint.as_str()));
    Ok(StatusCode::NO_CONTENT)
}
