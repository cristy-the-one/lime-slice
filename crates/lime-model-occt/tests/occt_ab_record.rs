//! The debug kernel record writes one line per JSON request when `LIME_OCCT_AB` is set.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure. A release build has no record.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn has_kernel() -> bool {
    let stats: Value = serde_json::from_str(&lime_model_occt::stats()).expect("stats");
    if stats.get("error").is_some() {
        assert!(!require(), "Open CASCADE is required: {stats}");
        return false;
    }
    true
}

#[test]
fn a_request_appends_one_line_when_the_record_is_on() {
    // A release build compiles the hook out, the same way it compiles out LIME_OCCT_TEST_HOOKS.
    if !cfg!(lime_occt_test_hooks) || !has_kernel() {
        return;
    }
    let path: PathBuf =
        std::env::temp_dir().join(format!("lime-occt-ab-{}.jsonl", std::process::id()));
    let _ = std::fs::remove_file(&path);
    // The record is process-wide. This test is the one that turns it on; it looks up its own hash.
    std::env::set_var("LIME_OCCT_AB", &path);
    let request = json!({
        "call": "open",
        "key": "ab-record",
        "primitive": { "primitive": "box", "origin": [0.0, 0.0, 0.0], "size": [10.0, 10.0, 10.0] },
        "chordMm": 0.5
    });
    let text = request.to_string();
    let reply: Value = serde_json::from_str(&lime_model_occt::tree(&text)).expect("json");
    assert!(reply.get("error").is_none(), "{reply}");
    let refused = json!({ "call": "open", "key": "ab-record-bad" });
    let refusal: Value =
        serde_json::from_str(&lime_model_occt::tree(&refused.to_string())).expect("json");
    assert!(refusal.get("error").is_some(), "{refusal}");
    std::env::remove_var("LIME_OCCT_AB");

    let file = std::fs::File::open(&path).expect("the record file");
    let lines: Vec<Value> = BufReader::new(file)
        .lines()
        .map(|line| serde_json::from_str(&line.unwrap()).expect("line"))
        .collect();
    let _ = std::fs::remove_file(&path);
    let solid = lines
        .iter()
        .find(|line| line["key"] == "ab-record")
        .expect("a line for the box");
    assert_eq!(solid["kind"], "solid");
    assert_eq!(solid["faces"], 6);
    assert_eq!(solid["edges"], 12);
    let volume = solid["volume"].as_f64().expect("volume");
    assert!((volume - 1000.0).abs() <= 1e-6 * 1000.0, "{volume}");
    let bbox = solid["bbox"].as_array().expect("bbox");
    assert_eq!(bbox.len(), 6);
    for (got, want) in bbox.iter().zip([0.0, 0.0, 0.0, 10.0, 10.0, 10.0]) {
        assert!((got.as_f64().unwrap() - want).abs() <= 1e-6, "{bbox:?}");
    }
    let refusal_line = lines
        .iter()
        .find(|line| line["key"] == "ab-record-bad")
        .expect("a line for the refusal");
    assert_eq!(refusal_line["kind"], "refusal");
    assert!(
        !refusal_line["text"].as_str().unwrap().is_empty(),
        "{refusal_line}"
    );
}
