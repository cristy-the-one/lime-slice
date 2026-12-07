//! Support edits on a belt printer. The reply's skeleton is drawn in the
//! reply frame, so a click on the tilted preview finds a limb, and each knot
//! names the layer it prints on. A prune by the skeleton's sites applies,
//! reuses the kept stages, and equals a fresh slice. A prune leaves a gap,
//! drawn on the layer it sits on, and the regrow built from it grows the
//! supports back. Copies print the planned part again, and the reply says how
//! far each moves in the reply frame. One test, because the kept slices are shared by the whole
//! process.

use base64::Engine;
use lime_slice_core::{
    keep_support_bases, slice_request, EditStatus, Job, PreviewLayer, SliceRequest, SliceResponse,
    SupportSkeleton,
};
use serde_json::{json, Value};

const ANGLE: f64 = 45.0;

fn ledge_b64() -> String {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../samples/overhang_ledge.stl"
    );
    base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).unwrap())
}

fn flat(extra: Value) -> Value {
    let mut req = json!({
        "filename": "overhang_ledge.stl",
        "dataB64": ledge_b64(),
        "blend": {"mode": "single", "strategy": "toughness"},
        "supports": true,
        "supportStyle": "tree",
        "includeGcode": true,
        "includePreview": true,
        "baseline": false,
    });
    for (k, v) in extra.as_object().unwrap() {
        req[k] = v.clone();
    }
    req
}

fn belt(extra: Value) -> Value {
    let mut req = flat(extra);
    req["belt"] = json!({
        "angleDeg": ANGLE,
        "axis": "z",
        "direction": 1,
        "widthMm": 220.0,
        "copies": 1,
        "gapMm": 5.0,
        "floorSupports": true,
    });
    req
}

fn slice(req: &Value) -> SliceResponse {
    let req: SliceRequest = serde_json::from_value(req.clone()).unwrap();
    slice_request(&req, Job::default()).unwrap()
}

/// Birth sites of every limb of each tree, by tree id, as an edit sends them.
fn trees(skeleton: &SupportSkeleton) -> Vec<(u32, Vec<Value>)> {
    let mut roots = skeleton.tree.clone();
    roots.sort();
    roots.dedup();
    roots
        .into_iter()
        .map(|root| {
            let sites = (0..skeleton.tree.len())
                .filter(|&k| skeleton.tree[k] == root)
                .map(|k| {
                    json!({
                        "xy": [skeleton.site_x[k], skeleton.site_y[k]],
                        "z": skeleton.site_z[k],
                    })
                })
                .collect();
            (root, sites)
        })
        .collect()
}

/// Every printed bead of a Z-axis, +1 belt file put back in the lab: the
/// support beads by layer, with the layer's belt position, and the part's bead ends.
struct Printed {
    support: Vec<(f64, Vec<[[f64; 3]; 2]>)>,
    part: Vec<[f64; 3]>,
}

fn word(line: &str, axis: char) -> Option<f64> {
    line.split_whitespace()
        .find_map(|w| w.strip_prefix(axis)?.parse().ok())
}

fn printed(gcode: &str) -> Printed {
    let (s, c) = (ANGLE.to_radians().sin(), ANGLE.to_radians().cos());
    let (mut b, mut u, mut x) = (0.0, 0.0, 0.0);
    let mut kind = "";
    let mut out = Printed {
        support: Vec::new(),
        part: Vec::new(),
    };
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            let z = rest
                .split_whitespace()
                .nth(1)
                .and_then(|w| w.strip_prefix("Z:"));
            out.support.push((z.unwrap().parse().unwrap(), Vec::new()));
            continue;
        }
        if let Some(rest) = line.strip_prefix("; TYPE:") {
            kind = rest.trim();
            continue;
        }
        let Some(first) = line.split_whitespace().next() else {
            continue;
        };
        if !["G0", "G1", "G2", "G3"].contains(&first) {
            continue;
        }
        // The file runs along the belt against the design's Y.
        let from = [x, u * c - b, u * s];
        b = word(line, 'Z').unwrap_or(b);
        u = word(line, 'Y').unwrap_or(u);
        x = word(line, 'X').unwrap_or(x);
        let moved = word(line, 'X').is_some() || word(line, 'Y').is_some();
        if first == "G0" || !moved || word(line, 'E').is_none() {
            continue;
        }
        let to = [x, u * c - b, u * s];
        if kind.starts_with("SUPPORT") {
            out.support.last_mut().unwrap().1.push([from, to]);
        } else {
            out.part.extend([from, to]);
        }
    }
    out
}

