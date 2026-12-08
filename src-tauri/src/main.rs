#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clip;
mod db;

use rusqlite::Connection;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicIsize, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub struct AppState {
    pub db: Mutex<Connection>,
    pub dir: PathBuf,
    pub paused: AtomicBool,
    pub keep_days: AtomicI64,
    pub save_images: AtomicBool,
    pub save_files: AtomicBool,
    hotkey: Mutex<Hotkey>,
    prev: AtomicIsize,
    pause_item: Mutex<Option<CheckMenuItem<Wry>>>,
}

#[derive(Clone, Serialize)]
struct Hotkey {
    label: String,
    pending: bool,
}

#[derive(Serialize)]
struct Settings {
    keep_days: i64,
    save_images: bool,
    save_files: bool,
    paused: bool,
    autostart: bool,
    platform: &'static str,
    winv: bool,
    accessibility: Option<bool>,
    version: String,
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------- shortcut ----------

#[cfg(target_os = "macos")]
fn primary() -> (Shortcut, &'static str) {
    (Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyV), "⌘ ⇧ V")
}
#[cfg(not(target_os = "macos"))]
fn primary() -> (Shortcut, &'static str) {
    (Shortcut::new(Some(Modifiers::SUPER), Code::KeyV), "Win V")
}
fn fallback() -> (Shortcut, &'static str) {
    (Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyV), "Ctrl ⇧ V")
}

fn bind_hotkey(app: &AppHandle, want_primary: bool) -> Hotkey {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if want_primary {
        let (s, l) = primary();
        if gs.register(s).is_ok() {
            return Hotkey { label: l.into(), pending: false };
        }
    }
    let (s, l) = fallback();
    let _ = gs.register(s);
    Hotkey { label: l.into(), pending: want_primary && cfg!(windows) }
}

fn rebind(app: &AppHandle, primary: bool) {
    let hk = bind_hotkey(app, primary);
    *app.state::<AppState>().hotkey.lock().unwrap() = hk.clone();
    let _ = app.emit("hotkey", hk);
}

#[allow(dead_code)]
fn later_rebind(app: AppHandle, primary: bool) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(2500));
        rebind(&app, primary);
    });
}

/// Windows owns Win+V. These switch it between Stash and Windows (per user, reversible).
#[cfg(windows)]
mod winv {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    const ADV: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
    const CLIP: &str = r"Software\Microsoft\Clipboard";

    pub fn claim() {
        let hk = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok((k, _)) = hk.create_subkey(ADV) {
            let cur: String = k.get_value("DisabledHotkeys").unwrap_or_default();
            if !cur.to_ascii_uppercase().contains('V') {
                let _ = k.set_value("DisabledHotkeys", &format!("{cur}V"));
            }
        }
        if let Ok((k, _)) = hk.create_subkey(CLIP) {
            let _ = k.set_value("EnableClipboardHistory", &0u32);
        }
    }

    pub fn release() {
        let hk = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok((k, _)) = hk.create_subkey(ADV) {
            let cur: String = k.get_value("DisabledHotkeys").unwrap_or_default();
            let next: String = cur.chars().filter(|c| !c.eq_ignore_ascii_case(&'v')).collect();
            let _ = if next.is_empty() { k.delete_value("DisabledHotkeys") } else { k.set_value("DisabledHotkeys", &next) };
        }
        if let Ok((k, _)) = hk.create_subkey(CLIP) {
            let _ = k.set_value("EnableClipboardHistory", &1u32);
        }
    }

    pub fn restart_explorer() {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd")
            .args(["/C", "taskkill /f /im explorer.exe & start explorer.exe"])
            .creation_flags(0x0800_0000)
            .spawn();
    }

    pub fn foreground() -> isize {
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() as isize }
    }

    pub fn focus(h: isize) {
        if h != 0 {
            unsafe { windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow(h as _) };
        }
    }
}

#[cfg(windows)]
fn set_winv(app: &AppHandle, on: bool) {
    let flag = app.state::<AppState>().dir.join("winv-off");
    if on {
        winv::claim();
        let _ = std::fs::remove_file(&flag);
        winv::restart_explorer();
        later_rebind(app.clone(), true);
    } else {
        winv::release();
        let _ = std::fs::write(&flag, b"");
        rebind(app, false); // let go of Win+V before Explorer takes it back
        winv::restart_explorer();
    }
}

// ---------- macOS auto-paste permission ----------

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

fn accessibility() -> Option<bool> {
    #[cfg(target_os = "macos")]
    return Some(unsafe { AXIsProcessTrusted() });
    #[cfg(not(target_os = "macos"))]
    return None;
}

// ---------- window ----------

