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
}
