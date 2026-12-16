//! Finished slices on disk, keyed by the exact request and the engine build,
//! so asking for the same slice again loads it instead of planning it.

use std::collections::HashSet;
use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::ser::{Serialize, SerializeMap, Serializer};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::meshes::{self, Interned, PayloadError};
use crate::reply_parts;
use crate::slice::{warm_kept, PreviewLayer, WholePreview};
use crate::{slice_request_watched, GcodeText, Job, SliceRequest, Watch};

/// A folder of `<key>.json` files, each one slice reply with its G-code.
/// Entries are written on background threads after the reply is out.
pub struct SliceCache {
    shared: Arc<Shared>,
}

struct Shared {
    dir: PathBuf,
    cap_bytes: u64,
    /// Keys being written right now. Never more than `MAX_WRITES`.
    writing: Mutex<HashSet<String>>,
    idle: Condvar,
    /// The newest warm-up. Each one waits for the one before it.
    warming: Mutex<Option<JoinHandle<()>>>,
    /// The newest request, loaded or planned: the one the kept plan follows.
    last: Mutex<Option<Keys>>,
}

/// Held by every plan this module runs: a request the disk did not answer,
/// or a warm-up. A newer job supersedes an older one, so waiting here lasts
/// only until the older plan's next check, and two plans never run at once.
static PLANNING: Mutex<()> = Mutex::new(());

fn planning() -> MutexGuard<'static, ()> {
    PLANNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// A stored reply holds a whole preview and its G-code, so a few of them in
/// memory at once is already a lot. A slice that finds every slot taken is
/// simply not kept.
const MAX_WRITES: usize = 2;

/// A temp file this old belongs to a write that never finished.
const STALE_TEMP: Duration = Duration::from_secs(3600);

/// Hash of the running executable. A rebuilt engine can slice differently, so
/// it never reads entries an older build wrote. `None` turns the cache off.
static ENGINE: LazyLock<Option<String>> = LazyLock::new(|| {
    let exe = std::env::current_exe().and_then(fs::read).ok()?;
    Some(hex(&Sha256::digest(exe)))
});

impl SliceCache {
    /// Entries live in `dir`. Once they pass `cap_bytes`, the least recently
    /// used go first.
    pub fn new(dir: impl Into<PathBuf>, cap_bytes: u64) -> Self {
        Self {
            shared: Arc::new(Shared {
                dir: dir.into(),
                cap_bytes,
                writing: Mutex::new(HashSet::new()),
                idle: Condvar::new(),
                warming: Mutex::new(None),
                last: Mutex::new(None),
            }),
        }
    }

    /// Wait until every write and warm-up started so far has finished.
    pub fn flush(&self) {
        let warm = self.shared.warming.lock().expect("cache warm-up").take();
        if let Some(warm) = warm {
            let _ = warm.join();
        }
        let mut writing = self.shared.writing.lock().expect("cache writes");
        while !writing.is_empty() {
            writing = self.shared.idle.wait(writing).expect("cache writes");
        }
    }

    /// Plan `req` into the kept stages on a background thread, once every
    /// earlier plan has stopped, under `job`, so a newer slice supersedes it.
    fn warm_later(&self, req: SliceRequest, job: Job) {
        let mut warming = self.shared.warming.lock().expect("cache warm-up");
        let before = warming.take();
        let spawned = std::thread::Builder::new()
            .name("slice-cache-warm".into())
            .spawn(move || {
                if let Some(before) = before {
                    let _ = before.join();
                }
                let _planning = planning();
                warm_kept(req, job);
            });
        *warming = spawned.ok();
    }

    /// Make `keys` the newest request, and say whether it only moves the one
    /// before it on the bed. Such a reply is not stored: arranging a part
    /// would push the recipes a user switches between off the disk, and the
    /// kept plan re-emits a move in a fraction of a second.
    fn only_moves_last(&self, keys: &Keys) -> bool {
        let mut last = self.shared.last.lock().expect("newest request");
        let moved = last
            .as_ref()
            .is_some_and(|l| l.frame == keys.frame && l.disk != keys.disk);
        *last = Some(keys.clone());
        moved
    }

