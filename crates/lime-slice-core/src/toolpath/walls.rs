use super::fill_lines::concentric_fill;
use super::infill::{build_infill, clip_infill};
use super::island_order::island_loops;
use super::middle::{middles, Middle, Narrow};
use super::polish::geom_closed;
use super::seams::{painted_edge, painted_vertex, rotate_closed_at};
use super::solid_fill::{
    fill_strips, fit_bounds, mean_width, monotonic_fill, solid_fill, solid_row_angle, STRIP_BEAD_MAX,
};
use super::void_fill::{
    carve, closed_len, emit_void_fill, emit_void_fill_over, ms_since, union_loops, void_cells,
};
use super::{
    emit_loops, extrusion, Extrusion, FuzzyMark, PathFeatures, PathKind, Seam, ShellBand,
    SparseBead, SurfacePattern,
};
use crate::poly::{
    boolean_intersect, loop_bounds, loops_from_paths, offset_loops, offset_paths,
    paths_from_loops, signed_area, Loop,
};
use crate::strategy::{InfillPattern, ResolvedStrategy};
use std::borrow::Cow;
use std::time::Instant;

#[allow(dead_code)]
pub fn plan_region(
    contours: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    seam_hint: &mut [f64; 2],
    features: &PathFeatures,
) -> Vec<Extrusion> {
    plan_region_split(contours, strategy, line_width, seam_hint, features).0
}

/// `None` when every compensation is zero, so the caller keeps the original loops.
pub(super) fn compensate_contours(contours: &[Loop], features: &PathFeatures) -> Option<Vec<Loop>> {
    let hole = features.xy_hole_mm;
    let contour = features.xy_contour_mm;
    let foot = if features.layer_index == 0 {
        features.elephants_foot_mm.max(0.0)
    } else {
        0.0
    };
    if hole.abs() < 1e-9 && contour.abs() < 1e-9 && foot < 1e-9 {
        return None;
    }
    let mut out = Vec::with_capacity(contours.len());
    for loop_ in contours {
        let area = signed_area(loop_);
        if area.abs() < 1e-6 {
            continue;
        }
        // A lone loop is offset as an outer. Growing it and reversing puts a
        // wider hole back; a positive hole compensation is that growth.
        let (delta, want_hole) = if area > 0.0 {
            (contour - foot, false)
        } else {
            (hole, true)
        };
        if delta.abs() < 1e-9 {
            out.push(loop_.clone());
            continue;
        }
        for mut ring in offset_loops(std::slice::from_ref(loop_), delta) {
            // A loop offset on its own is oriented as an outer. Put holes back.
            if want_hole == (signed_area(&ring) > 0.0) {
                ring.reverse();
            }
            out.push(ring);
        }
    }
    Some(out)
}

