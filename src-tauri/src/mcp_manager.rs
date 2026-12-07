use crate::fs_engine::{compute_sha256_hex, strip_verbatim_prefix};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const APP_PKG_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientStatus {
    pub id: String,
    pub label: String,
    pub config_path: String,
    pub config_exists: bool,
    pub registered: bool,
    pub transport: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpHttpStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpEnvStatus {
    pub installed: bool,
    pub install_source: Option<String>,
    pub installed_version: Option<String>,
    pub latest_version: String,
    pub install_dir: String,
    pub default_install_dir: String,
    pub script_path: Option<String>,
    pub shim_path: Option<String>,
    pub npm_package: Option<String>,
    pub bundled_script_path: Option<String>,
    pub bundled_exists: bool,
    pub node_version: Option<String>,
    pub npm_version: Option<String>,
    pub policy_path: String,
    pub audit_path: String,
    pub clients: Vec<McpClientStatus>,
    pub http: McpHttpStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpInstallRecord {
    source: String,
    version: String,
    install_dir: String,
    script_path: String,
    shim_path: Option<String>,
    npm_package: Option<String>,
    sha256: Option<String>,
    installed_at: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInstallRequest {
    pub source: String, // "bundled" | "github" | "npm"
    pub install_dir: Option<String>,
    pub github_tag: Option<String>,
    pub github_url: Option<String>,
    pub expected_sha256: Option<String>,
    pub npm_package: Option<String>,
    pub npm_registry: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInstallResult {
    pub ok: bool,
    pub source: String,
    pub version: String,
    pub install_dir: String,
    pub script_path: String,
    pub shim_path: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub ok: bool,
    pub transport: String,
    pub latency_ms: u64,
    pub server_version: Option<String>,
    pub tool_count: Option<usize>,
    pub prompt_count: Option<usize>,
    pub error: Option<String>,
}

struct RunningHttpChild {
    child: Child,
    port: u16,
    url: String,
}

#[derive(Clone, Default)]
pub struct McpHttpManager {
    inner: Arc<Mutex<Option<RunningHttpChild>>>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl McpHttpManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stop(&self) -> McpHttpStatus {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut last_port = 38410u16;
        if let Some(mut running) = guard.take() {
            last_port = running.port;
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
        McpHttpStatus {
            running: false,
            pid: None,
            host: "127.0.0.1".to_string(),
            port: last_port,
            url: format!("http://127.0.0.1:{last_port}/mcp"),
            last_error: self
                .last_error
                .lock()
                .ok()
                .and_then(|g| g.clone()),
        }
    }

    pub fn status(&self, fallback_port: u16) -> McpHttpStatus {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(running) = guard.as_mut() {
            match running.child.try_wait() {
                Ok(None) => {
                    return McpHttpStatus {
                        running: true,
                        pid: Some(running.child.id()),
                        host: "127.0.0.1".to_string(),
                        port: running.port,
                        url: running.url.clone(),
                        last_error: None,
                    };
                }
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                }
            }
        }
        McpHttpStatus {
            running: false,
            pid: None,
            host: "127.0.0.1".to_string(),
            port: fallback_port,
            url: format!("http://127.0.0.1:{fallback_port}/mcp"),
            last_error: self
                .last_error
                .lock()
                .ok()
                .and_then(|g| g.clone()),
        }
    }

    pub fn start(
        &self,
        script_path: &Path,
        port: u16,
        token: Option<&str>,
        read_only: bool,
    ) -> Result<McpHttpStatus, String> {
        let _ = self.stop();
        if let Ok(mut err_g) = self.last_error.lock() {
            *err_g = None;
        }

        let node_bin = resolve_node_binary()
            .ok_or_else(|| "未检测到本机 Node.js（需要 Node 18+），请先安装 Node.js".to_string())?;
        let mut cmd = Command::new(&node_bin);
        cmd.arg(script_path)
            .arg("--http")
            .arg("--port")
            .arg(port.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if read_only {
            cmd.arg("--readonly");
        }
        if let Some(tok) = token {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                cmd.env("ARCH_MCP_HTTP_TOKEN", trimmed);
            }
        }
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动本地 HTTP MCP 服务失败: {e}"))?;

        let health_url = format!("http://127.0.0.1:{port}/health");
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut ready = false;
        while Instant::now() < deadline {
            if let Ok(Some(exit_status)) = child.try_wait() {
                let mut err_msg = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    let _ = std::io::Read::read_to_string(&mut stderr, &mut err_msg);
                }
                let final_err = if err_msg.trim().is_empty() {
                    format!("HTTP MCP 进程提前退出 ({exit_status})")
                } else {
                    err_msg.trim().to_string()
                };
                if let Ok(mut err_g) = self.last_error.lock() {
                    *err_g = Some(final_err.clone());
                }
                return Err(final_err);
            }
            if probe_http_health(&health_url) {
                ready = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(120));
        }

        if !ready {
            let _ = child.kill();
            let _ = child.wait();
            let msg = format!("本地 HTTP MCP 服务在 127.0.0.1:{port} 启动超时，请检查端口是否被占用");
            if let Ok(mut err_g) = self.last_error.lock() {
                *err_g = Some(msg.clone());
            }
            return Err(msg);
        }

        let pid = child.id();
        let url = format!("http://127.0.0.1:{port}/mcp");
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(RunningHttpChild {
                child,
                port,
                url: url.clone(),
            });
        }
        Ok(McpHttpStatus {
            running: true,
            pid: Some(pid),
            host: "127.0.0.1".to_string(),
            port,
            url,
            last_error: None,
        })
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

const ARCH_HOME_DIR_NAME: &str = ".archweft";
const MCP_CLIENT_SERVER_KEY: &str = "archweft";
const LEGACY_MCP_CLIENT_SERVER_KEY: &str = "arch-workbench";
const MCP_SHIM_WIN_NAME: &str = "archweft-mcp.cmd";
const MCP_SHIM_UNIX_NAME: &str = "archweft-mcp";
const DEFAULT_NPM_MCP_PACKAGE: &str = "archweft-mcp@latest";

fn resolve_user_home_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(home) = app.path().home_dir() {
        return Ok(strip_verbatim_prefix(&home));
    }
    if let Some(env_home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let p = PathBuf::from(env_home);
        if !p.as_os_str().is_empty() {
            return Ok(strip_verbatim_prefix(&p));
        }
    }
    Err("无法获取用户主目录".to_string())
}

fn push_normalized_rel_segments(base: &mut PathBuf, rel: &str) {
    for seg in rel.split(['/', '\\']) {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        base.push(trimmed);
    }
}

fn expand_tilde_path_with_home(raw: &str, home: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return strip_verbatim_prefix(home);
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        let mut out = strip_verbatim_prefix(home);
        push_normalized_rel_segments(&mut out, rest);
        return out;
    }
    #[cfg(target_os = "windows")]
    {
        // Windows 下统一转为原生反斜杠路径，避免出现 `C:/Users/.../mcp\arch-mcp-server.mjs` 混用斜杠
        let normalized = trimmed.replace('/', "\\");
        strip_verbatim_prefix(&PathBuf::from(normalized))
    }
    #[cfg(not(target_os = "windows"))]
    {
        strip_verbatim_prefix(&PathBuf::from(trimmed))
    }
}

fn resolve_absolute_user_path(app: &AppHandle, raw: &str) -> Result<PathBuf, String> {
    let home = resolve_user_home_dir(app)?;
    let expanded = expand_tilde_path_with_home(raw, &home);
    if expanded.is_absolute() {
        return Ok(strip_verbatim_prefix(&expanded));
    }
    let cwd = std::env::current_dir()
        .map(|p| strip_verbatim_prefix(&p))
        .unwrap_or(home);
    Ok(strip_verbatim_prefix(&cwd.join(expanded)))
}

fn arch_home_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(override_dir) = std::env::var("ARCHWEFT_HOME").or_else(|_| std::env::var("ARCH_WORKBENCH_HOME")) {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return resolve_absolute_user_path(app, trimmed);
        }
    }
    let home = resolve_user_home_dir(app)?;
    Ok(home.join(ARCH_HOME_DIR_NAME))
}