    fn load(&self, key: &str) -> Option<Value> {
        let path = self.shared.path(key);
        let reply = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
        if let Ok(file) = fs::File::options().write(true).open(&path) {
            let _ = file.set_modified(SystemTime::now());
        }
        Some(reply)
    }

    /// Write `reply` under `key` on a background thread, with `gcode` as its
    /// G-code when the reply left it out, and `whole` as its preview when the
    /// reply is a patch. Skipped when `key` is already being written or every
    /// write slot is taken.
    fn store_later(
        &self,
        key: &str,
        reply: Arc<Value>,
        gcode: Option<GcodeText>,
        whole: Option<WholePreview>,
    ) {
        {
            let mut writing = self.shared.writing.lock().expect("cache writes");
            if writing.len() >= MAX_WRITES || !writing.insert(key.to_owned()) {
                return;
            }
        }
        let writer = Arc::clone(&self.shared);
        let owned = key.to_owned();
        let spawned = std::thread::Builder::new()
            .name("slice-cache-write".into())
            .spawn(move || {
                // A slice that cannot be kept is still a slice.
                let _ = writer.store(&owned, &reply, gcode.as_ref(), whole.as_ref());
                writer.release(&owned);
            });
        if spawned.is_err() {
            self.shared.release(key);
        }
    }
}

impl Shared {
    fn release(&self, key: &str) {
        self.writing.lock().expect("cache writes").remove(key);
        self.idle.notify_all();
    }

    fn path(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.json"))
    }

    /// The entry appears under its name only once it is complete and on disk,
    /// so a crash leaves a `.tmp` file that nothing reads.
    fn store(
        &self,
        key: &str,
        reply: &Value,
        gcode: Option<&GcodeText>,
        whole: Option<&WholePreview>,
    ) -> io::Result<()> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(format!(
            "{key}.{}.{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let written = (|| {
            let mut out = BufWriter::new(fs::File::create(&tmp)?);
            let gcode = gcode.map(GcodeText::text);
            let layers = whole.map(WholePreview::layers);
            serde_json::to_writer(
                &mut out,
                &Stored {
                    reply,
                    gcode,
                    layers,
                },
            )?;
            out.flush()?;
            out.get_ref().sync_all()
        })();
        if let Err(err) = written.and_then(|()| fs::rename(&tmp, self.path(key))) {
            let _ = fs::remove_file(&tmp);
            return Err(err);
        }
        self.evict()
    }

    fn evict(&self) -> io::Result<()> {
        let mut entries: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for e in fs::read_dir(&self.dir)? {
            let Ok(e) = e else { continue };
            let Ok(meta) = e.metadata() else { continue };
            let Ok(modified) = meta.modified() else {
                continue;
            };
            let path = e.path();
            match path.extension().and_then(|x| x.to_str()) {
                Some("json") => entries.push((modified, meta.len(), path)),
                Some("tmp") if modified.elapsed().is_ok_and(|age| age > STALE_TEMP) => {
                    let _ = fs::remove_file(path);
                }
                _ => {}
            }
        }
        entries.sort();
        let mut total: u64 = entries.iter().map(|e| e.1).sum();
        for (_, len, path) in entries {
            if total <= self.cap_bytes {
                break;
            }
            fs::remove_file(path)?;
            total -= len;
        }
        Ok(())
    }
}

/// Slice the JSON `payload`, or load the same slice from `cache`. A payload
/// with `"reslice": true` always plans and replaces the cached entry. Without
/// `includeGcode`, the G-code goes to `park` and the reply carries the token it
/// returns as `gcodeToken`. Every reply has `slicedAtMs` and `fromCache`.
///
/// A new slice is returned first and written to `cache` afterwards, on a
/// background thread, unless it only moves the request before it in X/Y.
/// Unless the caller sends `"warmCache": false`, a reply loaded from `cache` is followed by a warm-up
/// that plans it into the kept stages under `job`, so a move or a tweak after
/// it reuses them as after a planned slice. Call `SliceCache::flush` to wait
/// for both.
///
/// `previewBase` is left out of the cache key, and a reply sent as a
/// `previewPatch` is stored with its whole preview: a stored reply is always
/// whole, which is right for any client.
///
/// Each mesh is held by id once it arrives, and the reply names it: `meshId`
/// for the request's own mesh, `meshIds` by object id for a plate's. A later
/// request may send `meshRef` with that id in place of `dataB64`, and gets the
/// same reply from the same cache entries. A `meshRef` the engine does not
/// hold fails with [`PayloadError::UnknownMesh`]. See `docs/mesh-refs.md`.
pub fn slice_payload(
    payload: &str,
    cache: Option<&SliceCache>,
    job: Job,
    park: impl FnOnce(GcodeText) -> String,
) -> Result<String, PayloadError> {
    slice_payload_watched(payload, cache, job, &Watch::idle(), park)
}

