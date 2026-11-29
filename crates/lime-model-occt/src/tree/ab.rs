//! Debug-only kernel record for the Open CASCADE 7.9.2 / 8.0.2 parity proof.
//!
//! `build.rs` sets `lime_occt_test_hooks` only for a debug build, the same switch as
//! `LIME_OCCT_TEST_HOOKS`, so this module is not in a release build. When `LIME_OCCT_AB`
//! names a file, each JSON request appends one line: a hash of the request and the reply's
//! result. The hash leaves out what the two kernels write differently for one request:
//! a saved solid, a STEP file, and an STL; a `stepPath`; an allocated `node` or `last`;
//! an edge `sig`; and the kernel's own edge and face indexes. A request with none of
//! those hashes its raw bytes, so an allowlist entry keeps its hash. Otherwise it writes nothing.

use std::cell::RefCell;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;
use sha2::{Digest, Sha256};

use super::outcome::{Answer, BinObject, Failure, Part};
use super::ROOT;

thread_local! {
    static NOTED_BOUNDS: RefCell<Option<[f64; 6]>> = const { RefCell::new(None) };
}

/// The geometric box of a `meshStep` solid, which the store does not keep.
pub(super) fn note_bounds(bounds: Option<[f64; 6]>) {
    NOTED_BOUNDS.with(|slot| *slot.borrow_mut() = bounds);
}

struct Fingerprint {
    volume: f64,
    faces: i64,
    edges: i64,
}

struct Found {
    fingerprint: Option<Fingerprint>,
    triangles: Option<u64>,
    error: Option<String>,
}

impl Found {
    fn empty() -> Self {
        Self {
            fingerprint: None,
            triangles: None,
            error: None,
        }
    }

    /// The first solid, mesh, or refusal wins. A later piece does not replace it.
    fn merge(&mut self, next: Found) {
        if self.fingerprint.is_none() {
            self.fingerprint = next.fingerprint;
        }
        if self.triangles.is_none() {
            self.triangles = next.triangles;
        }
        if self.error.is_none() {
            self.error = next.error;
        }
    }
}

/// Append one line for `request` when `LIME_OCCT_AB` names a file.
pub(super) fn record(request: &str, result: &Result<Answer, Failure>) {
    let noted = NOTED_BOUNDS.with(|slot| slot.borrow_mut().take());
    let Ok(path) = std::env::var("LIME_OCCT_AB") else {
        return;
    };
    if path.is_empty() {
        return;
    }
    let line = match line_of(request, result, noted) {
        Some(line) => line,
        None => return,
    };
    let _ = append_line(Path::new(&path), &line);
}

fn line_of(
    request: &str,
    result: &Result<Answer, Failure>,
    noted: Option<[f64; 6]>,
) -> Option<String> {
    let mut found = match result {
        Err(failure) => Found {
            fingerprint: None,
            triangles: None,
            error: Some(refusal_text(failure)),
        },
        Ok(answer) => found_of_answer(answer),
    };
    if found.fingerprint.is_some() {
        found.error = None;
    }
    let value: serde_json::Value = serde_json::from_str(request).unwrap_or(serde_json::Value::Null);
    let call = value
        .get("call")
        .and_then(|item| item.as_str())
        .unwrap_or("");
    let key = value.get("key").and_then(|item| item.as_str());
    let (digest, payload, raw) = pairing(request);
    let mut row = serde_json::json!({
        "hash": digest,
        "call": call,
    });
    if let Some(raw) = raw {
        row["raw"] = serde_json::Value::String(raw);
    }
    if let Some(payload) = payload {
        row["payload"] = serde_json::Value::String(payload.to_string());
    }
    if let Some(key) = key {
        row["key"] = serde_json::Value::String(key.to_string());
    }
    if let Some(fingerprint) = found.fingerprint {
        row["kind"] = serde_json::json!("solid");
        row["faces"] = serde_json::json!(fingerprint.faces);
        row["edges"] = serde_json::json!(fingerprint.edges);
        row["volume"] = serde_json::json!(fingerprint.volume);
        let bounds = if call == "meshStep" {
            noted
        } else {
            stored_bounds(call, &value)
        };
        if let Some(bounds) = bounds {
            row["bbox"] = serde_json::json!(bounds);
        }
        if let Some(triangles) = found.triangles {
            row["triangles"] = serde_json::json!(triangles);
        }
    } else if let Some(triangles) = found.triangles {
        row["kind"] = serde_json::json!("mesh");
        row["triangles"] = serde_json::json!(triangles);
    } else if let Some(text) = found.error {
        row["kind"] = serde_json::json!("refusal");
        row["text"] = serde_json::json!(text);
    } else {
        row["kind"] = serde_json::json!("other");
    }
    Some(row.to_string())
}

