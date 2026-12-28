//! LiverGuard desktop: a thin Tauri shell over the shared Rust core.

mod commands;
mod platform;
mod tray;

use commands::*;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

/// Frontend signal emitted whenever a new `liverguard://` deep link arrives.
pub const DEEP_LINK_EVENT: &str = "app-deep-link";

/// Return a normalized `liverguard://import/<code>` URL when `raw` is a supported
/// import deep link, or `None` for unrelated URLs.
fn extract_import_deep_link(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let prefix = "liverguard://import/";
    if trimmed.len() <= prefix.len() || !trimmed[..prefix.len()].eq_ignore_ascii_case(prefix) {
        return None;
    }
    let code = liverguard_cloud::parse_share_code(trimmed).ok()?;
    Some(format!("liverguard://import/{code}"))
}

fn handle_deep_links<I, S>(app: &AppHandle, urls: I)
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    tray::show_main_window(app);
    if let Some(link) = urls
        .into_iter()
        .find_map(|u| extract_import_deep_link(u.as_ref()))
    {
        app.state::<AppState>().set_pending_deep_link(link);
        let _ = app.emit(DEEP_LINK_EVENT, ());
    }
}

pub fn run() {
    platform::prepare_process();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // In-app updates: the web app calls these plugins directly (src/api/tauri.ts).
        // The updater verifies every package against `plugins.updater.pubkey`.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::new())
        .setup(|app| {
            tray::init(app)?;
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                handle_deep_links(app.handle(), urls.into_iter().map(|u| u.to_string()));
            }
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                let urls: Vec<String> = event.urls().into_iter().map(|u| u.to_string()).collect();
                handle_deep_links(&handle, urls);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let state = app.state::<AppState>();
                if state.is_exiting() {
                    return;
                }
                api.prevent_close();
                if state.close_to_tray() {
                    tray::hide_main_window(app);
                } else {
                    tray::request_quit(app);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_scripts,
            get_script,
            create_script,
            save_script,
            rename_script,
            duplicate_script,
            export_script,
            import_script,
            get_notify_config,
            save_notify_config,
            send_test_notification,
            get_app_config,
            save_app_config,
            auth_get_user,
            auth_refresh_me,
            auth_start_login,
            auth_poll_login,
            auth_logout,
            share_create,
            share_preview,
            share_import,
            share_list_mine,
            share_delete,
            hub_list,
            hub_detail,
            hub_list_mine,
            hub_publish,
            hub_delete,
            hub_import,
            hub_sync_check,
            hub_apply_update,
            script_set_origin,
            send_test_system_notification,
            take_pending_deep_link,
            quit_app,
            delete_script,
            validate_ir,
            list_windows,
            permissions,
            request_permissions,
            open_permission_settings,
            live_start,
            live_stop,
            snapshot,
            load_image,
            detect_candidates,
            create_template,
            refine_template,
            asset_png,
            run_start,
            run_stop,
            probe,
            list_runs,
            get_run,
        ])
        .build(tauri::generate_context!())
        .expect("error while running LiverGuard");

    app.run(|app, event| {
        if platform::is_reopen_without_windows(&event) {
            tray::show_main_window(app);
            return;
        }
        if let RunEvent::ExitRequested { api, code, .. } = event {
            let state = app.state::<AppState>();
            if code.is_none() && !state.is_exiting() {
                api.prevent_exit();
                tray::request_quit(app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_valid_import_deep_links() {
        assert_eq!(
            extract_import_deep_link("liverguard://import/btakhjhz"),
            Some("liverguard://import/BTAKHJHZ".to_string())
        );
        assert_eq!(
            extract_import_deep_link("LIVERGUARD://IMPORT/LG-BTAKHJHZ?from=web"),
            Some("liverguard://import/BTAKHJHZ".to_string())
        );
        assert_eq!(
            extract_import_deep_link("LiverGuard://Import/BTAKHJHZ/"),
            Some("liverguard://import/BTAKHJHZ".to_string())
        );
    }

    #[test]
    fn ignores_unrelated_or_malformed_deep_links() {
        assert_eq!(extract_import_deep_link("liverguard://open"), None);
        assert_eq!(extract_import_deep_link("liverguard://import/bad"), None);
        assert_eq!(
            extract_import_deep_link("https://example.com/s/BTAKHJHZ"),
            None
        );
    }
}
