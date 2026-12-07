use std::path::PathBuf;

use lime_slice_core::{
    load_mesh, slice_configured, slice_with_baseline, Axis, BlendMode, InAir, Mesh, RigidPose,
    SliceSettings, StrategyId,
};

fn cube() -> Mesh {
    let stl = r#"solid cube
facet normal 0 0 -1
outer loop
vertex 0 0 0
vertex 20 0 0
vertex 20 20 0
endloop
endfacet
facet normal 0 0 -1
outer loop
vertex 0 0 0
vertex 20 20 0
vertex 0 20 0
endloop
endfacet
facet normal 0 0 1
outer loop
vertex 0 0 20
vertex 20 20 20
vertex 20 0 20
endloop
endfacet
facet normal 0 0 1
outer loop
vertex 0 0 20
vertex 0 20 20
vertex 20 20 20
endloop
endfacet
facet normal 0 -1 0
outer loop
vertex 0 0 0
vertex 20 0 20
vertex 20 0 0
endloop
endfacet
facet normal 0 -1 0
outer loop
vertex 0 0 0
vertex 0 0 20
vertex 20 0 20
endloop
endfacet
facet normal 0 1 0
outer loop
vertex 0 20 0
vertex 20 20 0
vertex 20 20 20
endloop
endfacet
facet normal 0 1 0
outer loop
vertex 0 20 0
vertex 20 20 20
vertex 0 20 20
endloop
endfacet
facet normal -1 0 0
outer loop
vertex 0 0 0
vertex 0 20 0
vertex 0 20 20
endloop
endfacet
facet normal -1 0 0
outer loop
vertex 0 0 0
vertex 0 20 20
vertex 0 0 20
endloop
endfacet
facet normal 1 0 0
outer loop
vertex 20 0 0
vertex 20 20 20
vertex 20 20 0
endloop
endfacet
facet normal 1 0 0
outer loop
vertex 20 0 0
vertex 20 0 20
vertex 20 20 20
endloop
endfacet
endsolid cube
"#;
    lime_slice_core::load_mesh("cube.stl", stl.as_bytes()).unwrap()
}

fn profile() -> lime_slice_core::PrinterProfile {
    lime_slice_core::PrinterProfile::default()
}

#[test]
fn speed_and_toughness_differ_and_gcode_is_printable() {
    let mesh = cube();
    let speed = slice_with_baseline(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        0.2,
        0.45,
    )
    .unwrap();
    let tough = slice_with_baseline(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Toughness,
        },
        &profile(),
        0.2,
        0.45,
    )
    .unwrap();
    assert_eq!(speed.mesh.triangles, 12);
    assert_eq!(speed.mesh.repaired_layers, 0);
    assert_eq!(speed.mesh.dropped_chains, 0);
    assert!(speed.warnings.is_empty());
    let clean = serde_json::to_value(&speed).unwrap();
    assert!(clean.get("warnings").is_none(), "a clean mesh must omit warnings");
    assert!(clean.get("gcode").is_some());
    assert_eq!(speed.sanity.layers, 100, "20 mm / 0.2 mm");
    assert!(speed.sanity.ok, "{:?}", speed.sanity.notes);
    assert!(tough.sanity.ok, "{:?}", tough.sanity.notes);
    assert!(speed.gcode.contains("M104 S200"));
    assert!(speed.gcode.contains("M140 S60"));
    assert!(speed.gcode.contains(";LAYER:0"));
    assert!(speed.gcode.contains(";LAYER:99"));
    assert!(speed.sanity.final_e > 10.0);
    assert!(speed.sanity.extrusion_moves > 100);

    let mid_t = tough
        .layers
        .iter()
        .filter(|l| (15..80).contains(&l.index))
        .max_by_key(|l| l.paths.iter().filter(|p| is_infill(&p.kind)).count())
        .unwrap();
    let mid = speed
        .layers
        .iter()
        .find(|l| l.index == mid_t.index)
        .unwrap();
    assert!(mid.speed_walls > 0);
    assert_eq!(mid.toughness_walls, 0);
    assert!(
        mid_t.toughness_walls > mid.speed_walls,
        "toughness walls {} vs speed walls {}",
        mid_t.toughness_walls,
        mid.speed_walls
    );
    let speed_infill = mid.paths.iter().filter(|p| is_infill(&p.kind)).count();
    let tough_infill = mid_t.paths.iter().filter(|p| is_infill(&p.kind)).count();
    assert!(
        tough_infill > speed_infill,
        "tough infill paths {tough_infill} vs speed {speed_infill}"
    );
}

#[test]
fn region_blend_mixes_both_strategies_on_one_layer() {
    let mesh = cube();
    let blended = slice_with_baseline(
        &mesh,
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: 10.0,
        },
        &profile(),
        0.2,
        0.45,
    )
    .unwrap();
    assert!(blended.sanity.ok, "{:?}", blended.sanity.notes);
    let mid = blended.layers.iter().find(|l| l.index == 40).unwrap();
    assert!(mid.speed_walls > 0, "missing speed walls");
    assert!(
        mid.toughness_walls > mid.speed_walls,
        "missing extra toughness walls"
    );
    assert!(blended.gcode.contains("M204 S"));
}

#[test]
fn layer_blend_changes_strategy_with_height() {
    let mesh = cube();
    let blended = slice_with_baseline(
        &mesh,
        &BlendMode::ByLayer {
            bottom_mm: 4.0,
            transition_mm: 0.0,
        },
        &profile(),
        0.2,
        0.45,
    )
    .unwrap();
    assert!(blended.sanity.ok, "{:?}", blended.sanity.notes);
    let bottom = blended
        .layers
        .iter()
        .find(|l| (l.z - 2.0).abs() < 1e-6)
        .unwrap();
    let top = blended
        .layers
        .iter()
        .find(|l| (l.z - 16.0).abs() < 1e-6)
        .unwrap();
    assert!(bottom.toughness_walls > top.speed_walls);
    assert!(bottom.note.contains("toughness"));
    assert!(top.note.contains("speed"));
}

#[test]
fn blend_json_matches_the_ui() {
    let mode: BlendMode =
        serde_json::from_str(r#"{"mode":"byRegion","axis":"x","atMm":10}"#).unwrap();
    assert!(matches!(
        mode,
        BlendMode::ByRegion {
            axis: Axis::X,
            at_mm
        } if (at_mm - 10.0).abs() < 1e-6
    ));
    let layer: BlendMode =
        serde_json::from_str(r#"{"mode":"byLayer","bottomMm":4,"transitionMm":6}"#).unwrap();
    assert!(matches!(layer, BlendMode::ByLayer { .. }));
}

#[test]
fn sample_meshes_slice() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples");
    for name in [
        "calibration_cube_20mm.stl",
        "calibration_cube_20mm.3mf",
        "lime_hull.stl",
    ] {
        let bytes = std::fs::read(root.join(name)).unwrap();
        let mesh = load_mesh(name, &bytes).unwrap();
        assert!(mesh.triangle_count() > 0, "{name}");
        let (min, max) = mesh.bounds().unwrap();
        let response = slice_with_baseline(
            &mesh,
            &BlendMode::Single {
                strategy: StrategyId::Speed,
            },
            &profile(),
            0.28,
            0.45,
        )
        .unwrap();
        assert!(response.sanity.ok, "{name}: {:?}", response.sanity.notes);
        assert!(response.sanity.layers > 10);
        assert!(max[2] - min[2] > 10.0);
    }
}

fn add_box(tris: &mut Vec<[[f64; 3]; 3]>, x0: f64, y0: f64, z0: f64, x1: f64, y1: f64, z1: f64) {
    let v = [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
    ];
    let faces = [
        (0, 2, 1),
        (0, 3, 2),
        (4, 5, 6),
        (4, 6, 7),
        (0, 1, 5),
        (0, 5, 4),
        (3, 7, 6),
        (3, 6, 2),
        (0, 4, 7),
        (0, 7, 3),
        (1, 2, 6),
        (1, 6, 5),
    ];
    for (i, j, k) in faces {
        tris.push([v[i], v[j], v[k]]);
    }
}

fn ledge() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 24.0, 24.0, 12.0);
    add_box(&mut tris, 24.0, 4.0, 12.0, 48.0, 20.0, 16.0);
    Mesh { triangles: tris }
}

fn ramp() -> Mesh {
    let v = [
        [0.0, 0.0, 0.0],
        [40.0, 0.0, 0.0],
        [40.0, 16.0, 0.0],
        [0.0, 16.0, 0.0],
        [0.0, 0.0, 8.0],
        [0.0, 16.0, 8.0],
        [40.0, 0.0, 20.0],
        [40.0, 16.0, 20.0],
    ];
    let faces = [
        (0, 2, 1),
        (0, 3, 2),
        (0, 1, 6),
        (0, 6, 4),
        (3, 5, 7),
        (3, 7, 2),
        (1, 2, 7),
        (1, 7, 6),
        (0, 4, 5),
        (0, 5, 3),
        (4, 6, 7),
        (4, 7, 5),
    ];
    Mesh {
        triangles: faces
            .into_iter()
            .map(|(i, j, k)| [v[i], v[j], v[k]])
            .collect(),
    }
}

fn is_wall(kind: &str) -> bool {
    matches!(kind, "wall" | "outer" | "inner")
}

fn is_infill(kind: &str) -> bool {
    matches!(kind, "infill" | "sparse" | "solid" | "top")
}

fn has_type(gcode: &str, kind: &str) -> bool {
    let marker = format!("TYPE:{kind}");
    gcode
        .lines()
        .any(|line| line.trim().trim_start_matches(';').trim() == marker)
}

fn settings(adaptive: bool, supports: bool) -> SliceSettings {
    SliceSettings {
        adaptive,
        supports,
        ..SliceSettings::default()
    }
}

#[test]
fn adaptive_layers_thin_the_slope_and_keep_layer_markers() {
    let mesh = ramp();
    let fixed = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &settings(false, false),
    )
    .unwrap();
    let adaptive = slice_configured(
        &mesh,
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: 20.0,
        },
        &profile(),
        &settings(true, false),
    )
    .unwrap();
    assert!(fixed.sanity.ok, "{:?}", fixed.sanity.notes);
    assert!(adaptive.sanity.ok, "{:?}", adaptive.sanity.notes);
    assert!(
        fixed.sanity.layers >= 90,
        "fixed layers {}",
        fixed.sanity.layers
    );
    let heights: Vec<f64> = adaptive.layers.iter().map(|l| l.height).collect();
    let thin = heights.iter().copied().fold(f64::MAX, f64::min);
    let thick = heights.iter().copied().fold(0.0_f64, f64::max);
    assert!(
        thin < 0.12,
        "expected thinner layers on the slope, min {thin}"
    );
    assert!(
        thick > 0.16,
        "expected thicker layers on the vertical base, max {thick}"
    );
    assert!(
        adaptive.sanity.layers > fixed.sanity.layers,
        "adaptive {} vs fixed {}",
        adaptive.sanity.layers,
        fixed.sanity.layers
    );
    assert!(adaptive.gcode.contains(";LAYER:0"));
    assert!(adaptive.gcode.contains("H:0.08") || adaptive.gcode.contains("H:0.080"));
    let mid = adaptive
        .layers
        .iter()
        .find(|l| l.z > 4.0 && l.z < 7.0)
        .unwrap();
    assert!(mid.speed_walls > 0 && mid.toughness_walls > 0);
    let top = adaptive.layers.iter().rev().find(|l| l.z > 12.0).unwrap();
    assert!(top.height < mid.height);
}

#[test]
fn supports_fill_the_ledge_and_stay_off_when_disabled() {
    let mesh = ledge();
    let bare = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &settings(false, false),
    )
    .unwrap();
    let held = slice_configured(
        &mesh,
        &BlendMode::Weight { toughness: 0.7 },
        &profile(),
        &settings(false, true),
    )
    .unwrap();
    assert!(bare.sanity.ok, "{:?}", bare.sanity.notes);
    assert!(held.sanity.ok, "{:?}", held.sanity.notes);
    let bare_support: usize = bare.layers.iter().map(|l| l.support_paths as usize).sum();
    assert_eq!(bare_support, 0, "supports off prints no support");
    assert_eq!(
        bare.in_air,
        Some(InAir {
            islands: 0,
            overhangs: 1
        }),
        "the shelf prints in the air"
    );
    assert_eq!(held.in_air, None);
    let support_layers: Vec<_> = held.layers.iter().filter(|l| l.support_paths > 0).collect();
    assert!(
        !support_layers.is_empty(),
        "expected support under the shelf"
    );
    assert!(
        support_layers.iter().all(|l| l.z < 12.05),
        "support should stop below the shelf"
    );
    let under = support_layers.iter().any(|l| {
        l.paths.iter().any(|p| {
            (p.kind == "support" || p.kind == "support-interface")
                && p.pts.iter().any(|pt| pt[0] > 26.0 && pt[0] < 47.0)
        })
    });
    assert!(under, "support toolpaths should sit under the overhang");
    assert!(has_type(&held.gcode, "SUPPORT"));
    assert!(has_type(&held.gcode, "SUPPORT-INTERFACE"));
    assert!(has_type(&held.gcode, "WALL") || has_type(&held.gcode, "OUTER"));
    assert!(
        has_type(&held.gcode, "INFILL")
            || has_type(&held.gcode, "SPARSE")
            || has_type(&held.gcode, "SOLID")
            || has_type(&held.gcode, "TOP")
    );
    assert!(!has_type(&bare.gcode, "SUPPORT"));
    let shelf = held
        .layers
        .iter()
        .find(|l| (l.z - 14.0).abs() < 0.05)
        .unwrap();
    assert!(shelf.support_paths == 0);
    assert!(shelf.paths.iter().any(|p| is_wall(&p.kind)));
}

fn classic() -> SliceSettings {
    SliceSettings {
        classic: true,
        ..SliceSettings::default()
    }
}

fn thin_fin() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 18.0, 18.0, 3.0);
    add_box(&mut tris, 8.0, 2.0, 3.0, 8.7, 16.0, 12.0);
    Mesh { triangles: tris }
}

fn bridge_span() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 8.0, 16.0, 8.0);
    add_box(&mut tris, 22.0, 0.0, 0.0, 30.0, 16.0, 8.0);
    add_box(&mut tris, 0.0, 4.0, 8.0, 30.0, 12.0, 10.0);
    Mesh { triangles: tris }
}

fn cylinder(radius: f64, height: f64, n: usize) -> Mesh {
    let mut tris = Vec::new();
    let mut ring = Vec::with_capacity(n);
    for i in 0..n {
        let t = std::f64::consts::TAU * i as f64 / n as f64;
        ring.push([radius * t.cos(), radius * t.sin(), 0.0]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        let a = ring[i];
        let b = ring[j];
        let c = [b[0], b[1], height];
        let d = [a[0], a[1], height];
        tris.push([a, b, c]);
        tris.push([a, c, d]);
        tris.push([[0.0, 0.0, 0.0], b, a]);
        tris.push([[0.0, 0.0, height], d, c]);
    }
    Mesh { triangles: tris }
}

#[test]
fn lightning_saves_filament_without_dropping_toughness() {
    let mesh = cube();
    let speed = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    let speed_old = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &classic(),
    )
    .unwrap();
    let tough = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Toughness,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    let tough_old = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Toughness,
        },
        &profile(),
        &classic(),
    )
    .unwrap();
    assert!(speed.sanity.ok && tough.sanity.ok);
    // Lightning holds the roof with branches that reach the walls, a cone
    // about 11 mm deep under the cube's top, and still saves a fifth.
    assert!(
        speed.estimate.filament_mm < speed_old.estimate.filament_mm * 0.8,
        "lightning filament {} vs classic {}",
        speed.estimate.filament_mm,
        speed_old.estimate.filament_mm
    );
    assert!(speed.gcode.contains("lightning"));
    assert!(!speed.gcode.contains("gyroid3d"));
    assert!(tough.gcode.contains("gyroid3d"));
    assert!(
        tough.score.toughness >= tough_old.score.toughness * 0.90,
        "toughness {} vs classic {}",
        tough.score.toughness,
        tough_old.score.toughness
    );
    assert!(tough.score.toughness > speed.score.toughness * 2.0);
    assert!(speed.estimate.seconds > 1.0 && speed.estimate.filament_g > 0.1);
    assert!(speed.score.efficiency > speed_old.score.efficiency);
}

