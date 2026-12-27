//! Platform-independent online client for LiverGuard (Phase 1: Casdoor login + script sharing).
//!
//! Speaks the protocol defined in `docs/phase1-share-protocol.md`. All calls are blocking HTTP
//! requests using `ureq`; desktop commands must run them on a worker thread.

use std::collections::BTreeMap;
use std::time::Duration;

use liverguard_ir::{IrDoc, IR_VERSION};
use liverguard_store::{AuthSession, AuthUser, LocalStore, ScriptRecord};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_DOWNLOAD_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum CloudError {
    #[error("{0}")]
    Invalid(String),
    #[error("网络请求失败：{0}")]
    Network(String),
    #[error("{message}")]
    Server {
        status: u16,
        code: String,
        message: String,
    },
    #[error("{0}")]
    Store(#[from] liverguard_store::StoreError),
}

impl CloudError {
    pub fn is_unauthorized(&self) -> bool {
        matches!(self, CloudError::Server { status: 401, .. })
    }
}

pub type Result<T> = std::result::Result<T, CloudError>;

/// Login session created by `POST /api/v1/auth/login-session`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginSession {
    pub session_id: String,
    pub login_url: String,
    pub expires_in_seconds: u64,
}

/// Polling result returned by `GET /api/v1/auth/login-session/{id}`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginPollResult {
    /// `PENDING` | `SUCCESS` | `EXPIRED`
    pub status: String,
    pub token: Option<String>,
    pub user: Option<AuthUser>,
}

/// User-supplied metadata when publishing a script online.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareInput {
    pub script_id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub os_hint: String,
    #[serde(default)]
    pub resolution_hint: String,
    /// `None` or `Some(0)` means no expiration; otherwise `1..=365` days.
    pub expire_days: Option<u32>,
}

/// Receipt returned after publishing a share.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareReceipt {
    pub code: String,
    pub share_url: String,
    pub deep_link: String,
    pub expires_at: Option<String>,
}

/// Share item returned by `GET /api/v1/shares/mine`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyShareItem {
    pub code: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub ir_version: u32,
    #[serde(default)]
    pub node_count: usize,
    #[serde(default)]
    pub target_count: usize,
    #[serde(default)]
    pub download_count: u64,
    pub share_url: String,
    pub deep_link: String,
    #[serde(default)]
    pub created_at: String,
    pub expires_at: Option<String>,
    #[serde(default)]
    pub expired: bool,
}

/// Share metadata returned to the UI before importing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharePreview {
    pub code: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub ir_version: u32,
    pub compatible: bool,
    pub node_count: usize,
    pub target_count: usize,
    pub asset_count: usize,
    pub os_hint: String,
    pub resolution_hint: String,
    pub download_count: u64,
    pub created_at: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetCheckResponse {
    missing: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAssetInfo {
    sha256: String,
    url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareDetailApiResponse {
    code: String,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    tags: Vec<String>,
    ir_version: u32,
    #[serde(default)]
    node_count: usize,
    #[serde(default)]
    target_count: usize,
    #[serde(default)]
    os_hint: String,
    #[serde(default)]
    resolution_hint: String,
    #[serde(default)]
    download_count: u64,
    #[serde(default)]
    created_at: String,
    expires_at: Option<String>,
    ir: Value,
    #[serde(default)]
    assets: Vec<RemoteAssetInfo>,
}

#[derive(Debug, Deserialize)]
struct ApiErrorBody {
    error: Option<String>,
    message: Option<String>,
}

/// Parse a share code from raw user input.
///
/// Accepts:
/// - `8F3K9A2B`
/// - `LG-8F3K9A2B` (case-insensitive)
/// - `https://api.example.com/s/8F3K9A2B`
/// - `liverguard://import/8F3K9A2B`
pub fn parse_share_code(input: &str) -> Result<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(CloudError::Invalid("请输入分享码或分享链接".into()));
    }

    let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    let deep_prefix = "liverguard://import/";
    let candidate = if without_query.len() >= deep_prefix.len()
        && without_query[..deep_prefix.len()].eq_ignore_ascii_case(deep_prefix)
    {
        without_query[deep_prefix.len()..].trim_matches('/')
    } else if without_query.starts_with("http://") || without_query.starts_with("https://") {
        let path = without_query.trim_end_matches('/');
        path.rsplit('/').next().unwrap_or("")
    } else {
        without_query
    };

    let upper = candidate.trim().to_ascii_uppercase();
    let code = upper.strip_prefix("LG-").unwrap_or(&upper);
    if code.len() < 6 || code.len() > 16 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(CloudError::Invalid(
            "分享码格式不正确（应为 8 位字母数字，或有效的分享链接）".into(),
        ));
    }
    Ok(code.to_string())
}