/// [`slice_payload`], publishing into `watch`. The caller marks the watch
/// finished after it has stored the reply, so a poll never sees `done`
/// before the result is there.
pub fn slice_payload_watched(
    payload: &str,
    cache: Option<&SliceCache>,
    job: Job,
    watch: &Watch,
    park: impl FnOnce(GcodeText) -> String,
) -> Result<String, PayloadError> {
    let mut value: Value = serde_json::from_str(payload).map_err(|e| e.to_string())?;
    // The interactive app schedules its own work. Serving a cached reply must not start
    // a second, unrequested plan. This preference never changes the recipe on disk.
    let warm_cache = value
        .as_object_mut()
        .and_then(|o| o.remove("warmCache"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let reslice = value
        .as_object_mut()
        .and_then(|o| o.remove("reslice"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let early = value
        .as_object_mut()
        .and_then(|o| o.remove("earlyPreview"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if early {
        watch.ask_early();
    }
    let in_parts = value
        .as_object_mut()
        .and_then(|o| o.remove("replyParts"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let meshes = meshes::intern(&mut value)?;
    let keys = cache.and_then(|_| request_keys(&mut value));
    let cache = cache.zip(keys.as_ref());
    let req: SliceRequest = serde_json::from_value(value).map_err(|e| e.to_string())?;
    let hit = cache
        .filter(|_| !reslice)
        .and_then(|(cache, keys)| cache.load(&keys.disk));
    let from_cache = hit.is_some();
    let moved = cache.is_some_and(|(cache, keys)| cache.only_moves_last(keys));
    let (reply, text) = match hit {
        Some(reply) => (Arc::new(reply), None),
        None => {
            let response = {
                let _planning = planning();
                slice_request_watched(&req, job, watch)?
            };
            let value_sample = crate::inner_prof::Sample::start();
            let mut reply = serde_json::to_value(&response).map_err(|e| e.to_string())?;
            value_sample.reply(0);
            reply["slicedAtMs"] = json!(now_ms());
            let reply = Arc::new(reply);
            if let Some((cache, keys)) = cache.filter(|_| !moved) {
                cache.store_later(
                    &keys.disk,
                    Arc::clone(&reply),
                    response.gcode_text.clone(),
                    response.preview_patch.map(|p| p.whole),
                );
            }
            (reply, response.gcode_text)
        }
    };
    let obj = reply
        .as_object()
        .ok_or_else(|| "slice reply is not an object".to_string())?;
    let gcode_token = (!req.include_gcode).then(|| {
        park(text.unwrap_or_else(|| {
            let gcode = obj.get("gcode").and_then(Value::as_str).unwrap_or_default();
            GcodeText::ready(gcode.to_owned())
        }))
    });
    let text_sample = crate::inner_prof::Sample::start();
    let layer_parts = match obj.get("layers").and_then(Value::as_array) {
        Some(layers) if in_parts => {
            let parts = reply_parts::split_layers(layers, reply_parts::PART_BYTES)?;
            let count = parts.len();
            Some((reply_parts::park_reply_parts(parts), count))
        }
        _ => None,
    };
    let wire = serde_json::to_string(&Wire {
        reply: obj,
        from_cache,
        gcode_token,
        layer_parts,
        meshes: &meshes,
    })
    .map_err(|e| e.to_string())?;
    text_sample.reply(wire.len() as u64);
    if let Some((cache, _)) = cache.filter(|_| from_cache && warm_cache) {
        cache.warm_later(req, job);
    }
    Ok(wire)
}

/// The reply as the client gets it. A stored reply is shared with the thread
/// writing it, so the G-code is left out here instead of removed.
struct Wire<'a> {
    reply: &'a Map<String, Value>,
    from_cache: bool,
    /// Present when the G-code was parked instead of sent.
    gcode_token: Option<String>,
    /// The token and count of the parts `layers` was parked as, in place of `layers`.
    layer_parts: Option<(String, usize)>,
    meshes: &'a Interned,
}

impl Serialize for Wire<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        for (k, v) in self.reply {
            let parked = (self.gcode_token.is_some() && k == "gcode")
                || (self.layer_parts.is_some() && k == "layers");
            if !parked {
                map.serialize_entry(k, v)?;
            }
        }
        map.serialize_entry("fromCache", &self.from_cache)?;
        if let Some((token, count)) = &self.layer_parts {
            map.serialize_entry("layerParts", &json!({ "token": token, "count": count }))?;
        }
        if let Some(token) = &self.gcode_token {
            map.serialize_entry("gcodeToken", token)?;
        }
        if let Some(id) = &self.meshes.mesh_id {
            map.serialize_entry("meshId", id)?;
        }
        if !self.meshes.object_ids.is_empty() {
            let ids: Map<String, Value> = self
                .meshes
                .object_ids
                .iter()
                .map(|(object, mesh)| (object.clone(), Value::String(mesh.clone())))
                .collect();
            map.serialize_entry("meshIds", &ids)?;
        }
        map.end()
    }
}

/// A reply as the disk keeps it: whole, with `gcode` in place of the empty
/// text a reply that left its G-code out carries, and `layers` in place of a
/// patch.
struct Stored<'a> {
    reply: &'a Value,
    gcode: Option<String>,
    layers: Option<Vec<PreviewLayer>>,
}

impl Serialize for Stored<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let Some(fields) = self.reply.as_object() else {
            return self.reply.serialize(serializer);
        };
        let mut map = serializer.serialize_map(None)?;
        for (k, v) in fields {
            match (k.as_str(), &self.gcode, &self.layers) {
                ("gcode", Some(gcode), _) => map.serialize_entry(k, gcode)?,
                ("layers", _, Some(layers)) => map.serialize_entry(k, layers)?,
                ("previewPatch", _, Some(_)) => {}
                _ => map.serialize_entry(k, v)?,
            }
        }
        map.end()
    }
}

/// What the disk knows a request by.
#[derive(Clone)]
struct Keys {
    /// The entry's name.
    disk: String,
    /// The same request with the pose's X/Y translation left out, as
    /// `partFrameKey` in `src/slice-action.ts`. Two requests with one frame
    /// key differ at most by where the part sits on the bed.
    frame: String,
}

/// The keys of a request object, or `None` when the engine cannot be hashed.
/// `previewBase` is left out: it picks how the reply is sent, not what it holds.
fn request_keys(request: &mut Value) -> Option<Keys> {
    let engine = ENGINE.as_deref()?;
    let fields = request.as_object_mut()?;
    let preview_base = fields.remove("previewBase");
    let pose = fields.remove("pose");
    let objects = fields.remove("objects");
    let mut rest = Sha256::new();
    rest.update(engine.as_bytes());
    rest.update(crate::step::mesher_identity().as_bytes());
    feed(&mut rest, request);
    let key = |in_frame: bool| {
        let mut hash = rest.clone();
        if let Some(pose) = &pose {
            hash.update(b"pose:");
            feed_pose(&mut hash, pose, in_frame);
        }
        if let Some(objects) = &objects {
            hash.update(b"objects:");
            feed_objects(&mut hash, objects, in_frame);
        }
        hex(&hash.finalize())
    };
    let keys = Keys {
        disk: key(false),
        frame: key(true),
    };
    let fields = request.as_object_mut()?;
    fields.extend(pose.map(|p| ("pose".to_owned(), p)));
    fields.extend(objects.map(|o| ("objects".to_owned(), o)));
    fields.extend(preview_base.map(|b| ("previewBase".to_owned(), b)));
    Some(keys)
}

/// `pose`, less its X/Y translation when `in_frame`.
fn feed_pose(hash: &mut Sha256, pose: &Value, in_frame: bool) {
    let mut pose = pose.clone();
    if in_frame {
        if let Some(t) = pose.get_mut("translation").and_then(Value::as_array_mut) {
            if t.len() == 3 {
                t.drain(..2);
            }
        }
    }
    feed(hash, &pose);
}

/// The plate's objects in order, as `feed` lays them out, each pose less its
/// X/Y translation when `in_frame`. A move of any object keeps the frame key.
fn feed_objects(hash: &mut Sha256, objects: &Value, in_frame: bool) {
    let Some(objects) = objects.as_array() else {
        return feed(hash, objects);
    };
    hash.update(b"[");
    for object in objects {
        match object.as_object() {
            Some(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                hash.update(b"{");
                for k in keys {
                    feed(hash, &Value::String(k.clone()));
                    hash.update(b":");
                    if k == "pose" {
                        feed_pose(hash, &map[k], in_frame);
                    } else {
                        feed(hash, &map[k]);
                    }
                }
                hash.update(b"}");
            }
            None => feed(hash, object),
        }
        hash.update(b",");
    }
    hash.update(b"]");
}

/// Object keys in sorted order, so the key does not depend on field order.
/// `src/slice-action.ts` `feed` copies this layout so the slice button and
/// this cache agree on which recipes are the same.
fn feed(hash: &mut Sha256, value: &Value) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            hash.update(b"{");
            for k in keys {
                feed(hash, &Value::String(k.clone()));
                hash.update(b":");
                feed(hash, &map[k]);
            }
            hash.update(b"}");
        }
        Value::Array(items) => {
            hash.update(b"[");
            for item in items {
                feed(hash, item);
                hash.update(b",");
            }
            hash.update(b"]");
        }
        other => hash.update(other.to_string().as_bytes()),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache(name: &str) -> SliceCache {
        let dir = std::env::temp_dir().join(format!(
            "lime-slice-cache-unit-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        SliceCache::new(dir, 1 << 30)
    }

    fn written(cache: &SliceCache) -> usize {
        fs::read_dir(&cache.shared.dir).map_or(0, |d| d.count())
    }

    #[test]
    fn a_key_already_being_written_is_not_written_again() {
        let cache = cache("same-key");
        cache.shared.writing.lock().unwrap().insert("k".into());

        cache.store_later("k", Arc::new(json!({"a": 1})), None, None);

        assert_eq!(written(&cache), 0);
        cache.shared.release("k");
        cache.flush();
    }

    #[test]
    fn writes_in_flight_are_bounded() {
        let cache = cache("bounded");
        for n in 0..MAX_WRITES {
            cache
                .shared
                .writing
                .lock()
                .unwrap()
                .insert(format!("busy{n}"));
        }

        cache.store_later("extra", Arc::new(json!({"a": 1})), None, None);

        assert_eq!(written(&cache), 0);
        assert_eq!(cache.shared.writing.lock().unwrap().len(), MAX_WRITES);
        for n in 0..MAX_WRITES {
            cache.shared.release(&format!("busy{n}"));
        }
        cache.store_later("extra", Arc::new(json!({"a": 1})), None, None);
        cache.flush();
        assert_eq!(written(&cache), 1);
    }

    #[test]
    fn a_move_of_any_object_keeps_the_frame_key() {
        let plate = |bx: f64, b_supports: bool| {
            let object = |id: &str, x: f64, supports: bool| {
                json!({
                    "id": id,
                    "dataB64": "AAAA",
                    "pose": {"rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "pivot": [0, 0, 0], "translation": [x, 110, 2]},
                    "settings": {"supports": supports},
                })
            };
            let mut req = json!({
                "layerHeight": 0.2,
                "objects": [object("a", 60.0, true), object("b", bx, b_supports)],
            });
            let keys = request_keys(&mut req).unwrap();
            assert!(
                req["objects"][1]["pose"].is_object(),
                "the request is left whole"
            );
            keys
        };
        let (at, moved, changed) = (plate(150.0, true), plate(165.0, true), plate(150.0, false));

        assert_eq!(at.frame, moved.frame);
        assert_ne!(at.disk, moved.disk);
        assert_ne!(at.frame, changed.frame);
    }
}