fn refusal_text(failure: &Failure) -> String {
    let json = failure.json();
    serde_json::from_str::<serde_json::Value>(&json)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|item| item.as_str())
                .map(str::to_string)
        })
        .unwrap_or(json)
}

fn found_of_answer(answer: &Answer) -> Found {
    match answer {
        Answer::Plain(text) => found_of_text(text),
        Answer::Object(body) => found_of_bin(body),
        Answer::Fields { head, fields } => {
            let mut found = found_of_text(head);
            for (_, part) in fields {
                found.merge(found_of_part(part));
            }
            found
        }
        Answer::Held { body, fields, .. } => {
            let mut found = found_of_bin(body);
            for (_, part) in fields {
                found.merge(found_of_part(part));
            }
            found
        }
    }
}

fn found_of_part(part: &Part) -> Found {
    match part {
        Part::Json(text) => found_of_text(text),
        Part::Object(body, fields) => {
            let mut found = found_of_bin(body);
            for (_, part) in fields {
                found.merge(found_of_part(part));
            }
            found
        }
        Part::List(items) => {
            let mut found = Found::empty();
            for item in items.iter().flatten() {
                found.merge(found_of_part(item));
            }
            found
        }
    }
}

fn found_of_bin(body: &BinObject) -> Found {
    let mut found = found_of_text(&body.head);
    if found.triangles.is_none() {
        found.triangles = body
            .arrays
            .iter()
            .find(|(name, _)| *name == "triangles")
            .map(|(_, bytes)| (bytes.len() / 4) as u64);
    }
    found
}

fn found_of_text(text: &str) -> Found {
    let fingerprint = first_fingerprint(text);
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
        let triangles = value
            .get("triangles")
            .and_then(|item| item.as_str())
            .and_then(base64_u32_count);
        let error = if fingerprint.is_none() {
            value
                .get("error")
                .and_then(|item| item.as_str())
                .map(str::to_string)
        } else {
            None
        };
        return Found {
            fingerprint,
            triangles,
            error,
        };
    }
    Found {
        fingerprint,
        triangles: None,
        error: None,
    }
}

fn first_fingerprint(text: &str) -> Option<Fingerprint> {
    let key = "\"fingerprint\"";
    let mut rest = text;
    while let Some(at) = rest.find(key) {
        rest = &rest[at + key.len()..];
        let Some(start) = rest.find('{') else {
            continue;
        };
        if rest[..start]
            .chars()
            .any(|ch| !ch.is_whitespace() && ch != ':')
        {
            continue;
        }
        let Some(object) = take_object(&rest[start..]) else {
            continue;
        };
        if let Some(fingerprint) = parse_fingerprint(object) {
            return Some(fingerprint);
        }
    }
    None
}

fn parse_fingerprint(object: &str) -> Option<Fingerprint> {
    let value: serde_json::Value = serde_json::from_str(object).ok()?;
    Some(Fingerprint {
        volume: value.get("volumeMm3")?.as_f64()?,
        faces: value.get("faces")?.as_i64()?,
        edges: value.get("edges")?.as_i64()?,
    })
}

fn take_object(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    if bytes.first() != Some(&b'{') {
        return None;
    }
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escape = false;
    for (index, &byte) in bytes.iter().enumerate() {
        if in_string {
            if escape {
                escape = false;
            } else if byte == b'\\' {
                escape = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[..=index]);
                }
            }
            _ => {}
        }
    }
    None
}

