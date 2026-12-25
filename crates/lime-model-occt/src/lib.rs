//! Open CASCADE bridge for Model mode: the history tree, as JSON in and JSON out.
//!
//! The desktop shell dlopens this crate and does not link it. Open CASCADE is
//! linked only when `OCCT_ROOT` is set. Without that, every call returns an
//! error and the C++ compiler is not run.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

#[cfg(lime_occt)]
mod memory;

#[cfg(lime_occt)]
mod tree;

// Text from real fonts: reading and layout need no Open CASCADE, so they are built and tested without it.
mod text;

// The first triangulation of a flat face with many holes. It needs no Open CASCADE, so it is tested without it.
mod flat_mesh;
pub use flat_mesh::{check as flat_triangulation_check, flat_face_mesh, flat_triangulate};

// Open in Model: a mesh's triangles grouped into the flat faces they draw, before Open CASCADE sews them. No kernel.
mod mesh_faces;
pub use mesh_faces::{flat_faces, FlatFace, FlatFaces};

#[cfg(not(lime_occt))]
const MISSING: &str = "{\"error\":\"OCCT_ROOT is not set, so Open CASCADE is not linked\"}";

/// One call on the Model history tree, as JSON in and JSON out. `docs/step-modeler.md` lists the calls.
pub fn tree(request: &str) -> String {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::call(request)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = request;
        MISSING.into()
    }
}

/// One call on the Model history tree, as JSON in and either an `LMB1` binary frame (when the reply carries
/// bulk mesh or surface-inspection buffers) or plain UTF-8 JSON bytes out.
pub fn tree_bin(request: &str) -> Vec<u8> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::call_bin(request)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = request;
        MISSING.as_bytes().to_vec()
    }
}

/// One piece of a partition, as the kernel reports it. For tests.
#[derive(Clone, Debug, PartialEq)]
pub struct PartitionPiece {
    pub volume_mm3: f64,
    pub solids: i32,
    pub faces: i32,
    /// `BRepCheck_Analyzer` accepts it.
    pub valid: bool,
    /// Every edge lies on exactly two faces.
    pub closed: bool,
}

/// Builds a `Solid` (as JSON), cuts it along every plane (x, y, z, nx, ny, nz) at once, and reports each piece in
/// order, or the kernel's one-sentence refusal. A test path: the history op that holds the pieces comes later.
pub fn partition_primitive(solid: &str, planes: &[[f64; 6]]) -> Result<Vec<PartitionPiece>, String> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::partition_primitive(solid, planes)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = (solid, planes);
        Err("OCCT_ROOT is not set, so Open CASCADE is not linked".into())
    }
}

/// Builds a `Solid` (as JSON) and cuts it with a stored split to print op (as JSON), connectors and all, as the history
/// tree builds it. The answer is JSON: each piece and the pins with their volume, checks and surfaces, each pin's
/// volume, the `connectors` and `notes` a reply carries, and the op the tree stores. A test path.
pub fn partition_joints(solid: &str, op: &str) -> Result<String, String> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::partition_joints(solid, op)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = (solid, op);
        Err("OCCT_ROOT is not set, so Open CASCADE is not linked".into())
    }
}

/// Builds a split to print's fit coupon from the planner's layout (as JSON) and reports the plate and the pins: volume,
/// checks, bounds, each face's surface, and the volume the labels took. A test path; the app asks for the same with the
/// `fitCoupon` tree call, which also returns each as a STEP file.
pub fn fit_coupon(spec: &str) -> Result<String, String> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::fit_coupon(spec)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = spec;
        Err("OCCT_ROOT is not set, so Open CASCADE is not linked".into())
    }
}

/// The solids a STEP file holds, each checked as a partition's piece: what a split to print's STEP export reads back as.
pub fn step_solids(step: &[u8]) -> Result<Vec<PartitionPiece>, String> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::step_solids(step)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = step;
        Err("OCCT_ROOT is not set, so Open CASCADE is not linked".into())
    }
}

/// The solids of a STEP file with the product name of the free shape each came from (empty when that shape holds
/// several), each checked as a partition's piece, in the file's order: what a named STEP export reads back as in an
/// XCAF document. The `stepSolids` tree call answers the same for the app.
pub fn step_named_solids(step: &[u8]) -> Result<Vec<(String, PartitionPiece)>, String> {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::step_named_solids(step)
    }
    #[cfg(not(lime_occt))]
    {
        let _ = step;
        Err("OCCT_ROOT is not set, so Open CASCADE is not linked".into())
    }
}

/// How long a new group (an Apply or a probe) may build before it stops; 60 s unless set. Without the kernel
/// this does nothing.
pub fn set_group_budget(budget: std::time::Duration) {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::set_group_budget(budget);
    }
    #[cfg(not(lime_occt))]
    {
        let _ = budget;
    }
}

