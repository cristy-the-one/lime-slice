//! SketchUp files read into parts (docs/plan-skp-import.md, milestone 1; the Rust tests of section 9).
//!
//! The fixtures in tests/fixtures/skp/ are written by tools/gen_skp_fixtures.mjs with OpenSKP's own writer. The guard
//! files (the doubling chain, 201 groups) are written here, in memory, with OpenSKP's Rust writer.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use lime_slice_core::{
    load_mesh, load_skp, slice_with_baseline, BlendMode, Mesh, PrinterProfile, SkpError, SkpImport,
    SkpOptions, SkpPart, StrategyId, SKP_TRIANGLE_LIMIT,
};
use openskp::{DefinitionOptions, FaceOptions, GroupOptions, InstanceOptions};

const FIXTURES: [&str; 6] = [
    "parts_classic.skp",
    "parts_vff.skp",
    "tagged_faces.skp",
    "flat_plan.skp",
    "nested.skp",
    "chair_and_table.skp",
];

fn fixture(name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/skp")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn read(name: &str, options: &SkpOptions) -> SkpImport {
    load_skp(name, &fixture(name), options).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn part<'a>(import: &'a SkpImport, name: &str) -> &'a SkpPart {
    import
        .parts
        .iter()
        .find(|p| p.name == name)
        .unwrap_or_else(|| panic!("no part {name:?} in {:?}", names(import)))
}

fn names(import: &SkpImport) -> Vec<&str> {
    import.parts.iter().map(|p| p.name.as_str()).collect()
}

fn mesh(part: &SkpPart) -> Mesh {
    assert_eq!(
        part.stl.len(),
        84 + 50 * part.triangles,
        "{}: binary STL size",
        part.name
    );
    load_mesh("part.stl", &part.stl).unwrap()
}

