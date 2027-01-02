//! The Model history tree: one document per plate object, one node per edit.
//!
//! The client owns the tree (node ids, labels, which branch Redo follows) and can always hand it
//! back as the root STEP plus the ordered ops. This store keeps what is costly to rebuild: each
//! node's solid, its fingerprint, and the reply for the nodes the client looked at. A node whose
//! solid was evicted is rebuilt from its nearest kept ancestor, and every rebuilt step is checked
//! against the fingerprint it had when it was first built.
//!
//! Every call holds the store lock from start to end, so the kernel never sees one solid from two
//! threads.

use std::collections::HashMap;
use std::ffi::CStr;
use std::os::raw::c_int;
use std::sync::{Arc, LazyLock, Mutex};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[cfg(lime_occt_test_hooks)]
mod ab;
mod build;
mod doc;
mod ffi;
mod fit_coupon;
mod gear;
mod group;
mod handle;
mod joints;
mod k1;
mod kept;
mod lettering;
mod ops;
mod outcome;
mod part;
mod partition;
mod request;
mod resolve;
mod rib_tools;
mod same;
mod shape;
mod shape_edges;
mod shape_feature;
mod shape_io;
mod sew_mesh;
mod step_solids;
mod store;
mod store_apply;
mod store_edit;
mod transition;
mod transition_find;

use build::*;
use ffi::*;
pub use kept::KeptMode;
pub use fit_coupon::*;
pub use group::*;
pub use joints::*;
pub use ops::*;
use outcome::*;
pub use partition::*;
use request::*;
use shape::*;
pub use step_solids::*;

pub type NodeId = u32;

/// The root node of every document: the opened solid.
pub const ROOT: NodeId = 0;

/// Fillet and chamfer name topology, and an index can point at a different edge once the solid is
/// rebuilt. The midpoint and length let a rebuild find the same edge again.
const EDGE_MATCH_MM: f64 = 1e-3;

/// One node in eight along the open path keeps its solid whatever the cache holds, so a jump back
/// along that path never replays more than seven steps.
const PATH_PIN_EVERY: u32 = 8;

/// The solid reply's layout. The client reads no array from a reply that names another
/// (`src/model-reply.ts`), so an engine and an app that do not match fail plainly.
const SOLID_FORMAT: &str = "lime-solid-2";

/// The reply of an Apply that asked for no mesh (`mesh: false`): the step and its fingerprint, no arrays.
const LITE_FORMAT: &str = "lime-solid-lite";

/// The first word of a solid saved in Open CASCADE's binary format (`Shape::brep_bytes`). Its header line is
/// `LIMEBREP 1 <Open CASCADE version> <volume>`, then the BinTools bytes. A STEP file never starts with it.
const BREP_MAGIC: &[u8] = b"LIMEBREP ";

const BREP_FORMAT: &str = "1";

/// A saved solid whose mesh reads its faces out in another order than their index ends in this line, after the BinTools
/// bytes: `\nLIMEORDER 3,1,2\n`. BinTools stops before it, so a modeler that does not know it still reads the solid.
const BREP_ORDER: &[u8] = b"\nLIMEORDER ";

// A reply sends the kernel's f32 and u32 arrays byte for byte, and the format says little-endian.
const _: () = assert!(cfg!(target_endian = "little"));

const ROOT_ONLY: &str = "A new solid's primitive can only be built again right under its root";

/// What a rebuild must reproduce for a node to count as the same solid.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    pub volume_mm3: f64,
    pub faces: i32,
    pub edges: i32,
}

impl Fingerprint {
    fn matches(&self, other: &Fingerprint) -> bool {
        let tolerance = 1e-6 * self.volume_mm3.abs().max(1.0);
        self.faces == other.faces
            && self.edges == other.edges
            && (self.volume_mm3 - other.volume_mm3).abs() <= tolerance
    }
}

