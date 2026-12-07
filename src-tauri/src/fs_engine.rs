use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);
const SELF_DELETE_ECHO_TTL_MS: u64 = 1500;
const MAX_WATCHER_READ_RETRIES: u8 = 3;

fn git_command(repo_root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(repo_root);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

const DEBOUNCE_MS: u64 = 150;

/// 规范化 Windows `\\?\` 长路径前缀，避免 canonicalize 与 notify 回调路径前缀不一致导致热重载被丢弃
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let raw = path.to_string_lossy();
        if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{stripped}"));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

fn component_eq_platform(a: &Component<'_>, b: &Component<'_>) -> bool {
    #[cfg(target_os = "windows")]
    {
        a.as_os_str().to_string_lossy().to_lowercase()
            == b.as_os_str().to_string_lossy().to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

fn strip_arch_prefix(full_path: &Path, arch_root: &Path) -> Option<String> {
    let norm_full = strip_verbatim_prefix(full_path);
    let norm_root = strip_verbatim_prefix(arch_root);
    if let Ok(rel) = norm_full.strip_prefix(&norm_root) {
        return Some(rel.to_string_lossy().replace('\\', "/"));
    }
    // 使用 Path::components() 逐段安全比对，杜绝 Windows 下 Unicode 大小写字节长度差异导致的切片 panic
    let full_comps: Vec<Component<'_>> = norm_full.components().collect();
    let root_comps: Vec<Component<'_>> = norm_root.components().collect();
    if root_comps.is_empty() || full_comps.len() < root_comps.len() {
        return None;
    }
    for (fc, rc) in full_comps.iter().zip(root_comps.iter()) {
        if !component_eq_platform(fc, rc) {
            return None;
        }
    }
    let mut rel_parts = Vec::new();
    for comp in &full_comps[root_comps.len()..] {
        match comp {
            Component::Normal(seg) => rel_parts.push(seg.to_string_lossy().to_string()),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(rel_parts.join("/"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredWorkspace {
    pub arch_dir: String,
    pub repo_root: String,
    pub relative_path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalChangeEvent {
    pub path: String,
    pub content: String,
    pub sha256: String,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusInfo {
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub dirty_files: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspaceResponse {
    pub root_dir: String,
    pub files: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileResponse {
    pub sha256: String,
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

/// 严格校验并规范化相对 `.arch/` 的正斜杠路径，阻断目录穿越、绝对路径、盘符、空字符与 NTFS ADS
pub fn normalize_rel_path(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim().replace('\\', "/");
    let bytes = cleaned.as_bytes();
    if cleaned.is_empty()
        || cleaned.contains('\0')
        || cleaned.contains(':')
        || cleaned.starts_with('/')
        || (bytes.len() >= 2 && bytes[1] == b':')
    {
        return Err(format!("非法工作区路径（禁止绝对路径、盘符或特殊字符）：{raw}"));
    }

    let mut normalized_parts = Vec::new();
    for seg in cleaned.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("非法工作区路径（禁止目录穿越）：{raw}"));
        }
        normalized_parts.push(seg);
    }

    Ok(normalized_parts.join("/"))
}

struct WatcherHandle {
    _watcher: RecommendedWatcher,
    stop_flag: Arc<AtomicBool>,
    wake_tx: mpsc::Sender<()>,
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        let _ = self.wake_tx.send(());
    }
}

struct InnerState {
    arch_dir: Option<PathBuf>,
    repo_root: Option<PathBuf>,
    git_location: Option<Option<(PathBuf, String)>>,
    last_written_hash: HashMap<String, String>,
    self_deleted_paths: HashMap<String, Instant>,
    watcher_generation: u64,
    watcher: Option<WatcherHandle>,
}

/// 纯 Rust 本地文件系统引擎：
/// - 原子写盘（唯一 tmp -> sync_all/fsync -> rename）
/// - notify 监听 + 150ms 防抖 + SHA-256 防回声协议（含外部回滚同步与自删抑制）
/// - 原生 Git 分支与 HEAD 基线读取
#[derive(Clone)]
pub struct FsEngine {
    inner: Arc<Mutex<InnerState>>,
}

impl FsEngine {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(InnerState {
                arch_dir: None,
                repo_root: None,
                git_location: None,
                last_written_hash: HashMap::new(),
                self_deleted_paths: HashMap::new(),
                watcher_generation: 0,
                watcher: None,
            })),
        }
    }

    /// 查找默认工作区路径（当前目录或父目录中存在 `.arch/` 的目录）
    pub fn find_default_workspace_dir() -> Option<String> {
        let cwd = std::env::current_dir().ok()?;
        let candidates = [Some(cwd.as_path()), cwd.parent()];
        for candidate in candidates.into_iter().flatten() {
            let arch = candidate.join(".arch");
            if arch.is_dir() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
        None
    }

    /// 返回推荐的全局默认工作空间根目录（优先沿用已存在的 ArchWorkbench，新用户默认 Documents/ArchWeft）
    pub fn recommended_workspace_root() -> Option<String> {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)?;
        let docs = home.join("Documents");
        let base = if docs.is_dir() { docs } else { home };
        let legacy = base.join("ArchWorkbench");
        let root = if legacy.is_dir() {
            legacy
        } else {
            base.join("ArchWeft")
        };
        Some(strip_verbatim_prefix(&root).to_string_lossy().to_string())
    }

    /// 将任意项目名规整为安全的跨平台文件夹名（保留中英文与数字，去除路径分隔与 Windows 保留字符）
    pub fn sanitize_project_folder_name(raw: &str) -> String {
        let mut out = String::new();
        let mut prev_sep = false;
        for ch in raw.trim().chars() {
            let forbidden = matches!(
                ch,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'
            ) || ch.is_control();
            if forbidden || ch.is_whitespace() {
                if !out.is_empty() && !prev_sep {
                    out.push('-');
                    prev_sep = true;
                }
            } else {
                out.push(ch);
                prev_sep = false;
            }
        }
        let cleaned = out.trim_matches(|c: char| c == '-' || c == '.' || c == ' ');
        if cleaned.is_empty() {
            return "arch-project".to_string();
        }
        let upper = cleaned.to_ascii_uppercase();
        let reserved_win = matches!(
            upper.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        );
        let truncated: String = cleaned.chars().take(64).collect();
        if reserved_win {
            format!("proj-{truncated}")
        } else {
            truncated
        }
    }

    /// 校验并按需创建默认工作空间根目录
    pub fn ensure_workspace_root(workspace_root: &str) -> Result<String, String> {
        let trimmed = workspace_root.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err("默认工作空间路径不能为空".to_string());
        }
        let path = PathBuf::from(trimmed);
        if !path.is_absolute() {
            return Err("默认工作空间路径必须为绝对路径".to_string());
        }
        if path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
        {
            return Err("默认工作空间路径不允许包含 .. 上级目录段".to_string());
        }
        fs::create_dir_all(&path)
            .map_err(|e| format!("无法创建默认工作空间目录 {trimmed}: {e}"))?;
        let canonical = fs::canonicalize(&path)
            .map(|p| strip_verbatim_prefix(&p))
            .unwrap_or(path);
        Ok(canonical.to_string_lossy().to_string())
    }

    /// 在默认工作空间根目录下为新项目分配不重名的专属子目录（绝不覆盖已有项目）
    pub fn prepare_project_dir(workspace_root: &str, project_name: &str) -> Result<String, String> {
        let root_str = Self::ensure_workspace_root(workspace_root)?;
        let root_path = PathBuf::from(&root_str);
        let base_folder = Self::sanitize_project_folder_name(project_name);

        for idx in 1..=999usize {
            let folder = if idx == 1 {
                base_folder.clone()
            } else {
                format!("{base_folder}-{idx}")
            };
            let candidate = root_path.join(&folder);
            if !candidate.exists() {
                fs::create_dir_all(&candidate)
                    .map_err(|e| format!("创建项目目录失败 {}: {e}", candidate.display()))?;
                let canonical = fs::canonicalize(&candidate)
                    .map(|p| strip_verbatim_prefix(&p))
                    .unwrap_or(candidate);
                return Ok(canonical.to_string_lossy().to_string());
            }
        }
        Err("默认工作空间中同名项目过多，请更换项目名称或手动选择目录".to_string())
    }

    /// 向下扫描指定目录内包含的所有 `.arch/` 子工作区（最多 4 层，自动跳过构建与依赖目录）
    pub fn discover_workspaces(search_root: &str) -> Vec<DiscoveredWorkspace> {
        let input = PathBuf::from(search_root);
        let abs_root = fs::canonicalize(&input)
            .map(|p| strip_verbatim_prefix(&p))
            .unwrap_or(input);
        let mut results = Vec::new();
        discover_workspaces_recursive(&abs_root, &abs_root, 0, &mut results);
        results.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
        results
    }

    pub fn open_workspace<F>(
        &self,
        root_dir: &str,
        on_external_change: F,
    ) -> Result<OpenWorkspaceResponse, String>
    where
        F: Fn(ExternalChangeEvent) + Send + Sync + 'static,
    {
        let input_path = PathBuf::from(root_dir);
        let abs_root = fs::canonicalize(&input_path)
            .map(|p| strip_verbatim_prefix(&p))
            .map_err(|e| format!("无法访问工作区路径 {root_dir}: {e}"))?;

        let (arch_dir, repo_root) = if abs_root
            .file_name()
            .and_then(|n| n.to_str())
            == Some(".arch")
        {
            let parent = abs_root
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| abs_root.clone());
            (abs_root, parent)
        } else {
            let candidate = abs_root.join(".arch");
            if candidate.is_dir() {
                (candidate, abs_root)
            } else {
                return Err(format!(
                    "ERR_NO_ARCH_WORKSPACE: 目录中未找到 .arch/ 工作区：{}",
                    abs_root.display()
                ));
            }
        };

        let mut files = HashMap::new();
        collect_yaml_files(&arch_dir, &arch_dir, &mut files)?;

        // 先递增 generation 并停用旧 Watcher，防止切换工作区瞬间旧回调串台
        let next_generation = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard.watcher = None;
            guard.watcher_generation = guard.watcher_generation.wrapping_add(1);
            guard.git_location = None;
            guard.self_deleted_paths.clear();
            guard.last_written_hash.clear();
            for (rel, content) in &files {
                guard
                    .last_written_hash
                    .insert(rel.clone(), compute_sha256_hex(content.as_bytes()));
            }
            guard.watcher_generation
        };

        let watcher_handle = start_debounced_watcher(
            arch_dir.clone(),
            next_generation,
            Arc::clone(&self.inner),
            Arc::new(on_external_change),
        )?;

        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard.arch_dir = Some(arch_dir.clone());
            guard.repo_root = Some(repo_root);
            guard.watcher = Some(watcher_handle);
        }

        Ok(OpenWorkspaceResponse {
            root_dir: arch_dir.to_string_lossy().to_string(),
            files,
        })
    }

    /// 在指定空目录/代码仓库初始化标准 v0.2 `.arch/` 骨架并打开监听
    pub fn init_workspace<F>(
        &self,
        root_dir: &str,
        workspace_name: Option<&str>,
        on_external_change: F,
    ) -> Result<OpenWorkspaceResponse, String>
    where
        F: Fn(ExternalChangeEvent) + Send + Sync + 'static,
    {
        let input_path = PathBuf::from(root_dir);
        fs::create_dir_all(&input_path)
            .map_err(|e| format!("无法创建目录 {root_dir}: {e}"))?;
        let abs_root = fs::canonicalize(&input_path)
            .map_err(|e| format!("无法规范化目录 {root_dir}: {e}"))?;

        let arch_dir = if abs_root.file_name().and_then(|n| n.to_str()) == Some(".arch") {
            abs_root.clone()
        } else {
            abs_root.join(".arch")
        };

        fs::create_dir_all(arch_dir.join("model"))
            .map_err(|e| format!("创建 .arch/model 失败: {e}"))?;
        fs::create_dir_all(arch_dir.join("views"))
            .map_err(|e| format!("创建 .arch/views 失败: {e}"))?;

        let raw_name = workspace_name
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .or_else(|| {
                abs_root
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| "Arch Workspace".to_string());

        let slug: String = raw_name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect::<String>()
            .trim_matches('_')
            .to_string();
        let ws_id = if slug.is_empty() || !slug.as_bytes()[0].is_ascii_alphabetic() {
            "ws_local_project".to_string()
        } else {
            format!("ws_{}", &slug[..slug.len().min(48)])
        };

        let escaped_name = serde_json::to_string(&raw_name)
            .unwrap_or_else(|_| "\"Arch Workspace\"".to_string());
        let files_to_seed: [(&str, String); 6] = [
            (
                "workspace.yaml",
                format!(
                    "schemaVersion: \"0.2\"\nid: {ws_id}\nname: {escaped_name}\ndefaultViewId: view_l1_system\npreferences:\n  theme: dark\n  styleMode: engineering\n  gridSize: 20\n"
                ),
            ),
            (
                "model/entities.yaml",
                "schemaVersion: \"0.2\"\nentities:\n  svc_core:\n    kind: service\n    name: Core Service\n    summary: 主业务核心服务（右键画布空白处可继续新建组件）\n    tech:\n      - TypeScript\n    spec:\n      deployKind: Stateless\n      tier: P0\n".to_string(),
            ),
            (
                "model/schemas.yaml",
                "schemaVersion: \"0.2\"\nentities: {}\n".to_string(),
            ),
            (
                "model/relations.yaml",
                "schemaVersion: \"0.2\"\nrelations: {}\n".to_string(),
            ),
            (
                "model/flows.yaml",
                "schemaVersion: \"0.2\"\nflows: {}\n".to_string(),
            ),
            (
                "views/view_l1_system.view.yaml",
                "schemaVersion: \"0.2\"\nid: view_l1_system\nname: L1 系统上下文\nkind: architecture\nautoRollupEdges: true\nconsolidateEdges: true\nnodes:\n  svc_core:\n    x: 320\n    y: 200\n    pinned: true\n".to_string(),
            ),
        ];

        for (rel, content) in files_to_seed {
            let target = arch_dir.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            if !target.exists() {
                fs::write(&target, content)
                    .map_err(|e| format!("初始化文件 {rel} 失败: {e}"))?;
            }
        }

        self.open_workspace(&abs_root.to_string_lossy(), on_external_change)
    }

    fn resolve_safe_full_path(&self, rel_path: &str) -> Result<(String, PathBuf), String> {
        let norm = normalize_rel_path(rel_path)?;
        let arch_dir = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard
                .arch_dir
                .clone()
                .ok_or_else(|| "尚未打开任何 .arch/ 工作区".to_string())?
        };

        let canon_arch = fs::canonicalize(&arch_dir)
            .map(|p| strip_verbatim_prefix(&p))
            .unwrap_or_else(|_| strip_verbatim_prefix(&arch_dir));

        let mut full = canon_arch.clone();
        for seg in norm.split('/') {
            full.push(seg);
        }

        // 防御符号链接 / Junction 逃逸：若目标或其最深已存在祖先节点已存在，canonicalize 后必须仍在 .arch 根内
        let mut probe = full.as_path();
        while !probe.exists() {
            match probe.parent() {
                Some(p) => probe = p,
                None => break,
            }
        }
        if probe.exists() {
            if let Ok(meta) = fs::symlink_metadata(&full) {
                if meta.file_type().is_symlink() {
                    return Err(format!("安全阻断：拒绝通过符号链接访问工作区路径 {rel_path}"));
                }
            }
            let canon_probe = fs::canonicalize(probe)
                .map(|p| strip_verbatim_prefix(&p))
                .map_err(|e| format!("无法校验工作区路径 {rel_path}: {e}"))?;
            if strip_arch_prefix(&canon_probe, &canon_arch).is_none() {
                return Err(format!("安全阻断：路径逃逸出 .arch 工作区范围 {rel_path}"));
            }
        }

        Ok((norm, full))
    }

    pub fn list_files(&self) -> Result<Vec<String>, String> {
        let arch_dir = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard
                .arch_dir
                .clone()
                .ok_or_else(|| "尚未打开任何 .arch/ 工作区".to_string())?
        };

        let mut keys = Vec::new();
        collect_yaml_paths(&arch_dir, &arch_dir, &mut keys)?;
        keys.sort();
        Ok(keys)
    }

    pub fn read_file(&self, rel_path: &str) -> Result<Option<String>, String> {
        let (_, full_path) = self.resolve_safe_full_path(rel_path)?;
        match fs::read_to_string(&full_path) {
            Ok(content) => Ok(Some(content)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(format!("读取文件失败 {}: {err}", full_path.display())),
        }
    }

    /// 原子替换落盘：登记 SHA-256 防回声 -> 唯一同目录 tmp -> write -> sync_all(fsync) -> rename（失败自动回滚哈希）
    pub fn write_file_atomic(
        &self,
        rel_path: &str,
        content: &str,
    ) -> Result<WriteFileResponse, String> {
        let (norm_rel, full_path) = self.resolve_safe_full_path(rel_path)?;
        let parent = full_path
            .parent()
            .ok_or_else(|| "目标文件缺少父目录".to_string())?;
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录失败 {}: {e}", parent.display()))?;

        let bytes = content.as_bytes();
        let hash = compute_sha256_hex(bytes);

        // 1. 写盘前先写入 last_written_hash 并保存旧值，失败时回滚
        let prev_hash = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard.self_deleted_paths.remove(&norm_rel);
            guard.last_written_hash.insert(norm_rel.clone(), hash.clone())
        };

        let rollback_hash = |inner: &Arc<Mutex<InnerState>>, key: &str, prev: Option<String>| {
            if let Ok(mut guard) = inner.lock() {
                match prev {
                    Some(old) => {
                        guard.last_written_hash.insert(key.to_string(), old);
                    }
                    None => {
                        guard.last_written_hash.remove(key);
                    }
                }
            }
        };

        // 2. 进程内单调递增序号 + PID + create_new(true)，彻底杜绝并发写盘临时文件碰撞
        let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let tmp_path = parent.join(format!(".arch-tmp-{pid}-{seq}.yaml"));

        let write_result: Result<(), String> = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)
                .map_err(|e| format!("创建临时文件失败 {}: {e}", tmp_path.display()))?;
            file.write_all(bytes)
                .map_err(|e| format!("写入临时文件失败: {e}"))?;
            file.sync_all()
                .map_err(|e| format!("fsync 临时文件失败: {e}"))?;
            Ok(())
        })();

        if let Err(err) = write_result {
            let _ = fs::remove_file(&tmp_path);
            rollback_hash(&self.inner, &norm_rel, prev_hash);
            return Err(err);
        }

        // Windows 偶发杀软/Git 短暂文件占用：退避重试（累计 ~420ms）
        let retry_delays_ms = [20u64, 40, 60, 80, 100, 120];
        let mut rename_err: Option<std::io::Error> = None;
        for (attempt, delay) in retry_delays_ms.iter().enumerate() {
            match fs::rename(&tmp_path, &full_path) {
                Ok(()) => {
                    rename_err = None;
                    break;
                }
                Err(e) => {
                    rename_err = Some(e);
                    if attempt + 1 < retry_delays_ms.len() {
                        std::thread::sleep(Duration::from_millis(*delay));
                    }
                }
            }
        }

        if let Some(e) = rename_err {
            let _ = fs::remove_file(&tmp_path);
            rollback_hash(&self.inner, &norm_rel, prev_hash);
            return Err(format!("原子替换落盘失败 {}: {e}", full_path.display()));
        }

        Ok(WriteFileResponse { sha256: hash })
    }

    pub fn delete_file(&self, rel_path: &str) -> Result<(), String> {
        let (norm_rel, full_path) = self.resolve_safe_full_path(rel_path)?;
        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "engine state lock poisoned".to_string())?;
            guard.last_written_hash.remove(&norm_rel);
            guard
                .self_deleted_paths
                .insert(norm_rel.clone(), Instant::now());
        }
        match fs::remove_file(&full_path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => {
                if let Ok(mut guard) = self.inner.lock() {
                    guard.self_deleted_paths.remove(&norm_rel);
                }
                Err(format!("删除文件失败 {}: {e}", full_path.display()))
            }
        }
    }

    /// 解析当前挂载的 `.arch` 目录所属 Git 仓库根路径及相对路径（带缓存，兼容 Monorepo 子目录 `.arch`）
    fn resolve_git_arch_location(&self) -> Option<(PathBuf, String)> {
        let (cached, arch_dir, fallback_root) = {
            let Ok(guard) = self.inner.lock() else {
                return None;
            };
            if let Some(ref hit) = guard.git_location {
                return hit.clone();
            }
            (
                guard.git_location.clone(),
                guard.arch_dir.clone()?,
                guard.repo_root.clone()?,
            )
        };
        let _ = cached;

        let computed = (|| {
            let top_out = git_command(&fallback_root)
                .args(["rev-parse", "--show-toplevel"])
                .output()
                .ok()?;
            if !top_out.status.success() {
                return None;
            }
            let git_top_raw = String::from_utf8_lossy(&top_out.stdout).trim().to_string();
            if git_top_raw.is_empty() {
                return None;
            }
            let git_top_path = PathBuf::from(&git_top_raw);
            let canon_top = fs::canonicalize(&git_top_path)
                .map(|p| strip_verbatim_prefix(&p))
                .unwrap_or_else(|_| strip_verbatim_prefix(&git_top_path));
            let canon_arch = fs::canonicalize(&arch_dir)
                .map(|p| strip_verbatim_prefix(&p))
                .unwrap_or_else(|_| strip_verbatim_prefix(&arch_dir));

            let rel = strip_arch_prefix(&canon_arch, &canon_top)?;
            let rel_trimmed = rel.trim_matches('/').to_string();
            if rel_trimmed.is_empty() {
                return None;
            }
            Some((canon_top, rel_trimmed))
        })();

        if let Ok(mut guard) = self.inner.lock() {
            if guard.arch_dir.as_ref() == Some(&arch_dir) {
                guard.git_location = Some(computed.clone());
            }
        }
        computed
    }

    pub fn get_git_status(&self) -> GitStatusInfo {
        let Some((git_root, arch_rel)) = self.resolve_git_arch_location() else {
            return GitStatusInfo {
                is_git_repo: false,
                branch: None,
                dirty_files: HashMap::new(),
            };
        };

        // 兼容刚 git init 尚无 commit 的 unborn HEAD 仓库
        let branch = git_command(&git_root)
            .args(["symbolic-ref", "--short", "HEAD"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                git_command(&git_root)
                    .args(["rev-parse", "--abbrev-ref", "HEAD"])
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .filter(|s| !s.is_empty())
            });

        let arch_prefix = format!("{arch_rel}/");
        let mut dirty_files = HashMap::new();
        // 使用 -c core.quotePath=false 防止中文路径八进制转义；-uall 展开未跟踪的新建 .arch 目录
        if let Ok(status_out) = git_command(&git_root)
            .args([
                "-c",
                "core.quotePath=false",
                "status",
                "--porcelain",
                "-uall",
                "--",
                &arch_rel,
            ])
            .output()
        {
            if status_out.status.success() {
                let text = String::from_utf8_lossy(&status_out.stdout);
                for line in text.lines() {
                    if line.len() < 4 {
                        continue;
                    }
                    let xy = &line[..2];
                    let raw_body = line[3..].trim();
                    // 处理重命名/复制行（如 "R  old -> new"）
                    let target_part = if xy.contains('R') || xy.contains('C') {
                        raw_body.rsplit(" -> ").next().unwrap_or(raw_body)
                    } else {
                        raw_body
                    };
                    let raw_entry = target_part.trim().trim_matches('"');
                    let raw_rel = raw_entry
                        .strip_prefix(&arch_prefix)
                        .unwrap_or(raw_entry);
                    if let Ok(norm) = normalize_rel_path(raw_rel) {
                        let kind = if xy == "??" {
                            "untracked"
                        } else if xy.contains('D') {
                            "deleted"
                        } else if xy.contains('A') {
                            "added"
                        } else {
                            "modified"
                        };
                        dirty_files.insert(norm, kind.to_string());
                    }
                }
            }
        }

        GitStatusInfo {
            is_git_repo: true,
            branch,
            dirty_files,
        }
    }

    pub fn get_git_baseline(&self, rel_path: &str) -> Result<Option<String>, String> {
        let norm = normalize_rel_path(rel_path)?;
        let Some((git_root, arch_rel)) = self.resolve_git_arch_location() else {
            return Ok(None);
        };

        let spec = format!("HEAD:{arch_rel}/{norm}");
        let output = git_command(&git_root)
            .args(["show", &spec])
            .output();

        match output {
            Ok(out) if out.status.success() => {
                Ok(Some(String::from_utf8_lossy(&out.stdout).to_string()))
            }
            _ => Ok(None),
        }
    }

    /// 列出当前 Git 仓库可供 Visual Diff 对比的引用（HEAD / HEAD~1 / 本地分支 / 最近标签 / 最近提交）
    pub fn list_git_refs(&self) -> Result<Vec<GitRefOption>, String> {
        let Some((git_root, _arch_rel)) = self.resolve_git_arch_location() else {
            return Ok(Vec::new());
        };

        let mut refs: Vec<GitRefOption> = Vec::new();
        let mut seen = std::collections::HashSet::<String>::new();

        // 验证存在 HEAD 提交（跳过刚 git init 尚无 commit 的 unborn HEAD）
        let head_ok = git_command(&git_root)
            .args(["rev-parse", "--verify", "HEAD"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !head_ok {
            return Ok(refs);
        }

        refs.push(GitRefOption {
            ref_name: "HEAD".to_string(),
            label: "HEAD (最新提交)".to_string(),
            kind: "head".to_string(),
        });
        seen.insert("HEAD".to_string());

        let has_prev = git_command(&git_root)
            .args(["rev-parse", "--verify", "HEAD~1"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if has_prev {
            refs.push(GitRefOption {
                ref_name: "HEAD~1".to_string(),
                label: "HEAD~1 (上一次提交)".to_string(),
                kind: "head".to_string(),
            });
            seen.insert("HEAD~1".to_string());
        }

        if let Ok(out) = git_command(&git_root)
            .args(["branch", "--format=%(refname:short)"])
            .output()
        {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines().take(20) {
                    let b = line.trim();
                    if !b.is_empty() && seen.insert(b.to_string()) {
                        refs.push(GitRefOption {
                            ref_name: b.to_string(),
                            label: format!("branch: {b}"),
                            kind: "branch".to_string(),
                        });
                    }
                }
            }
        }

        if let Ok(out) = git_command(&git_root)
            .args(["tag", "--sort=-v:refname"])
            .output()
        {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines().take(15) {
                    let t = line.trim();
                    if !t.is_empty() && seen.insert(t.to_string()) {
                        refs.push(GitRefOption {
                            ref_name: t.to_string(),
                            label: format!("tag: {t}"),
                            kind: "tag".to_string(),
                        });
                    }
                }
            }
        }

        if let Ok(out) = git_command(&git_root)
            .args(["log", "-n", "10", "--format=%h\t%s"])
            .output()
        {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let mut parts = line.splitn(2, '\t');
                    let sha = parts.next().unwrap_or("").trim();
                    let subject = parts.next().unwrap_or("").trim();
                    if !sha.is_empty() && seen.insert(sha.to_string()) {
                        let short_subj: String = subject.chars().take(42).collect();
                        refs.push(GitRefOption {
                            ref_name: sha.to_string(),
                            label: format!("{sha} · {short_subj}"),
                            kind: "commit".to_string(),
                        });
                    }
                }
            }
        }

        Ok(refs)
    }

    /// 读取指定 Git Ref 下的整份 `.arch/` YAML 快照（严格防 flag 注入与路径越界，纯只读不触盘）
    pub fn get_git_workspace_at_ref(
        &self,
        raw_ref: &str,
    ) -> Result<HashMap<String, String>, String> {
        let safe_ref = validate_safe_git_ref(raw_ref)?;
        let Some((git_root, arch_rel)) = self.resolve_git_arch_location() else {
            return Err("当前工作区不在 Git 仓库中".to_string());
        };

        // 先校验 ref 真实存在，避免歧义错误
        let verify = git_command(&git_root)
            .args(["rev-parse", "--verify", &format!("{safe_ref}^{{commit}}")])
            .output()
            .map_err(|e| format!("执行 git rev-parse 失败: {e}"))?;
        if !verify.status.success() {
            return Err(format!("无效或不存在的 Git 引用: \"{safe_ref}\""));
        }

        let ls_out = git_command(&git_root)
            .args([
                "-c",
                "core.quotePath=false",
                "ls-tree",
                "-r",
                "--name-only",
                &safe_ref,
                "--",
                &arch_rel,
            ])
            .output()
            .map_err(|e| format!("执行 git ls-tree 失败: {e}"))?;
        if !ls_out.status.success() {
            let err_text = String::from_utf8_lossy(&ls_out.stderr);
            return Err(format!("读取 Git 引用 \"{safe_ref}\" 文件树失败: {err_text}"));
        }

        let arch_prefix = format!("{arch_rel}/");
        let mut files: HashMap<String, String> = HashMap::new();
        const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;

        for line in String::from_utf8_lossy(&ls_out.stdout).lines() {
            let git_path = line.trim();
            if git_path.is_empty() {
                continue;
            }
            let lower = git_path.to_lowercase();
            if !lower.ends_with(".yaml") && !lower.ends_with(".yml") {
                continue;
            }
            let Some(stripped) = git_path.strip_prefix(&arch_prefix) else {
                continue;
            };
            let Ok(norm_rel) = normalize_rel_path(stripped) else {
                continue;
            };

            let spec = format!("{safe_ref}:{git_path}");
            if let Ok(show_out) = git_command(&git_root).args(["show", &spec]).output() {
                if show_out.status.success() && show_out.stdout.len() <= MAX_FILE_BYTES {
                    let content = String::from_utf8_lossy(&show_out.stdout).to_string();
                    files.insert(norm_rel, content);
                }
            }
        }

        Ok(files)
    }

    /// 列出仅触及 `.arch/` 目录的 Git 架构版本提交历史
    pub fn list_arch_commits(&self, limit: usize) -> Result<Vec<ArchVersionCommit>, String> {
        let Some((git_root, arch_rel)) = self.resolve_git_arch_location() else {
            return Ok(Vec::new());
        };
        let clamped = limit.clamp(1, 100);

        let head_ok = git_command(&git_root)
            .args(["rev-parse", "--verify", "HEAD"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !head_ok {
            return Ok(Vec::new());
        }

        let out = git_command(&git_root)
            .args([
                "-c",
                "core.quotePath=false",
                "log",
                "-n",
                &clamped.to_string(),
                "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI",
                "--",
                &arch_rel,
            ])
            .output()
            .map_err(|e| format!("读取 Git 架构提交历史失败: {e}"))?;

        if !out.status.success() {
            let err_text = String::from_utf8_lossy(&out.stderr);
            return Err(format!("读取 Git 架构提交历史失败: {err_text}"));
        }

        let mut commits = Vec::new();
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            if let Some(item) = parse_arch_commit_line(line) {
                commits.push(item);
            }
        }
        Ok(commits)
    }

    /// 仅暂存并提交 `.arch/` 目录下的变更，绝不污染或夹带工作区外的业务代码文件，也绝不推送远端
    pub fn commit_arch_version(&self, raw_message: &str) -> Result<ArchVersionCommit, String> {
        let trimmed = raw_message.trim();
        if trimmed.is_empty() {
            return Err("版本说明不能为空".to_string());
        }
        if trimmed.contains('\0') {
            return Err("版本说明包含非法控制字符".to_string());
        }
        let normalized_msg = trimmed.replace("\r\n", "\n");
        if normalized_msg.chars().count() > 500 {
            return Err("版本说明过长（上限 500 字符）".to_string());
        }

        let Some((git_root, arch_rel)) = self.resolve_git_arch_location() else {
            return Err("当前工作区不在 Git 仓库中".to_string());
        };

        // 检查 .arch/ 是否有任何未提交变更（含新增、修改、删除）
        let status_out = git_command(&git_root)
            .args([
                "-c",
                "core.quotePath=false",
                "status",
                "--porcelain",
                "--",
                &arch_rel,
            ])
            .output()
            .map_err(|e| format!("检查 .arch/ Git 状态失败: {e}"))?;
        if !status_out.status.success() {
            let err_text = String::from_utf8_lossy(&status_out.stderr);
            return Err(format!("检查 .arch/ Git 状态失败: {err_text}"));
        }
        if String::from_utf8_lossy(&status_out.stdout).trim().is_empty() {
            return Err("当前 .arch/ 架构目录没有可提交的改动".to_string());
        }

        let head_exists = git_command(&git_root)
            .args(["rev-parse", "--verify", "HEAD"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);

        if !head_exists {
            // 首次提交（unborn HEAD）不能使用 --only；若暂存区已有其他业务文件，阻断避免误提交
            let cached_out = git_command(&git_root)
                .args(["-c", "core.quotePath=false", "diff", "--cached", "--name-only"])
                .output()
                .map_err(|e| format!("检查 Git 暂存区失败: {e}"))?;
            let arch_prefix = format!("{arch_rel}/");
            let has_non_arch_staged = String::from_utf8_lossy(&cached_out.stdout)
                .lines()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .any(|p| p != arch_rel && !p.starts_with(&arch_prefix));
            if has_non_arch_staged {
                return Err(
                    "检测到仓库尚无初始提交且暂存区存在非 .arch/ 业务文件，请先完成首次 Git 提交后再保存架构版本。"
                        .to_string(),
                );
            }
        }

        // 仅暂存 .arch/（包括新增的视图/规则文件与已删除文件）
        let add_out = git_command(&git_root)
            .args(["add", "-A", "--", &arch_rel])
            .output()
            .map_err(|e| format!("暂存 .arch/ 变更失败: {e}"))?;
        if !add_out.status.success() {
            let err_text = String::from_utf8_lossy(&add_out.stderr);
            return Err(format!("暂存 .arch/ 变更失败: {err_text}"));
        }

        // 当 HEAD 已存在时强制使用 --only -- <arch_rel>，确保用户手动 git add 的业务代码绝不会被夹带提交
        let commit_out = if head_exists {
            git_command(&git_root)
                .args(["commit", "--only", "-m", &normalized_msg, "--", &arch_rel])
                .output()
        } else {
            git_command(&git_root)
                .args(["commit", "-m", &normalized_msg])
                .output()
        }
        .map_err(|e| format!("执行 git commit 失败: {e}"))?;

        if !commit_out.status.success() {
            let stderr = String::from_utf8_lossy(&commit_out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&commit_out.stdout).trim().to_string();
            let combined = if stderr.is_empty() { stdout } else { stderr };
            if combined.contains("Author identity unknown")
                || combined.contains("user.name")
                || combined.contains("user.email")
            {
                return Err(
                    "Git 尚未配置作者身份（user.name / user.email），请先在终端配置 git config 后重试。"
                        .to_string(),
                );
            }
            return Err(format!("提交架构版本失败: {combined}"));
        }

        let head_log = git_command(&git_root)
            .args([
                "-c",
                "core.quotePath=false",
                "log",
                "-n",
                "1",
                "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI",
                "HEAD",
            ])
            .output()
            .map_err(|e| format!("读取新提交信息失败: {e}"))?;
        if !head_log.status.success() {
            return Err("提交成功但读取新提交元信息失败".to_string());
        }
        let first_line = String::from_utf8_lossy(&head_log.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        parse_arch_commit_line(&first_line)
            .ok_or_else(|| "提交成功但解析新提交元信息失败".to_string())
    }

    /// 枚举当前挂载代码仓库内的候选工程资产路径（供桌面端「一键扫描当前仓库」调用）。
    /// 遵循与 Node MCP 宿主一致的目录忽略规则、`.archignore` 及符号链接安全隔离。
    pub fn list_repo_asset_files(&self) -> Result<Vec<String>, String> {
        let repo_root = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "文件引擎状态锁已损坏".to_string())?;
            guard
                .repo_root
                .clone()
                .ok_or_else(|| "尚未挂载本地代码仓库工作区".to_string())?
        };
        if !repo_root.is_dir() {
            return Err(format!("代码仓库目录不存在: {}", repo_root.display()));
        }

        let ignore_patterns = load_archignore_patterns(&repo_root);
        let mut out = Vec::new();
        collect_repo_asset_paths(&repo_root, &repo_root, 0, &ignore_patterns, &mut out);
        out.sort();
        Ok(out)
    }

    /// 安全读取当前挂载代码仓库内的单个文本工程资产（严格防目录穿越与软链逃逸，单文件上限 2 MiB）。
    pub fn read_repo_file(&self, rel_path: &str) -> Result<Option<String>, String> {
        let repo_root = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "文件引擎状态锁已损坏".to_string())?;
            guard
                .repo_root
                .clone()
                .ok_or_else(|| "尚未挂载本地代码仓库工作区".to_string())?
        };

        let normalized = normalize_rel_path(rel_path)?;
        let candidate = repo_root.join(&normalized);
        if !candidate.exists() {
            return Ok(None);
        }
        let lmeta = fs::symlink_metadata(&candidate)
            .map_err(|e| format!("读取文件元数据失败: {e}"))?;
        if lmeta.file_type().is_symlink() {
            return Err(format!("安全阻断：禁止读取符号链接资产 {normalized}"));
        }
        if !lmeta.is_file() {
            return Ok(None);
        }
        if lmeta.len() > 2 * 1024 * 1024 {
            return Ok(None);
        }

        let canon_root = fs::canonicalize(&repo_root)
            .map(|p| strip_verbatim_prefix(&p))
            .map_err(|e| format!("解析仓库根目录失败: {e}"))?;
        let canon_target = fs::canonicalize(&candidate)
            .map(|p| strip_verbatim_prefix(&p))
            .map_err(|e| format!("解析资产文件路径失败: {e}"))?;
        if strip_arch_prefix(&canon_target, &canon_root).is_none() {
            return Err(format!("安全阻断：路径越界逃逸出仓库根目录 {normalized}"));
        }

        match fs::read_to_string(&canon_target) {
            Ok(text) => Ok(Some(text)),
            Err(_) => Ok(None),
        }
    }
}