/// Walls and infill of [`plan_region`], with CPU milliseconds for each half.
pub(crate) fn plan_region_split(
    contours: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    seam_hint: &mut [f64; 2],
    features: &PathFeatures,
) -> (Vec<Extrusion>, f64, f64) {
    if contours.is_empty() {
        return (Vec::new(), 0.0, 0.0);
    }
    let adjusted = compensate_contours(contours, features);
    if adjusted.as_ref().is_some_and(Vec::is_empty) {
        return (Vec::new(), 0.0, 0.0);
    }
    let contours = adjusted.as_deref().unwrap_or(contours);
    let wall_started = Instant::now();
    let mut paths = Vec::new();
    // What is too narrow for its walls side by side takes fewer.
    let mut wide = Cow::Borrowed(contours);
    if features.variable_width {
        let stack = line_width * (strategy.walls.max(1) as f64 + 0.5);
        if let Some(islands) = thin_islands(contours, stack) {
            for (island, width) in &islands.thin {
                emit_thin(
                    &mut paths, island, *width, strategy, line_width, seam_hint, features,
                );
            }
            wide = Cow::Owned(islands.wide);
        }
    }
    let mut current = paths_from_loops(&wide);
    let mut last_wall_loops: Vec<Loop> = Vec::new();
    for i in 0..strategy.walls {
        let delta = if i == 0 {
            -line_width * 0.5
        } else {
            -line_width
        };
        let next = offset_paths(&current, delta);
        let loops = loops_from_paths(next.clone());
        if loops.is_empty() {
            break;
        }
        current = next;
        last_wall_loops = loops.clone();
        let first = paths.len();
        emit_loops(
            &mut paths,
            &loops,
            wall_kind(i == 0, strategy),
            strategy,
            line_width,
            seam_hint,
        );
        if i == 0 {
            mark_outer_walls(&mut paths[first..], features);
        }
    }
    let wall_ms = ms_since(wall_started);
    let infill_started = Instant::now();
    let infill_src = if last_wall_loops.is_empty() {
        offset_paths(&paths_from_loops(&wide), -line_width * 0.5)
    } else {
        offset_paths(&paths_from_loops(&last_wall_loops), -line_width * 0.5)
    };
    let infill_loops = loops_from_paths(infill_src);
    // Skin closes the part where a surface is open above or below. Inside a
    // closed part the layer is interior, however much skin the rest of it has.
    let (bottom, rest) = carve(&infill_loops, &features.skin.bottom, line_width * 2.0);
    let (top, interior) = carve(&rest, &features.skin.top, line_width * 2.0);
    let arcs = strategy.gyroid_3d && strategy.pattern == crate::strategy::InfillPattern::Gyroid;
    let mut hairlines: Vec<Loop> = Vec::new();
    for (area, shell) in [(&bottom, ShellBand::Bottom), (&top, ShellBand::Top)] {
        if area.is_empty() {
            continue;
        }
        let kind = infill_kind(strategy, shell);
        // A band of skin a few beads wide, as each layer of a shallow slope
        // leaves, prints along its length: rows across it are stubs, and at
        // the feed a turn allows they took half the time of the whole slope.
        // A top pattern the user picked keeps its look.
        let banded = features.variable_width
            && (shell == ShellBand::Bottom || features.top_pattern == SurfacePattern::Rectilinear);
        let wide = if banded {
            fill_strips(
                &mut paths,
                area,
                kind,
                strategy,
                line_width,
                seam_hint,
                &mut hairlines,
            )
        } else {
            area.clone()
        };
        let area = &wide;
        if area.is_empty() {
            continue;
        }
        // The top surface keeps its diagonal lines; the bottom skin runs as the
        // interior's solid rows do.
        let fill = if shell == ShellBand::Bottom {
            let lay = |island: &Vec<Loop>, angle: f64, apart: f64| {
                let (pitch, through) = fit_bounds(island, angle, apart);
                clip_infill(solid_fill(island, pitch, angle, through), island)
            };
            let mut lines = Vec::new();
            let mut rest = Cow::Borrowed(area);
            for own in &features.skin.rows {
                let (inside, outside) = carve(&rest, &own.region, line_width * 2.0);
                rest = Cow::Owned(outside);
                for island in island_loops(&inside) {
                    lines.extend(lay(&island, own.angle, line_width * own.pitch));
                }
            }
            for island in island_loops(&rest) {
                let angle = solid_row_angle(&island, line_width, features.layer_index);
                lines.extend(lay(&island, angle, line_width));
            }
            lines
        } else {
            let angle = std::f64::consts::FRAC_PI_4;
            match features.top_pattern {
                SurfacePattern::Rectilinear => {
                    clip_infill(solid_fill(area, line_width, angle, None), area)
                }
                SurfacePattern::Monotonic => island_loops(area)
                    .iter()
                    .flat_map(|island| {
                        clip_infill(monotonic_fill(island, line_width, angle, None), island)
                    })
                    .collect(),
                SurfacePattern::Concentric => island_loops(area)
                    .iter()
                    .flat_map(|island| clip_infill(concentric_fill(island, line_width), island))
                    .collect(),
            }
        };
        for pts in fill {
            if pts.len() >= 2 {
                *seam_hint = *pts.last().unwrap();
                let mut path = extrusion(kind, strategy, pts, line_width);
                path.fit_arcs = arcs;
                paths.push(path);
            }
        }
    }
    if strategy.infill_density > 0.01 && !interior.is_empty() && infill_kept(strategy, features) {
        let wide = if solid_infill(strategy) && features.variable_width {
            fill_strips(
                &mut paths,
                &interior,
                infill_kind(strategy, ShellBand::Bottom),
                strategy,
                line_width,
                seam_hint,
                &mut hairlines,
            )
        } else {
            interior.clone()
        };
        let infill = if wide.is_empty() {
            Vec::new()
        } else {
            build_infill(&wide, strategy, line_width, features)
        };
        let Some(bead) = combine_bead(strategy, features) else {
            emit_void_fill(
                &mut paths, contours, &interior, strategy, line_width, seam_hint,
            );
            return (
                finish_paths(paths, features),
                wall_ms,
                ms_since(infill_started),
            );
        };
        let shell = if solid_infill(strategy) {
            ShellBand::Bottom
        } else {
            ShellBand::Interior
        };
        let kind = infill_kind(strategy, shell);
        for pts in infill {
            if pts.len() >= 2 {
                *seam_hint = *pts.last().unwrap();
                let mut path = extrusion(kind, strategy, pts, line_width);
                if (bead - features.layer_height).abs() > 1e-6 {
                    path.bead_height = bead;
                }
                path.fit_arcs = arcs;
                paths.push(path);
            }
        }
    }
    // Every void in a wide sparse area is a cell the pattern left on purpose.
    // Only an area too narrow for those cells can be one the pattern missed.
    let cells = if interior.is_empty() {
        Vec::new()
    } else {
        let narrow_sample = crate::inner_prof::Sample::start();
        let mut cells = void_cells(&interior, line_width);
        narrow_sample.void_narrow();
        cells.append(&mut hairlines);
        cells
    };
    let over_hollow = match features.hollow_below.as_deref() {
        Some(hollow) if !hollow.is_empty() && !interior.is_empty() => {
            boolean_intersect(&interior, hollow)
        }
        _ => Vec::new(),
    };
    emit_void_fill_over(
        &mut paths,
        contours,
        &cells,
        &over_hollow,
        strategy,
        line_width,
        seam_hint,
    );
    (
        finish_paths(paths, features),
        wall_ms,
        ms_since(infill_started),
    )
}