/// How many solids and replies the store keeps before it evicts the least recently used.
/// Pinned solids (each tree's root, its current node, and every eighth node on the path to it)
/// do not count against `shapes`.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub shapes: usize,
    pub replies: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            shapes: 24,
            replies: 8,
        }
    }
}

pub fn set_limits(limits: Limits) {
    lock().limits = limits;
}

/// Whether a call with `reuse` is handed the steps built before. `On` unless the environment said otherwise
/// (`LIME_KEPT_STEPS=off` or `verify`). For tests and measurements.
pub fn set_kept_mode(mode: KeptMode) {
    lock().kept.mode = mode;
}

/// How much memory the kept steps may take, in bytes, or None for a share of the machine's. For tests.
pub fn set_kept_limit(bytes: Option<usize>) {
    lock().kept.most = bytes;
}

/// Answer one JSON request. See `docs/step-modeler.md` for the calls.
pub fn call(request: &str) -> String {
    let result = dispatch(request);
    #[cfg(lime_occt_test_hooks)]
    ab::record(request, &result);
    match result {
        Ok(answer) => answer.into_json(),
        Err(failure) => failure.json(),
    }
}

/// Answer one JSON request as an `LMB1` binary frame when it carries bulk mesh/inspection buffers,
/// or as plain UTF-8 JSON bytes otherwise.
pub fn call_bin(request: &str) -> Vec<u8> {
    let result = dispatch(request);
    #[cfg(lime_occt_test_hooks)]
    ab::record(request, &result);
    match result {
        Ok(answer) => answer.into_bin(),
        Err(failure) => failure.json().into_bytes(),
    }
}

fn dispatch(request: &str) -> Result<Answer, Failure> {
    let request_text = request;
    let request: Request = serde_json::from_str(request)
        .map_err(|err| Failure::Message(format!("Bad tree request: {err}")))?;
    // Read apart from the request, so every call takes it the same way: "display" or absent, anything else refused.
    let any = serde_json::from_str::<AnyCall>(request_text).map_err(|_| Failure::Message("meshQuality is 'display' or absent".into()))?;
    let display = match any.mesh_quality.as_deref() {
        None => false,
        Some("display") => true,
        Some(_) => return Err(Failure::Message("meshQuality is 'display' or absent".into())),
    };
    // Meshing a saved solid touches nothing that is kept here, so the raytracer has many of them meshed at once. A STEP file
    // waits its turn: Open CASCADE reads those one at a time.
    let request = match request {
        Request::MeshStep { data_b64, chord_mm } => {
            let _turn = is_step_data(&data_b64).then(lock);
            return mesh_step(data_b64, chord_mm, display);
        }
        request => request,
    };
    let mut store = lock();
    store.display = display;
    store.reuse = any.reuse;
    store.kept.begin(any.run.filter(|_| any.reuse));
    let transient = matches!(
        &request,
        Request::SewMesh { .. }
            | Request::ToolBox { .. }
            | Request::Capabilities
            | Request::StepSolids { .. }
            | Request::ShapeSolids { .. }
            | Request::FitCoupon { .. }
            | Request::TextLayout { .. }
            | Request::TextFonts
            | Request::TextFontAdd { .. }
            | Request::TextFontPack { .. }
            | Request::KeptSteps
            | Request::ForgetSteps
    );
    let mut answer = store.handle(request)?;
    if !transient {
        store.evict();
    }
    if let Answer::Held { key, fields, .. } = &mut answer {
        let held = store.docs.get(key.as_str()).map(Doc::held).unwrap_or_default();
        fields.push(("held", Part::Json(json!(held).to_string())));
    }
    Ok(answer)
}

/// What any call may say, read apart from `Request`. `meshQuality`: "display" asks for the Model view's display mesh.
/// `reuse`: a recipe's call, which is handed a step built before with the same history, and keeps the ones it builds. `run`:
/// which run of a recipe it is part of, a number that grows from run to run.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnyCall {
    mesh_quality: Option<String>,
    #[serde(default)]
    reuse: bool,
    #[serde(default)]
    run: Option<u64>,
}