fn base64_u32_count(text: &str) -> Option<u64> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text)
        .ok()?;
    Some((bytes.len() / 4) as u64)
}

fn stored_bounds(call: &str, value: &serde_json::Value) -> Option<[f64; 6]> {
    let key = value.get("key").and_then(|item| item.as_str())?;
    let store = super::lock();
    let doc = store.docs.get(key)?;
    if call == "probe" {
        return doc.probe.as_ref()?.built.kept.bounds();
    }
    let node = if call == "open" {
        value
            .get("current")
            .and_then(|item| item.as_u64())
            .unwrap_or(u64::from(ROOT)) as u32
    } else {
        value.get("node").and_then(|item| item.as_u64())? as u32
    };
    doc.nodes.get(&node)?.shape.as_ref()?.bounds()
}

/// The hash two kernel records pair on, what was left out of it, and the raw-byte
/// hash when that differs.
///
/// Nothing rewritten: the SHA-256 of the raw request, so an allowlist entry written
/// against that hash still matches. A saved solid, a STEP file, and an STL are the
/// writer's bytes and are left out. So is a `stepPath`. An allocated `node` or
/// `last` is not the geometry. An edge `sig` is the kernel's reading of a curve.
/// `edges` and `openFaces`, when they are the kernel's indexes, contribute their
/// count. A coordinate is taken to 1e-6 mm, the same tolerance the comparer uses.
/// A font or any other base64 stays in the hash.
fn pairing(request: &str) -> (String, Option<&'static str>, Option<String>) {
    let raw = hex(&Sha256::digest(request.as_bytes()));
    let Ok(value) = serde_json::from_str::<serde_json::Value>(request) else {
        return (raw, None, None);
    };
    let mut kinds = Vec::new();
    let mut changed = false;
    let canonical = canonicalize(&value, &mut kinds, &mut changed);
    if !changed {
        return (raw, None, None);
    }
    let payload = if kinds.is_empty() {
        None
    } else if kinds.iter().all(|kind| *kind == kinds[0]) {
        Some(kinds[0])
    } else {
        Some("mixed")
    };
    let text = serde_json::to_string(&canonical).unwrap_or_default();
    let digest = hex(&Sha256::digest(text.as_bytes()));
    let raw = if digest == raw { None } else { Some(raw) };
    (digest, payload, raw)
}

fn canonicalize(
    value: &serde_json::Value,
    kinds: &mut Vec<&'static str>,
    changed: &mut bool,
) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                if key == "stepPath" && item.is_string() {
                    out.insert(key.clone(), serde_json::Value::String("step".to_string()));
                    kinds.push("step");
                    *changed = true;
                    continue;
                }
                if key == "sig" && !item.is_null() {
                    out.insert(key.clone(), serde_json::Value::Null);
                    *changed = true;
                    continue;
                }
                if (key == "node" || key == "last") && allocated_id(item) {
                    out.insert(key.clone(), serde_json::json!(0));
                    *changed = true;
                    continue;
                }
                if key == "edges" || key == "openFaces" {
                    if let Some(count) = integer_count(item) {
                        out.insert(key.clone(), serde_json::json!(count));
                        *changed = true;
                        continue;
                    }
                }
                out.insert(key.clone(), canonicalize(item, kinds, changed));
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(items) => serde_json::Value::Array(
            items
                .iter()
                .map(|item| canonicalize(item, kinds, changed))
                .collect(),
        ),
        serde_json::Value::String(text) => match payload_kind(text) {
            Some(kind) => {
                kinds.push(kind);
                *changed = true;
                serde_json::Value::String(kind.to_string())
            }
            None => value.clone(),
        },
        serde_json::Value::Number(number) => match round_mm(number) {
            Some(rounded) => {
                *changed = true;
                rounded
            }
            None => value.clone(),
        },
        _ => value.clone(),
    }
}