/// Signed volume in mm³: positive when the faces point outward.
fn volume(mesh: &Mesh) -> f64 {
    mesh.triangles
        .iter()
        .map(|[a, b, c]| {
            (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum()
}

fn area(tris: impl Iterator<Item = [[f64; 3]; 3]>) -> f64 {
    tris.map(|[a, b, c]| {
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt() / 2.0
    })
    .sum()
}

#[test]
fn parts_file_comes_in_part_by_part() {
    for file in ["parts_classic.skp", "parts_vff.skp"] {
        let import = read(file, &SkpOptions::default());
        let mut got = names(&import);
        got.sort();
        assert_eq!(
            got,
            [
                "Cube blue",
                "Cube mirrored",
                "Cube plain",
                "Open box",
                "Red box",
                "Reversed box"
            ],
            "{file}"
        );
        assert_eq!(import.parts_in_file, 6, "{file}");
        assert!(!import.joined, "{file}");
        assert_eq!(import.left_out.hidden, 1, "{file}: the hidden placement");
        assert_eq!(
            import.left_out.hidden_tags, 1,
            "{file}: the placement on a hidden tag"
        );
        assert_eq!(import.left_out.loose_lines, 1, "{file}: the loose line");
        assert_eq!(import.left_out.images, 0, "{file}");
        assert_eq!(import.materials, ["Blue", "Red"], "{file}");
        // Each part takes the colour that covers most of it; an unpainted one has none.
        let color = |name: &str| import.parts.iter().find(|p| p.name == name).unwrap().color.clone();
        assert_eq!(color("Red box").as_deref(), Some("#ff0000"), "{file}");
        assert_eq!(color("Cube blue").as_deref(), Some("#0000ff"), "{file}");
        assert_eq!(color("Cube plain"), None, "{file}");
        assert_eq!(
            import.placed_triangles, 70,
            "{file}: 5 cubes, 2 boxes and a box with no top"
        );

        // A 20 mm cube reads as 20.000 mm, placed where SketchUp placed it.
        let plain = mesh(part(&import, "Cube plain"));
        let (min, max) = plain.bounds().unwrap();
        for k in 0..3 {
            assert!(
                (max[k] - min[k] - 20.0).abs() < 1e-6,
                "{file}: cube size {min:?} {max:?}"
            );
            assert!(min[k].abs() < 1e-6, "{file}: cube at the origin {min:?}");
        }
        let blue = mesh(part(&import, "Cube blue"));
        assert!(
            (blue.bounds().unwrap().0[0] - 40.0).abs() < 1e-6,
            "{file}: placed at x = 40 mm"
        );

        for p in &import.parts {
            let open = if p.name == "Open box" { 4 } else { 0 };
            assert_eq!(p.open_edges, open, "{file}: {} open edges", p.name);
            let turned = usize::from(p.name == "Reversed box");
            assert_eq!(p.turned_faces, turned, "{file}: {} turned faces", p.name);
            assert_eq!(p.unturnable_pieces, 0, "{file}: {}", p.name);
            assert!(!p.encloses_nothing, "{file}: {} encloses a volume", p.name);
            if p.name != "Open box" {
                assert_eq!(p.triangles, 12, "{file}: {}", p.name);
                let v = volume(&mesh(p));
                assert!((v - 8000.0).abs() < 1e-3, "{file}: {} volume {v}", p.name);
            }
        }
        assert_eq!(import.turned_faces, 1, "{file}");
        // The mirrored placement keeps its faces outward without turning any.
        let mirrored = mesh(part(&import, "Cube mirrored"));
        assert!(volume(&mirrored) > 0.0);
        let (min, max) = mirrored.bounds().unwrap();
        assert!(
            (min[0] - 160.0).abs() < 1e-6 && (max[0] - 180.0).abs() < 1e-6,
            "{file}: mirrored {min:?} {max:?}"
        );
        // Back-side copies are never made, only counted: the unpainted cubes and boxes (5 x 12 triangles less the
        // box's missing top), not the blue cube and the red box, whose paint covers both sides.
        assert_eq!(import.left_out.back_sides, 46, "{file}");
    }
}

#[test]
fn hidden_tags_can_be_brought_in() {
    let import = read(
        "parts_vff.skp",
        &SkpOptions {
            hidden_tags: true,
            ..SkpOptions::default()
        },
    );
    assert_eq!(import.parts.len(), 7);
    part(&import, "Cube tagged");
    assert_eq!(import.left_out.hidden_tags, 0);
    assert_eq!(import.left_out.hidden, 1);
}

#[test]
fn faces_on_hidden_tags_are_left_out_at_every_level() {
    let import = read("tagged_faces.skp", &SkpOptions::default());
    assert_eq!(names(&import), ["tagged_faces", "Shelf"]);
    for p in &import.parts {
        assert_eq!(p.triangles, 12, "{}: the cube only", p.name);
        assert_eq!(p.open_edges, 0, "{}", p.name);
        let (_, max) = mesh(p).bounds().unwrap();
        assert!(max[2] < 20.0 + 1e-6, "{}: nothing at z = 50 mm", p.name);
    }
    assert_eq!(import.left_out.hidden_tags, 2);
}

#[test]
fn a_flat_plan_encloses_nothing() {
    let import = read("flat_plan.skp", &SkpOptions::default());
    assert_eq!(names(&import), ["Floor plan"]);
    let plan = &import.parts[0];
    assert!(plan.encloses_nothing);
    assert_eq!(plan.triangles, 8, "a rectangle with a square hole");
    assert_eq!(plan.open_edges, 8);
    let a = area(mesh(plan).triangles.into_iter());
    assert!((a - (100.0 * 60.0 - 20.0 * 20.0)).abs() < 1e-3, "area {a}");
}

#[test]
fn a_component_of_components_is_one_part() {
    let import = read("nested.skp", &SkpOptions::default());
    assert_eq!(names(&import), ["Table", "Lamp"]);
    assert_eq!(
        part(&import, "Table").triangles,
        60,
        "the top and its four legs"
    );
    assert_eq!(
        part(&import, "Lamp").triangles,
        24,
        "the shade and the leg inside it"
    );
    let table = mesh(part(&import, "Table"));
    let (min, max) = table.bounds().unwrap();
    assert!(min.iter().all(|v| v.abs() < 1e-6), "{min:?}");
    assert!(
        (max[0] - 100.0).abs() < 1e-6
            && (max[1] - 60.0).abs() < 1e-6
            && (max[2] - 45.0).abs() < 1e-6
    );

    let whole = read(
        "nested.skp",
        &SkpOptions {
            pieces: false,
            ..SkpOptions::default()
        },
    );
    assert!(whole.joined);
    assert_eq!(names(&whole), ["nested"]);
    assert_eq!(whole.parts[0].triangles, 84);
}

/// The window's screenshot file (milestone 2): a chair group of its own pieces, a table component, and a flat rug.
#[test]
fn chair_and_table_come_in_as_three_parts() {
    let import = read("chair_and_table.skp", &SkpOptions::default());
    assert_eq!(names(&import), ["Chair", "Rug", "Table"]);
    assert_eq!(import.sketchup, "{17.0.1}");
    let chair = part(&import, "Chair");
    assert_eq!(chair.triangles, 72, "seat, back and four legs");
    assert_eq!(chair.open_edges, 0);
    assert!(!chair.encloses_nothing);
    let table = part(&import, "Table");
    assert_eq!(table.triangles, 60, "the top and its four legs");
    assert_eq!(table.open_edges, 0);
    let rug = part(&import, "Rug");
    assert!(rug.encloses_nothing, "one face: Don't print");
    assert_eq!(rug.triangles, 2);
    // D5: each part where SketchUp placed it, in millimetres.
    let (min, max) = mesh(chair).bounds().unwrap();
    let want = ([27.0, 65.0, 0.0], [63.0, 101.0, 82.0]);
    for i in 0..3 {
        assert!((min[i] - want.0[i]).abs() < 1e-4 && (max[i] - want.1[i]).abs() < 1e-4, "{min:?} {max:?}");
    }
    let (min, _) = mesh(rug).bounds().unwrap();
    assert!((min[0] + 20.0).abs() < 1e-4 && (min[1] + 15.0).abs() < 1e-4, "{min:?}");
}

/// OpenSKP's Rust writer: a 20 mm square face, in inches.
fn square(z: f64) -> [[f64; 3]; 4] {
    let s = 20.0 / 25.4;
    [[0.0, 0.0, z], [s, 0.0, z], [s, s, z], [0.0, s, z]]
}

/// 22 levels of components, each placing the one below twice: 7 kB that places 2^23 triangles.
fn doubling_chain() -> Vec<u8> {
    let mut skp = openskp::create();
    let mut def = skp
        .add_component_definition("Level 0", &DefinitionOptions::default())
        .unwrap();
    def.add_face(&square(0.0), &FaceOptions::default()).unwrap();
    let mut below = def.close().unwrap();
    for level in 1..=22 {
        let mut def = skp
            .add_component_definition(&format!("Level {level}"), &DefinitionOptions::default())
            .unwrap();
        for k in 0..2 {
            let options = InstanceOptions {
                translation: [0.0, 0.0, f64::from(k)],
                ..InstanceOptions::default()
            };
            def.add_instance(below, &options).unwrap();
        }
        below = def.close().unwrap();
    }
    skp.add_instance(below, &InstanceOptions::default())
        .unwrap();
    skp.to_bytes().unwrap()
}

#[test]
fn a_nesting_bomb_is_refused_before_building() {
    let bytes = doubling_chain();
    assert!(bytes.len() < 64 * 1024, "{} bytes", bytes.len());
    let start = Instant::now();
    let refused = load_skp("chain.skp", &bytes, &SkpOptions::default());
    let ms = start.elapsed().as_secs_f64() * 1000.0;
    println!(
        "doubling chain: {} bytes, refused in {ms:.2} ms",
        bytes.len()
    );
    assert_eq!(
        refused.as_ref().unwrap_err(),
        &SkpError::TooManyTriangles {
            file: "chain.skp".into(),
            placed: 8_388_608,
            limit: SKP_TRIANGLE_LIMIT,
        }
    );
    assert_eq!(refused.as_ref().unwrap_err().code(), "too-many-triangles");
    assert_eq!(
        refused.unwrap_err().to_string(),
        "chain.skp places 8,388,608 triangles; 5,368,707 is the most. Hide tags in SketchUp, or export the parts you want to print."
    );
    assert!(ms < 100.0, "refused in {ms:.1} ms");
}

/// The job the window and the MCP share (milestone 3): `pieces` and `hiddenTags` reach the read, and a refusal over
/// the limit carries its numbers for the MCP's reply.
#[test]
fn the_job_takes_the_mcp_options_and_gives_the_refusals_numbers() {
    use base64::Engine;
    use serde_json::{json, Value};
    let run = |name: &str, bytes: &[u8], extra: Value| -> Value {
        let mut body = json!({ "filename": name, "dataB64": base64::engine::general_purpose::STANDARD.encode(bytes) });
        for (key, value) in extra.as_object().unwrap() {
            body[key] = value.clone();
        }
        let started: Value = serde_json::from_str(&lime_slice_core::skp_job_start(body.to_string())).unwrap();
        let id = started["id"].as_u64().unwrap();
        let start = Instant::now();
        loop {
            let reply: Value = serde_json::from_str(&lime_slice_core::skp_job_poll(id)).unwrap();
            if reply["state"] != "running" {
                return reply;
            }
            assert!(start.elapsed().as_secs() < 30, "the read never ended");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    };
    let parts = fixture("parts_vff.skp");
    let count = |reply: &Value| reply["import"]["parts"].as_array().map_or(0, Vec::len);
    assert_eq!(count(&run("parts_vff.skp", &parts, json!({}))), 6);
    assert_eq!(count(&run("parts_vff.skp", &parts, json!({ "hiddenTags": true }))), 7);
    let whole = run("parts_vff.skp", &parts, json!({ "pieces": false }));
    assert_eq!(count(&whole), 1, "{whole}");
    assert_eq!(whole["import"]["joined"], true);

    let bomb = run("chain.skp", &doubling_chain(), json!({}));
    assert_eq!(bomb["code"], "too-many-triangles", "{bomb}");
    assert_eq!(bomb["placed"], 8_388_608);
    assert_eq!(bomb["limit"], SKP_TRIANGLE_LIMIT);
}

#[test]
fn over_two_hundred_parts_come_in_as_one() {
    let mut skp = openskp::create();
    for k in 0..201 {
        let options = GroupOptions {
            name: Some(format!("Post {k}")),
            translation: [f64::from(k) * 2.0, 0.0, 0.0],
            ..GroupOptions::default()
        };
        let mut group = skp.add_group(&options).unwrap();
        group
            .add_face(&square(0.0), &FaceOptions::default())
            .unwrap();
        group.close().unwrap();
    }
    let bytes = skp.to_bytes().unwrap();
    let import = load_skp("posts.skp", &bytes, &SkpOptions::default()).unwrap();
    assert_eq!(import.parts_in_file, 201);
    assert!(import.joined);
    assert_eq!(names(&import), ["posts"]);
    assert_eq!(import.parts[0].triangles, 402);
}

#[test]
fn lines_alone_are_refused() {
    let mut skp = openskp::create();
    skp.add_polyline(&[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]], &Default::default())
        .unwrap();
    skp.add_polyline(&[[0.0, 1.0, 0.0], [1.0, 1.0, 0.0]], &Default::default())
        .unwrap();
    let refused = load_skp(
        "lines.skp",
        &skp.to_bytes().unwrap(),
        &SkpOptions::default(),
    )
    .unwrap_err();
    assert_eq!(refused, SkpError::NoFaces { loose_lines: 2 });
    assert_eq!(
        refused.to_string(),
        "This SketchUp file has no faces to print (it holds 2 lines)."
    );
}

#[test]
fn a_set_cancel_flag_stops_the_read() {
    let options = SkpOptions {
        cancel: Some(Arc::new(AtomicBool::new(true))),
        ..SkpOptions::default()
    };
    let refused = load_skp("nested.skp", &fixture("nested.skp"), &options).unwrap_err();
    assert_eq!(refused, SkpError::Cancelled);
}

#[test]
fn progress_names_the_parts() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    let options = SkpOptions {
        progress: Some(Arc::new(move |p| sink.lock().unwrap().push(p))),
        ..SkpOptions::default()
    };
    read("nested.skp", &options);
    let seen = seen.lock().unwrap();
    let building: Vec<_> = seen
        .iter()
        .filter_map(|p| match p {
            lime_slice_core::SkpProgress::Building { part, parts } => Some((*part, *parts)),
            _ => None,
        })
        .collect();
    assert_eq!(building, [(1, 2), (2, 2)]);
}

#[test]
fn broken_files_are_refused_without_a_panic() {
    for file in FIXTURES {
        let bytes = fixture(file);
        let truncated = &bytes[..bytes.len() / 2];
        let err = load_skp(file, truncated, &SkpOptions::default()).unwrap_err();
        assert!(
            matches!(err, SkpError::Unreadable(_)),
            "{file} truncated: {err:?}"
        );
        assert!(
            err.to_string()
                .starts_with("SketchUp file could not be read"),
            "{err}"
        );

        // Scrambled past the header: a refusal or a read, never a panic out of the call.
        let mut scrambled = bytes.clone();
        for i in (64..scrambled.len()).step_by(7) {
            scrambled[i] ^= 0x5a;
        }
        let _ = load_skp(file, &scrambled, &SkpOptions::default());
    }
    let err = load_skp(
        "x.skp",
        b"not a sketchup file at all",
        &SkpOptions::default(),
    )
    .unwrap_err();
    assert!(matches!(err, SkpError::Unreadable(_)), "{err:?}");
}

/// D3's honesty check: Lime's walk makes the same front-side triangles as OpenSKP's own scene builder, in count and
/// area, on every fixture (hidden tags brought in, since the scene builder does not apply them), and counts the back
/// copies it leaves out exactly.
#[test]
fn the_walk_matches_openskps_scene_builder() {
    for file in FIXTURES {
        let bytes = fixture(file);
        let import = load_skp(
            file,
            &bytes,
            &SkpOptions {
                hidden_tags: true,
                ..SkpOptions::default()
            },
        )
        .unwrap();
        let scene = openskp::build_scene(&bytes, &openskp::ParseOptions::default()).unwrap();
        let (mut front, mut back, mut front_area) = (0usize, 0usize, 0.0);
        for prim in &scene.glb_primitives {
            let p = |i: u32| {
                let i = i as usize * 3;
                // Metres, Y up, back to millimetres, Z up.
                [
                    f64::from(prim.positions[i]) * 1000.0,
                    -f64::from(prim.positions[i + 2]) * 1000.0,
                    f64::from(prim.positions[i + 1]) * 1000.0,
                ]
            };
            for (t, tri) in prim.indices.chunks(3).enumerate() {
                if prim.back_triangles.contains(&(t as u32)) {
                    back += 1;
                } else {
                    front += 1;
                    front_area += area(std::iter::once([p(tri[0]), p(tri[1]), p(tri[2])]));
                }
            }
        }
        let ours: usize = import.parts.iter().map(|p| p.triangles).sum();
        let our_area: f64 = import
            .parts
            .iter()
            .map(|p| area(mesh(p).triangles.into_iter()))
            .sum();
        assert_eq!(ours, front, "{file}: triangles");
        assert_eq!(
            import.placed_triangles as usize, front,
            "{file}: counted before building"
        );
        assert!(
            (our_area - front_area).abs() <= 1e-4 * front_area,
            "{file}: area {our_area} vs {front_area}"
        );
        assert_eq!(import.left_out.back_sides, back, "{file}: back copies");
    }
}

/// The reversed-face slice (D6, plan section 4): the parts file's box with one face pointing inward, sliced as
/// SketchUp drew it and as Lime turns it, against a plain cube. `cargo test skp_reversed -- --nocapture` prints the
/// numbers recorded in the plan.
#[test]
fn skp_reversed_face_slice_with_and_without_turning() {
    let import = read("parts_vff.skp", &SkpOptions::default());
    let turned = mesh(part(&import, "Reversed box"));
    // The plain cube moved onto the box, so both print at one place on the bed.
    let mut plain = mesh(part(&import, "Cube plain"));
    let at = turned.bounds().unwrap().0;
    for t in &mut plain.triangles {
        for v in t.iter_mut() {
            for k in 0..3 {
                v[k] += at[k];
            }
        }
    }
    // As drawn: the +X face's triangles wound back inward.
    let x_max = turned.bounds().unwrap().1[0];
    let mut drawn = turned.clone();
    for t in &mut drawn.triangles {
        if t.iter().all(|v| (v[0] - x_max).abs() < 1e-6) {
            t.swap(1, 2);
        }
    }
    assert!((volume(&turned) - 8000.0).abs() < 1e-3);
    assert!(
        (volume(&drawn) - 8000.0).abs() > 1.0,
        "the drawn box really has a face inward"
    );
    let blend = BlendMode::Single {
        strategy: StrategyId::Speed,
    };
    let profile = PrinterProfile::default();
    let slice = |m: &Mesh| slice_with_baseline(m, &blend, &profile, 0.2, 0.45).unwrap();
    let (s_plain, s_turned, s_drawn) = (slice(&plain), slice(&turned), slice(&drawn));
    for (label, s) in [
        ("plain cube", &s_plain),
        ("turned", &s_turned),
        ("as drawn", &s_drawn),
    ] {
        println!(
            "{label}: layers {}, extrusion moves {}, E {:.3} mm, extrusion {:.1} mm, repaired layers {}, dropped chains {}, warnings {:?}",
            s.sanity.layers,
            s.sanity.extrusion_moves,
            s.sanity.final_e,
            s.sanity.extrusion_length_mm,
            s.mesh.repaired_layers,
            s.mesh.dropped_chains,
            s.warnings
        );
    }
    assert!(
        (s_turned.sanity.final_e - s_plain.sanity.final_e).abs() < 1e-6,
        "turned prints as the plain cube"
    );
    assert_eq!(
        s_turned.sanity.extrusion_moves,
        s_plain.sanity.extrusion_moves
    );
    assert!(s_turned.warnings.is_empty() && s_turned.mesh.repaired_layers == 0);
    // As drawn, the slicer mends every layer's outline and warns: the toolpaths match, the warning is the cost.
    assert_eq!(s_drawn.mesh.repaired_layers, s_drawn.sanity.layers);
    assert!((s_drawn.sanity.final_e - s_turned.sanity.final_e).abs() < 1e-6);
}
