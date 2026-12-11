//! Debug-only inspection of this application's own Cocoa view hierarchy.
//! The parent module and native build are gated by native-viewer-qa + macOS.

use serde_json::Value;
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{AppHandle, LogicalSize, Manager};

static SNAPSHOT_NUMBER: AtomicUsize = AtomicUsize::new(0);

unsafe extern "C" {
    fn nbs_native_viewer_qa_inspect_async(
        main: *mut c_void,
        article: *mut c_void,
        png_path: *const c_char,
        context: *mut c_void,
        completion: extern "C" fn(*mut c_void, *mut c_char),
    );
    fn nbs_native_viewer_qa_free(value: *mut c_char);
    fn nbs_native_viewer_qa_evaluate(view: *mut c_void, script: *const c_char);
}

pub fn evaluate_bootstrap(view: &tauri::Webview, script: String) -> Result<(), String> {
    let script = CString::new(script).map_err(|error| error.to_string())?;
    view.with_webview(move |platform| unsafe {
        nbs_native_viewer_qa_evaluate(platform.inner(), script.as_ptr());
    })
    .map_err(|error| error.to_string())
}

fn output_dir() -> Result<PathBuf, String> {
    let path = PathBuf::from(
        std::env::var_os("RSS_NATIVE_QA_OUTPUT_DIR").ok_or("Missing RSS_NATIVE_QA_OUTPUT_DIR")?,
    );
    if !path.is_absolute() {
        return Err("RSS_NATIVE_QA_OUTPUT_DIR must be absolute".into());
    }
    std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    Ok(path)
}

fn parse_report(raw: *mut c_char) -> Result<Value, String> {
    if raw.is_null() {
        return Err("Native viewer inspection returned no report".into());
    }
    let bytes = unsafe { CStr::from_ptr(raw).to_bytes().to_vec() };
    unsafe { nbs_native_viewer_qa_free(raw) };
    let report: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if let Some(error) = report.get("error").and_then(Value::as_str) {
        eprintln!("NBS_NATIVE_QA_INSPECT native_error={error}");
        return Err(error.into());
    }
    Ok(report)
}

type InspectionSender = mpsc::Sender<Result<Value, String>>;

extern "C" fn inspection_complete(context: *mut c_void, raw: *mut c_char) {
    eprintln!(
        "NBS_NATIVE_QA_INSPECT ffi_completion null={}",
        raw.is_null()
    );
    let send = unsafe { Box::from_raw(context as *mut InspectionSender) };
    let _ = send.send(parse_report(raw));
}

fn inspect_async(main: usize, article: usize, path: Option<CString>, send: InspectionSender) {
    eprintln!(
        "NBS_NATIVE_QA_INSPECT ffi_dispatch snapshot={}",
        path.is_some()
    );
    let context = Box::into_raw(Box::new(send)) as *mut c_void;
    unsafe {
        nbs_native_viewer_qa_inspect_async(
            main as *mut c_void,
            article as *mut c_void,
            path.as_ref()
                .map_or(std::ptr::null(), |value| value.as_ptr()),
            context,
            inspection_complete,
        );
    }
    eprintln!("NBS_NATIVE_QA_INSPECT ffi_queued");
}

#[tauri::command]
pub async fn native_viewer_qa_inspect(app: AppHandle, snapshot: bool) -> Result<Value, String> {
    eprintln!("NBS_NATIVE_QA_INSPECT requested snapshot={snapshot}");
    let output = output_dir()?;
    let path = if snapshot {
        let number = SNAPSHOT_NUMBER.fetch_add(1, Ordering::Relaxed) + 1;
        let path = output.join(format!("native-viewer-{number:04}.png"));
        Some(
            CString::new(path.to_str().ok_or("QA output path is not UTF-8")?)
                .map_err(|error| error.to_string())?,
        )
    } else {
        None
    };
    let main = app.get_webview("main").ok_or("Main webview is not open")?;
    let article = app.get_webview("article");
    let (send, receive) = mpsc::channel();
    eprintln!(
        "NBS_NATIVE_QA_INSPECT dispatch_main article={}",
        article.is_some()
    );
    main.with_webview(move |main| {
        eprintln!("NBS_NATIVE_QA_INSPECT main_callback");
        let main = main.inner() as usize;
        if let Some(article) = article {
            let failed = send.clone();
            eprintln!("NBS_NATIVE_QA_INSPECT dispatch_article");
            if let Err(error) = article.with_webview(move |article| {
                eprintln!("NBS_NATIVE_QA_INSPECT article_callback");
                inspect_async(main, article.inner() as usize, path, send);
            }) {
                eprintln!("NBS_NATIVE_QA_INSPECT article_dispatch_error={error}");
                let _ = failed.send(Err(error.to_string()));
            }
        } else {
            inspect_async(main, 0, path, send);
        }
    })
    .map_err(|error| {
        eprintln!("NBS_NATIVE_QA_INSPECT main_dispatch_error={error}");
        error.to_string()
    })?;
    eprintln!("NBS_NATIVE_QA_INSPECT awaiting_callback");
    let result = tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(Duration::from_secs(10))
            .map_err(|error| {
                eprintln!("NBS_NATIVE_QA_INSPECT receive_error={error}");
                error.to_string()
            })?
    })
    .await
    .map_err(|error| error.to_string())?;
    eprintln!(
        "NBS_NATIVE_QA_INSPECT complete ok={} error={:?}",
        result.is_ok(),
        result.as_ref().err()
    );
    result
}

#[tauri::command]
pub async fn native_viewer_qa_resize(
    app: AppHandle,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !width.is_finite()
        || !height.is_finite()
        || !(800.0..=4000.0).contains(&width)
        || !(600.0..=3000.0).contains(&height)
    {
        return Err("QA window dimensions must be finite and within 800x600..4000x3000".into());
    }
    app.get_window("main")
        .ok_or("Main window is not open")?
        .set_size(LogicalSize::new(width, height))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn native_viewer_qa_finish(app: AppHandle, report: Value) -> Result<(), String> {
    let ok = report
        .get("ok")
        .and_then(Value::as_bool)
        .ok_or("QA report must contain boolean ok")?;
    let bytes = serde_json::to_vec_pretty(&report).map_err(|error| error.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("QA report exceeds 4 MiB".into());
    }
    let output = output_dir()?;
    let temporary = output.join("report.json.tmp");
    std::fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(temporary, output.join("report.json")).map_err(|error| error.to_string())?;
    app.exit(if ok { 0 } else { 1 });
    Ok(())
}