/// `node` and `last` are ids the caller allocates. Zero is already canonical.
fn allocated_id(value: &serde_json::Value) -> bool {
    value
        .as_i64()
        .or_else(|| value.as_u64().and_then(|number| i64::try_from(number).ok()))
        .is_some_and(|number| number != 0)
}

/// The kernel's own indexes: the count is the same request on both versions.
fn integer_count(value: &serde_json::Value) -> Option<u64> {
    let items = value.as_array()?;
    if items.is_empty() {
        return None;
    }
    if items
        .iter()
        .all(|item| item.as_i64().is_some() || item.as_u64().is_some())
    {
        Some(items.len() as u64)
    } else {
        None
    }
}

/// A coordinate, to 1e-6 mm. An integer and a value that is already there stay as written.
fn round_mm(number: &serde_json::Number) -> Option<serde_json::Value> {
    if number.as_i64().is_some() || number.as_u64().is_some() {
        return None;
    }
    let value = number.as_f64()?;
    if !value.is_finite() {
        return None;
    }
    let rounded = (value * 1_000_000.0).round() / 1_000_000.0;
    if rounded == value {
        return None;
    }
    serde_json::Number::from_f64(rounded).map(serde_json::Value::Number)
}

fn payload_kind(text: &str) -> Option<&'static str> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .ok()?;
    if bytes.len() < 16 {
        return None;
    }
    if bytes.starts_with(b"LIMEBREP ") {
        return Some("brep");
    }
    if is_step(&bytes) {
        return Some("step");
    }
    if is_stl(&bytes) {
        return Some("mesh");
    }
    None
}

fn is_step(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    text.trim_start().starts_with("ISO-10303-21")
}

fn is_stl(bytes: &[u8]) -> bool {
    if bytes.starts_with(b"solid")
        && bytes.windows(5).any(|window| window == b"facet")
        && bytes.windows(8).any(|window| window == b"endsolid")
    {
        return true;
    }
    if bytes.len() < 84 {
        return false;
    }
    let count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]);
    count > 0 && count < 5_000_000 && bytes.len() == 84 + count as usize * 50
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xf) as usize] as char);
    }
    out
}

