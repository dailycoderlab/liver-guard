//! LiverGuard desktop: a thin Tauri shell over the shared Rust core.

mod commands;
mod platform;
mod tray;

use commands::*;
use tauri::{Manager, RunEvent, WindowEvent};

pub fn run() {
    platform::prepare_process();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // In-app updates: the web app calls these plugins directly (src/api/tauri.ts).
        // The updater verifies every package against `plugins.updater.pubkey`.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::new())
        .setup(|app| {
            tray::init(app)?;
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
            send_test_system_notification,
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
