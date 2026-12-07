use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

#[derive(Default)]
pub struct State(AtomicBool);

impl State {
    fn request(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    fn take(&self) -> bool {
        self.0.swap(false, Ordering::SeqCst)
    }
}

#[tauri::command]
pub fn about_take_request<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> bool {
    app.state::<State>().take()
}

pub fn show(app: &tauri::AppHandle) {
    // Keep requests until the local frontend consumes them, including while its
    // window is closed or still loading. Repeated menu clicks share one modal.
    app.state::<State>().request();
    if let Err(error) = crate::create_main(app) {
        eprintln!("Failed to show the main window for About: {error}");
        return;
    }
    if let Some(main) = app.get_webview("main") {
        // The article reader is a sibling native webview; give the app view
        // keyboard focus before it opens the shared modal.
        if let Err(error) = main.set_focus() {
            eprintln!("Failed to focus the About frontend: {error}");
        }
        if let Err(error) = main.eval("window.dispatchEvent(new Event('nbs:about'))") {
            eprintln!("Failed to notify the About frontend: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn about_metadata_and_request_ipc_are_available_only_to_the_local_reader() {
        let app = tauri::test::mock_builder()
            .manage(State::default())
            .invoke_handler(tauri::generate_handler![about_take_request])
            .build(tauri::generate_context!())
            .unwrap();
        for (label, url, allowed) in [
            ("main", "tauri://localhost", true),
            ("main", "http://127.0.0.1:1377", true),
            ("main", "http://127.0.0.1:49152", true),
            ("main", "https://example.com", false),
            ("article", "tauri://localhost", false),
            ("article-remote", "http://127.0.0.1:49152", false),
        ] {
            let webview = app.get_webview_window(label).unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                    .build()
                    .unwrap()
            });
            for command in [
                "plugin:app|name",
                "plugin:app|version",
                "about_take_request",
            ] {
                let response = tauri::test::get_ipc_response(
                    &webview,
                    tauri::webview::InvokeRequest {
                        cmd: command.into(),
                        callback: tauri::ipc::CallbackFn(0),
                        error: tauri::ipc::CallbackFn(1),
                        url: url.parse().unwrap(),
                        body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                        headers: Default::default(),
                        invoke_key: tauri::test::INVOKE_KEY.to_string(),
                    },
                );
                assert_eq!(
                    response.is_ok(),
                    allowed,
                    "{label} at {url}: {command}: {response:?}"
                );
                if allowed && command.starts_with("plugin:app|") {
                    let value: String = response.unwrap().deserialize().unwrap();
                    let expected = if command.ends_with("name") {
                        app.package_info().name.clone()
                    } else {
                        app.package_info().version.to_string()
                    };
                    assert_eq!(value, expected);
                }
            }
        }
    }

    #[test]
    fn early_menu_requests_survive_until_the_frontend_is_ready_and_coalesce() {
        let state = State::default();
        assert!(!state.take());
        state.request();
        state.request();
        assert!(state.take());
        assert!(!state.take());
    }

    #[test]
    fn a_new_menu_request_can_reopen_about_after_the_previous_one_was_consumed() {
        let state = State::default();
        state.request();
        assert!(state.take());
        state.request();
        assert!(state.take());
    }
}
