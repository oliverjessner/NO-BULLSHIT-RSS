use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::{
    ffi::{c_char, CStr, CString},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Destination {
    Main,
    Digest,
    Stories,
    Rankings,
    Watchdog,
    Analytics,
    Settings,
}

const SECTIONS: &[(Destination, &str, &str)] = &[
    (Destination::Main, "main", "Feed"),
    (Destination::Digest, "digest", "Digest"),
    (Destination::Stories, "stories", "Stories"),
    (Destination::Rankings, "rankings", "Most read"),
    (Destination::Watchdog, "watchdog", "Watchdog"),
    (Destination::Analytics, "analytics", "Analytics"),
    (Destination::Settings, "settings", "Settings"),
];

#[derive(Default)]
pub struct State(Mutex<Option<Destination>>);
impl State {
    fn request(&self, destination: Destination) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = Some(destination);
    }
    fn take(&self) -> Option<Destination> {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
    }
}

#[tauri::command]
pub fn dock_take_request<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Option<Destination> {
    app.state::<State>().take()
}

#[cfg(target_os = "macos")]
static APP: OnceLock<AppHandle> = OnceLock::new();
#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn nbs_dock_menu_set_language(german: bool);
    fn nbs_dock_menu_set_watchdog_count(count: u64);
    fn nbs_dock_menu_install(
        entries: *const c_char,
        request: extern "C" fn(i32),
        error: *mut c_char,
        error_size: usize,
    ) -> bool;
}

#[cfg(target_os = "macos")]
extern "C" fn requested(index: i32) {
    let Some((destination, _, _)) = usize::try_from(index)
        .ok()
        .and_then(|index| SECTIONS.get(index))
    else {
        return;
    };
    let Some(app) = APP.get() else {
        return;
    };
    if let Err(error) = open(app, *destination) {
        eprintln!("Could not open Dock section: {error}");
    }
}

