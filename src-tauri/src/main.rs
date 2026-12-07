#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs_engine;
mod mcp_manager;

use fs_engine::{
    compute_sha256_hex, strip_verbatim_prefix, ArchVersionCommit, DiscoveredWorkspace, FsEngine,
    GitRefOption, GitStatusInfo, OpenWorkspaceResponse, WriteFileResponse,
};
use mcp_manager::{
    arch_mcp_clear_audit_logs, arch_mcp_get_env_status, arch_mcp_http_start, arch_mcp_http_status,
    arch_mcp_http_stop, arch_mcp_install, arch_mcp_load_policy, arch_mcp_read_audit_logs,
    arch_mcp_remove_client_config, arch_mcp_save_policy, arch_mcp_sync_client_config,
    arch_mcp_test_connection, arch_mcp_uninstall, arch_write_repo_ai_file, McpHttpManager,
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
async fn arch_recommended_workspace_root() -> Option<String> {
    tauri::async_runtime::spawn_blocking(FsEngine::recommended_workspace_root)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn arch_ensure_workspace_root(workspace_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || FsEngine::ensure_workspace_root(&workspace_root))
        .await
        .map_err(|e| format!("初始化默认工作空间目录失败: {e}"))?
}

#[tauri::command]
async fn arch_prepare_project_dir(
    workspace_root: String,
    project_name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        FsEngine::prepare_project_dir(&workspace_root, &project_name)
    })
    .await
    .map_err(|e| format!("分配项目目录失败: {e}"))?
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
async fn arch_list_repo_files(engine: State<'_, FsEngine>) -> Result<Vec<String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.list_repo_asset_files())
        .await
        .map_err(|e| format!("枚举本地仓库工程资产任务异常: {e}"))?
}

#[tauri::command]
async fn arch_read_repo_file(
    engine: State<'_, FsEngine>,
    path: String,
) -> Result<Option<String>, String> {
    let eng = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || eng.read_repo_file(&path))
        .await
        .map_err(|e| format!("读取本地仓库工程资产任务异常: {e}"))?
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

fn open_browser_url_unchecked_scheme(url: &str) -> Result<(), String> {
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("无效的授权跳转地址".to_string());
    }
    let allowed = url.starts_with("https://")
        || url.starts_with("http://localhost:")
        || url.starts_with("http://127.0.0.1:");
    if !allowed {
        return Err("仅允许通过 https:// 或本机 localhost 发起 OAuth 授权".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let verb = to_wide_null("open");
        let file = to_wide_null(url);
        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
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
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开系统浏览器失败: {e}"))?;
        return Ok(());
    }
}

fn percent_encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[tauri::command]
async fn arch_oauth_loopback_wait(
    authorize_url_base: String,
    code_challenge: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::time::{Duration, Instant};

        let base = authorize_url_base.trim();
        let challenge = code_challenge.trim();
        if challenge.len() < 32 || challenge.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err("无效的 PKCE code_challenge".to_string());
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("无法绑定本机 OAuth 回调端口: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("读取回调端口失败: {e}"))?
            .port();
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("设置回环监听模式失败: {e}"))?;

        let redirect_uri = format!("http://127.0.0.1:{port}/auth/callback");
        let sep = if base.contains('?') { '&' } else { '?' };
        let full_url = format!(
            "{base}{sep}mode=desktop&redirect_uri={}&code_challenge={}",
            percent_encode_query_value(&redirect_uri),
            percent_encode_query_value(challenge)
        );
        open_browser_url_unchecked_scheme(&full_url)?;

        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if Instant::now() >= deadline {
                return Err("GitHub OAuth 登录超时（180 秒），请重试".to_string());
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let req_path = first_line.split_whitespace().nth(1).unwrap_or("");
                    let auth_code = req_path
                        .split_once('?')
                        .and_then(|(_, q)| {
                            q.split('&').find_map(|pair| {
                                let (k, v) = pair.split_once('=')?;
                                if k == "auth_code" && !v.is_empty() {
                                    Some(v.to_string())
                                } else {
                                    None
                                }
                            })
                        });

                    let (status_line, html) = if auth_code.is_some() {
                        (
                            "HTTP/1.1 200 OK",
                            "<!doctype html><html><head><meta charset='utf-8'><title>ArchWeft</title></head><body style='margin:0;background:#0a0a12;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;height:100vh;align-items:center;justify-content:center'><div style='text-align:center'><h2>ArchWeft Sign-In Complete</h2><p style='opacity:.75'>登录已完成，您可以关闭此页面并返回 ArchWeft 桌面端。</p></div></body></html>",
                        )
                    } else {
                        (
                            "HTTP/1.1 400 Bad Request",
                            "<!doctype html><html><body style='background:#0a0a12;color:#fca5a5;font-family:system-ui,sans-serif;padding:40px'>Missing auth_code parameter.</body></html>",
                        )
                    };
                    let resp = format!(
                        "{status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
                        html.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();

                    if let Some(code) = auth_code {
                        return Ok(code);
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(e) => {
                    return Err(format!("等待 OAuth 回调失败: {e}"));
                }
            }
        }
    })
    .await
    .map_err(|e| format!("OAuth 回调任务异常: {e}"))?
}

