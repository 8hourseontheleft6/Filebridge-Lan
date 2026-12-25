//! LAN HTTP Hub: shared state, routing and process lifecycle. Handler groups
//! live in the sibling modules by responsibility.

use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    io::SeekFrom,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Path as AxumPath, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    fs::{File, OpenOptions},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader, BufWriter},
    sync::{broadcast, Mutex, RwLock},
};
use tokio_stream::wrappers::BroadcastStream;
use tokio_util::io::ReaderStream;
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

const HUB_VERSION: &str = env!("CARGO_PKG_VERSION");

// GUI 应用从资源管理器启动时 stdout 可能不可用；日志失败不能中断传输。
macro_rules! hub_log {
    ($($arg:tt)*) => {{
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), $($arg)*);
    }};
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub folder: folders::FolderFields,
    pub size: u64,
    pub sha256: String,
    pub mime: String,
    pub created_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadEvent {
    pub id: String,
    pub name: String,
    pub loaded: u64,
    pub total: u64,
    pub status: String,
}

#[derive(Clone)]
pub struct HubState {
    inner: Arc<HubInner>,
}

struct TokenEntry {
    token: String,
    expires_at: Instant,
    device_fingerprint: Option<String>,
    device_label: Option<String>,
}

#[derive(Clone)]
pub(super) struct AuthContext {
    pub device_fingerprint: Option<String>,
    pub device_label: Option<String>,
}

struct HubInner {
    port: u16,
    local_ips: Vec<String>,
    identity: crate::identity::IdentityState,
    files_dir: PathBuf,
    meta_dir: PathBuf,
    tmp_dir: PathBuf,
    dist_dir: PathBuf,
    files: RwLock<HashMap<String, Meta>>,
    events: broadcast::Sender<UploadEvent>,
    session_code: RwLock<String>,
    tokens: RwLock<Vec<TokenEntry>>,
    inboxes: Mutex<HashMap<String, inbox::Inbox>>,
    pair_failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    pair_global: Mutex<(u32, Instant)>,
    connect_requests: Mutex<HashMap<String, ConnectRequest>>,
    connect_failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    connect_global: Mutex<(u32, Instant)>,
    auth_challenges: Mutex<HashMap<String, device_auth::AuthChallenge>>,
    auth_requests: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    auth_global: Mutex<(u32, Instant)>,
    chunk_diags: Mutex<VecDeque<ChunkDiag>>,
    clipboard: Mutex<ClipboardInner>,
    clipboard_history_path: PathBuf,
    clipboard_limiter: Mutex<ClipboardLimiter>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkDiag {
    pub id: String,
    pub remote_ip: String,
    pub offset: u64,
    pub total: u64,
    pub content_length: Option<u64>,
    pub transfer_encoding: Option<String>,
    pub expect: Option<String>,
    pub body_read: u64,
    pub part_size: u64,
    pub body_state: String,
    pub last_error: Option<String>,
    pub started_at_ms: u64,
    pub duration_ms: u64,
    pub status_code: Option<u16>,
}

const CLIPBOARD_MAX_BYTES: usize = 256 * 1024;
const CLIPBOARD_HISTORY_MAX_ITEMS: usize = 50;
const CLIPBOARD_HISTORY_MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const CLIPBOARD_WINDOW: Duration = Duration::from_secs(60);
const CLIPBOARD_MAX_WRITES: usize = 30;
const CLIPBOARD_MAX_WRITES_PER_IP: usize = 10;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSourceDevice {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHistoryEntry {
    pub id: String,
    pub text: String,
    pub hash: String,
    pub source: String,
    pub source_device: ClipboardSourceDevice,
    pub first_seen_at: u64,
    pub last_seen_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHistoryResponse {
    pub items: Vec<ClipboardHistoryEntry>,
    pub max_items: usize,
    pub max_total_bytes: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSnapshot {
    pub enabled: bool,
    pub text: Option<String>,
    pub hash: Option<String>,
    pub updated_at: Option<u64>,
    pub revision: u64,
    pub source: Option<String>,
    pub source_device: Option<ClipboardSourceDevice>,
    pub max_bytes: usize,
}

struct ClipboardInner {
    enabled: bool,
    text: String,
    hash: Option<String>,
    updated_at: Option<u64>,
    revision: u64,
    source: Option<String>,
    source_device: Option<ClipboardSourceDevice>,
    history: Vec<ClipboardHistoryEntry>,
}

impl Default for ClipboardInner {
    fn default() -> Self {
        Self {
            enabled: true,
            text: String::new(),
            hash: None,
            updated_at: None,
            revision: 0,
            source: None,
            source_device: None,
            history: Vec::new(),
        }
    }
}

struct ClipboardLimiter {
    global: VecDeque<Instant>,
    per_ip: HashMap<IpAddr, VecDeque<Instant>>,
}
#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
    code: Option<&'static str>,
    extra: Option<serde_json::Map<String, serde_json::Value>>,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), code: None, extra: None }
    }