/// The classic planner tours nothing, so its 2D gyroid waves are ordered as
/// they are planned. Before that each row started back at the left edge: the
/// cube travelled about 7x the toured 2D gyroid (25.6 m vs 3.6 m), now under 2x.
#[test]
fn classic_gyroid_travels_near_the_toured_one() {
    let mesh = cube();
    let tough = BlendMode::Single {
        strategy: StrategyId::Toughness,
    };
    let toured = slice_configured(
        &mesh,
        &tough,
        &profile(),
        &SliceSettings {
            gyroid_3d: lime_slice_core::Gyroid3d::Off,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let old = slice_configured(&mesh, &tough, &profile(), &classic()).unwrap();
    assert!(old.sanity.ok);
    assert!(
        old.sanity.travel_length_mm < toured.sanity.travel_length_mm * 3.0,
        "classic travel {:.0} mm vs toured {:.0} mm",
        old.sanity.travel_length_mm,
        toured.sanity.travel_length_mm
    );
    // Same beads, only the hops between them moved.
    let ratio = old.estimate.filament_mm / toured.estimate.filament_mm;
    assert!((ratio - 1.0).abs() < 0.01, "filament ratio {ratio}");
}

#[test]
fn thin_wall_uses_a_variable_bead() {
    let mesh = thin_fin();
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let bead = response
        .layers
        .iter()
        .flat_map(|l| l.paths.iter())
        .any(|p| {
            (p.kind == "thin-wall" || is_wall(&p.kind) || p.kind == "gap-fill")
                && p.width > 0.2
                && (p.width - 0.45).abs() > 0.04
        });
    assert!(bead, "expected a variable-width bead on the 0.7 mm fin");
    assert!(
        has_type(&response.gcode, "THIN-WALL")
            || has_type(&response.gcode, "WALL")
            || has_type(&response.gcode, "OUTER")
    );
}

#[test]
fn bridge_and_overhang_slow_the_span() {
    let mesh = bridge_span();
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let bridges: Vec<_> = response
        .layers
        .iter()
        .flat_map(|l| l.paths.iter())
        .filter(|p| p.kind == "bridge")
        .collect();
    assert!(!bridges.is_empty(), "expected a bridge across the span");
    assert!(bridges.iter().all(|p| p.speed <= 40.0));
    assert!(has_type(&response.gcode, "BRIDGE"));
    let off = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &SliceSettings {
            overhang_control: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(!has_type(&off.gcode, "BRIDGE"));
}

#[test]
fn arcs_fit_a_cylinder_and_classic_stays_linear() {
    let mesh = cylinder(12.0, 4.0, 48);
    let fitted = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    let linear = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &classic(),
    )
    .unwrap();
    assert!(fitted.sanity.ok, "{:?}", fitted.sanity.notes);
    assert!(linear.sanity.ok, "{:?}", linear.sanity.notes);
    assert!(fitted.estimate.arc_moves > 0, "expected G2/G3");
    assert!(fitted.gcode.contains("G2 ") || fitted.gcode.contains("G3 "));
    assert_eq!(linear.estimate.arc_moves, 0);
    assert!(fitted.gcode.contains("G1 "));
    assert!(fitted.estimate.filament_g > 0.0);
}

#[test]
fn volumetric_flow_caps_extrusion_feed() {
    let mesh = cube();
    let mut printer = profile();
    printer.max_volumetric_mm3_s = 1.5;
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &printer,
        &SliceSettings::default(),
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let mut over = 0u32;
    for line in response.gcode.lines() {
        if !line.starts_with("G1 ") || !line.contains(" E") {
            continue;
        }
        let Some(f) = line
            .split_whitespace()
            .find_map(|tok| tok.strip_prefix('F'))
        else {
            continue;
        };
        let f: f64 = f.parse().unwrap();
        // Narrow variable beads may run faster than a 0.45 mm bead. 140 mm/s is F8400.
        if f > 2800.0 {
            over += 1;
        }
    }
    assert_eq!(over, 0, "extrusion feed exceeded the volumetric cap");
}

fn speed_mode() -> BlendMode {
    BlendMode::Single {
        strategy: StrategyId::Speed,
    }
}

#[test]
fn feature_speeds_keep_outer_slower_than_sparse() {
    let mesh = cube();
    let response =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let outer = feed_after(&response.gcode, "OUTER");
    let sparse = feed_after(&response.gcode, "SPARSE");
    assert!(outer > 0.0 && sparse > 0.0, "outer {outer} sparse {sparse}");
    assert!(
        outer < sparse,
        "outer feed {outer} should be below sparse {sparse}"
    );
    let off = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            feature_speeds: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(has_type(&off.gcode, "WALL"));
    assert!(!has_type(&off.gcode, "OUTER"));
}

fn feed_after(gcode: &str, kind: &str) -> f64 {
    let marker = format!("TYPE:{kind}");
    let mut armed = false;
    for line in gcode.lines() {
        if line.contains(&marker) {
            armed = true;
            continue;
        }
        if armed && line.starts_with("G1 ") && line.contains(" E") {
            if let Some(f) = line.split_whitespace().find_map(|t| t.strip_prefix('F')) {
                return f.parse().unwrap_or(0.0);
            }
        }
    }
    0.0
}

#[test]
fn infill_combine_thins_sparse_layers_and_classic_disables_it() {
    let mesh = cube();
    // 0.1 mm still fits three layers under the 0.75 × nozzle cap.
    let on = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            layer_height: 0.1,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let off = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            layer_height: 0.1,
            infill_combine: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let old = slice_configured(&mesh, &speed_mode(), &profile(), &classic()).unwrap();
    assert!(on.sanity.ok && off.sanity.ok, "{:?}", on.sanity.notes);
    let on_n = on.gcode.matches("TYPE:SPARSE").count() + on.gcode.matches("TYPE:TOP").count();
    let off_n = off.gcode.matches("TYPE:SPARSE").count() + off.gcode.matches("TYPE:TOP").count();
    assert!(on_n < off_n, "combined infill lines {on_n} vs {off_n}");
    let rel = (on.estimate.filament_g - off.estimate.filament_g).abs() / off.estimate.filament_g;
    assert!(rel < 0.2, "filament drifted {rel}");
    assert!(on.estimate.seconds < off.estimate.seconds * 1.05);
    assert!(!old.gcode.contains("TYPE:SPARSE"));
    assert!(old.gcode.contains("TYPE:INFILL"));
}

#[test]
fn tree_supports_use_less_filament_than_grid_and_keep_an_interface() {
    let mesh = ledge();
    let grid = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Grid,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let tree = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Tree,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(grid.sanity.ok, "{:?}", grid.sanity.notes);
    assert!(tree.sanity.ok, "{:?}", tree.sanity.notes);
    assert!(has_type(&tree.gcode, "SUPPORT"));
    assert!(has_type(&tree.gcode, "SUPPORT-INTERFACE"));
    // Solid top skins add the same grams to both styles, so the ratio is
    // closer than the raw tree-vs-grid gap. Trees still use less.
    assert!(
        tree.estimate.filament_g < grid.estimate.filament_g * 0.90,
        "tree {:.3} g vs grid {:.3} g",
        tree.estimate.filament_g,
        grid.estimate.filament_g
    );
    let thick = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Tree,
            support_height_mult: 2.0,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(thick.sanity.ok, "{:?}", thick.sanity.notes);
    assert!(thick.estimate.seconds <= tree.estimate.seconds * 1.02);
    assert!(
        organic_branch_spread(&tree) > 1.4,
        "organic radii should taper, spread {}",
        organic_branch_spread(&tree)
    );
    assert!(
        support_count_near(&tree, 10.0) > support_count_near(&tree, 1.5),
        "branches should merge toward the bed"
    );
}

fn organic_branch_spread(response: &lime_slice_core::SliceResponse) -> f64 {
    let mut min_r = f64::MAX;
    let mut max_r = 0.0_f64;
    for layer in &response.layers {
        for path in &layer.paths {
            if path.kind != "support" || path.pts.len() < 4 {
                continue;
            }
            let r = loop_radius(&path.pts);
            min_r = min_r.min(r);
            max_r = max_r.max(r);
        }
    }
    if min_r == f64::MAX {
        0.0
    } else {
        max_r - min_r
    }
}

fn loop_radius(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len() as f64;
    let c = [
        pts.iter().map(|p| p[0]).sum::<f64>() / n,
        pts.iter().map(|p| p[1]).sum::<f64>() / n,
    ];
    pts.iter()
        .map(|p| {
            let dx = p[0] - c[0];
            let dy = p[1] - c[1];
            dx.hypot(dy)
        })
        .fold(0.0, f64::max)
}

/// Trunks near `z`. Concentric walls of one trunk share a centre, so a thick
/// trunk counts once. The merge check wants trunks, not perimeter loops.
fn support_count_near(response: &lime_slice_core::SliceResponse, z: f64) -> usize {
    response
        .layers
        .iter()
        .filter(|layer| (layer.z - z).abs() < 0.35)
        .map(trunk_count)
        .max()
        .unwrap_or(0)
}

fn trunk_count(layer: &lime_slice_core::PreviewLayer) -> usize {
    let cents: Vec<[f64; 2]> = layer
        .paths
        .iter()
        .filter(|p| p.kind == "support")
        .map(|p| path_centroid(&p.pts))
        .collect();
    let mut used = vec![false; cents.len()];
    let mut n = 0;
    for i in 0..cents.len() {
        if used[i] {
            continue;
        }
        n += 1;
        used[i] = true;
        for j in (i + 1)..cents.len() {
            let d = (cents[i][0] - cents[j][0]).hypot(cents[i][1] - cents[j][1]);
            if d < 1.8 {
                used[j] = true;
            }
        }
    }
    n
}

#[test]
fn vertical_walls_do_not_grow_supports() {
    let mesh = cube();
    let sliced = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Tree,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(sliced.sanity.ok, "{:?}", sliced.sanity.notes);
    assert!(!has_type(&sliced.gcode, "SUPPORT"));
}

#[test]
fn organic_trees_branch_around_and_land_on_the_mesh() {
    let mesh = ear_on_head();
    let tree = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Tree,
            branch_angle: 45.0,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let grid = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Grid,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(tree.sanity.ok, "{:?}", tree.sanity.notes);
    assert!(grid.sanity.ok, "{:?}", grid.sanity.notes);
    assert!(has_type(&tree.gcode, "SUPPORT"));
    assert!(has_type(&tree.gcode, "SUPPORT-INTERFACE"));
    assert!(
        tree.estimate.filament_g < grid.estimate.filament_g,
        "tree {:.3} g vs grid {:.3} g",
        tree.estimate.filament_g,
        grid.estimate.filament_g
    );
    let mut tip = false;
    let mut foot = false;
    let mut bed = false;
    let mut inside = 0;
    for layer in &tree.layers {
        for path in &layer.paths {
            if path.kind != "support" && path.kind != "support-interface" {
                continue;
            }
            let c = path_centroid(&path.pts);
            if path.kind == "support" && layer.z > 26.0 && c[1] > 24.0 {
                tip = true;
            }
            if path.kind == "support"
                && (14.5..20.0).contains(&layer.z)
                && (4.0..22.0).contains(&c[0])
                && (2.0..20.0).contains(&c[1])
            {
                foot = true;
            }
            if path.kind == "support" && layer.z < 1.2 {
                bed = true;
            }
            if layer.z < 15.5
                && (0.6..27.4).contains(&c[0])
                && (0.6..19.4).contains(&c[1])
                && path.kind == "support"
            {
                inside += 1;
            }
        }
    }
    assert!(tip, "expected a tip under the ear overhang");
    assert!(foot, "expected a branch foot on the head");
    assert!(bed, "expected a trunk that reaches the bed");
    assert!(inside < 4, "branches entered the body {inside} times");
}

fn path_centroid(pts: &[[f64; 2]]) -> [f64; 2] {
    let n = pts.len().max(1) as f64;
    [
        pts.iter().map(|p| p[0]).sum::<f64>() / n,
        pts.iter().map(|p| p[1]).sum::<f64>() / n,
    ]
}

fn ear_on_head() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 28.0, 20.0, 16.0);
    add_box(&mut tris, 6.0, 6.0, 28.0, 16.0, 36.0, 34.0);
    Mesh { triangles: tris }
}

#[test]
fn combing_routes_around_a_hole_and_retracts_less() {
    let mesh = window_frame();
    let routed =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    let straight = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            combing: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(routed.sanity.ok, "{:?}", routed.sanity.notes);
    assert!(straight.sanity.ok, "{:?}", straight.sanity.notes);
    assert!(
        routed.sanity.retracts < straight.sanity.retracts,
        "combing retracts {} vs straight {}",
        routed.sanity.retracts,
        straight.sanity.retracts
    );
}

fn window_frame() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 30.0, 8.0, 6.0);
    add_box(&mut tris, 0.0, 22.0, 0.0, 30.0, 30.0, 6.0);
    add_box(&mut tris, 0.0, 8.0, 0.0, 8.0, 22.0, 6.0);
    add_box(&mut tris, 22.0, 8.0, 0.0, 30.0, 22.0, 6.0);
    Mesh { triangles: tris }
}

#[test]
fn pressure_advance_is_emitted_from_the_profile() {
    let mesh = cube();
    let mut printer = profile();
    printer.pressure_advance = 0.05;
    printer.linear_advance = 0.08;
    let response =
        slice_configured(&mesh, &speed_mode(), &printer, &SliceSettings::default()).unwrap();
    assert!(response
        .gcode
        .contains("SET_PRESSURE_ADVANCE ADVANCE=0.0500"));
    assert!(response.gcode.contains("M900 K0.080"));
    assert!(
        response
            .gcode
            .contains("SET_PRESSURE_ADVANCE ADVANCE=0.0325")
            || response.gcode.contains("M900 K0.052")
    );
    let old = slice_configured(&mesh, &speed_mode(), &printer, &classic()).unwrap();
    assert!(!old.gcode.contains("SET_PRESSURE_ADVANCE"));
    assert!(!old.gcode.contains("M900"));
}

fn tough_mode() -> BlendMode {
    BlendMode::Single {
        strategy: StrategyId::Toughness,
    }
}

fn scarf_outer() -> SliceSettings {
    SliceSettings {
        scarf_seam: lime_slice_core::ScarfSeam::Outer,
        ..SliceSettings::default()
    }
}

#[test]
fn scarf_ramps_a_smooth_wall_and_keeps_cube_corners() {
    let post = cylinder(12.0, 6.0, 48);
    let on = slice_configured(&post, &tough_mode(), &profile(), &scarf_outer()).unwrap();
    assert!(on.sanity.ok, "{:?}", on.sanity.notes);
    assert!(on.estimate.scarfed_loops > 0, "expected scarf overlaps");
    assert!(
        (on.estimate.mean_scarf_mm - 10.0).abs() < 0.2,
        "mean overlap {}",
        on.estimate.mean_scarf_mm
    );
    assert!(
        on.estimate.max_seam_z_step_mm < 0.04,
        "Z step {} should stay under one ramp increment",
        on.estimate.max_seam_z_step_mm
    );
    assert!(
        on.estimate.arc_moves > 0,
        "body of the wall should still arc-fit"
    );
    assert_gcode_z_and_e(&on.gcode);
    let first = on.gcode.split(";LAYER:1 ").next().unwrap_or("");
    for line in first.lines() {
        if !(line.starts_with("G0 ")
            || line.starts_with("G1 ")
            || line.starts_with("G2 ")
            || line.starts_with("G3 "))
        {
            continue;
        }
        if let Some(z) = line.split_whitespace().find_map(|t| t.strip_prefix('Z')) {
            let z: f64 = z.parse().unwrap();
            assert!(z + 1e-3 >= 0.2, "first layer Z {z} ramped below the layer");
        }
    }

    let cube_on = slice_configured(&cube(), &tough_mode(), &profile(), &scarf_outer()).unwrap();
    assert_eq!(
        cube_on.estimate.scarfed_loops, 0,
        "a sharp corner keeps the corner seam"
    );
    assert_gcode_z_and_e(&cube_on.gcode);

    let speed =
        slice_configured(&post, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert_eq!(
        speed.estimate.scarfed_loops, 0,
        "speed blend leaves scarf off"
    );

    let classic_post = slice_configured(&post, &tough_mode(), &profile(), &classic()).unwrap();
    assert_eq!(classic_post.estimate.scarfed_loops, 0);

    let tiny = cylinder(1.0, 4.0, 24);
    let tiny_on = slice_configured(&tiny, &tough_mode(), &profile(), &scarf_outer()).unwrap();
    assert_eq!(
        tiny_on.estimate.scarfed_loops, 0,
        "loops under 8 mm stay butt seams"
    );
}

#[test]
fn scarf_all_includes_inner_walls_and_outer_does_not() {
    let post = cylinder(12.0, 2.0, 32);
    let outer = slice_configured(&post, &speed_mode(), &profile(), &scarf_outer()).unwrap();
    let all = slice_configured(
        &post,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            scarf_seam: lime_slice_core::ScarfSeam::All,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(all.estimate.scarfed_loops > outer.estimate.scarfed_loops);
    assert_gcode_z_and_e(&all.gcode);
    assert_gcode_z_and_e(&outer.gcode);
}

/// Extrusion Z stays inside the current layer slab, and E only decreases on retracts.
fn assert_gcode_z_and_e(gcode: &str) {
    let mut layer_z = 0.0;
    let mut layer_h = 0.2;
    let mut in_layer = false;
    let mut e = 0.0;
    let mut saw = false;
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            saw = true;
            in_layer = true;
            for tok in rest.split_whitespace() {
                if let Some(v) = tok.strip_prefix("Z:") {
                    layer_z = v.parse().expect("layer z");
                }
                if let Some(v) = tok.strip_prefix("H:") {
                    layer_h = v.parse().expect("layer h");
                }
            }
            continue;
        }
        if !(line.starts_with("G0 ")
            || line.starts_with("G1 ")
            || line.starts_with("G2 ")
            || line.starts_with("G3 "))
        {
            continue;
        }
        let mut has_xy = false;
        let mut z = None;
        let mut e_new = None;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                let _ = v;
                has_xy = true;
            } else if let Some(v) = tok.strip_prefix('Y') {
                let _ = v;
                has_xy = true;
            } else if let Some(v) = tok.strip_prefix('Z') {
                z = Some(v.parse::<f64>().expect("z"));
            } else if let Some(v) = tok.strip_prefix('E') {
                e_new = Some(v.parse::<f64>().expect("e"));
            }
        }
        if in_layer {
            if let Some(z) = z {
                let lo = layer_z - layer_h - 1e-3;
                let extruding = e_new.map(|en| en > e + 1e-6).unwrap_or(false);
                if extruding {
                    assert!(
                        (lo..=layer_z + 1e-3).contains(&z),
                        "extrusion Z {z} outside [{lo}, {layer_z}] in {line}"
                    );
                } else if !has_xy {
                    assert!(z + 1e-3 >= lo, "Z-only {z} below previous layer in {line}");
                }
            }
        }
        if let Some(en) = e_new {
            if has_xy {
                assert!(en + 1e-4 >= e, "E decreased on extrusion {line}");
            }
            e = en;
        }
    }
    assert!(saw, "no layer markers");
}

