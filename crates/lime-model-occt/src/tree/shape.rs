//! A solid in the kernel: `Shape`, `Mesh`, their drop and the small queries on a shape.

use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int};
use std::ptr::NonNull;
use std::sync::Arc;

use super::Fingerprint;
use super::ffi::{
    lime_model_occt_string_free,
    lime_tree_bounds,
    lime_tree_mesh_extent,
    lime_tree_check,
    lime_tree_counts,
    lime_tree_editable,
    lime_tree_exact_volume,
    lime_tree_fingerprint,
    lime_tree_slid,
    lime_tree_free,
    lime_tree_mesh_free,
    lime_tree_mesh_order,
    lime_tree_solids,
    lime_tree_surface_inspect_free,
    RawMesh,
    RawShape,
    RawSurfaceInspect,
};
#[cfg(lime_occt_test_hooks)]
use super::ffi::{
    lime_tree_eval_nurbs_curve, lime_tree_eval_nurbs_surface, lime_tree_test_fault, lime_tree_test_gaps, lime_tree_test_mesh,
    lime_tree_test_nurbs, lime_tree_test_place, lime_tree_test_seams, lime_tree_test_text,
    lime_tree_test_timing, lime_tree_test_volume_paths,
};
#[cfg(lime_occt_test_hooks)]
use super::request::{EvalNurbsCurve, EvalNurbsSurface};

/// One solid owned by the kernel, freed when the last holder drops it. A step and the kept copy of it (`kept.rs`) hold the
/// same one: once built, a solid changes only in what it remembers of itself (its mesh, measures and volume).
#[derive(Clone)]
pub(super) struct Shape(pub(super) Arc<Owned>);

pub(super) struct Owned(NonNull<RawShape>);

impl Owned {
    pub(super) fn as_ptr(&self) -> *mut RawShape {
        self.0.as_ptr()
    }
}

/// One tessellation owned by the kernel, while its reply is written.
pub(super) struct Mesh(pub(super) NonNull<RawMesh>);