    fn with_code(status: StatusCode, message: impl Into<String>, code: &'static str) -> Self {
        Self { status, message: message.into(), code: Some(code), extra: None }
    }

    /// Add a contract field (for example the real offset on a 409 response).
    fn with_field(mut self, key: &str, value: impl Into<serde_json::Value>) -> Self {
        self.extra
            .get_or_insert_with(serde_json::Map::new)
            .insert(key.to_string(), value.into());
        self
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn range_not_satisfiable() -> Self {
        Self::new(StatusCode::RANGE_NOT_SATISFIABLE, "Range 不合法")
    }

    fn internal(error: impl std::fmt::Display) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut payload = serde_json::json!({ "error": self.message });
        if let Some(code) = self.code {
            payload["code"] = serde_json::Value::String(code.to_string());
        }
        if let Some(extra) = self.extra {
            if let Some(object) = payload.as_object_mut() {
                for (key, value) in extra {
                    object.insert(key, value);
                }
            }
        }
        (self.status, Json(payload)).into_response()
    }
}

type ApiResult<T> = Result<T, ApiError>;

#[derive(Serialize)]
struct Info {
    #[serde(rename = "folderTransfer")]
    folder_transfer: bool,
    name: &'static str,
    version: &'static str,
    port: u16,
    ips: Vec<String>,
    files: usize,
}

impl HubState {
    pub(super) async fn token_active(&self, token: &str) -> bool {
        let now = Instant::now();
        let mut tokens = self.inner.tokens.write().await;
        tokens.retain(|entry| {
            entry.expires_at > now
                && entry
                    .device_fingerprint
                    .as_deref()
                    .map_or(true, |fingerprint| self.inner.identity.is_trusted(fingerprint))
        });
        tokens.iter().any(|entry| constant_time_eq(&entry.token, token))
    }

    fn file_path(&self, id: &str) -> PathBuf {
        self.inner.files_dir.join(format!("{id}.bin"))
    }

    fn meta_path(&self, id: &str) -> PathBuf {
        self.inner.meta_dir.join(format!("{id}.json"))
    }

    fn emit_upload(&self, id: &str, name: &str, loaded: u64, total: u64, status: &str) {
        let _ = self.inner.events.send(UploadEvent {
            id: id.to_string(),
            name: name.to_string(),
            loaded,
            total,
            status: status.to_string(),
        });
    }

    async fn clipboard_snapshot(&self) -> ClipboardSnapshot {
        let data = self.inner.clipboard.lock().await;
        let enabled = data.enabled;
        ClipboardSnapshot {
            enabled,
            text: if enabled && !data.text.is_empty() { Some(data.text.clone()) } else { None },
            hash: if enabled { data.hash.clone() } else { None },
            updated_at: if enabled { data.updated_at } else { None },
            revision: data.revision,
            source: if enabled { data.source.clone() } else { None },
            source_device: if enabled { data.source_device.clone() } else { None },
            max_bytes: CLIPBOARD_MAX_BYTES,
        }
    }

