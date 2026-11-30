#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs_engine;

use fs_engine::{
    compute_sha256_hex, strip_verbatim_prefix, ArchVersionCommit, DiscoveredWorkspace, FsEngine,
    GitRefOption, GitStatusInfo, OpenWorkspaceResponse, WriteFileResponse,
};
use serde::Serialize;
#[cfg(not(target_os = "windows"))]
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static UPDATE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: *mut std::ffi::c_void,
        lp_operation: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show_cmd: i32,
    ) -> isize;
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn validate_safe_https_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") {
        return Err("仅允许打开 https:// 安全链接".to_string());
    }
    if trimmed.len() > 2048 {
        return Err("链接长度超出安全上限".to_string());
    }
    if !trimmed.is_ascii()
        || trimmed
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || matches!(b, b'"' | b'<' | b'>' | b'`' | b'\\'))
    {
        return Err("链接包含不安全字符，已拦截".to_string());
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
async fn arch_default_workspace_dir() -> Option<String> {
    tauri::async_runtime::spawn_blocking(FsEngine::find_default_workspace_dir)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn arch_discover_workspaces(root_dir: String) -> Vec<DiscoveredWorkspace> {
    tauri::async_runtime::spawn_blocking(move || FsEngine::discover_workspaces(&root_dir))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn arch_pick_directory() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择代码仓库或 .arch 工作区目录")
            .pick_folder()
            .map(|p| strip_verbatim_prefix(&p).to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn arch_init_workspace(
    app: AppHandle,
    engine: State<'_, FsEngine>,
    root_dir: String,
    name: Option<String>,
) -> Result<OpenWorkspaceResponse, String> {
    let eng = engine.inner().clone();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        eng.init_workspace(&root_dir, name.as_deref(), move |event| {
            let _ = app_clone.emit("workspace:external-change", event);
        })
    })
    .await
    .map_err(|e| format!("初始化工作区任务异常: {e}"))?
}

#[tauri::command]
async fn arch_open_workspace(
    app: AppHandle,
    engine: State<'_, FsEngine>,
    root_dir: String,
) -> Result<OpenWorkspaceResponse, String> {
    let eng = engine.inner().clone();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        eng.open_workspace(&root_dir, move |event| {
            let _ = app_clone.emit("workspace:external-change", event);
        })
    })
    .await
    .map_err(|e| format!("打开工作区任务异常: {e}"))?
}

#[tauri::command]
async fn arch_list_files(engine: State<'_, FsEngine>) -> Result<Vec<String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.list_files())
        .await
        .map_err(|e| format!("列举工作区文件任务异常: {e}"))?
}

#[tauri::command]
async fn arch_read_file(
    engine: State<'_, FsEngine>,
    path: String,
) -> Result<Option<String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.read_file(&path))
        .await
        .map_err(|e| format!("读取工作区文件任务异常: {e}"))?
}

#[tauri::command]
async fn arch_write_file_atomic(
    engine: State<'_, FsEngine>,
    path: String,
    content: String,
) -> Result<WriteFileResponse, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.write_file_atomic(&path, &content))
        .await
        .map_err(|e| format!("写入工作区文件任务异常: {e}"))?
}

#[tauri::command]
async fn arch_delete_file(engine: State<'_, FsEngine>, path: String) -> Result<(), String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.delete_file(&path))
        .await
        .map_err(|e| format!("删除工作区文件任务异常: {e}"))?
}

#[tauri::command]
async fn arch_git_status(engine: State<'_, FsEngine>) -> Result<GitStatusInfo, String> {
    let eng = engine.inner().clone();
    Ok(tauri::async_runtime::spawn_blocking(move || eng.get_git_status())
        .await
        .unwrap_or(GitStatusInfo {
            is_git_repo: false,
            branch: None,
            dirty_files: std::collections::HashMap::new(),
        }))
}

#[tauri::command]
async fn arch_git_baseline(
    engine: State<'_, FsEngine>,
    path: String,
) -> Result<Option<String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.get_git_baseline(&path))
        .await
        .map_err(|e| format!("读取 Git 基线任务异常: {e}"))?
}

#[tauri::command]
async fn arch_git_list_refs(engine: State<'_, FsEngine>) -> Result<Vec<GitRefOption>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.list_git_refs())
        .await
        .map_err(|e| format!("读取 Git 引用列表任务异常: {e}"))?
}

