#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct InstallerSession {
    busy: bool,
    installed_exe: Option<PathBuf>,
    pending_uninstall_dir: Option<PathBuf>,
}

struct InstallerState(Mutex<InstallerSession>);

impl InstallerState {
    fn new() -> Self {
        Self(Mutex::new(InstallerSession {
            busy: false,
            installed_exe: None,
            pending_uninstall_dir: None,
        }))
    }
}

const APP_DISPLAY_NAME: &str = "ArchWeft";
const APP_EXE_NAME: &str = "ArchWeft.exe";
const UNINSTALLER_EXE_NAME: &str = "Uninstall ArchWeft.exe";
const LEGACY_APP_DISPLAY_NAME: &str = "Arch Workbench";
const LEGACY_APP_EXE_NAME: &str = "Arch Workbench.exe";
const LEGACY_UNINSTALLER_EXE_NAME: &str = "Uninstall Arch Workbench.exe";
#[cfg(target_os = "windows")]
const UNINSTALL_REG_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\ArchWeft";
#[cfg(target_os = "windows")]
const LEGACY_UNINSTALL_REG_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Arch Workbench";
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

#[cfg(target_os = "windows")]
fn read_hkcu_reg_sz(subkey: &str, value_name: &str) -> Option<String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const RRF_RT_REG_SZ: u32 = 0x0000_0002;
    const RRF_RT_REG_EXPAND_SZ: u32 = 0x0000_0004;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            hkey: isize,
            lp_sub_key: *const u16,
            lp_value: *const u16,
            dw_flags: u32,
            pdw_type: *mut u32,
            pv_data: *mut std::ffi::c_void,
            pcb_data: *mut u32,
        ) -> i32;
    }

    let to_wide = |s: &str| -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    };
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let mut byte_len: u32 = 0;

    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            value_w.as_ptr(),
            flags,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut byte_len,
        )
    };
    if status != 0 || byte_len < 2 {
        return None;
    }

    let mut buf: Vec<u16> = vec![0; (byte_len as usize).div_ceil(2)];
    let mut out_len = (buf.len() * 2) as u32;
    let status2 = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            value_w.as_ptr(),
            flags,
            std::ptr::null_mut(),
            buf.as_mut_ptr() as *mut std::ffi::c_void,
            &mut out_len,
        )
    };
    if status2 != 0 {
        return None;
    }
    let nul_pos = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let decoded = String::from_utf16_lossy(&buf[..nul_pos]).trim().to_string();
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

fn detect_registry_install_dir() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        // 原生 Win32 RegGetValueW 毫秒级直读注册表（零 PowerShell 冷启动延迟，彻底杜绝首帧竞态空路径）
        for subkey in [UNINSTALL_REG_SUBKEY, LEGACY_UNINSTALL_REG_SUBKEY] {
            if let Some(loc) = read_hkcu_reg_sz(subkey, "InstallLocation") {
                if PathBuf::from(&loc).is_dir() {
                    return Some(loc);
                }
            }
        }
    }
    None
}

fn detect_existing_install_dir() -> Option<String> {
    if detect_is_uninstall_mode() {
        if let Ok(curr) = env::current_exe() {
            if let Some(parent) = curr.parent() {
                if parent.join(APP_EXE_NAME).exists() || parent.join(LEGACY_APP_EXE_NAME).exists() {
                    return Some(parent.to_string_lossy().to_string());
                }
            }
        }
    }
    if let Some(reg_dir) = detect_registry_install_dir() {
        return Some(reg_dir);
    }
    let def = default_install_dir();
    if def.join(APP_EXE_NAME).exists() || def.join(LEGACY_APP_EXE_NAME).exists() {
        return Some(def.to_string_lossy().to_string());
    }
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        if !local_app_data.trim().is_empty() {
            let legacy_def = PathBuf::from(local_app_data).join(LEGACY_APP_DISPLAY_NAME);
            if legacy_def.join(LEGACY_APP_EXE_NAME).exists()
                || legacy_def.join(APP_EXE_NAME).exists()
            {
                return Some(legacy_def.to_string_lossy().to_string());
            }
        }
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
    // PowerShell 5.1 会把 ASCII 单引号与 Unicode 弯引号（U+2018..U+201B）均视为字符串定界符
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        if matches!(ch, '\r' | '\n' | '\0') {
            continue;
        }
        if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push('\'');
            out.push('\'');
        } else {
            out.push(ch);
        }
    }
    out
}

