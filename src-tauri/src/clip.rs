use crate::{db, now, AppState};
use clipboard_rs::{
    common::RustImage, Clipboard, ClipboardContext, ClipboardHandler, ClipboardWatcher, ClipboardWatcherContext,
    ContentFormat, RustImageData,
};
use std::{
    path::Path,
    sync::atomic::{AtomicI64, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

/// Ignore clipboard changes we caused ourselves until this time (ms).
static SKIP_UNTIL: AtomicI64 = AtomicI64::new(0);

/// Markers password managers put on secrets. Anything carrying one is never saved.
const PRIVATE: [&str; 4] = [
    "ExcludeClipboardContentFromMonitorProcessing",
    "Clipboard Viewer Ignore",
    "org.nspasteboard.ConcealedType",
    "org.nspasteboard.TransientType",
];

struct Watch {
    app: AppHandle,
    ctx: ClipboardContext,
}

impl ClipboardHandler for Watch {
    fn on_clipboard_change(&mut self) {
        capture(&self.app, &self.ctx);
    }
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let (Ok(ctx), Ok(mut w)) = (ClipboardContext::new(), ClipboardWatcherContext::new()) else { return };
        w.add_handler(Watch { app, ctx });
        w.start_watch();
    });
}

fn capture(app: &AppHandle, ctx: &ClipboardContext) {
    let t = now();
    if t < SKIP_UNTIL.load(Ordering::Relaxed) {
        return;
    }
    let st = app.state::<AppState>();
    if st.paused.load(Ordering::Relaxed) {
        return;
    }
    if PRIVATE.iter().any(|f| ctx.has(ContentFormat::Other(f.to_string()))) {
        return;
    }
    // Another app may still hold the clipboard for a moment: retry briefly.
    let (files_ok, images_ok) = (st.save_files.load(Ordering::Relaxed), st.save_images.load(Ordering::Relaxed));
    let mut rec = None;
    for _ in 0..3 {
        rec = read(ctx, &st.dir, files_ok, images_ok);
        if rec.is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    let Some((kind, body, hash, meta)) = rec else { return };
    {
        let c = st.db.lock().unwrap();
        db::upsert(&c, kind, &body, &hash, &meta, t);
        db::prune(&c, &st.dir, t, st.keep_days.load(Ordering::Relaxed));
    }
    let _ = app.emit("changed", ());
}

fn read(ctx: &ClipboardContext, dir: &Path, files_ok: bool, images_ok: bool) -> Option<(&'static str, String, String, String)> {
    if files_ok && ctx.has(ContentFormat::Files) {
        if let Ok(f) = ctx.get_files() {
            if !f.is_empty() {
                let body = f.join("\n");
                let h = db::hash("files", body.as_bytes());
                return Some(("files", body, h, format!("{{\"n\":{}}}", f.len())));
            }
        }
    }
    if ctx.has(ContentFormat::Text) {
        if let Ok(s) = ctx.get_text() {
            if !s.trim().is_empty() && s.len() <= 4_000_000 {
                let k = classify(&s);
                let h = db::hash(k, s.as_bytes());
                return Some((k, s, h, "{}".into()));
            }
        }
    }
    if images_ok && ctx.has(ContentFormat::Image) {
        let png = ctx.get_image().ok()?.to_png().ok()?;
        let bytes = png.get_bytes();
        let h = db::hash("image", bytes);
        let img = image::load_from_memory(bytes).ok()?;
        let (w, ht) = (img.width(), img.height());
        let full = dir.join("img").join(format!("{h}.png"));
        if !full.exists() {
            std::fs::write(&full, bytes).ok()?;
            img.thumbnail(320, 320)
                .save_with_format(dir.join("img").join(format!("{h}.t.png")), image::ImageFormat::Png)
                .ok()?;
        }
        return Some(("image", h.clone(), h, format!("{{\"w\":{w},\"h\":{ht}}}")));
    }
    None
}

fn classify(s: &str) -> &'static str {
    let t = s.trim();
    if t.len() < 64 && is_color(t) {
        return "color";
    }
    if (t.starts_with("http://") || t.starts_with("https://")) && !t.contains(char::is_whitespace) {
        return "link";
    }
    "text"
}

fn is_color(t: &str) -> bool {
    let l = t.to_ascii_lowercase();
    if let Some(h) = l.strip_prefix('#') {
        return matches!(h.len(), 3 | 4 | 6 | 8) && h.chars().all(|c| c.is_ascii_hexdigit());
    }
    ["rgb(", "rgba(", "hsl(", "hsla(", "oklch(", "oklab("].iter().any(|p| l.starts_with(p)) && l.ends_with(')')
}

/// Put a saved item back on the system clipboard.
pub fn set(dir: &Path, kind: &str, body: &str) -> Result<(), String> {
    SKIP_UNTIL.store(now() + 600, Ordering::Relaxed);
    let ctx = ClipboardContext::new().map_err(|e| e.to_string())?;
    let r = match kind {
        "image" => {
            let p = dir.join("img").join(format!("{body}.png"));
            let img = RustImageData::from_path(&p.to_string_lossy()).map_err(|e| e.to_string())?;
            ctx.set_image(img)
        }
        "files" => ctx.set_files(body.lines().map(String::from).collect()),
        _ => ctx.set_text(body.to_string()),
    };
    r.map_err(|e| e.to_string())
}

fn mod_key() -> enigo::Key {
    #[cfg(target_os = "macos")]
    return enigo::Key::Meta;
    #[cfg(not(target_os = "macos"))]
    return enigo::Key::Control;
}

/// Press Ctrl+V / Cmd+V in the app the user came from.
pub fn send_paste() {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    let Ok(mut e) = Enigo::new(&Settings::default()) else { return };
    let _ = e.key(mod_key(), Direction::Press);
    let _ = e.key(Key::Unicode('v'), Direction::Click);
    let _ = e.key(mod_key(), Direction::Release);
}
