use super::fill_lines::scan_through;
use super::infill::clip_infill;
use super::open_order::serpentine;
use super::scarf::polyline_len;
use super::seams::dist2;
use super::{extrusion, Extrusion, PathKind};
use crate::poly::{
    boolean_diff, boolean_intersect, drop_slivers, in_solid, loop_bounds, offset_loops,
    point_in_loop, principal_axis, resolve_nonzero, signed_area, Loop,
};
use crate::strategy::ResolvedStrategy;
use crate::support::Disk;

/// One chord through a support patch the grid spacing skipped.
pub(super) fn support_spine(region: &[Loop]) -> Vec<Vec<[f64; 2]>> {
    let Some((min, max)) = loop_bounds(region) else {
        return Vec::new();
    };
    let c = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5];
    let (a, b) = if max[0] - min[0] >= max[1] - min[1] {
        ([min[0] - 0.5, c[1]], [max[0] + 0.5, c[1]])
    } else {
        ([c[0], min[1] - 0.5], [c[0], max[1] + 0.5])
    };
    clip_infill(vec![vec![a, b]], region)
}

/// Sparse grid (or a denser interface grid) inside `region`.
/// Density and speed come from the resolved strategy. `through` pins the
/// grid to a point, so each layer's lines stand on the lines below however
/// the region's outline changes. `None` starts the grid at the region's edge.
pub fn plan_support(
    region: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    interface: bool,
    through: Option<[f64; 2]>,
) -> Vec<Extrusion> {
    if region.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let spacing = (line_width / density).clamp(line_width * 1.05, 8.0);
    let kind = if interface {
        PathKind::SupportInterface
    } else {
        PathKind::Support
    };
    let mut segs = serpentine(scan_through(region, spacing, 0.0, through), region);
    segs.extend(serpentine(
        scan_through(region, spacing, std::f64::consts::FRAC_PI_2, through),
        region,
    ));
    let mut segs = clip_infill(segs, region);
    if segs.is_empty() {
        segs = support_spine(region);
    }
    let speed = crate::strategy::support_speed(strategy, interface);
    segs.into_iter()
        .filter(|pts| pts.len() >= 2 && polyline_len(pts) > 0.4)
        .map(|pts| {
            let mut path = extrusion(kind, strategy, pts, line_width);
            path.speed = speed;
            path
        })
        .collect()
}

/// `plan_support` on a belt. A patch narrower than the line spacing
/// everywhere prints one line along its length where scan lines cannot.
/// A belt cuts a flat underside in one nozzle plane, a strip a few tenths
/// of a millimetre wide and as long as the ledge: scan lines along it miss
/// it or hit it by the grid's phase, and lines across it are stubs too short
/// to print, so the ledge's first bead was laid over nothing, or not, by
/// where the part sat on the belt. The grid column under such a strip is as
/// thin, and printed a few loose dashes or nothing.
pub fn plan_belt_support(
    region: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    interface: bool,
    through: Option<[f64; 2]>,
) -> Vec<Extrusion> {
    if region.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let spacing = (line_width / density).clamp(line_width * 1.05, 8.0);
    let (strips, wide): (Vec<Vec<Loop>>, Vec<Vec<Loop>>) = crate::support::components(region)
        .into_iter()
        .partition(|comp| offset_loops(comp, -spacing * 0.5).is_empty());
    if strips.is_empty() {
        return plan_support(region, strategy, line_width, density, interface, through);
    }
    // Interface strips print their line alone: a stub across one is no row.
    // A column keeps the lines pinned in the lab that cross it, so a column
    // narrowing toward the belt stays on them, and a line along it is
    // printed only where none does.
    let (mut paths, strips) = if interface {
        let wide: Vec<Loop> = wide.into_iter().flatten().collect();
        let paths = plan_support(&wide, strategy, line_width, density, interface, through);
        (paths, strips)
    } else {
        let paths = plan_support(region, strategy, line_width, density, interface, through);
        let bare = strips
            .into_iter()
            .filter(|comp| {
                !paths.iter().any(|p| {
                    p.points.windows(2).any(|w| {
                        let m = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        in_solid(comp, m[0], m[1])
                    })
                })
            })
            .collect();
        (paths, bare)
    };
    let kind = if interface {
        PathKind::SupportInterface
    } else {
        PathKind::Support
    };
    let speed = crate::strategy::support_speed(strategy, interface);
    for comp in &strips {
        for pts in strip_spine(comp) {
            if pts.len() >= 2 && polyline_len(&pts) > 0.4 {
                let mut path = extrusion(kind, strategy, pts, line_width);
                path.speed = speed;
                paths.push(path);
            }
        }
    }
    paths
}

/// One support wall along each grid column the slender rule widened that is
/// too narrow for the fill lines to cross: lines `line_width / density`
/// apart leave such a column as loose stubs, each a card one bead thick.
/// The wall runs half a bead inside the column's outline and ties them.
pub fn plan_support_walls(
    walls: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
) -> Vec<Extrusion> {
    if walls.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let spacing = (line_width / density).clamp(line_width * 1.05, 8.0);
    let speed = crate::strategy::support_speed(strategy, false);
    let mut paths = Vec::new();
    for comp in crate::support::components(walls) {
        if !offset_loops(&comp, -(spacing + line_width) * 0.5).is_empty() {
            continue;
        }
        let inset = offset_loops(&comp, -line_width * 0.5);
        emit_support_loops(&mut paths, &inset, strategy, line_width, speed);
    }
    paths
}