#[cfg(target_os = "macos")]
fn open(app: &AppHandle, destination: Destination) -> Result<(), String> {
    app.state::<State>().request(destination);
    app.show().map_err(|error| error.to_string())?;
    crate::create_main(app).map_err(|error| error.to_string())?;
    if let Some(main) = app.get_webview("main") {
        main.set_focus().map_err(|error| error.to_string())?;
        main.eval("window.dispatchEvent(new Event('nbs:dock-navigation'))")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn set_language(app: &AppHandle, german: bool) -> Result<(), String> {
    app.run_on_main_thread(move || unsafe { nbs_dock_menu_set_language(german) })
        .map_err(|error| error.to_string())
}

pub fn set_watchdog_count(app: &AppHandle, count: u64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(move || unsafe { nbs_dock_menu_set_watchdog_count(count) })
        .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, count);
    Ok(())
}

pub fn install(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        APP.set(app.clone())
            .map_err(|_| "Dock menu already installed")?;
        let entries = SECTIONS
            .iter()
            .map(|(_, view, label)| serde_json::json!({"view":view,"label":label}))
            .collect::<Vec<_>>();
        let entries =
            CString::new(serde_json::to_string(&entries).map_err(|error| error.to_string())?)
                .map_err(|error| error.to_string())?;
        let mut error = [0 as c_char; 512];
        if !unsafe {
            nbs_dock_menu_install(entries.as_ptr(), requested, error.as_mut_ptr(), error.len())
        } {
            return Err(unsafe { CStr::from_ptr(error.as_ptr()) }
                .to_string_lossy()
                .into_owned());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}

#[cfg(all(feature = "native-viewer-qa", debug_assertions, target_os = "macos"))]
mod qa {
    use super::*;
    use std::{
        ffi::c_void,
        sync::mpsc,
        time::{Duration, Instant},
    };
    type Sender = mpsc::Sender<Result<serde_json::Value, String>>;
    unsafe extern "C" {
        fn nbs_dock_menu_qa(
            view: *const c_char,
            context: *mut c_void,
            complete: extern "C" fn(*mut c_void, *mut c_char),
        );
        fn nbs_dock_menu_qa_free(report: *mut c_char);
    }
    extern "C" fn completed(context: *mut c_void, report: *mut c_char) {
        let sender = unsafe { Box::from_raw(context as *mut Sender) };
        let result = if report.is_null() {
            Err("Dock menu inspection returned no report".into())
        } else {
            let bytes = unsafe { CStr::from_ptr(report).to_bytes().to_vec() };
            unsafe { nbs_dock_menu_qa_free(report) };
            serde_json::from_slice::<serde_json::Value>(&bytes)
                .map_err(|error| error.to_string())
                .and_then(|value| {
                    if let Some(error) = value.get("error").and_then(serde_json::Value::as_str) {
                        Err(error.to_string())
                    } else {
                        Ok(value)
                    }
                })
        };
        let _ = sender.send(result);
    }
    async fn prepare_window(app: &AppHandle, action: &str) -> Result<serde_json::Value, String> {
        let window = app.get_window("main").ok_or("Main window is closed")?;
        match action {
            "hide" => app.hide(),
            "minimize" => window.minimize(),
            "close" => window.close(),
            _ => return Err("Unknown QA window action".into()),
        }
        .map_err(|error| error.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut stable = 0;
        let mut last = serde_json::Value::Null;
        while Instant::now() < deadline {
            if action == "close" {
                if app.get_window("main").is_none() {
                    return Ok(serde_json::json!({"closed": true, "windowExists": false}));
                }
            } else {
                // Query actual Cocoa state after the queued window operation.
                // Hide/minimize animations must finish before the real Dock action.
                last =
                    crate::native_viewer_qa::native_viewer_qa_inspect(app.clone(), false).await?;
                let ready = if action == "hide" {
                    last["window"]["appHidden"].as_bool() == Some(true)
                        && last["window"]["visible"].as_bool() == Some(false)
                } else {
                    last["window"]["miniaturized"].as_bool() == Some(true)
                };
                stable = if ready { stable + 1 } else { 0 };
                if stable >= 2 {
                    return Ok(last["window"].clone());
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(format!("QA window did not settle after {action}: {last}"))
    }
    pub async fn inspect(
        app: AppHandle,
        view: Option<String>,
        window_action: Option<String>,
    ) -> Result<serde_json::Value, String> {
        if view
            .as_deref()
            .is_some_and(|view| !SECTIONS.iter().any(|(_, id, _)| *id == view))
        {
            return Err("Unknown Dock section".into());
        }
        let prepared = if let Some(action) = window_action.as_deref() {
            prepare_window(&app, action).await?
        } else {
            serde_json::Value::Null
        };
        let view = view
            .map(CString::new)
            .transpose()
            .map_err(|error| error.to_string())?;
        let (send, receive) = mpsc::channel::<Result<serde_json::Value, String>>();
        let context = Box::into_raw(Box::new(send)) as usize;
        if let Err(error) = app.run_on_main_thread(move || unsafe {
            nbs_dock_menu_qa(
                view.as_ref().map_or(std::ptr::null(), |view| view.as_ptr()),
                context as *mut c_void,
                completed,
            );
        }) {
            unsafe { drop(Box::from_raw(context as *mut Sender)) };
            return Err(error.to_string());
        }
        let mut result = tauri::async_runtime::spawn_blocking(move || {
            receive
                .recv_timeout(Duration::from_secs(10))
                .map_err(|error| error.to_string())?
        })
        .await
        .map_err(|error| error.to_string())??;
        result["windowExists"] = serde_json::json!(app.get_window("main").is_some());
        result["prepared"] = prepared;
        if let Some(window) = app.get_window("main") {
            result["windowVisible"] =
                serde_json::json!(window.is_visible().map_err(|error| error.to_string())?);
            result["windowMinimized"] =
                serde_json::json!(window.is_minimized().map_err(|error| error.to_string())?);
        }
        Ok(result)
    }
}

#[cfg(all(feature = "native-viewer-qa", debug_assertions, target_os = "macos"))]
#[tauri::command]
pub async fn native_viewer_qa_dock_menu(
    app: AppHandle,
    view: Option<String>,
    window_action: Option<String>,
) -> Result<serde_json::Value, String> {
    qa::inspect(app, view, window_action).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_destination_survives_startup_and_the_latest_selection_wins() {
        let state = State::default();
        assert_eq!(state.take(), None);
        state.request(Destination::Digest);
        state.request(Destination::Settings);
        assert_eq!(state.take(), Some(Destination::Settings));
        assert_eq!(state.take(), None);
        state.request(Destination::Main);
        assert_eq!(state.take(), Some(Destination::Main));
    }
    #[test]
    fn pending_dock_navigation_is_only_available_to_the_local_main_reader() {
        let app = tauri::test::mock_builder()
            .manage(State::default())
            .invoke_handler(tauri::generate_handler![dock_take_request])
            .build(tauri::generate_context!())
            .unwrap();
        for (label, url, allowed) in [
            ("main", "tauri://localhost", true),
            ("main", "http://127.0.0.1:49152", true),
            ("main", "https://example.com", false),
            ("article", "tauri://localhost", false),
            ("article-remote", "http://127.0.0.1:49152", false),
        ] {
            let view = app.get_webview_window(label).unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                    .build()
                    .unwrap()
            });
            app.state::<State>().request(Destination::Analytics);
            let response = tauri::test::get_ipc_response(
                &view,
                tauri::webview::InvokeRequest {
                    cmd: "dock_take_request".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: url.parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.to_string(),
                },
            );
            assert_eq!(response.is_ok(), allowed, "{label} {url}: {response:?}");
            if allowed {
                assert_eq!(
                    response.unwrap().deserialize::<String>().unwrap(),
                    "analytics"
                );
            } else {
                assert_eq!(app.state::<State>().take(), Some(Destination::Analytics));
            }
        }
    }
}
