//! A SketchUp file read off the caller's thread, for the window (`docs/plan-skp-import.md`, milestone 2).
//!
//! The desktop app's `skp_import_*` commands, `serve`'s `/api/skp/*` routes and the MCP engine's `skpStart`,
//! `skpPoll` and `skpCancel` (`lime-mcp-engine`, milestone 3) all call these three functions, so the window and the
//! MCP see one wire whichever engine answers:
//!
//! - [`skp_job_start`] takes `{ filename, dataB64 }`, and for the MCP's `mesh_import` the optional `pieces` (default
//!   true) and `hiddenTags` (default false), and answers `{ id }` at once; the read runs on a thread of its own.
//! - [`skp_job_poll`] answers `{ state: "running", progress }` until the read ends, then once
//!   `{ state: "done", import }` (the parts with their binary STL in `stlB64`) or `{ state: "error", code, error }`,
//!   and forgets the job. A `too-many-triangles` error also gives `placed` and `limit`, a `no-faces` one `looseLines`.
//! - [`skp_job_cancel`] sets the job's cancel flag. OpenSKP's own parse runs to its end; the walk stops at its next
//!   definition and the job ends `cancelled`.
//!
//! A reader that panics is caught twice: inside [`load_skp`], and around the whole thread here, so a job always ends.
//! Nothing here touches a plate.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::skp::{load_skp, SkpError, SkpImport, SkpOptions, SkpProgress};

/// The most jobs kept at once. A new job drops the oldest finished one that was never polled, then the oldest
/// running one, which is cancelled.
pub const SKP_JOB_KEEP: usize = 4;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartBody {
    filename: String,
    data_b64: String,
    /// One part per top-level group or component; `false` gives one part. Absent is true (D4).
    #[serde(default)]
    pieces: Option<bool>,
    /// Bring in items on hidden tags too (the MCP's `hiddenTags`).
    #[serde(default)]
    hidden_tags: bool,
}

#[derive(Default)]
struct Shared {
    progress: Option<SkpProgress>,
    outcome: Option<Value>,
}

struct Row {
    id: u64,
    cancel: Arc<AtomicBool>,
    shared: Arc<Mutex<Shared>>,
}

fn rows() -> &'static Mutex<Vec<Row>> {
    static ROWS: OnceLock<Mutex<Vec<Row>>> = OnceLock::new();
    ROWS.get_or_init(|| Mutex::new(Vec::new()))
}

fn next_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start reading a SketchUp file: `{ filename, dataB64 }` in, `{ id }` out. The body is decoded on the job's thread,
/// so a large file costs the caller nothing but the copy it already holds.
pub fn skp_job_start(body: String) -> String {
    let id = next_id();
    let cancel = Arc::new(AtomicBool::new(false));
    let shared = Arc::new(Mutex::new(Shared::default()));
    {
        let mut guard = lock(rows());
        while guard.len() >= SKP_JOB_KEEP {
            let finished = guard.iter().position(|row| lock(&row.shared).outcome.is_some());
            let row = guard.remove(finished.unwrap_or(0));
            row.cancel.store(true, Ordering::Relaxed);
        }
        guard.push(Row {
            id,
            cancel: Arc::clone(&cancel),
            shared: Arc::clone(&shared),
        });
    }
    let spawned = std::thread::Builder::new()
        .name(format!("skp-read-{id}"))
        .spawn({
            let shared = Arc::clone(&shared);
            move || {
                let outcome = catch_unwind(AssertUnwindSafe(|| run(&body, &cancel, &shared)))
                    .unwrap_or_else(|_| {
                        refusal(
                            "unreadable",
                            "SketchUp file could not be read: the reader stopped on something it did not expect.",
                        )
                    });
                lock(&shared).outcome = Some(outcome);
            }
        });
    if let Err(err) = spawned {
        lock(&shared).outcome = Some(refusal("unreadable", &format!("SketchUp file could not be read: {err}")));
    }
    json!({ "id": id }).to_string()
}

/// The job's state: running with its last step, or its end, which is given once.
pub fn skp_job_poll(id: u64) -> String {
    let mut guard = lock(rows());
    let Some(at) = guard.iter().position(|row| row.id == id) else {
        return refusal("missing", "That SketchUp read is not in this session.").to_string();
    };
    let ended = lock(&guard[at].shared).outcome.take();
    match ended {
        Some(outcome) => {
            guard.remove(at);
            outcome.to_string()
        }
        None => {
            let progress = lock(&guard[at].shared).progress;
            json!({ "state": "running", "progress": progress }).to_string()
        }
    }
}

/// Ask the job to stop. `{ ok }` says whether this session had it.
pub fn skp_job_cancel(id: u64) -> String {
    let guard = lock(rows());
    let found = guard.iter().find(|row| row.id == id);
    if let Some(row) = found {
        row.cancel.store(true, Ordering::Relaxed);
    }
    json!({ "ok": found.is_some() }).to_string()
}

fn refusal(code: &str, message: &str) -> Value {
    json!({ "state": "error", "code": code, "error": message })
}