fn default_mcp_install_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(arch_home_dir(app)?.join("mcp"))
}

fn install_record_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(arch_home_dir(app)?.join("mcp-install.json"))
}

fn policy_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(arch_home_dir(app)?.join("mcp-policy.json"))
}

fn audit_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(arch_home_dir(app)?.join("mcp-audit.jsonl"))
}

fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入临时文件失败: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换文件失败: {e}")
    })?;
    Ok(())
}

fn probe_command_version(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if ver.is_empty() { None } else { Some(ver) }
}

pub fn resolve_node_binary() -> Option<String> {
    if probe_command_version("node", &["--version"]).is_some() {
        return Some("node".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"] {
            if Path::new(candidate).is_file() && probe_command_version(candidate, &["--version"]).is_some() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

fn detect_node_version_string() -> Option<String> {
    let bin = resolve_node_binary()?;
    probe_command_version(&bin, &["--version"])
}

fn resolve_npm_binary() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        for candidate in ["npm.cmd", "npm"] {
            if probe_command_version(candidate, &["--version"]).is_some() {
                return Some(candidate.to_string());
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        for candidate in ["npm", "/opt/homebrew/bin/npm", "/usr/local/bin/npm", "/usr/bin/npm"] {
            if probe_command_version(candidate, &["--version"]).is_some() {
                return Some(candidate.to_string());
            }
        }
        None
    }
}

fn detect_npm_version_string() -> Option<String> {
    let bin = resolve_npm_binary()?;
    probe_command_version(&bin, &["--version"])
}

fn find_bundled_mcp_script(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidate = strip_verbatim_prefix(&exe_dir.join("mcp").join("arch-mcp-server.mjs"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        let clean_res = strip_verbatim_prefix(&res_dir);
        for candidate in [
            clean_res.join("mcp").join("arch-mcp-server.mjs"),
            clean_res.join("arch-mcp-server.mjs"),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let clean_cwd = strip_verbatim_prefix(&cwd);
        for candidate in [
            Some(clean_cwd.join("dist-mcp").join("arch-mcp-server.mjs")),
            clean_cwd
                .parent()
                .map(|p| p.join("dist-mcp").join("arch-mcp-server.mjs")),
        ]
        .into_iter()
        .flatten()
        {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn read_install_record(app: &AppHandle) -> Option<McpInstallRecord> {
    let rec_path = install_record_path(app).ok()?;
    let raw = fs::read_to_string(&rec_path).ok()?;
    let mut rec: McpInstallRecord = serde_json::from_str(&raw).ok()?;
    let home = resolve_user_home_dir(app).ok()?;
    let expanded_dir = expand_tilde_path_with_home(&rec.install_dir, &home);
    let expanded_script = expand_tilde_path_with_home(&rec.script_path, &home);
    if !expanded_script.is_absolute() || !expanded_script.is_file() {
        return None;
    }
    rec.install_dir = expanded_dir.to_string_lossy().to_string();
    rec.script_path = expanded_script.to_string_lossy().to_string();
    if let Some(shim) = rec.shim_path.as_deref() {
        let expanded_shim = expand_tilde_path_with_home(shim, &home);
        rec.shim_path = Some(expanded_shim.to_string_lossy().to_string());
    }
    Some(rec)
}

fn probe_script_version(script_path: &Path) -> Option<String> {
    let node_bin = resolve_node_binary()?;
    let mut cmd = Command::new(node_bin);
    cmd.arg(script_path).arg("--version");
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

fn generate_shim(install_dir: &Path, script_path: &Path) -> Result<PathBuf, String> {
    let clean_dir = strip_verbatim_prefix(install_dir);
    let clean_script = strip_verbatim_prefix(script_path);
    #[cfg(target_os = "windows")]
    {
        let script_str = clean_script.to_string_lossy().replace('/', "\\");
        let shim = clean_dir.join(MCP_SHIM_WIN_NAME);
        let content = format!(
            "@echo off\r\nnode \"{}\" %*\r\n",
            script_str.replace('"', "\"\"")
        );
        atomic_write_text(&shim, &content)?;
        Ok(shim)
    }
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let script_str = clean_script.to_string_lossy().to_string();
        let shim = clean_dir.join(MCP_SHIM_UNIX_NAME);
        let escaped = script_str.replace('\'', "'\\''");
        let content = format!("#!/usr/bin/env sh\nexec node '{}' \"$@\"\n", escaped);
        atomic_write_text(&shim, &content)?;
        let _ = fs::set_permissions(&shim, fs::Permissions::from_mode(0o755));
        Ok(shim)
    }
}

fn client_descriptors(app: &AppHandle) -> Vec<(String, String, PathBuf)> {
    let home = app
        .path()
        .home_dir()
        .map(|p| strip_verbatim_prefix(&p))
        .unwrap_or_else(|_| PathBuf::from("."));

    #[cfg(target_os = "windows")]
    let claude_desktop_path = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("AppData").join("Roaming"))
        .join("Claude")
        .join("claude_desktop_config.json");
    #[cfg(target_os = "macos")]
    let claude_desktop_path = home
        .join("Library")
        .join("Application Support")
        .join("Claude")
        .join("claude_desktop_config.json");
    #[cfg(all(unix, not(target_os = "macos")))]
    let claude_desktop_path = home
        .join(".config")
        .join("Claude")
        .join("claude_desktop_config.json");

    vec![
        (
            "antigravity".to_string(),
            "Antigravity".to_string(),
            home.join(".gemini").join("antigravity").join("mcp_config.json"),
        ),
        (
            "cursor".to_string(),
            "Cursor".to_string(),
            home.join(".cursor").join("mcp.json"),
        ),
        (
            "claude_desktop".to_string(),
            "Claude Desktop".to_string(),
            claude_desktop_path,
        ),
        (
            "claude_code".to_string(),
            "Claude Code".to_string(),
            home.join(".claude.json"),
        ),
        (
            "windsurf".to_string(),
            "Windsurf".to_string(),
            home.join(".codeium").join("windsurf").join("mcp_config.json"),
        ),
    ]
}

fn inspect_client_statuses(app: &AppHandle) -> Vec<McpClientStatus> {
    client_descriptors(app)
        .into_iter()
        .map(|(id, label, path)| {
            let exists = path.is_file();
            let mut registered = false;
            let mut transport = None;
            if exists {
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(entry) = json.get("mcpServers").and_then(|s| {
                            s.get(MCP_CLIENT_SERVER_KEY)
                                .or_else(|| s.get(LEGACY_MCP_CLIENT_SERVER_KEY))
                        }) {
                            registered = true;
                            if entry.get("url").is_some() || entry.get("serverUrl").is_some() {
                                transport = Some("http".to_string());
                            } else {
                                transport = Some("stdio".to_string());
                            }
                        }
                    }
                }
            }
            McpClientStatus {
                id,
                label,
                config_path: path.to_string_lossy().to_string(),
                config_exists: exists,
                registered,
                transport,
            }
        })
        .collect()
}

fn read_policy_port_fallback(app: &AppHandle) -> u16 {
    if let Ok(p) = policy_file_path(app) {
        if let Ok(raw) = fs::read_to_string(p) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(port) = val
                    .get("http")
                    .and_then(|h| h.get("port"))
                    .and_then(|v| v.as_u64())
                {
                    if (1024..=65535).contains(&port) {
                        return port as u16;
                    }
                }
            }
        }
    }
    38410
}

fn curl_binary() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "curl.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "curl"
    }
}

fn probe_http_health(url: &str) -> bool {
    let mut cmd = Command::new(curl_binary());
    cmd.args(["-fsS", "--max-time", "2", url]);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.trim();
    for raw_line in sums_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let file = parts.next()?.trim_start_matches('*').trim_start_matches("./");
        if file.eq_ignore_ascii_case(target)
            && hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Some(hash.to_lowercase());
        }
    }
    None
}