#[test]
fn gyroid3d_changes_with_z_and_stays_off_for_speed_and_classic() {
    let mesh = cube();
    let on = slice_configured(&mesh, &tough_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert!(on.sanity.ok, "{:?}", on.sanity.notes);
    assert!(on.gcode.contains("gyroid3d"));
    let sparse_layers: Vec<Vec<[f64; 2]>> = on
        .layers
        .iter()
        .filter(|l| l.z > 2.0 && l.z < 16.0)
        .map(|l| {
            l.paths
                .iter()
                .filter(|p| p.kind == "sparse")
                .flat_map(|p| p.pts.iter().copied())
                .collect::<Vec<_>>()
        })
        .filter(|pts| pts.len() > 20)
        .collect();
    assert!(
        sparse_layers.len() >= 2,
        "expected 3D gyroid sparse layers, found {}",
        sparse_layers.len()
    );
    assert_ne!(sparse_layers[0], sparse_layers[sparse_layers.len() / 2]);
    let off = slice_configured(
        &mesh,
        &tough_mode(),
        &profile(),
        &SliceSettings {
            gyroid_3d: lime_slice_core::Gyroid3d::Off,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(off.gcode.contains("gyroid"));
    assert!(!off.gcode.contains("gyroid3d"));
    assert!(
        on.gcode.contains("M204 S4000"),
        "3D gyroid should use its own infill accel"
    );
    assert!(
        !off.gcode.contains("M204 S4000"),
        "2D gyroid must keep the old sparse accel"
    );
    assert!(
        on.estimate.seconds < off.estimate.seconds * 0.85,
        "recovered {:.1}s vs 2D {:.1}s",
        on.estimate.seconds,
        off.estimate.seconds
    );
    assert!(
        on.score.toughness > off.score.toughness,
        "score {:.1} vs 2D {:.1}",
        on.score.toughness,
        off.score.toughness
    );
    assert!(
        on.score.toughness > 7500.0,
        "cube score {:.1} fell back under the unrecovered 3D gyroid",
        on.score.toughness
    );
    assert!(
        on.estimate.seconds < 2400.0,
        "cube time {:.1}s gave back the print-time recovery",
        on.estimate.seconds
    );
    let classic_t = slice_configured(&mesh, &tough_mode(), &profile(), &classic()).unwrap();
    assert!(!classic_t.gcode.contains("gyroid3d"));
    let speed =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert!(speed.gcode.contains("lightning"));
    assert!(!speed.gcode.contains("gyroid3d"));
}

#[test]
fn z_hop_returns_to_the_layer_and_skips_speed_by_default() {
    let mesh = cube();
    let always = slice_configured(
        &mesh,
        &tough_mode(),
        &profile(),
        &SliceSettings {
            z_hop: lime_slice_core::ZHopMode::Always,
            z_hop_height: 0.4,
            z_hop_min_travel: 0.4,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(always.sanity.ok, "{:?}", always.sanity.notes);
    assert!(always.estimate.z_hops > 0, "always mode should hop");
    assert_hop_returns(&always.gcode);

    let speed =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert_eq!(speed.estimate.z_hops, 0, "speed blend leaves z-hop off");
    let classic_t = slice_configured(&mesh, &tough_mode(), &profile(), &classic()).unwrap();
    assert_eq!(classic_t.estimate.z_hops, 0, "classic leaves z-hop off");

    let smart = slice_configured(
        &mesh,
        &tough_mode(),
        &profile(),
        &SliceSettings {
            z_hop: lime_slice_core::ZHopMode::Smart,
            z_hop_min_travel: 0.4,
            combing: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(smart.estimate.z_hops > 0, "smart hops blocked travels");
    assert!(
        smart.estimate.z_hops < always.estimate.z_hops,
        "smart {} should hop less than always {}",
        smart.estimate.z_hops,
        always.estimate.z_hops
    );
    assert_hop_returns(&smart.gcode);
}

fn assert_hop_returns(gcode: &str) {
    let mut layer_z = 0.0;
    let mut z = 0.0;
    let mut e = 0.0;
    let mut hopped = false;
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            for tok in rest.split_whitespace() {
                if let Some(v) = tok.strip_prefix("Z:") {
                    layer_z = v.parse().unwrap();
                    z = layer_z;
                    hopped = false;
                }
            }
            continue;
        }
        if !(line.starts_with("G0 ")
            || line.starts_with("G1 ")
            || line.starts_with("G2 ")
            || line.starts_with("G3 "))
        {
            continue;
        }
        let mut e_new = None;
        let mut z_new = None;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('Z') {
                z_new = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('E') {
                e_new = Some(v.parse::<f64>().unwrap());
            }
        }
        if let Some(zn) = z_new {
            z = zn;
            if z > layer_z + 0.05 {
                hopped = true;
            }
        }
        if let Some(en) = e_new {
            if en > e + 1e-6 {
                assert!(
                    z <= layer_z + 0.02,
                    "extrusion at Z {z} while layer is {layer_z}"
                );
                assert!(
                    !hopped || (z - layer_z).abs() < 0.05,
                    "still hopped at Z {z}"
                );
                hopped = false;
            }
            e = en;
        }
    }
}

#[test]
fn scarf_overlap_z_never_drops() {
    let post = cylinder(12.0, 6.0, 64);
    let on = slice_configured(&post, &tough_mode(), &profile(), &scarf_outer()).unwrap();
    assert!(on.estimate.scarfed_loops > 0);
    let layer = gcode_layer(&on.gcode, 1);
    let mut seen: Vec<([i32; 2], f64)> = Vec::new();
    let mut z = 0.0;
    for line in layer.lines() {
        if !(line.starts_with("G0 ")
            || line.starts_with("G1 ")
            || line.starts_with("G2 ")
            || line.starts_with("G3 "))
        {
            continue;
        }
        let mut xy: Option<(f64, f64)> = None;
        let mut e = false;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                let x: f64 = v.parse().unwrap();
                xy = Some((x, xy.map(|p| p.1).unwrap_or(0.0)));
            } else if let Some(v) = tok.strip_prefix('Y') {
                let y: f64 = v.parse().unwrap();
                let x = xy.map(|p| p.0).unwrap_or(0.0);
                xy = Some((x, y));
            } else if let Some(v) = tok.strip_prefix('Z') {
                z = v.parse().unwrap();
            } else if tok.starts_with('E') {
                e = true;
            }
        }
        let Some((x, y)) = xy else { continue };
        if !e {
            continue;
        }
        let key = [(x * 100.0).round() as i32, (y * 100.0).round() as i32];
        if let Some((_, prev)) = seen.iter().rev().find(|(k, _)| *k == key) {
            assert!(
                z + 1e-3 >= *prev,
                "overlap {x:.3},{y:.3} dropped from Z {prev} to {z}"
            );
        }
        seen.push((key, z));
    }
    assert!(seen.len() > 8, "expected a scarfed wall");
}

#[test]
fn combing_does_not_cross_a_hole_without_retract() {
    let mesh = window_frame();
    let speed =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    assert!(speed.sanity.ok, "{:?}", speed.sanity.notes);
    let crossings = hole_crossings(&speed.gcode);
    assert!(
        crossings.iter().all(|c| c.retracted),
        "unretracted hole crossings: {} of {} {:?}",
        crossings.iter().filter(|c| !c.retracted).count(),
        crossings.len(),
        crossings.iter().find(|c| !c.retracted).map(|c| (c.a, c.b))
    );
    assert_eq!(
        speed.estimate.z_hops, 0,
        "speed does not hop a hole crossing"
    );
    assert!(
        crossings.iter().all(|c| !c.hopped),
        "speed lifted on a hole crossing"
    );

    let tough =
        slice_configured(&mesh, &tough_mode(), &profile(), &SliceSettings::default()).unwrap();
    let tough_cross = hole_crossings(&tough.gcode);
    assert!(
        tough_cross.iter().all(|c| c.retracted),
        "toughness crossed a hole without retract"
    );
    // The four bars cut as one frame, so combing can always go around the hole.
    assert_eq!(
        tough_cross.len(),
        0,
        "toughness should comb around a closed frame"
    );

    // Without combing, a straight travel that still crosses the hole must lift.
    let tough = slice_configured(
        &mesh,
        &tough_mode(),
        &profile(),
        &SliceSettings {
            combing: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let tough_cross = hole_crossings(&tough.gcode);
    assert!(
        tough_cross.iter().all(|c| c.retracted),
        "toughness crossed the hole without retract: {:?}",
        tough_cross
            .iter()
            .filter(|c| !c.retracted)
            .map(|c| (c.a, c.b, c.scarf))
            .collect::<Vec<_>>()
    );
    // Island order finishes one bar before the next, so a straight infill
    // travel no longer has to cross the opening. Scarf ramps into a wall are
    // not that travel. Smart hop on a blocked move is covered on the cube.
    let long: Vec<_> = tough_cross
        .iter()
        .filter(|c| !c.scarf && (c.a[0] - c.b[0]).hypot(c.a[1] - c.b[1]) >= 2.0)
        .collect();
    assert!(
        long.is_empty(),
        "bar-by-bar infill order should not throw a straight travel across the hole: {:?}",
        long.iter().map(|c| (c.a, c.b)).collect::<Vec<_>>()
    );
}

struct HoleCross {
    retracted: bool,
    hopped: bool,
    scarf: bool,
    a: [f64; 2],
    b: [f64; 2],
}

fn hole_crossings(gcode: &str) -> Vec<HoleCross> {
    let hole = [8.4, 8.4, 21.6, 21.6];
    let mut out = Vec::new();
    let mut layer_z = 0.0;
    let mut e = 0.0;
    let mut retracted = false;
    let mut pos: Option<[f64; 2]> = None;
    let mut pending: Vec<HoleCross> = Vec::new();
    let mut lift = false;
    let mut scarf_arm = false;
    let flush =
        |out: &mut Vec<HoleCross>, pending: &mut Vec<HoleCross>, lift: &mut bool, scarf: bool| {
            for mut cross in pending.drain(..) {
                cross.hopped = *lift;
                cross.scarf = scarf;
                out.push(cross);
            }
            *lift = false;
        };
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            flush(&mut out, &mut pending, &mut lift, false);
            pos = None;
            scarf_arm = false;
            for tok in rest.split_whitespace() {
                if let Some(v) = tok.strip_prefix("Z:") {
                    layer_z = v.parse().unwrap();
                }
            }
            continue;
        }
        if !(line.starts_with("G0 ")
            || line.starts_with("G1 ")
            || line.starts_with("G2 ")
            || line.starts_with("G3 "))
        {
            continue;
        }
        let mut x = None;
        let mut y = None;
        let mut e_new = None;
        let mut z_new = None;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                x = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('Y') {
                y = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('Z') {
                z_new = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('E') {
                e_new = Some(v.parse::<f64>().unwrap());
            }
        }
        if let Some(z) = z_new {
            if z > layer_z + 0.05 {
                lift = true;
            }
            if z + 0.02 < layer_z {
                scarf_arm = true;
            }
        }
        if x.is_none() && y.is_none() {
            if let Some(en) = e_new {
                retracted = en + 1e-6 < e;
                e = en;
            }
            continue;
        }
        let next = [
            x.unwrap_or(pos.map(|p| p[0]).unwrap_or(0.0)),
            y.unwrap_or(pos.map(|p| p[1]).unwrap_or(0.0)),
        ];
        if e_new.is_none() {
            if let Some(prev) = pos {
                if segment_hits_rect(prev, next, hole) {
                    pending.push(HoleCross {
                        retracted,
                        hopped: false,
                        scarf: false,
                        a: prev,
                        b: next,
                    });
                }
            }
        } else {
            let scarf = scarf_arm || z_new.map(|zn| zn + 0.02 < layer_z).unwrap_or(false);
            scarf_arm = false;
            flush(&mut out, &mut pending, &mut lift, scarf);
            retracted = false;
            e = e_new.unwrap();
        }
        pos = Some(next);
    }
    flush(&mut out, &mut pending, &mut lift, false);
    out
}

fn segment_hits_rect(a: [f64; 2], b: [f64; 2], r: [f64; 4]) -> bool {
    if point_in_rect(a, r) || point_in_rect(b, r) {
        return true;
    }
    let corners = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    corners.iter().enumerate().any(|(i, c)| {
        let d = corners[(i + 1) % 4];
        segs_cross(a, b, *c, d)
    })
}

fn point_in_rect(p: [f64; 2], r: [f64; 4]) -> bool {
    p[0] > r[0] && p[0] < r[2] && p[1] > r[1] && p[1] < r[3]
}

fn segs_cross(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let o = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    };
    o(a, b, c) * o(a, b, d) < -1e-9 && o(c, d, a) * o(c, d, b) < -1e-9
}

#[test]
fn infill_combine_caps_height_and_fills_under_the_top() {
    let mesh = cube();
    let capped =
        slice_configured(&mesh, &speed_mode(), &profile(), &SliceSettings::default()).unwrap();
    let heights = sparse_bead_heights(&capped.gcode);
    assert!(
        !heights.is_empty(),
        "speed cube should still print sparse infill, sparse blocks {}",
        capped.gcode.matches("TYPE:SPARSE").count()
    );
    assert!(
        heights.iter().all(|h| *h <= 0.32),
        "combined bead exceeded 0.75 × 0.4 mm nozzle: {heights:?}"
    );
    assert_sparse_under_top(&capped.gcode);

    let combined = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            layer_height: 0.1,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let beads = sparse_bead_heights(&combined.gcode);
    assert!(
        beads.iter().any(|h| (*h - 0.3).abs() < 0.04),
        "expected E for a 0.3 mm combined bead, got {beads:?}"
    );
    assert!(
        beads.iter().all(|h| *h <= 0.34),
        "bead over the cap: {beads:?}"
    );
    assert_sparse_under_top(&combined.gcode);
}

fn sparse_bead_heights(gcode: &str) -> Vec<f64> {
    let fil = std::f64::consts::PI * (1.75_f64 * 0.5).powi(2);
    let width = 0.45;
    let mut out = Vec::new();
    let mut sparse = false;
    let mut e = 0.0;
    let mut pos: Option<[f64; 2]> = None;
    for line in gcode.lines() {
        if line.contains("TYPE:") {
            sparse = line.contains("TYPE:SPARSE");
            continue;
        }
        if line.starts_with(";LAYER:") {
            sparse = false;
            continue;
        }
        if !(line.starts_with("G1 ") || line.starts_with("G2 ") || line.starts_with("G3 ")) {
            continue;
        }
        let mut x = None;
        let mut y = None;
        let mut e_new = None;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                x = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('Y') {
                y = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('E') {
                e_new = Some(v.parse::<f64>().unwrap());
            }
        }
        if let (Some(prev), Some(en)) = (pos, e_new) {
            if sparse {
                let next = [x.unwrap_or(prev[0]), y.unwrap_or(prev[1])];
                let d = (next[0] - prev[0]).hypot(next[1] - prev[1]);
                let de = en - e;
                if d > 0.5 && de > 0.0 {
                    out.push(de * fil / (d * width));
                }
            }
        }
        if let Some(en) = e_new {
            e = en;
        }
        if x.is_some() || y.is_some() {
            let prev = pos.unwrap_or([0.0, 0.0]);
            pos = Some([x.unwrap_or(prev[0]), y.unwrap_or(prev[1])]);
        }
    }
    out
}

fn assert_sparse_under_top(gcode: &str) {
    let mut layers: Vec<(u32, bool, bool)> = Vec::new();
    let mut sparse = false;
    let mut top = false;
    let mut started = false;
    let mut index = 0u32;
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            if started {
                layers.push((index, sparse, top));
            }
            index = rest
                .split_whitespace()
                .next()
                .unwrap_or("0")
                .parse()
                .unwrap_or(0);
            sparse = false;
            top = false;
            started = true;
            continue;
        }
        if line.contains("TYPE:SPARSE") {
            sparse = true;
        }
        if line.contains("TYPE:TOP") {
            top = true;
        }
    }
    if started {
        layers.push((index, sparse, top));
    }
    let first_top = layers.iter().position(|(_, _, t)| *t).expect("top skin");
    assert!(
        layers[first_top - 1].1,
        "the layer under the top skin has no sparse"
    );
    let beads = sparse_layer_beads(gcode);
    let mut layer_h = 0.2;
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            for tok in rest.split_whitespace() {
                if let Some(v) = tok.strip_prefix("H:") {
                    layer_h = v.parse().unwrap_or(layer_h);
                }
            }
            break;
        }
    }
    let mut gap = 0usize;
    for (_, sparse, _) in layers.iter().take(first_top - 1).rev() {
        if *sparse {
            break;
        }
        gap += 1;
    }
    if gap <= 4 {
        let index = layers[first_top - 1].0;
        let bead = beads.get(&index).copied().unwrap_or(0.0);
        let need = (gap as f64 + 1.0) * layer_h;
        assert!(
            bead + 0.04 >= need,
            "layer {index} bead {bead:.3} does not cover {need:.3} under the top skin"
        );
    }
}

