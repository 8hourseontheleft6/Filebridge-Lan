//! Intercept desktop LAN attachment downloads from the embedded peer Hub.
//! The remote web page has no native IPC or destination-path permissions.

use std::{
    net::Ipv4Addr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use reqwest::{Client, StatusCode, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{webview::DownloadEvent, AppHandle, Emitter, Manager, State, Webview};
use tempfile::{Builder, NamedTempFile};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::{
    downloads::{self, DownloadState},
    hub::{self, Meta},
    lan_service::LanServiceState,
};

#[derive(Default)]
pub(crate) struct PeerDownloadState {
    selected: Mutex<Option<Arc<PeerTarget>>>,
    busy: AtomicBool,
}

struct PeerTarget {
    ip: Ipv4Addr,
    port: u16,
}

impl PeerDownloadState {
    fn selected(&self) -> Option<Arc<PeerTarget>> {
        self.selected
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }
}

#[tauri::command]
pub(crate) fn set_peer_download_target(
    state: State<'_, PeerDownloadState>,
    lan: State<'_, LanServiceState>,
    peer_id: Option<String>,
) -> Result<Option<crate::discovery::Peer>, String> {
    let (target, peer) = if let Some(id) = peer_id {
        let peer = lan
            .peers()
            .into_iter()
            .find(|peer| peer.id == id)
            .ok_or("附近电脑已不在线，请刷新后重试")?;
        let ip: Ipv4Addr = peer.ip.parse().map_err(|_| "附近电脑地址无效")?;
        if !lan.status().running
            || ip.is_loopback()
            || ip.is_unspecified()
            || ip.is_multicast()
            || ip.is_broadcast()
            || peer.port == 0
        {
            return Err("附近电脑地址不可用".into());
        }
        (
            Some(Arc::new(PeerTarget {
                ip,
                port: peer.port,
            })),
            Some(peer),
        )
    } else {
        (None, None)
    };
    *state
        .selected
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = target;
    Ok(peer)
}

struct Attachment {
    ids: Vec<Uuid>,
    token: String,
}

fn attachment_id(url: &Url) -> Option<Uuid> {
    let id = Uuid::parse_str(url.path().strip_prefix("/api/files/")?).ok()?;
    (url.path() == format!("/api/files/{id}")).then_some(id)
}

fn attachment_request(url: &Url, target: &PeerTarget, single: Option<Uuid>) -> Option<Attachment> {
    if url.scheme() != "http"
        || url.host_str()?.parse::<Ipv4Addr>().ok()? != target.ip
        || url.port_or_known_default()? != target.port
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut token = None;
    let mut ids = single.map(|id| vec![id]);
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "token" if token.is_none() => token = Some(value.into_owned()),
            "ids" if single.is_none() && ids.is_none() => ids = hub::parse_batch_ids(&value),
            _ => return None,
        }
        if key == "ids" && ids.is_none() {
            return None;
        }
    }
    let token = token?;
    if token.is_empty()
        || token.len() > 128
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    Some(Attachment { ids: ids?, token })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PeerDownloadNotice {
    kind: &'static str,
    text: String,
    path: Option<String>,
    saving: bool,
}

fn notify(app: &AppHandle, kind: &'static str, text: String, path: Option<String>) {
    let _ = app.emit_to(
        "main",
        "peer-download",
        PeerDownloadNotice {
            kind,
            text,
            path,
            saving: false,
        },
    );
}

pub(crate) fn on_download(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let DownloadEvent::Requested { url, .. } = event else {
        return true;
    };
    let id = attachment_id(&url);
    if id.is_none() && url.path() != "/api/files/batch" {
        return true;
    };
    let app = webview.app_handle().clone();
    let state = app.state::<PeerDownloadState>();
    let Some(target) = state.selected() else {
        return false;
    };
    let Some(attachment) = attachment_request(&url, &target, id) else {
        notify(
            &app,
            "error",
            "下载地址与当前连接不符，请重新连接对方电脑".into(),
            None,
        );
        return false;
    };
    if state
        .busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        notify(
            &app,
            "info",
            "请先完成当前保存，再点选下一份文件".into(),
            None,
        );
        return false;
    }

    tauri::async_runtime::spawn(async move {
        let result = save_peer_files(&app, &target, attachment).await;
        match result {
            Ok(Some((count, path))) => {
                let path = path.to_string_lossy().into_owned();
                let text = if count == 1 {
                    format!("已保存并校验：{path}")
                } else {
                    format!("已保存并校验 {count} 个文件：{path}")
                };
                notify(&app, "success", text, Some(path));
            }
            Ok(None) => notify(&app, "info", "已取消保存".into(), None),
            Err(error) => notify(&app, "error", format!("保存失败：{error}"), None),
        }
        app.state::<PeerDownloadState>()
            .busy
            .store(false, Ordering::Release);
    });
    // Never let the WebView save this attachment to its own download directory.
    false
}