fn lock() -> std::sync::MutexGuard<'static, Store> {
    static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
        let mut store = Store::default();
        store.kept.mode = match std::env::var("LIME_KEPT_STEPS").as_deref() {
            Ok("off") => KeptMode::Off,
            Ok("verify") => KeptMode::Verify,
            _ => KeptMode::On,
        };
        Mutex::new(store)
    });
    STORE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Node {
    parent: Option<NodeId>,
    op: Option<Op>,
    shape: Option<Shape>,
    fingerprint: Option<Fingerprint>,
    broken: Option<String>,
    /// A split's `otherKey`, so a retried apply can be told from a different one.
    piece: Option<String>,
    /// --- Split to print: its `pieceKeys`, for the same reason.
    pieces: Vec<Option<String>>,
    /// --- Split to print: its `pinsKey`, for the same reason.
    pins: Option<String>,
    /// The edges this step made or changed, read once from its solid when a later blend first picks them.
    created: Option<Vec<EdgeRef>>,
    /// --- A10. The node that made each face of this solid, in the kernel's face order. Empty until the solid is held.
    face_owners: Vec<NodeId>,
    /// Its solid came from a saved copy (`open`'s `seed`), not from a replay. It is never evicted, since
    /// building it again means replaying every step above it.
    seeded: bool,
    /// Rebuilt with another result than the file has, because it, or a step above it, is a pull beside a round that
    /// moved too much before 8.8. The new result stands, and so do the steps built on it.
    repaired: bool,
    /// What led to its solid (`kept.rs`), or None when that is not known.
    trail: Option<kept::Trail>,
    depth: u32,
    used: u64,
}

/// The last successful probe. Apply with the same parent and op takes its solid instead of building again.
struct Probed {
    parent: NodeId,
    op: Op,
    built: Built,
}

struct Doc {
    nodes: HashMap<NodeId, Node>,
    current: NodeId,
    probe: Option<Probed>,
    /// The root was read from a STEP file. A STEP import that is not a closed solid takes no edit, as on main: the
    /// sheet ops are for sheets the ops build.
    step_root: bool,
}

/// A stored solid's own mesh. Asked as the view asks (`meshQuality: "display"`) it carries the exact normals at its corners,
/// for what shades a stored solid's plate mesh: Prepare, Pose and the raytracer. The mesh is the same either way.
fn mesh_step(data_b64: String, chord_mm: f64, normals: bool) -> Result<Answer, Failure> {
    if !chord_mm.is_finite() || !(0.01..=2.0).contains(&chord_mm) {
        return Err(Failure::Message("STEP chord tolerance must be from 0.01 to 2 mm".into()));
    }
    let mut shape = root_shape(Some(data_b64), None, None, None, None)?;
    // meshStep keeps no document, so the kernel record notes the box before the shape is dropped.
    #[cfg(lime_occt_test_hooks)]
    let mesh_bounds = if std::env::var_os("LIME_OCCT_AB").is_some() { shape.bounds() } else { None };
    let made = shape.reply_with(ROOT, chord_mm, false, normals)?;
    #[cfg(lime_occt_test_hooks)]
    ab::note_bounds(mesh_bounds);
    Ok(Answer::Object(made))
}

