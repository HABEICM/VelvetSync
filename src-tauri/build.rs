fn main() {
    #[cfg(windows)]
    {
        if let Ok(out_dir) = std::env::var("OUT_DIR") {
            let src_icon = std::path::Path::new("icons").join("icon.ico");
            let dst_icon = std::path::Path::new(&out_dir).join("icon.ico");
            if src_icon.exists() && std::fs::copy(&src_icon, &dst_icon).is_ok() {
                let windows = tauri_build::WindowsAttributes::new().window_icon_path(dst_icon);
                tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
                    .expect("failed to run tauri-build");
                return;
            }
        }
    }
    tauri_build::build()
}