fn fetch_release_sha256_for_mcp(download_url: &str) -> Option<String> {
    let idx = download_url.rfind('/')?;
    let sums_url = format!("{}/SHA256SUMS.txt", &download_url[..idx]);
    let mut cmd = Command::new(curl_binary());
    cmd.args(["-fsSL", "--max-time", "15", &sums_url]);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_sha256_for_asset(&text, "arch-mcp-server.mjs")
}

fn sync_client_json_value(
    root: &mut serde_json::Value,
    client_id: &str,
    transport: &str,
    script_path: Option<&str>,
    workspace_dir: Option<&str>,
    read_only: bool,
    http_url: Option<&str>,
    http_token: Option<&str>,
) -> Result<(), String> {
    if !root.is_object() {
        return Err("客户端配置文件根节点不是 JSON 对象".to_string());
    }

    let entry = if transport == "http" {
        let url = http_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("http://127.0.0.1:38410/mcp");
        let mut obj = serde_json::Map::new();
        if client_id == "antigravity" || client_id == "windsurf" {
            obj.insert("serverUrl".to_string(), serde_json::Value::String(url.to_string()));
        } else {
            obj.insert("url".to_string(), serde_json::Value::String(url.to_string()));
        }
        if let Some(tok) = http_token.map(str::trim).filter(|s| !s.is_empty()) {
            let mut headers = serde_json::Map::new();
            headers.insert(
                "Authorization".to_string(),
                serde_json::Value::String(format!("Bearer {tok}")),
            );
            obj.insert("headers".to_string(), serde_json::Value::Object(headers));
        }
        serde_json::Value::Object(obj)
    } else {
        let script = script_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "尚未安装 MCP Server，请先在上方点击「安装」".to_string())?;
        let norm_script = script.replace('\\', "/");
        if norm_script.starts_with('~') {
            return Err("MCP 脚本路径不能包含未展开的 ~，请重新安装或使用绝对路径".to_string());
        }
        let mut args: Vec<String> = vec![norm_script];
        if let Some(ws) = workspace_dir.map(str::trim).filter(|s| !s.is_empty()) {
            args.push("--workspace".to_string());
            args.push(ws.replace('\\', "/"));
        } else {
            args.push("--hub".to_string());
        }
        if read_only {
            args.push("--readonly".to_string());
        }
        serde_json::json!({
            "command": "node",
            "args": args,
        })
    };

    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "无效 JSON 对象".to_string())?;
    let servers = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| serde_json::json!({}));
    if !servers.is_object() {
        return Err("客户端配置中 mcpServers 字段不是 JSON 对象".to_string());
    }
    if let Some(map) = servers.as_object_mut() {
        // 迁移旧版 arch-workbench 键名为最新品牌名 archweft，避免客户端同时出现两条重复配置
        map.remove(LEGACY_MCP_CLIENT_SERVER_KEY);
        map.insert(MCP_CLIENT_SERVER_KEY.to_string(), entry);
    }
    Ok(())
}

fn remove_client_json_value(root: &mut serde_json::Value) -> bool {
    root.get_mut("mcpServers")
        .and_then(|s| s.as_object_mut())
        .map(|map| {
            let removed_new = map.remove(MCP_CLIENT_SERVER_KEY).is_some();
            let removed_old = map.remove(LEGACY_MCP_CLIENT_SERVER_KEY).is_some();
            removed_new || removed_old
        })
        .unwrap_or(false)
}

fn validate_safe_npm_spec(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return Err("npm 包名不能为空且长度不得超过 160 字符".to_string());
    }
    let valid = trimmed.chars().all(|c| {
        c.is_ascii_alphanumeric() || matches!(c, '@' | '/' | '-' | '_' | '.' | '+')
    });
    if !valid || trimmed.starts_with('-') || trimmed.contains("..") {
        return Err(format!("非法 npm 包名格式，已拒绝：{trimmed}"));
    }
    Ok(trimmed.to_string())
}