#[cfg(target_os = "windows")]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDownloadProgressPayload {
    phase: &'static str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    percent: Option<u8>,
    speed_bps: Option<u64>,
    file_name: String,
    message: Option<String>,
}

#[cfg(target_os = "windows")]
fn emit_update_progress(app: &AppHandle, payload: UpdateDownloadProgressPayload) {
    let _ = app.emit("arch://update-download-progress", payload);
}

#[tauri::command]
async fn arch_download_and_run_installer(
    app: AppHandle,
    download_url: String,
    file_name: String,
    expected_sha256: Option<String>,
    expected_size: Option<u64>,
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
        "ArchWeft-update-setup.exe".to_string()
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
        use std::io::Read;
        use std::process::Stdio;
        use std::time::{Duration, Instant};

        let seq = UPDATE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let target_path = std::env::temp_dir().join(&final_name);
        let part_path = std::env::temp_dir().join(format!(".arch-upd-{pid}-{seq}-{final_name}.part"));
        let part_str = part_path.to_string_lossy().to_string();
        let expected_hash = expected_sha256
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()));
        // 安全红线：更新不提供官方 SHA-256 就拒绝安装（绝不「无校验直接运行」下载物）
        let Some(expected_hash) = expected_hash else {
            return Err(
                "该更新未提供有效的 SHA-256 校验值，已拒绝自动安装；请前往 Releases 页面手动下载并校验"
                    .to_string(),
            );
        };
        let total_bytes = expected_size.filter(|&s| s > 0);
        let app_for_emit = app.clone();
        let file_name_for_emit = final_name.clone();

        tauri::async_runtime::spawn_blocking(move || {
            let emit = |phase: &'static str,
                        downloaded_bytes: u64,
                        total: Option<u64>,
                        percent: Option<u8>,
                        speed_bps: Option<u64>,
                        message: Option<String>| {
                emit_update_progress(
                    &app_for_emit,
                    UpdateDownloadProgressPayload {
                        phase,
                        downloaded_bytes,
                        total_bytes: total,
                        percent,
                        speed_bps,
                        file_name: file_name_for_emit.clone(),
                        message,
                    },
                );
            };

            let run_child_with_progress = |mut child: std::process::Child,
                                           part_path_ref: &PathBuf|
             -> Result<(bool, String), String> {
                let mut last_bytes: u64 = 0;
                let mut last_tick = Instant::now();
                let mut last_emit = Instant::now() - Duration::from_millis(500);
                let mut smoothed_bps: f64 = 0.0;

                loop {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            let mut err_buf = String::new();
                            if let Some(mut stderr) = child.stderr.take() {
                                let _ = stderr.read_to_string(&mut err_buf);
                            }
                            let final_downloaded = std::fs::metadata(part_path_ref)
                                .map(|m| m.len())
                                .unwrap_or(last_bytes);
                            if status.success() && final_downloaded > 0 {
                                let effective_total = total_bytes.or(Some(final_downloaded));
                                emit("downloading", final_downloaded, effective_total, Some(99), None, None);
                            }
                            return Ok((status.success(), err_buf));
                        }
                        Ok(None) => {
                            std::thread::sleep(Duration::from_millis(120));
                            let now = Instant::now();
                            let downloaded = std::fs::metadata(part_path_ref)
                                .map(|m| m.len())
                                .unwrap_or(0);
                            let dt = now.duration_since(last_tick).as_secs_f64();
                            if dt >= 0.12 {
                                let delta = downloaded.saturating_sub(last_bytes);
                                let instant_bps = if dt > 0.0 { (delta as f64) / dt } else { 0.0 };
                                smoothed_bps = if smoothed_bps <= 0.0 {
                                    instant_bps
                                } else {
                                    smoothed_bps * 0.65 + instant_bps * 0.35
                                };
                                last_bytes = downloaded;
                                last_tick = now;
                            }
                            if downloaded > 0 || now.duration_since(last_emit) >= Duration::from_millis(360) {
                                let percent = total_bytes.map(|t| {
                                    ((downloaded.saturating_mul(100)) / t).min(99) as u8
                                });
                                let speed = if smoothed_bps >= 1.0 {
                                    Some(smoothed_bps.round() as u64)
                                } else {
                                    None
                                };
                                emit(
                                    if downloaded == 0 { "connecting" } else { "downloading" },
                                    downloaded,
                                    total_bytes,
                                    percent,
                                    speed,
                                    None,
                                );
                                last_emit = now;
                            }
                        }
                        Err(e) => return Err(format!("监控更新下载进程失败: {e}")),
                    }
                }
            };

            let _ = std::fs::remove_file(&part_path);
            emit("connecting", 0, total_bytes, Some(0), None, Some("正在连接 GitHub Releases…".to_string()));

            // 优先使用 Windows 内置 curl.exe（支持严格超时、无 PowerShell 拼接风险，并实时采集 .part 体积推送进度）
            let curl_spawn = Command::new("curl.exe")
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
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();

            let (curl_ok, curl_err) = match curl_spawn {
                Ok(child) => run_child_with_progress(child, &part_path)?,
                Err(e) => (false, e.to_string()),
            };

            if !curl_ok || !part_path.exists() {
                let _ = std::fs::remove_file(&part_path);
                emit(
                    "connecting",
                    0,
                    total_bytes,
                    Some(0),
                    None,
                    Some("正在切换备用下载通道…".to_string()),
                );
                // 兜底：PowerShell（url 已通过严格纯 ASCII 校验，且设置 -TimeoutSec 180）
                let url_esc = url.replace('\'', "''");
                let dst_esc = part_str.replace('\'', "''");
                let script = format!(
                    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                     $ProgressPreference = 'SilentlyContinue'; \
                     Invoke-WebRequest -Uri '{url_esc}' -OutFile '{dst_esc}' -TimeoutSec 180 -UseBasicParsing"
                );
                let ps_child = Command::new("powershell")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        &script,
                    ])
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| format!("下载更新失败: {e}"))?;

                let (ps_ok, ps_err) = run_child_with_progress(ps_child, &part_path)?;
                if !ps_ok || !part_path.exists() {
                    let _ = std::fs::remove_file(&part_path);
                    let msg = format!("下载更新失败：{} {}", curl_err.trim(), ps_err.trim());
                    emit("error", 0, total_bytes, None, None, Some(msg.clone()));
                    return Err(msg);
                }
            }

            // 校验文件大小、头部魔数与可选 SHA-256 摘要
            let part_len = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            let verified_total = total_bytes.or(if part_len > 0 { Some(part_len) } else { None });
            emit(
                "verifying",
                part_len,
                verified_total,
                Some(100),
                None,
                Some("正在校验安装包完整性与 SHA-256 摘要…".to_string()),
            );

            let bytes = std::fs::read(&part_path).map_err(|e| {
                let msg = format!("读取已下载安装包失败: {e}");
                emit("error", part_len, verified_total, None, None, Some(msg.clone()));
                msg
            })?;
            if bytes.len() < 100 * 1024 {
                let _ = std::fs::remove_file(&part_path);
                let msg = "下载的安装包体积异常偏小，已中止安装".to_string();
                emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                return Err(msg);
            }
            if is_exe && !bytes.starts_with(b"MZ") {
                let _ = std::fs::remove_file(&part_path);
                let msg = "下载的 .exe 安装包格式校验失败，已中止安装".to_string();
                emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                return Err(msg);
            }
            if is_msi && !bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
                let _ = std::fs::remove_file(&part_path);
                let msg = "下载的 .msi 安装包格式校验失败，已中止安装".to_string();
                emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                return Err(msg);
            }
            let actual = compute_sha256_hex(&bytes);
            if actual != expected_hash {
                let _ = std::fs::remove_file(&part_path);
                let msg = format!(
                    "安装包 SHA-256 校验不匹配（期望 {}，实际 {actual}），已中止安装",
                    expected_hash
                );
                emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                return Err(msg);
            }

            emit(
                "launching",
                bytes.len() as u64,
                Some(bytes.len() as u64),
                Some(100),
                None,
                Some("校验通过，正在启动安装向导…".to_string()),
            );

            let _ = std::fs::remove_file(&target_path);
            std::fs::rename(&part_path, &target_path).map_err(|e| {
                let msg = format!("落盘安装包失败: {e}");
                emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                msg
            })?;

            if is_msi {
                Command::new("msiexec")
                    .args(["/i", &target_path.to_string_lossy()])
                    .spawn()
                    .map_err(|e| {
                        let msg = format!("启动 MSI 安装程序失败: {e}");
                        emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                        msg
                    })?;
            } else {
                Command::new(&target_path).spawn().map_err(|e| {
                    let msg = format!("启动更新安装程序失败: {e}");
                    emit("error", bytes.len() as u64, verified_total, None, None, Some(msg.clone()));
                    msg
                })?;
            }
            emit("done", bytes.len() as u64, Some(bytes.len() as u64), Some(100), None, None);
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| format!("更新任务异常: {e}"))??;

        app.exit(0);
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, final_name, expected_sha256, expected_size, is_exe, is_msi);
        arch_open_external_url(url)
    }
}

