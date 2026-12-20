//! Per-installation device identity, trusted-device storage and the shared
//! automatic-connect cryptography helpers.

use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret};

pub const PROTOCOL_VERSION: u8 = 1;
pub const AUTO_AUTH_DOMAIN: &str = "filebridge-auto-auth-v1";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DevicePublicIdentity {
    pub version: u8,
    pub algorithm: String,
    pub public_key: String,
    pub fingerprint: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrustedDevice {
    pub version: u8,
    pub fingerprint: String,
    pub public_key: String,
    pub name: String,
    pub paired_at: u64,
    pub last_connected_at: Option<u64>,
    pub auto_connect: bool,
    pub permissions: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredIdentity {
    version: u8,
    algorithm: String,
    public_key: String,
    fingerprint: String,
    private_key: String,
    protection: String,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceSettings {
    auto_connect_enabled: bool,
}

impl Default for DeviceSettings {
    fn default() -> Self {
        Self {
            auto_connect_enabled: true,
        }
    }
}

struct DeviceIdentity {
    signing: SigningKey,
    public: DevicePublicIdentity,
}

struct IdentityInner {
    identity: DeviceIdentity,
    trust_path: PathBuf,
    settings_path: PathBuf,
    trusted: Mutex<HashMap<String, TrustedDevice>>,
    settings: Mutex<DeviceSettings>,
}

/// Process-wide identity. Clones share the same in-memory trust records and
/// write the same files under the application data directory.
#[derive(Clone)]
pub struct IdentityState {
    inner: Arc<IdentityInner>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode_b64_exact(value: &str, len: usize) -> Result<Vec<u8>, String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(value.trim().as_bytes())
        .map_err(|_| "密钥编码无效".to_string())?;
    if bytes.len() != len {
        return Err("密钥长度无效".to_string());
    }
    Ok(bytes)
}

pub fn canonical_b64(value: &str, len: usize) -> Result<String, String> {
    Ok(b64(&decode_b64_exact(value, len)?))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex_lower(&Sha256::digest(bytes))
}

pub fn token_hash(token: &str) -> String {
    sha256_hex(token.as_bytes())
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

pub fn fingerprint_bytes(public_key: &[u8; 32]) -> String {
    sha256_hex(public_key)
}

pub fn validate_public_identity(identity: &DevicePublicIdentity) -> Result<[u8; 32], String> {
    if identity.version != PROTOCOL_VERSION {
        return Err("不支持的设备身份协议".to_string());
    }
    if identity.algorithm != "ed25519" {
        return Err("不支持的设备密钥算法".to_string());
    }
    let raw = decode_b64_exact(&identity.public_key, 32)?;
    let mut public_key = [0u8; 32];
    public_key.copy_from_slice(&raw);
    if fingerprint_bytes(&public_key) != identity.fingerprint {
        return Err("设备公钥指纹不匹配".to_string());
    }
    Ok(public_key)
}

pub fn sanitize_device_name(value: &str) -> String {
    let clean: String = value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(40)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "未命名设备".to_string()
    } else {
        clean.to_string()
    }
}

fn verifying_key(identity: &DevicePublicIdentity) -> Result<VerifyingKey, String> {
    let raw = validate_public_identity(identity)?;
    VerifyingKey::from_bytes(&raw).map_err(|_| "设备公钥无效".to_string())
}

pub fn verify_signature(
    identity: &DevicePublicIdentity,
    message: &str,
    signature_b64: &str,
) -> Result<(), String> {
    let verifying = verifying_key(identity)?;
    let raw = decode_b64_exact(signature_b64, 64)?;
    let mut bytes = [0u8; 64];
    bytes.copy_from_slice(&raw);
    let signature = Signature::from_bytes(&bytes);
    verifying
        .verify_strict(message.as_bytes(), &signature)
        .map_err(|_| "设备签名校验失败".to_string())
}

pub fn hello_transcript(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nhello\nhost:{}\nclient:{}\nclientNonce:{client_nonce}\nhostNonce:{host_nonce}\nclientEphemeral:{client_ephemeral}\nhostEphemeral:{host_ephemeral}",
        host.fingerprint, client.fingerprint
    )
}

pub fn client_proof_transcript(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nclient-proof\nhost:{}\nclient:{}\nclientNonce:{client_nonce}\nhostNonce:{host_nonce}\nclientEphemeral:{client_ephemeral}\nhostEphemeral:{host_ephemeral}",
        host.fingerprint, client.fingerprint
    )
}

pub fn connect_request_transcript(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
    name: &str,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nconnect-request\nhost:{}\nclient:{}\nclientNonce:{client_nonce}\nhostNonce:{host_nonce}\nclientEphemeral:{client_ephemeral}\nhostEphemeral:{host_ephemeral}\nname:{name}",
        host.fingerprint, client.fingerprint
    )
}