fn show(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    #[cfg(windows)]
    app.state::<AppState>().prev.store(winv::foreground(), Ordering::Relaxed);
    if let (Ok(c), Ok(size)) = (w.cursor_position(), w.outer_size()) {
        let (mut x, mut y) = (c.x as i32 + 12, c.y as i32 + 12);
        let mons = w.available_monitors().unwrap_or_default();
        let hit = mons.iter().find(|m| {
            let (p, s) = (m.position(), m.size());
            c.x >= p.x as f64 && c.y >= p.y as f64 && c.x < (p.x + s.width as i32) as f64 && c.y < (p.y + s.height as i32) as f64
        });
        if let Some(m) = hit {
            let (p, s, k) = (m.position(), m.size(), m.scale_factor());
            let pad = (12.0 * k) as i32;
            let bottom = (60.0 * k) as i32; // keep clear of the taskbar / dock
            x = x.min(p.x + s.width as i32 - size.width as i32 - pad).max(p.x + pad);
            y = y.min(p.y + s.height as i32 - size.height as i32 - bottom).max(p.y + pad);
        }
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("shown", ());
}

/// Hide and hand focus back to the app the user was in.
fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.hide();
    #[cfg(windows)]
    winv::focus(app.state::<AppState>().prev.load(Ordering::Relaxed));
}

fn toggle(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(w) if w.is_visible().unwrap_or(false) => hide(app),
        _ => show(app),
    }
}

// ---------- commands ----------

#[tauri::command]
fn list(st: tauri::State<'_, AppState>, filter: String, query: String, offset: i64) -> Vec<db::Item> {
    db::list(&st.db.lock().unwrap(), &st.dir, &filter, &query, offset)
}

/// auto = press Ctrl/Cmd+V in the previous app; close = hide Stash.
#[tauri::command]
fn paste(app: AppHandle, st: tauri::State<'_, AppState>, id: i64, auto: bool, close: bool) -> Result<(), String> {
    let (kind, body) = db::get(&st.db.lock().unwrap(), id).ok_or("That item no longer exists")?;
    clip::set(&st.dir, &kind, &body)?;
    db::touch(&st.db.lock().unwrap(), id, now());
    if close || auto {
        hide(&app);
    }
    if auto {
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(120));
            clip::send_paste();
        });
    }
    Ok(())
}

#[tauri::command]
fn pin(st: tauri::State<'_, AppState>, id: i64) -> bool {
    db::toggle_pin(&st.db.lock().unwrap(), id)
}

#[tauri::command]
fn remove(st: tauri::State<'_, AppState>, id: i64) {
    db::remove(&st.db.lock().unwrap(), &st.dir, id)
}

#[tauri::command]
fn clear(st: tauri::State<'_, AppState>) {
    db::clear(&st.db.lock().unwrap(), &st.dir)
}

/// Links open in the browser; files are shown in Explorer / Finder.
#[tauri::command]
fn open_item(st: tauri::State<'_, AppState>, id: i64) -> Result<(), String> {
    let (kind, body) = db::get(&st.db.lock().unwrap(), id).ok_or("That item no longer exists")?;
    let r = match kind.as_str() {
        "link" => tauri_plugin_opener::open_url(body.trim(), None::<&str>),
        "files" => {
            let first = body.lines().next().unwrap_or("").trim_start_matches("file://").replace("%20", " ");
            tauri_plugin_opener::reveal_item_in_dir(first)
        }
        _ => return Ok(()),
    };
    r.map_err(|e| e.to_string())
}

#[tauri::command]
fn close(app: AppHandle) {
    hide(&app)
}

#[tauri::command]
fn hotkey(st: tauri::State<'_, AppState>) -> Hotkey {
    st.hotkey.lock().unwrap().clone()
}