#[tauri::command]
fn arch_window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|e| format!("窗口拖拽失败: {e}"))
}

#[tauri::command]
fn arch_window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| format!("最小化窗口失败: {e}"))
}

#[tauri::command]
fn arch_window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let is_max = window
        .is_maximized()
        .map_err(|e| format!("读取窗口最大化状态失败: {e}"))?;
    if is_max {
        window
            .unmaximize()
            .map_err(|e| format!("还原窗口失败: {e}"))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| format!("最大化窗口失败: {e}"))?;
        Ok(true)
    }
}

#[tauri::command]
fn arch_window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    window
        .is_maximized()
        .map_err(|e| format!("读取窗口最大化状态失败: {e}"))
}

#[tauri::command]
fn arch_window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| format!("关闭窗口失败: {e}"))
}

#[derive(serde::Deserialize)]
struct ExportFileEntry {
    #[serde(rename = "relPath")]
    rel_path: String,
    text: Option<String>,
    bytes: Option<Vec<u8>>,
}

fn sanitize_export_rel_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("导出文件路径不能为空".to_string());
    }
    let mut out = PathBuf::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return Err(format!("非法导出路径片段: {raw}"));
        }
        out.push(seg);
    }
    if out.as_os_str().is_empty() {
        return Err(format!("非法导出路径: {raw}"));
    }
    Ok(out)
}