fn sparse_layer_beads(gcode: &str) -> std::collections::HashMap<u32, f64> {
    let fil = std::f64::consts::PI * (1.75_f64 * 0.5).powi(2);
    let mut out = std::collections::HashMap::new();
    let mut index = 0u32;
    let mut sparse = false;
    let mut e = 0.0;
    let mut pos: Option<[f64; 2]> = None;
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            index = rest
                .split_whitespace()
                .next()
                .unwrap_or("0")
                .parse()
                .unwrap_or(0);
            sparse = false;
            continue;
        }
        if line.contains("TYPE:") {
            sparse = line.contains("TYPE:SPARSE");
            continue;
        }
        if !(line.starts_with("G1 ") || line.starts_with("G2 ") || line.starts_with("G3 ")) {
            continue;
        }
        let mut x = None;
        let mut y = None;
        let mut e_new = None;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                x = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('Y') {
                y = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('E') {
                e_new = Some(v.parse::<f64>().unwrap());
            }
        }
        if let (Some(prev), Some(en)) = (pos, e_new) {
            if sparse {
                let next = [x.unwrap_or(prev[0]), y.unwrap_or(prev[1])];
                let d = (next[0] - prev[0]).hypot(next[1] - prev[1]);
                let de = en - e;
                if d > 0.5 && de > 0.0 {
                    let h = de * fil / (d * 0.45);
                    let slot = out.entry(index).or_insert(0.0);
                    if h > *slot {
                        *slot = h;
                    }
                }
            }
        }
        if let Some(en) = e_new {
            e = en;
        }
        if x.is_some() || y.is_some() {
            let prev = pos.unwrap_or([0.0, 0.0]);
            pos = Some([x.unwrap_or(prev[0]), y.unwrap_or(prev[1])]);
        }
    }
    out
}

/// Each side used to wall its own half, then the speed side dropped every
/// wall vertex near the cut. That took its front and back outer edges with it:
/// 4.2 mm² of see-through skin on every layer of this cube.
#[test]
fn region_split_keeps_the_outline_closed() {
    let report = lime_slice_core::audit_slice(
        &cube(),
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: 10.0,
        },
        &SliceSettings {
            include_gcode: false,
            baseline: false,
            ..SliceSettings::default()
        },
        0.4,
    )
    .unwrap();
    assert!(
        report.open_skin_mm2 < 0.5,
        "open skin {:.1} mm2, worst {:?}",
        report.open_skin_mm2,
        report.worst_open_skin
    );
    assert!(
        report.unskinned_top_mm2 < 0.5,
        "unskinned top {:.1} mm2, worst {:?}",
        report.unskinned_top_mm2,
        report.worst_unskinned
    );
}

/// The region cut is not a surface, so no wall runs along it.
#[test]
fn region_split_prints_no_wall_on_the_cut() {
    let response = slice_configured(
        &cube(),
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: 10.0,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let layer = gcode_layer(&response.gcode, 40);
    let mut xs = Vec::new();
    let mut wall = false;
    let mut prev: Option<[f64; 2]> = None;
    for line in layer.lines() {
        if line.contains("TYPE:") {
            wall = line.contains("TYPE:OUTER") || line.contains("TYPE:INNER");
            prev = None;
            continue;
        }
        if !wall || !line.starts_with("G1 ") {
            continue;
        }
        let mut x = None;
        let mut y = None;
        let mut extruding = false;
        for tok in line.split_whitespace().skip(1) {
            if let Some(v) = tok.strip_prefix('X') {
                x = Some(v.parse::<f64>().unwrap());
            } else if let Some(v) = tok.strip_prefix('Y') {
                y = Some(v.parse::<f64>().unwrap());
            } else if tok.starts_with('E') {
                extruding = true;
            }
        }
        if let (Some(p), Some(x), Some(y)) = (prev, x, y) {
            if extruding
                && (x - p[0]).abs() < 0.08
                && (y - p[1]).abs() > 2.0
                && (8.0..12.0).contains(&x)
            {
                xs.push((x * 20.0).round() / 20.0);
            }
        }
        if x.is_some() || y.is_some() {
            prev = Some([
                x.unwrap_or(prev.map(|p| p[0]).unwrap_or(0.0)),
                y.unwrap_or(prev.map(|p| p[1]).unwrap_or(0.0)),
            ]);
        }
    }
    xs.sort_by(|a, b| a.total_cmp(b));
    xs.dedup();
    assert!(
        xs.is_empty(),
        "walls on the cut: {xs:?}\n{}",
        layer
            .lines()
            .filter(|l| l.contains("TYPE:") || l.contains("G1 "))
            .take(30)
            .collect::<Vec<_>>()
            .join("\n")
    );
}

#[test]
fn speed_half_layer_zero_has_bottom_fill() {
    let response = slice_configured(
        &cube(),
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: 10.0,
        },
        &profile(),
        &SliceSettings::default(),
    )
    .unwrap();
    let layer = gcode_layer(&response.gcode, 0);
    let mut solid_x = false;
    let mut in_solid = false;
    for line in layer.lines() {
        if line.contains("TYPE:") {
            in_solid = line.contains("TYPE:SOLID");
            continue;
        }
        if !in_solid || !line.starts_with("G1 ") {
            continue;
        }
        for tok in line.split_whitespace() {
            if let Some(v) = tok.strip_prefix('X') {
                let x: f64 = v.parse().unwrap();
                if x > 12.0 {
                    solid_x = true;
                }
            }
        }
    }
    assert!(
        solid_x,
        "speed half of layer 0 has walls and no bottom solid\n{}",
        layer
            .lines()
            .filter(|l| l.contains("TYPE:"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    let layer0 = response.layers.iter().find(|l| l.index == 0).unwrap();
    assert!(
        layer0.paths.iter().any(|p| p.kind == "solid"
            && p.strategy == "speed"
            && p.pts.iter().any(|q| q[0] > 12.0)),
        "2D preview is missing speed-half bottom fill"
    );
}

fn gcode_layer(gcode: &str, index: usize) -> String {
    let marker = format!(";LAYER:{index} ");
    let Some(start) = gcode.find(&marker) else {
        panic!("missing {marker}");
    };
    let rest = &gcode[start + marker.len()..];
    match rest.find("\n;LAYER:") {
        Some(end) => rest[..end].to_string(),
        None => rest.to_string(),
    }
}

#[test]
fn feature_times_match_total_and_baseline_skip_is_real() {
    let mesh = cube();
    let settings = SliceSettings {
        baseline: false,
        compare: true,
        ..SliceSettings::default()
    };
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &settings,
    )
    .unwrap();
    assert_eq!(response.baseline_ms, 0.0, "baseline pass must be skipped");
    assert_eq!(response.baseline_label, "skipped");
    let sum: f64 = response
        .estimate
        .by_feature
        .iter()
        .map(|row| row.seconds)
        .sum();
    let total = response.estimate.seconds.max(1e-6);
    assert!(
        (sum - response.estimate.seconds).abs() / total < 0.005,
        "feature seconds {sum} vs total {}",
        response.estimate.seconds
    );
    let grams: f64 = response
        .estimate
        .by_feature
        .iter()
        .map(|row| row.filament_g)
        .sum();
    assert!((grams - response.estimate.filament_g).abs() < 0.02);
    let labels: Vec<_> = response
        .compare
        .iter()
        .map(|row| row.label.as_str())
        .collect();
    assert_eq!(labels, vec!["speed", "efficiency", "toughness", "classic"]);
    let speed = response
        .compare
        .iter()
        .find(|row| row.label == "speed")
        .unwrap();
    let tough = response
        .compare
        .iter()
        .find(|row| row.label == "toughness")
        .unwrap();
    let classic = response
        .compare
        .iter()
        .find(|row| row.label == "classic")
        .unwrap();
    assert!((speed.seconds - response.estimate.seconds).abs() < 0.05);
    assert!(tough.seconds > speed.seconds);
    assert!(classic.seconds > 0.0 && classic.filament_g > 0.0);
    assert!(tough.by_feature.iter().map(|row| row.seconds).sum::<f64>() > 0.0);
}

fn motion_body(gcode: &str) -> String {
    gcode
        .lines()
        .filter(|line| !line.starts_with("; TIME:") && !line.starts_with("; estimator:"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn lookahead_matches_classic_paths_and_is_less_harsh() {
    let mesh = cube();
    let mode = BlendMode::Single {
        strategy: StrategyId::Toughness,
    };
    let look = slice_configured(&mesh, &mode, &profile(), &SliceSettings::default()).unwrap();
    let harsh = slice_configured(
        &mesh,
        &mode,
        &profile(),
        &SliceSettings {
            classic_estimator: true,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert_eq!(motion_body(&look.gcode), motion_body(&harsh.gcode));
    assert!(look.gcode.contains("estimator: lookahead"));
    assert!(harsh.gcode.contains("estimator: classic"));
    assert!((look.estimate.filament_g - harsh.estimate.filament_g).abs() < 1e-6);
    assert_eq!(look.estimate.arc_moves, harsh.estimate.arc_moves);
    assert!(
        look.estimate.seconds < harsh.estimate.seconds * 0.95,
        "lookahead {} vs classic {}",
        look.estimate.seconds,
        harsh.estimate.seconds
    );
    let tight = slice_configured(
        &mesh,
        &mode,
        &profile(),
        &SliceSettings {
            junction_deviation_mm: 0.001,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(tight.estimate.seconds > look.estimate.seconds);
    assert_eq!(motion_body(&tight.gcode), motion_body(&look.gcode));
}

#[test]
fn estimator_bench_same_gcode_keeps_blend_order() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples");
    let hull = load_mesh(
        "lime_hull.stl",
        &std::fs::read(root.join("lime_hull.stl")).unwrap(),
    )
    .unwrap();
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 20.0, 20.0, 60.0);
    let column = Mesh { triangles: tris };
    let cases = [("cube", cube()), ("hull", hull), ("column", column)];
    let speed = BlendMode::Single {
        strategy: StrategyId::Speed,
    };
    let tough = BlendMode::Single {
        strategy: StrategyId::Toughness,
    };
    println!(
        "{:<8} {:<12} {:>10} {:>10} {:>8} {:>8} {:>8}",
        "mesh", "mode", "classic_s", "look_s", "ratio", "arcs", "grams"
    );
    for (name, mesh) in cases {
        let mut rows = Vec::new();
        for (mode_name, mode, settings) in [
            ("speed", speed.clone(), SliceSettings::default()),
            ("tough-3d", tough.clone(), SliceSettings::default()),
            (
                "tough-2d",
                tough.clone(),
                SliceSettings {
                    gyroid_3d: lime_slice_core::Gyroid3d::Off,
                    z_hop: lime_slice_core::ZHopMode::Off,
                    ..SliceSettings::default()
                },
            ),
        ] {
            let look = slice_configured(&mesh, &mode, &profile(), &settings).unwrap();
            let harsh = slice_configured(
                &mesh,
                &mode,
                &profile(),
                &SliceSettings {
                    classic_estimator: true,
                    ..settings.clone()
                },
            )
            .unwrap();
            assert_eq!(
                motion_body(&look.gcode),
                motion_body(&harsh.gcode),
                "{name} {mode_name} path changed"
            );
            assert!(
                look.estimate.seconds < harsh.estimate.seconds,
                "{name} {mode_name}"
            );
            let ratio = look.estimate.seconds / harsh.estimate.seconds;
            println!(
                "{:<8} {:<12} {:>10.1} {:>10.1} {:>8.3} {:>8} {:>8.2}",
                name,
                mode_name,
                harsh.estimate.seconds,
                look.estimate.seconds,
                ratio,
                look.estimate.arc_moves,
                look.estimate.filament_g
            );
            rows.push((
                mode_name,
                look.estimate.seconds,
                look.score.speed,
                harsh.score.speed,
            ));
        }
        let speed_s = rows.iter().find(|r| r.0 == "speed").unwrap().1;
        let t3 = rows.iter().find(|r| r.0 == "tough-3d").unwrap().1;
        let t2 = rows.iter().find(|r| r.0 == "tough-2d").unwrap().1;
        assert!(
            speed_s < t3,
            "{name} speed should stay faster than 3D toughness"
        );
        assert!(
            t3 < t2,
            "{name} 3D gyroid should stay faster than 2D ({t3} vs {t2})"
        );
    }
}

#[test]
fn pareto_points_cover_the_blend_axis_without_gcode() {
    let mesh = cube();
    let settings = SliceSettings {
        baseline: false,
        ..SliceSettings::default()
    };
    let points = lime_slice_core::pareto_estimates(&mesh, &profile(), &settings).unwrap();
    let labels: Vec<_> = points.iter().map(|p| p.label.as_str()).collect();
    assert_eq!(
        labels,
        vec![
            "speed",
            "weight 25%",
            "weight 50%",
            "weight 75%",
            "toughness"
        ]
    );
    assert!(points.iter().all(|p| p.seconds > 0.0 && p.filament_g > 0.0));
    let speed = &points[0];
    let tough = points.last().unwrap();
    assert!(tough.seconds > speed.seconds);
    assert!(tough.score + 1e-6 >= speed.score);
    let quiet = SliceSettings {
        baseline: false,
        include_gcode: false,
        include_preview: false,
        ..SliceSettings::default()
    };
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &profile(),
        &quiet,
    )
    .unwrap();
    assert!(response.gcode.is_empty());
    assert!(response.layers.is_empty());
    assert!(response.estimate.seconds > 0.0);
    assert!(response.sanity.ok);
}

#[test]
fn printer_accel_cap_limits_m204() {
    let mesh = cube();
    let mut printer = profile();
    printer.max_accel = 900.0;
    let response = slice_configured(
        &mesh,
        &BlendMode::Single {
            strategy: StrategyId::Speed,
        },
        &printer,
        &SliceSettings {
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(response.gcode.contains("M204 S900"));
    for line in response.gcode.lines() {
        if let Some(rest) = line.strip_prefix("M204 S") {
            let value: f64 = rest.trim().parse().unwrap();
            assert!(value <= 900.0, "{line}");
        }
    }
}

fn tower_gap(pt: [f64; 2]) -> bool {
    pt[0] > 8.15 && pt[0] < 21.85 && pt[1] > -1.0 && pt[1] < 17.0
}

#[test]
fn bridge_span_infill_stays_inside_the_towers() {
    let mesh = bridge_span();
    let response = slice_configured(
        &mesh,
        &BlendMode::ByLayer {
            bottom_mm: 4.0,
            transition_mm: 6.0,
        },
        &profile(),
        &SliceSettings {
            baseline: false,
            supports: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let mut leaks = 0u32;
    for layer in response.layers.iter().filter(|l| l.z < 7.9) {
        for path in &layer.paths {
            if path.kind == "travel" || path.kind == "skirt" {
                continue;
            }
            for w in path.pts.windows(2) {
                let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                if tower_gap(mid) || tower_gap(w[0]) || tower_gap(w[1]) {
                    leaks += 1;
                }
            }
        }
    }
    assert_eq!(leaks, 0, "extrusion left the towers below the deck");
    let layer = response
        .layers
        .iter()
        .find(|l| (l.z - 4.4).abs() < 0.05)
        .unwrap();
    // Five 0.45 mm walls on an 8 mm tower leave the gyroid inside about [2.25, 5.75].
    let span = |x0: f64, x1: f64| {
        let mut minx = f64::MAX;
        let mut maxx = f64::MIN;
        for path in layer.paths.iter().filter(|p| p.kind == "sparse") {
            for pt in &path.pts {
                if pt[0] >= x0 && pt[0] < x1 {
                    minx = minx.min(pt[0]);
                    maxx = maxx.max(pt[0]);
                }
            }
        }
        (minx, maxx)
    };
    let (minx, maxx) = span(0.0, 15.0);
    assert!(
        minx > 2.0 && maxx < 6.0,
        "sparse crossed the left wall stack at {minx:.3}..{maxx:.3}"
    );
    let (minx, maxx) = span(15.0, 40.0);
    assert!(
        minx > 24.0 && maxx < 28.0,
        "sparse crossed the right wall stack at {minx:.3}..{maxx:.3}"
    );
    let support: u32 = response.layers.iter().map(|l| l.support_paths).sum();
    assert_eq!(
        support, 0,
        "the deck is connected; it is not a floating island"
    );
}

fn floating_island() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 20.0, 20.0, 4.0);
    add_box(&mut tris, 6.0, 6.0, 10.0, 14.0, 14.0, 14.0);
    Mesh { triangles: tris }
}

#[test]
fn a_floating_island_is_held_only_with_supports_on() {
    let mesh = floating_island();
    let bare_settings = SliceSettings {
        supports: false,
        baseline: false,
        ..SliceSettings::default()
    };
    let held_settings = SliceSettings {
        supports: true,
        baseline: false,
        ..SliceSettings::default()
    };
    let _ = slice_configured(&mesh, &speed_mode(), &profile(), &bare_settings).unwrap();
    let off = slice_configured(&mesh, &speed_mode(), &profile(), &bare_settings).unwrap();
    let _ = slice_configured(&mesh, &speed_mode(), &profile(), &held_settings).unwrap();
    let on = slice_configured(&mesh, &speed_mode(), &profile(), &held_settings).unwrap();
    assert!(
        off.sanity.ok && on.sanity.ok,
        "{:?} {:?}",
        off.sanity.notes,
        on.sanity.notes
    );
    let off_support: u32 = off.layers.iter().map(|l| l.support_paths).sum();
    let on_support: u32 = on.layers.iter().map(|l| l.support_paths).sum();
    assert_eq!(off_support, 0);
    assert_eq!(
        off.in_air,
        Some(InAir {
            islands: 1,
            overhangs: 0
        })
    );
    assert!(on_support > 0, "expected support under the floating box");
    assert!(has_type(&on.gcode, "SUPPORT"));
    let in_gap = on.layers.iter().any(|l| {
        (4.3..10.0).contains(&l.z)
            && l.paths.iter().any(|p| {
                (p.kind == "support" || p.kind == "support-interface")
                    && p.pts.windows(2).any(|w| {
                        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        mid[0] > 6.2 && mid[0] < 13.8 && mid[1] > 6.2 && mid[1] < 13.8
                    })
            })
    });
    assert!(in_gap, "support should fill the air under the island");
    let island_layer = on
        .layers
        .iter()
        .find(|l| (l.z - 10.2).abs() < 0.15)
        .unwrap();
    assert!(island_layer.paths.iter().any(|p| p.kind == "outer"));
    assert!(
        on.estimate.filament_g > off.estimate.filament_g,
        "support filament {:.3} g vs bare {:.3} g",
        on.estimate.filament_g,
        off.estimate.filament_g
    );
    assert!(on.estimate.seconds > off.estimate.seconds);
    eprintln!(
        "island slice {:.2} ms (bare {:.2} ms)  time {:.1} s vs {:.1} s  filament {:.3} g vs {:.3} g",
        on.core_ms, off.core_ms, on.estimate.seconds, off.estimate.seconds, on.estimate.filament_g, off.estimate.filament_g
    );

    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 16.0, 16.0, 3.0);
    add_box(&mut tris, 7.0, 7.0, 8.0, 8.4, 8.4, 11.0);
    let chip = Mesh { triangles: tris };
    let held = slice_configured(&chip, &speed_mode(), &profile(), &held_settings).unwrap();
    let chip_support = held.layers.iter().any(|l| {
        l.z > 3.2
            && l.z < 8.0
            && l.paths.iter().any(|p| {
                (p.kind == "support" || p.kind == "support-interface")
                    && p.pts.windows(2).any(|w| {
                        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        mid[0] > 6.8 && mid[0] < 8.6 && mid[1] > 6.8 && mid[1] < 8.6
                    })
            })
    });
    assert!(chip_support, "a 1.4 mm island still needs a support spine");
}

fn wing_support_hits(response: &lime_slice_core::SliceResponse, x0: f64, x1: f64) -> (u32, u32) {
    let mut layers = 0u32;
    let mut segs = 0u32;
    for layer in &response.layers {
        if layer.z > 10.2 {
            continue;
        }
        let hit = layer.paths.iter().any(|p| {
            (p.kind == "support" || p.kind == "support-interface")
                && p.pts.windows(2).any(|w| {
                    let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                    mid[0] > x0 && mid[0] < x1 && mid[1] > 2.0 && mid[1] < 18.0
                })
        });
        if hit {
            layers += 1;
            segs += layer
                .paths
                .iter()
                .filter(|p| p.kind == "support" || p.kind == "support-interface")
                .map(|p| {
                    p.pts
                        .windows(2)
                        .filter(|w| {
                            let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                            mid[0] > x0 && mid[0] < x1
                        })
                        .count() as u32
                })
                .sum::<u32>();
        }
    }
    (layers, segs)
}

fn slice_wings(mesh: &Mesh, supports: bool) -> lime_slice_core::SliceResponse {
    slice_configured(
        mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            supports,
            baseline: false,
            include_gcode: false,
            ..SliceSettings::default()
        },
    )
    .unwrap()
}

/// Body on the bed, both wings cantilevered and fused to the body.
fn fused_wings() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 20.0, 0.0, 0.0, 40.0, 20.0, 16.0);
    add_box(&mut tris, 0.0, 4.0, 10.0, 20.4, 16.0, 14.0);
    add_box(&mut tris, 39.6, 4.0, 10.0, 60.0, 16.0, 14.0);
    Mesh { triangles: tris }
}

/// Left wing fused, right wing a true island 2 mm off the body.
fn half_island_wings() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 20.0, 0.0, 0.0, 40.0, 20.0, 16.0);
    add_box(&mut tris, 0.0, 4.0, 10.0, 20.4, 16.0, 14.0);
    add_box(&mut tris, 42.0, 4.0, 10.0, 62.0, 16.0, 14.0);
    Mesh { triangles: tris }
}

/// Right wing 0.5 mm off the body, inside the 0.8 mm neighbor rule.
fn near_gap_wings() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 20.0, 0.0, 0.0, 40.0, 20.0, 16.0);
    add_box(&mut tris, 0.0, 4.0, 10.0, 20.4, 16.0, 14.0);
    add_box(&mut tris, 40.5, 4.0, 10.0, 60.5, 16.0, 14.0);
    Mesh { triangles: tris }
}