impl Mesh {
    /// Bytes the mesh's view points at, borrowed for as long as the mesh lives.
    ///
    /// # Safety
    /// `ptr` and `len` are one array of the `MeshView` that `lime_tree_mesh` filled with this mesh.
    pub(super) unsafe fn bytes(&self, ptr: *const u8, len: usize) -> &[u8] {
        if len == 0 {
            return &[];
        }
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

impl Drop for Mesh {
    fn drop(&mut self) {
        unsafe { lime_tree_mesh_free(self.0.as_ptr()) };
    }
}

/// One lazy surface inspection owned by the kernel, while its reply is written.
pub(super) struct SurfaceInspect(pub(super) NonNull<RawSurfaceInspect>);

impl SurfaceInspect {
    /// Bytes the inspection view points at, borrowed for as long as the inspection lives.
    ///
    /// # Safety
    /// `ptr` and `len` are one array of the `SurfaceInspectView` filled by `lime_tree_surface_inspect`.
    pub(super) unsafe fn bytes(&self, ptr: *const u8, len: usize) -> &[u8] {
        if len == 0 {
            return &[];
        }
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

impl Drop for SurfaceInspect {
    fn drop(&mut self) {
        unsafe { lime_tree_surface_inspect_free(self.0.as_ptr()) };
    }
}

// The store lock serialises every use, also of a solid two steps share.
unsafe impl Send for Owned {}
unsafe impl Sync for Owned {}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { lime_tree_free(self.0.as_ptr()) };
    }
}

pub(super) fn take_text(ptr: *mut c_char) -> Option<String> {
    let ptr = NonNull::new(ptr)?;
    let text = unsafe { CStr::from_ptr(ptr.as_ptr()) }
        .to_string_lossy()
        .into_owned();
    unsafe { lime_model_occt_string_free(ptr.as_ptr()) };
    Some(text)
}

pub(super) fn c_path(path: &std::path::Path) -> Result<CString, String> {
    let text = path.to_str().ok_or("STEP path is not UTF-8")?;
    CString::new(text).map_err(|_| "STEP path is not a C string".to_string())
}


impl Shape {
    pub(super) fn own(raw: NonNull<RawShape>) -> Shape {
        Shape(Arc::new(Owned(raw)))
    }

    pub(super) fn raw(&self) -> *const RawShape {
        self.0.as_ptr()
    }

    pub(super) fn made(run: impl FnOnce(*mut *mut c_char) -> *mut RawShape) -> Result<Shape, String> {
        let mut error: *mut c_char = std::ptr::null_mut();
        let shape = run(&mut error);
        let message = take_text(error);
        match NonNull::new(shape) {
            Some(shape) => Ok(Shape::own(shape)),
            None => Err(message.unwrap_or_else(|| "Open CASCADE failed".into())),
        }
    }

    /// Combines multiple disjoint solids into one multi-solid compound without fusing them.
    pub(super) fn compound(parts: &[&Shape]) -> Result<Shape, String> {
        let raw: Vec<*const RawShape> = parts.iter().map(|s| s.raw()).collect();
        let count = c_int::try_from(raw.len()).map_err(|_| "Too many solids in compound.".to_string())?;
        Shape::made(|error| unsafe { super::ffi::lime_tree_compound(raw.as_ptr(), count, error) })
    }

    /// --- Split to print. Each solid of this shape on its own, at most 24.
    pub(super) fn solids(&self) -> Result<Vec<Shape>, String> {
        self.solids_up_to(24, "More solids than a partition makes")
    }

    /// Each solid of this shape on its own, at most `max`, or `more` when it has more.
    pub(super) fn solids_up_to(&self, max: usize, more: &str) -> Result<Vec<Shape>, String> {
        let mut out = vec![std::ptr::null_mut::<RawShape>(); max];
        let count = c_int::try_from(max).map_err(|_| more.to_string())?;
        // SAFETY: `out` has room for `max` shapes.
        let made = unsafe { lime_tree_solids(self.raw(), out.as_mut_ptr(), count) };
        let made = usize::try_from(made).map_err(|_| more.to_string())?;
        Ok(out[..made]
            .iter()
            .filter_map(|piece| NonNull::new(*piece).map(Shape::own))
            .collect())
    }

    /// --- Split to print. The solid's box from its geometry, least corner then greatest; None when it has no extent.
    pub(super) fn bounds(&self) -> Option<[f64; 6]> {
        let mut out = [0.0; 6];
        // SAFETY: `out` has the six slots the kernel writes.
        let found = unsafe { lime_tree_bounds(self.raw(), out.as_mut_ptr()) };
        (found != 0).then_some(out)
    }

    /// The box of mesh vertices already on the shape. None when it carries no triangulation.
    pub(super) fn mesh_extent(&self) -> Option<[f64; 6]> {
        let mut out = [0.0; 6];
        let found = unsafe { lime_tree_mesh_extent(self.raw(), out.as_mut_ptr()) };
        (found != 0).then_some(out)
    }

    pub(super) fn check(&self) -> crate::PartitionPiece {
        let mut out = [0 as c_int; 4];
        let mut volume = 0.0;
        let (mut faces, mut edges) = (0, 0);
        // SAFETY: `out` has four slots, and the fingerprint writes one number and two counts.
        unsafe {
            lime_tree_check(self.raw(), out.as_mut_ptr());
            lime_tree_fingerprint(self.raw(), &mut volume, &mut faces, &mut edges);
        }
        crate::PartitionPiece {
            volume_mm3: volume,
            solids: out[0],
            faces: out[1],
            valid: out[2] != 0,
            closed: out[3] != 0,
        }
    }

    /// The order the mesh reads the faces out in, by index from 1; empty for index order.
    pub(super) fn mesh_order(&self) -> Vec<c_int> {
        let count = unsafe { lime_tree_mesh_order(self.raw(), std::ptr::null_mut(), 0) };
        let mut out = vec![0; count.max(0) as usize];
        if !out.is_empty() {
            unsafe { lime_tree_mesh_order(self.raw(), out.as_mut_ptr(), count) };
        }
        out
    }

    pub(super) fn editable(&self) -> Result<(), String> {
        let mut error: *mut c_char = std::ptr::null_mut();
        let ok = unsafe { lime_tree_editable(self.raw(), &mut error) };
        let message = take_text(error);
        if ok == 0 {
            return Err(message.unwrap_or_else(|| "This shape cannot be edited".into()));
        }
        Ok(())
    }

    /// The exact volume, six decimals, cached on this solid. The per-step reply does not carry it.
    pub(super) fn exact_volume_text(&mut self) -> Result<String, String> {
        let mut buf = [0u8; 64];
        // SAFETY: `buf` holds the text and its terminator. The cache write touches only this shape.
        let ok = unsafe {
            lime_tree_exact_volume(self.raw() as *mut RawShape, buf.as_mut_ptr().cast(), buf.len() as c_int)
        };
        if ok == 0 {
            return Err("This solid's volume could not be read.".into());
        }
        let text = unsafe { std::ffi::CStr::from_ptr(buf.as_ptr().cast()) };
        Ok(text.to_string_lossy().into_owned())
    }

    /// Debug builds only. `VolumeProperties` and `integrated_volume` on this solid, with the hex bits of each mass.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn volume_paths_json(&self) -> String {
        // SAFETY: `self` is held for this call. The kernel returns a JSON string.
        let text = unsafe { lime_tree_test_volume_paths(self.raw()) };
        take_text(text).unwrap_or_else(|| "{\"error\":\"volume paths failed\"}".into())
    }

    /// A face move that took a round along: before 8.8 the same step moved other faces too (docs/plan-direct-edit.md, D5).
    pub(super) fn slid(&self) -> bool {
        unsafe { lime_tree_slid(self.raw()) != 0 }
    }

    pub(super) fn fingerprint(&self) -> Fingerprint {
        let mut volume = 0.0;
        let mut faces = 0;
        let mut edges = 0;
        unsafe { lime_tree_fingerprint(self.raw(), &mut volume, &mut faces, &mut edges) };
        Fingerprint {
            volume_mm3: volume,
            faces,
            edges,
        }
    }

    /// Separate solids and closed shells.
    pub(super) fn counts(&self) -> (i32, i32) {
        let mut solids = 0;
        let mut shells = 0;
        unsafe { lime_tree_counts(self.raw(), &mut solids, &mut shells) };
        (solids, shells)
    }

    /// Debug builds only: this solid with every surface and curve converted to NURBS, as a project keeps a solid.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_nurbs(&self) -> Result<Vec<u8>, String> {
        // SAFETY: `self` is held for this call; the kernel returns a new shape or an error.
        Shape::made(|error| unsafe { lime_tree_test_nurbs(self.raw(), error) })?.brep_bytes()
    }