#[tauri::command]
fn restart_explorer(app: AppHandle) {
    #[cfg(windows)]
    {
        winv::restart_explorer();
        later_rebind(app, true);
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[tauri::command]
fn request_accessibility() {
    #[cfg(target_os = "macos")]
    {
        // Asking enigo for access makes macOS add Stash to the list and show its prompt.
        let _ = enigo::Enigo::new(&enigo::Settings::default());
        let _ = tauri_plugin_opener::open_url(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
            None::<&str>,
        );
    }
}

#[tauri::command]
fn get_settings(app: AppHandle, st: tauri::State<'_, AppState>) -> Settings {
    Settings {
        keep_days: st.keep_days.load(Ordering::Relaxed),
        save_images: st.save_images.load(Ordering::Relaxed),
        save_files: st.save_files.load(Ordering::Relaxed),
        paused: st.paused.load(Ordering::Relaxed),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        platform: if cfg!(target_os = "macos") { "mac" } else { "windows" },
        winv: !st.dir.join("winv-off").exists(),
        accessibility: accessibility(),
        version: app.package_info().version.to_string(),
    }
}

#[tauri::command]
fn set_setting(app: AppHandle, st: tauri::State<'_, AppState>, key: String, value: serde_json::Value) -> Result<(), String> {
    let b = value.as_bool().unwrap_or(false);
    let c = st.db.lock().unwrap();
    match key.as_str() {
        "keep_days" => {
            let d = value.as_i64().unwrap_or(30).max(0);
            st.keep_days.store(d, Ordering::Relaxed);
            db::set_kv(&c, "keep_days", &d.to_string());
            db::prune(&c, &st.dir, now(), d);
        }
        "save_images" => {
            st.save_images.store(b, Ordering::Relaxed);
            db::set_kv(&c, "save_images", if b { "1" } else { "0" });
        }
        "save_files" => {
            st.save_files.store(b, Ordering::Relaxed);
            db::set_kv(&c, "save_files", if b { "1" } else { "0" });
        }
        "paused" => {
            st.paused.store(b, Ordering::Relaxed);
            if let Some(i) = st.pause_item.lock().unwrap().as_ref() {
                let _ = i.set_checked(b);
            }
        }
        "autostart" => {
            let a = app.autolaunch();
            let r = if b { a.enable() } else { a.disable() };
            r.map_err(|e| e.to_string())?;
        }
        "winv" => {
            drop(c);
            #[cfg(windows)]
            set_winv(&app, b);
        }
        _ => {}
    }
    Ok(())
}

// ---------- tray ----------

fn tray(app: &tauri::App) -> tauri::Result<()> {
    let h = app.handle();
    let open = MenuItem::with_id(h, "open", "Open Stash", true, None::<&str>)?;
    let settings = MenuItem::with_id(h, "settings", "Settings…", true, None::<&str>)?;
    let pause = CheckMenuItem::with_id(h, "pause", "Pause saving", true, false, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(h)?;
    let quit = MenuItem::with_id(h, "quit", "Quit Stash", true, None::<&str>)?;
    let menu = Menu::with_items(h, &[&open, &settings, &pause, &sep, &quit])?;
    *app.state::<AppState>().pause_item.lock().unwrap() = Some(pause.clone());

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Stash")
        .menu(&menu)
        .menu_on_left_click(false)
        .on_menu_event(move |app, e| match e.id().0.as_str() {
            "open" => show(app),
            "settings" => {
                show(app);
                let _ = app.emit("open-settings", ());
            }
            "pause" => {
                let s = app.state::<AppState>();
                s.paused.store(!s.paused.load(Ordering::Relaxed), Ordering::Relaxed);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle(t.app_handle());
            }
        })
        .build(h)?;
    Ok(())
}

// ---------- start ----------

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory); // menu-bar app, no Dock icon

    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(dir.join("img"))?;
    let db_path = dir.join("stash.db");
    let first_run = !db_path.exists();
    let conn = db::open(&db_path)?;
    let keep_days = db::get_kv(&conn, "keep_days").and_then(|v| v.parse().ok()).unwrap_or(30);
    let save_images = db::get_kv(&conn, "save_images").map_or(true, |v| v == "1");
    let save_files = db::get_kv(&conn, "save_files").map_or(true, |v| v == "1");
    db::prune(&conn, &dir, now(), keep_days);

    let use_primary = !dir.join("winv-off").exists();
    #[cfg(windows)]
    if use_primary {
        winv::claim();
    }

    app.manage(AppState {
        db: Mutex::new(conn),
        dir,
        paused: AtomicBool::new(false),
        keep_days: AtomicI64::new(keep_days),
        save_images: AtomicBool::new(save_images),
        save_files: AtomicBool::new(save_files),
        hotkey: Mutex::new(Hotkey { label: String::new(), pending: false }),
        prev: AtomicIsize::new(0),
        pause_item: Mutex::new(None),
    });
    let hk = bind_hotkey(app.handle(), use_primary);
    *app.state::<AppState>().hotkey.lock().unwrap() = hk;

    if first_run {
        let _ = app.autolaunch().enable();
    }
    tray(app)?;
    clip::watch(app.handle().clone());
    if first_run {
        show(app.handle()); // welcome screen
    }
    Ok(())
}

fn main() {
    // Run by the uninstaller: hand Win+V back to Windows, then quit.
    #[cfg(windows)]
    if std::env::args().any(|a| a == "--release-winv") {
        winv::release();
        winv::restart_explorer();
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, e| {
                    if matches!(e.state(), ShortcutState::Pressed) {
                        toggle(app)
                    }
                })
                .build(),
        )
        .setup(setup)
        .on_window_event(|w, e| match e {
            WindowEvent::Focused(false) => {
                let _ = w.hide();
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = w.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            list,
            paste,
            pin,
            remove,
            clear,
            open_item,
            close,
            hotkey,
            restart_explorer,
            request_accessibility,
            get_settings,
            set_setting
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Stash");
}