fn load_archignore_patterns(repo_root: &Path) -> Vec<String> {
    let ignore_path = repo_root.join(".archignore");
    let Ok(raw) = fs::read_to_string(ignore_path) else {
        return Vec::new();
    };
    raw.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| l.replace('\\', "/").trim_start_matches("./").to_string())
        .collect()
}

fn is_ignored_by_archignore(rel_posix: &str, patterns: &[String]) -> bool {
    for pat in patterns {
        let trimmed = pat.trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        if rel_posix == trimmed || rel_posix.starts_with(&format!("{trimmed}/")) {
            return true;
        }
        if let Some(suffix) = trimmed.strip_prefix("**/*") {
            if !suffix.is_empty() && rel_posix.ends_with(suffix) {
                return true;
            }
        } else if let Some(suffix) = trimmed.strip_prefix('*') {
            if !suffix.is_empty() && rel_posix.ends_with(suffix) {
                return true;
            }
        }
    }
    false
}

fn collect_repo_asset_paths(
    repo_root: &Path,
    dir: &Path,
    depth: usize,
    ignore_patterns: &[String],
    out: &mut Vec<String>,
) {
    if depth > 8 || out.len() >= 2000 {
        return;
    }
    const IGNORED_DIRS: &[&str] = &[
        ".git",
        ".arch",
        "node_modules",
        "target",
        "dist",
        "dist-mcp",
        "dist-cli",
        "build",
        ".vite",
        ".next",
        "vendor",
        "__pycache__",
        "extras",
        "examples",
        "example",
        "samples",
        "sample",
        "testdata",
        "fixtures",
        "__tests__",
        "e2e",
        "helm-chart",
        "helm-charts",
        "charts",
    ];
    const ALLOWED_EXTS: &[&str] = &[
        ".yaml", ".yml", ".json", ".proto", ".sql", ".prisma",
        ".java", ".kt", ".go", ".py", ".ts", ".js", ".mjs",
    ];
    const ALLOWED_EXACT_NAMES: &[&str] = &[
        "package.json",
        "go.mod",
        "pom.xml",
        "pyproject.toml",
        "requirements.txt",
    ];

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= 2000 {
            break;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy().to_string();
        let full = entry.path();
        let Some(rel) = strip_arch_prefix(&full, repo_root) else {
            continue;
        };
        let lower_name = name.to_lowercase();
        let lower_rel = rel.to_lowercase();

        if ft.is_dir() {
            if name.starts_with('.')
                || IGNORED_DIRS.contains(&lower_name.as_str())
                || lower_rel == "kustomize/components"
                || lower_rel.starts_with("kustomize/components/")
                || lower_rel == "kustomize/overlays"
                || lower_rel.starts_with("kustomize/overlays/")
                || is_ignored_by_archignore(&rel, ignore_patterns)
            {
                continue;
            }
            collect_repo_asset_paths(repo_root, &full, depth + 1, ignore_patterns, out);
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        if !ALLOWED_EXTS.iter().any(|ext| lower_name.ends_with(ext))
            && !ALLOWED_EXACT_NAMES.contains(&lower_name.as_str())
        {
            continue;
        }
        if matches!(lower_name.as_str(), "package-lock.json" | "tsconfig.json")
            || lower_name.ends_with(".d.ts")
            || lower_name.ends_with(".min.js")
            || lower_name.ends_with(".min.mjs")
            || lower_name.ends_with("_test.go")
            || lower_name.ends_with("_test.py")
            || (lower_name.starts_with("test_") && lower_name.ends_with(".py"))
            || lower_name.contains(".test.")
            || lower_name.contains(".spec.")
            || lower_name.ends_with("test.java")
            || lower_name.ends_with("tests.java")
            || lower_name.ends_with("spec.kt")
        {
            continue;
        }
        if is_ignored_by_archignore(&rel, ignore_patterns) {
            continue;
        }
        out.push(rel);
    }
}

fn parse_arch_commit_line(line: &str) -> Option<ArchVersionCommit> {
    let mut parts = line.split('\x1f');
    let hash = parts.next()?.trim().to_string();
    let short_hash = parts.next()?.trim().to_string();
    let message = parts.next()?.trim().to_string();
    let author = parts.next()?.trim().to_string();
    let timestamp = parts.next()?.trim().to_string();
    if hash.is_empty() || short_hash.is_empty() {
        return None;
    }
    Some(ArchVersionCommit {
        hash,
        short_hash,
        message,
        author,
        timestamp,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchVersionCommit {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefOption {
    pub ref_name: String,
    pub label: String,
    pub kind: String,
}

fn validate_safe_git_ref(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Git 引用不能为空且长度不得超过 128 字符".to_string());
    }
    if trimmed.starts_with('-') {
        return Err(format!("非法 Git 引用（禁止以 '-' 开头）: \"{trimmed}\""));
    }
    if trimmed.contains("..")
        || trimmed.contains("@{")
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
    {
        return Err(format!("非法 Git 引用字符: \"{trimmed}\""));
    }
    if !trimmed.chars().all(|c| {
        c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '~' | '^')
    }) {
        return Err(format!("Git 引用包含不受支持的字符: \"{trimmed}\""));
    }
    Ok(trimmed.to_string())
}

fn collect_yaml_paths(
    arch_root: &Path,
    current_dir: &Path,
    out: &mut Vec<String>,
) -> Result<(), String> {
    let entries = fs::read_dir(current_dir)
        .map_err(|e| format!("读取目录失败 {}: {e}", current_dir.display()))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录项失败: {e}"))?;
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            collect_yaml_paths(arch_root, &path, out)?;
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".yaml") || name.starts_with(".arch-tmp-") {
            continue;
        }
        let rel = path
            .strip_prefix(arch_root)
            .map_err(|e| format!("计算相对路径失败: {e}"))?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if let Ok(norm) = normalize_rel_path(&rel_str) {
            out.push(norm);
        }
    }

    Ok(())
}

fn collect_yaml_files(
    arch_root: &Path,
    current_dir: &Path,
    out: &mut HashMap<String, String>,
) -> Result<(), String> {
    let entries = fs::read_dir(current_dir)
        .map_err(|e| format!("读取目录失败 {}: {e}", current_dir.display()))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录项失败: {e}"))?;
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // 严格跳过符号链接，防止目录逃逸与循环软链栈溢出
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            collect_yaml_files(arch_root, &path, out)?;
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".yaml") || name.starts_with(".arch-tmp-") {
            continue;
        }
        let rel = path
            .strip_prefix(arch_root)
            .map_err(|e| format!("计算相对路径失败: {e}"))?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if let Ok(norm) = normalize_rel_path(&rel_str) {
            let content = fs::read_to_string(&path)
                .map_err(|e| format!("读取文件失败 {}: {e}", path.display()))?;
            out.insert(norm, content);
        }
    }

    Ok(())
}

