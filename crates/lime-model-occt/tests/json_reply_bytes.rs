//! Pins the `lime_occt_tree` JSON text of open, apply, probe, and goto.
//!
//! The expected files are the raw replies on that OS and that Open CASCADE.
//! The mesh differs per platform, the same way `mesh_angle` keeps separate
//! Windows soup hashes, and 8.0.2 numbers triangles in a different order from
//! 7.9.2 (docs/plan-occt-8.md). Each `target_os` and each kernel has its own
//! directory. A map compare would hide a key move, so the test matches the
//! bytes. The 7.9.2 pins are the Watson recapture. The 8.0.2 pins are the
//! preview job's replies, byte for byte.

use base64::Engine;
use serde_json::Value;
use std::ffi::{CStr, CString};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

/// The four calls, in order, on one tree. Plate mesh at the coarsest chord so the pin stays the reply text.
const CALLS: &[(&str, &str)] = &[
    (
        "open",
        r#"{"call":"open","key":"json-pin","box":[10.0,8.0,6.0],"chordMm":2.0}"#,
    ),
    (
        "apply",
        r#"{"call":"apply","key":"json-pin","parent":0,"node":1,"chordMm":2.0,"op":{"kind":"fillet","edges":[0],"size":1.0}}"#,
    ),
    (
        "probe",
        r#"{"call":"probe","key":"json-pin","node":1,"preview":true,"chordMm":2.0,"op":{"kind":"hole","origin":[5.0,4.0,6.0],"axis":[0.0,0.0,-1.0],"radius":1.0,"depth":6.0,"through":true}}"#,
    ),
    (
        "goto",
        r#"{"call":"goto","key":"json-pin","node":1,"chordMm":2.0}"#,
    ),
];

fn call_tree(request: &str) -> String {
    let req = CString::new(request).unwrap();
    // SAFETY: `req` is a C string. The answer is freed with the function that goes with it.
    let answer = unsafe { lime_model_occt::lime_occt_tree(req.as_ptr()) };
    let reply = unsafe { CStr::from_ptr(answer) }
        .to_string_lossy()
        .into_owned();
    unsafe { lime_model_occt::lime_occt_string_free(answer) };
    reply
}

/// The linked kernel, as `lime_occt_stats` reports it (`7.9.2` or `8.0.2`). The workflow's
/// `OCCT_VERSION` stays `7.9.2` on the preview job; the pin follows the library that answered.
fn bridge_version() -> String {
    let stats: Value = serde_json::from_str(&lime_model_occt::stats()).unwrap_or(Value::Null);
    stats
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn pin_dir(version: &str) -> &'static str {
    if version.starts_with("8.0") {
        "8.0.2"
    } else if version.starts_with("7.9") {
        "7.9.2"
    } else {
        panic!("Open CASCADE version {version:?} has no JSON pin");
    }
}

fn pin_path(name: &str, version_dir: &str) -> String {
    let os = std::env::consts::OS;
    format!(
        "{}/tests/fixtures/json_pin/{os}/{version_dir}/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    )
}

fn pinned(name: &str, version_dir: &str) -> Result<String, String> {
    let path = pin_path(name, version_dir);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(text),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(path),
        Err(err) => panic!("pin {name} at {path}: {err}"),
    }
}

/// The whole reply, so a preview log holds the exact bytes. The comparison stays byte equality.
fn print_pin(version_dir: &str, name: &str, got: &str) {
    let os = std::env::consts::OS;
    let encoded = base64::engine::general_purpose::STANDARD.encode(got.as_bytes());
    let len = got.len();
    println!("OCCT_PIN_B64 {os} {version_dir} {name} {len} {encoded}");
}

fn keys_of(text: &str) -> String {
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    match value.as_object() {
        Some(map) => map.keys().cloned().collect::<Vec<_>>().join(","),
        None => "<not an object>".into(),
    }
}

fn nested_keys(text: &str, field: &str) -> String {
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    value
        .get(field)
        .and_then(|child| child.as_object())
        .map(|map| map.keys().cloned().collect::<Vec<_>>().join(","))
        .unwrap_or_default()
}

fn assert_bytes(name: &str, got: &str, expected: &str) {
    if got == expected {
        return;
    }
    let at = got
        .bytes()
        .zip(expected.bytes())
        .position(|(a, b)| a != b)
        .unwrap_or(got.len().min(expected.len()));
    let window = |text: &str| -> String {
        let start = at.saturating_sub(80);
        let end = (at + 80).min(text.len());
        text.get(start..end).unwrap_or("").to_string()
    };
    panic!(
        "{name}: lime_occt_tree JSON is not the pinned text\n\
         got {got_len} bytes, expected {exp_len} bytes, first difference at byte {at}\n\
         got keys: {got_keys}\n\
         expected keys: {exp_keys}\n\
         got preview keys: {got_preview}\n\
         expected preview keys: {exp_preview}\n\
         got around: {got_window}\n\
         expected around: {exp_window}",
        got_len = got.len(),
        exp_len = expected.len(),
        got_keys = keys_of(got),
        exp_keys = keys_of(expected),
        got_preview = nested_keys(got, "preview"),
        exp_preview = nested_keys(expected, "preview"),
        got_window = window(got),
        exp_window = window(expected),
    );
}

#[test]
fn open_apply_probe_and_goto_json_matches_the_pre_binary_ipc_bytes() {
    let open = call_tree(CALLS[0].1);
    if open.contains("OCCT_ROOT") {
        assert!(
            !require(),
            "LIME_REQUIRE_OCCT is set but the kernel is not linked"
        );
        return;
    }
    let version = bridge_version();
    let version_dir = pin_dir(&version);
    let mut replies = Vec::new();
    for (name, request) in CALLS {
        let got = if *name == "open" {
            open.clone()
        } else {
            call_tree(request)
        };
        assert!(
            serde_json::from_str::<Value>(&got)
                .ok()
                .is_some_and(|v| v.get("error").is_none()),
            "{name} failed: {got}"
        );
        replies.push((*name, got));
    }
    let mut mismatched = false;
    for (name, got) in &replies {
        match pinned(name, version_dir) {
            Ok(expected) if got == &expected => {}
            _ => mismatched = true,
        }
    }
    if mismatched {
        for (name, got) in &replies {
            print_pin(version_dir, name, got);
        }
    }
    for (name, got) in &replies {
        match pinned(name, version_dir) {
            Ok(expected) => assert_bytes(name, got, &expected),
            Err(path) => {
                let os = std::env::consts::OS;
                panic!(
                    "no JSON pin for {os} {version_dir} ({name}). Expected {path}. The OCCT_PIN_B64 lines above are the raw lime_occt_tree text of this run."
                );
            }
        }
    }
}
