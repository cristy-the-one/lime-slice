//! The allocator of every program that slices: the desktop app, `lime-slice`
//! and the MCP engine. Each takes it with `use lime_alloc as _;`.
//!
//! The Windows heap slows a program down that slices again and again: after a
//! few slices the parallel stages took up to twice as long, at the same CPU
//! time, waiting on it. mimalloc keeps a warm slice as fast as a cold one.
//!
//! Clipper is C++ and allocates every vertex of every polygon with `new`,
//! which is that heap again. With every thread in line for it a boolean took
//! up to eight times as long as on its own. So on Windows `new` and `delete`
//! are mimalloc's too, for the C++ linked into the program. Other platforms
//! let one library replace them for all, and their heaps keep threads apart.
//!
//! Do not link this into a library that shares C++ objects with a DLL, such as
//! `lime-model-occt`: what one side allocates the other may free.

#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[cfg(all(windows, target_env = "msvc", target_pointer_width = "64"))]
mod cpp {
    use std::alloc::{handle_alloc_error, Layout};
    use std::ffi::c_void;

    /// `void* operator new(size_t)`. The C++ runtime's other forms, but the
    /// over-aligned ones, call this one.
    ///
    /// # Safety
    /// Only C++ calls it, and gives what it gets to `delete`.
    #[export_name = "??2@YAPEAX_K@Z"]
    unsafe extern "C" fn new(size: usize) -> *mut c_void {
        let p = unsafe { libmimalloc_sys::mi_malloc(size) };
        if p.is_null() {
            handle_alloc_error(Layout::from_size_align(size, 16).unwrap_or(Layout::new::<u128>()));
        }
        p
    }

    /// `void operator delete(void*)`, which the other forms call.
    ///
    /// # Safety
    /// `p` is from `new`, or null.
    #[export_name = "??3@YAXPEAX@Z"]
    unsafe extern "C" fn delete(p: *mut c_void) {
        unsafe { libmimalloc_sys::mi_free(p) }
    }
}

#[cfg(all(test, windows, target_env = "msvc", target_pointer_width = "64"))]
mod tests {
    use std::ffi::c_void;

    /// Clipper's own `new` comes from mimalloc. Nothing else would tell: with
    /// the Windows heap back in its place slices are the same, only slower.
    #[test]
    fn clipper_allocates_from_mimalloc() {
        extern "C" {
            fn mi_is_in_heap_region(p: *const c_void) -> bool;
        }
        unsafe {
            let p = clipper2c_sys::clipper_allocate(clipper2c_sys::clipper_paths64_size());
            assert!(mi_is_in_heap_region(p));
            clipper2c_sys::clipper_delete_paths64(clipper2c_sys::clipper_paths64(p));
        }
    }
}
