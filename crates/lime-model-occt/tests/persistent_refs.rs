//! Saved histories that name a face or an edge by index, replayed on the linked kernel.
//!
//! Each index is the geometry it was on Open CASCADE 7.9.2: the face's centre of area and outward
//! normal, and the edge's parameter midpoint, within 1e-6 mm. A reference that moves is a bug.
//! The numbers were captured from a 7.9.2 build of `tools/occt/install.py` and are asserted here.

use serde_json::{json, Value};
use std::ffi::{CStr, CString};

const TOL_MM: f64 = 1e-6;

const HISTORIES: &[&str] = &[
    "mcp/fixtures/model-4.0.0-fillets.lime",
    "mcp/fixtures/text-stroke-boxes-5.1.lime",
];

/// Geometry measured on Open CASCADE 7.9.2 built by `tools/occt/install.py`
/// (stamp build edf28d73f8c5142c4c0618ebf835d1442e7fbd4d9821d63653546d926652dc9c)
/// on a 4-core Linux machine. Each index must match within 1e-6 mm.
const EXPECTED: &str = r#"{
  "mcp/fixtures/model-4.0.0-fillets.lime node 1": {
    "edges": [
      0,
      2,
      4,
      6
    ],
    "faces": [],
    "geometry": {
      "edges": [
        {
          "index": 0,
          "mid": [
            -30.0,
            -20.0,
            10.0
          ]
        },
        {
          "index": 2,
          "mid": [
            -30.0,
            20.0,
            10.0
          ]
        },
        {
          "index": 4,
          "mid": [
            30.0,
            -20.0,
            10.0
          ]
        },
        {
          "index": 6,
          "mid": [
            30.0,
            20.0,
            10.0
          ]
        }
      ],
      "faces": []
    },
    "kind": "fillet",
    "parent": 0
  },
  "mcp/fixtures/model-4.0.0-fillets.lime node 3": {
    "edges": [],
    "faces": [
      1
    ],
    "geometry": {
      "edges": [],
      "faces": [
        {
          "centroid": [
            -6.081819263024482e-16,
            7.622745318650024e-16,
            20.0
          ],
          "index": 1,
          "normal": [
            0.0,
            0.0,
            1.0
          ]
        }
      ]
    },
    "kind": "group",
    "parent": 1
  },
  "mcp/fixtures/model-4.0.0-fillets.lime node 5": {
    "edges": [],
    "faces": [
      14
    ],
    "geometry": {
      "edges": [],
      "faces": [
        {
          "centroid": [
            -2.775557561562892e-17,
            0.0,
            14.0
          ],
          "index": 14,
          "normal": [
            0.0,
            0.0,
            1.0
          ]
        }
      ]
    },
    "kind": "group",
    "parent": 3
  },
  "mcp/fixtures/model-4.0.0-fillets.lime node 7": {
    "edges": [
      19,
      20
    ],
    "faces": [],
    "geometry": {
      "edges": [
        {
          "index": 19,
          "mid": [
            0.0,
            -20.0,
            0.0
          ]
        },
        {
          "index": 20,
          "mid": [
            0.0,
            20.0,
            0.0
          ]
        }
      ],
      "faces": []
    },
    "kind": "chamfer",
    "parent": 6
  },
  "mcp/fixtures/model-4.0.0-fillets.lime node 8": {
    "edges": [
      2,
      15
    ],
    "faces": [],
    "geometry": {
      "edges": [
        {
          "index": 2,
          "mid": [
            -30.0,
            0.0,
            20.0
          ]
        },
        {
          "index": 15,
          "mid": [
            30.0,
            0.0,
            20.0
          ]
        }
      ],
      "faces": []
    },
    "kind": "fillet",
    "parent": 7
  },
  "mcp/fixtures/text-stroke-boxes-5.1.lime node 23": {
    "edges": [],
    "faces": [
      5
    ],
    "geometry": {
      "edges": [],
      "faces": [
        {
          "centroid": [
            -6.522560269672795e-16,
            1.1842378929335003e-16,
            10.0
          ],
          "index": 5,
          "normal": [
            0.0,
            0.0,
            1.0
          ]
        }
      ]
    },
    "kind": "group",
    "parent": 0
  },
  "mcp/fixtures/text-stroke-boxes-5.1.lime node 36": {
    "edges": [],
    "faces": [
      5
    ],
    "geometry": {
      "edges": [],
      "faces": [
        {
          "centroid": [
            30.0,
            -7.105427357601003e-16,
            5.0
          ],
          "index": 5,
          "normal": [
            1.0,
            0.0,
            -0.0
          ]
        }
      ]
    },
    "kind": "group",
    "parent": 23
  }
}
"#;

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: &Value) -> Value {
    let body = request.to_string();
    // serde_json sorts object keys, so a `timing` field would not stay first. The bridge times a
    // request only when the text starts with this prefix.
    let text = format!("{{\"timing\":true,{}", &body[1..]);
    let req = CString::new(text).unwrap();
    let answer = unsafe { lime_model_occt::lime_occt_tree(req.as_ptr()) };
    let reply = unsafe { CStr::from_ptr(answer) }
        .to_string_lossy()
        .into_owned();
    unsafe { lime_model_occt::lime_occt_string_free(answer) };
    serde_json::from_str(&reply).unwrap_or(Value::Null)
}

fn indexes(value: &Value) -> Vec<i64> {
    value
        .as_array()
        .map(|rows| rows.iter().filter_map(|row| row.as_i64()).collect())
        .unwrap_or_default()
}

