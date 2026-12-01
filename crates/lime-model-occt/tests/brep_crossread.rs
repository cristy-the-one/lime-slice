//! A `LIMEBREP` written by one build and read by another.
//!
//! `LIME_OCCT_BREP_WRITE` saves a solid this build made, and `LIME_OCCT_BREP_READ` opens a
//! solid another build wrote. With neither variable set the test does nothing, and no CI job
//! sets them: it ran both ways between 7.9.2 and 8.0.2 only in the preview job, which O4
//! removed. What it checks is narrow: the solid is a box with one cylindrical hole (planes
//! and a cylinder, no B-spline), the reader must open it, and the face and edge counts must
//! match. The volume it compares is the one written in the `LIMEBREP` header, which a read
//! takes without integrating, so it is not evidence of geometry.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use base64::Engine;
use serde_json::{json, Value};
use std::path::Path;

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ok(request: Value) -> Value {
    let reply = call(request.clone());
    assert!(reply.get("error").is_none(), "{request} -> {reply}");
    reply
}

fn has_kernel() -> bool {
    let stats: Value = serde_json::from_str(&lime_model_occt::stats()).expect("stats");
    if stats.get("error").is_some() {
        assert!(!require(), "Open CASCADE is required: {stats}");
        return false;
    }
    true
}

/// A box with one hole: a solid whose faces are not all the same kind, so a reader that
/// drops a face or a trim cannot match the written fingerprint.
fn build(key: &str) -> Value {
    let root = json!({ "primitive": "box", "origin": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0] });
    ok(json!({ "call": "open", "key": key, "primitive": root, "chordMm": 0.2 }));
    let cut = json!({
        "kind": "boolean",
        "op": "cut",
        "primitive": "cylinder",
        "origin": [10.0, 10.0, 0.0],
        "radius": 4.0,
        "height": 20.0
    });
    let made = ok(
        json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "op": cut, "chordMm": 0.2 }),
    );
    let saved = ok(json!({ "call": "export", "key": key, "node": 1, "format": "brep" }));
    ok(json!({ "call": "close", "key": key }));
    json!({
        "bytesBase64": saved["bytesBase64"],
        "volumeMm3": made["fingerprint"]["volumeMm3"],
        "faces": made["fingerprint"]["faces"],
        "edges": made["fingerprint"]["edges"],
    })
}

fn read_back(key: &str, bytes_b64: &str) -> Value {
    let reply = ok(json!({ "call": "open", "key": key, "dataB64": bytes_b64, "chordMm": 0.2 }));
    ok(json!({ "call": "close", "key": key }));
    reply
}

#[test]
fn a_limebrep_written_on_one_open_cascade_reads_on_the_other() {
    let write = std::env::var_os("LIME_OCCT_BREP_WRITE");
    let read = std::env::var_os("LIME_OCCT_BREP_READ");
    if write.is_none() && read.is_none() {
        return;
    }
    if !has_kernel() {
        return;
    }
    if let Some(path) = write {
        let record = build("cross-write");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(record["bytesBase64"].as_str().expect("bytes"))
            .expect("base64");
        assert!(
            bytes.starts_with(b"LIMEBREP "),
            "the writer emits a LIMEBREP"
        );
        std::fs::write(&path, &bytes).expect("write brep");
        let side = Path::new(&path).with_extension("json");
        std::fs::write(&side, serde_json::to_vec_pretty(&record).unwrap()).expect("write sidecar");
        println!(
            "wrote {} bytes, volume {} mm³, {} faces, {} edges",
            bytes.len(),
            record["volumeMm3"],
            record["faces"],
            record["edges"]
        );
    }
    if let Some(path) = read {
        let bytes = std::fs::read(&path).expect("read brep");
        assert!(bytes.starts_with(b"LIMEBREP "), "the file is a LIMEBREP");
        let side = Path::new(&path).with_extension("json");
        let record: Value =
            serde_json::from_slice(&std::fs::read(&side).expect("sidecar")).expect("sidecar json");
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let reply = read_back("cross-read", &encoded);
        let got = &reply["fingerprint"];
        let volume = got["volumeMm3"].as_f64().expect("volume");
        let expected = record["volumeMm3"].as_f64().expect("expected volume");
        let tolerance = 1e-6 * expected.abs().max(1.0);
        assert!(
            (volume - expected).abs() <= tolerance,
            "volume {volume} vs written {expected}"
        );
        assert_eq!(got["faces"], record["faces"], "faces");
        assert_eq!(got["edges"], record["edges"], "edges");
        println!(
            "read volume {volume} mm³, {} faces, {} edges",
            got["faces"], got["edges"]
        );
    }
}
