#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs_engine;

use fs_engine::{
    DiscoveredWorkspace, FsEngine, GitStatusInfo, OpenWorkspaceResponse, WriteFileResponse,
};
use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[tauri::command]
fn arch_default_workspace_dir() -> Option<String> {
    FsEngine::find_default_workspace_dir()
}

#[tauri::command]
fn arch_discover_workspaces(root_dir: String) -> Vec<DiscoveredWorkspace> {
    FsEngine::discover_workspaces(&root_dir)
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BundledMcpInfo {
    script_path: Option<String>,
    exists: bool,
    source: String, // "installed" | "resource" | "dev" | "missing"
    node_version: Option<String>,
}

fn detect_node_version() -> Option<String> {
    let mut cmd = Command::new("node");
    cmd.arg("--version");
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if ver.is_empty() {
        None
    } else {
        Some(ver)
    }
}

#[tauri::command]
fn arch_get_bundled_mcp_info(app: AppHandle) -> BundledMcpInfo {
    let node_version = detect_node_version();

    // 1. 优先检查安装目录同级 mcp/arch-mcp-server.mjs（现代安装包落盘位置）
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let installed_candidate = exe_dir.join("mcp").join("arch-mcp-server.mjs");
            if installed_candidate.is_file() {
                return BundledMcpInfo {
                    script_path: Some(installed_candidate.to_string_lossy().to_string()),
                    exists: true,
                    source: "installed".to_string(),
                    node_version,
                };
            }
        }
    }

    // 2. 检查 Tauri bundle.resources 目录（MSI / macOS .app / Linux .deb/.AppImage）
    if let Ok(res_dir) = app.path().resource_dir() {
        let resource_candidates = [
            res_dir.join("mcp").join("arch-mcp-server.mjs"),
            res_dir.join("arch-mcp-server.mjs"),
        ];
        for candidate in resource_candidates {
            if candidate.is_file() {
                return BundledMcpInfo {
                    script_path: Some(candidate.to_string_lossy().to_string()),
                    exists: true,
                    source: "resource".to_string(),
                    node_version,
                };
            }
        }
    }

    // 3. 开发态兜底：检查工作目录或父目录 dist-mcp/arch-mcp-server.mjs
    if let Ok(cwd) = std::env::current_dir() {
        let dev_candidates: Vec<PathBuf> = [
            Some(cwd.join("dist-mcp").join("arch-mcp-server.mjs")),
            cwd.parent().map(|p| p.join("dist-mcp").join("arch-mcp-server.mjs")),
        ]
        .into_iter()
        .flatten()
        .collect();

        for candidate in dev_candidates {
            if candidate.is_file() {
                return BundledMcpInfo {
                    script_path: Some(candidate.to_string_lossy().to_string()),
                    exists: true,
                    source: "dev".to_string(),
                    node_version,
                };
            }
        }
    }

    BundledMcpInfo {
        script_path: None,
        exists: false,
        source: "missing".to_string(),
        node_version,
    }
}

#[tauri::command]
fn arch_show_main_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn arch_open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return Err("仅允许打开 https:// 安全链接".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
}

#[tauri::command]
async fn arch_download_and_run_installer(
    app: AppHandle,
    download_url: String,
    file_name: String,
) -> Result<(), String> {
    let url = download_url.trim().to_string();
    if !url.starts_with("https://github.com/clover-us/arch-workbench/")
        && !url.starts_with("https://objects.githubusercontent.com/")
    {
        return Err("更新下载链接不受信任，已拦截".to_string());
    }

    let safe_name: String = file_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
        .collect();
    let final_name = if safe_name.trim().is_empty() {
        "Arch Workbench-update-setup.exe".to_string()
    } else {
        safe_name
    };

    #[cfg(target_os = "windows")]
    {
        let target_path = std::env::temp_dir().join(&final_name);
        let target_str = target_path.to_string_lossy().to_string();
        let url_esc = url.replace('\'', "''");
        let dst_esc = target_str.replace('\'', "''");

        tauri::async_runtime::spawn_blocking(move || {
            let script = format!(
                "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                 $ProgressPreference = 'SilentlyContinue'; \
                 Invoke-WebRequest -Uri '{url_esc}' -OutFile '{dst_esc}' -UseBasicParsing"
            );
            let output = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    &script,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("下载更新失败: {e}"))?;

            if !output.status.success() || !target_path.exists() {
                // 兜底：使用 Windows 内置 curl.exe 重试下载（规避部分环境 PowerShell 代理/TLS 异常）
                let curl_out = Command::new("curl.exe")
                    .args(["-fsSL", "--retry", "2", "-o", &target_str, &url])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
                let curl_ok = curl_out
                    .as_ref()
                    .map(|o| o.status.success())
                    .unwrap_or(false);
                if !curl_ok || !target_path.exists() {
                    let ps_err = String::from_utf8_lossy(&output.stderr);
                    let curl_err = curl_out
                        .map(|o| String::from_utf8_lossy(&o.stderr).to_string())
                        .unwrap_or_default();
                    return Err(format!(
                        "下载更新失败：{} {}",
                        ps_err.trim(),
                        curl_err.trim()
                    ));
                }
            }

            Command::new(&target_path)
                .spawn()
                .map_err(|e| format!("启动更新安装程序失败: {e}"))?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| format!("更新任务异常: {e}"))??;

        app.exit(0);
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, final_name);
        arch_open_external_url(url)
    }
}

fn main() {
    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    builder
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
            arch_discover_workspaces,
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
            arch_get_bundled_mcp_info,
            arch_open_external_url,
            arch_download_and_run_installer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Arch Workbench Tauri application");
}