pub struct ShareClient {
    base_url: String,
    agent: ureq::Agent,
}

impl ShareClient {
    pub fn new(base_url: impl Into<String>) -> Result<Self> {
        let url = base_url.into().trim().trim_end_matches('/').to_string();
        if url.is_empty() {
            return Err(CloudError::Invalid("在线服务地址未配置".into()));
        }
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(CloudError::Invalid(
                "在线服务地址必须以 http:// 或 https:// 开头".into(),
            ));
        }
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(REQUEST_TIMEOUT))
            .http_status_as_error(false)
            .build()
            .into();
        Ok(Self {
            base_url: url,
            agent,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// Check backend reachability via `GET /api/v1/health`.
    pub fn health(&self) -> Result<()> {
        let url = format!("{}/api/v1/health", self.base_url);
        let mut resp = self
            .agent
            .get(&url)
            .call()
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        if (200..300).contains(&status) {
            Ok(())
        } else {
            Err(parse_server_error(status, &body))
        }
    }

    // ----------------------------------------------------------------- auth

    /// Start a browser-based Casdoor login session.
    pub fn start_login_session(&self) -> Result<LoginSession> {
        let url = format!("{}/api/v1/auth/login-session", self.base_url);
        self.post_json(&url, &serde_json::json!({}), None)
    }

    /// Poll a login session; when `SUCCESS`, persist the session into `store`.
    pub fn poll_login_session(
        &self,
        store: &LocalStore,
        session_id: &str,
    ) -> Result<LoginPollResult> {
        let url = format!(
            "{}/api/v1/auth/login-session/{}",
            self.base_url,
            session_id.trim()
        );
        let result: LoginPollResult = self.get_json(&url, None)?;
        if result.status == "SUCCESS" {
            if let (Some(token), Some(user)) = (result.token.clone(), result.user.clone()) {
                store.save_auth(&AuthSession { token, user })?;
            }
        }
        Ok(result)
    }

    /// Refresh the current user's profile and slide the session TTL.
    /// Clears local `auth.json` if the server returns 401.
    pub fn refresh_me(&self, store: &LocalStore) -> Result<Option<AuthUser>> {
        let Some(session) = store.load_auth()? else {
            return Ok(None);
        };
        let url = format!("{}/api/v1/auth/me", self.base_url);
        match self.get_json::<AuthUser>(&url, Some(&session.token)) {
            Ok(user) => {
                store.save_auth(&AuthSession {
                    token: session.token,
                    user: user.clone(),
                })?;
                Ok(Some(user))
            }
            Err(err) if err.is_unauthorized() => {
                let _ = store.clear_auth();
                Ok(None)
            }
            Err(err) => Err(err),
        }
    }

    /// Invalidate the remote session (best-effort) and remove local `auth.json`.
    pub fn logout(&self, store: &LocalStore) -> Result<()> {
        if let Some(session) = store.load_auth()? {
            let url = format!("{}/api/v1/auth/logout", self.base_url);
            let _ = self
                .agent
                .post(&url)
                .header("Authorization", &format!("Bearer {}", session.token))
                .send_empty();
        }
        store.clear_auth()?;
        Ok(())
    }

    // --------------------------------------------------------------- shares

    /// Upload any missing template PNGs and publish the script (requires login).
    pub fn create_share(
        &self,
        store: &LocalStore,
        input: CreateShareInput,
    ) -> Result<ShareReceipt> {
        let token = require_token(store)?;
        let title = input.title.trim();
        if title.is_empty() {
            return Err(CloudError::Invalid("分享标题不能为空".into()));
        }

        let record = store.get_script(&input.script_id)?;
        let mut assets_bytes: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        for sha in record.ir.asset_hashes() {
            if assets_bytes.contains_key(&sha) {
                continue;
            }
            let bytes = store.read_asset(&sha).map_err(|e| match e {
                liverguard_store::StoreError::NotFound(_) => CloudError::Invalid(format!(
                    "模板素材 {} 缺失，无法分享",
                    &sha[..sha.len().min(8)]
                )),
                other => CloudError::Store(other),
            })?;
            assets_bytes.insert(sha, bytes);
        }

        let hashes: Vec<String> = assets_bytes.keys().cloned().collect();

        // 1. Deduplicate against server / R2
        if !hashes.is_empty() {
            let check_url = format!("{}/api/v1/assets/check", self.base_url);
            let check_body = serde_json::json!({ "hashes": hashes });
            let check_resp: AssetCheckResponse =
                self.post_json_auth(store, &check_url, &check_body, &token)?;

            // 2. Upload only missing PNGs
            for sha in check_resp.missing {
                let Some(bytes) = assets_bytes.get(&sha) else {
                    continue;
                };
                let upload_url = format!("{}/api/v1/assets/{sha}", self.base_url);
                self.put_png(store, &upload_url, bytes, &token)?;
            }
        }

        // 3. Create share record
        let tags: Vec<String> = input
            .tags
            .into_iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let create_url = format!("{}/api/v1/shares", self.base_url);
        let create_body = serde_json::json!({
            "title": title,
            "description": input.description.trim(),
            "tags": tags,
            "osHint": input.os_hint.trim(),
            "resolutionHint": input.resolution_hint.trim(),
            "expireDays": input.expire_days,
            "irVersion": record.ir.ir_version,
            "nodeCount": record.ir.flow.nodes.len(),
            "targetCount": record.ir.targets.len(),
            "ir": record.ir,
            "assetHashes": hashes,
        });
        self.post_json_auth(store, &create_url, &create_body, &token)
    }

    /// List shares published by the currently logged-in account.
    pub fn list_my_shares(&self, store: &LocalStore) -> Result<Vec<MyShareItem>> {
        let token = require_token(store)?;
        let url = format!("{}/api/v1/shares/mine", self.base_url);
        let res = self.get_json(&url, Some(&token));
        clear_on_401(store, res)
    }

    /// Fetch share metadata for preview (public, no login required).
    pub fn preview_share(&self, input: &str) -> Result<SharePreview> {
        let code = parse_share_code(input)?;
        let url = format!("{}/api/v1/shares/{code}?mode=preview", self.base_url);
        let detail: ShareDetailApiResponse = self.get_json(&url, None)?;
        Ok(SharePreview {
            code: detail.code,
            title: detail.title,
            description: detail.description,
            tags: detail.tags,
            ir_version: detail.ir_version,
            compatible: detail.ir_version == IR_VERSION,
            node_count: detail.node_count,
            target_count: detail.target_count,
            asset_count: detail.assets.len(),
            os_hint: detail.os_hint,
            resolution_hint: detail.resolution_hint,
            download_count: detail.download_count,
            created_at: detail.created_at,
            expires_at: detail.expires_at,
        })
    }

    /// Download missing assets, verify hashes + IR in memory, and import as a new local script
    /// (public, no login required).
    pub fn import_share(&self, store: &LocalStore, input: &str) -> Result<ScriptRecord> {
        let code = parse_share_code(input)?;
        let url = format!("{}/api/v1/shares/{code}?mode=import", self.base_url);
        let detail: ShareDetailApiResponse = self.get_json(&url, None)?;

        if detail.ir_version != IR_VERSION {
            return Err(CloudError::Invalid(format!(
                "脚本的 IR 版本是 v{}，当前客户端只支持 v{}",
                detail.ir_version, IR_VERSION
            )));
        }
        let ir: IrDoc = serde_json::from_value(detail.ir)
            .map_err(|e| CloudError::Invalid(format!("远端脚本内容无法解析：{e}")))?;

        let mut downloaded: Vec<(String, Vec<u8>)> = Vec::new();
        for asset in &detail.assets {
            if store.asset_path(&asset.sha256)?.exists() {
                continue;
            }
            let bytes = self.download_bytes(&asset.url)?;
            downloaded.push((asset.sha256.clone(), bytes));
        }

        let record = store.import_raw_assets(&detail.title, ir, downloaded)?;
        Ok(record)
    }

    /// Revoke a share owned by the currently logged-in account.
    pub fn delete_share(&self, store: &LocalStore, raw_code: &str) -> Result<()> {
        let token = require_token(store)?;
        let code = parse_share_code(raw_code)?;
        let url = format!("{}/api/v1/shares/{code}", self.base_url);
        let mut resp = self
            .agent
            .delete(&url)
            .header("Authorization", &format!("Bearer {token}"))
            .call()
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        if (200..300).contains(&status) || status == 404 {
            return Ok(());
        }
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        clear_on_401(store, Err(parse_server_error(status, &body)))
    }

    fn get_json<T: serde::de::DeserializeOwned>(
        &self,
        url: &str,
        bearer: Option<&str>,
    ) -> Result<T> {
        let mut req = self.agent.get(url);
        if let Some(token) = bearer {
            req = req.header("Authorization", &format!("Bearer {token}"));
        }
        let mut resp = req
            .call()
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(parse_server_error(status, &body));
        }
        serde_json::from_str(&body)
            .map_err(|e| CloudError::Invalid(format!("服务端响应格式异常：{e}")))
    }

    fn post_json<T: serde::de::DeserializeOwned>(
        &self,
        url: &str,
        payload: &Value,
        bearer: Option<&str>,
    ) -> Result<T> {
        let mut req = self
            .agent
            .post(url)
            .header("Content-Type", "application/json; charset=utf-8");
        if let Some(token) = bearer {
            req = req.header("Authorization", &format!("Bearer {token}"));
        }
        let mut resp = req
            .send(payload.to_string())
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(parse_server_error(status, &body));
        }
        serde_json::from_str(&body)
            .map_err(|e| CloudError::Invalid(format!("服务端响应格式异常：{e}")))
    }

    fn post_json_auth<T: serde::de::DeserializeOwned>(
        &self,
        store: &LocalStore,
        url: &str,
        payload: &Value,
        token: &str,
    ) -> Result<T> {
        clear_on_401(store, self.post_json(url, payload, Some(token)))
    }

    fn put_png(&self, store: &LocalStore, url: &str, bytes: &[u8], token: &str) -> Result<()> {
        let mut resp = self
            .agent
            .put(url)
            .header("Content-Type", "image/png")
            .header("Authorization", &format!("Bearer {token}"))
            .send(bytes)
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(());
        }
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        clear_on_401(store, Err(parse_server_error(status, &body)))
    }

    fn download_bytes(&self, url: &str) -> Result<Vec<u8>> {
        let mut resp = self
            .agent
            .get(url)
            .call()
            .map_err(|e| CloudError::Network(network_hint(&e)))?;
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let body = resp.body_mut().read_to_string().unwrap_or_default();
            return Err(parse_server_error(status, &body));
        }
        resp.body_mut()
            .with_config()
            .limit(MAX_DOWNLOAD_BYTES)
            .read_to_vec()
            .map_err(|e| CloudError::Network(format!("下载素材失败：{e}")))
    }
}