/// Tags outer walls. The offset waits until the seam is chosen, so the seam
/// stays on the corner and a scarf ramp, which lands after that, is skipped.
/// `None` does not touch the paths.
pub(super) fn finish_paths(mut paths: Vec<Extrusion>, features: &PathFeatures) -> Vec<Extrusion> {
    if !features.seam_paint.is_empty() {
        for path in &mut paths {
            if !matches!(
                path.kind,
                PathKind::Outer | PathKind::Wall | PathKind::Inner
            ) {
                continue;
            }
            if !geom_closed(path) {
                continue;
            }
            let ring = path.points.len() - 1;
            let (z, h) = (features.z, features.layer_height);
            let at =
                painted_vertex(&path.points[..ring], &features.seam_paint, z, h).or_else(|| {
                    // No vertex in any disk: start at the wall's nearest point
                    // to a disk centre, which a straight side may not have yet.
                    if !path.z_frac.is_empty() || !path.flow_frac.is_empty() {
                        return None;
                    }
                    let (i, q) = painted_edge(&path.points, &features.seam_paint, z, h)?;
                    path.points.insert(i + 1, q);
                    Some(i + 1)
                });
            if let Some(at) = at {
                rotate_closed_at(path, at);
                path.seam = Seam::Fixed;
            }
        }
    }
    if let Some(skin) = features.fuzzy_skin {
        for path in &mut paths {
            if path.kind == PathKind::Outer {
                path.fuzzy = Some(FuzzyMark {
                    skin,
                    z: features.z,
                });
            }
        }
    }
    paths
}

/// With feature speeds off every wall is a `Wall`, so the kind no longer
/// says which one is outermost. The wall planner marks those as it emits them.
pub(super) fn mark_outer_walls(paths: &mut [Extrusion], features: &PathFeatures) {
    if let Some(skin) = features.fuzzy_skin {
        for path in paths.iter_mut().filter(|p| p.kind == PathKind::Wall) {
            path.fuzzy = Some(FuzzyMark {
                skin,
                z: features.z,
            });
        }
    }
}

