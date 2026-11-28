#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const APP_DISPLAY_NAME: &str = "Arch Workbench";
const APP_EXE_NAME: &str = "Arch Workbench.exe";
const UNINSTALLER_EXE_NAME: &str = "Uninstall Arch Workbench.exe";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const PAYLOAD_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/app_payload.gz"));
const MCP_PAYLOAD_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mcp_payload.gz"));
const CLI_PAYLOAD_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/cli_payload.gz"));
const MCP_DIR_NAME: &str = "mcp";
const MCP_SCRIPT_NAME: &str = "arch-mcp-server.mjs";
const CLI_DIR_NAME: &str = "cli";
const CLI_SCRIPT_NAME: &str = "arch-cli.mjs";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallerBootstrap {
    mode: String, // "install" | "uninstall"
    version: String,
    default_install_dir: String,
    existing_install_dir: Option<String>,
    payload_size_mb: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallOptions {
    install_dir: String,
    create_desktop_shortcut: bool,
    create_start_menu_shortcut: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    percent: u8,
    stage: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallResult {
    install_dir: String,
    exe_path: String,
}

fn default_install_dir() -> PathBuf {
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        if !local_app_data.trim().is_empty() {
            return PathBuf::from(local_app_data).join(APP_DISPLAY_NAME);
        }
    }
    env::temp_dir().join(APP_DISPLAY_NAME)
}

fn detect_is_uninstall_mode() -> bool {
    env::args().any(|a| a == "--uninstall" || a == "/uninstall")
}

fn detect_registry_install_dir() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                      $p = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Arch Workbench' -ErrorAction SilentlyContinue; \
                      if ($p -and $p.InstallLocation) { $p.InstallLocation }";
        let output = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                script,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if output.status.success() {
            let loc = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !loc.is_empty() && PathBuf::from(&loc).is_dir() {
                return Some(loc);
            }
        }
    }
    None
}

fn detect_existing_install_dir() -> Option<String> {
    if detect_is_uninstall_mode() {
        if let Ok(curr) = env::current_exe() {
            if let Some(parent) = curr.parent() {
                if parent.join(APP_EXE_NAME).exists() {
                    return Some(parent.to_string_lossy().to_string());
                }
            }
        }
    }
    if let Some(reg_dir) = detect_registry_install_dir() {
        return Some(reg_dir);
    }
    let def = default_install_dir();
    if def.join(APP_EXE_NAME).exists() {
        return Some(def.to_string_lossy().to_string());
    }
    None
}

fn emit_progress(app: &AppHandle, percent: u8, stage: &str) {
    let _ = app.emit(
        "installer:progress",
        ProgressEvent {
            percent,
            stage: stage.to_string(),
        },
    );
}

#[cfg(target_os = "windows")]
fn run_powershell_hidden(script: &str) -> Result<(), String> {
    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法调用 PowerShell: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("PowerShell 执行失败: {}", stderr.trim()));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn run_powershell_hidden(_script: &str) -> Result<(), String> {
    Ok(())
}

fn escape_ps_single_quoted(input: &str) -> String {
    input.replace('\'', "''")
}

fn create_windows_shortcut(lnk_path: &Path, target_exe: &Path, work_dir: &Path) -> Result<(), String> {
    if let Some(parent) = lnk_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建快捷方式目录失败: {e}"))?;
    }
    let lnk = escape_ps_single_quoted(&lnk_path.to_string_lossy());
    let target = escape_ps_single_quoted(&target_exe.to_string_lossy());
    let cwd = escape_ps_single_quoted(&work_dir.to_string_lossy());
    let script = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut('{lnk}'); \
         $s.TargetPath = '{target}'; \
         $s.WorkingDirectory = '{cwd}'; \
         $s.IconLocation = '{target},0'; \
         $s.Description = 'Arch Workbench - Local-First Architecture & ER IDE'; \
         $s.Save()"
    );
    run_powershell_hidden(&script)
}