    async fn clear_clipboard(&self) {
        let mut data = self.inner.clipboard.lock().await;
        data.text.clear();
        data.hash = None;
        data.updated_at = None;
        data.source = None;
        data.source_device = None;
        data.revision += 1;
    }

    async fn clipboard_rate_limited(&self, ip: IpAddr) -> bool {
        let now = Instant::now();
        let mut limiter = self.inner.clipboard_limiter.lock().await;
        limiter.global.retain(|value| now.duration_since(*value) < CLIPBOARD_WINDOW);
        if limiter.global.len() >= CLIPBOARD_MAX_WRITES {
            return true;
        }
        limiter.global.push_back(now);
        let entries = limiter.per_ip.entry(ip).or_default();
        entries.retain(|value| now.duration_since(*value) < CLIPBOARD_WINDOW);
        if entries.len() >= CLIPBOARD_MAX_WRITES_PER_IP {
            return true;
        }
        entries.push_back(now);
        false
    }

    async fn diag_start(&self, diag: ChunkDiag) {
        let mut diags = self.inner.chunk_diags.lock().await;
        while diags.len() >= 8 {
            diags.pop_front();
        }
        diags.push_back(diag);
    }

    async fn diag_update(&self, id: &str, body_read: u64, part_size: u64) {
        let mut diags = self.inner.chunk_diags.lock().await;
        if let Some(diag) = diags.iter_mut().rev().find(|item| item.id == id) {
            diag.body_read = body_read;
            diag.part_size = part_size;
            diag.duration_ms = now_millis().saturating_sub(diag.started_at_ms);
        }
    }

    async fn diag_finish(&self, id: &str, state: &str, status_code: Option<u16>, error: Option<String>) {
        let mut diags = self.inner.chunk_diags.lock().await;
        if let Some(diag) = diags.iter_mut().rev().find(|item| item.id == id) {
            diag.body_state = state.to_string();
            diag.status_code = status_code;
            diag.last_error = error;
            diag.duration_ms = now_millis().saturating_sub(diag.started_at_ms);
        }
    }

    async fn diag_snapshot(&self, id: &str) -> Option<ChunkDiag> {
        let diags = self.inner.chunk_diags.lock().await;
        diags.iter().rev().find(|item| item.id == id).cloned()
    }
}

pub async fn new(port: u16, data_dir: PathBuf, dist_dir: PathBuf) -> std::io::Result<HubState> {
    let identity = crate::identity::IdentityState::load_or_create(&data_dir)
        .map_err(std::io::Error::other)?;
    new_with_identity(port, data_dir, dist_dir, identity).await
}

