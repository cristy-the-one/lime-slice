//! Dynamic FFI loader for `lime_raytrace_cuda.dll` with resident-VRAM scene handles.

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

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
    pub n0x: f32, pub n0y: f32, pub n0z: f32,
    pub n1x: f32, pub n1y: f32, pub n1z: f32,
    pub n2x: f32, pub n2y: f32, pub n2z: f32,
    pub gnx: f32, pub gny: f32, pub gnz: f32,
    pub mat_id: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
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
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GpuLight {
    pub px: f32, pub py: f32, pub pz: f32,
    pub cr: f32, pub cg: f32, pub cb: f32,
    pub intensity: f32,
    pub radius: f32,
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
}

type FnAvailable = unsafe extern "C" fn() -> i32;
type FnSceneCreate = unsafe extern "C" fn(
    *const GpuBvhNode, u64,
    *const GpuTriangle, u64,
    *const GpuMaterial, u64,
    *const GpuLight, u64,
) -> *mut c_void;
type FnSceneRender = unsafe extern "C" fn(*mut c_void, *const GpuRenderParams, *mut u8) -> i32;
type FnSceneDestroy = unsafe extern "C" fn(*mut c_void);

struct CudaApi {
    available: FnAvailable,
    scene_create: FnSceneCreate,
    scene_render: FnSceneRender,
    scene_destroy: FnSceneDestroy,
}

unsafe impl Send for CudaApi {}
unsafe impl Sync for CudaApi {}

#[cfg(windows)]
mod win_dl {
    use std::ffi::{c_char, c_void, CString};
    use std::path::Path;

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryA(name: *const c_char) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    pub unsafe fn load(path: &Path) -> Option<*mut c_void> {
        let s = CString::new(path.to_str()?).ok()?;
        let h = LoadLibraryA(s.as_ptr());
        if h.is_null() { None } else { Some(h) }
    }

    pub unsafe fn sym(module: *mut c_void, name: &str) -> Option<*mut c_void> {
        let s = CString::new(name).ok()?;
        let p = GetProcAddress(module, s.as_ptr());
        if p.is_null() { None } else { Some(p) }
    }
}

fn find_cuda_dll() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("LIME_RAYTRACE_CUDA_DLL") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let dll = "lime_raytrace_cuda.dll";
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd.clone());
        if let Some(p) = cwd.parent() {
            roots.push(p.to_path_buf());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(6) {
            roots.push(anc.to_path_buf());
        }
    }
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(ws) = manifest_dir.parent().and_then(|p| p.parent()) {
        roots.push(ws.to_path_buf());
    }
    for root in roots {
        let c1 = root.join("crates").join("lime-raytrace").join("target").join(dll);
        if c1.is_file() {
            return Some(c1);
        }
        let c2 = root.join("target").join("release").join(dll);
        if c2.is_file() {
            return Some(c2);
        }
        let c3 = root.join(dll);
        if c3.is_file() {
            return Some(c3);
        }
    }
    None
}

fn api() -> Option<&'static CudaApi> {
    static API: OnceLock<Option<CudaApi>> = OnceLock::new();
    API.get_or_init(|| {
        #[cfg(windows)]
        unsafe {
            let path = find_cuda_dll()?;
            let module = win_dl::load(&path)?;
            let available: FnAvailable = std::mem::transmute(win_dl::sym(module, "lime_cuda_available")?);
            let scene_create: FnSceneCreate = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_create")?);
            let scene_render: FnSceneRender = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_render")?);
            let scene_destroy: FnSceneDestroy = std::mem::transmute(win_dl::sym(module, "lime_cuda_scene_destroy")?);
            Some(CudaApi {
                available,
                scene_create,
                scene_render,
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

/// RAII wrapper around a resident RTX CUDA scene handle in GPU VRAM.
pub struct ResidentGpuScene {
    handle: *mut c_void,
}

unsafe impl Send for ResidentGpuScene {}
unsafe impl Sync for ResidentGpuScene {}

impl ResidentGpuScene {
    pub fn upload(
        nodes: &[GpuBvhNode],
        tris: &[GpuTriangle],
        mats: &[GpuMaterial],
        lights: &[GpuLight],
    ) -> Option<Self> {
        let a = api()?;
        if unsafe { (a.available)() == 0 } {
            return None;
        }
        let handle = unsafe {
            (a.scene_create)(
                nodes.as_ptr(),
                nodes.len() as u64,
                tris.as_ptr(),
                tris.len() as u64,
                mats.as_ptr(),
                mats.len() as u64,
                lights.as_ptr(),
                lights.len() as u64,
            )
        };
        if handle.is_null() {
            None
        } else {
            Some(Self { handle })
        }
    }

    pub fn render(&self, params: &GpuRenderParams, out_rgb: &mut [u8]) -> bool {
        let Some(a) = api() else { return false };
        let rc = unsafe { (a.scene_render)(self.handle, params as *const _, out_rgb.as_mut_ptr()) };
        rc == 0
    }
}

impl Drop for ResidentGpuScene {
    fn drop(&mut self) {
        if let Some(a) = api() {
            unsafe { (a.scene_destroy)(self.handle) };
        }
    }
}