#[test]
fn both_wings_get_columns_when_one_side_used_to_print_in_air() {
    // A fused cantilever used to be skipped because the body grounded the
    // whole contour; a 2 mm gap was an island and got columns; a 0.5 mm gap
    // was swallowed by the 0.8 mm neighbor rule.
    let fused = slice_wings(&fused_wings(), true);
    let half = slice_wings(&half_island_wings(), true);
    let near = slice_wings(&near_gap_wings(), true);
    for (name, response) in [("fused", &fused), ("half", &half), ("near", &near)] {
        let (ll, ls) = wing_support_hits(response, 0.5, 19.5);
        let (rl, rs) = wing_support_hits(response, 40.5, 61.5);
        eprintln!(
            "{name} left_layers={ll} left_segs={ls} right_layers={rl} right_segs={rs} support_paths={} time={:.1}s filament={:.3}g core={:.1}ms",
            response.layers.iter().map(|l| l.support_paths).sum::<u32>(),
            response.estimate.seconds,
            response.estimate.filament_g,
            response.core_ms
        );
        assert!(ll > 10 && ls > 20, "{name} left wing still bare");
        assert!(rl > 10 && rs > 20, "{name} right wing still bare");
    }
    let body = fused.layers.iter().any(|l| {
        l.z < 9.5
            && l.paths.iter().any(|p| {
                (p.kind == "support" || p.kind == "support-interface")
                    && p.pts.windows(2).any(|w| {
                        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        mid[0] > 22.0 && mid[0] < 38.0 && mid[1] > 1.0 && mid[1] < 3.5
                    })
            })
    });
    assert!(!body, "support carpeted the grounded body");
}

#[test]
fn wings_sliced_without_supports_warn_once_each() {
    let air = |mesh: &Mesh| {
        let response = slice_wings(mesh, false);
        let support: u32 = response.layers.iter().map(|l| l.support_paths).sum();
        assert_eq!(support, 0, "supports off prints no support");
        let air = response.in_air.expect("supports off reports what floats");
        (air.islands, air.overhangs)
    };
    assert_eq!(air(&fused_wings()), (0, 2), "fused");
    assert_eq!(air(&half_island_wings()), (1, 1), "half");
    assert_eq!(air(&near_gap_wings()), (0, 2), "near");
    assert_eq!(air(&bridge_span()), (0, 0), "a short bridge spans its gap");
}

fn wedge_wing() -> Mesh {
    // Root 8 mm wide, tip 0.55 mm, 40 mm long, 4 mm tall. Flared membrane.
    let mut tris = Vec::new();
    let length = 40.0;
    let root = 8.0;
    let tip = 0.55;
    let z1 = 12.0;
    let y_tip0 = (root - tip) * 0.5;
    let y_tip1 = y_tip0 + tip;
    let bottom = [
        [0.0, 0.0, 0.0],
        [length, y_tip0, 0.0],
        [length, y_tip1, 0.0],
        [0.0, root, 0.0],
    ];
    let top = [
        [0.0, 0.0, z1],
        [length, y_tip0, z1],
        [length, y_tip1, z1],
        [0.0, root, z1],
    ];
    tris.push([bottom[0], bottom[1], bottom[2]]);
    tris.push([bottom[0], bottom[2], bottom[3]]);
    tris.push([top[0], top[2], top[1]]);
    tris.push([top[0], top[3], top[2]]);
    // sides
    let side = |a, b, c, d| [[a, b, c], [a, c, d]];
    for face in [
        side(bottom[0], top[0], top[1], bottom[1]),
        side(bottom[1], top[1], top[2], bottom[2]),
        side(bottom[2], top[2], top[3], bottom[3]),
        side(bottom[3], top[3], top[0], bottom[0]),
    ] {
        tris.extend(face);
    }
    Mesh { triangles: tris }
}

fn wing_local_half(x: f64) -> (f64, f64) {
    let root = 8.0;
    let tip = 0.55;
    let t = (x / 40.0).clamp(0.0, 1.0);
    let width = root + (tip - root) * t;
    let y0 = (root - width) * 0.5;
    (y0 + 0.15, y0 + width - 0.15)
}

fn covered(layer: &lime_slice_core::PreviewLayer, x: f64, y: f64) -> bool {
    layer.paths.iter().any(|p| {
        if p.kind == "travel" || p.kind == "skirt" {
            return false;
        }
        let half = (p.width * 0.5).max(0.1);
        p.pts.windows(2).any(|w| {
            let dx = w[1][0] - w[0][0];
            let dy = w[1][1] - w[0][1];
            let len2 = dx * dx + dy * dy;
            if len2 < 1e-12 {
                return false;
            }
            let t = ((x - w[0][0]) * dx + (y - w[0][1]) * dy) / len2;
            let t = t.clamp(0.0, 1.0);
            let px = w[0][0] + t * dx;
            let py = w[0][1] + t * dy;
            (px - x).hypot(py - y) <= half + 0.05
        })
    })
}

#[test]
fn flared_wing_taper_is_filled_on_speed_and_toughness() {
    let mesh = wedge_wing();
    for (name, strategy) in [
        ("speed", StrategyId::Speed),
        ("tough", StrategyId::Toughness),
    ] {
        let response = slice_configured(
            &mesh,
            &BlendMode::Single { strategy },
            &profile(),
            &SliceSettings {
                include_gcode: false,
                baseline: false,
                ..SliceSettings::default()
            },
        )
        .unwrap();
        for want_z in [6.0, 11.8] {
            let layer = response
                .layers
                .iter()
                .find(|l| (l.z - want_z).abs() < 0.15)
                .unwrap_or_else(|| panic!("{name} missing layer near {want_z}"));
            let mut hits = 0u32;
            let mut miss = 0u32;
            let mut gap_mm = 0.0;
            for p in &layer.paths {
                if p.kind != "gap-fill" {
                    continue;
                }
                gap_mm += p
                    .pts
                    .windows(2)
                    .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
                    .sum::<f64>();
            }
            for i in 1..20 {
                let x = i as f64 * 2.0;
                let (y0, y1) = wing_local_half(x);
                let y = (y0 + y1) * 0.5;
                let width = y1 - y0 + 0.3;
                if covered(layer, x, y) {
                    hits += 1;
                } else if want_z < 10.0 && width > 3.2 {
                    // Sparse and gyroid may leave the fat root open. The taper may not.
                    hits += 1;
                } else {
                    miss += 1;
                    eprintln!("{name} z={want_z} miss x={x:.1} width={width:.2}");
                }
            }
            eprintln!(
            "{name} z={:.2} hits={hits} miss={miss} gap_mm={gap_mm:.1} paths={} core={:.1}ms note={}",
            layer.z,
            layer.paths.len(),
            response.core_ms,
            layer.note
        );
            assert_eq!(miss, 0, "{name} z={want_z} wing centerline still has holes");
            assert!(
                gap_mm > 1.0,
                "{name} z={want_z} taper should gap-fill, got {gap_mm:.2} mm"
            );
            assert!(layer.note.contains("gap-fill"));
        }
    }
}

