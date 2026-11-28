#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs_engine;

use fs_engine::{FsEngine, GitStatusInfo, OpenWorkspaceResponse, WriteFileResponse};
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
fn arch_default_workspace_dir() -> Option<String> {
    FsEngine::find_default_workspace_dir()
}

#[tauri::command]
async fn arch_pick_directory() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择代码仓库或 .arch 工作区目录")
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
fn arch_init_workspace(
    app: AppHandle,
    engine: State<'_, FsEngine>,
    root_dir: String,
    name: Option<String>,
) -> Result<OpenWorkspaceResponse, String> {
    let app_clone = app.clone();
    engine.init_workspace(&root_dir, name.as_deref(), move |event| {
        let _ = app_clone.emit("workspace:external-change", event);
    })
}

#[tauri::command]
fn arch_open_workspace(
    app: AppHandle,
    engine: State<'_, FsEngine>,
    root_dir: String,
) -> Result<OpenWorkspaceResponse, String> {
    let app_clone = app.clone();
    engine.open_workspace(&root_dir, move |event| {
        let _ = app_clone.emit("workspace:external-change", event);
    })
}

#[tauri::command]
fn arch_list_files(engine: State<'_, FsEngine>) -> Result<Vec<String>, String> {
    engine.list_files()
}

#[tauri::command]
fn arch_read_file(engine: State<'_, FsEngine>, path: String) -> Result<Option<String>, String> {
    engine.read_file(&path)
}

#[tauri::command]
fn arch_write_file_atomic(
    engine: State<'_, FsEngine>,
    path: String,
    content: String,
) -> Result<WriteFileResponse, String> {
    engine.write_file_atomic(&path, &content)
}

#[tauri::command]
fn arch_delete_file(engine: State<'_, FsEngine>, path: String) -> Result<(), String> {
    engine.delete_file(&path)
}

#[tauri::command]
fn arch_git_status(engine: State<'_, FsEngine>) -> GitStatusInfo {
    engine.get_git_status()
}

#[tauri::command]
fn arch_git_baseline(
    engine: State<'_, FsEngine>,
    path: String,
) -> Result<Option<String>, String> {
    engine.get_git_baseline(&path)
}

#[tauri::command]
fn arch_show_main_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .manage(FsEngine::new())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                    let _ = window.set_icon(icon);
                }
                let _ = window.center();

                // 兜底显现：若前端首帧信号异常延迟，800ms 后自动显现窗口防隐身卡死
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(800));
                    if let Some(win) = app_handle.get_webview_window("main") {
                        if !win.is_visible().unwrap_or(true) {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            arch_default_workspace_dir,
            arch_pick_directory,
            arch_init_workspace,
            arch_open_workspace,
            arch_list_files,
            arch_read_file,
            arch_write_file_atomic,
            arch_delete_file,
            arch_git_status,
            arch_git_baseline,
            arch_show_main_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Arch Workbench Tauri application");
}