fn read_workspace_display_name(arch_dir: &Path, fallback: &str) -> String {
    let ws_yaml = arch_dir.join("workspace.yaml");
    if let Ok(content) = fs::read_to_string(ws_yaml) {
        for line in content.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("name:") {
                let cleaned = rest.trim().trim_matches('"').trim_matches('\'').trim();
                if !cleaned.is_empty() {
                    return cleaned.to_string();
                }
            }
        }
    }
    fallback.to_string()
}

fn discover_workspaces_recursive(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<DiscoveredWorkspace>,
) {
    if depth > 4 || out.len() >= 64 {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    const SKIP_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "dist-mcp",
        "dist-cli",
        "build",
        ".vite",
        ".next",
        "vendor",
        "__pycache__",
    ];
    for entry in entries.flatten() {
        if out.len() >= 64 {
            break;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name == ".arch" {
            let repo_root = strip_verbatim_prefix(current);
            let arch_dir = strip_verbatim_prefix(&path);
            let rel = repo_root
                .strip_prefix(root)
                .ok()
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| ".".to_string());
            let fallback = repo_root
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Arch Workspace");
            out.push(DiscoveredWorkspace {
                name: read_workspace_display_name(&arch_dir, fallback),
                arch_dir: arch_dir.to_string_lossy().to_string(),
                repo_root: repo_root.to_string_lossy().to_string(),
                relative_path: rel,
            });
            continue;
        }
        let lower = name.to_lowercase();
        if name.starts_with('.') || SKIP_DIRS.contains(&lower.as_str()) {
            continue;
        }
        discover_workspaces_recursive(root, &path, depth + 1, out);
    }
}