pub async fn new_with_identity(
    port: u16,
    data_dir: PathBuf,
    dist_dir: PathBuf,
    identity: crate::identity::IdentityState,
) -> std::io::Result<HubState> {
    let files_dir = data_dir.join("files");
    let meta_dir = data_dir.join("meta");
    let tmp_dir = data_dir.join("tmp");
    let clipboard_history_path = data_dir.join("clipboard-history.json");

    tokio::fs::create_dir_all(&files_dir).await?;
    tokio::fs::create_dir_all(&meta_dir).await?;
    tokio::fs::create_dir_all(&tmp_dir).await?;

    let mut files = HashMap::new();
    if let Ok(mut entries) = tokio::fs::read_dir(&meta_dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = tokio::fs::read(&path).await else {
                continue;
            };
            let Ok(meta) = serde_json::from_slice::<Meta>(&raw) else {
                continue;
            };
            if tokio::fs::metadata(files_dir.join(format!("{}.bin", meta.id))).await.is_ok() {
                files.insert(meta.id.clone(), meta);
            }
        }
    }

    hub_log!("[hub] 已加载 {} 个文件索引", files.len());
    let clipboard_history = clipboard::load_history(&clipboard_history_path).await;
    let mut clipboard_state = ClipboardInner::default();
    clipboard_state.history = clipboard_history;

    let (events, _) = broadcast::channel(128);
    // Only real LAN adapters, ordered so the phone gets the address of the
    // network it is actually on (default route first, then InterfaceMetric).
    let local_ips = crate::discovery::ipv4_interfaces()
        .map(|interfaces| crate::network_profile::ordered_lan_ips(&interfaces))
        .unwrap_or_default();
    Ok(HubState {
        inner: Arc::new(HubInner {
            port,
            local_ips,
            identity,
            files_dir,
            meta_dir,
            tmp_dir,
            dist_dir,
            files: RwLock::new(files),
            events,
            session_code: RwLock::new(generate_session_code()),
            tokens: RwLock::new(Vec::new()),
            inboxes: Mutex::new(HashMap::new()),
            pair_failures: Mutex::new(HashMap::new()),
            pair_global: Mutex::new((0, Instant::now())),
            connect_requests: Mutex::new(HashMap::new()),
            connect_failures: Mutex::new(HashMap::new()),
            connect_global: Mutex::new((0, Instant::now())),
            auth_challenges: Mutex::new(HashMap::new()),
            auth_requests: Mutex::new(HashMap::new()),
            auth_global: Mutex::new((0, Instant::now())),
            chunk_diags: Mutex::new(VecDeque::new()),
            clipboard: Mutex::new(clipboard_state),
            clipboard_history_path,
            clipboard_limiter: Mutex::new(ClipboardLimiter {
                global: VecDeque::new(),
                per_ip: HashMap::new(),
            }),
        }),
    })
}
fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn token_ttl() -> Duration {
    Duration::from_secs(12 * 60 * 60)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

mod auth;
mod clipboard;
mod connect;
mod device_auth;
mod events;
mod files;
mod folders;
mod inbox;
mod file_batch;
pub(crate) use file_batch::parse_ids as parse_batch_ids;
mod uploads;

use auth::{generate_session_code, get_session, pair, require_token, rotate_session, security_guard};
use clipboard::{
    clipboard_clear, clipboard_enable, clipboard_get, clipboard_history_clear,
    clipboard_history_get, clipboard_post_authed,
};
#[cfg(test)]
use clipboard::clipboard_post;
use connect::{connect_request_status, create_connect_request, decide_connect_request, list_connect_requests, ConnectRequest};
use device_auth::{
    auto_connect, create_challenge, forget_trusted_device, get_identity,
    get_trust_settings, list_trusted_devices, update_trust_settings,
    update_trusted_device,
};
use events::sse_events;
use files::{delete_file, download, list_files};
use uploads::{cancel_upload_chunk, upload, upload_chunk, upload_chunk_status};
pub(crate) use files::sanitize_name;
#[cfg(test)] use clipboard::{ClipboardToggle, ClipboardWrite};
#[cfg(test)] use events::heartbeat_event;
#[cfg(test)] use files::parse_range;
#[cfg(test)] use uploads::UploadChunkQuery;

pub fn router(state: HubState) -> Router {
    let dist = state.inner.dist_dir.clone();
    let index = dist.join("index.html");
    let static_files = ServeDir::new(dist).not_found_service(ServeFile::new(index));

    let protected = Router::new()
        .route("/files", get(list_files))
        .route("/files/batch", get(file_batch::download_batch))
        .route("/upload", post(upload))
        .route("/upload/chunk", post(upload_chunk))
        .route(
            "/upload/chunk/{id}",
            get(upload_chunk_status).delete(cancel_upload_chunk),
        )
        .route("/events", get(sse_events))
        .route("/files/{id}", get(download).delete(delete_file))
        .route(
            "/clipboard",
            get(clipboard_get).post(clipboard_post_authed).delete(clipboard_clear),
        )
        .route(
            "/clipboard/history",
            get(clipboard_history_get).delete(clipboard_history_clear),
        )
        .route("/clipboard/enabled", post(clipboard_enable))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));

    let api = Router::new()
        .route("/info", get(get_info))
        .route("/identity", get(get_identity))
        .route("/identity/challenge", post(create_challenge))
        .route("/session", get(get_session))
        .route("/session/rotate", post(rotate_session))
        .route("/pair", post(pair))
        .route("/inbox/poll", post(inbox::poll))
        .route("/inbox/recipients", get(inbox::recipients))
        .route("/inbox/offers", post(inbox::send).layer(axum::extract::DefaultBodyLimit::max(8192)))
        .route("/inbox/offers/{id}", axum::routing::delete(inbox::dismiss))
        .route("/connect/requests", get(list_connect_requests).post(create_connect_request))
        .route("/connect/requests/{id}", get(connect_request_status))
        .route("/connect/requests/{id}/decision", post(decide_connect_request))
        .route("/connect/auto", post(auto_connect))
        .route(
            "/trust/settings",
            get(get_trust_settings).post(update_trust_settings),
        )
        .route("/trust/devices", get(list_trusted_devices))
        .route(
            "/trust/devices/{fingerprint}",
            post(update_trusted_device).delete(forget_trusted_device),
        )
        .merge(protected)
        .fallback(api_not_found);

    Router::new()
        .nest("/api", api)
        .fallback_service(static_files)
        .layer(middleware::from_fn_with_state(state.clone(), security_guard))
        .with_state(state)
}

