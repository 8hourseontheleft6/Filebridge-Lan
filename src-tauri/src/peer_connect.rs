//! Desktop peer connection orchestration: device trust commands, legacy
//! host-approval fallback and authenticated automatic reconnection.

use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::Mutex,
    time::Duration,
};

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use tauri::State;
use x25519_dalek::StaticSecret;

use crate::{
    discovery::Peer,
    identity::{
        self, DevicePublicIdentity, IdentityState, TrustedDevice, PROTOCOL_VERSION,
    },
    lan_service::LanServiceState,
};

const REQUEST_HEADER: &str = "x-connect-secret";

#[derive(Default)]
pub struct PeerConnectState {
    pending: Mutex<HashMap<String, PendingPeerConnect>>,
}

struct PendingPeerConnect {
    peer: Peer,
    base: String,
    request_id: String,
    request_secret: String,
    request_expires_at: u64,
    host_identity: Option<DevicePublicIdentity>,
}

enum PollOutcome {
    Pending(Option<u64>),
    Denied,
    Expired,
    Approved {
        token: String,
        expires_at: u64,
        remembered: bool,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerConnectResult {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_expires_at: Option<u64>,
    pub remembered: bool,
    pub automatic: bool,
    pub peer: Peer,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChallengeRequest<'a> {
    protocol: u8,
    client_identity: &'a DevicePublicIdentity,
    client_nonce: &'a str,
    client_ephemeral_public_key: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChallengeResponse {
    protocol: u8,
    challenge_id: String,
    expires_at: u64,
    host_nonce: String,
    host_ephemeral_public_key: String,
    host_identity: DevicePublicIdentity,
    host_signature: String,
}

struct ActiveChallenge {
    challenge_id: String,
    host_identity: DevicePublicIdentity,
    client_nonce: String,
    host_nonce: String,
    client_ephemeral: String,
    host_ephemeral: String,
    client_secret: StaticSecret,
    proof_transcript: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoConnectResponse {
    protocol: u8,
    nonce: String,
    ciphertext: String,
    host_signature: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AutoConnectRequest<'a> {
    protocol: u8,
    challenge_id: &'a str,
    client_signature: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectRequestInput<'a> {
    name: &'a str,
    challenge_id: Option<&'a str>,
    client_signature: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectRequestCreated {
    request_id: String,
    request_secret: String,
    expires_at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectStatusResponse {
    status: String,
    token: Option<String>,
    expires_at: Option<u64>,
    host_identity: Option<DevicePublicIdentity>,
    remembered: Option<bool>,
    host_signature: Option<String>,
}

enum AutoAttempt {
    Connected {
        token: String,
        expires_at: u64,
    },
    Untrusted,
    Disabled,
    IdentityChanged,
}

// HTTP Date and expiresAt share the issuer's clock. Only the Hub authorizes
// requests and enforces single use. Local deadlines schedule UI and cache expiry.
fn issuer_time(response: &reqwest::Response) -> Option<u64> {
    let date = response.headers().get(reqwest::header::DATE)?.to_str().ok()?;
    let time = httpdate::parse_http_date(date).ok()?;
    Some(time.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

fn local_deadline(expiry: u64, issuer: Option<u64>, now: u64, limit: u64) -> u64 {
    let remaining = issuer.map_or(expiry.min(60_000), |time| expiry.saturating_sub(time));
    now.saturating_add(remaining.min(limit))
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "无法初始化局域网连接".to_string())
}

fn peer_target(lan: &LanServiceState, peer_id: &str) -> Result<(Peer, Ipv4Addr, u16), String> {
    let peer = lan
        .peers()
        .into_iter()
        .find(|peer| peer.id == peer_id)
        .ok_or_else(|| "附近电脑已不在线，请刷新后重试".to_string())?;
    let ip: Ipv4Addr = peer.ip.parse().map_err(|_| "附近电脑地址无效".to_string())?;
    if !lan.status().running
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || peer.port == 0
    {
        return Err("附近电脑地址不可用".to_string());
    }
    let port = peer.port;
    Ok((peer, ip, port))
}

fn device_name() -> String {
    let raw = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows 电脑".to_string());
    identity::sanitize_device_name(&raw)
}

fn api_error(status: StatusCode, body: &str) -> (StatusCode, Option<String>, String) {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let code = parsed
        .as_ref()
        .and_then(|value| value.get("code"))
        .and_then(|value| value.as_str())
        .map(ToString::to_string);
    let message = parsed
        .as_ref()
        .and_then(|value| value.get("error"))
        .and_then(|value| value.as_str())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("对方主机返回 HTTP {}", status.as_u16()));
    (status, code, message)
}

async fn fetch_host_identity(client: &Client, base: &str) -> Result<Option<DevicePublicIdentity>, String> {
    let response = client
        .get(format!("{base}/api/identity"))
        .send()
        .await
        .map_err(|_| "无法连接对方主机".to_string())?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let status = response.status();
    let text = response.text().await.map_err(|_| "读取对方身份失败".to_string())?;
    if !status.is_success() {
        let (_, _, message) = api_error(status, &text);
        return Err(message);
    }
    let host: DevicePublicIdentity =
        serde_json::from_str(&text).map_err(|_| "对方设备身份格式无效".to_string())?;
    identity::validate_public_identity(&host).map_err(|_| "对方设备公钥无效".to_string())?;
    Ok(Some(host))
}

async fn create_challenge(
    client: &Client,
    base: &str,
    local: &IdentityState,
    expected_host: &DevicePublicIdentity,
) -> Result<ActiveChallenge, String> {
    let client_nonce = identity::b64(&identity::random_bytes::<32>());
    let client_secret = identity::ephemeral_secret();
    let client_ephemeral = identity::b64(&identity::x25519_public(&client_secret));
    let public = local.public_identity();
    let request = ChallengeRequest {
        protocol: PROTOCOL_VERSION,
        client_identity: &public,
        client_nonce: &client_nonce,
        client_ephemeral_public_key: &client_ephemeral,
    };
    let response = client
        .post(format!("{base}/api/identity/challenge"))
        .json(&request)
        .send()
        .await
        .map_err(|_| "无法请求自动连接挑战".to_string())?;
    let status = response.status();
    let issued = issuer_time(&response);
    let text = response.text().await.map_err(|_| "读取认证挑战失败".to_string())?;
    if !status.is_success() {
        let (_, _, message) = api_error(status, &text);
        return Err(message);
    }
    let data: ChallengeResponse =
        serde_json::from_str(&text).map_err(|_| "认证挑战格式无效".to_string())?;
    if data.protocol != PROTOCOL_VERSION {
        return Err("对方认证协议版本不兼容".to_string());
    }
    identity::validate_public_identity(&data.host_identity)
        .map_err(|_| "对方主机身份无效".to_string())?;
    if data.host_identity.fingerprint != expected_host.fingerprint
        || data.host_identity.public_key != expected_host.public_key
    {
        return Err("对方主机身份发生变化".to_string());
    }
    if data.host_identity.fingerprint == public.fingerprint {
        return Err("不能连接到当前设备自身".to_string());
    }
    let host_nonce = identity::canonical_b64(&data.host_nonce, 32)
        .map_err(|_| "主机随机数无效".to_string())?;
    let host_ephemeral = identity::canonical_b64(&data.host_ephemeral_public_key, 32)
        .map_err(|_| "主机临时公钥无效".to_string())?;
    let hello = identity::hello_transcript(
        &data.host_identity,
        &public,
        &client_nonce,
        &host_nonce,
        &client_ephemeral,
        &host_ephemeral,
    );
    identity::verify_signature(&data.host_identity, &hello, &data.host_signature)
        .map_err(|_| "主机身份签名无效".to_string())?;
    let now = identity::now_ms();
    if local_deadline(data.expires_at, issued, now, 30_000) <= now {
        return Err("认证挑战已过期".to_string());
    }
    let proof_transcript = identity::client_proof_transcript(
        &data.host_identity,
        &public,
        &client_nonce,
        &host_nonce,
        &client_ephemeral,
        &host_ephemeral,
    );
    Ok(ActiveChallenge {
        challenge_id: data.challenge_id,
        host_identity: data.host_identity,
        client_nonce,
        host_nonce,
        client_ephemeral,
        host_ephemeral,
        client_secret,
        proof_transcript,
    })
}

async fn try_auto_connect(
    client: &Client,
    base: &str,
    local: &IdentityState,
    host: &DevicePublicIdentity,
) -> Result<AutoAttempt, String> {
    let Some(record) = local.get_trusted(&host.fingerprint) else {
        return Ok(AutoAttempt::Untrusted);
    };
    if record.public_key != host.public_key {
        return Ok(AutoAttempt::IdentityChanged);
    }
    if !local.auto_connect_enabled() || !record.auto_connect {
        return Ok(AutoAttempt::Disabled);
    }

    let challenge = create_challenge(client, base, local, host).await?;
    let signature = local.sign(&challenge.proof_transcript);
    let response = client
        .post(format!("{base}/api/connect/auto"))
        .json(&AutoConnectRequest {
            protocol: PROTOCOL_VERSION,
            challenge_id: &challenge.challenge_id,
            client_signature: &signature,
        })
        .send()
        .await
        .map_err(|_| "自动连接请求失败".to_string())?;
    let status = response.status();
    let issued = issuer_time(&response);
    let text = response.text().await.map_err(|_| "读取自动连接结果失败".to_string())?;
    if !status.is_success() {
        let (_, code, message) = api_error(status, &text);
        return match code.as_deref() {
            Some("not_trusted") => Ok(AutoAttempt::Untrusted),
            Some("auto_connect_disabled") => Ok(AutoAttempt::Disabled),
            Some("identity_changed") => Ok(AutoAttempt::IdentityChanged),
            _ => Err(message),
        };
    }
    let data: AutoConnectResponse =
        serde_json::from_str(&text).map_err(|_| "自动连接结果格式无效".to_string())?;
    if data.protocol != PROTOCOL_VERSION {
        return Err("自动连接响应协议不兼容".to_string());
    }
    let result_transcript = identity::auto_result_transcript(
        host,
        &local.public_identity(),
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
        &data.nonce,
        &data.ciphertext,
    );
    identity::verify_signature(host, &result_transcript, &data.host_signature)
        .map_err(|_| "主机确认签名无效".to_string())?;
    let host_eph_raw: [u8; 32] = identity::decode_b64_exact(&challenge.host_ephemeral, 32)
        .map_err(|_| "主机临时公钥无效".to_string())?
        .try_into()
        .map_err(|_| "主机临时公钥无效".to_string())?;
    let shared = identity::x25519_shared(&challenge.client_secret, &host_eph_raw);
    let key = identity::derive_session_key(
        &shared,
        host,
        &local.public_identity(),
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
    )?;
    let (token, expires_at) = identity::decrypt_session_token(
        &key,
        &challenge.proof_transcript,
        &data.ciphertext,
        &data.nonce,
    )?;
    let now = identity::now_ms();
    let expires_at = local_deadline(expires_at, issued, now, 3_600_000);
    if expires_at <= now {
        return Err("自动连接授权已过期".to_string());
    }
    let _ = local.touch_connected(&host.fingerprint);
    Ok(AutoAttempt::Connected {
        token,
        expires_at,
    })
}

async fn create_manual_request(
    client: &Client,
    base: &str,
    local: &IdentityState,
    host: &DevicePublicIdentity,
) -> Result<(ConnectRequestCreated, DevicePublicIdentity), String> {
    let challenge = create_challenge(client, base, local, host).await?;
    let name = device_name();
    let transcript = identity::connect_request_transcript(
        &challenge.host_identity,
        &local.public_identity(),
        &challenge.client_nonce,
        &challenge.host_nonce,
        &challenge.client_ephemeral,
        &challenge.host_ephemeral,
        &name,
    );
    let signature = local.sign(&transcript);
    let response = client
        .post(format!("{base}/api/connect/requests"))
        .json(&ConnectRequestInput {
            name: &name,
            challenge_id: Some(&challenge.challenge_id),
            client_signature: Some(&signature),
        })
        .send()
        .await
        .map_err(|_| "创建连接请求失败".to_string())?;
    let status = response.status();
    let issued = issuer_time(&response);
    let text = response.text().await.map_err(|_| "读取连接请求失败".to_string())?;
    if !status.is_success() {
        let (_, _, message) = api_error(status, &text);
        return Err(message);
    }
    let mut created: ConnectRequestCreated =
        serde_json::from_str(&text).map_err(|_| "连接请求格式无效".to_string())?;
    created.expires_at = local_deadline(created.expires_at, issued, identity::now_ms(), 60_000);
    Ok((created, challenge.host_identity))
}

async fn create_legacy_request(
    client: &Client,
    base: &str,
) -> Result<ConnectRequestCreated, String> {
    let name = device_name();
    let response = client
        .post(format!("{base}/api/connect/requests"))
        .json(&serde_json::json!({ "name": name }))
        .send()
        .await
        .map_err(|_| "创建连接请求失败".to_string())?;
    let status = response.status();
    let issued = issuer_time(&response);
    let text = response.text().await.map_err(|_| "读取连接请求失败".to_string())?;
    if !status.is_success() {
        let (_, _, message) = api_error(status, &text);
        return Err(message);
    }
    let mut created: ConnectRequestCreated =
        serde_json::from_str(&text).map_err(|_| "连接请求格式无效".to_string())?;
    created.expires_at = local_deadline(created.expires_at, issued, identity::now_ms(), 60_000);
    Ok(created)
}

async fn poll_connect_request(
    client: &Client,
    pending: &PendingPeerConnect,
    local: &IdentityState,
) -> Result<PollOutcome, String> {
    let response = client
        .get(format!(
            "{}/api/connect/requests/{}",
            pending.base, pending.request_id
        ))
        .header(REQUEST_HEADER, &pending.request_secret)
        .send()
        .await
        .map_err(|_| "无法查询连接状态".to_string())?;
    let status = response.status();
    let issued = issuer_time(&response);
    let text = response.text().await.map_err(|_| "读取连接状态失败".to_string())?;
    if !status.is_success() {
        let (_, _, message) = api_error(status, &text);
        return Err(message);
    }
    let data: ConnectStatusResponse =
        serde_json::from_str(&text).map_err(|_| "连接状态格式无效".to_string())?;
    match data.status.as_str() {
        "pending" => Ok(PollOutcome::Pending(
            Some(pending.request_expires_at),
        )),
        "denied" => Ok(PollOutcome::Denied),
        "expired" => Ok(PollOutcome::Expired),
        "approved" => {
            let token = data
                .token
                .clone()
                .ok_or_else(|| "主机批准响应缺少授权".to_string())?;
            let expires_at = data.expires_at.unwrap_or(0);
            let mut remembered = false;
            if let Some(expected_host) = pending.host_identity.as_ref() {
                let actual_host = data
                    .host_identity
                    .as_ref()
                    .ok_or_else(|| "主机批准响应缺少设备身份".to_string())?;
                identity::validate_public_identity(actual_host)
                    .map_err(|_| "主机设备身份无效".to_string())?;
                if actual_host.fingerprint != expected_host.fingerprint
                    || actual_host.public_key != expected_host.public_key
                {
                    return Err("主机设备身份不匹配".to_string());
                }
                remembered = data.remembered.unwrap_or(false);
                let transcript = identity::approved_transcript(
                    actual_host,
                    &local.public_identity(),
                    &pending.request_id,
                    remembered,
                    &identity::token_hash(&token),
                    expires_at,
                );
                let signature = data
                    .host_signature
                    .as_deref()
                    .ok_or_else(|| "主机批准响应缺少签名".to_string())?;
                identity::verify_signature(actual_host, &transcript, signature)
                    .map_err(|_| "主机批准签名无效".to_string())?;
                if remembered {
                    local
                        .remember(actual_host, &pending.peer.name, true)
                        .map_err(|error| format!("保存已匹配设备失败：{error}"))?;
                }
                let _ = local.touch_connected(&actual_host.fingerprint);
            }
            Ok(PollOutcome::Approved {
                token,
                expires_at: local_deadline(expires_at, issued, identity::now_ms(), 43_200_000),
                remembered,
            })
        }
        _ => Err("未知连接状态".to_string()),
    }
}

fn result_with_peer(
    peer: &Peer,
    status: &str,
    automatic: bool,
    remembered: bool,
    token: Option<String>,
    expires_at: Option<u64>,
    request_expires_at: Option<u64>,
) -> PeerConnectResult {
    PeerConnectResult {
        status: status.to_string(),
        token,
        expires_at,
        request_expires_at,
        remembered,
        automatic,
        peer: peer.clone(),
    }
}

fn auto_status(attempt: &AutoAttempt, peer: &Peer) -> PeerConnectResult {
    match attempt {
        AutoAttempt::Connected {
            token, expires_at, ..
        } => result_with_peer(
            peer,
            "connected",
            true,
            true,
            Some(token.clone()),
            Some(*expires_at),
            None,
        ),
        AutoAttempt::Untrusted => result_with_peer(peer, "untrusted", true, false, None, None, None),
        AutoAttempt::Disabled => result_with_peer(peer, "disabled", true, false, None, None, None),
        AutoAttempt::IdentityChanged => {
            result_with_peer(peer, "identity_changed", true, false, None, None, None)
        }
    }
}

#[tauri::command]
pub fn identity_public_info(identity: State<'_, IdentityState>) -> DevicePublicIdentity {
    identity.public_identity()
}

#[tauri::command]
pub fn list_trusted_devices(identity: State<'_, IdentityState>) -> Vec<TrustedDevice> {
    identity.list_trusted()
}

#[tauri::command]
pub fn get_auto_connect_enabled(identity: State<'_, IdentityState>) -> bool {
    identity.auto_connect_enabled()
}

#[tauri::command]
pub fn set_auto_connect_enabled(
    identity: State<'_, IdentityState>,
    enabled: bool,
) -> Result<bool, String> {
    identity.set_auto_connect_enabled(enabled)
}

#[tauri::command]
pub fn update_trusted_device(
    identity: State<'_, IdentityState>,
    fingerprint: String,
    name: Option<String>,
    auto_connect: Option<bool>,
) -> Result<TrustedDevice, String> {
    identity.update_trusted(&fingerprint.to_ascii_lowercase(), name.as_deref(), auto_connect)
}

#[tauri::command]
pub fn forget_trusted_device(
    identity: State<'_, IdentityState>,
    fingerprint: String,
) -> Result<bool, String> {
    identity.forget(&fingerprint.to_ascii_lowercase())
}

#[tauri::command]
pub async fn peer_auto_connect(
    lan: State<'_, LanServiceState>,
    identity: State<'_, IdentityState>,
    peer_id: String,
) -> Result<PeerConnectResult, String> {
    let (peer, ip, port) = peer_target(&lan, &peer_id)?;
    let base = format!("http://{ip}:{port}");
    let client = http_client()?;
    let Some(host) = fetch_host_identity(&client, &base).await? else {
        return Ok(result_with_peer(&peer, "legacy", true, false, None, None, None));
    };
    let attempt = try_auto_connect(&client, &base, &identity, &host).await?;
    Ok(auto_status(&attempt, &peer))
}

#[tauri::command]
pub async fn peer_connect_start(
    lan: State<'_, LanServiceState>,
    identity: State<'_, IdentityState>,
    state: State<'_, PeerConnectState>,
    peer_id: String,
) -> Result<PeerConnectResult, String> {
    let (peer, ip, port) = peer_target(&lan, &peer_id)?;
    let base = format!("http://{ip}:{port}");
    let client = http_client()?;
    let host = fetch_host_identity(&client, &base).await?;
    let (created, host_identity) = if let Some(host) = host.as_ref() {
        let attempt = try_auto_connect(&client, &base, &identity, host).await?;
        if let AutoAttempt::Connected {
            token, expires_at, ..
        } = attempt
        {
            return Ok(result_with_peer(
                &peer,
                "connected",
                true,
                true,
                Some(token),
                Some(expires_at),
                None,
            ));
        }
        let (created, host) = create_manual_request(&client, &base, &identity, host).await?;
        (created, Some(host))
    } else {
        (create_legacy_request(&client, &base).await?, None)
    };
    state
        .pending
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(
            peer.id.clone(),
            PendingPeerConnect {
                peer: peer.clone(),
                base,
                request_id: created.request_id,
                request_secret: created.request_secret,
                request_expires_at: created.expires_at,
                host_identity,
            },
        );
    Ok(result_with_peer(
        &peer,
        "pending",
        false,
        false,
        None,
        None,
        Some(created.expires_at),
    ))
}

#[tauri::command]
pub async fn peer_connect_poll(
    lan: State<'_, LanServiceState>,
    identity: State<'_, IdentityState>,
    state: State<'_, PeerConnectState>,
    peer_id: String,
) -> Result<PeerConnectResult, String> {
    if !lan.status().running {
        state
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&peer_id);
        return Err("局域网服务已暂停".to_string());
    }
    let (peer, base, request_id, request_secret, request_expires_at, host_identity) = {
        let pending = state.pending.lock().unwrap_or_else(|error| error.into_inner());
        let item = pending
            .get(&peer_id)
            .ok_or_else(|| "连接请求不存在或已结束".to_string())?;
        (
            item.peer.clone(),
            item.base.clone(),
            item.request_id.clone(),
            item.request_secret.clone(),
            item.request_expires_at,
            item.host_identity.clone(),
        )
    };
    let client = http_client()?;
    let pending = PendingPeerConnect {
        peer: peer.clone(),
        base,
        request_id,
        request_secret,
        request_expires_at,
        host_identity,
    };
    match poll_connect_request(&client, &pending, &identity).await? {
        PollOutcome::Pending(expires_at) => Ok(result_with_peer(
            &peer,
            "pending",
            false,
            false,
            None,
            None,
            expires_at,
        )),
        PollOutcome::Denied => {
            state
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&peer_id);
            Ok(result_with_peer(&peer, "denied", false, false, None, None, None))
        }
        PollOutcome::Expired => {
            state
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&peer_id);
            Ok(result_with_peer(&peer, "expired", false, false, None, None, None))
        }
        PollOutcome::Approved {
            token,
            expires_at,
            remembered,
        } => {
            state
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&peer_id);
            Ok(result_with_peer(
                &peer,
                "connected",
                false,
                remembered,
                Some(token),
                Some(expires_at),
                None,
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_deadlines_use_issuer_clock_and_bound_cache_lifetime() {
        let now = 100_000_000;
        for remote in [now - 3_602_000, now, now + 3_602_000] {
            for ttl in [30_000, 60_000, 3_600_000, 43_200_000] {
                assert_eq!(local_deadline(remote + ttl, Some(remote), now, ttl), now + ttl);
                assert_eq!(local_deadline(remote - 1, Some(remote), now, ttl), now);
                assert_eq!(local_deadline(u64::MAX, Some(remote), now, ttl), now + ttl);
            }
        }
        assert_eq!(local_deadline(now, None, now, 3_600_000), now + 60_000);
    }

    #[test]
    fn auto_attempt_shapes_never_expose_tokens_for_untrusted_peers() {
        let peer = Peer {
            id: "peer-1".to_string(),
            name: "Peer".to_string(),
            ip: "192.168.2.4".to_string(),
            port: 42080,
            version: "1.7.0-preview.3".to_string(),
            url: "http://192.168.2.4:42080/".to_string(),
        };
        let untrusted = auto_status(&AutoAttempt::Untrusted, &peer);
        assert_eq!(untrusted.status, "untrusted");
        assert!(untrusted.token.is_none());
        let disabled = auto_status(&AutoAttempt::Disabled, &peer);
        assert_eq!(disabled.status, "disabled");
        assert!(disabled.token.is_none());
    }

    async fn wait_for_hub(client: &Client, base: &str) {
        for _ in 0..80 {
            if client
                .get(format!("{base}/api/info"))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success())
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("hub did not start at {base}");
    }

    #[tokio::test]
    async fn rust_client_auto_and_manual_approval_round_trip() {
        let workspace = std::env::current_dir().expect("workspace");
        let host_dir = tempfile::Builder::new()
            .prefix(".tmp-peer-host-")
            .tempdir_in(&workspace)
            .expect("host tmp");
        let client_dir = tempfile::Builder::new()
            .prefix(".tmp-peer-client-")
            .tempdir_in(&workspace)
            .expect("client tmp");
        let manual_dir = tempfile::Builder::new()
            .prefix(".tmp-peer-manual-")
            .tempdir_in(&workspace)
            .expect("manual tmp");
        let host_identity = IdentityState::load_or_create(host_dir.path()).expect("host identity");
        let client_identity = IdentityState::load_or_create(client_dir.path()).expect("client identity");
        let manual_identity = IdentityState::load_or_create(manual_dir.path()).expect("manual identity");
        host_identity
            .remember(&client_identity.public_identity(), "Trusted client", true)
            .expect("host trusts client");
        client_identity
            .remember(&host_identity.public_identity(), "Trusted host", true)
            .expect("client trusts host");

        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let port = listener.local_addr().expect("listener address").port();
        let dist = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist");
        let data_dir = host_dir.path().to_path_buf();
        let server_identity = host_identity.clone();
        let server = tokio::spawn(async move {
            let _ = crate::hub::serve_with_listener_and_identity(
                listener,
                port,
                data_dir,
                dist,
                server_identity,
            )
            .await;
        });

        let base = format!("http://127.0.0.1:{port}");
        let client = http_client().expect("client");
        wait_for_hub(&client, &base).await;
        let host = fetch_host_identity(&client, &base)
            .await
            .expect("fetch identity")
            .expect("identity supported");
        assert_eq!(host.fingerprint, host_identity.public_identity().fingerprint);

        let auto = try_auto_connect(&client, &base, &client_identity, &host)
            .await
            .expect("auto connect request");
        let AutoAttempt::Connected { token, .. } = auto else {
            panic!("trusted client should auto connect");
        };
        let files = client
            .get(format!("{base}/api/files"))
            .bearer_auth(&token)
            .send()
            .await
            .expect("authorized files request");
        assert_eq!(files.status(), StatusCode::OK);

        let (created, expected_host) = create_manual_request(
            &client,
            &base,
            &manual_identity,
            &host,
        )
        .await
        .expect("manual request");
        let pending_list: serde_json::Value = client
            .get(format!("{base}/api/connect/requests"))
            .send()
            .await
            .expect("pending list")
            .json()
            .await
            .expect("pending json");
        let request = pending_list["requests"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == created.request_id))
            .expect("pending request visible");
        assert_eq!(
            request["identity"]["fingerprint"],
            manual_identity.public_identity().fingerprint
        );
        assert_eq!(request["canRemember"], true);
        let decision = client
            .post(format!(
                "{base}/api/connect/requests/{}/decision",
                created.request_id
            ))
            .json(&serde_json::json!({ "approve": true, "remember": true }))
            .send()
            .await
            .expect("decision");
        assert_eq!(decision.status(), StatusCode::OK);

        let pending = PendingPeerConnect {
            peer: Peer {
                id: "peer-test".to_string(),
                name: "Local Host".to_string(),
                ip: "127.0.0.1".to_string(),
                port,
                version: "test".to_string(),
                url: format!("{base}/"),
            },
            base: base.clone(),
            request_id: created.request_id,
            request_secret: created.request_secret,
            request_expires_at: created.expires_at,
            host_identity: Some(expected_host),
        };
        let outcome = poll_connect_request(&client, &pending, &manual_identity)
            .await
            .expect("poll approval");
        match outcome {
            PollOutcome::Approved {
                token,
                remembered,
                ..
            } => {
                assert!(remembered);
                assert!(!token.is_empty());
            }
            _ => panic!("manual approval should return a token"),
        }
        assert!(manual_identity.is_trusted(&host.fingerprint));

        // A fresh request from the now-remembered manual client can use auto auth.
        let second = try_auto_connect(&client, &base, &manual_identity, &host)
            .await
            .expect("second auto connect");
        assert!(matches!(second, AutoAttempt::Connected { .. }));

        server.abort();
    }
}
