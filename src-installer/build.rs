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

    println!("cargo:rerun-if-changed={}", app_exe.display());
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.png");
    println!("cargo:rerun-if-changed=ui/index.html");

    if !app_exe.exists() {
        panic!(
            "主程序二进制不存在：{}。请先执行 cargo build --release --features custom-protocol --manifest-path src-tauri/Cargo.toml",
            app_exe.display()
        );
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let payload_gz = out_dir.join("app_payload.gz");

    let mut input = File::open(&app_exe).expect("failed to open main app exe");
    let output = File::create(&payload_gz).expect("failed to create app_payload.gz");
    let mut encoder = GzEncoder::new(output, Compression::best());
    io::copy(&mut input, &mut encoder).expect("failed to compress main app exe");
    let mut inner = encoder.finish().expect("failed to finalize gzip payload");
    inner.flush().expect("failed to flush gzip payload");

    let raw_size = fs::metadata(&app_exe).map(|m| m.len()).unwrap_or(0);
    println!("cargo:rustc-env=ARCH_PAYLOAD_RAW_BYTES={raw_size}");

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