/// Ribs across each grid column the slender rule widened on a belt. The
/// widening runs along the belt, slice Y, so each rib runs that way too, on
/// the lines `line_width / density` apart that pass through `through`, as
/// the column's own grid lines do: each rib stands on the one under it as
/// the column falls and widens toward the belt, and the column's own line
/// along it ties them. A column too short for any of those lines gets one rib through
/// its middle. Each rib prints alone: a turn from one to the next would run
/// along the widening's edge, which moves from layer to layer.
pub fn plan_support_ribs(
    widened: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    through: [f64; 2],
) -> Vec<Extrusion> {
    if widened.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let spacing = (line_width / density).clamp(line_width * 1.05, 8.0);
    let speed = crate::strategy::support_speed(strategy, false);
    let mut paths = Vec::new();
    for comp in crate::support::components(widened) {
        let Some((min, max)) = loop_bounds(&comp) else {
            continue;
        };
        // The rule widens a belt column along the belt only: ribs run along
        // slice Y, at X on the grid.
        let (lo, hi, pin) = (min[0], max[0], through[0]);
        let first = pin + ((lo + line_width * 0.5 - pin) / spacing).ceil() * spacing;
        let mut at: Vec<f64> = (0..)
            .map(|k| first + k as f64 * spacing)
            .take_while(|&t| t <= hi - line_width * 0.5)
            .collect();
        if at.is_empty() {
            at.push((lo + hi) * 0.5);
        }
        let lines: Vec<Vec<[f64; 2]>> = at
            .into_iter()
            .map(|t| vec![[t, min[1] - 1.0], [t, max[1] + 1.0]])
            .collect();
        for pts in clip_infill(lines, &comp) {
            if pts.len() >= 2 && polyline_len(&pts) > 0.4 {
                let mut path = extrusion(PathKind::Support, strategy, pts, line_width);
                path.speed = speed;
                paths.push(path);
            }
        }
    }
    paths
}

/// The line through a strip's centroid along its major axis, inside it.
pub(super) fn strip_spine(comp: &[Loop]) -> Vec<Vec<[f64; 2]>> {
    let (Some((c, angle)), Some((min, max))) = (principal_axis(&comp[0]), loop_bounds(comp)) else {
        return Vec::new();
    };
    let reach = (max[0] - min[0]).hypot(max[1] - min[1]) + 1.0;
    let d = [angle.cos() * reach, angle.sin() * reach];
    clip_infill(
        vec![vec![[c[0] - d[0], c[1] - d[1]], [c[0] + d[0], c[1] + d[1]]]],
        comp,
    )
}

/// Organic branches: thin tips are one loop, thicker trunks are perimeters of the
/// union of their cross-sections so nearby branches melt into one shape.
/// `feet` are filled inside their walls; `fill`, when given, limits that
/// fill to the part of them it covers. A `hollow` trunk is one wall round
/// nothing: it sets in a third of the time, and for the same plastic it can be
/// three times as stiff.
pub fn plan_tree_support(
    disks: &[Disk],
    feet: &[Loop],
    fill: Option<&[Loop]>,
    hollow: bool,
    strategy: &ResolvedStrategy,
    line_width: f64,
) -> Vec<Extrusion> {
    if disks.is_empty() && feet.is_empty() {
        return Vec::new();
    }
    let speed = crate::strategy::support_speed(strategy, false);
    let mut paths = Vec::new();
    let mut thick: Vec<Loop> = feet.to_vec();
    for d in disks {
        let (c, r) = (d.xy, d.r.max(0.32));
        if r <= line_width * 0.95 {
            let mut path = extrusion(PathKind::Support, strategy, circle_pts(c, r), line_width);
            path.speed = speed;
            paths.push(path);
        } else {
            thick.push(circle_pts(c, r));
        }
    }
    if thick.is_empty() {
        return paths;
    }
    // One union of every cross-section. Folding them in one at a time sent the
    // whole growing shape through Clipper per branch: 388 s on one layer with
    // 4063 branches. A lone section skips Clipper, as the fold did.
    let solid = if thick.len() == 1 {
        thick
    } else {
        resolve_nonzero(thick)
    };
    let inset = offset_loops(&solid, -line_width * 0.5);
    let walls = if inset.is_empty() { solid } else { inset };
    emit_support_loops(&mut paths, &walls, strategy, line_width, speed);
    let in_foot = |l: &Loop| {
        l.iter()
            .any(|p| feet.iter().any(|f| point_in_loop(f, p[0], p[1])))
    };
    let inner: Vec<Loop> = offset_loops(&walls, -line_width * 0.95)
        .into_iter()
        .filter(|l| signed_area(l).abs() >= 0.35 && l.len() >= 3)
        .filter(|l| !hollow || in_foot(l))
        .collect();
    emit_support_loops(&mut paths, &inner, strategy, line_width, speed);
    // A foot is wider than the trunk it carries, so it is filled: the trunk's
    // own loops then stand on beads, not on the foot's hollow middle.
    let mut fill: Vec<Loop> = match fill {
        Some(zone) => boolean_intersect(&inner, zone),
        None => inner.iter().filter(|l| in_foot(l)).cloned().collect(),
    };
    for _ in 0..16 {
        fill = offset_loops(&fill, -line_width * 0.95);
        fill.retain(|l| signed_area(l).abs() >= 0.35 && l.len() >= 3);
        if fill.is_empty() {
            break;
        }
        emit_support_loops(&mut paths, &fill, strategy, line_width, speed);
    }
    paths
}