/// How many unpinned solids and cached replies the tree keeps. Without the kernel this does nothing.
pub fn set_tree_limits(shapes: usize, replies: usize) {
    #[cfg(lime_occt)]
    {
        native::ready();
        tree::set_limits(tree::Limits { shapes, replies });
    }
    #[cfg(not(lime_occt))]
    {
        let _ = (shapes, replies);
    }
}

/// Whether a tree call with `"reuse": true` is handed a step built before with the same history. `On` unless
/// `LIME_KEPT_STEPS` says `off` or `verify`. For tests and measurements: `Verify` builds each such step again and says in
/// `keptSteps` where the two differ.
#[cfg(lime_occt)]
pub use tree::{set_kept_limit, set_kept_mode, KeptMode};

/// The linked Open CASCADE `version`, and kernel work since the library loaded: `builds`
/// (booleans, cuts, blends, splits), `volumes` (volume integrations), `tessellations` (replies
/// built rather than reused), `meshes` (shapes meshed), `fullMeshes` (of those, meshed whole
/// rather than only around the faces their step made), `displayMeshes` and `fullDisplayMeshes`
/// (the same for Model view display meshes), and `descriptions` (shapes whose faces and edges
/// were measured for a reply). Then the microseconds spent in `booleanUs` (booleans), `volumeUs`
/// (volume integrations), `meshUs` (meshing), `displayMeshUs` (display meshing), `readoutUs`
/// (reading a mesh out), `describeUs` (measuring faces and edges), and `piecesUs` (where a step left pieces and hollows).
/// For tests and benches.
pub fn stats() -> String {
    #[cfg(lime_occt)]
    {
        native::ready();
        native::stats()
    }
    #[cfg(not(lime_occt))]
    {
        MISSING.into()
    }
}

/// With `on`, mesh every face of a solid, as before a step meshed only around the faces it
/// made, so a test can compare the two. Without the kernel this does nothing.
pub fn set_whole_meshes(on: bool) {
    #[cfg(lime_occt)]
    {
        native::ready();
        native::set_whole_meshes(on);
    }
    #[cfg(not(lime_occt))]
    {
        let _ = on;
    }
}

/// How many holes a flat face needs before the kernel meshes it with `flat_face_mesh` instead of Watson. From
/// tests/mesh_speed.rs on a plate's two flat faces: the exact mesh took 1.9 ms against Watson's 2.5 ms at 5 holes,
/// 3.1 ms against 4.9 ms at 10 and 0.54 s against 3.03 s at 1,000. From 10 holes it is a clear win; below that a
/// face's saving is under 2 ms, and ordinary parts (a hole or a few on a face) stay on Watson and keep their meshes.
pub const FLAT_MESHER_HOLES: u32 = 10;

/// A flat face with at least `holes` holes is meshed with `flat_face_mesh` instead of Watson; `None` meshes every face
/// with Watson. `FLAT_MESHER_HOLES` until this is called. For tests and benches that compare the two. Without the
/// kernel this does nothing.
pub fn set_flat_mesher_holes(holes: Option<u32>) {
    #[cfg(lime_occt)]
    {
        native::set_flat_mesher_holes(holes);
    }
    #[cfg(not(lime_occt))]
    {
        let _ = holes;
    }
}

fn export_json(text: String) -> *mut c_char {
    CString::new(text)
        .unwrap_or_else(|_| CString::new("{\"error\":\"bridge text was not a C string\"}").unwrap())
        .into_raw()
}

/// # Safety
/// `request` is null or a valid null-terminated string. The returned pointer is freed with `lime_occt_string_free`.
#[no_mangle]
pub unsafe extern "C" fn lime_occt_tree(request: *const c_char) -> *mut c_char {
    let request = cstr(request);
    let answer = std::panic::catch_unwind(|| {
        if request.starts_with(TIMING_PREFIX) {
            timed_tree(&request)
        } else {
            tree(&request)
        }
    })
    .unwrap_or_else(|_| "{\"error\":\"The history tree failed inside the bridge\"}".into());
    export_json(answer)
}

/// A request that starts with this asks for its own kernel timing: the host's `recipe_run {profile: true}` puts it
/// first in the body. Any other request is answered as it always was, with no extra work.
const TIMING_PREFIX: &str = "{\"timing\":true,";