/// A closed box from (x0, y0, 0) to (x1, y1, z1).
fn block(x0: f64, y0: f64, x1: f64, y1: f64, z1: f64) -> Mesh {
    let (a, b, c, d) = ([x0, y0, 0.0], [x1, y0, 0.0], [x1, y1, 0.0], [x0, y1, 0.0]);
    let (e, f, g, h) = ([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    Mesh {
        triangles: vec![
            [a, c, b],
            [a, d, c],
            [e, f, g],
            [e, g, h],
            [a, b, f],
            [a, f, e],
            [b, c, g],
            [b, g, f],
            [c, d, h],
            [c, h, g],
            [d, a, e],
            [d, e, h],
        ],
    }
}

#[test]
fn dense_sparse_grid_cells_get_no_gap_fill() {
    // Weight at 60% toughness lays a 34% grid with cells about 1.8 mm across.
    // The void fill used to read each cell as a missed gap and bead it.
    let response = slice_configured(
        &block(80.0, 80.0, 120.0, 120.0, 10.0),
        &BlendMode::Weight { toughness: 0.6 },
        &profile(),
        &SliceSettings {
            layer_height: 0.25,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    let layer = response
        .layers
        .iter()
        .find(|l| (l.z - 5.0).abs() < 1e-6)
        .expect("layer at Z 5.0");
    let count = |kind: &str| layer.paths.iter().filter(|p| p.kind == kind).count();
    assert_eq!((count("sparse"), count("gap-fill")), (16, 0));
    let mut runs = std::collections::BTreeMap::new();
    let mut at_z5 = false;
    for line in response.gcode.lines() {
        if line.starts_with(";LAYER:") {
            at_z5 = line.contains(" Z:5.000 ");
        } else if let Some(kind) = line.strip_prefix("; TYPE:").filter(|_| at_z5) {
            *runs.entry(kind).or_insert(0) += 1;
        }
    }
    assert_eq!(
        runs,
        std::collections::BTreeMap::from([("INNER", 3), ("OUTER", 1), ("SPARSE", 16)])
    );
    assert_eq!(
        layer.note,
        "toughness walls=4 infill=34% grid 83mm/s h=0.250"
    );
}

#[test]
fn a_bridge_deck_prints_a_bottom_skin_over_the_span() {
    // Two 8 mm pillars carry a 2 mm deck from Z 8. The deck's first layer
    // hangs over the 14 mm gap between them, and only there is it skin: over
    // the pillars the deck is the inside of the part, and any sparse fill it
    // prints stays over them.
    for strategy in [StrategyId::Speed, StrategyId::Toughness] {
        let response = slice_configured(
            &bridge_span(),
            &BlendMode::Single { strategy },
            &profile(),
            &SliceSettings {
                baseline: false,
                ..SliceSettings::default()
            },
        )
        .unwrap();
        let layer = response
            .layers
            .iter()
            .find(|l| (l.z - 8.2).abs() < 1e-6)
            .expect("layer at Z 8.2");
        let sparse_over_span = layer
            .paths
            .iter()
            .filter(|p| p.kind == "sparse")
            .flat_map(|p| p.pts.iter())
            .filter(|q| q[0] > 8.5 && q[0] < 21.5)
            .count();
        let along: Vec<bool> = (9..=21).map(|x| covered(layer, x as f64, 8.0)).collect();
        let across: Vec<bool> = (5..=11).map(|y| covered(layer, 15.0, y as f64)).collect();
        assert_eq!(
            (sparse_over_span, along, across),
            (0, vec![true; 13], vec![true; 7]),
            "{strategy:?} {}",
            layer.note
        );
    }
}

#[test]
fn printer_profile_keeps_cost_and_bed_when_fields_are_absent() {
    let parsed: lime_slice_core::PrinterProfile =
        serde_json::from_str(r#"{"name":"bench","nozzleDiameter":0.4,"filamentDiameter":1.75,"nozzleTemp":200,"bedTemp":60,"bedX":220,"bedY":220}"#).unwrap();
    assert!((parsed.max_accel - 10_000.0).abs() < 1e-6);
    assert!((parsed.filament_cost_per_kg - 20.0).abs() < 1e-6);
    assert!((parsed.bed_z - 250.0).abs() < 1e-6);
}

fn audit(mesh: &Mesh) -> lime_slice_core::SliceAudit {
    lime_slice_core::audit_slice(
        mesh,
        &speed_mode(),
        &SliceSettings {
            include_gcode: false,
            baseline: false,
            ..SliceSettings::default()
        },
        0.4,
    )
    .unwrap()
}

#[test]
fn a_hole_in_the_mesh_does_not_drop_the_layer() {
    let mut mesh = cylinder(10.0, 10.0, 64);
    // Remove one side quad: a 1 mm slot through every layer.
    mesh.triangles.drain(0..2);
    let report = audit(&mesh);
    let want = std::f64::consts::PI * 100.0 * 10.0;
    let got = report.sliced_volume_mm3;
    assert!(
        (got - want).abs() / want < 0.02,
        "sliced {got:.0} mm3, a closed cylinder is {want:.0} mm3"
    );
    assert_eq!(report.dropped_chains, 0);
    assert_eq!(report.repaired_layers, report.layers);
    let reply = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            include_gcode: false,
            include_preview: false,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert_eq!(reply.mesh.repaired_layers, report.repaired_layers);
    assert_eq!(reply.mesh.dropped_chains, report.dropped_chains);
    assert_eq!(reply.warnings.len(), 1);
    assert_eq!(reply.warnings[0].code, "mesh-repair");
    assert_eq!(reply.warnings[0].repaired_layers, report.repaired_layers);
    assert_eq!(reply.warnings[0].dropped_chains, report.dropped_chains);
    assert!(
        (reply.warnings[0].bridged_mm - report.bridged_mm).abs() < 1e-6,
        "warning bridged {:.3} mm, audit bridged {:.3} mm",
        reply.warnings[0].bridged_mm,
        report.bridged_mm
    );
    assert!(!reply.gcode.contains("mesh-repair"));
    // One chord of a 64-gon, r = 10: 2·10·sin(π/64) ≈ 0.981 mm, every layer.
    let per_layer = report.bridged_mm / report.layers as f64;
    assert!(
        (per_layer - 0.981).abs() < 0.02,
        "slot was bridged {per_layer:.3} mm per layer, bridged {:.2} mm over {} layers",
        report.bridged_mm,
        report.layers
    );
}

/// Two open sheets 1.5 mm apart. That is an articulation gap, not a mesh hole:
/// closing it would invent one wall across the opening.
#[test]
fn open_chains_1_5mm_apart_stay_open() {
    let mut tris = Vec::new();
    open_sheet(&mut tris, 0.0, 8.0, 0.0, 0.0, 4.0);
    open_sheet(&mut tris, 0.0, 8.0, 1.5, 0.0, 4.0);
    let mesh = Mesh { triangles: tris };
    let report = audit(&mesh);
    assert_eq!(
        report.repaired_layers, 0,
        "1.5 mm gap was fused into a wall"
    );
    assert_eq!(
        report.bridged_mm, 0.0,
        "bridged {:.3} mm across the gap",
        report.bridged_mm
    );
    assert!(
        report.sliced_volume_mm3 < 1.0,
        "invented {:.1} mm3 of wall across a 1.5 mm opening",
        report.sliced_volume_mm3
    );
    assert!(
        report.dropped_chains > 0,
        "the open chains were not left open"
    );
    let reply = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            include_gcode: false,
            include_preview: false,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert_eq!(reply.mesh.repaired_layers, 0);
    assert!(reply.mesh.dropped_chains > 0);
    assert_eq!(reply.warnings.len(), 1);
    assert_eq!(reply.warnings[0].code, "mesh-repair");
    assert_eq!(reply.warnings[0].repaired_layers, 0);
    assert_eq!(reply.warnings[0].bridged_mm, 0.0);
    assert_eq!(reply.warnings[0].dropped_chains, reply.mesh.dropped_chains);
    assert!(!reply.gcode.contains("mesh-repair"));
}

fn open_sheet(tris: &mut Vec<[[f64; 3]; 3]>, x0: f64, x1: f64, y: f64, z0: f64, z1: f64) {
    tris.push([[x0, y, z0], [x1, y, z0], [x1, y, z1]]);
    tris.push([[x0, y, z0], [x1, y, z1], [x0, y, z1]]);
}

#[test]
fn a_shell_inside_another_is_solid_not_a_hole() {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 20.0, 20.0, 10.0);
    add_box(&mut tris, 5.0, 5.0, 0.0, 15.0, 15.0, 10.0);
    add_box(&mut tris, 10.0, 10.0, 0.0, 30.0, 18.0, 10.0);
    let report = audit(&Mesh { triangles: tris });
    // 20×20 plus the 10×8 part of the third box outside the first.
    let want = (400.0 + 80.0) * 10.0;
    let got = report.sliced_volume_mm3;
    assert!(
        (got - want).abs() / want < 0.01,
        "sliced {got:.0} mm3, the union is {want:.0} mm3"
    );
    assert_eq!(report.support_mm3, 0.0);
}

#[test]
fn a_ramp_gets_no_top_skin_under_its_lowest_edge() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples/slope_ramp.stl");
    let mesh = load_mesh("slope_ramp.stl", &std::fs::read(path).unwrap()).unwrap();
    let response = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            include_gcode: false,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    // The roof starts at Z 8 along X = 0. The layers just under it are closed by
    // their walls; a whole-layer top skin there means the Z 8 cut lost a corner.
    let tops: Vec<f64> = response
        .layers
        .iter()
        .filter(|l| l.z > 7.0 && l.z < 8.1 && l.paths.iter().any(|p| p.kind == "top"))
        .map(|l| l.z)
        .collect();
    assert_eq!(tops, Vec::<f64>::new());
}

#[test]
fn tree_trunks_always_stand_on_something() {
    for strategy in [StrategyId::Speed, StrategyId::Toughness] {
        let report = lime_slice_core::audit_slice(
            &ledge(),
            &BlendMode::Single { strategy },
            &SliceSettings {
                supports: true,
                support_style: lime_slice_core::SupportStyle::Tree,
                include_gcode: false,
                baseline: false,
                ..SliceSettings::default()
            },
            0.4,
        )
        .unwrap();
        assert!(report.support_mm3 > 100.0, "{strategy:?} grew no tree");
        assert_eq!(
            report.support_floating_mm3, 0.0,
            "{strategy:?} trunk printed over air on {} layers, worst {:?}",
            report.floating_layers, report.worst_floating
        );
        assert_eq!(report.support_inside_mm3, 0.0);
    }
}

fn feature_grams(response: &lime_slice_core::SliceResponse, kind: &str) -> f64 {
    response
        .estimate
        .by_feature
        .iter()
        .find(|row| row.kind == kind)
        .map(|row| row.filament_g)
        .unwrap_or(0.0)
}

fn support_settings() -> SliceSettings {
    SliceSettings {
        supports: true,
        support_style: lime_slice_core::SupportStyle::Tree,
        support_angle: 45.0,
        branch_angle: 40.0,
        tip_diameter: 0.8,
        trunk_diameter: 4.2,
        baseline: false,
        ..SliceSettings::default()
    }
}

/// Rotate around Y, then drop the lowest vertex onto the bed.
fn tilt_on_bed(mesh: &Mesh, deg: f64) -> Mesh {
    let (min, max) = mesh.bounds().unwrap();
    let pivot = [
        (min[0] + max[0]) * 0.5,
        (min[1] + max[1]) * 0.5,
        (min[2] + max[2]) * 0.5,
    ];
    let a = deg.to_radians();
    let (s, c) = (a.sin(), a.cos());
    let mut posed = mesh.rigid_move(&[c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c], pivot, pivot);
    posed.settle_on_bed();
    posed
}

fn side_support_mm(response: &lime_slice_core::SliceResponse, axis: Axis, at: f64) -> (f64, f64) {
    let mut low = 0.0;
    let mut high = 0.0;
    for layer in &response.layers {
        for path in &layer.paths {
            if path.kind != "support" {
                continue;
            }
            for w in path.pts.windows(2) {
                let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                let coord = match axis {
                    Axis::X => mid[0],
                    Axis::Y => mid[1],
                };
                let len = (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]);
                if coord < at {
                    low += len;
                } else {
                    high += len;
                }
            }
        }
    }
    (low, high)
}

/// Organic trunks stand in the air beside the layer outline. By-region used to
/// clip them to that outline and leave the interface printing alone.
#[test]
fn region_blend_emits_organic_trunks_like_speed() {
    let flat = ledge();
    let steep = tilt_on_bed(&flat, 55.0);
    let mut failures = Vec::new();
    let cases = [
        ("ledge", &flat, Axis::X, 36.0),
        ("ledge-y", &flat, Axis::Y, 12.0),
        ("steep", &steep, Axis::X, {
            let (min, max) = steep.bounds().unwrap();
            (min[0] + max[0]) * 0.5
        }),
    ];
    for (name, mesh, axis, at) in cases {
        let settings = support_settings();
        let speed = slice_configured(mesh, &speed_mode(), &profile(), &settings).unwrap();
        let tough = slice_configured(
            mesh,
            &BlendMode::Single {
                strategy: StrategyId::Toughness,
            },
            &profile(),
            &settings,
        )
        .unwrap();
        let region = slice_configured(
            mesh,
            &BlendMode::ByRegion { axis, at_mm: at },
            &profile(),
            &settings,
        )
        .unwrap();
        let sg = feature_grams(&speed, "support");
        let rg = feature_grams(&region, "support");
        let tg = feature_grams(&tough, "support");
        let si = feature_grams(&speed, "support-interface");
        let ri = feature_grams(&region, "support-interface");
        let (low_mm, high_mm) = side_support_mm(&region, axis, at);
        let (speed_low, speed_high) = side_support_mm(&speed, axis, at);
        let (tough_low, tough_high) = side_support_mm(&tough, axis, at);
        eprintln!(
            "{name} at {at:.1} support g  speed {sg:.3}  region {rg:.3}  tough {tg:.3}   interface g  speed {si:.3}  region {ri:.3}  tough {:.3}   trunk mm speed {speed_low:.0}/{speed_high:.0}  region {low_mm:.0}/{high_mm:.0}  tough {tough_low:.0}/{tough_high:.0}",
            feature_grams(&tough, "support-interface")
        );
        if name == "steep" {
            if let Ok(dir) = std::env::var("LIME_SUPPORT_PLOT") {
                let dir = PathBuf::from(dir);
                let _ = std::fs::create_dir_all(&dir);
                write_support_svg(&dir.join("steep-speed.svg"), &speed, "Speed");
                write_support_svg(&dir.join("steep-region.svg"), &region, "By region");
                write_support_svg(&dir.join("steep-tough.svg"), &tough, "Toughness");
            }
        }
        if !speed.sanity.ok {
            failures.push(format!("{name} speed {:?}", speed.sanity.notes));
        }
        if !region.sanity.ok {
            failures.push(format!("{name} region {:?}", region.sanity.notes));
        }
        if rg <= sg * 0.5 {
            failures.push(format!(
                "{name}: by-region trunks {rg:.3} g, speed trunks {sg:.3} g"
            ));
        }
        if ri <= si * 0.4 {
            failures.push(format!(
                "{name}: by-region interface {ri:.3} g, speed interface {si:.3} g"
            ));
        }
        if speed_low > 80.0 && low_mm <= speed_low * 0.35 {
            failures.push(format!(
                "{name}: low-side trunks {low_mm:.0} mm vs speed {speed_low:.0} mm"
            ));
        }
        if speed_high > 80.0 && high_mm <= speed_high * 0.35 {
            failures.push(format!(
                "{name}: high-side trunks {high_mm:.0} mm vs speed {speed_high:.0} mm"
            ));
        }
    }
    let grid = SliceSettings {
        support_style: lime_slice_core::SupportStyle::Grid,
        ..support_settings()
    };
    let grid_speed = slice_configured(&flat, &speed_mode(), &profile(), &grid).unwrap();
    let grid_region = slice_configured(
        &flat,
        &BlendMode::ByRegion {
            axis: Axis::Y,
            at_mm: 12.0,
        },
        &profile(),
        &grid,
    )
    .unwrap();
    let grid_sg = feature_grams(&grid_speed, "support");
    let grid_rg = feature_grams(&grid_region, "support");
    eprintln!("ledge-y grid support g  speed {grid_sg:.3}  region {grid_rg:.3}");
    if grid_rg <= grid_sg * 0.5 {
        failures.push(format!(
            "grid columns {grid_rg:.3} g vs speed {grid_sg:.3} g"
        ));
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn a_newer_slice_stops_the_older_one_mid_plan() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples/lime_hull.stl");
    let mesh = load_mesh("lime_hull.stl", &std::fs::read(path).unwrap()).unwrap();
    let settings = |job| SliceSettings {
        include_gcode: false,
        baseline: false,
        job,
        ..SliceSettings::default()
    };
    let started = std::time::Instant::now();
    let full = slice_configured(
        &mesh,
        &tough_mode(),
        &profile(),
        &settings(lime_slice_core::Job::default()),
    );
    assert!(full.is_ok());
    let full_ms = started.elapsed().as_secs_f64() * 1000.0;

    let old = lime_slice_core::Job::start();
    let worker = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let out = slice_configured(&mesh, &tough_mode(), &profile(), &settings(old));
        (out.map(|_| ()), started.elapsed().as_secs_f64() * 1000.0)
    });
    std::thread::sleep(std::time::Duration::from_millis(20));
    let newer = lime_slice_core::Job::start();
    let (out, ms) = worker.join().unwrap();
    assert_eq!(out, Err("cancelled".to_string()));
    assert!(
        ms < full_ms * 0.8,
        "stale slice ran {ms:.0} ms of {full_ms:.0} ms"
    );
    assert!(!newer.cancelled());
}

#[test]
fn every_sample_audits_clean() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples");
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        // dragon_2_5.stl is checked in. dragon_2_5_headlines audits it, opt-in.
        if name == "dragon_2_5.stl" || !name.ends_with(".stl") {
            continue;
        }
        let mesh = load_mesh(&name, &std::fs::read(&path).unwrap()).unwrap();
        for (label, style) in [
            ("grid", lime_slice_core::SupportStyle::Grid),
            ("tree", lime_slice_core::SupportStyle::Tree),
        ] {
            let report = lime_slice_core::audit_slice(
                &mesh,
                &tough_mode(),
                &SliceSettings {
                    supports: true,
                    support_style: style,
                    include_gcode: false,
                    baseline: false,
                    ..SliceSettings::default()
                },
                0.4,
            )
            .unwrap();
            let coverage = report.sliced_volume_mm3 / report.mesh_volume_mm3;
            assert!(
                (coverage - 1.0).abs() < 0.005,
                "{name} {label}: sliced {coverage:.4} of the mesh volume"
            );
            assert_eq!(report.missing_mm3, 0.0, "{name} {label} lost contour area");
            assert_eq!(report.dropped_chains, 0, "{name} {label} dropped a chain");
            assert_eq!(
                report.support_inside_mm3, 0.0,
                "{name} {label} put support inside the part"
            );
            assert_eq!(
                report.support_floating_mm3, 0.0,
                "{name} {label} printed support over air, worst {:?}",
                report.worst_floating
            );
            assert!(
                report.unskinned_top_mm2 < 0.5,
                "{name} {label} left {:.2} mm2 of top without skin",
                report.unskinned_top_mm2
            );
        }
    }
}

/// Edges owned by one welded face. Welding matches the contour index: identical
/// coordinates share a vertex, and a collapsed face is dropped.
fn open_edge_count(mesh: &Mesh) -> usize {
    use std::collections::HashMap;
    let mut ids: HashMap<[u64; 3], u32> = HashMap::new();
    let mut next = 0u32;
    let mut faces = Vec::with_capacity(mesh.triangles.len());
    for tri in &mesh.triangles {
        let mut face = [0u32; 3];
        for (slot, v) in face.iter_mut().zip(tri.iter()) {
            let bits = [v[0].to_bits(), v[1].to_bits(), v[2].to_bits()];
            *slot = *ids.entry(bits).or_insert_with(|| {
                let id = next;
                next += 1;
                id
            });
        }
        if face[0] != face[1] && face[1] != face[2] && face[0] != face[2] {
            faces.push(face);
        }
    }
    let mut uses: HashMap<(u32, u32), u32> = HashMap::new();
    for face in faces {
        for (a, b) in [(face[0], face[1]), (face[1], face[2]), (face[2], face[0])] {
            let key = if a < b { (a, b) } else { (b, a) };
            *uses.entry(key).or_default() += 1;
        }
    }
    uses.values().filter(|count| **count == 1).count()
}