fn require_token(store: &LocalStore) -> Result<String> {
    match store.load_auth()? {
        Some(session) if !session.token.trim().is_empty() => Ok(session.token),
        _ => Err(CloudError::Server {
            status: 401,
            code: "UNAUTHORIZED".into(),
            message: "请先登录账号".into(),
        }),
    }
}

fn clear_on_401<T>(store: &LocalStore, res: Result<T>) -> Result<T> {
    if let Err(ref err) = res {
        if err.is_unauthorized() {
            let _ = store.clear_auth();
        }
    }
    res
}

fn parse_server_error(status: u16, body: &str) -> CloudError {
    if let Ok(parsed) = serde_json::from_str::<ApiErrorBody>(body) {
        let code = parsed.error.unwrap_or_else(|| format!("HTTP_{status}"));
        let message = match code.as_str() {
            "UNAUTHORIZED" => "登录已过期或未登录，请先登录账号".to_string(),
            "FORBIDDEN" => "无权操作该分享".to_string(),
            "SHARE_NOT_FOUND" => "分享码不存在或已被撤回".to_string(),
            "SHARE_EXPIRED" => "该分享已过期".to_string(),
            "PAYLOAD_TOO_LARGE" => "脚本或单张素材体积超出服务端限制".to_string(),
            _ => parsed
                .message
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| format!("服务端返回错误（HTTP {status}）")),
        };
        return CloudError::Server {
            status,
            code,
            message,
        };
    }
    CloudError::Server {
        status,
        code: format!("HTTP_{status}"),
        message: format!("服务端返回错误（HTTP {status}）"),
    }
}