pub async fn serve(port: u16, data_dir: PathBuf, dist_dir: PathBuf) -> anyhow::Result<()> {
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    let identity = crate::identity::IdentityState::load_or_create(&data_dir)
        .map_err(anyhow::Error::msg)?;
    serve_listener(listener, port, data_dir, dist_dir, identity).await
}

pub async fn serve_with_listener(
    listener: std::net::TcpListener,
    port: u16,
    data_dir: PathBuf,
    dist_dir: PathBuf,
) -> anyhow::Result<()> {
    let identity = crate::identity::IdentityState::load_or_create(&data_dir)
        .map_err(anyhow::Error::msg)?;
    serve_with_listener_and_identity(listener, port, data_dir, dist_dir, identity).await
}

pub async fn serve_with_listener_and_identity(
    listener: std::net::TcpListener,
    port: u16,
    data_dir: PathBuf,
    dist_dir: PathBuf,
    identity: crate::identity::IdentityState,
) -> anyhow::Result<()> {
    listener.set_nonblocking(true)?;
    let listener = tokio::net::TcpListener::from_std(listener)?;
    serve_listener(listener, port, data_dir, dist_dir, identity).await
}

async fn serve_listener(
    listener: tokio::net::TcpListener,
    port: u16,
    data_dir: PathBuf,
    dist_dir: PathBuf,
    identity: crate::identity::IdentityState,
) -> anyhow::Result<()> {
    let state = new_with_identity(port, data_dir, dist_dir, identity).await?;
    let app = router(state);
    let addr = listener.local_addr()?;
    hub_log!("[hub] HTTP Hub 启动于 http://{addr}");
    if let Ok(interfaces) = crate::discovery::ipv4_interfaces() {
        if let Some(ip) = crate::network_profile::ordered_lan_ips(&interfaces).first() {
            hub_log!("[hub]   手机访问: http://{ip}:{port}");
        }
    }

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}

async fn get_info(State(state): State<HubState>) -> Json<Info> {
    let files = state.inner.files.read().await.len();
    // Already filtered to real LAN adapters and ordered by the shared policy.
    let ips = state.inner.local_ips.clone();

    Json(Info {
        folder_transfer: true,
        name: "Filebridge-Lan Hub",
        version: HUB_VERSION,
        port: state.inner.port,
        ips,
        files,
    })
}