fn validate_safe_https_url_strict(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") || trimmed.len() > 2048 {
        return Err("仅允许合法的 https:// 远程地址".to_string());
    }
    if !trimmed.is_ascii()
        || trimmed
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || matches!(b, b'"' | b'<' | b'>' | b'`' | b'\\'))
    {
        return Err("远程地址包含不安全字符，已拒绝".to_string());
    }
    Ok(trimmed.to_string())
}

fn find_npm_installed_mcp_entry(install_dir: &Path) -> Option<PathBuf> {
    let nm = install_dir.join("node_modules");
    let direct_candidates = [
        nm.join("archweft-mcp").join("arch-mcp-server.mjs"),
        nm.join("archweft-mcp").join("dist-mcp").join("arch-mcp-server.mjs"),
        nm.join("@archweft").join("mcp").join("arch-mcp-server.mjs"),
        nm.join("@archweft").join("mcp").join("dist-mcp").join("arch-mcp-server.mjs"),
        nm.join("arch-workbench").join("dist-mcp").join("arch-mcp-server.mjs"),
        nm.join("arch-workbench-mcp").join("dist-mcp").join("arch-mcp-server.mjs"),
        nm.join("arch-workbench-mcp").join("arch-mcp-server.mjs"),
        nm.join("@arch-workbench").join("mcp").join("dist-mcp").join("arch-mcp-server.mjs"),
        nm.join("@arch-workbench").join("mcp").join("arch-mcp-server.mjs"),
    ];
    for c in direct_candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    // 兜底：检查 node_modules 下一层目录及 scoped 包的 package.json bin 字段
    if let Ok(entries) = fs::read_dir(&nm) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let pkg_dirs: Vec<PathBuf> = if name.starts_with('@') {
                fs::read_dir(&path)
                    .ok()
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect()
            } else {
                vec![path]
            };
            for pkg_dir in pkg_dirs {
                let candidate = pkg_dir.join("dist-mcp").join("arch-mcp-server.mjs");
                if candidate.is_file() {
                    return Some(candidate);
                }
                let pkg_json_path = pkg_dir.join("package.json");
                if let Ok(raw) = fs::read_to_string(&pkg_json_path) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(bin_str) = val.get("bin").and_then(|b| b.as_str()) {
                            let bin_path = pkg_dir.join(bin_str);
                            if bin_path.is_file() {
                                return Some(bin_path);
                            }
                        } else if let Some(bin_obj) = val.get("bin").and_then(|b| b.as_object()) {
                            for (_k, v) in bin_obj {
                                if let Some(rel) = v.as_str() {
                                    let bin_path = pkg_dir.join(rel);
                                    if bin_path.is_file() {
                                        return Some(bin_path);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn arch_mcp_get_env_status(
    app: AppHandle,
    http_mgr: tauri::State<'_, McpHttpManager>,
) -> Result<McpEnvStatus, String> {
    let mgr = http_mgr.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let default_dir = default_mcp_install_dir(&app)?;
        let policy_path = policy_file_path(&app)?;
        let audit_path = audit_file_path(&app)?;
        let bundled = find_bundled_mcp_script(&app);
        let record = read_install_record(&app);
        let fallback_port = read_policy_port_fallback(&app);

        let (installed, install_source, installed_version, install_dir, script_path, shim_path, npm_package) =
            if let Some(rec) = record {
                (
                    true,
                    Some(rec.source),
                    Some(rec.version),
                    rec.install_dir,
                    Some(rec.script_path),
                    rec.shim_path,
                    rec.npm_package,
                )
            } else {
                (
                    false,
                    None,
                    None,
                    default_dir.to_string_lossy().to_string(),
                    None,
                    None,
                    None,
                )
            };

        Ok(McpEnvStatus {
            installed,
            install_source,
            installed_version,
            latest_version: APP_PKG_VERSION.to_string(),
            install_dir,
            default_install_dir: default_dir.to_string_lossy().to_string(),
            script_path,
            shim_path,
            npm_package,
            bundled_script_path: bundled.as_ref().map(|p| p.to_string_lossy().to_string()),
            bundled_exists: bundled.is_some(),
            node_version: detect_node_version_string(),
            npm_version: detect_npm_version_string(),
            policy_path: policy_path.to_string_lossy().to_string(),
            audit_path: audit_path.to_string_lossy().to_string(),
            clients: inspect_client_statuses(&app),
            http: mgr.status(fallback_port),
        })
    })
    .await
    .map_err(|e| format!("探测 MCP 环境失败: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_install(
    app: AppHandle,
    request: McpInstallRequest,
) -> Result<McpInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_dir = match request.install_dir.as_deref().map(str::trim) {
            Some(custom) if !custom.is_empty() => resolve_absolute_user_path(&app, custom)?,
            _ => default_mcp_install_dir(&app)?,
        };
        let target_dir = strip_verbatim_prefix(&target_dir);
        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("创建 MCP 安装目录失败 ({}): {e}", target_dir.display()))?;
        let target_dir = fs::canonicalize(&target_dir)
            .map(|p| strip_verbatim_prefix(&p))
            .unwrap_or(target_dir);

        let source = request.source.trim().to_lowercase();
        let (final_script, version, npm_pkg, sha256, message): (
            PathBuf,
            String,
            Option<String>,
            Option<String>,
            String,
        ) = match source.as_str() {
            "bundled" => {
                let bundled = find_bundled_mcp_script(&app).ok_or_else(|| {
                    "未找到应用内置的 arch-mcp-server.mjs；源码开发态请先执行 npm run build:mcp".to_string()
                })?;
                let bytes = fs::read(&bundled)
                    .map_err(|e| format!("读取内置 MCP 服务端失败: {e}"))?;
                let hash = compute_sha256_hex(&bytes);
                let dest = target_dir.join("arch-mcp-server.mjs");
                let tmp = target_dir.join(format!(".arch-mcp.{}.tmp", std::process::id()));
                fs::write(&tmp, &bytes).map_err(|e| format!("写入 MCP 服务端失败: {e}"))?;
                fs::rename(&tmp, &dest).map_err(|e| {
                    let _ = fs::remove_file(&tmp);
                    format!("落盘 MCP 服务端失败: {e}")
                })?;
                let ver = probe_script_version(&dest).unwrap_or_else(|| APP_PKG_VERSION.to_string());
                (
                    dest,
                    ver.clone(),
                    None,
                    Some(hash),
                    format!("已离线部署内置 MCP Server v{ver}"),
                )
            }
            "github" => {
                let download_url = if let Some(custom_url) = request.github_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let safe = validate_safe_https_url_strict(custom_url)?;
                    if !safe.starts_with("https://github.com/clover-us/arch-workbench/releases/") {
                        return Err("GitHub 下载地址必须位于官方仓库 Releases 路径下".to_string());
                    }
                    safe
                } else if let Some(tag) = request.github_tag.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let safe_tag: String = tag
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
                        .collect();
                    if safe_tag.is_empty() {
                        return Err("无效的 GitHub Release 版本标签".to_string());
                    }
                    format!(
                        "https://github.com/clover-us/arch-workbench/releases/download/{safe_tag}/arch-mcp-server.mjs"
                    )
                } else {
                    "https://github.com/clover-us/arch-workbench/releases/latest/download/arch-mcp-server.mjs"
                        .to_string()
                };

                let tmp = target_dir.join(format!(".arch-mcp-gh.{}.tmp", std::process::id()));
                let mut cmd = Command::new(curl_binary());
                cmd.args([
                    "-fsSL",
                    "--max-time",
                    "60",
                    "-o",
                    &tmp.to_string_lossy(),
                    &download_url,
                ]);
                #[cfg(target_os = "windows")]
                {
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                let out = cmd
                    .output()
                    .map_err(|e| format!("调用 curl 下载 GitHub MCP 产物失败: {e}"))?;
                if !out.status.success() {
                    let _ = fs::remove_file(&tmp);
                    let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(format!(
                        "从 GitHub 拉取失败（{download_url}）：{}",
                        if err_txt.is_empty() { "HTTP 请求错误或对应 Release 未附带 arch-mcp-server.mjs 资产".to_string() } else { err_txt }
                    ));
                }
                let bytes = fs::read(&tmp).map_err(|e| format!("读取下载产物失败: {e}"))?;
                if bytes.len() < 1024 {
                    let _ = fs::remove_file(&tmp);
                    return Err("下载到的文件过小，不是有效的 MCP 服务端脚本".to_string());
                }
                let hash = compute_sha256_hex(&bytes);
                let expected_hash = if let Some(manual) = request
                    .expected_sha256
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let lower = manual.to_lowercase();
                    if lower.len() != 64 || !lower.chars().all(|c| c.is_ascii_hexdigit()) {
                        let _ = fs::remove_file(&tmp);
                        return Err("手动填写的 SHA-256 校验值格式非法（需为 64 位十六进制）".to_string());
                    }
                    Some(lower)
                } else {
                    fetch_release_sha256_for_mcp(&download_url)
                };

                let verify_note = match expected_hash {
                    Some(expected) => {
                        if hash != expected {
                            let _ = fs::remove_file(&tmp);
                            return Err(format!(
                                "SHA-256 完整性校验失败，已中止安装（期望 {expected}，实际 {hash}）"
                            ));
                        }
                        "（SHA-256 校验通过）"
                    }
                    None => "（未在 Release 中检测到 SHA256SUMS.txt）",
                };

                let dest = target_dir.join("arch-mcp-server.mjs");
                fs::rename(&tmp, &dest).map_err(|e| {
                    let _ = fs::remove_file(&tmp);
                    format!("落盘下载的 MCP 服务端失败: {e}")
                })?;
                let ver = probe_script_version(&dest)
                    .or_else(|| request.github_tag.clone())
                    .unwrap_or_else(|| APP_PKG_VERSION.to_string());
                (
                    dest,
                    ver.clone(),
                    None,
                    Some(hash),
                    format!("已从 GitHub Release 拉取并安装 MCP Server v{ver}{verify_note}"),
                )
            }
            "npm" => {
                let npm_bin = resolve_npm_binary()
                    .ok_or_else(|| "未检测到本机 npm，请先安装 Node.js/npm 或切换为内置离线安装".to_string())?;
                let pkg = validate_safe_npm_spec(
                    request
                        .npm_package
                        .as_deref()
                        .unwrap_or(DEFAULT_NPM_MCP_PACKAGE),
                )?;
                let mut cmd = Command::new(&npm_bin);
                cmd.args([
                    "install",
                    "--no-audit",
                    "--no-fund",
                    "--prefix",
                    &target_dir.to_string_lossy(),
                ]);
                if let Some(reg) = request.npm_registry.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let safe_reg = validate_safe_https_url_strict(reg)?;
                    cmd.arg("--registry").arg(safe_reg);
                }
                cmd.arg(&pkg);
                #[cfg(target_os = "windows")]
                {
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                let out = cmd
                    .output()
                    .map_err(|e| format!("执行 npm install 失败: {e}"))?;
                if !out.status.success() {
                    let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(format!("npm 安装包 {pkg} 失败：{err_txt}"));
                }
                let entry = find_npm_installed_mcp_entry(&target_dir).ok_or_else(|| {
                    format!("npm 包 {pkg} 已安装，但未在 node_modules 中找到可执行的 MCP 入口脚本")
                })?;
                let bytes = fs::read(&entry).ok();
                let hash = bytes.as_deref().map(compute_sha256_hex);
                let ver = probe_script_version(&entry).unwrap_or_else(|| "npm".to_string());
                (
                    entry,
                    ver.clone(),
                    Some(pkg.clone()),
                    hash,
                    format!("已通过 npm 安装 {pkg}（v{ver}）"),
                )
            }
            other => return Err(format!("不支持的安装来源: {other}")),
        };

        let shim = generate_shim(&target_dir, &final_script).ok();
        let record = McpInstallRecord {
            source: source.clone(),
            version: version.clone(),
            install_dir: target_dir.to_string_lossy().to_string(),
            script_path: final_script.to_string_lossy().to_string(),
            shim_path: shim.as_ref().map(|p| p.to_string_lossy().to_string()),
            npm_package: npm_pkg,
            sha256,
            installed_at: now_millis(),
        };

        let manifest_json = serde_json::to_string_pretty(&record)
            .map_err(|e| format!("序列化安装清单失败: {e}"))?;
        atomic_write_text(&target_dir.join("manifest.json"), &manifest_json)?;
        atomic_write_text(&install_record_path(&app)?, &manifest_json)?;

        Ok(McpInstallResult {
            ok: true,
            source,
            version,
            install_dir: record.install_dir,
            script_path: record.script_path,
            shim_path: record.shim_path,
            message,
        })
    })
    .await
    .map_err(|e| format!("安装 MCP 任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_uninstall(
    app: AppHandle,
    http_mgr: tauri::State<'_, McpHttpManager>,
    remove_client_configs: bool,
    remove_policy: bool,
) -> Result<(), String> {
    let mgr = http_mgr.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = mgr.stop();

        if remove_client_configs {
            for (client_id, _label, _path) in client_descriptors(&app) {
                let _ = remove_client_entry_sync(&app, &client_id);
            }
        }

        if let Some(rec) = read_install_record(&app) {
            let dir = PathBuf::from(&rec.install_dir);
            for file in [
                dir.join("arch-mcp-server.mjs"),
                dir.join("manifest.json"),
                dir.join(MCP_SHIM_WIN_NAME),
                dir.join(MCP_SHIM_UNIX_NAME),
                dir.join("arch-mcp.cmd"),
                dir.join("arch-mcp"),
                dir.join("package.json"),
                dir.join("package-lock.json"),
            ] {
                if file.is_file() {
                    let _ = fs::remove_file(&file);
                }
            }
            let nm = dir.join("node_modules");
            if nm.is_dir() && rec.source == "npm" {
                let _ = fs::remove_dir_all(&nm);
            }
        }

        if let Ok(rec_path) = install_record_path(&app) {
            if rec_path.is_file() {
                let _ = fs::remove_file(&rec_path);
            }
        }

        if remove_policy {
            if let Ok(p) = policy_file_path(&app) {
                if p.is_file() {
                    let _ = fs::remove_file(&p);
                }
            }
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("卸载 MCP 任务异常: {e}"))?
}

fn sync_client_entry_sync(
    app: &AppHandle,
    client_id: &str,
    transport: &str,
    workspace_dir: Option<&str>,
    read_only: bool,
    http_url: Option<&str>,
    http_token: Option<&str>,
) -> Result<String, String> {
    let (_, _, cfg_path) = client_descriptors(app)
        .into_iter()
        .find(|(id, _, _)| id == client_id)
        .ok_or_else(|| format!("未知 AI 客户端 ID: {client_id}"))?;

    let mut root: serde_json::Value = if cfg_path.is_file() {
        let raw = fs::read_to_string(&cfg_path)
            .map_err(|e| format!("读取客户端配置失败: {e}"))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str(trimmed)
                .map_err(|e| format!("客户端配置文件 JSON 格式损坏，已中止写入以防覆盖: {e}"))?
        }
    } else {
        serde_json::json!({})
    };

    if !root.is_object() {
        return Err("客户端配置文件根节点不是 JSON 对象".to_string());
    }

    // 首次修改前留一份 .arch-bak 备份
    if cfg_path.is_file() {
        let bak = cfg_path.with_extension("json.arch-bak");
        if !bak.exists() {
            let _ = fs::copy(&cfg_path, &bak);
        }
    }

    let resolved_script = if transport == "http" {
        None
    } else {
        read_install_record(app)
            .map(|r| r.script_path)
            .or_else(|| find_bundled_mcp_script(app).map(|p| p.to_string_lossy().to_string()))
            .and_then(|raw| resolve_absolute_user_path(app, &raw).ok())
            .map(|p| p.to_string_lossy().to_string())
    };
    let resolved_workspace = workspace_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|ws| {
            resolve_absolute_user_path(app, ws)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| ws.to_string())
        });

    sync_client_json_value(
        &mut root,
        client_id,
        transport,
        resolved_script.as_deref(),
        resolved_workspace.as_deref(),
        read_only,
        http_url,
        http_token,
    )?;

    let formatted = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("序列化客户端配置失败: {e}"))?;
    atomic_write_text(&cfg_path, &format!("{formatted}\n"))?;
    Ok(cfg_path.to_string_lossy().to_string())
}

