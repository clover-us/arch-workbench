use flate2::write::GzEncoder;
use flate2::Compression;
use std::env;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let app_exe = manifest_dir
        .join("..")
        .join("src-tauri")
        .join("target")
        .join("release")
        .join("arch-workbench-desktop.exe");

    let mcp_script = manifest_dir
        .join("..")
        .join("dist-mcp")
        .join("arch-mcp-server.mjs");
    let cli_script = manifest_dir
        .join("..")
        .join("dist-cli")
        .join("arch-cli.mjs");

    println!("cargo:rerun-if-changed={}", app_exe.display());
    println!("cargo:rerun-if-changed={}", mcp_script.display());
    println!("cargo:rerun-if-changed={}", cli_script.display());
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.png");
    println!("cargo:rerun-if-changed=ui/index.html");

    if !app_exe.exists() {
        panic!(
            "主程序二进制不存在：{}。请先执行 cargo build --release --features custom-protocol --manifest-path src-tauri/Cargo.toml",
            app_exe.display()
        );
    }
    if !mcp_script.exists() {
        panic!(
            "本地 MCP Server 单文件不存在：{}。请先执行 npm run build:mcp",
            mcp_script.display()
        );
    }
    if !cli_script.exists() {
        panic!(
            "独立 CLI 单文件不存在：{}。请先执行 npm run build:cli",
            cli_script.display()
        );
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let payload_gz = out_dir.join("app_payload.gz");
    let mcp_gz = out_dir.join("mcp_payload.gz");
    let cli_gz = out_dir.join("cli_payload.gz");

    let mut input = File::open(&app_exe).expect("failed to open main app exe");
    let output = File::create(&payload_gz).expect("failed to create app_payload.gz");
    let mut encoder = GzEncoder::new(output, Compression::best());
    io::copy(&mut input, &mut encoder).expect("failed to compress main app exe");
    let mut inner = encoder.finish().expect("failed to finalize gzip payload");
    inner.flush().expect("failed to flush gzip payload");

    let mut mcp_in = File::open(&mcp_script).expect("failed to open arch-mcp-server.mjs");
    let mcp_out = File::create(&mcp_gz).expect("failed to create mcp_payload.gz");
    let mut mcp_encoder = GzEncoder::new(mcp_out, Compression::best());
    io::copy(&mut mcp_in, &mut mcp_encoder).expect("failed to compress arch-mcp-server.mjs");
    let mut mcp_inner = mcp_encoder.finish().expect("failed to finalize mcp gzip payload");
    mcp_inner.flush().expect("failed to flush mcp gzip payload");

    let mut cli_in = File::open(&cli_script).expect("failed to open arch-cli.mjs");
    let cli_out = File::create(&cli_gz).expect("failed to create cli_payload.gz");
    let mut cli_encoder = GzEncoder::new(cli_out, Compression::best());
    io::copy(&mut cli_in, &mut cli_encoder).expect("failed to compress arch-cli.mjs");
    let mut cli_inner = cli_encoder.finish().expect("failed to finalize cli gzip payload");
    cli_inner.flush().expect("failed to flush cli gzip payload");

    let raw_size = fs::metadata(&app_exe).map(|m| m.len()).unwrap_or(0);
    let mcp_size = fs::metadata(&mcp_script).map(|m| m.len()).unwrap_or(0);
    let cli_size = fs::metadata(&cli_script).map(|m| m.len()).unwrap_or(0);
    println!("cargo:rustc-env=ARCH_PAYLOAD_RAW_BYTES={raw_size}");
    println!("cargo:rustc-env=ARCH_MCP_RAW_BYTES={}", mcp_size + cli_size);

    // Ensure tauri-build embeds our icons/icon.ico into the Setup .exe Windows PE resource
    let mut attrs = tauri_build::Attributes::new();
    let ico_path = manifest_dir
        .join("..")
        .join("src-tauri")
        .join("icons")
        .join("icon.ico");
    let win_attrs = tauri_build::WindowsAttributes::new().window_icon_path(ico_path);
    attrs = attrs.windows_attributes(win_attrs);
    tauri_build::try_build(attrs).expect("failed to run tauri-build for setup");
}