fn dist_to_segment(p: [f64; 3], [a, b]: [[f64; 3]; 2]) -> f64 {
    let ab = [0, 1, 2].map(|i| b[i] - a[i]);
    let ap = [0, 1, 2].map(|i| p[i] - a[i]);
    let len2: f64 = ab.iter().map(|v| v * v).sum();
    let t = if len2 > 0.0 {
        (ab.iter().zip(&ap).map(|(u, v)| u * v).sum::<f64>() / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (0..3)
        .map(|i| (ap[i] - ab[i] * t).powi(2))
        .sum::<f64>()
        .sqrt()
}

fn centre(points: impl Iterator<Item = [f64; 3]>) -> [f64; 3] {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in points {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    [0, 1, 2].map(|k| (lo[k] + hi[k]) * 0.5)
}

/// The part's preview points, in the reply frame.
fn part_preview(reply: &SliceResponse) -> Vec<[f64; 3]> {
    let mut points = Vec::new();
    for path in reply.layers.iter().flat_map(|layer| &layer.paths) {
        if path.kind.starts_with("support") || path.kind == "travel" {
            continue;
        }
        for (pt, z) in path.pts.iter().zip(&path.zs) {
            points.push([pt[0], pt[1], *z]);
        }
    }
    points
}

/// A preview layer as a test compares it: its place, and its paths as printed.
type Layer = (usize, f64, f64, f64, String);

/// `reply`'s preview whole: its layers, or its patch laid over `base`.
fn whole_preview(reply: &SliceResponse, base: &SliceResponse) -> Vec<Layer> {
    let layer = |l: &PreviewLayer| (l.index, l.z, l.height, l.seconds, format!("{:?}", l.paths));
    let Some(patch) = &reply.preview_patch else {
        return reply.layers.iter().map(layer).collect();
    };
    assert_eq!(Some(&patch.base), base.preview_token.as_ref());
    patch
        .layers
        .iter()
        .zip(&patch.seconds)
        .map(|(&index, &seconds)| {
            let held = base.layers.iter().find(|l| l.index == index);
            let Some(changed) = patch.changed.iter().find(|c| c.layer.index == index) else {
                let held = held.expect("an unchanged layer is one the base holds");
                return (
                    index,
                    held.z,
                    held.height,
                    seconds,
                    format!("{:?}", held.paths),
                );
            };
            let paths: Vec<_> = changed
                .order
                .iter()
                .map(|&k| {
                    if k >= 0 {
                        held.unwrap().paths[k as usize].clone()
                    } else {
                        changed.layer.paths[(-1 - k) as usize].clone()
                    }
                })
                .collect();
            let height = changed.layer.height;
            (
                index,
                changed.layer.z,
                height,
                seconds,
                format!("{paths:?}"),
            )
        })
        .collect()
}

fn support_mm(reply: &SliceResponse) -> f64 {
    printed(&reply.gcode)
        .support
        .iter()
        .flat_map(|(_, beads)| beads)
        .map(|&[a, b]| (0..3).map(|i| (b[i] - a[i]).powi(2)).sum::<f64>().sqrt())
        .sum()
}

/// A tower with an arm reaching up the belt, `[across, along, height]` in mm.
/// The arm's tip meets the nozzle plane before the tower's foot does, 12 mm
/// over the belt, so its supports have to grow below the first part layer.
fn tower_with_arm() -> String {
    let outline: [[f64; 2]; 8] = [
        [0.0, 0.0],
        [10.0, 0.0],
        [10.0, 12.0],
        [10.0, 20.0],
        [0.0, 20.0],
        [-15.0, 20.0],
        [-15.0, 12.0],
        [0.0, 12.0],
    ];
    let at = |x: f64, [y, z]: [f64; 2]| [x, -y, z];
    let mut faces = Vec::new();
    for k in 0..outline.len() {
        let (p, q) = (outline[k], outline[(k + 1) % outline.len()]);
        faces.push([at(0.0, p), at(0.0, q), at(10.0, p)]);
        faces.push([at(0.0, q), at(10.0, q), at(10.0, p)]);
    }
    // The reflex corner sees the whole outline, so a fan from it covers the caps.
    let hub = outline[7];
    for k in 0..6 {
        let (p, q) = (outline[k], outline[k + 1]);
        faces.push([at(10.0, hub), at(10.0, p), at(10.0, q)]);
        faces.push([at(0.0, hub), at(0.0, q), at(0.0, p)]);
    }
    let mut out = String::from("solid arm\n");
    for face in faces {
        out.push_str("facet normal 0 0 0\nouter loop\n");
        for v in face {
            out.push_str(&format!("vertex {} {} {}\n", v[0], v[1], v[2]));
        }
        out.push_str("endloop\nendfacet\n");
    }
    out.push_str("endsolid arm\n");
    out
}

#[test]
fn a_belt_skeleton_is_in_the_reply_frame_and_its_prunes_apply() {
    keep_support_bases(true);
    regrow_of_a_patch_no_tree_can_reach_is_stale();

    // A flat bed's skeleton has no layer column: its bytes are what they were.
    let level = slice(&flat(json!({"includeSkeleton": true})));
    assert!(level.skeleton.unwrap().ls.is_none());

    let base = slice(&belt(json!({"includeSkeleton": true})));
    assert!(base.sanity.ok, "{:?}", base.sanity.notes);
    let skeleton = base.skeleton.as_ref().unwrap();
    let ls = skeleton
        .ls
        .as_ref()
        .expect("a belt skeleton names its layers");
    let knots = skeleton.xs.len();
    assert!(knots > 10, "{knots} knots");
    assert_eq!(ls.len(), knots);

    // Each knot is on a layer the preview has, at the belt position it prints at.
    let layers: Vec<f64> = base.layers.iter().map(|l| l.z).collect();
    for l in ls {
        assert!(layers.contains(l), "knot layer {l} is not in {layers:?}");
    }

    // Each knot is inside the support beads of its layer. The gantry frame
    // sits a fixed step from the reply frame along the belt, which the
    // part's own extent gives.
    let gcode = printed(&base.gcode);
    let shown = centre(part_preview(&base).into_iter());
    let part = centre(gcode.part.iter().copied());
    let shift = [0, 1, 2].map(|k| part[k] - shown[k]);
    assert!(shift[0].abs() < 0.05 && shift[2].abs() < 0.05, "{shift:?}");
    let reach = |knot: [f64; 3], layer: f64, r: f64| {
        let at = [knot[0] + shift[0], knot[1] + shift[1], knot[2]];
        gcode
            .support
            .iter()
            .filter(|(z, _)| (z - layer).abs() < 2e-3)
            .flat_map(|(_, beads)| beads)
            .any(|&bead| dist_to_segment(at, bead) <= r + 0.6)
    };
    let mut missed = Vec::new();
    for (k, &layer) in ls.iter().enumerate() {
        let knot = [skeleton.xs[k], skeleton.ys[k], skeleton.zs[k]].map(f64::from);
        let r = f64::from(skeleton.rs[k]);
        if !reach(knot, layer, r) {
            missed.push((knot, layer, r));
        }
        // The same knot 5 mm higher is off its layer's plane, so off every bead.
        let above = [knot[0], knot[1], knot[2] + 5.0];
        assert!(!reach(above, layer, r), "knot {k} has a bead 5 mm above");
    }
    assert!(
        missed.is_empty(),
        "{} of {knots} knots off their beads: {missed:?}",
        missed.len()
    );

    // Prune a tree by its sites.
    let all = trees(skeleton);
    let (_, sites) = all
        .iter()
        .find(|(_, sites)| sites.len() >= 2)
        .expect("a tree with two limbs");
    let prune = json!({"kind": "prune", "sites": sites});
    let pruned = slice(&belt(json!({
        "supportEdits": [prune],
        "previewBase": base.preview_token,
    })));
    assert_eq!(pruned.support_edits[0].status, EditStatus::Applied);
    assert!(pruned.support_edits[0].changed_layers > 0);
    for stage in ["contours", "toolpaths", "order", "comb"] {
        assert!(pruned.stages.reused.contains(&stage), "{stage}");
    }
    assert!(
        support_mm(&pruned) < support_mm(&base) - 1.0,
        "the prune left the supports"
    );

    // The changed span is in preview layer numbers: the layers that differ.
    let (was, now) = (whole_preview(&base, &base), whole_preview(&pruned, &base));
    let differ: Vec<usize> = was
        .iter()
        .zip(&now)
        .filter(|(a, b)| a.4 != b.4)
        .map(|(a, _)| a.0)
        .collect();
    let edit = &pruned.support_edits[0];
    assert_eq!(differ.len(), edit.changed_layers);
    assert_eq!(
        edit.changed_span,
        Some([differ[0], *differ.last().unwrap()])
    );

    // It equals a fresh slice of the same request, and its patched preview
    // equals the whole one.
    keep_support_bases(false);
    let cold = slice(&belt(json!({"supportEdits": [prune]})));
    assert!(cold.stages.reused.is_empty());
    assert_eq!(cold.gcode, pruned.gcode);
    assert_eq!(
        cold.support_edits[0].changed_span,
        pruned.support_edits[0].changed_span
    );
    assert!(
        pruned.preview_patch.is_some(),
        "a prune that keeps the start patches"
    );
    assert_eq!(whole_preview(&cold, &base), whole_preview(&pruned, &base));

    // Undo: no edits is the original.
    keep_support_bases(true);
    let _ = slice(&belt(json!({"supportEdits": [prune]})));
    let undone = slice(&belt(json!({"includeSkeleton": true})));
    assert_eq!(undone.gcode, base.gcode);
    assert_eq!(undone.skeleton, base.skeleton);
    assert!(undone.support_edits.is_empty());

    // The trees on the lowest layer: without them the belt run starts later,
    // and every preview layer is numbered from the new first one. The arm's
    // tip meets the nozzle plane before its foot does, so its trees go lowest.
    let arm = |extra: Value| {
        let mut req = json!({
            "filename": "arm.stl",
            "dataB64": base64::engine::general_purpose::STANDARD.encode(tower_with_arm()),
            "supportAngle": 60.0,
        });
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        belt(req)
    };
    keep_support_bases(true);
    let held = slice(&arm(json!({"includeSkeleton": true})));
    let skeleton = held.skeleton.as_ref().unwrap();
    let ls = skeleton.ls.as_ref().unwrap();
    let lowest = ls.iter().copied().fold(f64::INFINITY, f64::min);
    let feet: Vec<u32> = skeleton
        .start
        .windows(2)
        .enumerate()
        .filter(|(_, w)| ls[w[0] as usize..w[1] as usize].contains(&lowest))
        .map(|(k, _)| skeleton.tree[k])
        .collect();
    assert!(!feet.is_empty());
    let low_sites: Vec<Value> = trees(skeleton)
        .into_iter()
        .filter(|(root, _)| feet.contains(root))
        .flat_map(|(_, sites)| sites)
        .collect();
    let drop_feet = json!({"kind": "prune", "sites": low_sites});
    let patched = slice(&arm(json!({
        "supportEdits": [drop_feet],
        "previewBase": held.preview_token,
    })));
    assert_eq!(patched.support_edits[0].status, EditStatus::Applied);
    keep_support_bases(false);
    let fresh = slice(&arm(json!({"supportEdits": [drop_feet]})));
    assert!(
        fresh.layers.len() < held.layers.len(),
        "pruning the lowest feet should start the belt run later"
    );
    assert_eq!(fresh.gcode, patched.gcode);
    // The span counts from the new first layer, and leaves out the layers
    // that went with the pruned feet. Layer k now is layer k + dropped before.
    let dropped = held.layers.len() - fresh.layers.len();
    let (was, now) = (whole_preview(&held, &held), whole_preview(&fresh, &held));
    let differ: Vec<usize> = now
        .iter()
        .enumerate()
        .filter(|(k, layer)| was[k + dropped].4 != layer.4)
        .map(|(_, layer)| layer.0)
        .collect();
    let edit = &fresh.support_edits[0];
    assert!(edit.changed_layers > differ.len());
    // A roof layer can change without printing differently, so the span may
    // run a layer or two past the last path that differs, never short of it.
    let [lo, hi] = edit.changed_span.unwrap();
    let last = *differ.last().unwrap();
    assert_eq!(lo, differ[0]);
    assert!((last..=last + 2).contains(&hi), "{hi} after {last}");
    assert_eq!(edit.changed_span, patched.support_edits[0].changed_span);
    assert_eq!(whole_preview(&fresh, &held), whole_preview(&patched, &held));

    regrow_a_gap_on_a_belt();
    copies_are_the_planned_part_moved_along_the_belt();
}

/// `slice`, for a request that may be refused.
fn try_slice(req: &Value) -> Result<SliceResponse, String> {
    let req: SliceRequest = serde_json::from_value(req.clone()).unwrap();
    slice_request(&req, Job::default())
}

/// The regrow the client sends for a shown gap: its box as one closed loop
/// and its `z` range, exactly as the reply carries them (`regrowFor`).
fn regrow_of(gap: &Value) -> Value {
    let (lo, hi) = (&gap["min"], &gap["max"]);
    json!({
        "kind": "regrow",
        "region": [[
            [lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]],
        ]],
        "z": gap["z"],
    })
}

/// The largest tree's prune, as an edit.
fn prune_of_the_largest_tree(reply: &SliceResponse) -> Value {
    let (_, sites) = trees(reply.skeleton.as_ref().unwrap())
        .into_iter()
        .max_by_key(|(_, sites)| sites.len())
        .unwrap();
    json!({"kind": "prune", "sites": sites})
}

fn gap_mm2(gaps: &[lime_slice_core::CoverageGap]) -> f64 {
    gaps.iter().map(|g| f64::from(g.area_mm2)).sum()
}

/// A prune leaves a gap, and the regrow the client builds from it grows
/// supports back. The gap's region and `z` are in the slice frame, the one
/// the engine grows in, so they go back as they came.
fn regrow_a_gap_on_a_belt() {
    keep_support_bases(true);
    let base = slice(&belt(json!({"includeSkeleton": true})));
    let prune = prune_of_the_largest_tree(&base);
    let pruned = slice(&belt(json!({
        "supportEdits": [prune],
        "includeSkeleton": true,
    })));
    let gaps = &pruned.support_edits[0].floating;
    assert_eq!(gaps.len(), 1, "{gaps:?}");
    let gap = serde_json::to_value(&gaps[0]).unwrap();
    assert!(gaps[0].area_mm2 > 1.0, "{:?}", gaps[0]);

    // The gap names where the preview draws it, and the slice-frame fields a
    // regrow sends back are untouched: the nozzle plane's height, not a belt position.
    let tilted = gaps[0].tilted.as_ref().expect("a belt gap is drawn tilted");
    assert_eq!(pruned.coverage[0].tilted.as_ref(), Some(tilted));
    let layers: Vec<f64> = pruned.layers.iter().map(|l| l.z).collect();
    for l in tilted.ls {
        assert!(layers.contains(&l), "gap layer {l} is not in {layers:?}");
        assert!(
            gaps[0].z.iter().all(|z| (z - l).abs() > 1.0),
            "{l} is a slice z"
        );
    }
    assert!(tilted.ls[0] < tilted.ls[1]);
    assert_eq!(tilted.outline.len(), gaps[0].outline.len());
    // On its highest layer the preview is one plane, `z - tan(angle) * y` the
    // same everywhere, since the plane climbs toward +Y, and the outline lies in it.
    let tan = ANGLE.to_radians().tan();
    let top = pruned.layers.iter().find(|l| l.z == tilted.ls[1]).unwrap();
    let on_plane: Vec<f64> = top
        .paths
        .iter()
        .flat_map(|path| path.pts.iter().zip(&path.zs))
        .map(|(pt, z)| z - tan * pt[1])
        .collect();
    assert!(on_plane.len() > 10);
    let plane = on_plane[0];
    assert!(on_plane.iter().all(|k| (k - plane).abs() < 0.02));
    let points: Vec<[f64; 3]> = tilted
        .outline
        .iter()
        .flatten()
        .map(|p| p.map(f64::from))
        .collect();
    assert!(!points.is_empty());
    for (p, flat) in points.iter().zip(gaps[0].outline.iter().flatten()) {
        assert!(
            (p[2] - tan * p[1] - plane).abs() < 0.02,
            "{p:?} off the plane"
        );
        assert!(
            (p[0] - f64::from(flat[0])).abs() < 0.006,
            "x is across the belt"
        );
    }
    // It is where the pruned tree stood: the knots a few layers under the gap
    // are within a millimetre of the outline's box, in the reply frame.
    let skeleton = base.skeleton.as_ref().unwrap();
    let ls = skeleton.ls.as_ref().unwrap();
    let box_of = |axis: usize| {
        let at = points.iter().map(|p| p[axis]);
        (
            at.clone().fold(f64::INFINITY, f64::min),
            at.fold(f64::NEG_INFINITY, f64::max),
        )
    };
    let mut near = 0;
    for (k, layer) in ls.iter().enumerate() {
        if !(tilted.ls[0] - 1.0..tilted.ls[0]).contains(layer) {
            continue;
        }
        let knot = [skeleton.xs[k], skeleton.ys[k], skeleton.zs[k]].map(f64::from);
        let r = f64::from(skeleton.rs[k]);
        let off = |axis: usize| {
            let (lo, hi) = box_of(axis);
            (lo - knot[axis]).max(knot[axis] - hi).max(0.0)
        };
        if off(0).hypot(off(1)).hypot(off(2)) <= r + 1.0 {
            near += 1;
        }
    }
    assert!(near > 0, "no knot under the gap, in the reply frame");

    let regrow = regrow_of(&gap);
    let edits = json!([prune, regrow]);
    let regrown = try_slice(&belt(json!({
        "supportEdits": edits,
        "includeSkeleton": true,
        "previewBase": pruned.preview_token,
    })))
    .unwrap();
    let edit = &regrown.support_edits[1];
    assert_eq!(edit.status, EditStatus::Applied);
    assert!(edit.changed_layers > 0);
    assert!(
        gap_mm2(&edit.floating) < gap_mm2(gaps) * 0.5,
        "{:?} left of {:?}",
        edit.floating,
        gaps
    );
    assert!(edit.newly_floating_mm2 < -f64::from(gaps[0].area_mm2) * 0.5);
    assert!(
        support_mm(&regrown) > support_mm(&pruned) + 1.0,
        "the regrow printed no supports"
    );

    // Kept or cold, it is the same file.
    keep_support_bases(false);
    let cold = slice(&belt(json!({"supportEdits": edits})));
    assert_eq!(cold.gcode, regrown.gcode);
    keep_support_bases(true);

    // The belt positions the preview carries are not the `z` a regrow takes:
    // there is no demand at those heights, so it finds nothing to grow.
    let mut by_belt = regrow_of(&gap);
    by_belt["z"] = json!(tilted.ls);
    let missed = slice(&belt(json!({"supportEdits": [prune, by_belt]})));
    assert_eq!(
        missed.support_edits[1].status,
        EditStatus::Stale { missed: 1 }
    );
    assert_eq!(missed.gcode, pruned.gcode);

    // A flat bed's gaps carry nothing new, and its regrow works as before.
    let flat_base = slice(&flat(json!({"includeSkeleton": true})));
    let flat_prune = prune_of_the_largest_tree(&flat_base);
    let flat_pruned = slice(&flat(json!({"supportEdits": [flat_prune]})));
    let flat_gaps = &flat_pruned.support_edits[0].floating;
    assert!(!flat_gaps.is_empty());
    for gap in flat_gaps.iter().chain(&flat_pruned.coverage) {
        assert!(gap.tilted.is_none());
        assert!(serde_json::to_value(gap).unwrap().get("tilted").is_none());
    }
    let flat_regrow = regrow_of(&serde_json::to_value(&flat_gaps[0]).unwrap());
    let flat_regrown = slice(&flat(json!({"supportEdits": [flat_prune, flat_regrow]})));
    assert_eq!(flat_regrown.support_edits[1].status, EditStatus::Applied);
    assert!(flat_regrown.support_edits[1].changed_layers > 0);
}

/// One box, wound like `tests/suite/slice_cube.rs`.
fn stl_box(min: [f64; 3], max: [f64; 3]) -> String {
    let [x0, y0, z0] = min;
    let [x1, y1, z1] = max;
    let f = |a: [f64; 3], b: [f64; 3], c: [f64; 3]| {
        format!(
            "facet normal 0 0 0\nouter loop\nvertex {xa} {ya} {za}\nvertex {xb} {yb} {zb}\nvertex {xc} {yc} {zc}\nendloop\nendfacet\n",
            xa = a[0], ya = a[1], za = a[2],
            xb = b[0], yb = b[1], zb = b[2],
            xc = c[0], yc = c[1], zc = c[2],
        )
    };
    let p = |x, y, z| [x, y, z];
    [
        f(p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z0)),
        f(p(x0, y0, z0), p(x1, y1, z0), p(x0, y1, z0)),
        f(p(x0, y0, z1), p(x1, y1, z1), p(x1, y0, z1)),
        f(p(x0, y0, z1), p(x0, y1, z1), p(x1, y1, z1)),
        f(p(x0, y0, z0), p(x1, y0, z1), p(x1, y0, z0)),
        f(p(x0, y0, z0), p(x0, y0, z1), p(x1, y0, z1)),
        f(p(x0, y1, z0), p(x1, y1, z0), p(x1, y1, z1)),
        f(p(x0, y1, z0), p(x1, y1, z1), p(x0, y1, z1)),
        f(p(x0, y0, z0), p(x0, y1, z0), p(x0, y1, z1)),
        f(p(x0, y0, z0), p(x0, y1, z1), p(x0, y0, z1)),
        f(p(x1, y0, z0), p(x1, y1, z1), p(x1, y1, z0)),
        f(p(x1, y0, z0), p(x1, y0, z1), p(x1, y1, z1)),
    ]
    .concat()
}

fn mesh_of(name: &str, boxes: &[([f64; 3], [f64; 3])]) -> String {
    let mut out = format!("solid {name}\n");
    for (min, max) in boxes {
        out.push_str(&stl_box(*min, *max));
    }
    out.push_str(&format!("endsolid {name}\n"));
    out
}

/// Two islands and the speck they share, each under 1 mm², beside a block.
fn islands_stl() -> String {
    mesh_of(
        "islands",
        &[
            ([12.0, 0.0, 0.0], [22.0, 8.0, 4.0]),
            ([0.4, 0.15, 2.0], [1.8, 0.75, 6.0]),
            ([0.0, 0.0, 6.0], [0.9, 0.9, 8.0]),
            ([1.3, 0.0, 6.0], [2.2, 0.9, 8.0]),
        ],
    )
}

/// Specks under a square millimetre, sharing a lower speck so a belt walk
/// bears no tip. Regrow of their box adds no limb and is stale, and the
/// slice does not list them as a patch a second click could pile up.
fn regrow_of_a_patch_no_tree_can_reach_is_stale() {
    let mut req = belt(json!({"includeSkeleton": true}));
    req["filename"] = json!("islands.stl");
    req["dataB64"] = json!(base64::engine::general_purpose::STANDARD.encode(islands_stl().as_bytes()));
    let base = slice(&req);
    assert!(base.sanity.ok, "{:?}", base.sanity.notes);
    assert!(
        base.coverage.iter().all(|gap| gap.area_mm2 < 1.0),
        "the specks were listed: {:?}",
        base.coverage.iter().map(|g| g.area_mm2).collect::<Vec<_>>()
    );
    let limbs = base.skeleton.as_ref().map(|s| s.id.len()).unwrap_or(0);
    req["supportEdits"] = json!([{
        "kind": "regrow",
        "region": [[[-2.0, -2.0], [8.0, -2.0], [8.0, 8.0], [-2.0, 8.0]]],
        "z": [0.0, 40.0]
    }]);
    let out = slice(&req);
    let edit = &out.support_edits[0];
    assert_eq!(edit.status, EditStatus::Stale { missed: 1 }, "{edit:?}");
    assert!(edit.newly_floating_mm2 > -0.05, "{}", edit.newly_floating_mm2);
    assert!(gap_mm2(&edit.floating) <= 0.05, "{:?}", edit.floating);
    let after = out.skeleton.as_ref().map(|s| s.id.len()).unwrap_or(0);
    assert_eq!(after, limbs, "a belt tree reached the specks");
    // A second regrow is the same stale edit. Nothing is added.
    let regrow = req["supportEdits"][0].clone();
    req["supportEdits"] = json!([regrow.clone(), regrow]);
    let twice = slice(&req);
    assert_eq!(twice.support_edits[1].status, EditStatus::Stale { missed: 1 });
    assert_eq!(
        twice.skeleton.as_ref().map(|s| s.id.len()).unwrap_or(0),
        limbs
    );
}

/// A belt's copies are one planned part, emitted again with a belt shift. The
/// skeleton and the gaps are the first copy's; the reply's `beltCopies` is how
/// far each later copy sits from it in the belt position a layer's `z` and a
/// knot's `ls` carry. In the reply frame's Y it is the same distance the other
/// way, since the belt carries the part toward +Y.
fn copies_are_the_planned_part_moved_along_the_belt() {
    let with_copies = |copies: u32, direction: i32| {
        let mut req = belt(json!({"includeSkeleton": true}));
        req["belt"]["copies"] = json!(copies);
        req["belt"]["direction"] = json!(direction);
        slice(&req)
    };
    for direction in [1, -1] {
        let one = with_copies(1, direction);
        let two = with_copies(2, direction);
        assert!(two.sanity.ok, "{:?}", two.sanity.notes);
        let copies = two
            .belt_copies
            .as_ref()
            .expect("two copies say their shift");
        assert_eq!(copies.count, 2);
        assert_eq!(copies.shift_mm.signum(), f64::from(direction));

        // The planned part is the same, so the overlay's data is the first copy's.
        assert_eq!(two.skeleton, one.skeleton);
        assert_eq!(one.layers.len() * 2, two.layers.len());
        let n = one.layers.len();
        let shift = copies.shift_mm;
        // The first layer of a later copy is slowed, so its paths may split.
        for k in 1..n {
            let (a, b) = (&two.layers[k], &two.layers[k + n]);
            assert!(
                (b.z - a.z - shift).abs() < 1e-6,
                "layer {k}: z {} then {}, shift {shift}",
                a.z,
                b.z
            );
            assert_eq!(a.paths.len(), b.paths.len(), "layer {k}");
            for (p, q) in a.paths.iter().zip(&b.paths) {
                assert_eq!(p.kind, q.kind);
                assert_eq!(p.pts.len(), q.pts.len());
                assert_eq!(p.zs, q.zs, "a copy is the same height in the lab");
                for (u, v) in p.pts.iter().zip(&q.pts) {
                    assert!((v[0] - u[0]).abs() < 1e-6, "x is across the belt");
                    assert!((v[1] - u[1] + shift).abs() < 1e-6, "{u:?} then {v:?}");
                }
            }
        }
        // The first copy is what one copy draws, layer for layer.
        for (a, b) in one.layers.iter().zip(&two.layers).skip(1) {
            assert_eq!(a.z, b.z);
        }

        // Three copies step by the same shift.
        let three = with_copies(3, direction);
        let steps = three.belt_copies.as_ref().unwrap();
        assert_eq!(steps.count, 3);
        assert_eq!(steps.shift_mm, shift);
        let m = three.layers.len() / 3;
        assert!((three.layers[2 * m + 1].z - three.layers[1].z - 2.0 * shift).abs() < 1e-6);

        // One copy has nothing to say, and nor does a flat bed.
        assert!(one.belt_copies.is_none());
        assert!(serde_json::to_value(&one)
            .unwrap()
            .get("beltCopies")
            .is_none());
    }
    let level = slice(&flat(json!({"includeSkeleton": true})));
    assert!(level.belt_copies.is_none());
    assert!(serde_json::to_value(&level)
        .unwrap()
        .get("beltCopies")
        .is_none());
    let two = serde_json::to_value(with_copies(2, 1)).unwrap();
    assert_eq!(two["beltCopies"]["count"], 2);
    assert!(two["beltCopies"]["shiftMm"].as_f64().unwrap() > 0.0);
}