#[cfg(all(test, lime_occt))]
#[test]
fn a_saved_solid_is_meshed_while_another_call_holds_the_store() {
    let say = |request: serde_json::Value| serde_json::from_str::<serde_json::Value>(&call(&request.to_string())).unwrap();
    let key = "meshed-beside-the-store";
    let opened = say(json!({ "call": "open", "key": key, "chordMm": 0.05, "primitive": { "primitive": "cylinder", "origin": [0, 0, 0], "radius": 10, "height": 20 } }));
    assert!(opened.get("error").is_none(), "{opened}");
    let saved = say(json!({ "call": "export", "key": key, "node": 0, "format": "brep" }));
    let ask = json!({ "call": "meshStep", "dataB64": saved["bytesBase64"], "chordMm": 0.05, "meshQuality": "display" }).to_string();
    let alone = call(&ask);
    assert!(alone.contains("plateNormals"), "{}", &alone[..200]);
    let held = lock();
    let (done, answers) = std::sync::mpsc::channel();
    for _ in 0..8 {
        let (done, ask) = (done.clone(), ask.clone());
        std::thread::spawn(move || done.send(call(&ask)));
    }
    for _ in 0..8 {
        let answer = answers.recv_timeout(std::time::Duration::from_secs(30)).expect("meshed without the store");
        assert!(answer == alone, "side by side as alone");
    }
    drop(held);
    say(json!({ "call": "close", "key": key }));
}

/// True when `data` (base64) is a STEP file, not the engine's own binary format.
fn is_step_data(data: &str) -> bool {
    let head: String = data.trim().chars().take(64).collect();
    let head = &head[..head.len() - head.len() % 4];
    base64::engine::general_purpose::STANDARD
        .decode(head)
        .map_or(true, |bytes| !bytes.starts_with(BREP_MAGIC))
}

struct Reply {
    key: String,
    node: NodeId,
    chord: u64,
    /// The Model view's display mesh, not the one committed, sliced and exported.
    display: bool,
    body: Arc<BinObject>,
    used: u64,
}

#[derive(Default)]
struct Store {
    docs: HashMap<String, Doc>,
    replies: Vec<Reply>,
    clock: u64,
    limits: Limits,
    /// This call asked for the Model view's display mesh (`meshQuality: "display"`). Every reply it writes, and the
    /// curvature `surfaceInspect` reads, are then that mesh; otherwise the mesh that is committed, sliced and exported.
    display: bool,
    /// This call takes steps built before, and keeps the ones it builds (`reuse`).
    reuse: bool,
    kept: kept::Kept,
}

/// A `root` op builds a new solid's primitive afresh, which only means something right under the root.
fn root_placement(parent: NodeId, op: &Op) -> Result<(), String> {
    if matches!(op, Op::Root { .. }) && parent != ROOT {
        return Err(ROOT_ONLY.into());
    }
    Ok(())
}