fn remove_client_entry_sync(app: &AppHandle, client_id: &str) -> Result<bool, String> {
    let (_, _, cfg_path) = client_descriptors(app)
        .into_iter()
        .find(|(id, _, _)| id == client_id)
        .ok_or_else(|| format!("未知 AI 客户端 ID: {client_id}"))?;
    if !cfg_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&cfg_path)
        .map_err(|e| format!("读取客户端配置失败: {e}"))?;
    let mut root: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析客户端配置失败: {e}"))?;
    let removed = remove_client_json_value(&mut root);
    if removed {
        let formatted = serde_json::to_string_pretty(&root)
            .map_err(|e| format!("序列化客户端配置失败: {e}"))?;
        atomic_write_text(&cfg_path, &format!("{formatted}\n"))?;
    }
    Ok(removed)
}

#[tauri::command]
pub async fn arch_mcp_sync_client_config(
    app: AppHandle,
    client_id: String,
    transport: String,
    workspace_dir: Option<String>,
    read_only: bool,
    http_url: Option<String>,
    http_token: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        sync_client_entry_sync(
            &app,
            &client_id,
            &transport,
            workspace_dir.as_deref(),
            read_only,
            http_url.as_deref(),
            http_token.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("写入客户端配置异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_remove_client_config(
    app: AppHandle,
    client_id: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || remove_client_entry_sync(&app, &client_id))
        .await
        .map_err(|e| format!("移除客户端配置异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_test_connection(
    app: AppHandle,
    transport: String,
    http_url: Option<String>,
    http_token: Option<String>,
) -> Result<McpTestResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        if transport == "http" {
            let url = http_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("http://127.0.0.1:38410/mcp");
            let mut cmd = Command::new(curl_binary());
            cmd.args([
                "-fsS",
                "--max-time",
                "5",
                "-X",
                "POST",
                "-H",
                "Content-Type: application/json",
            ]);
            if let Some(tok) = http_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                cmd.arg("-H").arg(format!("Authorization: Bearer {tok}"));
            }
            cmd.arg("-d")
                .arg(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
                .arg(url);
            #[cfg(target_os = "windows")]
            {
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            let out = cmd.output();
            let latency_ms = start.elapsed().as_millis() as u64;
            return match out {
                Ok(o) if o.status.success() => {
                    let body = String::from_utf8_lossy(&o.stdout);
                    let tool_count = serde_json::from_str::<serde_json::Value>(&body)
                        .ok()
                        .and_then(|v| v.get("result")?.get("tools")?.as_array().map(|a| a.len()));
                    Ok(McpTestResult {
                        ok: true,
                        transport: "http".to_string(),
                        latency_ms,
                        server_version: Some(APP_PKG_VERSION.to_string()),
                        tool_count,
                        prompt_count: None,
                        error: None,
                    })
                }
                Ok(o) => Ok(McpTestResult {
                    ok: false,
                    transport: "http".to_string(),
                    latency_ms,
                    server_version: None,
                    tool_count: None,
                    prompt_count: None,
                    error: Some(
                        String::from_utf8_lossy(&o.stderr)
                            .trim()
                            .to_string(),
                    ),
                }),
                Err(e) => Ok(McpTestResult {
                    ok: false,
                    transport: "http".to_string(),
                    latency_ms,
                    server_version: None,
                    tool_count: None,
                    prompt_count: None,
                    error: Some(format!("HTTP 探测失败: {e}")),
                }),
            };
        }

        // stdio 真实握手探测：initialize + tools/list + prompts/list
        let node_bin = match resolve_node_binary() {
            Some(b) => b,
            None => {
                return Ok(McpTestResult {
                    ok: false,
                    transport: "stdio".to_string(),
                    latency_ms: 0,
                    server_version: None,
                    tool_count: None,
                    prompt_count: None,
                    error: Some("未检测到 Node.js".to_string()),
                });
            }
        };
        let script = read_install_record(&app)
            .map(|r| PathBuf::from(r.script_path))
            .or_else(|| find_bundled_mcp_script(&app));
        let Some(script_path) = script else {
            return Ok(McpTestResult {
                ok: false,
                transport: "stdio".to_string(),
                latency_ms: 0,
                server_version: None,
                tool_count: None,
                prompt_count: None,
                error: Some("未检测到已安装或内置的 MCP 服务端脚本".to_string()),
            });
        };

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&script_path)
            .arg("--hub")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return Ok(McpTestResult {
                    ok: false,
                    transport: "stdio".to_string(),
                    latency_ms: start.elapsed().as_millis() as u64,
                    server_version: None,
                    tool_count: None,
                    prompt_count: None,
                    error: Some(format!("拉起 stdio 进程失败: {e}")),
                });
            }
        };

        if let Some(mut stdin) = child.stdin.take() {
            let payload = concat!(
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{}}\n",
                "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n",
                "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"prompts/list\"}\n",
            );
            let _ = stdin.write_all(payload.as_bytes());
            let _ = stdin.flush();
            drop(stdin);
        }

        let mut server_version = None;
        let mut tool_count = None;
        let mut prompt_count = None;
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().take(5).flatten() {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                    match val.get("id").and_then(|v| v.as_i64()) {
                        Some(1) => {
                            server_version = val
                                .get("result")
                                .and_then(|r| r.get("serverInfo"))
                                .and_then(|i| i.get("version"))
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                        }
                        Some(2) => {
                            tool_count = val
                                .get("result")
                                .and_then(|r| r.get("tools"))
                                .and_then(|t| t.as_array())
                                .map(|a| a.len());
                        }
                        Some(3) => {
                            prompt_count = val
                                .get("result")
                                .and_then(|r| r.get("prompts"))
                                .and_then(|p| p.as_array())
                                .map(|a| a.len());
                        }
                        _ => {}
                    }
                }
            }
        }
        let _ = child.wait();
        let latency_ms = start.elapsed().as_millis() as u64;
        if server_version.is_some() && tool_count.is_some() {
            Ok(McpTestResult {
                ok: true,
                transport: "stdio".to_string(),
                latency_ms,
                server_version,
                tool_count,
                prompt_count,
                error: None,
            })
        } else {
            Ok(McpTestResult {
                ok: false,
                transport: "stdio".to_string(),
                latency_ms,
                server_version,
                tool_count,
                prompt_count,
                error: Some("MCP stdio 握手未返回完整 initialize/tools 响应".to_string()),
            })
        }
    })
    .await
    .map_err(|e| format!("MCP 连通性测试异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_load_policy(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = policy_file_path(&app)?;
        if !path.is_file() {
            return Ok(None);
        }
        fs::read_to_string(&path)
            .map(Some)
            .map_err(|e| format!("读取 MCP 策略文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("读取 MCP 策略任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_save_policy(app: AppHandle, policy_json: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // 校验合法 JSON 后再原子落盘
        let parsed: serde_json::Value = serde_json::from_str(&policy_json)
            .map_err(|e| format!("策略 JSON 非法: {e}"))?;
        let pretty = serde_json::to_string_pretty(&parsed)
            .map_err(|e| format!("序列化策略 JSON 失败: {e}"))?;
        let path = policy_file_path(&app)?;
        atomic_write_text(&path, &format!("{pretty}\n"))
    })
    .await
    .map_err(|e| format!("保存 MCP 策略任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_read_audit_logs(
    app: AppHandle,
    limit: Option<usize>,
) -> Result<Vec<serde_json::Value>, String> {
    let cap = limit.unwrap_or(200).clamp(1, 2000);
    tauri::async_runtime::spawn_blocking(move || {
        let path = audit_file_path(&app)?;
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("读取 MCP 调用记录失败: {e}"))?;
        let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
        let start = lines.len().saturating_sub(cap);
        let mut out = Vec::new();
        for line in lines[start..].iter().rev() {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
                out.push(val);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("读取 MCP 审计日志任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_clear_audit_logs(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = audit_file_path(&app)?;
        if path.is_file() {
            fs::remove_file(&path).map_err(|e| format!("清空 MCP 调用记录失败: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("清空 MCP 审计日志任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_http_start(
    app: AppHandle,
    http_mgr: tauri::State<'_, McpHttpManager>,
    port: u16,
    token: Option<String>,
    read_only: bool,
) -> Result<McpHttpStatus, String> {
    let mgr = http_mgr.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if port < 1024 {
            return Err("本地 HTTP 端口必须在 1024..65535 之间".to_string());
        }
        let script = read_install_record(&app)
            .map(|r| PathBuf::from(r.script_path))
            .or_else(|| find_bundled_mcp_script(&app))
            .ok_or_else(|| "尚未检测到 MCP 服务端脚本，请先在「本地 stdio」安装或执行 build:mcp".to_string())?;
        mgr.start(&script, port, token.as_deref(), read_only)
    })
    .await
    .map_err(|e| format!("启动 HTTP MCP 任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_http_stop(
    http_mgr: tauri::State<'_, McpHttpManager>,
) -> Result<McpHttpStatus, String> {
    let mgr = http_mgr.inner().clone();
    tauri::async_runtime::spawn_blocking(move || Ok(mgr.stop()))
        .await
        .map_err(|e| format!("停止 HTTP MCP 任务异常: {e}"))?
}

#[tauri::command]
pub async fn arch_mcp_http_status(
    app: AppHandle,
    http_mgr: tauri::State<'_, McpHttpManager>,
) -> Result<McpHttpStatus, String> {
    let mgr = http_mgr.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let fallback_port = read_policy_port_fallback(&app);
        Ok(mgr.status(fallback_port))
    })
    .await
    .map_err(|e| format!("查询 HTTP MCP 状态异常: {e}"))?
}

/// 仅供「AI 协作」页签向指定本地代码仓库写入受控协作引导文件（严格白名单路径）
#[tauri::command]
pub async fn arch_write_repo_ai_file(
    repo_root: String,
    relative_path: String,
    content: String,
    append_if_exists: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let allowed = matches!(
            relative_path.as_str(),
            "CLAUDE.md"
                | "AGENTS.md"
                | ".cursor/rules/archweft.mdc"
                | ".cursor/rules/arch-workbench.mdc"
                | ".archignore"
                | ".github/workflows/arch-pr-gate.yml"
        );
        if !allowed {
            return Err(format!("禁止写入白名单外的 AI 协作文件: {relative_path}"));
        }
        let root_path = PathBuf::from(repo_root.trim());
        let repo_dir = if root_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case(".arch"))
            .unwrap_or(false)
        {
            root_path
                .parent()
                .ok_or_else(|| "无法定位代码仓库根目录".to_string())?
                .to_path_buf()
        } else {
            root_path
        };
        if !repo_dir.is_dir() {
            return Err(format!("代码仓库目录不存在: {}", repo_dir.display()));
        }
        let target = repo_dir.join(&relative_path);
        let final_content = if append_if_exists && target.is_file() {
            let prev = fs::read_to_string(&target).unwrap_or_default();
            let marker_pair = [
                ("<!-- archweft:ai-guide:start -->", "<!-- archweft:ai-guide:end -->"),
                ("<!-- arch-workbench:ai-guide:start -->", "<!-- arch-workbench:ai-guide:end -->"),
            ]
            .into_iter()
            .find(|(start_m, end_m)| prev.contains(start_m) && prev.contains(end_m));
            if let Some((start_m, end_m)) = marker_pair {
                // 替换已有托管段落（兼容旧版 arch-workbench 标记自动升级为 archweft）
                if let (Some(start), Some(end)) = (prev.find(start_m), prev.find(end_m)) {
                    let end_idx = end + end_m.len();
                    format!("{}{}{}", &prev[..start], content, &prev[end_idx..])
                } else {
                    format!("{}\n\n{}\n", prev.trim_end(), content)
                }
            } else {
                format!("{}\n\n{}\n", prev.trim_end(), content)
            }
        } else {
            content
        };
        atomic_write_text(&target, &final_content)?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("写入 AI 协作文件异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_npm_spec_rejects_injection_and_accepts_scoped() {
        assert_eq!(
            validate_safe_npm_spec("arch-workbench-mcp@latest").unwrap(),
            "arch-workbench-mcp@latest"
        );
        assert_eq!(
            validate_safe_npm_spec("@arch-workbench/mcp@0.19.0").unwrap(),
            "@arch-workbench/mcp@0.19.0"
        );
        assert!(validate_safe_npm_spec("--global").is_err());
        assert!(validate_safe_npm_spec("pkg; rm -rf /").is_err());
        assert!(validate_safe_npm_spec("../local-pkg").is_err());
        assert!(validate_safe_npm_spec("").is_err());
    }

    #[test]
    fn validate_https_url_rejects_non_https_and_control_chars() {
        assert!(validate_safe_https_url_strict("https://registry.npmmirror.com").is_ok());
        assert!(validate_safe_https_url_strict("http://example.com").is_err());
        assert!(validate_safe_https_url_strict("https://example.com/a\"b").is_err());
        assert!(validate_safe_https_url_strict("https://example.com/a b").is_err());
    }

    #[test]
    fn parse_sha256_sums_extracts_exact_mcp_digest() {
        let digest = "a".repeat(64);
        let sums = format!(
            "1111111111111111111111111111111111111111111111111111111111111111  arch-cli.mjs\n{digest}  *arch-mcp-server.mjs\n"
        );
        assert_eq!(
            parse_sha256_for_asset(&sums, "arch-mcp-server.mjs"),
            Some(digest)
        );
        assert_eq!(parse_sha256_for_asset(&sums, "missing.mjs"), None);
    }

    #[test]
    fn expand_tilde_path_resolves_home_and_normalizes_separators() {
        let home = PathBuf::from(if cfg!(windows) {
            r"C:\Users\demo"
        } else {
            "/home/demo"
        });
        let expanded = expand_tilde_path_with_home("~/.archweft/mcp", &home);
        assert_eq!(expanded, home.join(".archweft").join("mcp"));
        assert!(!expanded.to_string_lossy().contains('~'));

        let bare = expand_tilde_path_with_home("~", &home);
        assert_eq!(bare, home);

        let win_tilde = expand_tilde_path_with_home("~\\.archweft\\mcp", &home);
        assert_eq!(win_tilde, home.join(".archweft").join("mcp"));
    }

    #[test]
    fn client_json_sync_and_remove_preserves_other_servers() {
        let mut root = serde_json::json!({
            "mcpServers": {
                "other-tool": { "command": "npx", "args": ["other"] },
                "arch-workbench": { "command": "node", "args": ["legacy.mjs"] }
            }
        });
        sync_client_json_value(
            &mut root,
            "cursor",
            "stdio",
            Some("C:\\Users\\demo\\.archweft\\mcp\\arch-mcp-server.mjs"),
            None,
            true,
            None,
            None,
        )
        .unwrap();

        assert!(root["mcpServers"]["other-tool"].is_object());
        // 同步时自动迁移旧版 arch-workbench 键为 archweft
        assert!(root["mcpServers"].get("arch-workbench").is_none());
        assert_eq!(root["mcpServers"]["archweft"]["command"], "node");
        assert_eq!(
            root["mcpServers"]["archweft"]["args"],
            serde_json::json!([
                "C:/Users/demo/.archweft/mcp/arch-mcp-server.mjs",
                "--hub",
                "--readonly"
            ])
        );

        // 拒绝写入未展开的 ~ 路径
        assert!(sync_client_json_value(
            &mut root,
            "cursor",
            "stdio",
            Some("~/.archweft/mcp/arch-mcp-server.mjs"),
            None,
            false,
            None,
            None,
        )
        .is_err());

        // 切换为 antigravity HTTP 模式应写入 serverUrl + Authorization header
        sync_client_json_value(
            &mut root,
            "antigravity",
            "http",
            None,
            None,
            false,
            Some("http://127.0.0.1:38410/mcp"),
            Some("tok123"),
        )
        .unwrap();
        assert_eq!(
            root["mcpServers"]["archweft"]["serverUrl"],
            "http://127.0.0.1:38410/mcp"
        );
        assert_eq!(
            root["mcpServers"]["archweft"]["headers"]["Authorization"],
            "Bearer tok123"
        );

        // 移除仅删除 archweft，保留 other-tool
        assert!(remove_client_json_value(&mut root));
        assert!(root["mcpServers"].get("archweft").is_none());
        assert!(root["mcpServers"]["other-tool"].is_object());
        assert!(!remove_client_json_value(&mut root));
    }
}