#[cfg(target_os = "windows")]
fn resolve_windows_known_folder(folder_name: &str) -> Option<PathBuf> {
    let script = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Environment]::GetFolderPath('{folder_name}')"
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
        .ok()?;

    if !output.status.success() {
        return None;
    }
    let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if resolved.is_empty() {
        None
    } else {
        Some(PathBuf::from(resolved))
    }
}

#[cfg(not(target_os = "windows"))]
fn resolve_windows_known_folder(_folder_name: &str) -> Option<PathBuf> {
    None
}

fn desktop_shortcut_path() -> Option<PathBuf> {
    if let Some(real_desktop) = resolve_windows_known_folder("Desktop") {
        return Some(real_desktop.join(format!("{APP_DISPLAY_NAME}.lnk")));
    }
    env::var("USERPROFILE")
        .ok()
        .map(|u| PathBuf::from(u).join("Desktop").join(format!("{APP_DISPLAY_NAME}.lnk")))
}

fn start_menu_shortcut_path() -> Option<PathBuf> {
    if let Some(real_programs) = resolve_windows_known_folder("Programs") {
        return Some(
            real_programs
                .join(APP_DISPLAY_NAME)
                .join(format!("{APP_DISPLAY_NAME}.lnk")),
        );
    }
    env::var("APPDATA").ok().map(|a| {
        PathBuf::from(a)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join(APP_DISPLAY_NAME)
            .join(format!("{APP_DISPLAY_NAME}.lnk"))
    })
}

fn register_windows_uninstall(
    install_dir: &Path,
    exe_path: &Path,
    uninstaller_path: &Path,
    estimated_kb: u64,
) -> Result<(), String> {
    let dir_esc = escape_ps_single_quoted(&install_dir.to_string_lossy());
    let exe_esc = escape_ps_single_quoted(&exe_path.to_string_lossy());
    let uninst_esc = escape_ps_single_quoted(&uninstaller_path.to_string_lossy());
    let ver_esc = escape_ps_single_quoted(APP_VERSION);

    let script = format!(
        "$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Arch Workbench'; \
         New-Item -Path $key -Force | Out-Null; \
         Set-ItemProperty -Path $key -Name 'DisplayName' -Value 'Arch Workbench · 研构'; \
         Set-ItemProperty -Path $key -Name 'DisplayVersion' -Value '{ver_esc}'; \
         Set-ItemProperty -Path $key -Name 'Publisher' -Value 'Arch Workbench'; \
         Set-ItemProperty -Path $key -Name 'DisplayIcon' -Value '\"{exe_esc}\",0'; \
         Set-ItemProperty -Path $key -Name 'InstallLocation' -Value '{dir_esc}'; \
         Set-ItemProperty -Path $key -Name 'UninstallString' -Value '\"{uninst_esc}\" --uninstall'; \
         Set-ItemProperty -Path $key -Name 'QuietUninstallString' -Value '\"{uninst_esc}\" --uninstall'; \
         Set-ItemProperty -Path $key -Name 'NoModify' -Type DWord -Value 1; \
         Set-ItemProperty -Path $key -Name 'NoRepair' -Type DWord -Value 1; \
         Set-ItemProperty -Path $key -Name 'EstimatedSize' -Type DWord -Value {estimated_kb}"
    );
    run_powershell_hidden(&script)
}

fn remove_windows_uninstall_reg() -> Result<(), String> {
    let script = "$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Arch Workbench'; \
                  if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force }";
    run_powershell_hidden(script)
}

fn terminate_running_app() {
    #[cfg(target_os = "windows")]
    {
        for image_name in [APP_EXE_NAME, "arch-workbench-desktop.exe"] {
            let _ = Command::new("taskkill")
                .args(["/F", "/IM", image_name])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        // 给 Windows 内核与 Defender 留出短暂窗口释放可执行文件句柄
        std::thread::sleep(std::time::Duration::from_millis(350));
    }
}

fn replace_file_with_retry(tmp_path: &Path, target_path: &Path, label: &str) -> Result<(), String> {
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..10 {
        if target_path.exists() {
            let _ = fs::remove_file(target_path);
        }
        match fs::rename(tmp_path, target_path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 9 {
                    std::thread::sleep(std::time::Duration::from_millis(160));
                }
            }
        }
    }
    let err = last_err
        .map(|e| e.to_string())
        .unwrap_or_else(|| "unknown error".to_string());
    Err(format!("{label}: {err}"))
}

