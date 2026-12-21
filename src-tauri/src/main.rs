// MermaidEditor shell: window, lifecycle, native dialogs, file IO, settings
// and the clipboard. The only crate that talks to Tauri; all editing logic
// lives in the frontend (offline - no network capability is declared).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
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

/// A file the shell was asked to open before the page took it: the first
/// launch's command-line argument, or one handed over by a second launch.
/// The page takes it (`take_launch_file`) once it is up - and again whenever
/// its window gains focus, so a hand-over that arrives during boot is never
/// lost.
static LAUNCH_FILE: Mutex<Option<String>> = Mutex::new(None);

/// The file to open from a command line: the first argument that names an
/// existing file - a relative one against `cwd` (the launching process's
/// working directory, which a second launch hands over). Anything else - a
/// flag, a file that is not there - is ignored: the shell never fails to
/// start over its arguments.
fn launch_file_from<I, S>(args: I, cwd: &std::path::Path) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    args.into_iter()
        .skip(1)
        .map(|s| PathBuf::from(s.as_ref()))
        .map(|p| if p.is_absolute() { p } else { cwd.join(p) })
        .find(|p| p.is_file())
}

/// Queue a file for the page and tell it. The event reaches a page that is
/// already up; one that is still booting picks the file up when it next
/// takes it (at the end of boot, or on window focus).
fn hand_over(app: &tauri::AppHandle, path: String) {
    *LAUNCH_FILE.lock().unwrap() = Some(path.clone());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit("me:open-path", path);
    }
}

/// The page takes the file waiting for it, if any.
#[tauri::command]
fn take_launch_file() -> Option<String> {
    LAUNCH_FILE.lock().unwrap().take()
}

/// Set by the UI test runner: with a key, this process is a separate
/// instance - its own single-instance identity and its own settings
/// directory - so a test run can neither hand a file to the editor the user
/// has open nor touch its settings.
const INSTANCE_KEY_ENV: &str = "MERMAID_EDITOR_INSTANCE";

/// The bundle identifier for a keyed instance: the base identifier, a dot,
/// and the key reduced to the characters a bundle identifier allows
/// (`[A-Za-z0-9-]`). None for no key, an empty key or a key with nothing
/// usable left - those mean "the ordinary instance".
fn instance_identifier(base: &str, key: Option<&str>) -> Option<String> {
    let key: String = key?
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if key.is_empty() {
        return None;
    }
    Some(format!("{base}.{key}"))
}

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
    // The file named on the command line waits for the page.
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if let Some(path) = launch_file_from(std::env::args_os(), &cwd) {
        *LAUNCH_FILE.lock().unwrap() = Some(path.display().to_string());
    }
    // A keyed instance gets its own identity before anything reads it (the
    // single-instance plugin and the settings directory derive from the
    // bundle identifier).
    let mut context = tauri::generate_context!();
    let keyed = instance_identifier(
        &context.config().identifier,
        std::env::var(INSTANCE_KEY_ENV).ok().as_deref(),
    );
    if let Some(identifier) = keyed {
        context.config_mut().identifier = identifier;
    }
    tauri::Builder::default()
        // Must be the first plugin: a second launch never gets past it. It
        // raises the running window and hands over its file argument (the
        // instance key is the app's bundle identifier).
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(path) = launch_file_from(argv, std::path::Path::new(&cwd)) {
                hand_over(app, path.display().to_string());
            }
        }))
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
            read_credits,
            take_launch_file
        ])
        .run(context)
        .expect("error while running MermaidEditor");
}

#[cfg(test)]
mod tests {
    use super::{instance_identifier, launch_file_from};
    use std::fs;
    use std::path::Path;

    #[test]
    fn launch_file_is_the_first_argument_naming_an_existing_file() {
        let dir =
            std::env::temp_dir().join(format!("mermaid-editor-launch-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("diagram.mmd");
        fs::write(&file, "flowchart TD\n").unwrap();
        let args = [
            "MermaidEditor.exe".to_string(),
            "--flag".to_string(),
            file.display().to_string(),
            "not-there.mmd".to_string(),
        ];
        assert_eq!(launch_file_from(args, Path::new(".")), Some(file));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_relative_argument_names_a_file_in_the_launching_directory() {
        let dir =
            std::env::temp_dir().join(format!("mermaid-editor-launch-rel-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("diagram.mmd"), "flowchart TD\n").unwrap();
        let args = ["MermaidEditor.exe".to_string(), "diagram.mmd".to_string()];
        assert_eq!(launch_file_from(args, &dir), Some(dir.join("diagram.mmd")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_argument_naming_a_file_means_no_launch_file() {
        let args = [
            "MermaidEditor.exe".to_string(),
            "--flag".to_string(),
            "not-there.mmd".to_string(),
        ];
        assert_eq!(launch_file_from(args, Path::new(".")), None);
        assert_eq!(
            launch_file_from(["MermaidEditor.exe".to_string()], Path::new(".")),
            None
        );
    }

    #[test]
    fn a_keyed_instance_gets_its_own_identifier_and_nothing_else_does() {
        let base = "com.mermaideditor.app";
        assert_eq!(instance_identifier(base, None), None);
        assert_eq!(instance_identifier(base, Some("")), None);
        assert_eq!(instance_identifier(base, Some("  ")), None);
        assert_eq!(
            instance_identifier(base, Some("uitest")),
            Some("com.mermaideditor.app.uitest".to_string())
        );
        // only the characters a bundle identifier allows survive the key
        assert_eq!(
            instance_identifier(base, Some("ui test/../x")),
            Some("com.mermaideditor.app.uitestx".to_string())
        );
    }
}