    /// Debug builds only: this shape mirrored in x = 0, or moved by `offset` as a location, as BinTools bytes.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_place(&self, mirror: bool, offset: [f64; 3]) -> Result<Vec<u8>, String> {
        // SAFETY: `self` is held for this call; `offset` holds the three numbers the kernel reads.
        Shape::made(|error| unsafe {
            lime_tree_test_place(self.raw(), c_int::from(mirror), offset.as_ptr(), error)
        })?
        .brep_bytes()
    }

    /// Debug builds only: how good the solid's mesh at `chord` is (triangles, the farthest from the surface, the
    /// sharpest corner, slivers).
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_mesh(&mut self, chord: f64) -> Result<String, String> {
        let mut error: *mut c_char = std::ptr::null_mut();
        // SAFETY: `self` is held for this call.
        let raw = unsafe { lime_tree_test_mesh(self.0.as_ptr(), chord, &mut error) };
        let message = take_text(error);
        take_text(raw).ok_or_else(|| message.unwrap_or_else(|| "Open CASCADE failed".into()))
    }

    /// Debug builds only: same-parameter edges, and how far each pcurve sits from its 3D curve.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_seams(&self) -> String {
        take_text(unsafe { lime_tree_test_seams(self.raw()) }).unwrap_or_else(|| "{}".into())
    }

    /// Debug builds only: how far the largest solid is from each other one, as a probe's report measures it and by Open
    /// CASCADE's distance between the two solids.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_gaps(&self) -> Result<String, String> {
        // SAFETY: `self` is held for this call.
        take_text(unsafe { lime_tree_test_gaps(self.raw()) }).ok_or_else(|| "Open CASCADE failed".into())
    }

    /// Debug builds only: the cheap checks of a text build against the exact ones, on the face nearest `point`.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_text(&self, point: [f64; 3]) -> Result<String, String> {
        let mut error: *mut c_char = std::ptr::null_mut();
        // SAFETY: `self` is held for this call; `point` holds the three numbers the kernel reads.
        let raw = unsafe { lime_tree_test_text(self.raw(), point.as_ptr(), &mut error) };
        let message = take_text(error);
        take_text(raw).ok_or_else(|| message.unwrap_or_else(|| "Open CASCADE failed".into()))
    }

    /// Debug builds only: the refusal for a fault inside Open CASCADE caused on purpose, with two phase timers open
    /// when `nested`.
    #[cfg(lime_occt_test_hooks)]
    pub(super) fn test_fault(&self, nested: bool) -> String {
        let mut error: *mut c_char = std::ptr::null_mut();
        unsafe { lime_tree_test_fault(self.raw(), c_int::from(nested), &mut error) };
        take_text(error).unwrap_or_default()
    }
}