async fn api_not_found() -> ApiError {
    ApiError::not_found("接口不存在")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_handles_paths_and_reserved_names() {
        assert_eq!(sanitize_name("../../evil.txt"), "evil.txt");
        assert_eq!(sanitize_name("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_name("a/b\\c.txt"), "c.txt");
        assert_eq!(sanitize_name("  "), "file");
        assert_eq!(sanitize_name("中文 文件.bin"), "中文 文件.bin");
    }

    #[test]
    fn heartbeat_event_has_named_heartbeat_type() {
        let debug = format!("{:?}", heartbeat_event());
        assert!(debug.contains("heartbeat"), "unexpected heartbeat event: {debug}");
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-1023", 2048).unwrap(), (0, 1023));
        assert_eq!(parse_range("bytes=1024-", 2048).unwrap(), (1024, 2047));
        assert_eq!(parse_range("bytes=-1024", 2048).unwrap(), (1024, 2047));
        assert!(parse_range("bytes=4096-", 2048).is_err());
        assert!(parse_range("bytes=-0", 2048).is_err());
        assert!(parse_range("nonsense", 2048).is_err());
    }

    #[tokio::test]
    async fn clipboard_contract_enforces_state_dedupe_and_limits() {
        let root = std::env::current_dir()
            .unwrap()
            .join(format!(".filebridge-clipboard-test-{}", Uuid::new_v4()));
        let state = new(0, root.clone(), root.join("dist")).await.expect("hub state");
        let loopback = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0)));
        let remote = ConnectInfo(SocketAddr::from(([192, 0, 2, 10], 0)));

        assert!(state.clipboard_snapshot().await.enabled, "clipboard must start enabled");

        let denied = clipboard_enable(
            State(state.clone()),
            remote,
            Json(ClipboardToggle { enabled: true }),
        )
        .await
        .expect_err("remote enable must fail");
        assert_eq!(denied.status, StatusCode::FORBIDDEN);
        assert_eq!(denied.code, Some("clipboard_host_only"));

        let enabled = clipboard_enable(
            State(state.clone()),
            loopback,
            Json(ClipboardToggle { enabled: true }),
        )
        .await
        .expect("loopback enable")
        .0;
        assert!(enabled.enabled);

        let first = clipboard_post(
            State(state.clone()),
            remote,
            Json(ClipboardWrite {
                text: "clipboard contract".to_string(),
            }),
        )
        .await
        .expect("write")
        .0;
        assert_eq!(first.text.as_deref(), Some("clipboard contract"));
        assert_eq!(
            first.source.as_deref(),
            Some("phone"),
            "a remote writer must be recorded as phone, whatever it declares"
        );
        assert!(first.hash.is_some());

        let duplicate = clipboard_post(
            State(state.clone()),
            loopback,
            Json(ClipboardWrite {
                text: "clipboard contract".to_string(),
            }),
        )
        .await
        .expect("duplicate")
        .0;
        assert_eq!(duplicate.revision, first.revision, "duplicate text must not bump revision");

        let oversized = clipboard_post(
            State(state.clone()),
            loopback,
            Json(ClipboardWrite {
                text: "x".repeat(CLIPBOARD_MAX_BYTES + 1),
            }),
        )
        .await
        .expect_err("oversized text must fail");
        assert_eq!(oversized.status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(oversized.code, Some("clipboard_too_large"));

        let cleared = clipboard_clear(State(state.clone())).await.0;
        assert!(cleared.text.is_none());

        let disabled = clipboard_enable(
            State(state.clone()),
            loopback,
            Json(ClipboardToggle { enabled: false }),
        )
        .await
        .expect("disable")
        .0;
        assert!(!disabled.enabled);
        assert!(disabled.text.is_none());

        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn clipboard_rate_limit_rejects_bursts() {
        let root = std::env::current_dir()
            .unwrap()
            .join(format!(".filebridge-clipboard-rate-{}", Uuid::new_v4()));
        let state = new(0, root.clone(), root.join("dist")).await.expect("hub state");
        let loopback = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0)));
        let _ = clipboard_enable(
            State(state.clone()),
            loopback,
            Json(ClipboardToggle { enabled: true }),
        )
        .await
        .expect("enable");
        let mut limited = false;
        for index in 0..12 {
            let result = clipboard_post(
                State(state.clone()),
                loopback,
                Json(ClipboardWrite {
                    text: format!("burst {index}"),
                }),
            )
            .await;
            if let Err(error) = result {
                assert_eq!(error.status, StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(error.code, Some("clipboard_rate_limited"));
                limited = true;
                break;
            }
        }
        assert!(limited, "burst writes must hit the per-IP limiter");
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn clipboard_interleaved_desktop_and_phone_writes_keep_last_write() {
        let root = std::env::current_dir()
            .unwrap()
            .join(format!(".filebridge-clipboard-race-{}", Uuid::new_v4()));
        let state = new(0, root.clone(), root.join("dist")).await.expect("hub state");
        let loopback = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0)));
        let remote = ConnectInfo(SocketAddr::from(([192, 0, 2, 44], 0)));
        let _ = clipboard_enable(State(state.clone()), loopback, Json(ClipboardToggle { enabled: true }))
            .await
            .expect("enable");

        // Two writers hitting the same state concurrently must not tear the snapshot:
        // the stored text and its hash always describe the same write.
        let (desktop, phone) = tokio::join!(
            clipboard_post(State(state.clone()), loopback, Json(ClipboardWrite { text: "from desktop".into() })),
            clipboard_post(State(state.clone()), remote, Json(ClipboardWrite { text: "from phone".into() })),
        );
        let desktop = desktop.expect("desktop write").0;
        let phone = phone.expect("phone write").0;
        let final_snapshot = state.clipboard_snapshot().await;
        assert!(
            final_snapshot.text.as_deref() == Some("from desktop")
                || final_snapshot.text.as_deref() == Some("from phone"),
            "stored text must be one of the two writes, got {:?}",
            final_snapshot.text
        );
        let expected_source = if final_snapshot.text.as_deref() == Some("from desktop") {
            "desktop"
        } else {
            "phone"
        };
        assert_eq!(final_snapshot.source.as_deref(), Some(expected_source), "source must match the stored text");
        let expected_hash = format!(
            "{:x}",
            Sha256::digest(final_snapshot.text.clone().unwrap_or_default().as_bytes())
        );
        assert_eq!(final_snapshot.hash.as_deref(), Some(expected_hash.as_str()), "hash must match the stored text");
        assert_eq!(
            final_snapshot.revision,
            desktop.revision.max(phone.revision),
            "revision must reflect the number of distinct writes"
        );

        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn clipboard_size_boundary_and_source_are_server_owned() {
        let root = std::env::current_dir()
            .unwrap()
            .join(format!(".filebridge-clipboard-boundary-{}", Uuid::new_v4()));
        let state = new(0, root.clone(), root.join("dist")).await.expect("hub state");
        let loopback = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0)));
        let remote = ConnectInfo(SocketAddr::from(([192, 0, 2, 33], 0)));

        // A client may still send a source field, but it is ignored by deserialisation.
        let spoofed: ClipboardWrite =
            serde_json::from_str(r#"{"text":"spoof","source":"desktop"}"#).expect("parse with source");
        assert_eq!(spoofed.text, "spoof");

        let full = "a".repeat(CLIPBOARD_MAX_BYTES);
        let accepted = clipboard_post(State(state.clone()), loopback, Json(ClipboardWrite { text: full }))
            .await
            .expect("limit-sized text must be accepted")
            .0;
        assert_eq!(accepted.source.as_deref(), Some("desktop"), "loopback writes are desktop");

        let under = clipboard_post(
            State(state.clone()),
            remote,
            Json(ClipboardWrite { text: "b".repeat(CLIPBOARD_MAX_BYTES - 1) }),
        )
        .await
        .expect("limit-1 must be accepted")
        .0;
        assert_eq!(under.source.as_deref(), Some("phone"), "remote writes are phone");

        // UTF-8 aware: a 4-byte emoji counts as four bytes.
        let emoji_ok = "🚀".repeat(CLIPBOARD_MAX_BYTES / 4);
        assert_eq!(emoji_ok.len(), CLIPBOARD_MAX_BYTES);
        let emoji = clipboard_post(State(state.clone()), remote, Json(ClipboardWrite { text: emoji_ok }))
            .await
            .expect("emoji at the byte limit must be accepted")
            .0;
        assert_eq!(emoji.text.as_deref().map(str::len), Some(CLIPBOARD_MAX_BYTES));

        let over = clipboard_post(
            State(state.clone()),
            remote,
            Json(ClipboardWrite { text: "c".repeat(CLIPBOARD_MAX_BYTES + 1) }),
        )
        .await
        .expect_err("limit+1 must be rejected");
        assert_eq!(over.status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(over.code, Some("clipboard_too_large"));

        // An emoji one byte over the limit is also rejected.
        let mut emoji_over = "🚀".repeat(CLIPBOARD_MAX_BYTES / 4);
        emoji_over.push('x');
        let over_emoji = clipboard_post(State(state.clone()), remote, Json(ClipboardWrite { text: emoji_over }))
            .await
            .expect_err("byte-over-limit emoji must be rejected");
        assert_eq!(over_emoji.status, StatusCode::PAYLOAD_TOO_LARGE);

        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn chunk_upload_reconciles_partial_offset_and_finishes_with_hash() {
        let root = std::env::current_dir().unwrap().join(format!(".filebridge-chunk-test-{}", Uuid::new_v4()));
        let dist = root.join("dist");
        let state = new(0, root.clone(), dist).await.expect("hub state");
        let source = vec![7_u8; 5 * 1024 * 1024];
        let total = source.len() as u64;
        let id = Uuid::new_v4().to_string();
        let name = "resume-test.bin".to_string();
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));

        let first = upload_chunk(
            State(state.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Query(UploadChunkQuery {
                folder: Default::default(),
                name: Some(name.clone()),
                id: Some(id.clone()),
                offset: Some(0),
                total: Some(total),
            }),
            headers.clone(),
            Body::from(source[..2 * 1024 * 1024].to_vec()),
        ).await.expect("first chunk");
        // Contract shared with the Node Hub: 200 while more bytes are expected, 201 when created.
        assert_eq!(first.0, StatusCode::OK, "partial chunks must answer 200");
        let first = first.1.0;
        assert_eq!(first.offset, 2 * 1024 * 1024);
        assert!(!first.complete);

        let partial = upload_chunk(
            State(state.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Query(UploadChunkQuery {
                folder: Default::default(),
                name: Some(name.clone()),
                id: Some(id.clone()),
                offset: Some(2 * 1024 * 1024),
                total: Some(total),
            }),
            headers.clone(),
            Body::from(source[2 * 1024 * 1024..3 * 1024 * 1024].to_vec()),
        ).await.expect("partial chunk").1.0;
        assert_eq!(partial.offset, 3 * 1024 * 1024);
        assert!(!partial.complete);

        let status = upload_chunk_status(State(state.clone()), AxumPath(id.clone())).await.expect("status").0;
        let confirmed = status["offset"].as_u64().expect("offset");
        assert_eq!(confirmed, 3 * 1024 * 1024);
        assert_eq!(status["complete"], false);

        let wrong = upload_chunk(
            State(state.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Query(UploadChunkQuery {
                folder: Default::default(),
                name: Some(name.clone()),
                id: Some(id.clone()),
                offset: Some(confirmed - 1),
                total: Some(total),
            }),
            headers.clone(),
            Body::empty(),
        ).await;
        assert!(wrong.is_err(), "wrong offset must be rejected");
        assert_eq!(wrong.err().expect("error").status, StatusCode::CONFLICT);

        let rest = upload_chunk(
            State(state.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Query(UploadChunkQuery {
                folder: Default::default(),
                name: Some(name.clone()),
                id: Some(id.clone()),
                offset: Some(confirmed),
                total: Some(total),
            }),
            headers,
            Body::from(source[confirmed as usize..].to_vec()),
        ).await.expect("resume chunk");
        assert_eq!(rest.0, StatusCode::CREATED, "the completing chunk must answer 201");
        let rest = rest.1.0;
        assert!(rest.complete);
        assert_eq!(rest.file.as_ref().expect("file").size, total);

        let stored = tokio::fs::read(state.file_path(&id)).await.expect("stored file");
        assert_eq!(stored.len() as u64, total);
        let expected = format!("{:x}", Sha256::digest(&source));
        assert_eq!(rest.file.as_ref().expect("file").sha256, expected);
        let _ = tokio::fs::remove_dir_all(root).await;
    }
}