pub fn approved_transcript(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    request_id: &str,
    remembered: bool,
    token_hash_value: &str,
    expires_at: u64,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nconnect-approved\nhost:{}\nclient:{}\nrequestId:{request_id}\nremembered:{remembered}\ntokenHash:{token_hash_value}\nexpiresAt:{expires_at}",
        host.fingerprint, client.fingerprint
    )
}

pub fn auto_result_transcript(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
    nonce: &str,
    ciphertext: &str,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nauto-result\nhost:{}\nclient:{}\nclientNonce:{client_nonce}\nhostNonce:{host_nonce}\nclientEphemeral:{client_ephemeral}\nhostEphemeral:{host_ephemeral}\nnonce:{nonce}\nciphertext:{ciphertext}",
        host.fingerprint, client.fingerprint
    )
}

fn key_info(
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
) -> String {
    format!(
        "{AUTO_AUTH_DOMAIN}\nsession-key\nhost:{}\nclient:{}\nclientNonce:{client_nonce}\nhostNonce:{host_nonce}\nclientEphemeral:{client_ephemeral}\nhostEphemeral:{host_ephemeral}",
        host.fingerprint, client.fingerprint
    )
}

pub fn derive_session_key(
    shared: &[u8; 32],
    host: &DevicePublicIdentity,
    client: &DevicePublicIdentity,
    client_nonce: &str,
    host_nonce: &str,
    client_ephemeral: &str,
    host_ephemeral: &str,
) -> Result<[u8; 32], String> {
    if shared.iter().all(|byte| *byte == 0) {
        return Err("ECDH 共享密钥无效".to_string());
    }
    let hkdf = Hkdf::<Sha256>::new(Some(AUTO_AUTH_DOMAIN.as_bytes()), shared);
    let info = key_info(
        host,
        client,
        client_nonce,
        host_nonce,
        client_ephemeral,
        host_ephemeral,
    );
    let mut key = [0u8; 32];
    hkdf.expand(info.as_bytes(), &mut key)
        .map_err(|_| "会话密钥派生失败".to_string())?;
    Ok(key)
}

pub fn ephemeral_secret() -> StaticSecret {
    StaticSecret::from(random_bytes::<32>())
}

pub fn x25519_public(secret: &StaticSecret) -> [u8; 32] {
    X25519PublicKey::from(secret).to_bytes()
}

pub fn x25519_shared(secret: &StaticSecret, peer_public: &[u8; 32]) -> [u8; 32] {
    secret
        .diffie_hellman(&X25519PublicKey::from(*peer_public))
        .to_bytes()
}

pub fn encrypt_session_token(
    key: &[u8; 32],
    aad: &str,
    token: &str,
    expires_at: u64,
) -> Result<(String, String), String> {
    let nonce_bytes = random_bytes::<12>();
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "会话加密初始化失败".to_string())?;
    let plaintext = format!("{token}\n{expires_at}");
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext.as_bytes(),
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "会话加密失败".to_string())?;
    Ok((b64(&ciphertext), b64(&nonce_bytes)))
}

pub fn decrypt_session_token(
    key: &[u8; 32],
    aad: &str,
    ciphertext_b64: &str,
    nonce_b64: &str,
) -> Result<(String, u64), String> {
    let ciphertext = URL_SAFE_NO_PAD
        .decode(ciphertext_b64.as_bytes())
        .map_err(|_| "加密会话编码无效".to_string())?;
    let nonce_bytes = decode_b64_exact(nonce_b64, 12)?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "会话解密初始化失败".to_string())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ciphertext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "会话解密失败".to_string())?;
    let text = String::from_utf8(plaintext).map_err(|_| "会话内容无效".to_string())?;
    let (token, expires_at) = text
        .split_once('\n')
        .ok_or_else(|| "会话内容无效".to_string())?;
    let expires_at = expires_at
        .parse::<u64>()
        .map_err(|_| "会话有效期无效".to_string())?;
    if token.is_empty()
        || token.len() > 128
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("会话令牌无效".to_string());
    }
    Ok((token.to_string(), expires_at))
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "数据路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建数据目录失败：{error}"))?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| format!("序列化失败：{error}"))?;
    let mut temp = NamedTempFile::new_in(parent).map_err(|error| format!("创建临时文件失败：{error}"))?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("写入数据失败：{error}"))?;
    temp.persist(path)
        .map_err(|error| format!("保存数据失败：{}", error.error))?;
    Ok(())
}

