use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;

const DAY_MS: i64 = 24 * 3600 * 1000;
const PAGE: i64 = 60;

#[derive(Serialize)]
pub struct Item {
    pub id: i64,
    pub kind: String,
    pub text: String,
    pub pinned: bool,
    pub used: i64,
    pub meta: String,
    pub thumb: Option<String>,
}

pub fn open(p: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open(p)?;
    c.pragma_update(None, "synchronous", "NORMAL")?;
    c.pragma_update(None, "cache_size", -512)?; // 512 KB page cache
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS items(
            id INTEGER PRIMARY KEY,
            kind TEXT NOT NULL,
            body TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE,
            pinned INTEGER NOT NULL DEFAULT 0,
            used INTEGER NOT NULL,
            meta TEXT NOT NULL DEFAULT '{}');
         CREATE INDEX IF NOT EXISTS items_used ON items(used DESC);
         CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);",
    )?;
    Ok(c)
}

pub fn get_kv(c: &Connection, k: &str) -> Option<String> {
    c.query_row("SELECT v FROM kv WHERE k = ?1", [k], |r| r.get(0)).ok()
}

pub fn set_kv(c: &Connection, k: &str, v: &str) {
    let _ = c.execute("INSERT INTO kv(k, v) VALUES(?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [k, v]);
}

pub fn hash(kind: &str, data: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in data {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100_0000_01b3);
    }
    format!("{}{h:016x}{:x}", &kind[..1], data.len())
}

pub fn upsert(c: &Connection, kind: &str, body: &str, hash: &str, meta: &str, now: i64) {
    let _ = c.execute(
        "INSERT INTO items(kind, body, hash, used, meta) VALUES(?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(hash) DO UPDATE SET used = excluded.used",
        params![kind, body, hash, now, meta],
    );
}

fn del_img(dir: &Path, h: &str) {
    let d = dir.join("img");
    let _ = std::fs::remove_file(d.join(format!("{h}.png")));
    let _ = std::fs::remove_file(d.join(format!("{h}.t.png")));
}

/// Remove unpinned items not used within `keep_days` (0 = keep forever).
pub fn prune(c: &Connection, dir: &Path, now: i64, keep_days: i64) {
    if keep_days > 0 {
        delete_before(c, dir, now - keep_days * DAY_MS);
    }
}

fn delete_before(c: &Connection, dir: &Path, cut: i64) {
    if let Ok(mut s) = c.prepare("SELECT body FROM items WHERE pinned = 0 AND kind = 'image' AND used < ?1") {
        let old: Vec<String> = s.query_map([cut], |r| r.get(0)).map(|rows| rows.flatten().collect()).unwrap_or_default();
        for h in old {
            del_img(dir, &h);
        }
    }
    let _ = c.execute("DELETE FROM items WHERE pinned = 0 AND used < ?1", [cut]);
}

pub fn clear(c: &Connection, dir: &Path) {
    delete_before(c, dir, i64::MAX);
}

pub fn list(c: &Connection, dir: &Path, filter: &str, q: &str, offset: i64) -> Vec<Item> {
    let like = format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let sql = "SELECT id, kind, CASE WHEN kind = 'text' THEN substr(body, 1, 400) ELSE body END, pinned, used, meta
               FROM items
               WHERE (?1 = 'all' OR (?1 = 'pinned' AND pinned = 1) OR kind = ?1)
                 AND (?2 = '' OR (kind != 'image' AND body LIKE ?3 ESCAPE '\\'))
               ORDER BY used DESC LIMIT ?4 OFFSET ?5";
    let Ok(mut s) = c.prepare_cached(sql) else { return vec![] };
    let rows = s.query_map(params![filter, q, like, PAGE, offset], |r| {
        Ok(Item {
            id: r.get(0)?,
            kind: r.get(1)?,
            text: r.get(2)?,
            pinned: r.get::<_, i64>(3)? != 0,
            used: r.get(4)?,
            meta: r.get(5)?,
            thumb: None,
        })
    });
    let mut out: Vec<Item> = match rows {
        Ok(it) => it.flatten().collect(),
        Err(_) => vec![],
    };
    for it in out.iter_mut().filter(|i| i.kind == "image") {
        if let Ok(b) = std::fs::read(dir.join("img").join(format!("{}.t.png", it.text))) {
            it.thumb = Some(format!("data:image/png;base64,{}", STANDARD.encode(b)));
        }
    }
    out
}

pub fn get(c: &Connection, id: i64) -> Option<(String, String)> {
    c.query_row("SELECT kind, body FROM items WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok()
}

pub fn touch(c: &Connection, id: i64, now: i64) {
    let _ = c.execute("UPDATE items SET used = ?1 WHERE id = ?2", params![now, id]);
}

pub fn toggle_pin(c: &Connection, id: i64) -> bool {
    let _ = c.execute("UPDATE items SET pinned = 1 - pinned WHERE id = ?1", [id]);
    c.query_row("SELECT pinned FROM items WHERE id = ?1", [id], |r| r.get::<_, i64>(0))
        .map(|v| v != 0)
        .unwrap_or(false)
}

pub fn remove(c: &Connection, dir: &Path, id: i64) {
    if let Some((kind, body)) = get(c, id) {
        if kind == "image" {
            del_img(dir, &body);
        }
    }
    let _ = c.execute("DELETE FROM items WHERE id = ?1", [id]);
}