struct Lock {
    path: PathBuf,
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn append_line(path: &Path, line: &str) -> std::io::Result<()> {
    let held = lock_file(path);
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{line}")?;
    file.flush()?;
    drop(held);
    Ok(())
}

fn lock_file(path: &Path) -> Lock {
    let lock_path = PathBuf::from(format!("{}.lock", path.display()));
    loop {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(_file) => {
                return Lock { path: lock_path };
            }
            Err(_) => {
                let stale = std::fs::metadata(&lock_path)
                    .ok()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(10));
                if stale {
                    let _ = std::fs::remove_file(&lock_path);
                    continue;
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn request(bytes: &[u8]) -> String {
        format!(r#"{{"call":"open","dataB64":"{}"}}"#, encoded(bytes))
    }

    fn digest_of(request: &str) -> (String, Option<&'static str>) {
        let (digest, payload, _) = pairing(request);
        (digest, payload)
    }

    #[test]
    fn a_request_without_a_payload_hashes_its_raw_bytes() {
        let request = r#"{"call":"open","key":"box"}"#;
        let (digest, payload, raw) = pairing(request);
        assert_eq!(digest, hex(&Sha256::digest(request.as_bytes())));
        assert!(payload.is_none());
        assert!(raw.is_none());
    }

    #[test]
    fn a_saved_solid_is_left_out_and_the_key_is_not() {
        let left = request(b"LIMEBREP 1 7.9.2 1.0 *\nBODY");
        let right = request(b"LIMEBREP 1 8.0.2 2.5 3,1\nOTHER\nLIMEORDER 1,0\n");
        let (digest, payload) = digest_of(&left);
        assert_eq!(digest, digest_of(&right).0);
        assert_eq!(payload, Some("brep"));
        let other_key = format!(
            r#"{{"call":"open","key":"other","dataB64":"{}"}}"#,
            encoded(b"LIMEBREP 1 7.9.2 1.0 *\nBODY")
        );
        assert_ne!(digest, digest_of(&other_key).0);
    }

    #[test]
    fn step_bytes_are_left_out_and_a_different_key_is_not() {
        let data = "DATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\nENDSEC;";
        let left = request(format!("ISO-10303-21;\nHEADER;\nFILE_NAME('a','2020-01-01');\nENDSEC;\n{data}\nEND-ISO-10303-21;\n").as_bytes());
        let moved = data.replace("(0.,0.,0.)", "(1.,0.,0.)");
        let right = request(
            format!("ISO-10303-21;\r\nHEADER;\r\nFILE_NAME('b','2026-11-29');\r\nENDSEC;\r\n{moved}\r\nEND-ISO-10303-21;\r\n").as_bytes(),
        );
        let (digest, payload) = digest_of(&left);
        assert_eq!(digest, digest_of(&right).0);
        assert_eq!(payload, Some("step"));
        let other_key = format!(
            r#"{{"call":"open","key":"c","dataB64":"{}"}}"#,
            encoded(
                format!("ISO-10303-21;\nHEADER;\nENDSEC;\n{data}\nEND-ISO-10303-21;\n").as_bytes()
            )
        );
        assert_ne!(digest, digest_of(&other_key).0);
    }

    #[test]
    fn a_step_path_and_an_allocated_node_are_left_out() {
        let left = r#"{"call":"open","key":"cubes","stepPath":"/tmp/a/tree-cubes.step"}"#;
        let right = r#"{"call":"open","key":"cubes","stepPath":"/tmp/b/tree-cubes.step"}"#;
        let (digest, payload) = digest_of(left);
        assert_eq!(digest, digest_of(right).0);
        assert_eq!(payload, Some("step"));
        let apply = |node: i64| {
            format!(
                r#"{{"call":"apply","key":"b-project","node":{node},"op":{{"kind":"lettering","text":"LIME"}}}}"#
            )
        };
        assert_eq!(digest_of(&apply(3)).0, digest_of(&apply(9001)).0);
        let other = r#"{"call":"apply","key":"b-project","node":3,"op":{"kind":"lettering","text":"LIME 42"}}"#;
        assert_ne!(digest_of(&apply(3)).0, digest_of(other).0);
    }

    #[test]
    fn an_edge_signature_and_the_kernel_indexes_are_left_out() {
        let left = r#"{"call":"edit","key":"spline","op":{"edges":[{"index":1,"mid":[0.0,1.0,2.0000001],"sig":{"curve":2,"dir":[0.0,1.0,0.0]}}]}}"#;
        let right = r#"{"call":"edit","key":"spline","op":{"edges":[{"index":1,"mid":[0.0,1.0,2.0000004],"sig":{"curve":1,"dir":[1.0,0.0,0.0]}}]}}"#;
        assert_eq!(digest_of(left).0, digest_of(right).0);
        let longer = r#"{"call":"edit","key":"spline","op":{"edges":[1,4]}}"#;
        let one = r#"{"call":"edit","key":"spline","op":{"edges":[7]}}"#;
        assert_ne!(digest_of(longer).0, digest_of(one).0);
        assert_eq!(
            digest_of(longer).0,
            digest_of(r#"{"call":"edit","key":"spline","op":{"edges":[2,9]}}"#).0
        );
    }

    #[test]
    fn mesh_bytes_are_left_out_and_a_font_is_not() {
        let stl = |name: &str| -> Vec<u8> {
            format!("solid {name}\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid {name}\n").into_bytes()
        };
        let (digest, payload) = digest_of(&request(&stl("one")));
        assert_eq!(digest, digest_of(&request(&stl("two"))).0);
        assert_eq!(payload, Some("mesh"));
        let font_a = request(b"OTTOfont-bytes-aaaa");
        let font_b = request(b"OTTOfont-bytes-bbbb");
        assert_ne!(digest_of(&font_a).0, digest_of(&font_b).0);
        assert!(digest_of(&font_a).1.is_none());
    }
}