#[cfg(windows)]
fn protect_private_key(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            windows::core::PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("DPAPI 加密私钥失败：{error}"))?;
    }
    let result = unsafe {
        std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    };
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut std::ffi::c_void)));
    }
    Ok(result)
}

#[cfg(windows)]
fn unprotect_private_key(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("DPAPI 解密私钥失败：{error}"))?;
    }
    let result = unsafe {
        std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    };
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut std::ffi::c_void)));
    }
    Ok(result)
}

#[cfg(not(windows))]
fn protect_private_key(bytes: &[u8]) -> Result<Vec<u8>, String> {
    Ok(bytes.to_vec())
}

#[cfg(not(windows))]
fn unprotect_private_key(bytes: &[u8]) -> Result<Vec<u8>, String> {
    Ok(bytes.to_vec())
}

fn public_identity_for(signing: &SigningKey) -> DevicePublicIdentity {
    let raw = signing.verifying_key().to_bytes();
    DevicePublicIdentity {
        version: PROTOCOL_VERSION,
        algorithm: "ed25519".to_string(),
        public_key: b64(&raw),
        fingerprint: fingerprint_bytes(&raw),
    }
}

impl IdentityState {
    pub fn load_or_create(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir).map_err(|error| format!("创建身份目录失败：{error}"))?;
        let identity_path = data_dir.join("device-identity.json");
        let trust_path = data_dir.join("trusted-devices.json");
        let settings_path = data_dir.join("device-settings.json");

        let (signing, public) = if identity_path.exists() {
            let raw = fs::read(&identity_path).map_err(|error| format!("读取设备身份失败：{error}"))?;
            let stored: StoredIdentity = serde_json::from_slice(&raw)
                .map_err(|error| format!("设备身份文件无效：{error}"))?;
            let protected = URL_SAFE_NO_PAD
                .decode(stored.private_key.as_bytes())
                .map_err(|_| "设备私钥编码无效".to_string())?;
            let seed = match stored.protection.as_str() {
                "dpapi" => {
                    #[cfg(windows)]
                    {
                        unprotect_private_key(&protected)?
                    }
                    #[cfg(not(windows))]
                    {
                        return Err("此设备身份由 Windows DPAPI 保护，无法在当前系统解密".to_string());
                    }
                }
                "plain" => protected,
                _ => return Err("不支持的设备私钥保护方式".to_string()),
            };
            let seed: [u8; 32] = seed
                .try_into()
                .map_err(|_| "设备私钥长度无效".to_string())?;
            let signing = SigningKey::from_bytes(&seed);
            let public = public_identity_for(&signing);
            if stored.version != PROTOCOL_VERSION
                || stored.algorithm != "ed25519"
                || stored.public_key != public.public_key
                || stored.fingerprint != public.fingerprint
            {
                return Err("设备身份文件与公钥不匹配".to_string());
            }
            (signing, public)
        } else {
            let signing = SigningKey::generate(&mut OsRng);
            let public = public_identity_for(&signing);
            let seed = signing.to_bytes();
            let (private_key, protection) = if cfg!(windows) {
                (b64(&protect_private_key(&seed)?), "dpapi".to_string())
            } else {
                (b64(&seed), "plain".to_string())
            };
            let stored = StoredIdentity {
                version: PROTOCOL_VERSION,
                algorithm: "ed25519".to_string(),
                public_key: public.public_key.clone(),
                fingerprint: public.fingerprint.clone(),
                private_key,
                protection,
            };
            atomic_write_json(&identity_path, &stored)?;
            (signing, public)
        };

        let trusted = if trust_path.exists() {
            let raw = fs::read(&trust_path).map_err(|error| format!("读取信任记录失败：{error}"))?;
            match serde_json::from_slice::<Vec<TrustedDevice>>(&raw) {
                Ok(items) => items
                    .into_iter()
                    .filter(|item| validate_public_identity(&DevicePublicIdentity {
                        version: PROTOCOL_VERSION,
                        algorithm: "ed25519".to_string(),
                        public_key: item.public_key.clone(),
                        fingerprint: item.fingerprint.clone(),
                    }).is_ok())
                    .map(|item| (item.fingerprint.clone(), item))
                    .collect(),
                Err(error) => {
                    eprintln!("[identity] 忽略无法解析的信任记录，按空列表启动：{error}");
                    HashMap::new()
                }
            }
        } else {
            HashMap::new()
        };
        let settings = if settings_path.exists() {
            fs::read(&settings_path)
                .ok()
                .and_then(|raw| serde_json::from_slice::<DeviceSettings>(&raw).ok())
                .unwrap_or_default()
        } else {
            DeviceSettings::default()
        };