fn run(body: &str, cancel: &Arc<AtomicBool>, shared: &Arc<Mutex<Shared>>) -> Value {
    let start: StartBody = match serde_json::from_str(body) {
        Ok(start) => start,
        Err(err) => return refusal("bad-request", &err.to_string()),
    };
    let bytes = {
        use base64::Engine;
        match base64::engine::general_purpose::STANDARD.decode(start.data_b64.trim()) {
            Ok(bytes) => bytes,
            Err(err) => return refusal("bad-request", &err.to_string()),
        }
    };
    drop(start.data_b64);
    let progress_to = Arc::clone(shared);
    let options = SkpOptions {
        pieces: start.pieces.unwrap_or(true),
        hidden_tags: start.hidden_tags,
        cancel: Some(Arc::clone(cancel)),
        progress: Some(Arc::new(move |step| lock(&progress_to).progress = Some(step))),
    };
    match load_skp(&start.filename, &bytes, &options) {
        Ok(import) => done(import),
        Err(err) => error_reply(&err),
    }
}

fn error_reply(err: &SkpError) -> Value {
    let mut value = refusal(err.code(), &err.to_string());
    match err {
        SkpError::TooManyTriangles { placed, limit, .. } => {
            value["placed"] = json!(placed);
            value["limit"] = json!(limit);
        }
        SkpError::NoFaces { loose_lines } => value["looseLines"] = json!(loose_lines),
        SkpError::Unreadable(_) | SkpError::Cancelled => {}
    }
    value
}

/// The import as the MCP will serialize it, each part with its STL in Base64.
fn done(import: SkpImport) -> Value {
    use base64::Engine;
    let mut value = match serde_json::to_value(&import) {
        Ok(value) => value,
        Err(err) => return refusal("unreadable", &err.to_string()),
    };
    if let Some(parts) = value.get_mut("parts").and_then(Value::as_array_mut) {
        for (row, part) in parts.iter_mut().zip(&import.parts) {
            if let Some(row) = row.as_object_mut() {
                row.insert(
                    "stlB64".into(),
                    Value::String(base64::engine::general_purpose::STANDARD.encode(&part.stl)),
                );
            }
        }
    }
    json!({ "state": "done", "import": value })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn fixture(name: &str) -> Vec<u8> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/skp")
            .join(name);
        std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    }

    fn body(name: &str, bytes: &[u8]) -> String {
        use base64::Engine;
        json!({ "filename": name, "dataB64": base64::engine::general_purpose::STANDARD.encode(bytes) }).to_string()
    }

    fn wait(id: u64) -> Value {
        let start = Instant::now();
        loop {
            let reply: Value = serde_json::from_str(&skp_job_poll(id)).unwrap();
            if reply["state"] != "running" {
                return reply;
            }
            assert!(start.elapsed() < Duration::from_secs(30), "the read never ended");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn started(body: String) -> u64 {
        let reply: Value = serde_json::from_str(&skp_job_start(body)).unwrap();
        reply["id"].as_u64().unwrap()
    }

    #[test]
    fn a_read_ends_once_with_its_parts_as_stl() {
        let id = started(body("parts_vff.skp", &fixture("parts_vff.skp")));
        let reply = wait(id);
        assert_eq!(reply["state"], "done", "{reply}");
        let parts = reply["import"]["parts"].as_array().unwrap();
        assert_eq!(parts.len(), 6);
        use base64::Engine;
        for part in parts {
            let stl = base64::engine::general_purpose::STANDARD
                .decode(part["stlB64"].as_str().unwrap())
                .unwrap();
            let triangles = part["triangles"].as_u64().unwrap() as usize;
            assert_eq!(stl.len(), 84 + 50 * triangles, "{}", part["name"]);
        }
        let again: Value = serde_json::from_str(&skp_job_poll(id)).unwrap();
        assert_eq!(again["code"], "missing", "the end is given once");
    }

    #[test]
    fn a_damaged_file_ends_as_a_refusal() {
        let mut bytes = fixture("parts_classic.skp");
        bytes.truncate(bytes.len() / 3);
        let reply = wait(started(body("broken.skp", &bytes)));
        assert_eq!(reply["state"], "error", "{reply}");
        assert_eq!(reply["code"], "unreadable");
        let garbage = wait(started(body("x.skp", b"not a sketchup file at all")));
        assert_eq!(garbage["code"], "unreadable", "{garbage}");
        let bad = wait(started("{\"filename\":1}".into()));
        assert_eq!(bad["code"], "bad-request", "{bad}");
    }

    #[test]
    fn a_cancelled_read_ends_cancelled() {
        let id = started(body("nested.skp", &fixture("nested.skp")));
        let cancel: Value = serde_json::from_str(&skp_job_cancel(id)).unwrap();
        assert_eq!(cancel["ok"], true);
        let reply = wait(id);
        // A read can finish before the flag is seen; one that saw it says so.
        assert!(reply["state"] == "done" || reply["code"] == "cancelled", "{reply}");
        let gone: Value = serde_json::from_str(&skp_job_cancel(id)).unwrap();
        assert_eq!(gone["ok"], false);
    }
}