fn start_debounced_watcher(
    arch_dir: PathBuf,
    generation: u64,
    state: Arc<Mutex<InnerState>>,
    on_external_change: Arc<dyn Fn(ExternalChangeEvent) + Send + Sync>,
) -> Result<WatcherHandle, String> {
    let arch_dir = strip_verbatim_prefix(&arch_dir);
    let pending: Arc<Mutex<HashMap<String, (PathBuf, Instant, u8)>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let stop_flag = Arc::new(AtomicBool::new(false));
    let (wake_tx, wake_rx) = mpsc::channel::<()>();

    let pending_for_cb = Arc::clone(&pending);
    let arch_for_cb = arch_dir.clone();
    let wake_for_cb = wake_tx.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else {
            return;
        };
        let relevant = matches!(
            event.kind,
            EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any
        );
        if !relevant {
            return;
        }
        let mut inserted_any = false;
        for path in event.paths {
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !file_name.ends_with(".yaml") || file_name.starts_with(".arch-tmp-") {
                continue;
            }
            let Some(rel_str) = strip_arch_prefix(&path, &arch_for_cb) else {
                continue;
            };
            let Ok(norm) = normalize_rel_path(&rel_str) else {
                continue;
            };
            if let Ok(mut map) = pending_for_cb.lock() {
                map.insert(norm, (strip_verbatim_prefix(&path), Instant::now(), 0));
                inserted_any = true;
            }
        }
        if inserted_any {
            let _ = wake_for_cb.send(());
        }
    })
    .map_err(|e| format!("初始化 notify 监听器失败: {e}"))?;

    watcher
        .watch(&arch_dir, RecursiveMode::Recursive)
        .map_err(|e| format!("监听目录失败 {}: {e}", arch_dir.display()))?;

    // 150ms 防抖分发线程（空闲零唤醒 + generation 隔离 + 外部回滚哈希同步 + 自删防回声 + 锁重试）
    let stop_clone = Arc::clone(&stop_flag);
    std::thread::spawn(move || {
        let debounce = Duration::from_millis(DEBOUNCE_MS);
        let self_delete_ttl = Duration::from_millis(SELF_DELETE_ECHO_TTL_MS);

        while !stop_clone.load(Ordering::SeqCst) {
            let next_wait = pending.lock().ok().and_then(|map| {
                if map.is_empty() {
                    return None;
                }
                let now = Instant::now();
                let mut min_rem = debounce;
                for (_, (_, ts, _)) in map.iter() {
                    let elapsed = now.duration_since(*ts);
                    if elapsed >= debounce {
                        return Some(Duration::from_millis(0));
                    }
                    let rem = debounce.saturating_sub(elapsed);
                    if rem < min_rem {
                        min_rem = rem;
                    }
                }
                Some(min_rem)
            });

            match next_wait {
                None => {
                    if wake_rx.recv().is_err() {
                        break;
                    }
                }
                Some(wait) if !wait.is_zero() => {
                    let _ = wake_rx.recv_timeout(wait);
                }
                Some(_) => {}
            }

            if stop_clone.load(Ordering::SeqCst) {
                break;
            }

            let now = Instant::now();
            let mut ready: Vec<(String, PathBuf, u8)> = Vec::new();
            if let Ok(mut map) = pending.lock() {
                map.retain(|norm, (path, ts, retries)| {
                    if now.duration_since(*ts) >= debounce {
                        ready.push((norm.clone(), path.clone(), *retries));
                        false
                    } else {
                        true
                    }
                });
            }

            for (norm_rel, full_path, retries) in ready {
                // 校验 generation，彻底杜绝切换工作区时旧监听器回调污染新工作区
                let still_active = state
                    .lock()
                    .map(|g| g.watcher_generation == generation)
                    .unwrap_or(false);
                if !still_active || stop_clone.load(Ordering::SeqCst) {
                    break;
                }

                if !full_path.exists() {
                    let is_self_delete = state
                        .lock()
                        .ok()
                        .map(|mut g| {
                            g.last_written_hash.remove(&norm_rel);
                            g.self_deleted_paths
                                .retain(|_, ts| now.duration_since(*ts) < self_delete_ttl);
                            g.self_deleted_paths.remove(&norm_rel).is_some()
                        })
                        .unwrap_or(false);
                    if is_self_delete {
                        continue;
                    }
                    on_external_change(ExternalChangeEvent {
                        path: norm_rel,
                        content: String::new(),
                        sha256: String::new(),
                        deleted: true,
                    });
                    continue;
                }

                // 跳过符号链接防止外部软链读取工作区外文件
                if let Ok(meta) = fs::symlink_metadata(&full_path) {
                    if meta.file_type().is_symlink() {
                        continue;
                    }
                }

                let bytes = match fs::read(&full_path) {
                    Ok(b) => b,
                    Err(_) => {
                        // Windows 外部进程写锁瞬态读取失败：有限重试，防止事件静默丢失
                        if retries < MAX_WATCHER_READ_RETRIES {
                            if let Ok(mut map) = pending.lock() {
                                map.insert(norm_rel, (full_path, Instant::now(), retries + 1));
                            }
                        }
                        continue;
                    }
                };

                let hash = compute_sha256_hex(&bytes);
                let is_self_echo = {
                    let Ok(mut g) = state.lock() else {
                        continue;
                    };
                    if g.watcher_generation != generation {
                        break;
                    }
                    let matched = g
                        .last_written_hash
                        .get(&norm_rel)
                        .map(|last| last == &hash)
                        .unwrap_or(false);
                    if !matched {
                        // 同步更新为外部新哈希，防止后续外部 git restore / Ctrl+Z 回滚回旧版本时被误判为自身回声！
                        g.last_written_hash.insert(norm_rel.clone(), hash.clone());
                    }
                    matched
                };

                if is_self_echo {
                    continue;
                }

                if let Ok(content) = String::from_utf8(bytes) {
                    on_external_change(ExternalChangeEvent {
                        path: norm_rel,
                        content,
                        sha256: hash,
                        deleted: false,
                    });
                }
            }
        }
    });

    Ok(WatcherHandle {
        _watcher: watcher,
        stop_flag,
        wake_tx,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_path_traversal_and_absolute_paths() {
        for bad in [
            "../package.json",
            "model/../../secret.yaml",
            "/etc/passwd",
            "C:\\Windows\\win.ini",
            "",
        ] {
            assert!(normalize_rel_path(bad).is_err(), "expected error for {bad}");
        }
        assert_eq!(
            normalize_rel_path("model\\entities.yaml").unwrap(),
            "model/entities.yaml"
        );
    }

    #[test]
    fn sha256_matches_nist_vector() {
        assert_eq!(
            compute_sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn atomic_write_suppresses_self_echo_and_detects_external_change() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-test-{nonce}"));
        let arch_dir = tmp_root.join(".arch");
        fs::create_dir_all(arch_dir.join("model")).unwrap();
        fs::create_dir_all(arch_dir.join("views")).unwrap();
        fs::write(arch_dir.join("workspace.yaml"), "schemaVersion: \"0.2\"\n").unwrap();

        let engine = FsEngine::new();
        let external_hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&external_hits);

        engine
            .open_workspace(tmp_root.to_str().unwrap(), move |_evt| {
                hits_clone.fetch_add(1, Ordering::SeqCst);
            })
            .unwrap();

        // 1. 自身原子写盘 -> 必须命中 SHA-256 防回声，0 次外部回调
        let res = engine
            .write_file_atomic("model/entities.yaml", "schemaVersion: \"0.2\"\nentities: {}\n")
            .unwrap();
        assert_eq!(
            res.sha256,
            compute_sha256_hex(b"schemaVersion: \"0.2\"\nentities: {}\n")
        );
        std::thread::sleep(Duration::from_millis(320));
        assert_eq!(external_hits.load(Ordering::SeqCst), 0);

        // 2. 外部直接改写磁盘文件 -> 必须触发热重载回调
        fs::write(
            arch_dir.join("model").join("entities.yaml"),
            "schemaVersion: \"0.2\"\nentities:\n  svc_ext:\n    kind: service\n    name: Ext\n",
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(450));
        assert!(external_hits.load(Ordering::SeqCst) >= 1);

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn init_workspace_creates_valid_arch_skeleton() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-init-{nonce}"));
        let engine = FsEngine::new();
        let res = engine
            .init_workspace(tmp_root.to_str().unwrap(), Some("Demo Project"), |_| {})
            .unwrap();

        assert!(res.files.contains_key("workspace.yaml"));
        assert!(res.files.contains_key("model/entities.yaml"));
        assert!(res.files.contains_key("model/schemas.yaml"));
        assert!(res.files.contains_key("model/relations.yaml"));
        assert!(res.files.contains_key("model/flows.yaml"));
        assert!(res.files.contains_key("views/view_l1_system.view.yaml"));

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn open_workspace_returns_explicit_missing_error_without_creating_files() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-missing-{nonce}"));
        fs::create_dir_all(&tmp_root).unwrap();

        let engine = FsEngine::new();
        let err = engine
            .open_workspace(tmp_root.to_str().unwrap(), |_| {})
            .unwrap_err();
        assert!(err.starts_with("ERR_NO_ARCH_WORKSPACE:"));
        assert!(!tmp_root.join(".arch").exists());

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn discover_workspaces_finds_nested_arch_dirs_and_watcher_sees_new_view() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-disc-{nonce}"));
        let boa = tmp_root.join("examples").join("bank-of-anthos").join(".arch");
        let ob = tmp_root.join("examples").join("online-boutique").join(".arch");
        fs::create_dir_all(boa.join("views")).unwrap();
        fs::create_dir_all(ob.join("views")).unwrap();
        fs::write(boa.join("workspace.yaml"), "schemaVersion: \"0.2\"\nname: Bank of Anthos\n").unwrap();
        fs::write(ob.join("workspace.yaml"), "schemaVersion: \"0.2\"\nname: Online Boutique\n").unwrap();

        let found = FsEngine::discover_workspaces(tmp_root.to_str().unwrap());
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].relative_path, "examples/bank-of-anthos");
        assert_eq!(found[0].name, "Bank of Anthos");
        assert_eq!(found[1].relative_path, "examples/online-boutique");

        // 验证外部新增 views/view_ext_overlays.view.yaml 可被热重载监听捕获（且无 \\?\ 前缀丢失）
        let engine = FsEngine::new();
        let seen_paths: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_paths);
        let opened = engine
            .open_workspace(boa.parent().unwrap().to_str().unwrap(), move |evt| {
                if let Ok(mut list) = seen_clone.lock() {
                    list.push(evt.path);
                }
            })
            .unwrap();
        assert!(!opened.root_dir.starts_with(r"\\?\"));

        fs::write(
            boa.join("views").join("view_ext_overlays.view.yaml"),
            "schemaVersion: \"0.2\"\nid: view_ext_overlays\nname: Overlays\nkind: architecture\nnodes: {}\n",
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(450));
        let paths = seen_paths.lock().unwrap();
        assert!(
            paths.iter().any(|p| p == "views/view_ext_overlays.view.yaml"),
            "expected new view change event, got {:?}",
            *paths
        );

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn monorepo_subworkspace_git_status_and_baseline_resolve_relative_path() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_repo = std::env::temp_dir().join(format!("arch-rust-monorepo-git-{nonce}"));
        let sub_arch = tmp_repo.join("services").join("billing").join(".arch");
        fs::create_dir_all(sub_arch.join("model")).unwrap();
        fs::create_dir_all(sub_arch.join("views")).unwrap();

        let init = git_command(&tmp_repo).args(["init"]).output();
        let Ok(init_out) = init else {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        };
        if !init_out.status.success() {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        }
        let _ = git_command(&tmp_repo)
            .args(["config", "user.email", "test@arch.local"])
            .output();
        let _ = git_command(&tmp_repo)
            .args(["config", "user.name", "Arch Test"])
            .output();

        let base_yaml = "schemaVersion: \"0.2\"\nentities:\n  svc_bill:\n    kind: service\n    name: Billing\n";
        fs::write(sub_arch.join("workspace.yaml"), "schemaVersion: \"0.2\"\nname: Billing\n").unwrap();
        fs::write(sub_arch.join("model").join("entities.yaml"), base_yaml).unwrap();

        let _ = git_command(&tmp_repo).args(["add", "."]).output();
        let commit_out = git_command(&tmp_repo)
            .args(["commit", "-m", "init subworkspace"])
            .output()
            .unwrap();
        assert!(commit_out.status.success(), "git commit failed");

        // 修改子工作区文件，验证 git status 与 HEAD baseline 均能精准定位 services/billing/.arch
        let updated_yaml = "schemaVersion: \"0.2\"\nentities:\n  svc_bill:\n    kind: service\n    name: Billing V2\n";
        fs::write(sub_arch.join("model").join("entities.yaml"), updated_yaml).unwrap();

        let engine = FsEngine::new();
        engine
            .open_workspace(sub_arch.parent().unwrap().to_str().unwrap(), |_| {})
            .unwrap();

        let status = engine.get_git_status();
        assert!(status.is_git_repo);
        assert!(status.branch.is_some());
        assert_eq!(
            status.dirty_files.get("model/entities.yaml").map(String::as_str),
            Some("modified")
        );

        let baseline = engine.get_git_baseline("model/entities.yaml").unwrap();
        assert_eq!(baseline.as_deref(), Some(base_yaml));

        let _ = fs::remove_dir_all(&tmp_repo);
    }

    #[test]
    fn external_rollback_to_previous_self_written_hash_triggers_reload_and_self_delete_is_suppressed()
    {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-rollback-{nonce}"));
        let arch_dir = tmp_root.join(".arch");
        fs::create_dir_all(arch_dir.join("model")).unwrap();
        fs::create_dir_all(arch_dir.join("views")).unwrap();
        fs::write(arch_dir.join("workspace.yaml"), "schemaVersion: \"0.2\"\n").unwrap();

        let engine = FsEngine::new();
        let events: Arc<Mutex<Vec<(String, bool, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);

        engine
            .open_workspace(tmp_root.to_str().unwrap(), move |evt| {
                if let Ok(mut list) = events_clone.lock() {
                    list.push((evt.path, evt.deleted, evt.content));
                }
            })
            .unwrap();

        let v1 = "schemaVersion: \"0.2\"\nentities:\n  svc_a:\n    kind: service\n    name: V1\n";
        let v2 = "schemaVersion: \"0.2\"\nentities:\n  svc_a:\n    kind: service\n    name: V2\n";

        // 1. 自身写 V1 -> 静默
        engine.write_file_atomic("model/entities.yaml", v1).unwrap();
        std::thread::sleep(Duration::from_millis(320));
        assert_eq!(events.lock().unwrap().len(), 0);

        // 2. 外部改为 V2 -> 必须触发重载
        fs::write(arch_dir.join("model").join("entities.yaml"), v2).unwrap();
        std::thread::sleep(Duration::from_millis(420));
        assert_eq!(events.lock().unwrap().len(), 1);

        // 3. 外部回滚回 V1（如 git restore）-> 必须再次触发重载，不能被旧哈希吞掉
        fs::write(arch_dir.join("model").join("entities.yaml"), v1).unwrap();
        std::thread::sleep(Duration::from_millis(420));
        assert!(
            events.lock().unwrap().len() >= 2,
            "external rollback to V1 must not be swallowed as self-echo"
        );

        // 4. 自身删除文件 -> 不得触发外部 deleted 回调
        engine
            .write_file_atomic("views/view_temp.view.yaml", "schemaVersion: \"0.2\"\n")
            .unwrap();
        std::thread::sleep(Duration::from_millis(320));
        let before_del = events.lock().unwrap().len();
        engine.delete_file("views/view_temp.view.yaml").unwrap();
        std::thread::sleep(Duration::from_millis(380));
        assert_eq!(
            events.lock().unwrap().len(),
            before_del,
            "self delete must not emit external deleted event"
        );

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn init_workspace_quotes_special_yaml_characters_safely() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_root = std::env::temp_dir().join(format!("arch-rust-quote-{nonce}"));
        let engine = FsEngine::new();
        let res = engine
            .init_workspace(
                tmp_root.to_str().unwrap(),
                Some("Order: Core #1 \"Main\""),
                |_| {},
            )
            .unwrap();
        let ws_yaml = res.files.get("workspace.yaml").unwrap();
        assert!(ws_yaml.contains("name: \"Order: Core #1 \\\"Main\\\"\""));
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn git_visual_diff_lists_refs_loads_historical_snapshot_and_rejects_flag_injection() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_repo = std::env::temp_dir().join(format!("arch-rust-git-diff-{nonce}"));
        fs::create_dir_all(&tmp_repo).unwrap();

        let git_ok = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "init"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !git_ok {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        }
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "config", "user.email", "test@arch.local"])
            .output();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "config", "user.name", "Arch Test"])
            .output();

        let engine = FsEngine::new();
        engine
            .init_workspace(tmp_repo.to_str().unwrap(), Some("Diff Demo"), |_| {})
            .unwrap();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "add", ".arch"])
            .output();
        let commit1 = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "commit", "-m", "init arch"])
            .output();
        if !commit1.map(|o| o.status.success()).unwrap_or(false) {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        }

        // 修改 entities.yaml 并做第二次提交
        engine
            .write_file_atomic(
                "model/entities.yaml",
                "schemaVersion: \"0.2\"\nentities:\n  svc_v2:\n    kind: service\n    name: Service V2\n",
            )
            .unwrap();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "add", ".arch"])
            .output();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "commit", "-m", "add svc_v2"])
            .output();

        let refs = engine.list_git_refs().unwrap();
        assert!(refs.iter().any(|r| r.ref_name == "HEAD"));
        assert!(refs.iter().any(|r| r.ref_name == "HEAD~1"));

        let snap_head = engine.get_git_workspace_at_ref("HEAD").unwrap();
        assert!(snap_head
            .get("model/entities.yaml")
            .map(|s| s.contains("svc_v2"))
            .unwrap_or(false));

        let snap_prev = engine.get_git_workspace_at_ref("HEAD~1").unwrap();
        assert!(!snap_prev
            .get("model/entities.yaml")
            .map(|s| s.contains("svc_v2"))
            .unwrap_or(true));

        // 严禁 flag 注入与路径越界引用
        assert!(engine.get_git_workspace_at_ref("--output=/tmp/evil").is_err());
        assert!(engine.get_git_workspace_at_ref("HEAD..main").is_err());

        let _ = fs::remove_dir_all(&tmp_repo);
    }

    #[test]
    fn git_arch_version_commit_isolates_arch_dir_and_lists_history() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_repo = std::env::temp_dir().join(format!("arch-rust-git-ver-{nonce}"));
        fs::create_dir_all(tmp_repo.join("src")).unwrap();

        let git_ok = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "init"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !git_ok {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        }
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "config", "user.email", "test@arch.local"])
            .output();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "config", "user.name", "Arch Test"])
            .output();

        // 初始提交包含业务代码与 .arch/
        fs::write(tmp_repo.join("src/biz.ts"), "export const v = 1;\n").unwrap();
        let engine = FsEngine::new();
        engine
            .init_workspace(tmp_repo.to_str().unwrap(), Some("Version Demo"), |_| {})
            .unwrap();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "add", "-A"])
            .output();
        let init_commit = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "commit", "-m", "initial commit"])
            .output();
        if !init_commit.map(|o| o.status.success()).unwrap_or(false) {
            let _ = fs::remove_dir_all(&tmp_repo);
            return;
        }

        // 模拟用户已手动 git add 业务代码（必须确保 commit_arch_version 绝不夹带它！）
        fs::write(tmp_repo.join("src/biz.ts"), "export const v = 2;\n").unwrap();
        let _ = Command::new("git")
            .args(["-C", tmp_repo.to_str().unwrap(), "add", "src/biz.ts"])
            .output();

        // 改动 .arch/ 并新增规则文件
        engine
            .write_file_atomic(
                "model/entities.yaml",
                "schemaVersion: \"0.2\"\nentities:\n  svc_pay:\n    kind: service\n    name: Payment Service\n",
            )
            .unwrap();
        engine
            .write_file_atomic("rules.yaml", "schemaVersion: \"0.3\"\nrules: []\n")
            .unwrap();

        // 空消息必须被拦截
        assert!(engine.commit_arch_version("   ").is_err());

        let created = engine
            .commit_arch_version("feat(arch): 新增支付服务与治理规则")
            .unwrap();
        assert_eq!(created.message, "feat(arch): 新增支付服务与治理规则");
        assert!(!created.short_hash.is_empty());

        // 校验最新提交仅包含 .arch/ 文件，绝对未夹带 src/biz.ts
        let show_files = Command::new("git")
            .args([
                "-C",
                tmp_repo.to_str().unwrap(),
                "show",
                "--name-only",
                "--format=",
                "HEAD",
            ])
            .output()
            .unwrap();
        let committed_list = String::from_utf8_lossy(&show_files.stdout);
        assert!(committed_list.contains(".arch/model/entities.yaml"));
        assert!(committed_list.contains(".arch/rules.yaml"));
        assert!(!committed_list.contains("src/biz.ts"));

        // .arch/ 无剩余变更时再次提交必须被拒绝
        assert!(engine.commit_arch_version("no changes").is_err());

        // 历史列表返回两次架构提交（最新在前）
        let commits = engine.list_arch_commits(10).unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].hash, created.hash);
        assert_eq!(commits[1].message, "initial commit");

        let _ = fs::remove_dir_all(&tmp_repo);
    }

    #[test]
    fn list_and_read_repo_assets_respects_archignore_and_blocks_traversal() {
        let tmp_repo = std::env::temp_dir().join(format!(
            "arch-wb-scan-test-{}",
            TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&tmp_repo);
        fs::create_dir_all(tmp_repo.join("deploy")).unwrap();
        fs::create_dir_all(tmp_repo.join("ignored_dir")).unwrap();
        fs::create_dir_all(tmp_repo.join("node_modules/pkg")).unwrap();

        fs::write(tmp_repo.join(".archignore"), "ignored_dir/\n**/*.mock.yaml\n").unwrap();
        fs::write(
            tmp_repo.join("docker-compose.yml"),
            "services:\n  api:\n    image: node:20\n",
        )
        .unwrap();
        fs::write(
            tmp_repo.join("deploy/service.yaml"),
            "apiVersion: apps/v1\nkind: Deployment\n",
        )
        .unwrap();
        fs::write(tmp_repo.join("deploy/fake.mock.yaml"), "mock: true\n").unwrap();
        fs::write(tmp_repo.join("ignored_dir/db.sql"), "CREATE TABLE t(id int);\n").unwrap();
        fs::write(tmp_repo.join("node_modules/pkg/a.yaml"), "skip: true\n").unwrap();
        fs::create_dir_all(tmp_repo.join("prisma")).unwrap();
        fs::write(
            tmp_repo.join("prisma/schema.prisma"),
            "model User {\n  id String @id\n}\n",
        )
        .unwrap();
        fs::write(tmp_repo.join("go.mod"), "module example.com/orders\n").unwrap();
        fs::write(tmp_repo.join("package-lock.json"), "{}\n").unwrap();

        let engine = FsEngine::new();
        engine
            .init_workspace(tmp_repo.to_str().unwrap(), Some("Scan Demo"), |_| {})
            .unwrap();

        let files = engine.list_repo_asset_files().unwrap();
        assert!(files.contains(&"docker-compose.yml".to_string()));
        assert!(files.contains(&"deploy/service.yaml".to_string()));
        assert!(files.contains(&"prisma/schema.prisma".to_string()));
        assert!(files.contains(&"go.mod".to_string()));
        assert!(!files.contains(&"package-lock.json".to_string()));
        assert!(!files.contains(&"deploy/fake.mock.yaml".to_string()));
        assert!(!files.contains(&"ignored_dir/db.sql".to_string()));
        assert!(!files.iter().any(|p| p.contains("node_modules")));

        let compose = engine.read_repo_file("docker-compose.yml").unwrap();
        assert!(compose.unwrap().contains("node:20"));
        assert!(engine.read_repo_file("../outside.yaml").is_err());

        let _ = fs::remove_dir_all(&tmp_repo);
    }

    #[test]
    fn prepare_project_dir_sanitizes_names_and_avoids_collisions() {
        let tmp_ws = std::env::temp_dir().join(format!(
            "arch-wb-ws-root-test-{}",
            TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&tmp_ws);

        assert_eq!(
            FsEngine::sanitize_project_folder_name("  电商订单 / 核心:*系统  "),
            "电商订单-核心-系统"
        );
        assert_eq!(FsEngine::sanitize_project_folder_name("CON"), "proj-CON");
        assert_eq!(FsEngine::sanitize_project_folder_name("..."), "arch-project");

        // 相对路径或含 .. 的工作空间根路径必须拒绝
        assert!(FsEngine::ensure_workspace_root("relative/path").is_err());
        assert!(FsEngine::prepare_project_dir(tmp_ws.join("../escape").to_str().unwrap(), "demo").is_err());

        let first = FsEngine::prepare_project_dir(tmp_ws.to_str().unwrap(), "Order Service").unwrap();
        let second = FsEngine::prepare_project_dir(tmp_ws.to_str().unwrap(), "Order Service").unwrap();
        assert_ne!(first, second);
        assert!(PathBuf::from(&first).is_dir());
        assert!(PathBuf::from(&second).is_dir());
        assert!(second.ends_with("Order-Service-2"));

        let _ = fs::remove_dir_all(&tmp_ws);
    }
}
