//! Foreground browser notifications tied to paired sessions. No file copies.
use super::*;
use std::collections::HashSet;

const ONLINE: Duration = Duration::from_secs(15);
const OFFER_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_INBOXES: usize = 256;
const MAX_OFFERS: usize = 8;

#[derive(Serialize, Clone)]
pub(super) struct Recipient {
    id: Uuid,
    label: String,
}

struct Offer {
    id: Uuid,
    file_ids: Vec<String>,
    expires: Instant,
}

pub(super) struct Inbox {
    recipient: Recipient,
    online_until: Instant,
    offers: Vec<Offer>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OfferView {
    id: Uuid,
    file_count: usize,
    files: Option<Vec<Meta>>,
}

type Inboxes = HashMap<String, Inbox>;

fn host_only(addr: SocketAddr) -> ApiResult<()> {
    if addr.ip().is_loopback() {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "只允许主机发送收件提醒",
        ))
    }
}

fn bearer(headers: &HeaderMap) -> ApiResult<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .filter(|value| !value.is_empty() && !value.chars().any(char::is_whitespace))
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "未授权"))
}

async fn authorized<'a>(
    state: &'a HubState,
    headers: &HeaderMap,
) -> ApiResult<tokio::sync::RwLockReadGuard<'a, Vec<TokenEntry>>> {
    let provided = bearer(headers)?;
    let tokens = state.inner.tokens.read().await;
    let now = Instant::now();
    if tokens.iter().any(|entry| {
        entry.expires_at > now
            && constant_time_eq(&entry.token, provided)
            && entry
                .device_fingerprint
                .as_deref()
                .map_or(true, |fingerprint| state.inner.identity.is_trusted(fingerprint))
    }) {
        Ok(tokens)
    } else {
        Err(ApiError::new(StatusCode::UNAUTHORIZED, "未授权"))
    }
}

fn prune(
    boxes: &mut Inboxes,
    tokens: &[TokenEntry],
    now: Instant,
    identity: &crate::identity::IdentityState,
) {
    let valid: HashSet<_> = tokens
        .iter()
        .filter(|entry| {
            entry.expires_at > now
                && entry
                    .device_fingerprint
                    .as_deref()
                    .map_or(true, |fingerprint| identity.is_trusted(fingerprint))
        })
        .map(|entry| entry.token.as_str())
        .collect();
    boxes.retain(|key, inbox| {
        inbox.offers.retain(|offer| offer.expires > now);
        valid.contains(key.as_str()) && (inbox.online_until > now || !inbox.offers.is_empty())
    });
}

fn no_store(status: StatusCode, body: impl Serialize) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

pub(super) async fn poll(State(state): State<HubState>, headers: HeaderMap) -> ApiResult<Response> {
    let tokens = authorized(&state, &headers).await?;
    let mut boxes = state.inner.inboxes.lock().await;
    let now = Instant::now();
    prune(&mut boxes, &tokens, now, &state.inner.identity);
    let key = bearer(&headers)?;
    if boxes.len() >= MAX_INBOXES && !boxes.contains_key(key) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "收件会话过多"));
    }
    let inbox = boxes.entry(key.to_owned()).or_insert_with(|| {
        let id = Uuid::new_v4();
        Inbox {
            recipient: Recipient {
                id,
                label: format!(
                    "浏览器 {}",
                    id.simple().to_string()[..8].to_ascii_uppercase()
                ),
            },
            online_until: now,
            offers: Vec::new(),
        }
    });
    inbox.online_until = now + ONLINE;
    let files = state.inner.files.read().await;
    let offers: Vec<_> = inbox
        .offers
        .iter()
        .map(|offer| OfferView {
            id: offer.id,
            file_count: offer.file_ids.len(),
            files: offer
                .file_ids
                .iter()
                .map(|id| files.get(id).cloned())
                .collect(),
        })
        .collect();
    Ok(no_store(
        StatusCode::OK,
        serde_json::json!({"label": inbox.recipient.label, "offers": offers}),
    ))
}

pub(super) async fn recipients(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    host_only(addr)?;
    let tokens = authorized(&state, &headers).await?;
    let mut boxes = state.inner.inboxes.lock().await;
    let now = Instant::now();
    prune(&mut boxes, &tokens, now, &state.inner.identity);
    let result: Vec<_> = boxes
        .values()
        .filter(|inbox| inbox.online_until > now)
        .map(|inbox| inbox.recipient.clone())
        .collect();
    Ok(no_store(StatusCode::OK, result))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SendOffer {
    recipient_id: String,
    file_ids: Vec<String>,
}

fn canonical_id(value: &str) -> Option<Uuid> {
    Uuid::parse_str(value)
        .ok()
        .filter(|id| id.to_string() == value)
}

pub(super) async fn send(
    State(state): State<HubState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Result<Json<SendOffer>, axum::extract::rejection::JsonRejection>,
) -> ApiResult<Response> {
    host_only(addr)?;
    let tokens = authorized(&state, &headers).await?;
    let Json(body) = body.map_err(|_| ApiError::bad_request("无效的发送请求"))?;
    let Some(recipient) = canonical_id(&body.recipient_id) else {
        return Err(ApiError::bad_request("收件浏览器无效"));
    };
    if file_batch::parse_ids(&body.file_ids.join(",")).map(|ids| ids.len())
        != Some(body.file_ids.len())
    {
        return Err(ApiError::bad_request("请选择 1–100 个不同的有效文件"));
    }
    let mut boxes = state.inner.inboxes.lock().await;
    let now = Instant::now();
    prune(&mut boxes, &tokens, now, &state.inner.identity);
    let inbox = boxes
        .values_mut()
        .find(|inbox| inbox.recipient.id == recipient && inbox.online_until > now)
        .ok_or_else(|| ApiError::not_found("收件浏览器已离线，请保持页面打开后重试"))?;
    let files = state.inner.files.read().await;
    if body.file_ids.iter().any(|id| !files.contains_key(id)) {
        return Err(ApiError::not_found("所选文件已被移除，请刷新文件列表"));
    }
    if inbox.offers.len() >= MAX_OFFERS {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "对方有太多未处理的收件提醒",
        ));
    }
    let id = Uuid::new_v4();
    inbox.offers.push(Offer {
        id,
        file_ids: body.file_ids,
        expires: now + OFFER_TTL,
    });
    Ok(no_store(StatusCode::CREATED, serde_json::json!({"id": id})))
}

pub(super) async fn dismiss(
    State(state): State<HubState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<Response> {
    let tokens = authorized(&state, &headers).await?;
    let id = canonical_id(&id).ok_or_else(|| ApiError::not_found("接口不存在"))?;
    let mut boxes = state.inner.inboxes.lock().await;
    prune(&mut boxes, &tokens, Instant::now(), &state.inner.identity);
    if let Some(inbox) = boxes.get_mut(bearer(&headers)?) {
        inbox.offers.retain(|offer| offer.id != id);
    }
    Ok(no_store(StatusCode::OK, serde_json::json!({})))
}
