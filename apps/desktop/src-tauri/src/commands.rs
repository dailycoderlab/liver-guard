//! Tauri commands: the contract in `apps/desktop/web/src/api/types.ts`.
//!
//! Everything that touches the screen or the matcher runs off the main thread;
//! a sync command would block the window. `Frame` is `!Send` (it caches), so
//! frames never cross threads: only the pixel `Mat` and its bounds do.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use liverguard_cloud::{
    CreateShareInput, HubScriptDetail, HubScriptList, HubScriptSummary, HubSyncReport,
    LoginPollResult, LoginSession, MyShareItem, PublishHubInput, ShareClient, SharePreview,
    ShareReceipt,
};
use liverguard_engine::{
    ArbitratedDriver, Driver, DriverError, EventSink, InputArbitrator, InputStateSink, ProbeRow,
    RunEvent, RunResult, RunState,
};
use liverguard_ir::{Bounds, IrDoc, Problem, Rect, Target};
use liverguard_notify::NotifyConfig;
use liverguard_store::{
    effective_api_base_url, effective_web_base_url, AppConfig, AuthUser, LocalStore, ScriptRecord,
    ScriptSummary,
};
use liverguard_vision::detect::{detect_candidates as detect, DetectOptions, PixelBox};
use liverguard_vision::{author, AssetStore, Frame};
use opencv::core::Mat;
use opencv::prelude::*;
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::platform::{self, PermissionInfo, Surface, WindowRow};
use crate::tray::{self, TrayRunStatus};

type CmdResult<T> = Result<T, String>;

const LIVE_INTERVAL: Duration = Duration::from_millis(120);
const LIVE_JPEG_QUALITY: i32 = 72;
const LIVE_MAX_WIDTH: i32 = 1280;
const HEADER_BYTES: usize = 48;
const MAX_IMAGE_BYTES: usize = 30 * 1024 * 1024;

/// The frame the user froze; `detect_candidates` and `create_template` work on
/// exactly these pixels, matched by sequence number.
struct Pinned {
    seq: u64,
    image: Mat,
    bounds: Bounds,
    /// A user-supplied image rather than a capture: there is no screen under
    /// it, so the accessibility lookup must be skipped.
    external: bool,
}

struct LiveHandle {
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

struct ActiveRun {
    stop: Arc<AtomicBool>,
    channel: Channel<Value>,
    script_name: String,
    surface: Surface,
    round: Arc<AtomicU32>,
    total_rounds: u32,
}

pub struct AppState {
    store: Arc<LocalStore>,
    seq: AtomicU64,
    surface: Mutex<Surface>,
    pinned: Mutex<Option<Pinned>>,
    live: Mutex<Option<LiveHandle>>,
    runs: Arc<Mutex<HashMap<String, ActiveRun>>>,
    run_threads: Arc<Mutex<HashMap<String, JoinHandle<()>>>>,
    input_arbitrator: InputArbitrator,
    exiting: AtomicBool,
    pending_deep_link: Mutex<Option<String>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            store: Arc::new(LocalStore::open_default()),
            seq: AtomicU64::new(1),
            surface: Mutex::new(Surface::FullScreen),
            pinned: Mutex::new(None),
            live: Mutex::new(None),
            runs: Arc::new(Mutex::new(HashMap::new())),
            run_threads: Arc::new(Mutex::new(HashMap::new())),
            input_arbitrator: InputArbitrator::new(),
            exiting: AtomicBool::new(false),
            pending_deep_link: Mutex::new(None),
        }
    }

    fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::Relaxed)
    }

    pub fn stop_live(&self) {
        let handle = self.live.lock().unwrap().take();
        if let Some(handle) = handle {
            handle.stop.store(true, Ordering::Relaxed);
            let _ = handle.thread.join();
        }
    }

    pub fn is_exiting(&self) -> bool {
        self.exiting.load(Ordering::Acquire)
    }

    pub fn mark_exiting(&self) {
        self.exiting.store(true, Ordering::Release);
    }

    pub fn set_pending_deep_link(&self, url: String) {
        *self.pending_deep_link.lock().unwrap() = Some(url);
    }

    pub fn take_pending_deep_link(&self) -> Option<String> {
        self.pending_deep_link.lock().unwrap().take()
    }

    pub fn close_to_tray(&self) -> bool {
        self.store
            .load_settings()
            .map(|s| s.app.close_to_tray)
            .unwrap_or_else(|_| AppConfig::default().close_to_tray)
    }

    fn compute_tray_status(runs: &HashMap<String, ActiveRun>) -> TrayRunStatus {
        let total = runs.len();
        if total == 0 {
            return TrayRunStatus::Idle;
        }
        let all_stopping = runs.values().all(|r| r.stop.load(Ordering::Relaxed));
        if total == 1 {
            let run = runs.values().next().unwrap();
            if all_stopping {
                TrayRunStatus::Stopping {
                    script: run.script_name.clone(),
                }
            } else {
                TrayRunStatus::Running {
                    script: run.script_name.clone(),
                    round: run.round.load(Ordering::Relaxed).max(1),
                    total_rounds: run.total_rounds,
                }
            }
        } else if all_stopping {
            TrayRunStatus::StoppingMany { count: total }
        } else {
            TrayRunStatus::RunningMany { count: total }
        }
    }

    pub fn sync_tray(&self, app: &AppHandle) {
        let status = {
            let guard = self.runs.lock().unwrap();
            Self::compute_tray_status(&guard)
        };
        tray::set_run_status(app, status);
    }

    /// Signal one run to stop and notify its frontend channel once.
    pub fn request_stop_one(&self, run_id: &str, source: &str) -> bool {
        let guard = self.runs.lock().unwrap();
        let Some(active) = guard.get(run_id) else {
            return false;
        };
        let first = !active.stop.swap(true, Ordering::Relaxed);
        if first {
            let _ = active
                .channel
                .send(json!({ "kind": "stopping", "source": source }));
        }
        true
    }

    /// Signal every active run to stop and notify their frontend channels once.
    pub fn request_stop_all(&self, source: &str) -> usize {
        let guard = self.runs.lock().unwrap();
        let mut count = 0;
        for active in guard.values() {
            count += 1;
            let first = !active.stop.swap(true, Ordering::Relaxed);
            if first {
                let _ = active
                    .channel
                    .send(json!({ "kind": "stopping", "source": source }));
            }
        }
        count
    }
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// `seq u64 | x y w h scale f64 | payload`, little endian.
fn packet(seq: u64, bounds: &Bounds, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER_BYTES + payload.len());
    out.extend_from_slice(&seq.to_le_bytes());
    for value in [bounds.x, bounds.y, bounds.w, bounds.h, bounds.scale] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(payload);
    out
}

