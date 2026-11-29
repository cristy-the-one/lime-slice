//! Debug-only kernel record for the Open CASCADE 7.9.2 / 8.0.2 parity proof.
//!
//! `build.rs` sets `lime_occt_test_hooks` only for a debug build, the same switch as
//! `LIME_OCCT_TEST_HOOKS`, so this module is not in a release build. When `LIME_OCCT_AB`
//! names a file, each JSON request appends one line: a hash of the request and the reply's
//! result. A request with no embedded solid hashes its raw bytes. A saved solid's version
//! line, a STEP header and mesh bytes are not part of the hash, so the two kernels pair.
//! Otherwise it writes nothing.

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
    let (digest, payload) = pairing(request);
    let mut row = serde_json::json!({
        "hash": digest,
        "call": call,
    });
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

/// The hash two kernel records pair on, and the payload it had to look past.
///
/// No embedded solid: the SHA-256 of the raw request, so an allowlist entry written
/// against that hash still matches. A `LIMEBREP` contributes the hash of its BinTools
/// body (the version line and a trailing `LIMEORDER` line are the writer's, and they
/// name the Open CASCADE version). A STEP file contributes the hash of its `DATA`
/// section, with CRLF read as LF, so `FILE_NAME` does not split the pair. An STL is
/// the mesher's bytes and is left out. A font or any other base64 stays in the hash.
fn pairing(request: &str) -> (String, Option<&'static str>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(request) else {
        return (hex(&Sha256::digest(request.as_bytes())), None);
    };
    let mut found = Vec::new();
    collect_payloads(&value, &mut found);
    if found.is_empty() {
        return (hex(&Sha256::digest(request.as_bytes())), None);
    }
    found.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    let mut normalized = request.to_string();
    let mut kinds: Vec<&str> = Vec::new();
    for (encoded, token, kind) in &found {
        let needle = format!("\"{encoded}\"");
        let replacement = format!("\"{token}\"");
        if normalized.contains(&needle) {
            normalized = normalized.replace(&needle, &replacement);
            kinds.push(kind);
        }
    }
    let payload = if kinds.is_empty() {
        None
    } else if kinds.iter().all(|kind| *kind == kinds[0]) {
        Some(kinds[0])
    } else {
        Some("mixed")
    };
    (hex(&Sha256::digest(normalized.as_bytes())), payload)
}

fn collect_payloads(value: &serde_json::Value, found: &mut Vec<(String, String, &'static str)>) {
    match value {
        serde_json::Value::String(text) => {
            if let Some((kind, token)) = payload_token(text) {
                found.push((text.clone(), token, kind));
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                collect_payloads(item, found);
            }
        }
        serde_json::Value::Object(map) => {
            for item in map.values() {
                collect_payloads(item, found);
            }
        }
        _ => {}
    }
}

fn payload_token(text: &str) -> Option<(&'static str, String)> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .ok()?;
    if bytes.len() < 16 {
        return None;
    }
    if bytes.starts_with(b"LIMEBREP ") {
        return Some((
            "brep",
            format!("brep:{}", hex(&Sha256::digest(bintools_body(&bytes)))),
        ));
    }
    if is_step(&bytes) {
        return Some((
            "step",
            format!("step:{}", hex(&Sha256::digest(&step_data(&bytes)))),
        ));
    }
    if is_stl(&bytes) {
        return Some(("mesh", "mesh".to_string()));
    }
    None
}

/// BinTools, after the header line and without a trailing `LIMEORDER` face-order line.
fn bintools_body(data: &[u8]) -> &[u8] {
    let body = match data.iter().position(|byte| *byte == b'\n') {
        Some(end) => &data[end + 1..],
        None => data,
    };
    let marker = b"\nLIMEORDER ";
    let Some(start) = body
        .windows(marker.len())
        .rposition(|window| window == marker)
    else {
        return body;
    };
    let tail = &body[start + marker.len()..];
    let Some(line) = tail.strip_suffix(b"\n") else {
        return body;
    };
    if line.is_empty()
        || !line
            .iter()
            .all(|byte| byte.is_ascii_digit() || *byte == b',' || *byte == b'*' || *byte == b'-')
    {
        return body;
    }
    &body[..start]
}

fn is_step(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    text.trim_start().starts_with("ISO-10303-21")
}

fn step_data(bytes: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(bytes);
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let Some(start) = normalized.find("DATA;") else {
        return normalized.into_bytes();
    };
    let end = normalized[start..]
        .find("ENDSEC;")
        .map(|at| start + at + "ENDSEC;".len())
        .unwrap_or(normalized.len());
    normalized[start..end].as_bytes().to_vec()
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

    #[test]
    fn a_request_without_a_payload_hashes_its_raw_bytes() {
        let request = r#"{"call":"open","key":"box"}"#;
        let (digest, payload) = pairing(request);
        assert_eq!(digest, hex(&Sha256::digest(request.as_bytes())));
        assert!(payload.is_none());
    }

    #[test]
    fn a_limebrep_header_and_face_order_are_not_part_of_the_hash() {
        let left = request(b"LIMEBREP 1 7.9.2 1.0 *\nBODY");
        let right = request(b"LIMEBREP 1 8.0.2 2.5 3,1\nBODY\nLIMEORDER 1,0\n");
        let (digest, payload) = pairing(&left);
        assert_eq!(digest, pairing(&right).0);
        assert_eq!(payload, Some("brep"));
        let other = request(b"LIMEBREP 1 8.0.2 2.5 *\nOTHER");
        assert_ne!(digest, pairing(&other).0);
    }

    #[test]
    fn a_step_header_is_not_part_of_the_hash() {
        let data = "DATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\nENDSEC;";
        let left = request(format!("ISO-10303-21;\nHEADER;\nFILE_NAME('a','2020-01-01');\nENDSEC;\n{data}\nEND-ISO-10303-21;\n").as_bytes());
        let right = request(
            format!("ISO-10303-21;\r\nHEADER;\r\nFILE_NAME('b','2026-11-29');\r\nENDSEC;\r\n{data}\r\nEND-ISO-10303-21;\r\n").as_bytes(),
        );
        let (digest, payload) = pairing(&left);
        assert_eq!(digest, pairing(&right).0);
        assert_eq!(payload, Some("step"));
        let moved = data.replace("(0.,0.,0.)", "(1.,0.,0.)");
        let other = request(
            format!("ISO-10303-21;\nHEADER;\nENDSEC;\n{moved}\nEND-ISO-10303-21;\n").as_bytes(),
        );
        assert_ne!(digest, pairing(&other).0);
    }

    #[test]
    fn mesh_bytes_are_left_out_and_a_font_is_not() {
        let stl = |name: &str| -> Vec<u8> {
            format!("solid {name}\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid {name}\n").into_bytes()
        };
        let (digest, payload) = pairing(&request(&stl("one")));
        assert_eq!(digest, pairing(&request(&stl("two"))).0);
        assert_eq!(payload, Some("mesh"));
        let font_a = request(b"OTTOfont-bytes-aaaa");
        let font_b = request(b"OTTOfont-bytes-bbbb");
        assert_ne!(pairing(&font_a).0, pairing(&font_b).0);
        assert!(pairing(&font_a).1.is_none());
    }
}