/// Give saved step `seed.node` the solid saved with it. Only a solid in the binary format is taken: it is the step
/// exactly, face and edge numbering included, where a STEP read can sit apart from it. It must match the step's
/// fingerprint as saved.
fn seed_node(doc: &mut Doc, seed: SeedSolid, used: u64) -> Result<(), String> {
    let node = doc
        .nodes
        .get(&seed.node)
        .ok_or_else(|| format!("Step {} is not in this history", seed.node))?;
    if seed.node == ROOT {
        return Err("The root opens from its own source".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(seed.data_b64.trim())
        .map_err(|err| err.to_string())?;
    if !bytes.starts_with(BREP_MAGIC) {
        return Err("Only a solid saved in Open CASCADE's binary format seeds a step".into());
    }
    let expected = node.fingerprint;
    let shape = Shape::read_brep(&bytes, true)?;
    let got = shape.fingerprint();
    // A step saved without a fingerprint (the MCP server saves none) takes its own saved solid unchecked.
    if let Some(expected) = expected.filter(|expected| !expected.matches(&got)) {
        return Err(format!(
            "The saved solid is not this step: {:.3} mm³, {} faces, {} edges instead of {:.3} mm³, {} faces, {} edges",
            got.volume_mm3, got.faces, got.edges, expected.volume_mm3, expected.faces, expected.edges
        ));
    }
    let node = doc.nodes.get_mut(&seed.node).expect("checked above");
    node.fingerprint = Some(got);
    node.shape = Some(shape);
    node.seeded = true;
    node.used = used;
    // Its solid, and any built on it, came from the file.
    for under in doc.subtree(seed.node) {
        if let Some(node) = doc.nodes.get_mut(&under) {
            node.trail = None;
        }
    }
    // --- A10. A seeded tip has no per-face history in the saved bytes, so every face is this step's until replayed.
    stamp_faces(doc, seed.node);
    Ok(())
}

/// --- A10. Each face's node. A face whose `from_face` names a parent face keeps that face's node.
/// A face this step made (`-1`), or one whose parent has no record, belongs to `id`.
fn stamp_faces(doc: &mut Doc, id: NodeId) {
    let (parent, from_face) = {
        let Some(node) = doc.nodes.get(&id) else {
            return;
        };
        let Some(shape) = node.shape.as_ref() else {
            return;
        };
        (node.parent, shape.face_from())
    };
    let parent_owners = parent
        .and_then(|parent| doc.nodes.get(&parent).map(|node| node.face_owners.clone()))
        .unwrap_or_default();
    let owners: Vec<NodeId> = from_face
        .iter()
        .map(|&src| {
            if src >= 0 {
                parent_owners.get(src as usize).copied().unwrap_or(id)
            } else {
                id
            }
        })
        .collect();
    if let Some(node) = doc.nodes.get_mut(&id) {
        node.face_owners = owners;
    }
}

/// --- A10. A probe's preview has no node of its own yet. Inherited faces keep the parent's node; new faces are null.
fn preview_step_faces(parent: &[NodeId], from_face: &[c_int]) -> Option<String> {
    if from_face.is_empty() {
        return None;
    }
    let mut out = String::from("[");
    for (index, &src) in from_face.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        if src >= 0 {
            match parent.get(src as usize) {
                Some(owner) => out.push_str(&owner.to_string()),
                None => out.push_str("null"),
            }
        } else {
            out.push_str("null");
        }
    }
    out.push(']');
    Some(out)
}

/// An unknown tree reads as a missing root: the client resends the root and the ops.
fn doc_in<'a>(docs: &'a mut HashMap<String, Doc>, key: &str) -> Result<&'a mut Doc, Failure> {
    docs.get_mut(key).ok_or(Failure::Missing(vec![ROOT]))
}

fn rebuilt_differently(got: &Fingerprint, expected: &Fingerprint) -> String {
    format!(
        "This step rebuilt differently: {:.3} mm³, {} faces, {} edges instead of {:.3} mm³, {} faces, {} edges",
        got.volume_mm3, got.faces, got.edges, expected.volume_mm3, expected.faces, expected.edges
    )
}

fn root_shape(
    data_b64: Option<String>,
    step_path: Option<String>,
    box_mm: Option<[f64; 3]>,
    primitive: Option<Solid>,
    feature: Option<Op>,
) -> Result<Shape, Failure> {
    // `box` is a primitive box from the origin, kept for the tests and tools that open one.
    let primitive = match (box_mm, primitive) {
        (Some(size), None) => Some(Solid {
            size,
            ..Solid::default()
        }),
        (None, primitive) => primitive,
        (Some(_), Some(_)) => return Err(one_root()),
    };
    let feature_sent = feature.is_some();
    match (data_b64, step_path, primitive, feature) {
        (Some(data), None, None, None) => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data.trim())
                .map_err(|err| Failure::Message(err.to_string()))?;
            if bytes.starts_with(BREP_MAGIC) {
                return Shape::read_brep(&bytes, false).map_err(Failure::Message);
            }
            let path = temp_step("open");
            std::fs::write(&path, bytes).map_err(|err| Failure::Message(err.to_string()))?;
            let shape = Shape::read_step(&path);
            let _ = std::fs::remove_file(&path);
            shape.map_err(Failure::Message)
        }
        (None, Some(path), None, None) => {
            Shape::read_step(std::path::Path::new(&path)).map_err(Failure::Message)
        }
        (None, None, Some(solid), None) => {
            if solid.seat.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                return Err(Failure::Message("A bearing seat is a cut: use Boolean → Cut.".into()));
            }
            Shape::primitive(&solid).map_err(Failure::Message)
        }
        // --- K2 feature root. The op is built against nothing. ---
        (None, None, None, Some(op)) => Shape::feature(&op).map_err(Failure::Message),
        _ => Err(if feature_sent {
            Failure::Message(
                "Open a tree from exactly one of dataB64, stepPath, box, primitive, or feature".into(),
            )
        } else {
            one_root()
        }),
    }
}