fn is_dangerous_root_or_system_dir(dir: &Path) -> bool {
    let normal_count = dir
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
        .count();
    if normal_count == 0 {
        return true;
    }
    let norm = dir.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
    for env_key in ["USERPROFILE", "LOCALAPPDATA", "APPDATA", "SYSTEMROOT", "WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)"] {
        if let Ok(val) = env::var(env_key) {
            let env_norm = val.trim_end_matches(['\\', '/']).to_lowercase();
            if !env_norm.is_empty() && norm == env_norm {
                return true;
            }
        }
    }
    false
}

fn validate_safe_uninstall_dir(candidate: &Path) -> Result<PathBuf, String> {
    if !candidate.exists() || !candidate.is_dir() {
        return Err("未找到有效的安装目录".to_string());
    }
    let canon = fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    if is_dangerous_root_or_system_dir(&canon) {
        return Err(format!("安全阻断：拒绝卸载受保护的系统或用户根目录 {}", canon.display()));
    }
    // 必须具备本应用受管安装标志之一（兼容旧版 Arch Workbench 文件名），防止误删任意用户目录
    let has_marker = canon.join(APP_EXE_NAME).exists()
        || canon.join(UNINSTALLER_EXE_NAME).exists()
        || canon.join(LEGACY_APP_EXE_NAME).exists()
        || canon.join(LEGACY_UNINSTALLER_EXE_NAME).exists()
        || canon.join(MCP_DIR_NAME).join(MCP_SCRIPT_NAME).exists()
        || canon.join(CLI_DIR_NAME).join(CLI_SCRIPT_NAME).exists();
    if !has_marker {
        return Err(format!(
            "安全阻断：目录 {} 中未检测到 ArchWeft 安装文件，已取消卸载",
            canon.display()
        ));
    }
    Ok(canon)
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
         $s.Description = 'ArchWeft - Structure as warp, views as weft'; \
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

fn desktop_shortcut_path_for(name: &str) -> Option<PathBuf> {
    if let Some(real_desktop) = resolve_windows_known_folder("Desktop") {
        return Some(real_desktop.join(format!("{name}.lnk")));
    }
    env::var("USERPROFILE")
        .ok()
        .map(|u| PathBuf::from(u).join("Desktop").join(format!("{name}.lnk")))
}

fn desktop_shortcut_path() -> Option<PathBuf> {
    desktop_shortcut_path_for(APP_DISPLAY_NAME)
}

fn start_menu_shortcut_path_for(name: &str) -> Option<PathBuf> {
    if let Some(real_programs) = resolve_windows_known_folder("Programs") {
        return Some(real_programs.join(name).join(format!("{name}.lnk")));
    }
    env::var("APPDATA").ok().map(|a| {
        PathBuf::from(a)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join(name)
            .join(format!("{name}.lnk"))
    })
}

fn start_menu_shortcut_path() -> Option<PathBuf> {
    start_menu_shortcut_path_for(APP_DISPLAY_NAME)
}

fn remove_legacy_shortcuts() {
    if let Some(legacy_desktop) = desktop_shortcut_path_for(LEGACY_APP_DISPLAY_NAME) {
        let _ = fs::remove_file(legacy_desktop);
    }
    if let Some(legacy_start) = start_menu_shortcut_path_for(LEGACY_APP_DISPLAY_NAME) {
        let _ = fs::remove_file(&legacy_start);
        if let Some(parent) = legacy_start.parent() {
            let _ = fs::remove_dir(parent);
        }
    }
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
        "$legacyKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Arch Workbench'; \
         if (Test-Path $legacyKey) {{ Remove-Item -Path $legacyKey -Recurse -Force }}; \
         $key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ArchWeft'; \
         New-Item -Path $key -Force | Out-Null; \
         Set-ItemProperty -Path $key -Name 'DisplayName' -Value 'ArchWeft · 织构'; \
         Set-ItemProperty -Path $key -Name 'DisplayVersion' -Value '{ver_esc}'; \
         Set-ItemProperty -Path $key -Name 'Publisher' -Value 'ArchWeft'; \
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
    let script = "$keys = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ArchWeft', 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Arch Workbench'); \
                  foreach ($key in $keys) { if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force } }";
    run_powershell_hidden(script)
}

#[cfg(target_os = "windows")]
fn register_cli_dir_in_user_path(cli_dir: &Path) -> Result<(), String> {
    let dir_str = cli_dir
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_string();
    if dir_str.is_empty() {
        return Ok(());
    }
    let dir_esc = escape_ps_single_quoted(&dir_str);
    // 保留 REG_EXPAND_SZ 原样（不把 %USERPROFILE% 静态展开），去重追加并广播 WM_SETTINGCHANGE 使新终端即刻生效
    let script = format!(
        "$target = '{dir_esc}'; \
         $regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); \
         if ($null -eq $regKey) {{ exit 0 }}; \
         try {{ \
           $raw = [string]$regKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); \
           $parts = @($raw -split ';' | Where-Object {{ $_.Trim() -ne '' }}); \
           $exists = $false; \
           foreach ($p in $parts) {{ \
             if ($p.Trim().TrimEnd('\\', '/').ToLowerInvariant() -eq $target.ToLowerInvariant()) {{ $exists = $true; break }} \
           }}; \
           if (-not $exists) {{ \
             $next = if ($parts.Count -eq 0) {{ $target }} else {{ ($parts + $target) -join ';' }}; \
             $regKey.SetValue('Path', $next, [Microsoft.Win32.RegistryValueKind]::ExpandString); \
             Add-Type -Namespace Win32 -Name NativeEnv -MemberDefinition '[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);' -ErrorAction SilentlyContinue; \
             $res = [UIntPtr]::Zero; \
             [Win32.NativeEnv]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 0x0002, 1000, [ref]$res) | Out-Null; \
           }} \
         }} finally {{ $regKey.Close() }}"
    );
    run_powershell_hidden(&script)
}

#[cfg(not(target_os = "windows"))]
fn register_cli_dir_in_user_path(_cli_dir: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn unregister_cli_dir_from_user_path(cli_dir: &Path) -> Result<(), String> {
    let dir_str = cli_dir
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_string();
    if dir_str.is_empty() {
        return Ok(());
    }
    let dir_esc = escape_ps_single_quoted(&dir_str);
    let script = format!(
        "$target = '{dir_esc}'; \
         $regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); \
         if ($null -eq $regKey) {{ exit 0 }}; \
         try {{ \
           $raw = [string]$regKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); \
           $parts = @($raw -split ';' | Where-Object {{ $_.Trim() -ne '' }}); \
           $filtered = @($parts | Where-Object {{ $_.Trim().TrimEnd('\\', '/').ToLowerInvariant() -ne $target.ToLowerInvariant() }}); \
           if ($filtered.Count -ne $parts.Count) {{ \
             $next = $filtered -join ';'; \
             $regKey.SetValue('Path', $next, [Microsoft.Win32.RegistryValueKind]::ExpandString); \
             Add-Type -Namespace Win32 -Name NativeEnv -MemberDefinition '[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);' -ErrorAction SilentlyContinue; \
             $res = [UIntPtr]::Zero; \
             [Win32.NativeEnv]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 0x0002, 1000, [ref]$res) | Out-Null; \
           }} \
         }} finally {{ $regKey.Close() }}"
    );
    run_powershell_hidden(&script)
}

#[cfg(not(target_os = "windows"))]
fn unregister_cli_dir_from_user_path(_cli_dir: &Path) -> Result<(), String> {
    Ok(())
}

fn terminate_running_app() {
    #[cfg(target_os = "windows")]
    {
        for image_name in [APP_EXE_NAME, LEGACY_APP_EXE_NAME, "arch-workbench-desktop.exe"] {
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
    let pid = std::process::id();
    let backup_path = target_path.with_extension(format!("bak.{pid}"));
    let mut last_err: Option<std::io::Error> = None;

    for attempt in 0..10 {
        // 先尝试原子备份原文件，避免先删后替换失败导致原主程序丢失
        let backed_up = if target_path.exists() {
            let _ = fs::remove_file(&backup_path);
            fs::rename(target_path, &backup_path).is_ok()
        } else {
            false
        };

        match fs::rename(tmp_path, target_path) {
            Ok(()) => {
                if backed_up {
                    let _ = fs::remove_file(&backup_path);
                }
                return Ok(());
            }
            Err(e) => {
                if backed_up && !target_path.exists() {
                    let _ = fs::rename(&backup_path, target_path);
                }
                last_err = Some(e);
                if attempt < 9 {
                    std::thread::sleep(std::time::Duration::from_millis(160));
                }
            }
        }
    }
    let _ = fs::remove_file(tmp_path);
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
        let mut dialog = rfd::FileDialog::new().set_title("选择 ArchWeft 安装目录");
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
            // 仅当所选目录本身就是 ArchWeft / 旧版 Arch Workbench 目录或已存在主程序时才直接复用，避免污染含 "arch" 字样的个人项目文件夹
            if folder_name == "archweft"
                || folder_name == "arch workbench"
                || folder_name == "arch-workbench"
                || p.join(APP_EXE_NAME).exists()
                || p.join(LEGACY_APP_EXE_NAME).exists()
            {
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
    state: State<'_, InstallerState>,
    options: InstallOptions,
) -> Result<InstallResult, String> {
    {
        let mut guard = state.0.lock().map_err(|_| "安装器状态锁异常".to_string())?;
        if guard.busy {
            return Err("安装任务正在进行中，请稍候".to_string());
        }
        guard.busy = true;
    }

    let app_clone = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let previous_install_dir = detect_existing_install_dir();
        let trimmed = options.install_dir.trim();
        let resolved_dir = if trimmed.is_empty() {
            previous_install_dir
                .clone()
                .unwrap_or_else(|| default_install_dir().to_string_lossy().to_string())
        } else {
            trimmed.to_string()
        };
        if resolved_dir.trim().is_empty() {
            return Err("安装路径不能为空".to_string());
        }
        let install_dir = PathBuf::from(&resolved_dir);
        if is_dangerous_root_or_system_dir(&install_dir) {
            return Err("不支持安装到盘符根目录或受保护的系统根目录，请选择专用子目录".to_string());
        }

        emit_progress(&app_clone, 10, "正在校验安装目录权限…");
        fs::create_dir_all(&install_dir)
            .map_err(|e| format!("无法创建安装目录 {}: {e}", install_dir.display()))?;
        let pid = std::process::id();
        let probe_file = install_dir.join(format!(".arch-write-probe-{pid}.tmp"));
        File::create(&probe_file)
            .map_err(|e| format!("安装目录不可写（请更换为当前用户可写目录）: {e}"))?;
        let _ = fs::remove_file(&probe_file);

        // 确认目标目录可写后再关闭旧进程，避免权限失败还误杀正在运行的实例
        emit_progress(&app_clone, 16, "正在关闭运行中的 ArchWeft…");
        terminate_running_app();

        // 解压核心主程序到目标目录（采用带 PID 临时文件 + 备份原子替换）
        emit_progress(&app_clone, 28, "正在解压 ArchWeft 核心程序…");
        let target_exe = install_dir.join(APP_EXE_NAME);
        let tmp_exe = install_dir.join(format!("{APP_EXE_NAME}.{pid}.tmp"));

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
                emit_progress(&app_clone, pct, "正在解压 ArchWeft 核心程序…");
            }
        }
        out_file.sync_all().map_err(|e| format!("同步磁盘失败: {e}"))?;
        drop(out_file);

        replace_file_with_retry(&tmp_exe, &target_exe, "替换主程序文件失败")?;

        // 清理同目录下旧版 Arch Workbench / NSIS 遗留二进制，避免目录内并存多套 exe
        for legacy_file in [
            LEGACY_APP_EXE_NAME,
            LEGACY_UNINSTALLER_EXE_NAME,
            "arch-workbench-desktop.exe",
        ] {
            let legacy_path = install_dir.join(legacy_file);
            if legacy_path.exists() {
                let _ = fs::remove_file(&legacy_path);
            }
        }

        // 释放内置本地 MCP Server 单文件到 <installDir>/mcp/arch-mcp-server.mjs
        emit_progress(&app_clone, 74, "正在安装内置本地 MCP Server…");
        let mcp_dir = install_dir.join(MCP_DIR_NAME);
        fs::create_dir_all(&mcp_dir)
            .map_err(|e| format!("创建内置 MCP 目录失败: {e}"))?;
        let target_mcp = mcp_dir.join(MCP_SCRIPT_NAME);
        let tmp_mcp = mcp_dir.join(format!("arch-mcp-server.mjs.{pid}.tmp"));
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
        let tmp_cli = cli_dir.join(format!("arch-cli.mjs.{pid}.tmp"));
        let mut cli_decoder = GzDecoder::new(CLI_PAYLOAD_GZ);
        let mut cli_out =
            File::create(&tmp_cli).map_err(|e| format!("无法写入内置 CLI 文件: {e}"))?;
        let cli_written = std::io::copy(&mut cli_decoder, &mut cli_out)
            .map_err(|e| format!("解压内置 CLI 失败: {e}"))?;
        cli_out.sync_all().map_err(|e| format!("同步 CLI 文件失败: {e}"))?;
        drop(cli_out);
        replace_file_with_retry(&tmp_cli, &target_cli, "替换内置 CLI 文件失败")?;
        fs::write(
            cli_dir.join("arch.cmd"),
            "@echo off\r\nnode \"%~dp0arch-cli.mjs\" %*\r\n",
        )
        .map_err(|e| format!("写入 arch.cmd 启动脚本失败: {e}"))?;
        fs::write(
            cli_dir.join("archweft.cmd"),
            "@echo off\r\nnode \"%~dp0arch-cli.mjs\" %*\r\n",
        )
        .map_err(|e| format!("写入 archweft.cmd 启动脚本失败: {e}"))?;
        // 自动将 <installDir>\cli 注册到当前用户 PATH，并清理旧安装目录遗留 PATH（不阻断主安装流程）
        if let Some(prev_dir_str) = previous_install_dir {
            let prev_dir = PathBuf::from(&prev_dir_str);
            if prev_dir.to_string_lossy().to_lowercase()
                != install_dir.to_string_lossy().to_lowercase()
            {
                let _ = unregister_cli_dir_from_user_path(&prev_dir.join(CLI_DIR_NAME));
            }
        }
        let _ = register_cli_dir_in_user_path(&cli_dir);

        // 复制自身为卸载程序（支持系统应用列表一键卸载）
        emit_progress(&app_clone, 82, "正在配置卸载程序与快捷方式…");
        let uninstaller_exe = install_dir.join(UNINSTALLER_EXE_NAME);
        if let Ok(curr_exe) = env::current_exe() {
            let curr_canon = fs::canonicalize(&curr_exe).unwrap_or(curr_exe);
            let uninst_canon = fs::canonicalize(&uninstaller_exe).unwrap_or_else(|_| uninstaller_exe.clone());
            if curr_canon.to_string_lossy().to_lowercase()
                != uninst_canon.to_string_lossy().to_lowercase()
            {
                let tmp_uninst = install_dir.join(format!("{UNINSTALLER_EXE_NAME}.{pid}.tmp"));
                fs::copy(&curr_canon, &tmp_uninst)
                    .map_err(|e| format!("复制卸载程序失败: {e}"))?;
                replace_file_with_retry(&tmp_uninst, &uninstaller_exe, "更新卸载程序失败")?;
            }
        }

        // 覆盖升级时清理旧版 "Arch Workbench" 快捷方式，统一迁移至 "ArchWeft"
        remove_legacy_shortcuts();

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
        Ok((
            target_exe.clone(),
            InstallResult {
                install_dir: install_dir.to_string_lossy().to_string(),
                exe_path: target_exe.to_string_lossy().to_string(),
            },
        ))
    })
    .await
    .map_err(|e| format!("安装任务异常中止: {e}"))?;

    if let Ok(mut guard) = state.0.lock() {
        guard.busy = false;
        if let Ok((ref exe, _)) = result {
            guard.installed_exe = Some(exe.clone());
        }
    }

    result.map(|(_, res)| res)
}

#[tauri::command]
async fn installer_run_uninstall(
    app: AppHandle,
    state: State<'_, InstallerState>,
    install_dir: String,
) -> Result<(), String> {
    {
        let mut guard = state.0.lock().map_err(|_| "卸载器状态锁异常".to_string())?;
        if guard.busy {
            return Err("卸载任务正在进行中，请稍候".to_string());
        }
        guard.busy = true;
    }

    // 优先使用后端探测到的受控安装目录，拒绝前端随意传入未校验目录
    let trusted_dir = detect_existing_install_dir()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(install_dir.trim()));

    let app_clone = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let dir = validate_safe_uninstall_dir(&trusted_dir)?;

        emit_progress(&app_clone, 25, "正在关闭运行中的 ArchWeft…");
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
        remove_legacy_shortcuts();

        // 仅精确删除受管白名单文件与目录，绝不使用 rd /s /q 递归删除整个安装目录！
        emit_progress(&app_clone, 80, "正在移除受管程序文件与注册表项…");
        for managed_file in [APP_EXE_NAME, LEGACY_APP_EXE_NAME, "arch-workbench-desktop.exe"] {
            let p = dir.join(managed_file);
            if p.exists() {
                let _ = fs::remove_file(&p);
            }
        }
        // 仅删除安装器自己释放的受管文件；目录内若有用户文件则保留目录（绝不整目录递归删除）
        for (managed_dir, managed_files) in [
            (MCP_DIR_NAME, &[MCP_SCRIPT_NAME][..]),
            (CLI_DIR_NAME, &[CLI_SCRIPT_NAME, "arch.cmd", "archweft.cmd"][..]),
        ] {
            let dir_path = dir.join(managed_dir);
            if !dir_path.is_dir() {
                continue;
            }
            for file_name in managed_files {
                let p = dir_path.join(file_name);
                if p.is_file() {
                    let _ = fs::remove_file(&p);
                }
            }
            let empty = fs::read_dir(&dir_path)
                .map(|mut entries| entries.next().is_none())
                .unwrap_or(false);
            if empty {
                let _ = fs::remove_dir(&dir_path);
            }
        }
        let _ = unregister_cli_dir_from_user_path(&dir.join(CLI_DIR_NAME));
        remove_windows_uninstall_reg()?;

        emit_progress(&app_clone, 100, "卸载完成");
        Ok::<PathBuf, String>(dir)
    })
    .await
    .map_err(|e| format!("卸载任务异常: {e}"))?;

    if let Ok(mut guard) = state.0.lock() {
        guard.busy = false;
        if let Ok(ref dir) = res {
            guard.pending_uninstall_dir = Some(dir.clone());
        }
    }

    res.map(|_| ())
}