/// This layer's sparse bead height, or `None` when the bead of a layer above
/// stands in for it. The part's stacking plan (`SparseBead`) decides both;
/// skin layers and solid infill, which the plan does not stack, print at the
/// layer's own height.
pub(super) fn combine_bead(strategy: &ResolvedStrategy, features: &PathFeatures) -> Option<f64> {
    let h = features.layer_height;
    if features.shell != ShellBand::Interior || solid_infill(strategy) {
        return Some(h);
    }
    match features.sparse_bead {
        SparseBead::Own => Some(h),
        SparseBead::Covered => None,
        SparseBead::Stack(height) => Some(height),
    }
}

/// The tallest bead sparse infill of `strategy` may be laid as when layers
/// combine, mm. 3D gyroid may stack up to the nozzle; other patterns keep
/// to `0.75 ×` the nozzle.
pub(crate) fn combine_cap(strategy: &ResolvedStrategy, nozzle_diameter: f64) -> f64 {
    let nozzle = nozzle_diameter.max(0.2);
    if strategy.gyroid_3d && strategy.pattern == InfillPattern::Gyroid {
        nozzle
    } else {
        0.75 * nozzle
    }
}

/// A layer of `strategy` prints sparse infill that a combined bead of a
/// layer above may stand in for: not solid, not empty, and not pruned by
/// the lightning range at `roof_distance_mm` under the nearest roof. `grown`
/// says the layer prints lightning branches grown for this strategy.
pub(crate) fn sparse_stacks(
    strategy: &ResolvedStrategy,
    grown: bool,
    roof_distance_mm: f64,
) -> bool {
    !solid_infill(strategy)
        && strategy.infill_density > 0.01
        && infill_kept_at(strategy, grown, roof_distance_mm)
}

/// Density from which the infill is solid. Lines are already at their
/// closest spacing from 95%, so this only drops the gaps and any crossing.
/// The Infill % fields step by whole percents, so 99 and 100 both land here.
pub(super) const SOLID_DENSITY: f64 = 0.99;

/// Infill that fills the whole region, whatever the pattern.
pub(super) fn solid_infill(strategy: &ResolvedStrategy) -> bool {
    strategy.infill_density >= SOLID_DENSITY - 1e-9
}

pub(super) fn infill_kind(strategy: &ResolvedStrategy, shell: ShellBand) -> PathKind {
    if !strategy.feature_speeds {
        return PathKind::Infill;
    }
    match shell {
        ShellBand::Top => PathKind::Top,
        ShellBand::Bottom => PathKind::Solid,
        ShellBand::Interior => PathKind::Sparse,
    }
}

pub(super) fn wall_kind(outer: bool, strategy: &ResolvedStrategy) -> PathKind {
    if !strategy.feature_speeds {
        PathKind::Wall
    } else if outer {
        PathKind::Outer
    } else {
        PathKind::Inner
    }
}

pub(super) fn infill_kept(strategy: &ResolvedStrategy, features: &PathFeatures) -> bool {
    infill_kept_at(
        strategy,
        features.lightning.is_some(),
        features.roof_distance_mm,
    )
}

fn infill_kept_at(strategy: &ResolvedStrategy, grown: bool, roof_distance_mm: f64) -> bool {
    // Grown lightning prints only the branches some skin needs.
    (strategy.pattern == InfillPattern::Lightning && grown)
        || strategy.lightning_range_mm <= 1e-6
        || roof_distance_mm <= strategy.lightning_range_mm + 1e-6
}

/// Narrowest bead the planner will lay down.
pub(super) fn min_bead(line_width: f64) -> f64 {
    (line_width * 0.45).max(0.2)
}

pub(super) fn inradius(loops: &[Loop], cap: f64) -> f64 {
    inradius_until(loops, cap, |_, _| false)
}