// Checked-in Dragon 2.5. Default `cargo test` ignores this.
//   cargo test -p lime-slice-core --release -- dragon_2_5_headlines --ignored --nocapture
// Same presets as `slice --blend speed|toughness --supports` (tree is the default style).
// Prints core ms, coverage, bridged mm, inside, floating, unskinned, and open skin.
#[test]
#[ignore = "opt-in dragon_2_5: samples/dragon_2_5.stl stays out of the default suite"]
fn dragon_2_5_headlines() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples/dragon_2_5.stl");
    if !path.is_file() {
        eprintln!("skip dragon_2_5: samples/dragon_2_5.stl is missing");
        return;
    }
    let mesh = load_mesh("dragon_2_5.stl", &std::fs::read(&path).unwrap()).unwrap();
    println!(
        "dragon_2_5 open edges {}  triangles {}",
        open_edge_count(&mesh),
        mesh.triangle_count()
    );
    let nozzle = profile().nozzle_diameter;
    for (label, blend) in [("speed", speed_mode()), ("toughness", tough_mode())] {
        let settings = SliceSettings {
            supports: true,
            support_style: lime_slice_core::SupportStyle::Tree,
            include_gcode: false,
            include_preview: false,
            baseline: false,
            ..SliceSettings::default()
        };
        let response = slice_configured(&mesh, &blend, &profile(), &settings).unwrap();
        let report = lime_slice_core::audit_slice(&mesh, &blend, &settings, nozzle).unwrap();
        let coverage = report.sliced_volume_mm3 / report.mesh_volume_mm3.max(1e-9) * 100.0;
        println!(
            "dragon_2_5 {label}  core {:.2} ms  coverage {coverage:.1}%  bridged {:.1} mm  inside {:.2} mm3  floating {:.2} mm3  unskinned {:.1} mm2  open skin {:.1} mm2",
            response.core_ms,
            report.bridged_mm,
            report.support_inside_mm3,
            report.support_floating_mm3,
            report.unskinned_top_mm2,
            report.open_skin_mm2,
        );
    }
}

/// Steep pose of the checked-in dragon, split through the middle. Opt-in: the
/// mesh is large. Prints support grams for speed, by-region, and toughness.
///   cargo test -p lime-slice-core --release --test integration slice_cube::dragon_region_organic_supports -- --ignored --nocapture
#[test]
#[ignore = "opt-in dragon_2_5 region supports"]
fn dragon_region_organic_supports() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples/dragon_2_5.stl");
    if !path.is_file() {
        eprintln!("skip dragon_2_5: samples/dragon_2_5.stl is missing");
        return;
    }
    let mesh = load_mesh("dragon_2_5.stl", &std::fs::read(&path).unwrap()).unwrap();
    let steep = tilt_on_bed(&mesh, 55.0);
    let (min, max) = steep.bounds().unwrap();
    let at = (min[0] + max[0]) * 0.5;
    eprintln!(
        "dragon steep bounds x {:.1}..{:.1} y {:.1}..{:.1} z {:.1}..{:.1} split x {at:.1}",
        min[0], max[0], min[1], max[1], min[2], max[2]
    );
    let settings = SliceSettings {
        include_gcode: true,
        include_preview: true,
        ..support_settings()
    };
    let speed = slice_configured(&steep, &speed_mode(), &profile(), &settings).unwrap();
    let region = slice_configured(
        &steep,
        &BlendMode::ByRegion {
            axis: Axis::X,
            at_mm: at,
        },
        &profile(),
        &settings,
    )
    .unwrap();
    let tough = slice_configured(
        &steep,
        &BlendMode::Single {
            strategy: StrategyId::Toughness,
        },
        &profile(),
        &settings,
    )
    .unwrap();
    let sg = feature_grams(&speed, "support");
    let rg = feature_grams(&region, "support");
    let tg = feature_grams(&tough, "support");
    let si = feature_grams(&speed, "support-interface");
    let ri = feature_grams(&region, "support-interface");
    let (speed_low, speed_high) = side_support_mm(&speed, Axis::X, at);
    let (low_mm, high_mm) = side_support_mm(&region, Axis::X, at);
    eprintln!(
        "dragon steep support g  speed {sg:.3}  region {rg:.3}  tough {tg:.3}   interface g  speed {si:.3}  region {ri:.3}   trunk mm speed {speed_low:.0}/{speed_high:.0}  region {low_mm:.0}/{high_mm:.0}"
    );
    if let Ok(dir) = std::env::var("LIME_SUPPORT_PLOT") {
        let dir = PathBuf::from(dir);
        let _ = std::fs::create_dir_all(&dir);
        write_support_svg(&dir.join("dragon-speed.svg"), &speed, "speed");
        write_support_svg(&dir.join("dragon-region.svg"), &region, "by region");
    }
    assert!(
        rg > sg * 0.5,
        "dragon by-region trunks {rg:.3} g, speed {sg:.3} g"
    );
    assert!(
        ri > si * 0.4,
        "dragon by-region interface {ri:.3} g, speed {si:.3} g"
    );
    if speed_low > 200.0 {
        assert!(
            low_mm > speed_low * 0.35,
            "dragon low trunks {low_mm:.0} vs speed {speed_low:.0}"
        );
    }
    if speed_high > 200.0 {
        assert!(
            high_mm > speed_high * 0.35,
            "dragon high trunks {high_mm:.0} vs speed {speed_high:.0}"
        );
    }
}

fn write_support_svg(
    path: &std::path::Path,
    response: &lime_slice_core::SliceResponse,
    title: &str,
) {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    let mut grow = |x: f64, z: f64| {
        min[0] = min[0].min(x);
        min[1] = min[1].min(z);
        max[0] = max[0].max(x);
        max[1] = max[1].max(z);
    };
    for layer in &response.layers {
        for p in &layer.paths {
            if !matches!(p.kind.as_str(), "support" | "support-interface") {
                continue;
            }
            for pt in &p.pts {
                grow(pt[0], layer.z);
            }
        }
    }
    if !min[0].is_finite() {
        return;
    }
    let pad = 4.0;
    min[0] -= pad;
    min[1] -= pad;
    max[0] += pad;
    max[1] += pad;
    let width = 960.0;
    let height = 640.0;
    let span_x = (max[0] - min[0]).max(1.0);
    let span_z = (max[1] - min[1]).max(1.0);
    let scale = ((width - 40.0) / span_x).min((height - 50.0) / span_z);
    let map = |x: f64, z: f64| {
        (
            20.0 + (x - min[0]) * scale,
            height - 24.0 - (z - min[1]) * scale,
        )
    };
    let mut body = String::new();
    for kind in ["support-interface", "support"] {
        for layer in &response.layers {
            for p in &layer.paths {
                if p.kind != kind {
                    continue;
                }
                let color = match kind {
                    "support" => "#3b6fd6",
                    "support-interface" => "#b07ad6",
                    _ => "#c8c8c8",
                };
                let width_px = if kind == "outer" { 0.4 } else { 1.1 };
                let mut d = String::new();
                for (i, pt) in p.pts.iter().enumerate() {
                    let (sx, sy) = map(pt[0], layer.z);
                    d.push_str(&format!(
                        "{}{:.1} {:.1} ",
                        if i == 0 { "M" } else { "L" },
                        sx,
                        sy
                    ));
                }
                body.push_str(&format!(
                "<path d=\"{d}\" fill=\"none\" stroke=\"{color}\" stroke-width=\"{width_px}\" stroke-linejoin=\"round\"/>\n"
            ));
            }
        }
    }
    let (x0, y0) = map(0.0, 0.0);
    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\">\n<rect width=\"100%\" height=\"100%\" fill=\"#f7f4ef\"/>\n<text x=\"16\" y=\"22\" font-family=\"sans-serif\" font-size=\"16\">{title}</text>\n{body}<line x1=\"20\" y1=\"{y0:.1}\" x2=\"{width}\" y2=\"{y0:.1}\" stroke=\"#222\" stroke-width=\"1\"/>\n<line x1=\"{x0:.1}\" y1=\"0\" x2=\"{x0:.1}\" y2=\"{height}\" stroke=\"#bbb\" stroke-width=\"0.5\"/>\n</svg>\n"
    );
    let _ = std::fs::write(path, svg);
}

/// A body with a thin wing tilted up and away from it, like the dragon's.
/// Trunks under the wing squeeze between the body and the wing's low edge.
fn winged_body() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 12.0, 12.0, 22.0);
    let (x0, x1, y0, y1) = (12.0, 52.0, -4.0, 16.0);
    let (z0, z1, t) = (6.0, 24.0, 1.2);
    let v = [
        [x0, y0, z0],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z0],
        [x0, y0, z0 + t],
        [x1, y0, z1 + t],
        [x1, y1, z1 + t],
        [x0, y1, z0 + t],
    ];
    for (i, j, k) in [
        (0, 2, 1),
        (0, 3, 2),
        (4, 5, 6),
        (4, 6, 7),
        (0, 1, 5),
        (0, 5, 4),
        (3, 7, 6),
        (3, 6, 2),
        (0, 4, 7),
        (0, 7, 3),
        (1, 2, 6),
        (1, 6, 5),
    ] {
        tris.push([v[i], v[j], v[k]]);
    }
    Mesh { triangles: tris }
}

#[test]
fn tree_trunks_beside_a_wing_stand_on_something() {
    for strategy in [StrategyId::Speed, StrategyId::Toughness] {
        let report = lime_slice_core::audit_slice(
            &winged_body(),
            &BlendMode::Single { strategy },
            &SliceSettings {
                supports: true,
                include_gcode: false,
                baseline: false,
                ..SliceSettings::default()
            },
            0.4,
        )
        .unwrap();
        assert!(report.support_mm3 > 100.0, "{strategy:?} grew no tree");
        assert_eq!(
            report.support_floating_mm3, 0.0,
            "{strategy:?} trunk printed over air on {} layers, worst {:?}",
            report.floating_layers, report.worst_floating
        );
        assert_eq!(report.support_inside_mm3, 0.0);
    }
}

fn add_quad(tris: &mut Vec<[[f64; 3]; 3]>, a: [f64; 3], b: [f64; 3], c: [f64; 3], d: [f64; 3]) {
    tris.push([a, b, c]);
    tris.push([a, c, d]);
}

/// Watertight C, notch opening toward +X. 4 mm across, so a ~5 mm seed grid
/// and the bbox centre both miss the solid.
fn add_notch(tris: &mut Vec<[[f64; 3]; 3]>, ox: f64, oy: f64, z0: f64, z1: f64) {
    let p = |x: f64, y: f64, z: f64| [ox + x, oy + y, z];
    // Split where arms meet the bar so every shared edge is one segment.
    let quads = [
        ((0.0, 0.0), (1.2, 0.0), (1.2, 1.2), (0.0, 1.2)),
        ((0.0, 1.2), (1.2, 1.2), (1.2, 2.8), (0.0, 2.8)),
        ((0.0, 2.8), (1.2, 2.8), (1.2, 4.0), (0.0, 4.0)),
        ((1.2, 0.0), (4.0, 0.0), (4.0, 1.2), (1.2, 1.2)),
        ((1.2, 2.8), (4.0, 2.8), (4.0, 4.0), (1.2, 4.0)),
    ];
    for (a, b, c, d) in quads {
        add_quad(
            tris,
            p(a.0, a.1, z1),
            p(b.0, b.1, z1),
            p(c.0, c.1, z1),
            p(d.0, d.1, z1),
        );
        add_quad(
            tris,
            p(a.0, a.1, z0),
            p(d.0, d.1, z0),
            p(c.0, c.1, z0),
            p(b.0, b.1, z0),
        );
    }
    let rim = [
        (0.0, 0.0),
        (1.2, 0.0),
        (4.0, 0.0),
        (4.0, 1.2),
        (1.2, 1.2),
        (1.2, 2.8),
        (4.0, 2.8),
        (4.0, 4.0),
        (1.2, 4.0),
        (0.0, 4.0),
        (0.0, 2.8),
        (0.0, 1.2),
    ];
    for i in 0..rim.len() {
        let a = rim[i];
        let b = rim[(i + 1) % rim.len()];
        add_quad(
            tris,
            p(a.0, a.1, z0),
            p(b.0, b.1, z0),
            p(b.0, b.1, z1),
            p(a.0, a.1, z1),
        );
    }
}

fn notch_beside_a_post() -> Mesh {
    let mut tris = Vec::new();
    add_box(&mut tris, 30.0, 30.0, 0.0, 48.0, 48.0, 2.0);
    add_notch(&mut tris, 0.0, 0.0, 10.0, 12.0);
    Mesh { triangles: tris }
}

#[test]
fn concave_island_interface_is_held_up() {
    let mesh = notch_beside_a_post();
    assert_eq!(open_edge_count(&mesh), 0, "notch prism is not watertight");
    let settings = SliceSettings {
        supports: true,
        support_style: lime_slice_core::SupportStyle::Tree,
        include_gcode: false,
        baseline: false,
        ..SliceSettings::default()
    };
    let response = slice_configured(&mesh, &speed_mode(), &profile(), &settings).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let report =
        lime_slice_core::audit_slice(&mesh, &speed_mode(), &settings, profile().nozzle_diameter)
            .unwrap();
    let notch = |x: f64, y: f64| (0.05..3.95).contains(&x) && (0.05..3.95).contains(&y);
    let iface = response.layers.iter().any(|layer| {
        layer.paths.iter().any(|path| {
            path.kind == "support-interface" && path.pts.iter().any(|p| notch(p[0], p[1]))
        })
    });
    let trunk_layers = response
        .layers
        .iter()
        .filter(|layer| {
            (2.4..9.5).contains(&layer.z)
                && layer.paths.iter().any(|path| {
                    path.kind == "support" && path.pts.iter().any(|p| notch(p[0], p[1]))
                })
        })
        .count();
    assert!(iface, "interface under the notch was dropped");
    assert!(
        trunk_layers > 8,
        "trunk under the notch on {trunk_layers} layers, floating {:.3} mm3 worst {:?}",
        report.support_floating_mm3,
        report.worst_floating
    );
    assert_eq!(
        report.support_floating_mm3, 0.0,
        "orphan interface or trunk, worst {:?}",
        report.worst_floating
    );
    assert_eq!(report.support_inside_mm3, 0.0);
}

#[test]
fn separate_shells_closer_than_the_gap_limit_stay_separate() {
    let mut tris = Vec::new();
    add_box(&mut tris, 0.0, 0.0, 0.0, 10.0, 10.0, 5.0);
    add_box(&mut tris, 11.5, 0.0, 0.0, 21.5, 10.0, 5.0);
    let report = audit(&Mesh { triangles: tris });
    assert_eq!(report.repaired_layers, 0, "closed shells were bridged");
    let want = 2.0 * 100.0 * 5.0;
    assert!(
        (report.sliced_volume_mm3 - want).abs() / want < 0.005,
        "sliced {:.0} mm3, two boxes are {want:.0} mm3",
        report.sliced_volume_mm3
    );
}

fn subdivide_mesh(mesh: &Mesh, times: usize) -> Mesh {
    let mut mesh = mesh.clone();
    for _ in 0..times {
        let mut next = Vec::with_capacity(mesh.triangles.len() * 4);
        for tri in &mesh.triangles {
            let mid = |a: [f64; 3], b: [f64; 3]| {
                [
                    0.5 * (a[0] + b[0]),
                    0.5 * (a[1] + b[1]),
                    0.5 * (a[2] + b[2]),
                ]
            };
            let m01 = mid(tri[0], tri[1]);
            let m12 = mid(tri[1], tri[2]);
            let m20 = mid(tri[2], tri[0]);
            next.push([tri[0], m01, m20]);
            next.push([m01, tri[1], m12]);
            next.push([m20, m12, tri[2]]);
            next.push([m01, m12, m20]);
        }
        mesh.triangles = next;
    }
    mesh
}

