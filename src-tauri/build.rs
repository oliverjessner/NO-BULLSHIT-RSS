#[cfg(target_os = "macos")]
fn lock_desktop_resources() -> std::fs::File {
    let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("missing repository directory")
        .join(".desktop-cache");
    std::fs::create_dir_all(&directory).expect("failed to create desktop cache");
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(directory.join("desktop-resources.lock"))
        .expect("failed to open desktop resource lock");
    lock.lock().expect("failed to lock desktop resources");
    lock
}

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("src/watchdog_permissions.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("watchdog_permissions");
        cc::Build::new()
            .file("src/article_viewer.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("article_viewer");
        let mut dock = cc::Build::new();
        dock.file("src/dock_menu.m")
            .flag("-fobjc-arc")
            .flag("-fblocks");
        if std::env::var_os("CARGO_FEATURE_NATIVE_VIEWER_QA").is_some()
            && std::env::var("PROFILE").as_deref() == Ok("debug")
        {
            dock.define("NBS_NATIVE_QA", None);
        }
        dock.compile("dock_menu");
        println!("cargo:rerun-if-changed=src/dock_menu.m");
        println!("cargo:rustc-link-lib=framework=Cocoa");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rerun-if-changed=src/article_viewer.m");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rerun-if-changed=src/watchdog_permissions.m");
    }
    let native_qa = std::env::var_os("CARGO_FEATURE_NATIVE_VIEWER_QA").is_some()
        && std::env::var("PROFILE").as_deref() == Ok("debug")
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    if native_qa {
        cc::Build::new()
            .file("src/native_viewer_qa.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("native_viewer_qa");
        println!("cargo:rustc-link-lib=framework=Cocoa");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rerun-if-changed=src/native_viewer_qa.m");
    }
    let commands: &'static [&'static str] = if native_qa {
        &[
            "open_external",
            "sync_article_viewer",
            "toggle_devtools",
            "selection_menu",
            "set_app_language",
            "save_export",
            "about_take_request",
            "dock_take_request",
            "watchdog_notification_permission",
            "watchdog_take_target",
            "native_viewer_qa_inspect",
            "native_viewer_qa_resize",
            "native_viewer_qa_finish",
            "native_viewer_qa_dock_menu",
        ]
    } else {
        &[
            "open_external",
            "sync_article_viewer",
            "toggle_devtools",
            "selection_menu",
            "set_app_language",
            "save_export",
            "about_take_request",
            "dock_take_request",
            "watchdog_notification_permission",
            "watchdog_take_target",
        ]
    };
    // Preparation must finish before tauri-build walks/copies the runtime tree.
    #[cfg(target_os = "macos")]
    let _resources_lock = lock_desktop_resources();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("failed to build desktop resources");
}
