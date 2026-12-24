//! A part made step on step, for the tests of docs/plan-direct-edit.md.
#![allow(dead_code)]

use std::sync::atomic::{AtomicU32, Ordering};

use base64::Engine;
use serde_json::{json, Value};

pub type V3 = [f64; 3];

pub fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

pub fn words(reply: &Value, field: &str) -> Vec<[u8; 4]> {
    let text = reply[field].as_str().unwrap_or_else(|| panic!("no {field}: {reply}"));
    base64::engine::general_purpose::STANDARD.decode(text).unwrap().chunks_exact(4).map(|w| [w[0], w[1], w[2], w[3]]).collect()
}

pub fn floats(reply: &Value, field: &str) -> Vec<V3> {
    let flat: Vec<f64> = words(reply, field).into_iter().map(|w| f64::from(f32::from_le_bytes(w))).collect();
    flat.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect()
}

pub fn edges(reply: &Value) -> Vec<Vec<V3>> {
    let at = floats(reply, "edgePoints");
    let offsets: Vec<usize> = words(reply, "edgeOffsets").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    offsets.windows(2).map(|w| at[w[0]..w[1]].to_vec()).collect()
}

/// The faces all of whose drawn corners pass.
pub fn faces_where(reply: &Value, keep: impl Fn(V3) -> bool) -> Vec<usize> {
    let at = floats(reply, "positions");
    let of: Vec<usize> = words(reply, "triangles").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    let count = reply["faces"].as_array().unwrap().len();
    (0..count)
        .filter(|&face| {
            let mut any = false;
            let all = of.iter().enumerate().filter(|(_, &f)| f == face).all(|(t, _)| {
                any = true;
                (0..3).all(|k| keep(at[t * 3 + k]))
            });
            any && all
        })
        .collect()
}

pub fn is(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-3
}

/// One part, step on step.
pub struct Doc {
    pub key: String,
    pub node: u32,
    pub now: Value,
}

impl Doc {
    pub fn open(key: &str) -> Option<Self> {
        let now = call(json!({ "call": "open", "key": key, "box": [40.0, 30.0, 20.0] }));
        if now.get("error").is_some() {
            assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {now}");
            return None;
        }
        Some(Self { key: key.into(), node: 0, now })
    }

    pub fn step(&mut self, op: Value) -> &Value {
        let made = call(json!({ "call": "apply", "key": self.key, "parent": self.node, "node": self.node + 1, "op": op }));
        assert!(made.get("error").is_none(), "{}: {op}: {}", self.key, made["error"]);
        self.node += 1;
        self.now = made;
        &self.now
    }

    /// The step on a node of its own, so the part can be asked again from where it stands.
    pub fn ask(&self, op: &Value) -> Value {
        static NEXT: AtomicU32 = AtomicU32::new(1000);
        call(json!({ "call": "apply", "key": self.key, "parent": self.node, "node": NEXT.fetch_add(1, Ordering::Relaxed), "op": op }))
    }

    /// The same part written to STEP and read back, as someone else's file.
    pub fn step_copy(&self) -> Self {
        let file = call(json!({ "call": "export", "key": self.key, "node": self.node, "format": "step" }));
        let key = format!("{}-step", self.key);
        let now = call(json!({ "call": "open", "key": key, "dataB64": file["bytesBase64"], "filename": "part.step" }));
        assert!(now.get("error").is_none(), "{now}");
        Self { key, node: 0, now }
    }

    pub fn volume(&self) -> f64 {
        self.now["volumeMm3"].as_f64().unwrap()
    }

    pub fn count(&self) -> usize {
        self.now["faces"].as_array().unwrap().len()
    }
}

pub fn boolean(op: &str, primitive: Value) -> Value {
    let mut out = json!({ "kind": "boolean", "op": op, "turn": [0.0, 0.0, 0.0], "merge": true });
    for (k, v) in primitive.as_object().unwrap() {
        out[k] = v.clone();
    }
    out
}

pub fn block(op: &str, origin: V3, size: V3) -> Value {
    boolean(op, json!({ "primitive": "box", "origin": origin, "size": size }))
}

pub fn rod(op: &str, origin: V3, radius: f64, height: f64) -> Value {
    boolean(op, json!({ "primitive": "cylinder", "origin": origin, "radius": radius, "height": height }))
}

pub fn blend(kind: &str, doc: &Doc, size: f64, keep: impl Fn(&[V3]) -> bool) -> Value {
    let found: Vec<usize> = edges(&doc.now).iter().enumerate().filter(|(_, e)| keep(e)).map(|(i, _)| i).collect();
    assert!(!found.is_empty());
    json!({ "kind": kind, "edges": found, "size": size })
}