fn network_hint(error: &ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => "请求超时，请检查网络连接或服务地址".into(),
        ureq::Error::HostNotFound => "域名解析失败，请检查在线服务地址".into(),
        ureq::Error::ConnectionFailed => "无法连接到在线服务，请确认服务已启动".into(),
        ureq::Error::Tls(_) | ureq::Error::Rustls(_) => "HTTPS/TLS 握手失败".into(),
        _ => error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_various_share_code_inputs() {
        assert_eq!(parse_share_code("8f3k9a2b").unwrap(), "8F3K9A2B");
        assert_eq!(parse_share_code("LG-8F3K9A2B").unwrap(), "8F3K9A2B");
        assert_eq!(parse_share_code("lg-8f3k9a2b").unwrap(), "8F3K9A2B");
        assert_eq!(
            parse_share_code("https://api.example.com/s/8F3K9A2B").unwrap(),
            "8F3K9A2B"
        );
        assert_eq!(
            parse_share_code("http://127.0.0.1:8080/s/8f3k9a2b?from=web").unwrap(),
            "8F3K9A2B"
        );
        assert_eq!(
            parse_share_code("liverguard://import/8F3K9A2B").unwrap(),
            "8F3K9A2B"
        );
        assert!(parse_share_code("").is_err());
        assert!(parse_share_code("abc").is_err());
        assert!(parse_share_code("bad/code!").is_err());
    }

    #[test]
    fn rejects_non_http_base_url() {
        assert!(ShareClient::new("ftp://example.com").is_err());
        assert!(ShareClient::new("").is_err());
        assert_eq!(
            ShareClient::new("http://127.0.0.1:8080/")
                .unwrap()
                .base_url(),
            "http://127.0.0.1:8080"
        );
    }
}