/// Face and edge indexes this op names. A stored reference object is not an index and is left out.
fn named(op: &Value) -> (Vec<i64>, Vec<i64>) {
    let mut faces = indexes(op.get("faces").unwrap_or(&Value::Null));
    faces.extend(indexes(op.get("openFaces").unwrap_or(&Value::Null)));
    if let Some(index) = op.get("face").and_then(|value| value.as_i64()) {
        faces.push(index);
    }
    if let Some(index) = op.get("faceIndex").and_then(|value| value.as_i64()) {
        faces.push(index);
    }
    let mut edges = indexes(op.get("edges").unwrap_or(&Value::Null));
    if let Some(source) = op.get("source") {
        if let Some(index) = source.get("faceIndex").and_then(|value| value.as_i64()) {
            faces.push(index);
        }
        faces.extend(indexes(source.get("faces").unwrap_or(&Value::Null)));
        edges.extend(indexes(source.get("edges").unwrap_or(&Value::Null)));
    }
    faces.sort_unstable();
    faces.dedup();
    edges.sort_unstable();
    edges.dedup();
    (faces, edges)
}

fn near(got: f64, want: f64, what: &str) {
    assert!(
        (got - want).abs() <= TOL_MM,
        "{what}: {got} is not {want} within {TOL_MM} mm"
    );
}

fn near3(got: &[Value], want: &[Value], what: &str) {
    assert_eq!(got.len(), 3, "{what}");
    for axis in 0..3 {
        near(
            got[axis].as_f64().unwrap(),
            want[axis].as_f64().unwrap(),
            &format!("{what}[{axis}]"),
        );
    }
}

fn replay(path: &str, expected: &Value, capture: &mut Value) {
    let file = std::fs::read_to_string(format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR")))
        .unwrap_or_else(|err| panic!("{path}: {err}"));
    let doc: Value = serde_json::from_str(&file).unwrap();
    let tree = &doc["objects"][0]["modelTree"];
    let key = format!("refs-{}", path.rsplit('/').next().unwrap());
    let opened = call(&json!({
        "call": "open",
        "key": key,
        "chordMm": 0.5,
        "primitive": tree["rootPrimitive"],
    }));
    assert!(opened.get("error").is_none(), "{path} open: {opened}");
    for node in tree["nodes"].as_array().unwrap() {
        let Some(op) = node.get("op").filter(|op| !op.is_null()) else {
            continue;
        };
        let id = node["id"].as_i64().unwrap();
        let parent = node["parent"].as_i64().unwrap();
        let (faces, edges) = named(op);
        if !faces.is_empty() || !edges.is_empty() {
            let got = call(&json!({
                "call": "refs",
                "key": key,
                "node": parent,
                "faces": faces,
                "edges": edges,
            }));
            assert!(got.get("error").is_none(), "{path} node {id} refs: {got}");
            let label = format!("{path} node {id}");
            if expected.get(&label).is_none() {
                capture[&label] = json!({
                    "kind": op["kind"],
                    "parent": parent,
                    "faces": faces,
                    "edges": edges,
                    "geometry": { "faces": got["faces"], "edges": got["edges"] },
                });
            } else {
                let want = &expected[&label]["geometry"];
                let got_faces = got["faces"].as_array().unwrap();
                let want_faces = want["faces"].as_array().unwrap();
                let got_edges = got["edges"].as_array().unwrap();
                let want_edges = want["edges"].as_array().unwrap();
                assert_eq!(got_faces.len(), want_faces.len(), "{label} faces");
                assert_eq!(got_edges.len(), want_edges.len(), "{label} edges");
                for (got_face, want_face) in got_faces
                    .iter()
                    .zip(want_faces)
                {
                    let index = got_face["index"].as_i64().unwrap();
                    near3(
                        got_face["centroid"].as_array().unwrap(),
                        want_face["centroid"].as_array().unwrap(),
                        &format!("{label} face {index} centroid"),
                    );
                    near3(
                        got_face["normal"].as_array().unwrap(),
                        want_face["normal"].as_array().unwrap(),
                        &format!("{label} face {index} normal"),
                    );
                }
                for (got_edge, want_edge) in got_edges.iter().zip(want_edges) {
                    let index = got_edge["index"].as_i64().unwrap();
                    near3(
                        got_edge["mid"].as_array().unwrap(),
                        want_edge["mid"].as_array().unwrap(),
                        &format!("{label} edge {index} midpoint"),
                    );
                }
            }
        }
        let applied = call(&json!({
            "call": "apply",
            "key": key,
            "parent": parent,
            "node": id,
            "chordMm": 0.5,
            "mesh": false,
            "op": op,
        }));
        assert!(
            applied.get("error").is_none(),
            "{path} apply node {id}: {applied}"
        );
        println!("TIMING {path} node {id} {}", applied["kernelUs"]);
    }
    let _ = call(&json!({ "call": "close", "key": key }));
}

#[test]
fn saved_histories_keep_7_9_2_references() {
    let probe = call(&json!({ "call": "open", "key": "refs-ready", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return;
    }
    let _ = call(&json!({ "call": "close", "key": "refs-ready" }));
    let expected: Value = serde_json::from_str(EXPECTED).unwrap();
    let mut capture = json!({});
    for path in HISTORIES {
        replay(path, &expected, &mut capture);
    }
    if !capture.as_object().unwrap().is_empty() {
        println!("{}", serde_json::to_string_pretty(&capture).unwrap());
        panic!(
            "persistent-reference geometry was not pinned; the measured values are printed above"
        );
    }
}