/// One call, with `kernelUs` added to its answer: the microseconds the call spent in the bridge (`us`,
/// `std::time::Instant`), and of those in booleans, volume integration, meshing, reading the mesh out, measuring
/// faces and edges, and saying where a step left pieces and hollows (`piecesUs`). Those phases are this
/// thread's own, from `std::chrono::steady_clock` in the kernel, so a phase ending on another thread is not
/// included. What is in `us` and in none of the others is the rest of the bridge: building the tools, checks,
/// the history store, and the reply's text.
fn timed_tree(request: &str) -> String {
    #[cfg(lime_occt)]
    let mut close = native::TimingClose::begin();
    let started = std::time::Instant::now();
    let text = tree(request);
    let us = started.elapsed().as_micros() as u64;
    #[cfg(lime_occt)]
    let phases = close.end();
    #[cfg(not(lime_occt))]
    let phases = PhaseUs::default();
    let kernel = format!(
        "{{\"us\":{us},\"booleanUs\":{},\"volumeUs\":{},\"meshUs\":{},\"readoutUs\":{},\"describeUs\":{},\"piecesUs\":{},\"builds\":{},\"meshes\":{}}}",
        phases.boolean_us,
        phases.volume_us,
        phases.mesh_us,
        phases.readout_us,
        phases.describe_us,
        phases.pieces_us,
        phases.builds,
        phases.meshes,
    );
    with_kernel_timing(&text, &kernel)
}

/// Phases of one timed call, in microseconds, plus how many booleans and meshes it made.
#[derive(Clone, Copy, Default)]
struct PhaseUs {
    boolean_us: u64,
    volume_us: u64,
    mesh_us: u64,
    readout_us: u64,
    describe_us: u64,
    pieces_us: u64,
    builds: u64,
    meshes: u64,
}

/// `text` (a JSON object) with `"kernelUs": kernel` as its last field; any other text is returned as it is.
fn with_kernel_timing(text: &str, kernel: &str) -> String {
    match text.strip_suffix('}') {
        Some(body) if body.len() > 1 => format!("{body},\"kernelUs\":{kernel}}}"),
        Some(_) => format!("{{\"kernelUs\":{kernel}}}"),
        None => text.to_string(),
    }
}

/// # Safety
/// `text` is null or a pointer returned by `lime_occt_tree`.
#[no_mangle]
pub unsafe extern "C" fn lime_occt_string_free(text: *mut c_char) {
    if !text.is_null() {
        drop(unsafe { CString::from_raw(text) });
    }
}

/// # Safety
/// `request` is null or a valid null-terminated string. `out_len` receives the byte length when non-null.
/// The returned pointer must be freed with `lime_occt_bytes_free(ptr, len)`.
#[no_mangle]
pub unsafe extern "C" fn lime_occt_tree_bin(request: *const c_char, out_len: *mut usize) -> *mut u8 {
    let request = cstr(request);
    let bytes = std::panic::catch_unwind(|| {
        if request.starts_with(TIMING_PREFIX) {
            timed_tree(&request).into_bytes()
        } else {
            tree_bin(&request)
        }
    })
    .unwrap_or_else(|_| b"{\"error\":\"The history tree failed inside the bridge\"}".to_vec());
    let boxed = bytes.into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8;
    if !out_len.is_null() {
        unsafe { *out_len = len };
    }
    ptr
}

/// # Safety
/// `ptr` and `len` must have been returned by `lime_occt_tree_bin`, and freed at most once.
#[no_mangle]
pub unsafe extern "C" fn lime_occt_bytes_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        let slice = std::ptr::slice_from_raw_parts_mut(ptr, len);
        drop(unsafe { Box::from_raw(slice) });
    }
}