fn ensure_active(app: &AppHandle, target: &Arc<PeerTarget>) -> Result<(), String> {
    let selected = app.state::<PeerDownloadState>().selected();
    if !app.state::<LanServiceState>().status().running
        || !selected.is_some_and(|selected| Arc::ptr_eq(&selected, target))
    {
        return Err("连接已关闭或局域网服务已暂停".into());
    }
    Ok(())
}

async fn save_peer_files(
    app: &AppHandle,
    target: &Arc<PeerTarget>,
    attachment: Attachment,
) -> Result<Option<(usize, PathBuf)>, String> {
    ensure_active(app, target)?;
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "无法启动下载")?;
    let files_url = format!("http://{}:{}/api/files", target.ip, target.port);
    let response = client
        .get(&files_url)
        .bearer_auth(&attachment.token)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "无法读取对方文件列表")?;
    if response.status() != StatusCode::OK {
        return Err(format!(
            "读取对方文件列表失败（HTTP {}），请确认连接仍有效",
            response.status().as_u16()
        ));
    }
    let list = read_peer_list(response).await?;
    let entries = attachment
        .ids
        .iter()
        .map(|id| {
            let id = id.to_string();
            let meta = list
                .iter()
                .find(|meta| meta.id == id)
                .ok_or("对方文件不存在")?;
            if meta.sha256.len() != 64 || !meta.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return Err("缺少有效的 SHA-256 校验值");
            }
            let name = hub::sanitize_name(&meta.name.replace(
                [
                    '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}',
                    '\u{2067}', '\u{2068}', '\u{2069}',
                ],
                "_",
            ));
            Ok((meta, name))
        })
        .collect::<Result<Vec<_>, &str>>()?;
    let dir = PathBuf::from(app.state::<DownloadState>().current_dir());
    ensure_active(app, target)?;
    let description = if let [(meta, name)] = entries.as_slice() {
        format!(
            "是否将「{name}」（{} 字节）保存到本机下载目录？\n{}",
            meta.size,
            dir.display()
        )
    } else {
        format!(
            "是否将选中的 {} 个文件保存到本机下载目录？\n{}",
            entries.len(),
            dir.display()
        )
    };
    // The framed peer can request a download programmatically; require consent in
    // a native dialog, rather than treating the frame's request as a local click.
    let mut dialog = rfd::AsyncMessageDialog::new()
        .set_title("Filebridge-Lan：保存对方文件")
        .set_description(description)
        .set_buttons(rfd::MessageButtons::OkCancel);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    if dialog.show().await != rfd::MessageDialogResult::Ok {
        return Ok(None);
    }
    ensure_active(app, target)?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| "无法打开下载目录")?;
    let mut saved = dir.clone();
    for (index, (meta, name)) in entries.iter().enumerate() {
        let result = save_peer_entry(
            &app,
            target,
            &client,
            &files_url,
            &attachment.token,
            &dir,
            meta,
            name,
        )
        .await;
        match result {
            Ok(path) if entries.len() == 1 => saved = path,
            Ok(_) => {}
            Err(error) if index > 0 => {
                return Err(format!("已保存 {index}/{} 个文件；{error}", entries.len()))
            }
            Err(error) => return Err(error),
        }
    }
    Ok(Some((entries.len(), saved)))
}