fn uv_sphere(stacks: usize, slices: usize, radius: f64) -> Mesh {
    let mut verts = vec![[0.0, 0.0, radius * 2.0]];
    for i in 1..stacks {
        let phi = std::f64::consts::PI * i as f64 / stacks as f64;
        let z = radius * phi.cos() + radius;
        let rr = radius * phi.sin();
        for j in 0..slices {
            let th = std::f64::consts::TAU * j as f64 / slices as f64;
            verts.push([rr * th.cos(), rr * th.sin(), z]);
        }
    }
    let south = verts.len();
    verts.push([0.0, 0.0, 0.0]);
    let at = |i: usize, j: usize| 1 + (i - 1) * slices + (j % slices);
    let mut triangles = Vec::new();
    for j in 0..slices {
        triangles.push([verts[0], verts[at(1, j)], verts[at(1, j + 1)]]);
    }
    for i in 1..stacks - 1 {
        for j in 0..slices {
            let a = at(i, j);
            let b = at(i, j + 1);
            let c = at(i + 1, j + 1);
            let d = at(i + 1, j);
            triangles.push([verts[a], verts[b], verts[c]]);
            triangles.push([verts[a], verts[c], verts[d]]);
        }
    }
    for j in 0..slices {
        triangles.push([
            verts[at(stacks - 1, j + 1)],
            verts[at(stacks - 1, j)],
            verts[south],
        ]);
    }
    Mesh { triangles }
}

#[test]
fn a_dense_sphere_is_cut_whole_and_its_outlines_simplified() {
    let dense = uv_sphere(24, 180, 12.0);
    let response = slice_configured(
        &dense,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            include_gcode: false,
            baseline: false,
            include_preview: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    assert_eq!(response.mesh.triangles, dense.triangle_count());
    assert!(
        response.sanity.layers > 50,
        "layers {}",
        response.sanity.layers
    );
    assert!((response.mesh.outline_tolerance_mm - 0.025).abs() < 1e-9);
    assert!(response.estimate.filament_g > 0.5);
}

/// A tube around the Z axis from `z0` to `z1`, `segments` facets round.
/// `r_in == 0` makes a solid cylinder.
fn tube(r_in: f64, r_out: f64, z0: f64, z1: f64, segments: usize) -> Vec<[[f64; 3]; 3]> {
    let at = |r: f64, i: usize, z: f64| {
        let t = std::f64::consts::TAU * (i % segments) as f64 / segments as f64;
        [r * t.cos(), r * t.sin(), z]
    };
    let mut tris = Vec::new();
    for i in 0..segments {
        let (a0, a1) = (at(r_out, i, z0), at(r_out, i + 1, z0));
        let (b0, b1) = (at(r_out, i, z1), at(r_out, i + 1, z1));
        tris.push([a0, a1, b1]);
        tris.push([a0, b1, b0]);
        if r_in > 0.0 {
            let (c0, c1) = (at(r_in, i, z0), at(r_in, i + 1, z0));
            let (d0, d1) = (at(r_in, i, z1), at(r_in, i + 1, z1));
            tris.push([c0, d1, c1]);
            tris.push([c0, d0, d1]);
            tris.push([c0, c1, a1]);
            tris.push([c0, a1, a0]);
            tris.push([d0, b1, d1]);
            tris.push([d0, b0, b1]);
        } else {
            tris.push([[0.0, 0.0, z0], a1, a0]);
            tris.push([[0.0, 0.0, z1], b0, b1]);
        }
    }
    tris
}

#[test]
fn a_print_in_place_clearance_stays_open() {
    let mut triangles = tube(0.0, 3.0, 0.0, 4.0, 720);
    triangles.extend(tube(3.12, 5.0, 0.0, 4.0, 720));
    let joint = Mesh { triangles };
    let response = slice_configured(
        &joint,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            include_gcode: false,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    for layer in &response.layers {
        let outers = layer.paths.iter().filter(|p| p.kind == "outer").count();
        assert_eq!(
            outers, 3,
            "layer {} fused the 0.12 mm clearance: {outers} outer walls",
            layer.index
        );
    }
}

#[test]
fn a_dense_overhang_still_gets_support() {
    let dense = subdivide_mesh(&ledge(), 4);
    let settings = SliceSettings {
        supports: true,
        support_style: lime_slice_core::SupportStyle::Tree,
        include_gcode: false,
        baseline: false,
        ..SliceSettings::default()
    };
    let response = slice_configured(&dense, &speed_mode(), &profile(), &settings).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let supported = response.layers.iter().any(|layer| {
        layer
            .paths
            .iter()
            .any(|path| path.kind == "support" || path.kind == "support-interface")
    });
    assert!(supported, "the dense ledge lost its support");
    let report =
        lime_slice_core::audit_slice(&dense, &speed_mode(), &settings, profile().nozzle_diameter)
            .unwrap();
    assert!(
        report.support_mm3 > 1.0,
        "support volume {}",
        report.support_mm3
    );
    assert_eq!(
        report.support_floating_mm3, 0.0,
        "{:?}",
        report.worst_floating
    );
    assert_eq!(report.support_inside_mm3, 0.0);
    let coverage = report.sliced_volume_mm3 / report.mesh_volume_mm3;
    assert!(
        (coverage - 1.0).abs() < 0.02,
        "dense ledge coverage {coverage:.4}"
    );
}

#[test]
fn stage_times_cover_plan_and_emit() {
    let settings = SliceSettings {
        include_preview: false,
        baseline: false,
        ..SliceSettings::default()
    };
    let response = slice_configured(&cube(), &speed_mode(), &profile(), &settings).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let stages = response.stages;
    assert!(stages.toolpath_ms > 0.0, "{stages:?}");
    assert!(stages.emit_ms > 0.0, "{stages:?}");
    assert!(stages.order_ms > 0.0 && stages.comb_ms > 0.0, "{stages:?}");
    assert!(stages.contour_ms >= 0.0 && stages.support_ms >= 0.0);
    let named = stages.contour_ms
        + stages.support_ms
        + stages.toolpath_ms
        + stages.order_ms
        + stages.comb_ms
        + stages.emit_ms;
    assert!(
        named <= response.core_ms + 0.05,
        "stages {named:.3} ms exceed core {:.3} ms ({stages:?})",
        response.core_ms
    );
}

/// Outline simplification on against off. Not part of the default suite.
///   cargo test -p lime-slice-core --release -- outline_simplify_bench --ignored --nocapture
#[test]
#[ignore = "opt-in dense mesh bench"]
fn outline_simplify_bench() {
    let on = SliceSettings {
        include_gcode: false,
        include_preview: false,
        baseline: false,
        supports: true,
        ..SliceSettings::default()
    };
    let off = SliceSettings {
        simplify: false,
        ..on.clone()
    };
    let report = |label: &str, mesh: &Mesh| {
        let raw = slice_configured(mesh, &speed_mode(), &profile(), &off).unwrap();
        let cut = slice_configured(mesh, &speed_mode(), &profile(), &on).unwrap();
        eprintln!(
            "{label:<24} {:>8} tris  core {:.0} -> {:.0} ms  supports {:.0} -> {:.0} ms  filament {:.2} -> {:.2} g  print {:.0} -> {:.0} s",
            mesh.triangle_count(),
            raw.core_ms,
            cut.core_ms,
            raw.stages.support_ms,
            cut.stages.support_ms,
            raw.estimate.filament_g,
            cut.estimate.filament_g,
            raw.estimate.seconds,
            cut.estimate.seconds
        );
    };
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples");
    for name in ["lime_hull.stl", "dragon_2_5.stl"] {
        match std::fs::read(root.join(name)) {
            Ok(bytes) => report(name, &load_mesh(name, &bytes).unwrap()),
            Err(_) => eprintln!("skip {name}: missing"),
        }
    }
    report("sphere ~450k", &uv_sphere(450, 500, 30.0));
}

#[test]
fn a_pose_moves_the_mesh_before_slicing() {
    let quiet = SliceSettings {
        include_gcode: false,
        include_preview: false,
        baseline: false,
        supports: false,
        ..SliceSettings::default()
    };
    let first = slice_configured(&cube(), &speed_mode(), &profile(), &quiet).unwrap();
    let c = std::f64::consts::FRAC_1_SQRT_2;
    let posed = SliceSettings {
        pose: Some(RigidPose {
            rotation: [c, -c, 0.0, c, c, 0.0, 0.0, 0.0, 1.0],
            pivot: [10.0, 10.0, 10.0],
            translation: [10.0, 10.0, 10.0],
        }),
        ..quiet
    };
    let turned = slice_configured(&cube(), &speed_mode(), &profile(), &posed).unwrap();
    assert!(turned.sanity.ok, "{:?}", turned.sanity.notes);
    assert!(
        (turned.mesh.min[1] - first.mesh.min[1]).abs() > 1.0,
        "45° pose left the bounds unchanged: {:?} vs {:?}",
        turned.mesh.min,
        first.mesh.min
    );
}

/// Length of printed part bead inside radius `r` of the origin, over every layer.
fn bead_inside_radius(response: &lime_slice_core::SliceResponse, r: f64) -> f64 {
    let mut inside = 0.0;
    for layer in &response.layers {
        for path in layer
            .paths
            .iter()
            .filter(|p| !p.kind.starts_with("support") && p.kind != "skirt")
        {
            for w in path.pts.windows(2) {
                let len = ((w[1][0] - w[0][0]).powi(2) + (w[1][1] - w[0][1]).powi(2)).sqrt();
                let steps = (len / 0.1).ceil().max(1.0) as usize;
                for k in 0..steps {
                    let t = (k as f64 + 0.5) / steps as f64;
                    let p = [
                        w[0][0] + (w[1][0] - w[0][0]) * t,
                        w[0][1] + (w[1][1] - w[0][1]) * t,
                    ];
                    if p[0].hypot(p[1]) < r {
                        inside += len / steps as f64;
                    }
                }
            }
        }
    }
    inside
}

#[test]
fn a_thin_tube_prints_nothing_across_its_bore() {
    // Two speed walls from each face leave a ring-shaped void in the middle
    // of the tube wall. Read loop by loop, that ring was two discs, and its
    // fill ran straight across the bore.
    for wall in [1.95, 2.05, 2.15, 2.25] {
        let mesh = Mesh {
            triangles: tube(20.0 - wall, 20.0, 0.0, 2.0, 96),
        };
        let response = slice_configured(
            &mesh,
            &speed_mode(),
            &profile(),
            &SliceSettings {
                baseline: false,
                include_gcode: false,
                ..SliceSettings::default()
            },
        )
        .unwrap();
        assert!(response.sanity.ok, "{:?}", response.sanity.notes);
        let inside = bead_inside_radius(&response, 20.0 - wall - 0.3);
        assert!(
            inside < 0.01,
            "wall {wall} mm: {inside:.1} mm of bead inside the bore"
        );
    }
}

#[test]
fn a_tube_thinner_than_a_bead_keeps_its_skin_without_crossing_the_bore() {
    let mesh = Mesh {
        triangles: tube(19.85, 20.0, 0.0, 2.0, 96),
    };
    let response = slice_configured(
        &mesh,
        &speed_mode(),
        &profile(),
        &SliceSettings {
            baseline: false,
            include_gcode: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    let printed = bead_inside_radius(&response, 21.0);
    assert!(
        printed > 100.0,
        "the skin needs its bead: {printed:.1} mm printed"
    );
    let inside = bead_inside_radius(&response, 19.5);
    assert!(inside < 0.01, "{inside:.1} mm of bead inside the bore");
}

/// A 4 mm pad 30 mm up, over the flank of a pyramid that steps out 0.2 mm a
/// layer, faster than a trunk can lean away from it.
fn pad_over_flank() -> Mesh {
    let mut tris = Vec::new();
    for i in 0..120 {
        let w = 3.0 + (120 - i) as f64 * 0.2;
        let z = i as f64 * 0.2;
        add_box(&mut tris, 20.0 - w, 7.0 - w, z, 20.0 + w, 7.0 + w, z + 0.2);
    }
    add_box(&mut tris, 25.0, 5.0, 30.0, 29.0, 9.0, 34.0);
    Mesh { triangles: tris }
}

#[test]
fn the_response_warns_of_an_overhang_its_supports_leave_floating() {
    let speed = BlendMode::Single {
        strategy: StrategyId::Speed,
    };
    let cut_off = slice_configured(
        &pad_over_flank(),
        &speed,
        &profile(),
        &settings(false, true),
    )
    .unwrap();
    let gaps: Vec<([f64; 2], f32)> = cut_off.coverage.iter().map(|g| (g.z, g.area_mm2)).collect();
    assert_eq!(gaps.len(), 1, "{gaps:?}");
    let (z, area) = gaps[0];
    // Three interface layers, from the pad's contact down.
    assert!(
        (z[0] - 29.4).abs() < 1e-6 && (z[1] - 29.8).abs() < 1e-6,
        "z {z:?}"
    );
    assert!((area - 16.0).abs() < 0.1, "area {area}");

    let held = slice_configured(&ledge(), &speed, &profile(), &settings(false, true)).unwrap();
    let decks: Vec<String> = held
        .layers
        .iter()
        .filter(|l| l.paths.iter().any(|p| p.kind == "support-interface"))
        .map(|l| format!("{:.1}", l.z))
        .collect();
    assert_eq!(
        decks,
        ["11.4", "11.6", "11.8"],
        "the shelf should print its interface"
    );
    assert_eq!(held.coverage, Vec::new());
}

#[test]
fn a_toughness_ledge_prints_trunks_up_to_its_interface() {
    let tough = BlendMode::Single {
        strategy: StrategyId::Toughness,
    };
    let layers_with = |response: &lime_slice_core::SliceResponse, kind: &str| -> Vec<String> {
        response
            .layers
            .iter()
            .filter(|l| l.z > 9.9 && l.paths.iter().any(|p| p.kind == kind))
            .map(|l| format!("{:.1}", l.z))
            .collect()
    };
    let held = slice_configured(
        &ledge(),
        &tough,
        &profile(),
        &SliceSettings {
            supports: true,
            baseline: false,
            ..SliceSettings::default()
        },
    )
    .unwrap();
    assert_eq!(
        layers_with(&held, "support"),
        ["10.0", "10.2", "10.4", "10.6", "10.8", "11.0", "11.2"],
        "trunks should reach the interface"
    );
    assert_eq!(
        layers_with(&held, "support-interface"),
        ["11.4", "11.6", "11.8"],
        "the shelf should print its interface"
    );
    assert_eq!(held.coverage, Vec::new());
}

fn features_line(gcode: &str) -> &str {
    gcode
        .lines()
        .find(|line| line.starts_with("; features:"))
        .expect("g-code header carries a features line")
}

#[test]
fn gcode_header_says_supports_off_unless_smart_supports_is_on() {
    let mesh = cube();
    let run = |supports: bool| {
        let settings = SliceSettings {
            supports,
            baseline: false,
            ..SliceSettings::default()
        };
        slice_configured(&mesh, &speed_mode(), &profile(), &settings).unwrap()
    };
    let off = run(false);
    let line = features_line(&off.gcode);
    assert!(line.contains("; supports off;"), "{line}");
    let smart = run(true);
    let line = features_line(&smart.gcode);
    assert!(line.contains("supports tree ("), "{line}");
    assert!(!line.contains("supports off"), "{line}");
}

/// Five posts in a row, the way a dragon's legs, tail and wings stand apart
/// on a layer. Classic tours nothing, so it prints in planned order; it used
/// to run each wall pass across every post before the next pass. Now each
/// post prints whole before the nearest next one.
#[test]
fn classic_finishes_each_island_before_the_next() {
    let xs = [0.0, 48.0, 12.0, 36.0, 24.0];
    let mut tris = Vec::new();
    for x in xs {
        add_box(&mut tris, x, 0.0, 0.0, x + 8.0, 8.0, 6.0);
    }
    let mesh = Mesh { triangles: tris };
    let tough = BlendMode::Single {
        strategy: StrategyId::Toughness,
    };
    let response = slice_configured(&mesh, &tough, &profile(), &classic()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    // Each pass used to hop over all five posts and back; finished one by
    // one, the posts travel within 2x the toured planner.
    let toured = slice_configured(&mesh, &tough, &profile(), &SliceSettings::default()).unwrap();
    assert!(
        response.sanity.travel_length_mm < toured.sanity.travel_length_mm * 2.0,
        "classic travel {:.0} mm vs toured {:.0} mm",
        response.sanity.travel_length_mm,
        toured.sanity.travel_length_mm
    );
    let mut layers = 0;
    for layer in response.layers.iter().skip(1) {
        let part: Vec<[f64; 2]> = layer
            .paths
            .iter()
            .filter(|p| !matches!(p.kind.as_str(), "skirt" | "support" | "support-interface"))
            .map(|p| p.pts[0])
            .collect();
        let Some(left) = part.iter().map(|p| p[0]).reduce(f64::min) else {
            continue;
        };
        // Posts are 8 mm wide on a 12 mm pitch.
        let mut visits: Vec<i64> = Vec::new();
        for p in &part {
            let k = ((p[0] - left + 2.0) / 12.0).floor() as i64;
            if visits.last() != Some(&k) {
                visits.push(k);
            }
        }
        let mut once = visits.clone();
        once.sort_unstable();
        once.dedup();
        assert_eq!(once.len(), 5, "layer {} visits {visits:?}", layer.index);
        assert_eq!(visits.len(), 5, "layer {} visits {visits:?}", layer.index);
        layers += 1;
    }
    assert!(layers > 20, "layers {layers}");
}