fn cstr(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

#[cfg(lime_occt)]
mod native {
    use std::ffi::CStr;
    use std::os::raw::c_char;

    type FlatTriangulate = unsafe extern "C" fn(*const f64, i32, *const i32, i32, *const i32, i32, *mut i32, i32) -> i32;

    #[repr(C)]
    struct KernelPhaseUs {
        boolean_us: i64,
        volume_us: i64,
        mesh_us: i64,
        readout_us: i64,
        describe_us: i64,
        pieces_us: i64,
        builds: i64,
        meshes: i64,
    }

    extern "C" {
        fn lime_model_occt_stats() -> *mut c_char;
        fn lime_model_occt_string_free(text: *mut c_char);
        fn lime_model_occt_whole_meshes(on: std::os::raw::c_int);
        fn lime_model_occt_flat_triangulator(triangulate: FlatTriangulate);
        fn lime_model_occt_flat_mesher_holes(holes: i64);
        fn lime_model_occt_timing_begin();
        fn lime_model_occt_timing_end(out: *mut KernelPhaseUs);
    }

    /// Opens a per-thread phase record. Dropped unread if the call panics.
    pub struct TimingClose {
        open: bool,
    }

    impl TimingClose {
        pub fn begin() -> Self {
            unsafe { lime_model_occt_timing_begin() }
            Self { open: true }
        }

        pub fn end(&mut self) -> super::PhaseUs {
            self.open = false;
            let mut raw = KernelPhaseUs {
                boolean_us: 0,
                volume_us: 0,
                mesh_us: 0,
                readout_us: 0,
                describe_us: 0,
                pieces_us: 0,
                builds: 0,
                meshes: 0,
            };
            unsafe { lime_model_occt_timing_end(&mut raw) }
            let us = |n: i64| u64::try_from(n).unwrap_or(0);
            super::PhaseUs {
                boolean_us: us(raw.boolean_us),
                volume_us: us(raw.volume_us),
                mesh_us: us(raw.mesh_us),
                readout_us: us(raw.readout_us),
                describe_us: us(raw.describe_us),
                pieces_us: us(raw.pieces_us),
                builds: us(raw.builds),
                meshes: us(raw.meshes),
            }
        }
    }

    impl Drop for TimingClose {
        fn drop(&mut self) {
            if self.open {
                unsafe { lime_model_occt_timing_end(std::ptr::null_mut()) }
            }
        }
    }

    /// Hands the kernel the triangulation for flat faces with many holes, once, before its first call. The kernel
    /// cannot call into this crate by name (the C++ archive links before it on Linux), so it is handed a pointer.
    /// Until then a flat face is meshed with Watson, like every other face.
    pub fn ready() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| unsafe {
            lime_model_occt_flat_triangulator(crate::flat_mesh::flat_face_mesh_ffi);
            lime_model_occt_flat_mesher_holes(i64::from(crate::FLAT_MESHER_HOLES));
        });
    }

    pub fn set_flat_mesher_holes(holes: Option<u32>) {
        ready();
        unsafe { lime_model_occt_flat_mesher_holes(holes.map_or(-1, i64::from)) };
    }

    pub fn set_whole_meshes(on: bool) {
        unsafe { lime_model_occt_whole_meshes(std::os::raw::c_int::from(on)) };
    }

    pub fn stats() -> String {
        let ptr = unsafe { lime_model_occt_stats() };
        if ptr.is_null() {
            return "{\"error\":\"Open CASCADE returned nothing\"}".into();
        }
        let text = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { lime_model_occt_string_free(ptr) };
        text
    }
}

#[cfg(test)]
mod timing_tests {
    use super::*;

    #[test]
    fn kernel_timing_is_the_last_field_of_an_object_answer() {
        assert_eq!(
            with_kernel_timing("{\"id\":1}", "{\"us\":5}"),
            "{\"id\":1,\"kernelUs\":{\"us\":5}}"
        );
        assert_eq!(
            with_kernel_timing("{}", "{\"us\":5}"),
            "{\"kernelUs\":{\"us\":5}}"
        );
        assert_eq!(with_kernel_timing("[1,2]", "{\"us\":5}"), "[1,2]");
        let timed = with_kernel_timing("{\"a\":\"}\"}", "{\"us\":1}");
        let value: serde_json::Value = serde_json::from_str(&timed).unwrap();
        assert_eq!(value["a"], "}");
        assert_eq!(value["kernelUs"]["us"], 1);
    }

    #[test]
    fn only_a_request_that_starts_with_the_marker_is_timed() {
        let ask = |request: &str| {
            let text = CString::new(request).unwrap();
            let answer = unsafe { lime_occt_tree(text.as_ptr()) };
            let out = unsafe { CStr::from_ptr(answer) }
                .to_string_lossy()
                .into_owned();
            unsafe { lime_occt_string_free(answer) };
            out
        };
        let plain = ask("{\"call\":\"capabilities\"}");
        assert!(!plain.contains("kernelUs"), "{plain}");
        let timed = ask("{\"timing\":true,\"call\":\"capabilities\"}");
        let value: serde_json::Value = serde_json::from_str(&timed).unwrap();
        assert!(value["kernelUs"]["us"].is_u64(), "{timed}");
        assert_eq!(value["kernelUs"]["booleanUs"], 0, "{timed}");
    }
}

#[cfg(test)]
mod kernel_contract {
    #[test]
    fn step_writer_goes_to_a_log_and_a_face_cut_is_refused() {
        let src = include_str!("../cpp/kernel.cpp").replace("\r\n", "\n");
        assert!(src.contains("Message_PrinterOStream"), "{src}");
        assert!(src.contains("lime-slice/occt.log"));
        assert!(src.contains("The plane is too close to a face. Move it into the part."));
        assert!(src.contains("This solid is too thin to split"));
    }

    #[cfg(not(lime_occt))]
    #[test]
    fn missing_kernel_probe_does_not_claim_success() {
        let text = super::tree(
            r#"{"call":"probe","key":"k","node":0,"op":{"kind":"fillet","edges":[0],"size":2}}"#,
        );
        assert!(text.contains("OCCT_ROOT"), "{text}");
        assert!(!text.contains("\"ok\":true"), "{text}");
    }
}

#[cfg(all(test, lime_occt, lime_occt_test_hooks))]
#[path = "blend_fold_test.rs"]
mod blend_fold_test;