#[tauri::command]
fn installer_get_bootstrap() -> InstallerBootstrap {
    let raw_bytes: u64 = option_env!("ARCH_PAYLOAD_RAW_BYTES")
        .and_then(|s| s.parse().ok())
        .unwrap_or(10_000_000);
    let mcp_bytes: u64 = option_env!("ARCH_MCP_RAW_BYTES")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let mb = format!("{:.1}", ((raw_bytes + mcp_bytes) as f64) / (1024.0 * 1024.0));
    InstallerBootstrap {
        mode: if detect_is_uninstall_mode() {
            "uninstall".to_string()
        } else {
            "install".to_string()
        },
        version: APP_VERSION.to_string(),
        default_install_dir: default_install_dir().to_string_lossy().to_string(),
        existing_install_dir: detect_existing_install_dir(),
        payload_size_mb: mb,
    }
}

#[tauri::command]
async fn installer_pick_directory(current: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("选择 Arch Workbench 安装目录");
        if let Some(dir) = current {
            let p = PathBuf::from(&dir);
            if p.exists() {
                dialog = dialog.set_directory(p);
            }
        }
        dialog.pick_folder().map(|p| {
            let folder_name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if folder_name.contains("arch") {
                p.to_string_lossy().to_string()
            } else {
                p.join(APP_DISPLAY_NAME).to_string_lossy().to_string()
            }
        })
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn installer_run_install(
    app: AppHandle,
    options: InstallOptions,
) -> Result<InstallResult, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = options.install_dir.trim();
        if trimmed.is_empty() {
            return Err("安装路径不能为空".to_string());
        }
        let install_dir = PathBuf::from(trimmed);

        emit_progress(&app_clone, 10, "正在检查环境并准备安装目录…");
        terminate_running_app();
        fs::create_dir_all(&install_dir)
            .map_err(|e| format!("无法创建安装目录 {}: {e}", install_dir.display()))?;

        // 解压核心主程序到目标目录（采用临时文件 + 原子替换）
        emit_progress(&app_clone, 28, "正在解压 Arch Workbench 核心程序…");
        let target_exe = install_dir.join(APP_EXE_NAME);
        let tmp_exe = install_dir.join("Arch Workbench.exe.tmp");

        let mut decoder = GzDecoder::new(PAYLOAD_GZ);
        let mut out_file =
            File::create(&tmp_exe).map_err(|e| format!("无法写入目标程序文件: {e}"))?;
        let raw_total: u64 = option_env!("ARCH_PAYLOAD_RAW_BYTES")
            .and_then(|s| s.parse().ok())
            .unwrap_or(10_000_000)
            .max(1);

        let mut buf = [0u8; 64 * 1024];
        let mut written: u64 = 0;
        let mut last_pct: u8 = 28;
        loop {
            let n = decoder
                .read(&mut buf)
                .map_err(|e| format!("解压安装包内容失败: {e}"))?;
            if n == 0 {
                break;
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("写入磁盘失败: {e}"))?;
            written += n as u64;
            let pct = 28 + (((written.min(raw_total) * 44) / raw_total) as u8);
            if pct > last_pct {
                last_pct = pct;
                emit_progress(&app_clone, pct, "正在解压 Arch Workbench 核心程序…");
            }
        }
        out_file.sync_all().map_err(|e| format!("同步磁盘失败: {e}"))?;
        drop(out_file);

        replace_file_with_retry(&tmp_exe, &target_exe, "替换主程序文件失败")?;

        // 清理可能由旧版 NSIS 包遗留的同名目录二进制，避免目录内并存两套 exe
        let legacy_nsis_exe = install_dir.join("arch-workbench-desktop.exe");
        if legacy_nsis_exe.exists() {
            let _ = fs::remove_file(&legacy_nsis_exe);
        }

        // 释放内置本地 MCP Server 单文件到 <installDir>/mcp/arch-mcp-server.mjs
        emit_progress(&app_clone, 74, "正在安装内置本地 MCP Server…");
        let mcp_dir = install_dir.join(MCP_DIR_NAME);
        fs::create_dir_all(&mcp_dir)
            .map_err(|e| format!("创建内置 MCP 目录失败: {e}"))?;
        let target_mcp = mcp_dir.join(MCP_SCRIPT_NAME);
        let tmp_mcp = mcp_dir.join("arch-mcp-server.mjs.tmp");
        let mut mcp_decoder = GzDecoder::new(MCP_PAYLOAD_GZ);
        let mut mcp_out =
            File::create(&tmp_mcp).map_err(|e| format!("无法写入内置 MCP Server 文件: {e}"))?;
        let mcp_written = std::io::copy(&mut mcp_decoder, &mut mcp_out)
            .map_err(|e| format!("解压内置 MCP Server 失败: {e}"))?;
        mcp_out.sync_all().map_err(|e| format!("同步 MCP 文件失败: {e}"))?;
        drop(mcp_out);
        replace_file_with_retry(&tmp_mcp, &target_mcp, "替换内置 MCP Server 文件失败")?;

        // 释放内置独立 CLI 到 <installDir>/cli/arch-cli.mjs 与 arch.cmd 快捷启动脚本
        emit_progress(&app_clone, 77, "正在安装内置 Arch CLI 工具…");
        let cli_dir = install_dir.join(CLI_DIR_NAME);
        fs::create_dir_all(&cli_dir)
            .map_err(|e| format!("创建内置 CLI 目录失败: {e}"))?;
        let target_cli = cli_dir.join(CLI_SCRIPT_NAME);
        let tmp_cli = cli_dir.join("arch-cli.mjs.tmp");
        let mut cli_decoder = GzDecoder::new(CLI_PAYLOAD_GZ);
        let mut cli_out =
            File::create(&tmp_cli).map_err(|e| format!("无法写入内置 CLI 文件: {e}"))?;
        let cli_written = std::io::copy(&mut cli_decoder, &mut cli_out)
            .map_err(|e| format!("解压内置 CLI 失败: {e}"))?;
        cli_out.sync_all().map_err(|e| format!("同步 CLI 文件失败: {e}"))?;
        drop(cli_out);
        replace_file_with_retry(&tmp_cli, &target_cli, "替换内置 CLI 文件失败")?;
        let _ = fs::write(
            cli_dir.join("arch.cmd"),
            "@echo off\r\nnode \"%~dp0arch-cli.mjs\" %*\r\n",
        );

        // 复制自身为卸载程序（支持系统应用列表一键卸载）
        emit_progress(&app_clone, 82, "正在配置卸载程序与快捷方式…");
        let uninstaller_exe = install_dir.join(UNINSTALLER_EXE_NAME);
        if let Ok(curr_exe) = env::current_exe() {
            if curr_exe != uninstaller_exe {
                let _ = fs::copy(&curr_exe, &uninstaller_exe);
            }
        }

        if options.create_desktop_shortcut {
            if let Some(desktop_lnk) = desktop_shortcut_path() {
                create_windows_shortcut(&desktop_lnk, &target_exe, &install_dir)?;
            }
        }
        if options.create_start_menu_shortcut {
            if let Some(start_lnk) = start_menu_shortcut_path() {
                create_windows_shortcut(&start_lnk, &target_exe, &install_dir)?;
            }
        }

        emit_progress(&app_clone, 90, "正在注册 Windows 应用信息…");
        let estimated_kb = ((written + mcp_written + cli_written) / 1024).max(1024);
        register_windows_uninstall(&install_dir, &target_exe, &uninstaller_exe, estimated_kb)?;

        emit_progress(&app_clone, 100, "安装完成");
        Ok(InstallResult {
            install_dir: install_dir.to_string_lossy().to_string(),
            exe_path: target_exe.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| format!("安装任务异常中止: {e}"))?
}

#[tauri::command]
async fn installer_run_uninstall(app: AppHandle, install_dir: String) -> Result<(), String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = PathBuf::from(install_dir.trim());
        emit_progress(&app_clone, 25, "正在关闭运行中的 Arch Workbench…");
        terminate_running_app();

        emit_progress(&app_clone, 55, "正在清理桌面与开始菜单快捷方式…");
        if let Some(desktop_lnk) = desktop_shortcut_path() {
            let _ = fs::remove_file(desktop_lnk);
        }
        if let Some(start_lnk) = start_menu_shortcut_path() {
            let _ = fs::remove_file(&start_lnk);
            if let Some(parent) = start_lnk.parent() {
                let _ = fs::remove_dir(parent);
            }
        }

        emit_progress(&app_clone, 80, "正在移除程序文件与注册表项…");
        let main_exe = dir.join(APP_EXE_NAME);
        if main_exe.exists() {
            let _ = fs::remove_file(&main_exe);
        }
        let mcp_dir = dir.join(MCP_DIR_NAME);
        if mcp_dir.exists() {
            let _ = fs::remove_dir_all(&mcp_dir);
        }
        let cli_dir = dir.join(CLI_DIR_NAME);
        if cli_dir.exists() {
            let _ = fs::remove_dir_all(&cli_dir);
        }
        remove_windows_uninstall_reg()?;

        // 延迟清理卸载程序自身所在目录（仅删除空目录/卸载程序，绝不碰用户 .arch/ 项目目录）
        #[cfg(target_os = "windows")]
        {
            let dir_str = dir.to_string_lossy().to_string();
            let _ = Command::new("cmd")
                .args([
                    "/C",
                    &format!("ping 127.0.0.1 -n 3 > nul & rd /s /q \"{}\"", dir_str),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }

        emit_progress(&app_clone, 100, "卸载完成");
        Ok(())
    })
    .await
    .map_err(|e| format!("卸载任务异常: {e}"))?
}