/// Debug builds only: whether a phase timer and a timed call are open on this thread, read at a bridge entry point.
#[cfg(lime_occt_test_hooks)]
pub(super) fn test_timing() -> (bool, bool) {
    // SAFETY: reads two thread-local pointers and compares them with null; nothing is dereferenced.
    let open = unsafe { lime_tree_test_timing() };
    (open & 1 != 0, open & 2 != 0)
}

/// Points from `Geom_BSplineCurve::D0`, as `[[x, y, z], ...]`.
#[cfg(lime_occt_test_hooks)]
pub(super) fn eval_nurbs_curve_points(curve: &EvalNurbsCurve) -> Result<Vec<[f64; 3]>, String> {
    if curve.poles.is_empty() || curve.params.is_empty() {
        return Err("A NURBS evaluation needs poles and parameters.".into());
    }
    if !curve.weights.is_empty() && curve.weights.len() != curve.poles.len() {
        return Err("NURBS weights count must match the number of poles.".into());
    }
    if curve.knots.len() != curve.mults.len() {
        return Err("NURBS knots and multiplicities must be the same length.".into());
    }
    let mut xyz = Vec::with_capacity(curve.poles.len() * 3);
    for pole in &curve.poles {
        xyz.extend_from_slice(pole);
    }
    let mut out = vec![0.0; curve.params.len() * 3];
    let mut error: *mut c_char = std::ptr::null_mut();
    let weights = if curve.weights.is_empty() {
        std::ptr::null()
    } else {
        curve.weights.as_ptr()
    };
    let knots = if curve.knots.is_empty() {
        std::ptr::null()
    } else {
        curve.knots.as_ptr()
    };
    let mults = if curve.mults.is_empty() {
        std::ptr::null()
    } else {
        curve.mults.as_ptr()
    };
    // SAFETY: the vectors live for this call. The kernel writes `out` and, on failure, an error string we free.
    let ok = unsafe {
        lime_tree_eval_nurbs_curve(
            xyz.as_ptr(),
            curve.poles.len() as c_int,
            weights,
            curve.degree,
            knots,
            mults,
            curve.knots.len() as c_int,
            if curve.periodic { 1 } else { 0 },
            curve.params.as_ptr(),
            curve.params.len() as c_int,
            out.as_mut_ptr(),
            &mut error,
        )
    };
    let message = take_text(error);
    if ok == 0 {
        return Err(message.unwrap_or_else(|| "Open CASCADE did not evaluate the NURBS curve.".into()));
    }
    Ok(out.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect())
}