fn capture_retrying(driver: &mut dyn Driver) -> Result<Frame, DriverError> {
    let mut last = DriverError::SurfaceChanged;
    for _ in 0..3 {
        match driver.capture() {
            Ok(frame) => return Ok(frame),
            Err(DriverError::SurfaceChanged) => {
                last = DriverError::SurfaceChanged;
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(other) => return Err(other),
        }
    }
    Err(last)
}

fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> impl std::future::Future<Output = CmdResult<T>> {
    async move {
        tauri::async_runtime::spawn_blocking(work)
            .await
            .map_err(err)?
    }
}

// ------------------------------------------------------------------ scripts

#[tauri::command]
pub fn list_scripts(state: State<'_, AppState>) -> CmdResult<Vec<ScriptSummary>> {
    state.store.list_scripts().map_err(err)
}

#[tauri::command]
pub fn get_script(state: State<'_, AppState>, id: String) -> CmdResult<ScriptRecord> {
    state.store.get_script(&id).map_err(err)
}

#[tauri::command]
pub fn create_script(state: State<'_, AppState>, name: String) -> CmdResult<ScriptRecord> {
    state
        .store
        .create_script(&name, IrDoc::empty(&name))
        .map_err(err)
}

#[tauri::command]
pub fn save_script(state: State<'_, AppState>, id: String, ir: IrDoc) -> CmdResult<()> {
    state.store.save_script(&id, ir).map_err(err)
}

#[tauri::command]
pub fn rename_script(state: State<'_, AppState>, id: String, name: String) -> CmdResult<()> {
    state.store.rename_script(&id, &name).map_err(err)
}

#[tauri::command]
pub fn duplicate_script(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CmdResult<ScriptRecord> {
    state.store.duplicate_script(&id, &name).map_err(err)
}

/// Largest script file we will read: images are embedded, but a runaway file is still a mistake.
const MAX_IMPORT_BYTES: u64 = 200 * 1024 * 1024;

/// A file name that is safe on macOS and Windows, built from the script name.
fn export_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    format!(
        "{}.liverguard.json",
        if cleaned.is_empty() {
            "script"
        } else {
            cleaned
        }
    )
}

/// Save the script and its template images to a file the user picks. Resolves the path written,
/// or `None` when the dialog was cancelled.
#[tauri::command]
pub async fn export_script(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<Option<String>> {
    let store = state.store.clone();
    blocking(move || {
        let bundle = store.export_script(&id).map_err(err)?;
        let picked = app
            .dialog()
            .file()
            .add_filter("LiverGuard 脚本", &["json"])
            .set_file_name(export_file_name(&bundle.name))
            .blocking_save_file();
        let Some(picked) = picked else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(err)?;
        let bytes = serde_json::to_vec_pretty(&bundle).map_err(err)?;
        std::fs::write(&path, bytes).map_err(err)?;
        Ok(Some(path.display().to_string()))
    })
    .await
}

/// Pick an exported script file and add it as a new script. `None` when cancelled.
#[tauri::command]
pub async fn import_script(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<Option<ScriptRecord>> {
    let store = state.store.clone();
    blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("LiverGuard 脚本", &["json"])
            .blocking_pick_file();
        let Some(picked) = picked else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(err)?;
        if std::fs::metadata(&path).map_err(err)?.len() > MAX_IMPORT_BYTES {
            return Err("文件过大，不像是导出的脚本".to_string());
        }
        let bytes = std::fs::read(&path).map_err(err)?;
        store.import_bytes(&bytes).map(Some).map_err(err)
    })
    .await
}

#[tauri::command]
pub fn delete_script(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.store.delete_script(&id).map_err(err)
}

#[tauri::command]
pub fn validate_ir(ir: IrDoc) -> Vec<Problem> {
    ir.validate()
}

// ----------------------------------------------------------------- settings

#[tauri::command]
pub fn get_notify_config(state: State<'_, AppState>) -> CmdResult<NotifyConfig> {
    state.store.load_settings().map(|s| s.notify).map_err(err)
}

/// Save the alert settings. Alerts are on exactly when a webhook URL is set, so an empty URL
/// (alerts off) is always fine; a set one has to be usable.
#[tauri::command]
pub fn save_notify_config(state: State<'_, AppState>, config: NotifyConfig) -> CmdResult<()> {
    if config.is_enabled() {
        liverguard_notify::validate(&config).map_err(err)?;
    }
    let mut settings = state.store.load_settings().map_err(err)?;
    settings.notify = config;
    state.store.save_settings(&settings).map_err(err)
}

/// Send a test message with the config as typed in the form (not necessarily saved yet).
#[tauri::command]
pub async fn send_test_notification(config: NotifyConfig) -> CmdResult<()> {
    blocking(move || {
        liverguard_notify::send(&config, &liverguard_notify::test_message()).map_err(err)
    })
    .await
}

#[tauri::command]
pub fn get_app_config(state: State<'_, AppState>) -> CmdResult<AppConfig> {
    state.store.load_settings().map(|s| s.app).map_err(err)
}

#[tauri::command]
pub fn save_app_config(state: State<'_, AppState>, config: AppConfig) -> CmdResult<()> {
    let mut settings = state.store.load_settings().map_err(err)?;
    settings.app = config;
    state.store.save_settings(&settings).map_err(err)
}

fn cloud_client() -> CmdResult<ShareClient> {
    ShareClient::new(effective_api_base_url()).map_err(err)
}

#[tauri::command]
pub fn auth_get_user(state: State<'_, AppState>) -> CmdResult<Option<AuthUser>> {
    Ok(state.store.load_auth().map_err(err)?.map(|s| s.user))
}

#[tauri::command]
pub async fn auth_refresh_me(state: State<'_, AppState>) -> CmdResult<Option<AuthUser>> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.refresh_me(&store).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn auth_start_login() -> CmdResult<LoginSession> {
    blocking(move || {
        let client = cloud_client()?;
        let session = client.start_login_session().map_err(err)?;
        platform::open_external_url(&session.login_url)?;
        Ok(session)
    })
    .await
}

#[tauri::command]
pub async fn auth_poll_login(
    state: State<'_, AppState>,
    session_id: String,
) -> CmdResult<LoginPollResult> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.poll_login_session(&store, &session_id).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn auth_logout(state: State<'_, AppState>) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.logout(&store).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn share_create(
    state: State<'_, AppState>,
    mut input: CreateShareInput,
) -> CmdResult<ShareReceipt> {
    if input.os_hint.trim().is_empty() {
        input.os_hint = std::env::consts::OS.to_string();
    }
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.create_share(&store, input).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn share_preview(input: String) -> CmdResult<SharePreview> {
    blocking(move || {
        let client = cloud_client()?;
        client.preview_share(&input).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn share_import(state: State<'_, AppState>, input: String) -> CmdResult<ScriptRecord> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.import_share(&store, &input).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn share_list_mine(state: State<'_, AppState>) -> CmdResult<Vec<MyShareItem>> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.list_my_shares(&store).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn share_delete(state: State<'_, AppState>, code: String) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.delete_share(&store, &code).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_list(
    q: Option<String>,
    tag: Option<String>,
    sort: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
) -> CmdResult<HubScriptList> {
    blocking(move || {
        let client = cloud_client()?;
        client
            .hub_list(
                q.as_deref(),
                tag.as_deref(),
                sort.as_deref(),
                page.unwrap_or(1),
                page_size.unwrap_or(20),
            )
            .map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_detail(id: String) -> CmdResult<HubScriptDetail> {
    blocking(move || {
        let client = cloud_client()?;
        client.hub_detail(&id).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_list_mine(state: State<'_, AppState>) -> CmdResult<Vec<HubScriptSummary>> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.hub_list_mine(&store).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_publish(
    state: State<'_, AppState>,
    input: PublishHubInput,
) -> CmdResult<HubScriptSummary> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.hub_publish(&store, input).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_delete(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client.hub_delete(&store, &id).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_import(
    state: State<'_, AppState>,
    id: String,
    auto_update: Option<bool>,
) -> CmdResult<ScriptRecord> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client
            .hub_import(&store, &id, auto_update.unwrap_or(true))
            .map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_sync_check(
    state: State<'_, AppState>,
    allow_auto_apply: Option<bool>,
) -> CmdResult<HubSyncReport> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client
            .hub_sync_check(&store, allow_auto_apply.unwrap_or(true))
            .map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn hub_apply_update(
    state: State<'_, AppState>,
    local_script_id: String,
) -> CmdResult<ScriptRecord> {
    let store = state.store.clone();
    blocking(move || {
        let client = cloud_client()?;
        client
            .hub_apply_update(&store, &local_script_id)
            .map_err(err)
    })
    .await
}

#[tauri::command]
pub fn script_set_origin(
    state: State<'_, AppState>,
    id: String,
    auto_update: Option<bool>,
    ignored_version: Option<Option<u32>>,
) -> CmdResult<ScriptSummary> {
    state
        .store
        .update_script_origin(&id, auto_update, ignored_version)
        .map_err(err)
}

#[tauri::command]
pub async fn send_test_system_notification(app: AppHandle) -> CmdResult<()> {
    blocking(move || {
        send_system_notification(
            &app,
            "LiverGuard · 测试通知",
            "系统通知已就绪，脚本运行完成或失败时会在此提示。",
            true,
        )
    })
    .await
}

/// Consume the latest pending deep-link URL received on cold start or while running.
#[tauri::command]
pub fn take_pending_deep_link(state: State<'_, AppState>) -> Option<String> {
    state.take_pending_deep_link()
}

/// Open a path on the configured online web portal (e.g. `/hub` or `/me`) in the system browser.
#[tauri::command]
pub async fn open_web_page(path: String) -> CmdResult<()> {
    blocking(move || {
        let base_url = effective_web_base_url();
        if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
            return Err(format!("在线 Web 地址无效：{base_url}"));
        }
        let trimmed = path.trim();
        let safe_path = if trimmed.starts_with('/') && !trimmed.starts_with("//") {
            trimmed
        } else {
            "/"
        };
        let url = format!("{base_url}{safe_path}");
        platform::open_external_url(&url)
    })
    .await
}

/// Cleanly stop any live preview and active script run, then terminate the process.
#[tauri::command]
pub async fn quit_app(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    state.mark_exiting();
    state.stop_live();
    let _ = state.request_stop_all("quit");
    let runs = state.runs.clone();
    let run_threads = state.run_threads.clone();
    blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !runs.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        if runs.lock().unwrap().is_empty() {
            let handles: Vec<JoinHandle<()>> = run_threads
                .lock()
                .unwrap()
                .drain()
                .map(|(_, h)| h)
                .collect();
            for handle in handles {
                let _ = handle.join();
            }
        }
        Ok(())
    })
    .await?;
    app.exit(0);
    Ok(())
}

fn send_system_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
    request_if_needed: bool,
) -> CmdResult<()> {
    platform::send_system_notification(app, title, body, request_if_needed)
}

fn format_elapsed(ms: u64) -> String {
    let secs = ms / 1000;
    if secs < 1 {
        "<1 秒".to_string()
    } else if secs < 60 {
        format!("{secs} 秒")
    } else if secs < 3600 {
        let mins = secs / 60;
        let rem = secs % 60;
        if rem == 0 {
            format!("{mins} 分")
        } else {
            format!("{mins} 分 {rem} 秒")
        }
    } else {
        let hours = secs / 3600;
        let mins = (secs % 3600) / 60;
        if mins == 0 {
            format!("{hours} 小时")
        } else {
            format!("{hours} 小时 {mins} 分")
        }
    }
}

fn format_run_notification(
    script: &str,
    rounds: u32,
    current_round: u32,
    result: &RunResult,
    surface: Option<&str>,
) -> Option<(String, String)> {
    let subject = match surface.filter(|s| !s.trim().is_empty()) {
        Some(label) => format!("「{script}」（{label}）"),
        None => format!("「{script}」"),
    };
    match result.state {
        RunState::Stopped => None,
        RunState::Done => {
            let elapsed = format_elapsed(result.ended_at.saturating_sub(result.started_at));
            let body = if rounds > 1 {
                format!(
                    "{subject}已完成（共 {rounds} 轮，{} 步，用时 {elapsed}）",
                    result.step_count
                )
            } else {
                format!(
                    "{subject}已完成（共 {} 步，用时 {elapsed}）",
                    result.step_count
                )
            };
            Some(("LiverGuard · 运行完成".to_string(), body))
        }
        RunState::Failed => {
            let reason = result
                .error_msg
                .as_deref()
                .filter(|m| !m.trim().is_empty())
                .or(result.error_code.as_deref())
                .unwrap_or("未知错误");
            let body = if rounds > 1 && current_round > 0 {
                format!("{subject}第 {current_round}/{rounds} 轮中止：{reason}")
            } else {
                format!("{subject}中止：{reason}")
            };
            Some(("LiverGuard · 运行失败".to_string(), body))
        }
    }
}

// ----------------------------------------------------------------- platform

#[tauri::command]
pub async fn list_windows() -> CmdResult<Vec<WindowRow>> {
    blocking(|| Ok(platform::list_windows())).await
}

#[tauri::command]
pub fn permissions() -> PermissionInfo {
    platform::permissions()
}

#[tauri::command]
pub async fn request_permissions() -> CmdResult<PermissionInfo> {
    blocking(|| Ok(platform::request_permissions())).await
}

#[tauri::command]
pub fn open_permission_settings(kind: String) {
    platform::open_permission_settings(&kind);
}

// --------------------------------------------------------------------- live

#[tauri::command]
pub async fn live_start(
    state: State<'_, AppState>,
    surface: Surface,
    on_frame: Channel<InvokeResponseBody>,
) -> CmdResult<()> {
    state.stop_live();
    *state.surface.lock().unwrap() = surface;

    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let thread = std::thread::Builder::new()
        .name("liverguard-live".into())
        .spawn(move || live_loop(surface, flag, on_frame))
        .map_err(err)?;
    *state.live.lock().unwrap() = Some(LiveHandle { stop, thread });
    Ok(())
}

fn live_loop(surface: Surface, stop: Arc<AtomicBool>, channel: Channel<InvokeResponseBody>) {
    let mut driver = platform::make_driver(surface);
    let mut seq = 0u64;
    let report = |message: String| {
        let _ = channel.send(InvokeResponseBody::Json(
            json!({ "kind": "error", "message": message }).to_string(),
        ));
    };

    while !stop.load(Ordering::Relaxed) {
        let started = std::time::Instant::now();
        match driver.capture() {
            Ok(frame) => match frame.to_jpeg(LIVE_JPEG_QUALITY, LIVE_MAX_WIDTH) {
                Ok(jpeg) => {
                    seq += 1;
                    if channel
                        .send(InvokeResponseBody::Raw(packet(seq, &frame.bounds, &jpeg)))
                        .is_err()
                    {
                        return;
                    }
                }
                Err(error) => return report(error.to_string()),
            },
            Err(DriverError::SurfaceChanged) => {}
            Err(error) => return report(error.to_string()),
        }
        if let Some(rest) = LIVE_INTERVAL.checked_sub(started.elapsed()) {
            std::thread::sleep(rest);
        }
    }
}

#[tauri::command]
pub async fn live_stop(state: State<'_, AppState>) -> CmdResult<()> {
    state.stop_live();
    Ok(())
}

// ---------------------------------------------------------------- snapshot

/// Captures one full-resolution frame, pins it, and returns it as PNG.
#[tauri::command]
pub async fn snapshot(state: State<'_, AppState>) -> CmdResult<Response> {
    let surface = *state.surface.lock().unwrap();
    let seq = state.next_seq();
    let (png, bounds, image) = blocking(move || {
        let mut driver = platform::make_driver(surface);
        let frame = capture_retrying(&mut *driver).map_err(err)?;
        let png = frame.to_png().map_err(err)?;
        Ok((png, frame.bounds, frame.image.try_clone().map_err(err)?))
    })
    .await?;
    let reply = packet(seq, &bounds, &png);
    *state.pinned.lock().unwrap() = Some(Pinned {
        seq,
        image,
        bounds,
        external: false,
    });
    Ok(Response::new(reply))
}

/// Pins a user-supplied screenshot in place of a capture. The request body is
/// the raw file; the reply has the same layout as `snapshot`.
#[tauri::command]
pub async fn load_image(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<Response> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要图片的原始字节".to_string());
    };
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!("图片超过 {} MB", MAX_IMAGE_BYTES / 1024 / 1024));
    }
    let bytes = bytes.clone();
    state.stop_live();
    let seq = state.next_seq();
    let (png, bounds, image) = blocking(move || {
        let (image, bounds) = author::decode_image(&bytes).map_err(err)?;
        let png = Frame::new(image.try_clone().map_err(err)?, bounds)
            .to_png()
            .map_err(err)?;
        Ok((png, bounds, image))
    })
    .await?;
    let reply = packet(seq, &bounds, &png);
    *state.pinned.lock().unwrap() = Some(Pinned {
        seq,
        image,
        bounds,
        external: true,
    });
    Ok(Response::new(reply))
}

fn pinned_frame(state: &AppState, seq: u64) -> CmdResult<(Mat, Bounds, bool)> {
    let guard = state.pinned.lock().unwrap();
    match guard.as_ref() {
        Some(pinned) if pinned.seq == seq => Ok((
            pinned.image.try_clone().map_err(err)?,
            pinned.bounds,
            pinned.external,
        )),
        _ => Err("画面已过期，请重新冻结后再操作".to_string()),
    }
}

#[tauri::command]
pub async fn detect_candidates(
    state: State<'_, AppState>,
    seq: u64,
    x: f64,
    y: f64,
) -> CmdResult<Vec<Rect>> {
    let (image, bounds, external) = pinned_frame(&state, seq)?;
    let surface = *state.surface.lock().unwrap();
    blocking(move || {
        // The native accessibility box is a bonus, never a requirement; an uploaded image has no screen to ask.
        let ax_box = if external {
            None
        } else {
            let (gx, gy) = platform::pixel_to_global(&bounds, x, y);
            platform::make_driver(surface)
                .ax_at(gx, gy)
                .ok()
                .flatten()
                .map(|r| PixelBox {
                    x: (r.x - bounds.x) * bounds.scale,
                    y: (r.y - bounds.y) * bounds.scale,
                    w: r.w * bounds.scale,
                    h: r.h * bounds.scale,
                })
        };
        let options = DetectOptions {
            scale: bounds.scale,
            ax_box,
            ..DetectOptions::default()
        };
        let found = detect(&image, (x, y), &options).map_err(err)?;
        Ok(found
            .into_iter()
            .map(|c| Rect::new(c.x, c.y, c.w, c.h))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn create_template(
    state: State<'_, AppState>,
    seq: u64,
    rect: Rect,
) -> CmdResult<Target> {
    let (image, bounds, _) = pinned_frame(&state, seq)?;
    let store = state.store.clone();
    blocking(move || {
        let frame = Frame::new(image, bounds);
        let area = (
            rect.x.round() as i32,
            rect.y.round() as i32,
            rect.w.round() as i32,
            rect.h.round() as i32,
        );
        let created = author::create_template(&frame, area).map_err(err)?;
        store
            .put_asset_verified(&created.target.asset, &created.png)
            .map_err(err)?;
        Ok(Target::Template(created.target))
    })
    .await
}

/// Cut a smaller template out of an existing template target's image. `rect` is in pixels of
/// that image. Returns the target with the new asset; the old asset stays in the store, so
/// undoing in the editor still finds it.
#[tauri::command]
pub async fn refine_template(
    state: State<'_, AppState>,
    target: Target,
    rect: Rect,
) -> CmdResult<Target> {
    let Target::Template(source) = target else {
        return Err("只有模板目标可以框选图片".to_string());
    };
    let store = state.store.clone();
    blocking(move || {
        let png = store.read_asset(&source.asset).map_err(err)?;
        let area = (
            rect.x.round() as i32,
            rect.y.round() as i32,
            rect.w.round() as i32,
            rect.h.round() as i32,
        );
        let created = author::refine_template(&source, &png, area).map_err(err)?;
        store
            .put_asset_verified(&created.target.asset, &created.png)
            .map_err(err)?;
        Ok(Target::Template(created.target))
    })
    .await
}

#[tauri::command]
pub fn asset_png(state: State<'_, AppState>, sha: String) -> CmdResult<Response> {
    state.store.read_asset(&sha).map(Response::new).map_err(err)
}

// --------------------------------------------------------------------- runs

#[tauri::command]
pub async fn probe(
    state: State<'_, AppState>,
    ir: IrDoc,
    surface: Surface,
) -> CmdResult<Vec<ProbeRow>> {
    let store = state.store.clone();
    blocking(move || {
        let mut driver = platform::make_driver(surface);
        liverguard_engine::probe(&ir, &mut *driver, AssetStore::with_dir(store.assets_dir()))
    })
    .await
}

#[tauri::command]
pub async fn run_start(
    app: AppHandle,
    state: State<'_, AppState>,
    ir: IrDoc,
    surface: Surface,
    repeat: u32,
    surface_label: Option<String>,
    hide_on_run: Option<bool>,
    send_webhook: Option<bool>,
    on_message: Channel<Value>,
) -> CmdResult<String> {
    state.stop_live();
    {
        let mut threads = state.run_threads.lock().unwrap();
        let finished: Vec<String> = threads
            .iter()
            .filter_map(|(k, h)| h.is_finished().then(|| k.clone()))
            .collect();
        for key in finished {
            if let Some(handle) = threads.remove(&key) {
                let _ = handle.join();
            }
        }
    }
    let run_id = uuid::Uuid::new_v4().simple().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    let total_rounds = repeat.max(1);
    let round = Arc::new(AtomicU32::new(1));
    let resolved_label = surface_label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| surface.fallback_label());
    {
        let mut runs = state.runs.lock().unwrap();
        if runs.values().any(|r| r.surface == surface) {
            return Err(format!("「{resolved_label}」已有脚本正在运行"));
        }
        runs.insert(
            run_id.clone(),
            ActiveRun {
                stop: stop.clone(),
                channel: on_message.clone(),
                script_name: ir.meta.name.clone(),
                surface,
                round: round.clone(),
                total_rounds,
            },
        );
    }

    let app_config = state
        .store
        .load_settings()
        .map(|s| s.app)
        .unwrap_or_default();
    let should_hide = hide_on_run.unwrap_or(app_config.hide_on_run);
    let allow_webhook = send_webhook.unwrap_or(true);
    if should_hide {
        tray::hide_main_window(&app);
    }
    state.sync_tray(&app);

    let store = state.store.clone();
    let id = run_id.clone();
    let runs_for_thread = state.runs.clone();
    let arbitrator = state.input_arbitrator.clone();
    let app_for_thread = app.clone();
    let label_for_thread = resolved_label.clone();
    let handle = std::thread::Builder::new()
        .name(format!("liverguard-run-{}", &run_id[..6]))
        .spawn(move || {
            if should_hide {
                // Give the compositor a brief moment to remove the window before the first capture.
                for _ in 0..6 {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            let _keep_awake = app_config
                .prevent_sleep
                .then(|| platform::keep_awake(&format!("LiverGuard running {}", ir.meta.name)));
            let outcome = execute(
                &app_for_thread,
                &runs_for_thread,
                arbitrator,
                &store,
                &ir,
                surface,
                &label_for_thread,
                round,
                total_rounds,
                allow_webhook,
                &id,
                stop,
                &on_message,
            );
            let _ = on_message.send(outcome.done_message);
            let next_status = {
                let mut guard = runs_for_thread.lock().unwrap();
                guard.remove(&id);
                AppState::compute_tray_status(&guard)
            };
            tray::set_run_status(&app_for_thread, next_status);
            if app_config.system_notify {
                if let Some((title, body)) = outcome.notification {
                    let _ = send_system_notification(&app_for_thread, &title, &body, false);
                }
            }
        })
        .map_err(|e| {
            state.runs.lock().unwrap().remove(&run_id);
            state.sync_tray(&app);
            err(e)
        })?;
    state
        .run_threads
        .lock()
        .unwrap()
        .insert(run_id.clone(), handle);
    Ok(run_id)
}

struct ExecuteOutcome {
    done_message: Value,
    notification: Option<(String, String)>,
}

#[allow(clippy::too_many_arguments)]
fn execute(
    app: &AppHandle,
    runs: &Arc<Mutex<HashMap<String, ActiveRun>>>,
    arbitrator: InputArbitrator,
    store: &LocalStore,
    ir: &IrDoc,
    surface: Surface,
    surface_label: &str,
    current_round: Arc<AtomicU32>,
    repeat: u32,
    allow_webhook: bool,
    run_id: &str,
    stop: Arc<AtomicBool>,
    channel: &Channel<Value>,
) -> ExecuteOutcome {
    let raw_driver = platform::make_driver(surface);
    let state_channel = channel.clone();
    let input_sink: InputStateSink = Arc::new(move |state| {
        let _ = state_channel.send(json!({ "kind": "input_state", "state": state }));
    });
    let mut driver = ArbitratedDriver::new(raw_driver, arbitrator, stop.clone(), Some(input_sink));
    let events = channel.clone();
    let app_for_sink = app.clone();
    let runs_for_sink = runs.clone();
    let round_tracker = current_round.clone();
    let sink: EventSink = Arc::new(move |event| {
        if let RunEvent::Log {
            event: name,
            payload,
            ..
        } = event
        {
            if name == "round_start" {
                let round = payload.get("round").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                round_tracker.store(round, Ordering::Relaxed);
                let status = {
                    let guard = runs_for_sink.lock().unwrap();
                    AppState::compute_tray_status(&guard)
                };
                tray::set_run_status(&app_for_sink, status);
            }
        }
        if let Ok(value) = serde_json::to_value(event) {
            let _ = events.send(value);
        }
    });

    // A settings file that cannot be read must not silently turn alerts off.
    let alert = if allow_webhook {
        match store.load_settings() {
            Ok(settings) => Some(settings.notify).filter(|n| n.is_enabled()),
            Err(error) => {
                sink(&RunEvent::Log {
                    level: "warn".into(),
                    event: "alert_unavailable".into(),
                    payload: json!({ "message": format!("读取通知设置失败，本次运行不会发送失败通知：{error}") }),
                });
                None
            }
        }
    } else {
        None
    };

    let failed = |message: String| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let result = RunResult {
            state: RunState::Failed,
            step_count: 0,
            error_code: Some("prepare".into()),
            error_msg: Some(message),
            error_node: None,
            started_at: now,
            ended_at: now,
        };
        let notification =
            format_run_notification(&ir.meta.name, repeat, 1, &result, Some(surface_label));
        ExecuteOutcome {
            done_message: json!({ "kind": "done", "runId": run_id, "result": result.to_json() }),
            notification,
        }
    };

    let assets = AssetStore::with_dir(store.assets_dir());
    match liverguard_engine::run_local(
        ir,
        &mut driver,
        assets,
        run_id,
        stop,
        liverguard_engine::RunOptions {
            sink: Some(sink),
            rounds: repeat,
            alert,
            surface_label: Some(surface_label.to_string()),
        },
    ) {
        Err(message) => failed(message),
        Ok((result, reporter)) => {
            let mut record = result.to_json();
            record["summary"] = reporter.summary();
            record["script"] = Value::String(ir.meta.name.clone());
            record["surface"] = Value::String(surface_label.to_string());
            let saved = store
                .save_run(record, &reporter.jsonl())
                .unwrap_or_else(|_| run_id.to_string());
            let notification = format_run_notification(
                &ir.meta.name,
                repeat,
                current_round.load(Ordering::Relaxed),
                &result,
                Some(surface_label),
            );
            ExecuteOutcome {
                done_message: json!({ "kind": "done", "runId": saved, "result": result.to_json() }),
                notification,
            }
        }
    }
}

#[tauri::command]
pub fn run_stop(app: AppHandle, state: State<'_, AppState>, run_id: Option<String>) {
    match run_id {
        Some(id) => {
            if state.request_stop_one(&id, "ui") {
                state.sync_tray(&app);
            }
        }
        None => {
            if state.request_stop_all("ui") > 0 {
                state.sync_tray(&app);
            }
        }
    }
}

#[tauri::command]
pub fn list_runs(state: State<'_, AppState>) -> CmdResult<Vec<Value>> {
    state.store.list_runs().map_err(err)
}

#[tauri::command]
pub fn get_run(state: State<'_, AppState>, id: String) -> CmdResult<Value> {
    state.store.get_run(&id).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::{export_file_name, format_elapsed, format_run_notification};
    use liverguard_engine::{RunResult, RunState};

    #[test]
    fn export_file_names_are_safe_on_both_platforms() {
        assert_eq!(export_file_name("契灵"), "契灵.liverguard.json");
        assert_eq!(
            export_file_name(r#"a/b\c:d*e?f"g<h>i|j"#),
            "a_b_c_d_e_f_g_h_i_j.liverguard.json"
        );
        assert_eq!(export_file_name("  ..  "), "script.liverguard.json");
        assert_eq!(export_file_name(""), "script.liverguard.json");
    }

    #[test]
    fn run_notification_formats_done_failed_and_skips_stopped() {
        let done = RunResult {
            state: RunState::Done,
            step_count: 18,
            error_code: None,
            error_msg: None,
            error_node: None,
            started_at: 1000,
            ended_at: 66_000,
        };
        let (title, body) = format_run_notification("契灵", 1, 1, &done, None).unwrap();
        assert_eq!(title, "LiverGuard · 运行完成");
        assert_eq!(body, "「契灵」已完成（共 18 步，用时 1 分 5 秒）");

        let (_, multi_body) =
            format_run_notification("契灵", 5, 5, &done, Some("Game #1024")).unwrap();
        assert!(multi_body.contains("共 5 轮"));
        assert!(multi_body.contains("（Game #1024）"));

        let failed = RunResult {
            state: RunState::Failed,
            step_count: 7,
            error_code: Some("not_found".into()),
            error_msg: Some("找不到目标 start".into()),
            error_node: Some("n2".into()),
            started_at: 1000,
            ended_at: 4000,
        };
        let (title, body) = format_run_notification("契灵", 10, 3, &failed, None).unwrap();
        assert_eq!(title, "LiverGuard · 运行失败");
        assert_eq!(body, "「契灵」第 3/10 轮中止：找不到目标 start");

        let stopped = RunResult {
            state: RunState::Stopped,
            ..done
        };
        assert!(format_run_notification("契灵", 1, 1, &stopped, None).is_none());

        assert_eq!(format_elapsed(300), "<1 秒");
        assert_eq!(format_elapsed(12_500), "12 秒");
        assert_eq!(format_elapsed(120_000), "2 分");
        assert_eq!(format_elapsed(3_660_000), "1 小时 1 分");
    }
}