#[tauri::command]
async fn arch_git_workspace_at_ref(
    engine: State<'_, FsEngine>,
    git_ref: String,
) -> Result<std::collections::HashMap<String, String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.get_git_workspace_at_ref(&git_ref))
        .await
        .map_err(|e| format!("读取 Git 历史快照任务异常: {e}"))?
}

#[tauri::command]
async fn arch_git_list_arch_commits(
    engine: State<'_, FsEngine>,
    limit: Option<usize>,
) -> Result<Vec<ArchVersionCommit>, String> {
    let eng = engine.inner().clone();
    let cap = limit.unwrap_or(30);
    tauri::async_runtime::spawn_blocking(move || eng.list_arch_commits(cap))
        .await
        .map_err(|e| format!("读取 Git 架构版本历史任务异常: {e}"))?
}

#[tauri::command]
async fn arch_git_commit_arch(
    engine: State<'_, FsEngine>,
    message: String,
) -> Result<ArchVersionCommit, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.commit_arch_version(&message))
        .await
        .map_err(|e| format!("提交架构版本任务异常: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BundledMcpInfo {
    script_path: Option<String>,
    exists: bool,
    source: String, // "installed" | "resource" | "dev" | "missing"
    node_version: Option<String>,
}

fn probe_node_binary(bin: &str) -> Option<String> {
    let mut cmd = Command::new(bin);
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

fn detect_node_version() -> Option<String> {
    if let Some(v) = probe_node_binary("node") {
        return Some(v);
    }
    #[cfg(not(target_os = "windows"))]
    {
        for candidate in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ] {
            if Path::new(candidate).is_file() {
                if let Some(v) = probe_node_binary(candidate) {
                    return Some(v);
                }
            }
        }
    }
    None
}

#[tauri::command]
async fn arch_get_bundled_mcp_info(app: AppHandle) -> BundledMcpInfo {
    let res_dir = app.path().resource_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let node_version = detect_node_version();

        // 1. 优先检查安装目录同级 mcp/arch-mcp-server.mjs（现代安装包落盘位置）
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                let installed_candidate = strip_verbatim_prefix(
                    &exe_dir.join("mcp").join("arch-mcp-server.mjs"),
                );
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
        if let Some(res_dir) = res_dir {
            let clean_res = strip_verbatim_prefix(&res_dir);
            let resource_candidates = [
                clean_res.join("mcp").join("arch-mcp-server.mjs"),
                clean_res.join("arch-mcp-server.mjs"),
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
            let clean_cwd = strip_verbatim_prefix(&cwd);
            let dev_candidates: Vec<PathBuf> = [
                Some(clean_cwd.join("dist-mcp").join("arch-mcp-server.mjs")),
                clean_cwd
                    .parent()
                    .map(|p| p.join("dist-mcp").join("arch-mcp-server.mjs")),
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
    })
    .await
    .unwrap_or(BundledMcpInfo {
        script_path: None,
        exists: false,
        source: "missing".to_string(),
        node_version: None,
    })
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
    let safe_url = validate_safe_https_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        // 直接调用 Win32 ShellExecuteW，杜绝 cmd /C start 造成的 OS 命令注入与 & 查询参数截断
        let verb = to_wide_null("open");
        let file = to_wide_null(&safe_url);
        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        if code <= 32 {
            return Err(format!("打开系统浏览器失败 (ShellExecuteW={code})"));
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&safe_url)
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
    expected_sha256: Option<String>,
) -> Result<(), String> {
    let url = validate_safe_https_url(&download_url)?;
    // 严格收紧白名单：仅允许本仓库官方 Releases 下载路径，禁止任意 objects.githubusercontent.com 附件
    if !url.starts_with("https://github.com/clover-us/arch-workbench/releases/download/") {
        return Err("更新下载链接不在受信任的官方 Release 路径内，已拦截".to_string());
    }

    let safe_name: String = file_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
        .collect();
    let trimmed_name = safe_name.trim().trim_start_matches('.');
    if trimmed_name.contains("..") {
        return Err("非法安装包文件名".to_string());
    }
    let final_name = if trimmed_name.is_empty() {
        "Arch Workbench-update-setup.exe".to_string()
    } else {
        trimmed_name.to_string()
    };
    let lower_name = final_name.to_lowercase();
    let is_exe = lower_name.ends_with(".exe");
    let is_msi = lower_name.ends_with(".msi");
    if !is_exe && !is_msi {
        return Err("仅允许下载并启动 .exe 或 .msi 官方安装包".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let seq = UPDATE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let target_path = std::env::temp_dir().join(&final_name);
        let part_path = std::env::temp_dir().join(format!(".arch-upd-{pid}-{seq}-{final_name}.part"));
        let part_str = part_path.to_string_lossy().to_string();
        let expected_hash = expected_sha256
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()));

        tauri::async_runtime::spawn_blocking(move || {
            let _ = std::fs::remove_file(&part_path);

            // 优先使用 Windows 内置 curl.exe（支持严格超时、无 PowerShell 拼接风险）
            let curl_out = Command::new("curl.exe")
                .args([
                    "-fsSL",
                    "--proto",
                    "=https",
                    "--connect-timeout",
                    "20",
                    "--max-time",
                    "180",
                    "--retry",
                    "2",
                    "-o",
                    &part_str,
                    &url,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();

            let curl_ok = curl_out
                .as_ref()
                .map(|o| o.status.success())
                .unwrap_or(false);

            if !curl_ok || !part_path.exists() {
                // 兜底：PowerShell（url 已通过严格纯 ASCII 校验，且设置 -TimeoutSec 180）
                let url_esc = url.replace('\'', "''");
                let dst_esc = part_str.replace('\'', "''");
                let script = format!(
                    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                     $ProgressPreference = 'SilentlyContinue'; \
                     Invoke-WebRequest -Uri '{url_esc}' -OutFile '{dst_esc}' -TimeoutSec 180 -UseBasicParsing"
                );
                let ps_out = Command::new("powershell")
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

                if !ps_out.status.success() || !part_path.exists() {
                    let _ = std::fs::remove_file(&part_path);
                    let curl_err = curl_out
                        .map(|o| String::from_utf8_lossy(&o.stderr).to_string())
                        .unwrap_or_default();
                    let ps_err = String::from_utf8_lossy(&ps_out.stderr);
                    return Err(format!(
                        "下载更新失败：{} {}",
                        curl_err.trim(),
                        ps_err.trim()
                    ));
                }
            }

            // 校验文件大小、头部魔数与可选 SHA-256 摘要
            let bytes = std::fs::read(&part_path)
                .map_err(|e| format!("读取已下载安装包失败: {e}"))?;
            if bytes.len() < 100 * 1024 {
                let _ = std::fs::remove_file(&part_path);
                return Err("下载的安装包体积异常偏小，已中止安装".to_string());
            }
            if is_exe && !bytes.starts_with(b"MZ") {
                let _ = std::fs::remove_file(&part_path);
                return Err("下载的 .exe 安装包格式校验失败，已中止安装".to_string());
            }
            if is_msi && !bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
                let _ = std::fs::remove_file(&part_path);
                return Err("下载的 .msi 安装包格式校验失败，已中止安装".to_string());
            }
            if let Some(ref exp) = expected_hash {
                let actual = compute_sha256_hex(&bytes);
                if &actual != exp {
                    let _ = std::fs::remove_file(&part_path);
                    return Err(format!(
                        "安装包 SHA-256 校验不匹配（期望 {exp}，实际 {actual}），已中止安装"
                    ));
                }
            }

            let _ = std::fs::remove_file(&target_path);
            std::fs::rename(&part_path, &target_path)
                .map_err(|e| format!("落盘安装包失败: {e}"))?;

            if is_msi {
                Command::new("msiexec")
                    .args(["/i", &target_path.to_string_lossy()])
                    .spawn()
                    .map_err(|e| format!("启动 MSI 安装程序失败: {e}"))?;
            } else {
                Command::new(&target_path)
                    .spawn()
                    .map_err(|e| format!("启动更新安装程序失败: {e}"))?;
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| format!("更新任务异常: {e}"))??;

        app.exit(0);
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, final_name, expected_sha256, is_exe, is_msi);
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
            arch_git_list_refs,
            arch_git_workspace_at_ref,
            arch_git_list_arch_commits,
            arch_git_commit_arch,
            arch_show_main_window,
            arch_get_bundled_mcp_info,
            arch_open_external_url,
            arch_download_and_run_installer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Arch Workbench Tauri application");
}