#[cfg(target_os = "windows")]
fn schedule_safe_self_cleanup_on_exit(dir: &Path) {
    // 推迟到进程退出瞬间，通过 PowerShell 等待当前 PID 退出后，仅删除受管的 Uninstall.exe
    // 并在目录完全为空时才尝试非递归删除空目录（若用户放了 .arch/ 或其他文件，完整保留！）
    let uninst_path = dir.join(UNINSTALLER_EXE_NAME);
    let legacy_uninst_path = dir.join(LEGACY_UNINSTALLER_EXE_NAME);
    let uninst_esc = escape_ps_single_quoted(&uninst_path.to_string_lossy());
    let legacy_uninst_esc = escape_ps_single_quoted(&legacy_uninst_path.to_string_lossy());
    let dir_esc = escape_ps_single_quoted(&dir.to_string_lossy());
    let pid = std::process::id();
    let script = format!(
        "for ($i = 0; $i -lt 40; $i++) {{ \
            if (-not (Get-Process -Id {pid} -ErrorAction SilentlyContinue)) {{ break }} \
            Start-Sleep -Milliseconds 250 \
         }}; \
         if (Test-Path -LiteralPath '{uninst_esc}') {{ Remove-Item -LiteralPath '{uninst_esc}' -Force -ErrorAction SilentlyContinue }}; \
         if (Test-Path -LiteralPath '{legacy_uninst_esc}') {{ Remove-Item -LiteralPath '{legacy_uninst_esc}' -Force -ErrorAction SilentlyContinue }}; \
         if (Test-Path -LiteralPath '{dir_esc}') {{ \
            $rest = Get-ChildItem -LiteralPath '{dir_esc}' -Force -ErrorAction SilentlyContinue; \
            if (-not $rest) {{ Remove-Item -LiteralPath '{dir_esc}' -ErrorAction SilentlyContinue }} \
         }}"
    );
    let _ = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

#[tauri::command]
fn installer_finish(
    app: AppHandle,
    state: State<'_, InstallerState>,
    launch_now: bool,
) -> Result<(), String> {
    let target_exe = state
        .0
        .lock()
        .ok()
        .and_then(|g| g.installed_exe.clone());

    if launch_now {
        let Some(exe) = target_exe else {
            return Err("尚未完成安装，无法启动主程序".to_string());
        };
        if !exe.exists() {
            return Err(format!("未找到主程序：{}", exe.display()));
        }
        let mut cmd = Command::new(&exe);
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        cmd.spawn().map_err(|e| format!("启动主程序失败: {e}"))?;
    }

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
fn installer_close(app: AppHandle, state: State<'_, InstallerState>) {
    let (busy, pending_dir) = state
        .0
        .lock()
        .map(|g| (g.busy, g.pending_uninstall_dir.clone()))
        .unwrap_or((false, None));
    if busy {
        return;
    }
    #[cfg(target_os = "windows")]
    if let Some(dir) = pending_dir {
        schedule_safe_self_cleanup_on_exit(&dir);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = pending_dir;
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
        .manage(InstallerState::new())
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
            installer_minimize,
            installer_close,
            installer_start_drag,
            installer_show_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ArchWeft Setup");
}