/// The columns of `region` round the trunks that pass through them. Two beads
/// that crossed on one layer left a lump for the head to hit.
pub fn off_trunks(region: &[Loop], disks: &[Disk], feet: &[Loop]) -> Vec<Loop> {
    let Some((min, max)) = loop_bounds(region) else {
        return Vec::new();
    };
    let near = |d: &&Disk| (0..2).all(|k| d.xy[k] + d.r > min[k] && d.xy[k] - d.r < max[k]);
    let mut trunks = feet.to_vec();
    trunks.extend(disks.iter().filter(near).map(|d| circle_pts(d.xy, d.r.max(0.32))));
    if trunks.is_empty() {
        return region.to_vec();
    }
    drop_slivers(boolean_diff(region, &resolve_nonzero(trunks)), 0.05)
}

/// The trunks standing on a flat bed, split from `disks` (the bed layer's)
/// as feet: each disk wider than a bead becomes a foot outline, which
/// `plan_tree_support` fills as it fills a belt foot. A thinner disk prints
/// as the one circle it was. A hollow foot let the trunk's next layer print
/// inside its inner bead, over bare bed.
pub fn bed_feet(disks: &[Disk], line_width: f64) -> (Vec<Disk>, Vec<Loop>) {
    let (feet, thin): (Vec<Disk>, Vec<Disk>) = disks.iter().partition(|d| d.r > line_width * 0.95);
    let feet = feet.iter().map(|d| circle_pts(d.xy, d.r)).collect();
    (thin, feet)
}

/// Concentric loops outside the layer-0 supports that stand on the bed: the
/// support `region` of a grid and the `disks` of trees alike, kept `gap` off
/// the part. `brim_mm` of 0 prints nothing, and the caller skips this then.
pub fn plan_support_brim(
    region: &[Loop],
    disks: &[Disk],
    part: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    brim_mm: f64,
    gap: f64,
) -> Vec<Extrusion> {
    let loops = crate::support::tree::on_bed_brim(region, disks, part, line_width, brim_mm, gap);
    if loops.is_empty() {
        return Vec::new();
    }
    let speed = crate::strategy::support_speed(strategy, false);
    let mut paths = Vec::new();
    emit_support_loops(&mut paths, &loops, strategy, line_width, speed);
    paths
}

/// A belt layer's brim: one support line along X at slice `y`, over each of
/// `spans`, in order. A span shorter than a line width prints nothing.
pub fn plan_brim_lines(
    spans: &[[f64; 2]],
    y: f64,
    strategy: &ResolvedStrategy,
    line_width: f64,
) -> Vec<Extrusion> {
    let speed = crate::strategy::support_speed(strategy, false);
    spans
        .iter()
        .filter(|span| span[1] - span[0] >= line_width)
        .map(|span| {
            let mut path = extrusion(
                PathKind::Support,
                strategy,
                vec![[span[0], y], [span[1], y]],
                line_width,
            );
            path.speed = speed;
            path
        })
        .collect()
}

pub(super) fn emit_support_loops(
    out: &mut Vec<Extrusion>,
    loops: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    speed: f64,
) {
    for lp in loops {
        if lp.len() < 3 {
            continue;
        }
        let mut pts = lp.clone();
        if dist2(pts[0], *pts.last().unwrap()) > 1e-8 {
            let first = pts[0];
            pts.push(first);
        }
        if polyline_len(&pts) < 0.4 {
            continue;
        }
        let mut path = extrusion(PathKind::Support, strategy, pts, line_width);
        path.speed = speed;
        out.push(path);
    }
}

/// A circle as a closed polyline. Klipper takes each vertex of a loop at a
/// speed that falls with the angle the path turns there, so a 0.78 mm tip of 12
/// sides (30 degrees a turn) crawls at 17 mm/s; 24 sides take it at about
/// 35 mm/s and cut a tree's support time by a tenth.
pub(super) fn circle_pts(c: [f64; 2], r: f64) -> Vec<[f64; 2]> {
    let n = if r > 2.2 { 20 } else { 24 };
    let mut pts: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let a = i as f64 * std::f64::consts::TAU / n as f64;
            [c[0] + r * a.cos(), c[1] + r * a.sin()]
        })
        .collect();
    pts.push(pts[0]);
    pts
}