        Ok(Self {
            inner: Arc::new(IdentityInner {
                identity: DeviceIdentity { signing, public },
                trust_path,
                settings_path,
                trusted: Mutex::new(trusted),
                settings: Mutex::new(settings),
            }),
        })
    }

    pub fn public_identity(&self) -> DevicePublicIdentity {
        self.inner.identity.public.clone()
    }

    pub fn sign(&self, message: &str) -> String {
        b64(&self.inner.identity.signing.sign(message.as_bytes()).to_bytes())
    }

    pub fn list_trusted(&self) -> Vec<TrustedDevice> {
        let mut items: Vec<_> = self
            .inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .values()
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            b.last_connected_at
                .unwrap_or(b.paired_at)
                .cmp(&a.last_connected_at.unwrap_or(a.paired_at))
        });
        items
    }

    pub fn get_trusted(&self, fingerprint: &str) -> Option<TrustedDevice> {
        self.inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(fingerprint)
            .cloned()
    }

    pub fn is_trusted(&self, fingerprint: &str) -> bool {
        self.inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .contains_key(fingerprint)
    }

    pub fn auto_connect_enabled(&self) -> bool {
        self.inner
            .settings
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .auto_connect_enabled
    }

    pub fn set_auto_connect_enabled(&self, enabled: bool) -> Result<bool, String> {
        let mut settings = self
            .inner
            .settings
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let previous = *settings;
        settings.auto_connect_enabled = enabled;
        if let Err(error) = atomic_write_json(&self.inner.settings_path, &*settings) {
            *settings = previous;
            return Err(error);
        }
        Ok(enabled)
    }

    pub fn remember(
        &self,
        identity: &DevicePublicIdentity,
        name: &str,
        auto_connect: bool,
    ) -> Result<TrustedDevice, String> {
        validate_public_identity(identity)?;
        let name = sanitize_device_name(name);
        let mut trusted = self
            .inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(existing) = trusted.get_mut(&identity.fingerprint) {
            let previous = existing.clone();
            existing.public_key = identity.public_key.clone();
            existing.name = name;
            existing.auto_connect = auto_connect;
            let updated = existing.clone();
            if let Err(error) = self.persist_trust(&trusted) {
                trusted.insert(identity.fingerprint.clone(), previous);
                return Err(error);
            }
            return Ok(updated);
        }
        if trusted.len() >= 256 {
            return Err("已匹配设备数量已达上限".to_string());
        }
        let record = TrustedDevice {
            version: PROTOCOL_VERSION,
            fingerprint: identity.fingerprint.clone(),
            public_key: identity.public_key.clone(),
            name,
            paired_at: now_ms(),
            last_connected_at: None,
            auto_connect,
            permissions: vec!["files".to_string()],
        };
        trusted.insert(record.fingerprint.clone(), record.clone());
        if let Err(error) = self.persist_trust(&trusted) {
            trusted.remove(&record.fingerprint);
            return Err(error);
        }
        Ok(record)
    }

    pub fn update_trusted(
        &self,
        fingerprint: &str,
        name: Option<&str>,
        auto_connect: Option<bool>,
    ) -> Result<TrustedDevice, String> {
        let mut trusted = self
            .inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(existing) = trusted.get_mut(fingerprint) else {
            return Err("已匹配设备不存在".to_string());
        };
        let previous = existing.clone();
        if let Some(name) = name {
            existing.name = sanitize_device_name(name);
        }
        if let Some(auto_connect) = auto_connect {
            existing.auto_connect = auto_connect;
        }
        let updated = existing.clone();
        if let Err(error) = self.persist_trust(&trusted) {
            trusted.insert(fingerprint.to_string(), previous);
            return Err(error);
        }
        Ok(updated)
    }

    pub fn forget(&self, fingerprint: &str) -> Result<bool, String> {
        let mut trusted = self
            .inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(previous) = trusted.remove(fingerprint) else {
            return Ok(false);
        };
        if let Err(error) = self.persist_trust(&trusted) {
            trusted.insert(previous.fingerprint.clone(), previous);
            return Err(error);
        }
        Ok(true)
    }

    pub fn touch_connected(&self, fingerprint: &str) -> Result<(), String> {
        let mut trusted = self
            .inner
            .trusted
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let previous = trusted
            .get(fingerprint)
            .map(|device| device.last_connected_at)
            .ok_or_else(|| "已匹配设备不存在".to_string())?;
        {
            let Some(existing) = trusted.get_mut(fingerprint) else {
                return Err("已匹配设备不存在".to_string());
            };
            existing.last_connected_at = Some(now_ms());
        }
        if let Err(error) = self.persist_trust(&trusted) {
            if let Some(existing) = trusted.get_mut(fingerprint) {
                existing.last_connected_at = previous;
            }
            return Err(error);
        }
        Ok(())
    }

    fn persist_trust(&self, trusted: &HashMap<String, TrustedDevice>) -> Result<(), String> {
        let mut items: Vec<_> = trusted.values().cloned().collect();
        items.sort_by(|a, b| a.fingerprint.cmp(&b.fingerprint));
        atomic_write_json(&self.inner.trust_path, &items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_identity() -> (tempfile::TempDir, IdentityState) {
        let workspace = std::env::current_dir().expect("workspace");
        let dir = tempfile::Builder::new()
            .prefix(".tmp-identity-")
            .tempdir_in(workspace)
            .expect("tempdir");
        let identity = IdentityState::load_or_create(dir.path()).expect("identity");
        (dir, identity)
    }

    #[test]
    fn identity_is_stable_and_signatures_verify() {
        let (dir, identity) = temp_identity();
        let public = identity.public_identity();
        validate_public_identity(&public).expect("valid identity");
        let first = identity.sign("message");
        verify_signature(&public, "message", &first).expect("verify");
        assert!(verify_signature(&public, "tampered", &first).is_err());

        let reloaded = IdentityState::load_or_create(dir.path()).expect("reload");
        assert_eq!(reloaded.public_identity(), public);
        assert_eq!(reloaded.sign("message"), first);
    }

    #[test]
    fn trust_records_round_trip_and_revoke() {
        let (dir, identity) = temp_identity();
        let (_other_dir, other) = temp_identity();
        let peer = other.public_identity();
        let saved = identity.remember(&peer, "Other PC", true).expect("remember");
        assert_eq!(saved.name, "Other PC");
        assert!(identity.is_trusted(&peer.fingerprint));
        let renamed = identity
            .update_trusted(&peer.fingerprint, Some("Desk PC"), Some(false))
            .expect("update");
        assert_eq!(renamed.name, "Desk PC");
        assert!(!renamed.auto_connect);

        let reloaded = IdentityState::load_or_create(dir.path()).expect("reload");
        assert_eq!(reloaded.list_trusted().len(), 1);
        assert_eq!(reloaded.list_trusted()[0].name, "Desk PC");
        assert!(reloaded.forget(&peer.fingerprint).expect("forget"));
        assert!(!reloaded.is_trusted(&peer.fingerprint));
    }

    #[test]
    fn x25519_session_encrypts_and_decrypts_token() {
        let (_h, host) = temp_identity();
        let (_c, client) = temp_identity();
        let host_public = host.public_identity();
        let client_public = client.public_identity();
        let host_secret = ephemeral_secret();
        let client_secret = ephemeral_secret();
        let host_eph = b64(&x25519_public(&host_secret));
        let client_eph = b64(&x25519_public(&client_secret));
        let client_nonce = b64(&random_bytes::<32>());
        let host_nonce = b64(&random_bytes::<32>());

        let host_shared = x25519_shared(
            &host_secret,
            &decode_b64_exact(&client_eph, 32).unwrap().try_into().unwrap(),
        );
        let client_shared = x25519_shared(
            &client_secret,
            &decode_b64_exact(&host_eph, 32).unwrap().try_into().unwrap(),
        );
        assert_eq!(host_shared, client_shared);

        let host_key = derive_session_key(
            &host_shared,
            &host_public,
            &client_public,
            &client_nonce,
            &host_nonce,
            &client_eph,
            &host_eph,
        )
        .expect("host key");
        let client_key = derive_session_key(
            &client_shared,
            &host_public,
            &client_public,
            &client_nonce,
            &host_nonce,
            &client_eph,
            &host_eph,
        )
        .expect("client key");
        assert_eq!(host_key, client_key);

        let aad = "binding";
        let (ciphertext, nonce) = encrypt_session_token(&host_key, aad, "token-123", 42).unwrap();
        let opened = decrypt_session_token(&client_key, aad, &ciphertext, &nonce).unwrap();
        assert_eq!(opened, ("token-123".to_string(), 42));
        assert!(decrypt_session_token(&client_key, "wrong", &ciphertext, &nonce).is_err());
    }
}
