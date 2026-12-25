//! How much memory the machine has, in bytes. None where the system does not say.

#[cfg(windows)]
pub(crate) fn installed() -> Option<u64> {
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        length: u32,
        load: u32,
        total_phys: u64,
        rest: [u64; 6],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx { length: std::mem::size_of::<MemoryStatusEx>() as u32, ..MemoryStatusEx::default() };
    // SAFETY: `status` is laid out as a MEMORYSTATUSEX and its length field says its size, as the call requires.
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    (ok != 0).then_some(status.total_phys)
}

#[cfg(target_os = "linux")]
pub(crate) fn installed() -> Option<u64> {
    let info = std::fs::read_to_string("/proc/meminfo").ok()?;
    let line = info.lines().find(|line| line.starts_with("MemTotal:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

#[cfg(target_os = "macos")]
pub(crate) fn installed() -> Option<u64> {
    extern "C" {
        fn sysctlbyname(name: *const std::ffi::c_char, old: *mut std::ffi::c_void, old_len: *mut usize, new: *const std::ffi::c_void, new_len: usize) -> i32;
    }
    let (mut bytes, mut len) = (0_u64, std::mem::size_of::<u64>());
    // SAFETY: the name ends in a zero, `old` holds the 8 bytes `old_len` says, and nothing is set.
    let failed = unsafe { sysctlbyname(c"hw.memsize".as_ptr(), std::ptr::addr_of_mut!(bytes).cast(), &mut len, std::ptr::null(), 0) };
    (failed == 0 && bytes > 0).then_some(bytes)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub(crate) fn installed() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn this_machine_has_memory() {
        let bytes = super::installed().expect("this system says how much memory it has");
        assert!((1 << 30..1 << 50).contains(&bytes), "{bytes} bytes");
    }
}
