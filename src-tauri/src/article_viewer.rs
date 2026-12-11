#[cfg(target_os = "macos")]
use std::{
    ffi::{c_char, c_void, CStr},
    sync::mpsc,
    time::Duration,
};
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{AppHandle, Webview};
#[cfg(not(target_os = "macos"))]
use tauri::{LogicalPosition, LogicalSize};

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn nbs_article_viewer_set_bounds(
        main: *mut c_void,
        article: *mut c_void,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        error: *mut c_char,
        error_size: usize,
    ) -> bool;
}

#[cfg(target_os = "macos")]
pub(super) async fn set_bounds(
    app: &AppHandle,
    view: &Webview,
    bounds: &super::ViewerBounds,
) -> Result<(), String> {
    let main = app.get_webview("main").ok_or("Main webview is closed")?;
    let article = view.clone();
    let values = [bounds.x, bounds.y, bounds.width, bounds.height];
    let (send, receive) = mpsc::channel();
    main.with_webview(move |main| {
        let main = main.inner() as usize;
        let failed = send.clone();
        if let Err(error) = article.with_webview(move |article| {
            let mut error = [0 as c_char; 512];
            let placed = unsafe {
                nbs_article_viewer_set_bounds(
                    main as *mut c_void,
                    article.inner(),
                    values[0],
                    values[1],
                    values[2],
                    values[3],
                    error.as_mut_ptr(),
                    error.len(),
                )
            };
            let result = if placed {
                Ok(())
            } else {
                let message = unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
                Err(if message.is_empty() {
                    "Could not place native article webview".into()
                } else {
                    message.into_owned()
                })
            };
            let _ = send.send(result);
        }) {
            let _ = failed.send(Err(error.to_string()));
        }
    })
    .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(Duration::from_secs(10))
            .map_err(|error| error.to_string())?
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn set_bounds(
    _app: &AppHandle,
    view: &Webview,
    bounds: &super::ViewerBounds,
) -> Result<(), String> {
    view.set_bounds(tauri::Rect {
        position: LogicalPosition::new(bounds.x, bounds.y).into(),
        size: LogicalSize::new(bounds.width, bounds.height).into(),
    })
    .map_err(|error| error.to_string())
}
