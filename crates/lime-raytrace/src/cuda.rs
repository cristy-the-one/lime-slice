//! Dynamic FFI loader for `lime_raytrace_cuda.dll` with resident-VRAM scene handles.

use std::ffi::c_void;
use std::sync::{Arc, Mutex, OnceLock};

use crate::denoise::Pixel;
use crate::tree::{Shape, Way};
use crate::SceneData;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuBvhNode {
    pub lo_x: f32,
    pub lo_y: f32,
    pub lo_z: f32,
    pub hi_x: f32,
    pub hi_y: f32,
    pub hi_z: f32,
    pub first: u32,
    pub count: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuTriangle {
    pub v0x: f32, pub v0y: f32, pub v0z: f32,
    pub v1x: f32, pub v1y: f32, pub v1z: f32,
    pub v2x: f32, pub v2y: f32, pub v2z: f32,
    pub gnx: f32, pub gny: f32, pub gnz: f32,
    pub n0x: f32, pub n0y: f32, pub n0z: f32,
    pub n1x: f32, pub n1y: f32, pub n1z: f32,
    pub n2x: f32, pub n2y: f32, pub n2z: f32,
}

/// A placed part: its shape on the card, and the ways from there to the scene and back.
#[repr(C)]
pub(crate) struct GpuPart {
    nodes: *const c_void,
    tris: *const c_void,
    out: Way,
    back: Way,
    one_sided: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct GpuMaterial {
    pub base_r: f32, pub base_g: f32, pub base_b: f32,
    pub metallic: f32,
    pub roughness: f32,
    pub ior: f32,
    pub transmission: f32,
    pub clearcoat: f32,
    pub clearcoat_roughness: f32,
    pub emit_r: f32, pub emit_g: f32, pub emit_b: f32,
    pub is_bed_grid: u32,
    // A pattern: its steps, how far apart its bump is read, the part's own colour, and the way into the part's frame.
    pub first_step: u32,
    pub steps: u32,
    pub reach: f32,
    pub own_r: f32, pub own_g: f32, pub own_b: f32,
    pub frame: [f32; 12],
    pub glow: f32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuLight {
    pub px: f32, pub py: f32, pub pz: f32,
    pub cr: f32, pub cg: f32, pub cb: f32,
    pub intensity: f32,
    pub radius: f32,
    // A nonempty face range makes this a mesh light. Its intensity is its area.
    pub first: u32,
    pub count: u32,
    /// The part that glows.
    pub part: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuEmitterFace {
    /// A triangle of the lamp's shape.
    pub triangle: u32,
    pub cumulative_area: f32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuRenderParams {
    pub width: u32,
    pub height: u32,
    pub samples: u32,
    pub max_bounces: u32,
    pub engine: u32, // 0 = Cycles, 1 = EEVEE
    pub exposure: f32,
    pub env_strength: f32,
    pub ao_radius: f32,
    pub eye_x: f32, pub eye_y: f32, pub eye_z: f32,
    pub right_x: f32, pub right_y: f32, pub right_z: f32,
    pub up_x: f32, pub up_y: f32, pub up_z: f32,
    pub fwd_x: f32, pub fwd_y: f32, pub fwd_z: f32,
    pub half_w: f32,
    pub half_h: f32,
    pub lens_radius: f32,
    pub focus_dist: f32,
    pub light_tint: [f32; 3],
    pub backdrop: [f32; 3],
    /// Live: which samples these are, whether they go through the middle of the pixel, and what keeps bright specks out
    /// of the first ones (the most light after a bounce, the least roughness once it has scattered). All 0 for a still.
    pub first: u32,
    pub centred: u32,
    pub clamp_bounced: f32,
    pub blur_glossy: f32,
}

/// One frame of Live for the card's own denoiser (`cuda/live_optix.cuh`).
#[repr(C)]
pub(crate) struct LiveFrame {
    pub start: u32,
    pub moving: u32,
    pub quiet: u32,
    pub blend: f32,
    /// Out: the picture's size.
    pub width: u32,
    pub height: u32,
}

type FnAvailable = unsafe extern "C" fn() -> i32;
/// A list, as the library takes it.
#[repr(C)]
struct List<T> {
    at: *const T,
    len: u64,
}

impl<T> From<&Vec<T>> for List<T> {
    fn from(all: &Vec<T>) -> Self { Self { at: all.as_ptr(), len: all.len() as u64 } }
}

/// All of a scene but its shapes, which are on the card already.
#[repr(C)]
struct SceneLists {
    top: List<GpuBvhNode>,
    parts: List<GpuPart>,
    mats: List<GpuMaterial>,
    lights: List<GpuLight>,
    faces: List<GpuEmitterFace>,
    steps: List<f32>,
}

type FnShapeCreate = unsafe extern "C" fn(*const GpuBvhNode, u64, *const GpuTriangle, u64) -> *mut c_void;
type FnShapeDestroy = unsafe extern "C" fn(*mut c_void);
type FnSceneCreate = unsafe extern "C" fn(*const SceneLists) -> *mut c_void;
type FnSceneRender = unsafe extern "C" fn(*mut c_void, *const GpuRenderParams, *mut u8) -> i32;
type FnSceneLinear = unsafe extern "C" fn(*mut c_void, *const GpuRenderParams, *mut Pixel) -> i32;
type FnSceneLive = unsafe extern "C" fn(*mut c_void, *const GpuRenderParams, *mut LiveFrame, *mut u8, u64) -> i32;
type FnSceneGoOn = unsafe extern "C" fn(*mut c_void, *mut c_void);
type FnSceneDestroy = unsafe extern "C" fn(*mut c_void);

struct CudaApi {
    available: FnAvailable,
    shape_create: FnShapeCreate,
    shape_destroy: FnShapeDestroy,
    scene_create: FnSceneCreate,
    scene_render: FnSceneRender,
    scene_linear: FnSceneLinear,
    scene_live: FnSceneLive,
    scene_go_on: FnSceneGoOn,
    optix: FnAvailable,
    scene_destroy: FnSceneDestroy,
}

#[cfg(windows)]
mod win_dl {
    use std::ffi::{c_char, c_void, CString};
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    pub unsafe fn load() -> Option<*mut c_void> {
        // Never search the working directory or PATH, including for dependencies.
        let path = match std::env::var_os("LIME_RAYTRACE_CUDA_DLL") {
            Some(explicit) => PathBuf::from(explicit),
            None => std::env::current_exe().ok()?.with_file_name("lime_raytrace_cuda.dll"),
        };
        if !path.is_absolute() || !path.is_file() {
            return None;
        }
        let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        const LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR: u32 = 0x100;
        const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x800;
        let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
        let h = LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), flags);
        if h.is_null() { None } else { Some(h) }
    }

    pub unsafe fn sym(module: *mut c_void, name: &str) -> Option<*mut c_void> {
        let s = CString::new(name).ok()?;
        let p = GetProcAddress(module, s.as_ptr());
        if p.is_null() { None } else { Some(p) }
    }
}

fn api() -> Option<&'static CudaApi> {
    static API: OnceLock<Option<CudaApi>> = OnceLock::new();
    API.get_or_init(|| {
        #[cfg(windows)]
        unsafe {
            let module = win_dl::load()?;
            let available: FnAvailable = std::mem::transmute(win_dl::sym(module, "lime_cuda_available")?);
            let shape_create: FnShapeCreate = std::mem::transmute(win_dl::sym(module, "lime_cuda_shape_create")?);
            let shape_destroy: FnShapeDestroy = std::mem::transmute(win_dl::sym(module, "lime_cuda_shape_destroy")?);
            let scene_create: FnSceneCreate = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_create_v5")?);
            let scene_render: FnSceneRender = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_render_v3")?);
            let scene_linear: FnSceneLinear = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_linear_v2")?);
            let scene_destroy: FnSceneDestroy = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_destroy")?);
            let scene_live: FnSceneLive = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_live")?);
            let scene_go_on: FnSceneGoOn = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_go_on")?);
            let optix: FnAvailable = std::mem::transmute(win_dl::sym(module, "lime_cuda_optix")?);
            Some(CudaApi {
                available,
                shape_create,
                shape_destroy,
                scene_create,
                scene_render,
                scene_linear,
                scene_live,
                scene_go_on,
                optix,
                scene_destroy,
            })
        }
        #[cfg(not(windows))]
        {
            None
        }
    })
    .as_ref()
}

pub fn cuda_available() -> bool {
    match api() {
        Some(a) => unsafe { (a.available)() != 0 },
        None => false,
    }
}

/// Whether the card and its driver have OptiX, and the library was built for it.
pub fn optix_available() -> bool {
    static HAS: OnceLock<bool> = OnceLock::new();
    *HAS.get_or_init(|| api().is_some_and(|a| unsafe { (a.available)() != 0 && (a.optix)() != 0 }))
}

struct SceneHandle(*mut c_void);

// SAFETY: CUDA's runtime scene can move between host threads. It cannot be
// shared concurrently: each render may reallocate the scene's output buffer.
unsafe impl Send for SceneHandle {}

/// A shape in the card's memory: its nodes, then its triangles.
pub(crate) struct ShapeHandle(*mut c_void);

// SAFETY: an address on the card, which only the library reads.
unsafe impl Send for ShapeHandle {}
unsafe impl Sync for ShapeHandle {}

impl ShapeHandle {
    /// The shape on the card: put there once, however many parts and scenes show it.
    fn of(a: &CudaApi, shape: &Shape) -> Option<Arc<Self>> {
        let mut on_card = shape.on_card.lock().unwrap_or_else(|e| e.into_inner());
        on_card.upgrade().or_else(|| {
            let at = unsafe { (a.shape_create)(shape.nodes.as_ptr(), shape.nodes.len() as u64, shape.tris.as_ptr(), shape.tris.len() as u64) };
            if at.is_null() { return None; }
            let held = Arc::new(Self(at));
            *on_card = Arc::downgrade(&held);
            Some(held)
        })
    }
}

impl Drop for ShapeHandle {
    fn drop(&mut self) {
        if let Some(a) = api() {
            unsafe { (a.shape_destroy)(self.0) };
        }
    }
}

/// Keep the native handle locked through the device-to-host copy.
pub struct ResidentGpuScene {
    handle: Mutex<SceneHandle>,
    /// The scene points at them: they go after it.
    shapes: Vec<Arc<ShapeHandle>>,
}

fn rgb_buffer_fits(width: u32, height: u32, len: usize) -> bool {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(3))
        .is_some_and(|bytes| bytes > 0 && bytes <= len)
}

impl ResidentGpuScene {
    pub(crate) fn upload(scene: &SceneData) -> Option<Self> {
        let SceneData { world, mats, lights, faces, steps, .. } = scene;
        let a = api()?;
        if unsafe { (a.available)() == 0 } {
            return None;
        }
        let (mut shapes, mut parts) = (Vec::new(), Vec::with_capacity(world.parts.len()));
        for part in &world.parts {
            // A hidden part has no triangles, and the tree no place for it.
            let shape = if part.shape.nodes.is_empty() { None } else { Some(ShapeHandle::of(a, &part.shape)?) };
            let nodes: *const c_void = shape.as_ref().map_or(std::ptr::null(), |s| s.0);
            let tris = nodes.wrapping_byte_add(std::mem::size_of_val(&part.shape.nodes[..]));
            parts.push(GpuPart { nodes, tris, out: part.out, back: part.back, one_sided: part.one_sided.into() });
            shapes.extend(shape);
        }
        let lists = SceneLists { top: (&world.top).into(), parts: (&parts).into(), mats: mats.into(), lights: lights.into(), faces: faces.into(), steps: steps.into() };
        let handle = unsafe { (a.scene_create)(&lists) };
        (!handle.is_null()).then(|| Self { handle: Mutex::new(SceneHandle(handle)), shapes })
    }

    pub(crate) fn shapes(&self) -> Vec<Arc<ShapeHandle>> { self.shapes.clone() }

    pub fn render(&self, params: &GpuRenderParams, out_rgb: &mut [u8]) -> bool {
        if !rgb_buffer_fits(params.width, params.height, out_rgb.len()) {
            return false;
        }
        let Some(a) = api() else { return false };
        let Ok(handle) = self.handle.lock() else { return false };
        let rc = unsafe { (a.scene_render)(handle.0, params, out_rgb.as_mut_ptr()) };
        rc == 0
    }

    /// Linear light and the grain of each pixel, for Denoise.
    pub(crate) fn render_linear(&self, params: &GpuRenderParams) -> Option<Vec<Pixel>> {
        let mut pixels = vec![[0.0; 4]; params.width as usize * params.height as usize];
        let handle = self.handle.lock().ok()?;
        let rc = unsafe { (api()?.scene_linear)(handle.0, params, pixels.as_mut_ptr()) };
        (rc == 0).then_some(pixels)
    }

    /// Takes over Live's picture from the scene before this one.
    pub(crate) fn go_on(&self, before: &Self) {
        let (Some(a), Ok(next), Ok(before)) = (api(), self.handle.lock(), before.handle.lock()) else { return };
        unsafe { (a.scene_go_on)(next.0, before.0) };
    }

    /// One frame of Live, cleaned by OptiX: its pixels, RGBA, with its size in `frame`.
    pub(crate) fn render_live(&self, params: &GpuRenderParams, frame: &mut LiveFrame) -> Option<Vec<u8>> {
        let grown = if frame.moving != 0 { 4 } else { usize::from(frame.quiet == 0) };
        let mut rgba = vec![0; params.width as usize * params.height as usize * 4 * grown];
        let handle = self.handle.lock().ok()?;
        let rc = unsafe { (api()?.scene_live)(handle.0, params, frame, rgba.as_mut_ptr(), rgba.len() as u64) };
        if frame.quiet != 0 { rgba.clear(); }
        (rc == 0).then_some(rgba)
    }
}

impl Drop for SceneHandle {
    fn drop(&mut self) {
        if let Some(a) = api() {
            unsafe { (a.scene_destroy)(self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_render_requires_a_complete_rgb_buffer() {
        assert!(rgb_buffer_fits(3, 5, 45));
        assert!(!rgb_buffer_fits(3, 5, 44));
        assert!(!rgb_buffer_fits(0, 5, 45));
        assert!(!rgb_buffer_fits(u32::MAX, u32::MAX, usize::MAX));
    }
}