#[tauri::command]
fn installer_finish(
    app: AppHandle,
    exe_path: String,
    launch_now: bool,
) -> Result<(), String> {
    let target_exe = PathBuf::from(exe_path.trim());

    if launch_now {
        if !target_exe.exists() {
            return Err(format!("未找到主程序：{}", target_exe.display()));
        }
        let mut cmd = Command::new(&target_exe);
        if let Some(parent) = target_exe.parent() {
            cmd.current_dir(parent);
        }
        cmd.spawn().map_err(|e| format!("启动主程序失败: {e}"))?;
    }

    app.exit(0);
    Ok(())
}

#[tauri::command]
fn installer_launch_and_exit(app: AppHandle, exe_path: String) -> Result<(), String> {
    let path = PathBuf::from(&exe_path);
    if !path.exists() {
        return Err(format!("未找到主程序：{}", path.display()));
    }
    let mut cmd = Command::new(&path);
    if let Some(parent) = path.parent() {
        cmd.current_dir(parent);
    }
    cmd.spawn().map_err(|e| format!("启动主程序失败: {e}"))?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn installer_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
    }
}

#[tauri::command]
fn installer_close(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn installer_start_drag(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.start_dragging();
    }
}

#[tauri::command]
fn installer_show_window(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) =
                    tauri::image::Image::from_bytes(include_bytes!("../../src-tauri/icons/icon.png"))
                {
                    let _ = window.set_icon(icon);
                }
                let _ = window.center();

                // 兜底显现：防止极端环境下首帧信号未触发导致窗口隐身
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
            installer_get_bootstrap,
            installer_pick_directory,
            installer_run_install,
            installer_run_uninstall,
            installer_finish,
            installer_launch_and_exit,
            installer_minimize,
            installer_close,
            installer_start_drag,
            installer_show_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Arch Workbench Setup");
}