fn one_root() -> Failure {
    Failure::Message("Open a tree from exactly one of dataB64, stepPath, box, or primitive".into())
}

/// A saved solid's BinTools bytes, and the face order its last line names (`BREP_ORDER`), empty when it names none.
fn brep_order(data: &[u8]) -> (&[u8], Vec<c_int>) {
    let Some(start) = data
        .windows(BREP_ORDER.len())
        .rposition(|window| window == BREP_ORDER)
    else {
        return (data, Vec::new());
    };
    let line = &data[start + BREP_ORDER.len()..];
    let Some(list) = line.strip_suffix(b"\n") else {
        return (data, Vec::new());
    };
    let order = std::str::from_utf8(list).ok().and_then(|list| {
        list.split(',')
            .map(|index| index.parse::<c_int>().ok())
            .collect::<Option<Vec<_>>>()
    });
    match order {
        Some(order) => (&data[..start], order),
        None => (data, Vec::new()),
    }
}

/// The linked Open CASCADE version, as a saved solid's header names it.
fn occt_version() -> String {
    let ptr = unsafe { lime_tree_occt_version() };
    if ptr.is_null() {
        return "unknown".into();
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .replace(char::is_whitespace, "_")
}

fn temp_step(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "lime-tree-{tag}-{}-{}.step",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0)
    ))
}

/// The plain fuse and its retry, when the step's boolean recorded one. Empty when it did not.
fn take_fuse_trace() -> Option<serde_json::Value> {
    let text = take_text(unsafe { lime_fuse_trace() })?;
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(value) if value.is_object() => Some(value),
        _ => None,
    }
}

/// The probe's measures of what it built, and of the solid it was built on, as JSON fields without braces.
/// `skipped` is set for a group: how many of its steps missed the solid and were left out.
fn probe_metrics(from: &Shape, built: &Shape, skipped: Option<u32>) -> String {
    let measure = |shape: &Shape| {
        let (solids, shells) = shape.counts();
        json!({ "volumeMm3": shape.fingerprint().volume_mm3, "solids": solids, "shells": shells })
    };
    let after = measure(built);
    let before = measure(from);
    let mut body = json!({
        "volumeMm3": after["volumeMm3"],
        "solids": after["solids"],
        "shells": after["shells"],
        "before": before,
    });
    // --- A1 group: present even when nothing was left out, so a caller can read it. ---
    if let Some(skipped) = skipped {
        body["skipped"] = json!(skipped);
    }
    // Only when a step made a hollow or a piece: say where, so the caller can move the step.
    if after["solids"].as_i64() > before["solids"].as_i64() || after["shells"].as_i64() > before["shells"].as_i64() {
        let report = take_text(unsafe { lime_tree_pieces(from.raw(), built.raw()) });
        if let Some(Ok(serde_json::Value::Object(fields))) =
            report.map(|text| serde_json::from_str::<serde_json::Value>(&format!("{{{text}}}")))
        {
            for (key, value) in fields {
                body[key] = value;
            }
        }
    }
    if let Some(trace) = take_fuse_trace() {
        body["fuseTrace"] = trace;
    }
    let text = body.to_string();
    text[1..text.len() - 1].to_string()
}