/// The bisection of [`inradius`], stopped once `settled(lo, hi)`. The full
/// search ends in `[lo, hi)`, so a caller that reads the radius through steps
/// that only rise with it, equal at `lo` and `hi`, reads the same from `lo`.
pub(super) fn inradius_until(loops: &[Loop], cap: f64, settled: impl Fn(f64, f64) -> bool) -> f64 {
    let paths = paths_from_loops(loops);
    let mut lo = 0.0;
    let mut hi = cap;
    if loops_from_paths(offset_paths(&paths, -0.05)).is_empty() {
        return 0.0;
    }
    // No interior point is farther from the boundary than half the smaller
    // side of the bounds, so a probe past that is empty and can be skipped.
    // The kept probes are the same midpoints as the full search.
    let limit = loop_bounds(loops)
        .map(|(mn, mx)| (mx[0] - mn[0]).min(mx[1] - mn[1]) * 0.5)
        .unwrap_or(cap);
    for _ in 0..14 {
        if settled(lo, hi) {
            break;
        }
        let mid = (lo + hi) * 0.5;
        if mid > limit || loops_from_paths(offset_paths(&paths, -mid)).is_empty() {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    lo
}

/// The islands of a layer, by whether its walls fit into them side by side.
struct Islands {
    /// Those they do not fit into, each with how wide it is at its widest.
    thin: Vec<(Vec<Loop>, f64)>,
    /// The loops of the others.
    wide: Vec<Loop>,
}

/// The islands of `contours`, those nowhere as wide as `stack` among them
/// thin. `None` when every island is wide.
fn thin_islands(contours: &[Loop], stack: f64) -> Option<Islands> {
    // An outline without holes that is wider than that on average is wide.
    let plain = |l: &Loop| 2.0 * signed_area(l) >= stack * closed_len(l);
    if contours.iter().all(plain) {
        return None;
    }
    let (mut thin, mut wide) = (Vec::new(), Vec::new());
    for island in island_loops(contours) {
        if mean_width(&island) < stack && offset_loops(&island, -stack * 0.5).is_empty() {
            let width = 2.0 * inradius(&island, stack * 0.5);
            thin.push((island, width));
        } else {
            wide.extend(island);
        }
    }
    (!thin.is_empty()).then_some(Islands { thin, wide })
}

/// The beads of an island `width` across at its widest, side by side: as many
/// as fit, each an equal share of it. A loop is two of them, one along each
/// face, and an odd one runs down the middle. A wall thinner than a bead gets
/// one whole bead, a little proud of the model.
fn emit_thin(
    paths: &mut Vec<Extrusion>,
    island: &[Loop],
    width: f64,
    strategy: &ResolvedStrategy,
    line_width: f64,
    seam_hint: &mut [f64; 2],
    features: &PathFeatures,
) {
    let beads = (width / line_width).round().max(1.0) as usize;
    let bead = width / beads as f64;
    for i in 0..beads / 2 {
        let loops = offset_loops(island, -bead * (i as f64 + 0.5));
        let first = paths.len();
        let kind = wall_kind(i == 0, strategy);
        emit_loops(paths, &loops, kind, strategy, bead, seam_hint);
        if i == 0 {
            mark_outer_walls(&mut paths[first..], features);
        }
    }
    if beads % 2 == 1 {
        let core = offset_loops(island, -bead * (beads / 2) as f64);
        let narrow = Narrow {
            bead: [bead.max(line_width * 0.75), line_width * STRIP_BEAD_MAX],
            skip: 0.0,
            short: 0.5,
            dot: bead * 0.35,
        };
        let core = if beads == 1 { island } else { &core };
        emit_middles(paths, core, PathKind::ThinWall, strategy, narrow, seam_hint);
    }
}

/// Beads down the middle of `region`.
pub(super) fn emit_middles(
    paths: &mut Vec<Extrusion>,
    region: &[Loop],
    kind: PathKind,
    strategy: &ResolvedStrategy,
    narrow: Narrow,
    seam_hint: &mut [f64; 2],
) {
    // An outline with a hairline spike crosses itself by a micron. A little
    // in from it, the spike is gone.
    let beads = middles(region, narrow)
        .or_else(|| middles(&union_loops(region), narrow))
        .or_else(|| middles(&offset_loops(region, -0.005), narrow));
    for Middle { line, width } in beads.into_iter().flatten() {
        *seam_hint = line[line.len() - 1];
        paths.push(extrusion(kind, strategy, line, width));
    }
}
