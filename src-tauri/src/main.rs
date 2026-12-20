// MermaidEditor shell: window, lifecycle, native dialogs, file IO, settings
// and the clipboard. The only crate that talks to Tauri; all editing logic
// lives in the frontend (offline - no network capability is declared).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use tauri::{Emitter, Manager};

const SETTINGS_FILE: &str = "editor-settings.json";

/// The About credits: generated at build time by `tools/gen-credits.mjs`
/// from the manifests and the locked dependency trees (the build chain runs
/// it before bundling, so a build can never embed stale credits). The
/// gate's freshness step regenerates this text in memory and compares.
const CREDITS: &str = include_str!("../credits.txt");

/// Mirrors the page's dirty flag so the shell can decide about close
/// requests without round-tripping through the webview at close time.
static DIRTY: AtomicBool = AtomicBool::new(false);

/// The About dialog's content: app line, author, bundled engine versions
/// and every third-party component with its license expression.
#[tauri::command]
fn read_credits() -> String {
    CREDITS.to_string()
}

#[tauri::command]
fn set_dirty(dirty: bool) {
    DIRTY.store(dirty, Ordering::SeqCst);
}

/// The page asks the shell to close after the confirm dialog resolved.
#[tauri::command]
fn request_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

fn settings_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|p| p.join(SETTINGS_FILE))
}

#[tauri::command]
fn open_dialog(app: tauri::AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Diagram and text files", &["mmd", "mermaid", "md", "txt"])
        .add_filter("All files", &["*"])
        .pick_file(move |file| {
            let path = file.and_then(|f| match f {
                tauri_plugin_dialog::FilePath::Path(p) => Some(p.display().to_string()),
                _ => None,
            });
            let _ = tx.send(path);
        });
    rx.recv().ok().flatten()
}

#[tauri::command]
fn save_dialog(app: tauri::AppHandle, default_name: String) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("Mermaid diagram", &["mmd", "mermaid"])
        .add_filter("Markdown", &["md"])
        .add_filter("Plain text", &["txt"])
        .save_file(move |file| {
            let path = file.and_then(|f| match f {
                tauri_plugin_dialog::FilePath::Path(p) => Some(p.display().to_string()),
                _ => None,
            });
            let _ = tx.send(path);
        });
    rx.recv().ok().flatten()
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("{}: {}", path, e))?;
    let mut text = String::from_utf8_lossy(&bytes).to_string();
    // Strip a leading BOM so parsing sees clean text.
    if text.starts_with('\u{feff}') {
        text = text.trim_start_matches('\u{feff}').to_string();
    }
    Ok(text)
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| format!("{}: {}", path, e))
}

/// Binary write (PNG export): the page sends base64; decode establishedly
/// with the base64 crate, never by hand.
#[tauri::command]
fn write_binary_file(path: String, base64_data: String) -> Result<(), String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("invalid base64: {e}"))?;
    fs::write(&path, bytes).map_err(|e| format!("{}: {}", path, e))
}

#[tauri::command]
fn settings_load(app: tauri::AppHandle) -> Option<String> {
    let p = settings_path(&app)?;
    fs::read_to_string(p).ok()
}

#[tauri::command]
fn settings_save(app: tauri::AppHandle, json: String) -> Result<(), String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("no config dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::write(dir.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn clipboard_write(app: tauri::AppHandle, text: String) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_title(app: tauri::AppHandle, title: String) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&title);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // With unsaved changes the page shows its confirm dialog;
                // it closes the window through request_close afterwards.
                if DIRTY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("me:confirm-close", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_dialog,
            save_dialog,
            read_text_file,
            write_text_file,
            write_binary_file,
            settings_load,
            settings_save,
            clipboard_write,
            set_window_title,
            set_dirty,
            request_close,
            read_credits
        ])
        .run(tauri::generate_context!())
        .expect("error while running MermaidEditor");
}