/// Points from `Geom_BSplineSurface::D0`, as `[[x, y, z], ...]`.
#[cfg(lime_occt_test_hooks)]
pub(super) fn eval_nurbs_surface_points(surface: &EvalNurbsSurface) -> Result<Vec<[f64; 3]>, String> {
    if surface.periodic_u
        || surface.periodic_v
        || !surface.insert_u.is_empty()
        || !surface.insert_v.is_empty()
        || surface.elevate_u.is_some()
        || surface.elevate_v.is_some()
    {
        return eval_built_nurbs_surface_points(surface);
    }
    let nu = surface.poles.len();
    let nv = surface.poles.first().map(|row| row.len()).unwrap_or(0);
    if nu < 2 || nv < 2 || surface.params.is_empty() {
        return Err("A NURBS surface evaluation needs a pole grid and parameters.".into());
    }
    if surface.poles.iter().any(|row| row.len() != nv) {
        return Err("Every NURBS surface row needs the same number of poles.".into());
    }
    if !surface.weights.is_empty()
        && (surface.weights.len() != nu || surface.weights.iter().any(|row| row.len() != nv))
    {
        return Err("NURBS surface weights must match the pole grid.".into());
    }
    if surface.knots_u.len() != surface.mults_u.len() || surface.knots_v.len() != surface.mults_v.len() {
        return Err("NURBS knots and multiplicities must be the same length.".into());
    }
    let mut xyz = Vec::with_capacity(nu * nv * 3);
    for row in &surface.poles {
        for pole in row {
            xyz.extend_from_slice(pole);
        }
    }
    let mut weight_flat = Vec::new();
    if !surface.weights.is_empty() {
        for row in &surface.weights {
            weight_flat.extend_from_slice(row);
        }
    }
    let mut params = Vec::with_capacity(surface.params.len() * 2);
    for uv in &surface.params {
        params.extend_from_slice(uv);
    }
    let mut out = vec![0.0; surface.params.len() * 3];
    let mut error: *mut c_char = std::ptr::null_mut();
    let weights = if weight_flat.is_empty() {
        std::ptr::null()
    } else {
        weight_flat.as_ptr()
    };
    let knots_u = if surface.knots_u.is_empty() {
        std::ptr::null()
    } else {
        surface.knots_u.as_ptr()
    };
    let mults_u = if surface.mults_u.is_empty() {
        std::ptr::null()
    } else {
        surface.mults_u.as_ptr()
    };
    let knots_v = if surface.knots_v.is_empty() {
        std::ptr::null()
    } else {
        surface.knots_v.as_ptr()
    };
    let mults_v = if surface.mults_v.is_empty() {
        std::ptr::null()
    } else {
        surface.mults_v.as_ptr()
    };
    // SAFETY: the vectors live for this call. The kernel writes `out` and, on failure, an error string we free.
    let ok = unsafe {
        lime_tree_eval_nurbs_surface(
            xyz.as_ptr(),
            nu as c_int,
            nv as c_int,
            weights,
            surface.degree_u,
            surface.degree_v,
            knots_u,
            mults_u,
            surface.knots_u.len() as c_int,
            knots_v,
            mults_v,
            surface.knots_v.len() as c_int,
            params.as_ptr(),
            surface.params.len() as c_int,
            out.as_mut_ptr(),
            &mut error,
        )
    };
    let message = take_text(error);
    if ok == 0 {
        return Err(message.unwrap_or_else(|| "Open CASCADE did not evaluate the NURBS surface.".into()));
    }
    Ok(out.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect())
}

/// Points on the surface `nurbsSurface` commits for these numbers: the op's own blob and build, so Open CASCADE's knot
/// insertion, degree elevation and periodic knots are what is evaluated.
#[cfg(lime_occt_test_hooks)]
fn eval_built_nurbs_surface_points(surface: &EvalNurbsSurface) -> Result<Vec<[f64; 3]>, String> {
    let unsigned = |values: &[i32]| -> Result<Vec<u32>, String> {
        values.iter().map(|&m| u32::try_from(m).map_err(|_| "A knot multiplicity is 1 or more.".to_string())).collect()
    };
    let mults_u = unsigned(&surface.mults_u)?;
    let mults_v = unsigned(&surface.mults_v)?;
    let degree = |d: i32| u32::try_from(d).ok().filter(|d| *d > 0);
    let spec = super::k1::NurbsSurfaceSpec {
        poles: &surface.poles,
        weights: &surface.weights,
        degree_u: degree(surface.degree_u),
        degree_v: degree(surface.degree_v),
        knots_u: &surface.knots_u,
        knots_v: &surface.knots_v,
        mults_u: &mults_u,
        mults_v: &mults_v,
        periodic_u: surface.periodic_u,
        periodic_v: surface.periodic_v,
        insert_u: &surface.insert_u,
        insert_v: &surface.insert_v,
        elevate_u: surface.elevate_u,
        elevate_v: surface.elevate_v,
    };
    let blob = super::k1::encode_nurbs_blob(&spec)?;
    let params: Vec<f64> = surface.params.iter().flatten().copied().collect();
    let mut out = vec![0.0; surface.params.len() * 3];
    let mut error: *mut c_char = std::ptr::null_mut();
    // SAFETY: the vectors live for this call. The kernel writes `out` and, on failure, an error string we free.
    let ok = unsafe {
        super::ffi::lime_tree_eval_built_nurbs_surface(
            blob.as_ptr(),
            blob.len() as c_int,
            params.as_ptr(),
            surface.params.len() as c_int,
            out.as_mut_ptr(),
            &mut error,
        )
    };
    let message = take_text(error);
    if ok == 0 {
        return Err(message.unwrap_or_else(|| "Open CASCADE did not evaluate the NURBS surface.".into()));
    }
    Ok(out.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect())
}