#[allow(clippy::too_many_arguments)]
async fn save_peer_entry(
    app: &AppHandle,
    target: &Arc<PeerTarget>,
    client: &Client,
    files_url: &str,
    token: &str,
    dir: &Path,
    meta: &Meta,
    name: &str,
) -> Result<PathBuf, String> {
    ensure_active(app, target)?;
    let _ = app.emit_to(
        "main",
        "peer-download",
        PeerDownloadNotice {
            kind: "info",
            text: format!("正在保存并校验：{name}"),
            path: None,
            saving: true,
        },
    );

    let response = client
        .get(format!("{files_url}/{}", meta.id))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "无法连接对方主机")?;
    if response.status() != StatusCode::OK || response.content_length() != Some(meta.size) {
        return Err("对方未返回完整文件，或文件长度与清单不一致".into());
    }
    let temp = write_verified(response, dir, meta, || ensure_active(app, target)).await?;
    ensure_active(app, target)?;
    persist_verified(temp, dir, name)
}

async fn read_peer_list(mut response: reqwest::Response) -> Result<Vec<Meta>, String> {
    // A peer cannot make the local app buffer arbitrary response bodies.
    const MAX_LIST_BYTES: usize = 8 * 1024 * 1024;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取对方文件列表失败")? {
        if chunk.len() > MAX_LIST_BYTES - bytes.len() {
            return Err("对方文件列表过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "对方文件列表格式无效".into())
}

async fn write_verified(
    mut response: reqwest::Response,
    dir: &Path,
    meta: &Meta,
    active: impl Fn() -> Result<(), String>,
) -> Result<NamedTempFile, String> {
    let temp = Builder::new()
        .prefix(".filebridge-peer-")
        .suffix(".part")
        .tempfile_in(dir)
        .map_err(|_| "无法在下载目录创建临时文件")?;
    let mut file =
        tokio::fs::File::from_std(temp.as_file().try_clone().map_err(|_| "无法打开临时文件")?);
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(|_| "文件传输中断")? {
        active()?;
        bytes = bytes
            .checked_add(chunk.len() as u64)
            .filter(|bytes| *bytes <= meta.size)
            .ok_or("收到的数据超过预期长度")?;
        file.write_all(&chunk)
            .await
            .map_err(|_| "写入本机下载目录失败")?;
        hash.update(&chunk);
    }
    if bytes != meta.size || !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&meta.sha256) {
        return Err("文件长度或 SHA-256 校验不匹配，未保存".into());
    }
    file.sync_all().await.map_err(|_| "写入本机下载目录失败")?;
    drop(file);
    Ok(temp)
}

fn persist_verified(mut temp: NamedTempFile, dir: &Path, name: &str) -> Result<PathBuf, String> {
    let (stem, extension) = downloads::split_name(name);
    for index in 0..1000 {
        let path = dir.join(match (index, &extension) {
            (0, _) => name.to_owned(),
            (_, Some(ext)) => format!("{stem} ({index}).{ext}"),
            (_, None) => format!("{stem} ({index})"),
        });
        match temp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = error.file
            }
            Err(_) => return Err("无法提交已校验的文件".into()),
        }
    }
    Err("下载目录中存在过多同名文件".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener, thread};

    #[test]
    fn download_is_bound_to_the_selected_peer_and_file_route() {
        let id = Uuid::new_v4();
        let target = PeerTarget {
            ip: Ipv4Addr::new(192, 168, 2, 40),
            port: 42080,
        };
        let url = Url::parse(&format!(
            "http://192.168.2.40:42080/api/files/{id}?token=Ab-_Z"
        ))
        .unwrap();
        let parsed_id = attachment_id(&url).unwrap();
        let parsed = attachment_request(&url, &target, Some(parsed_id)).unwrap();
        assert_eq!(parsed.ids, [id]);
        assert_eq!(parsed.token, "Ab-_Z");
        for bad in [
            url.as_str().replace("192.168.2.40", "192.168.2.42"),
            url.as_str().replace("42080", "42081"),
            url.as_str().replace("http:", "https:"),
            url.as_str().replace("http://", "http://user@"),
            url.as_str().replace("Ab-_Z", "%0d%0a"),
            format!("{url}&token=second"),
        ] {
            assert!(attachment_request(&Url::parse(&bad).unwrap(), &target, Some(id)).is_none());
        }
        assert!(
            attachment_id(&Url::parse("http://192.168.2.40:42080/api/files/invalid").unwrap())
                .is_none()
        );
    }

    #[test]
    fn batch_attachment_uses_only_distinct_ids_from_the_selected_peer() {
        let target = PeerTarget {
            ip: Ipv4Addr::new(192, 168, 2, 40),
            port: 42080,
        };
        let ids = [Uuid::new_v4(), Uuid::new_v4()];
        let url = Url::parse(&format!(
            "http://{}:{}/api/files/batch?ids={}%2C{}&token=token",
            target.ip, target.port, ids[0], ids[1]
        ))
        .unwrap();
        assert_eq!(attachment_request(&url, &target, None).unwrap().ids, ids);
        let duplicate = Url::parse(
            &url.as_str()
                .replace(&ids[1].to_string(), &ids[0].to_string()),
        )
        .unwrap();
        assert!(attachment_request(&duplicate, &target, None).is_none());
        let other_host = Url::parse(&url.as_str().replace("192.168.2.40", "192.168.2.41")).unwrap();
        assert!(attachment_request(&other_host, &target, None).is_none());
    }

    async fn http_response(body: &'static [u8], announced: usize) -> reqwest::Response {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            use std::io::Read;
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            socket.read(&mut request).unwrap();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {announced}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            socket.write_all(body).unwrap();
        });
        Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap()
            .get(format!("http://{addr}/api/files/download"))
            .send()
            .await
            .unwrap()
    }

    fn metadata(body: &[u8]) -> Meta {
        Meta {
            id: Uuid::new_v4().to_string(),
            name: "测试 文件.bin".into(),
            size: body.len() as u64,
            sha256: format!("{:x}", Sha256::digest(body)),
            mime: "application/octet-stream".into(),
            created_at: 0,
        }
    }

    #[tokio::test]
    async fn verified_save_survives_transaction_drop_and_never_overwrites() {
        let dir = Builder::new()
            .prefix("filebridge-peer-test-")
            .tempdir_in("target")
            .unwrap();
        let body = b"complete peer contents";
        let meta = metadata(body);
        std::fs::write(dir.path().join(&meta.name), b"existing file").unwrap();
        let temp = write_verified(
            http_response(body, body.len()).await,
            dir.path(),
            &meta,
            || Ok(()),
        )
        .await
        .unwrap();
        assert!(temp.path().extension().is_some_and(|ext| ext == "part"));
        let result = persist_verified(temp, dir.path(), &meta.name).unwrap();
        assert_eq!(result.file_name().unwrap(), "测试 文件 (1).bin");
        assert_eq!(std::fs::read(result).unwrap(), body);
        assert_eq!(
            std::fs::read(dir.path().join(&meta.name)).unwrap(),
            b"existing file"
        );
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    }

    #[tokio::test]
    async fn wrong_hash_truncation_and_cancel_do_not_leave_a_final_or_part_file() {
        let body = b"test payload";
        let meta = metadata(body);
        let dir = Builder::new()
            .prefix("filebridge-peer-test-")
            .tempdir_in("target")
            .unwrap();
        let cases: [(&[u8], usize, bool); 3] = [
            (b"bad payload!", body.len(), false),
            (b"test", body.len(), false),
            (body, body.len(), true),
        ];
        for (actual, announced, cancelled) in cases {
            let result = write_verified(
                http_response(actual, announced).await,
                dir.path(),
                &meta,
                || {
                    if cancelled {
                        Err("模拟断开".into())
                    } else {
                        Ok(())
                    }
                },
            )
            .await;
            assert!(result.is_err());
            assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        }
    }
}