#[tauri::command]
async fn arch_save_file_dialog(
    default_name: String,
    filter_name: String,
    extensions: Vec<String>,
    text: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .set_title("保存导出文件")
            .set_file_name(&default_name);
        if !extensions.is_empty() {
            let ext_refs: Vec<&str> = extensions.iter().map(|s| s.as_str()).collect();
            dialog = dialog.add_filter(&filter_name, &ext_refs);
        }
        dialog.save_file()
    })
    .await
    .map_err(|e| format!("打开保存对话框失败: {e}"))?;

    let Some(target_path) = picked else {
        return Ok(None);
    };

    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;
    }

    if let Some(raw_bytes) = bytes {
        std::fs::write(&target_path, raw_bytes).map_err(|e| format!("写入导出文件失败: {e}"))?;
    } else if let Some(raw_text) = text {
        std::fs::write(&target_path, raw_text.as_bytes())
            .map_err(|e| format!("写入导出文件失败: {e}"))?;
    } else {
        return Err("导出内容为空".to_string());
    }

    Ok(Some(target_path.to_string_lossy().to_string()))
}

#[tauri::command]
async fn arch_export_files_to_dir(
    default_subdir: Option<String>,
    files: Vec<ExportFileEntry>,
) -> Result<Option<String>, String> {
    if files.is_empty() {
        return Err("没有可导出的文件".to_string());
    }

    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("选择导出目标目录")
            .pick_folder()
    })
    .await
    .map_err(|e| format!("打开目录选择框失败: {e}"))?;

    let Some(base_dir) = picked else {
        return Ok(None);
    };

    let out_dir = match default_subdir {
        Some(sub) if !sub.trim().is_empty() => {
            let safe_sub = sanitize_export_rel_path(&sub)?;
            base_dir.join(safe_sub)
        }
        _ => base_dir,
    };

    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建导出目录失败: {e}"))?;

    for entry in files {
        let rel = sanitize_export_rel_path(&entry.rel_path)?;
        let full_path = out_dir.join(rel);
        if let Some(parent) = full_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建子目录失败: {e}"))?;
        }
        if let Some(raw_bytes) = entry.bytes {
            std::fs::write(&full_path, raw_bytes)
                .map_err(|e| format!("写入文件 {} 失败: {e}", entry.rel_path))?;
        } else if let Some(raw_text) = entry.text {
            std::fs::write(&full_path, raw_text.as_bytes())
                .map_err(|e| format!("写入文件 {} 失败: {e}", entry.rel_path))?;
        }
    }

    Ok(Some(out_dir.to_string_lossy().to_string()))
}

#[tauri::command]
fn arch_reveal_in_explorer(path: String) -> Result<(), String> {
    let raw = path.trim();
    if raw.is_empty() || raw.contains('"') || raw.contains('\n') || raw.contains('\r') {
        return Err("目标路径非法".to_string());
    }
    let target = PathBuf::from(raw);
    if !target.is_absolute() {
        return Err("仅允许定位绝对路径".to_string());
    }
    let target = std::fs::canonicalize(&target).map_err(|_| "目标路径不存在".to_string())?;
    let target = strip_verbatim_prefix(&target);
    if !target.exists() {
        return Err("目标路径不存在".to_string());
    }
    let display = target.to_string_lossy().to_string();
    if display.contains('"') || display.contains('\n') || display.contains('\r') {
        return Err("目标路径包含非法字符".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        if target.is_dir() {
            std::process::Command::new("explorer")
                .arg(&display)
                .spawn()
                .map_err(|e| format!("打开资源管理器失败: {e}"))?;
        } else {
            // explorer /select,"<path>" 需要原始参数格式；使用 raw_arg 避免 Command::arg 自动转义双引号
            std::process::Command::new("explorer")
                .raw_arg(format!("/select,\"{display}\""))
                .spawn()
                .map_err(|e| format!("定位文件失败: {e}"))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if !target.is_dir() {
            cmd.arg("-R");
        }
        cmd.arg(&target)
            .spawn()
            .map_err(|e| format!("打开 Finder 失败: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target.as_path()
        } else {
            target.parent().unwrap_or(target.as_path())
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开文件管理器失败: {e}"))?;
    }

    Ok(())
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

    let mcp_http_manager = McpHttpManager::new();
    let mcp_http_for_exit = mcp_http_manager.clone();

    builder
        .manage(FsEngine::new())
        .manage(mcp_http_manager)
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                    let _ = window.set_icon(icon);
                }
                let _ = window.center();

                // 监听窗口尺寸变化，实时通知前端同步最大化/还原图标状态（兼容 Win+↑ / 拖边贴靠）
                let win_for_evt = window.clone();
                let app_for_evt = app.handle().clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Resized(_)) {
                        if let Ok(maximized) = win_for_evt.is_maximized() {
                            let _ = app_for_evt.emit("arch://window-maximized-changed", maximized);
                        }
                    }
                });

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
            arch_recommended_workspace_root,
            arch_ensure_workspace_root,
            arch_prepare_project_dir,
            arch_discover_workspaces,
            arch_pick_directory,
            arch_init_workspace,
            arch_open_workspace,
            arch_list_files,
            arch_read_file,
            arch_write_file_atomic,
            arch_delete_file,
            arch_list_repo_files,
            arch_read_repo_file,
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
            arch_window_start_dragging,
            arch_window_minimize,
            arch_window_toggle_maximize,
            arch_window_is_maximized,
            arch_window_close,
            arch_save_file_dialog,
            arch_export_files_to_dir,
            arch_reveal_in_explorer,
            arch_mcp_get_env_status,
            arch_mcp_install,
            arch_mcp_uninstall,
            arch_mcp_sync_client_config,
            arch_mcp_remove_client_config,
            arch_mcp_test_connection,
            arch_mcp_load_policy,
            arch_mcp_save_policy,
            arch_mcp_read_audit_logs,
            arch_mcp_clear_audit_logs,
            arch_mcp_http_start,
            arch_mcp_http_stop,
            arch_mcp_http_status,
            arch_write_repo_ai_file,
            arch_oauth_loopback_wait,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ArchWeft Tauri application")
        .run(move |_app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                let _ = mcp_http_for_exit.stop();
            }
        });
}
