use super::assemble::support_z_gap;
use super::brims::{belt_lines, belt_trunks, merge_spans, subtract_spans, BeltBrim};
use super::elapsed_ms;
use super::parts::{Contours, SupportPlan};
use super::regions::{split_edge, split_extrusions, split_rects, support_half_rects, RegionSplit};
use super::resolve::{resolve, shaft_scales};
use super::zones::layer_strategy;
use crate::poly::{boolean_union, clip_to_rect, loop_bounds, Loop};
use crate::strategy::{
    pure, support_density, support_interface_density, support_speed, ResolvedStrategy,
};
use crate::support::tree::Foot;
use crate::support::{Disk, FloorPlane, SupportLayer, SupportOpts, Supports};
use crate::toolpath::{
    bed_feet, plan_belt_support, plan_brim_lines, plan_support, plan_support_brim,
    plan_support_ribs, plan_support_walls, plan_tree_support, Extrusion,
};
use crate::{
    BlendMode, PathKind, SliceSettings, Stage, StrategyId, SupportSource, SupportStyle, Watch,
};
use rayon::iter::{IntoParallelRefIterator, ParallelIterator};
use std::borrow::Cow;
use std::sync::Arc;
use std::time::Instant;

/// Supports for the part of `cut`, grown among `solid` when other objects
/// stand near, else among the part alone.
pub(super) fn plan_supports(
    cut: &Contours,
    blend: &BlendMode,
    settings: &SliceSettings,
    solid: Option<Arc<Vec<Vec<Loop>>>>,
    floor: Option<FloorPlane>,
    watch: &Watch,
) -> Result<SupportPlan, String> {
    let support_started = Instant::now();
    let mut opts = SupportOpts {
        angle_deg: settings.support_angle,
        z_gap: support_z_gap(settings),
        style: settings.support_style,
        branch_angle_deg: settings.branch_angle,
        tip_diameter: settings.tip_diameter,
        trunk_diameter: settings.trunk_diameter.max(settings.tip_diameter + 0.6),
        density: support_seed_weight(blend),
        load_factor: support_load_factor(blend),
        max_tip_spacing: support_tip_spacing(blend),
        job: settings.job,
        bead_width: settings.line_width,
        line_width: settings.line_width,
        bridge_mm: settings.support_bridge_mm,
        hold_thin: settings.support_hold_thin,
        ..SupportOpts::default()
    };
    opts.floor = floor;
    opts.avoidance = settings.support_avoidance && settings.support_style == SupportStyle::Tree;
    opts.strict_stacking =
        settings.support_strict_stacking && settings.support_style == SupportStyle::Tree;
    opts.source = settings.support_source;
    if settings.support_paint_join {
        opts.paint_join_mm = crate::support::PAINT_JOIN_MM;
    }
    if let Some(xy) = settings.support_xy_gap_mm {
        opts.xy_gap = xy;
    }
    if let Some(layers) = settings.support_interface_layers {
        opts.interface_layers = layers;
    }
    watch.begin(Stage::Supports, cut.bands.len().max(1) as u32);
    if watch.stopped(settings.job) {
        return Err("cancelled".into());
    }
    if !settings.supports {
        let in_air = cut.in_air(opts.angle_deg, &[], 0.0, settings.support_bridge_mm);
        if watch.stopped(settings.job) {
            return Err("cancelled".into());
        }
        watch.fill();
        return Ok(SupportPlan {
            supports: Arc::new(Supports::none(cut.bands.len(), &opts)),
            coverage: Vec::new(),
            in_air: Some(in_air),
            shaft: vec![0.0; cut.bands.len()],
            paths: (0..cut.bands.len()).map(|_| Arc::new(Vec::new())).collect(),
            solid: None,
            support_ms: elapsed_ms(support_started),
            toolpath_ms: 0.0,
        });
    }
    let among = solid.as_deref().map_or(&cut.contours, |s| s);
    let supports = Supports::build_with(
        &cut.bands,
        &cut.contours,
        among,
        &settings.support_paint,
        &opts,
        watch,
    );
    let Some(supports) = supports.filter(|_| !watch.stopped(settings.job)) else {
        return Err("cancelled".into());
    };
    let coverage = supports.coverage(&cut.bands, among);
    let support_ms = elapsed_ms(support_started);
    let shaft = shaft_scales(&supports.layers, settings.support_height_mult);
    let toolpath_started = Instant::now();
    let all: Vec<usize> = (0..cut.bands.len()).collect();
    let paths = paint(
        cut, &supports, &shaft, &all, blend, settings, watch, false, floor,
    )
    .into_iter()
    .map(Arc::new)
    .collect();
    let toolpath_ms = elapsed_ms(toolpath_started);
    // Painted only leaves the rest of the part to print over air, so say so.
    let in_air = (opts.source == SupportSource::Paint).then(|| {
        cut.in_air(
            opts.angle_deg,
            &settings.support_paint,
            opts.paint_join_mm,
            settings.support_bridge_mm,
        )
    });
    if watch.stopped(settings.job) {
        return Err("cancelled".into());
    }
    watch.fill();
    Ok(SupportPlan {
        supports: Arc::new(supports),
        coverage,
        in_air,
        shaft,
        paths,
        solid,
        support_ms,
        toolpath_ms,
    })
}

/// Support paths for each layer `which` names, in its order.
#[allow(clippy::too_many_arguments)]
pub(super) fn paint(
    cut: &Contours,
    supports: &Supports,
    shaft: &[f64],
    which: &[usize],
    blend: &BlendMode,
    settings: &SliceSettings,
    watch: &Watch,
    count: bool,
    floor: Option<FloorPlane>,
) -> Vec<Vec<Extrusion>> {
    let (min, max) = cut.bounds;
    let layers = &supports.layers;
    // A belt foot spreads as wide as a trunk, as a trunk on the bed does.
    let spread = 0.5 * settings.trunk_diameter.max(settings.tip_diameter + 0.6) * 0.95;
    let (brims, anchors) = match floor {
        Some(floor) => belt_lines(cut, supports, floor, settings, spread),
        None => (Vec::new(), Vec::new()),
    };
    let mut painted: Vec<Vec<Extrusion>> = which
        .par_iter()
        .map(|&i| {
            let band = &cut.bands[i];
            let Some(layer) = layers.get(i).filter(|_| !watch.stopped(settings.job)) else {
                return Vec::new();
            };
            let feet = supports.belt_feet(&cut.bands, i, spread);
            let paths = support_paths(
                band.z,
                band.height,
                &cut.contours[i],
                layer,
                shaft.get(i).copied().unwrap_or(0.0),
                blend,
                settings,
                min,
                max,
                i,
                floor,
                &feet,
                brims.get(i).and_then(Option::as_ref),
                anchors.get(i).and_then(Option::as_ref),
            );
            if count {
                watch.tick();
            }
            paths
        })
        .collect();
    if settings.support_needle_contacts && floor.is_some() {
        debug_assert!(which.iter().copied().eq(0..cut.bands.len()));
        // Walk down so every backing check sees the original continuous line.
        for i in (1..painted.len().saturating_sub(1)).rev() {
            if cut.contours[i + 1].is_empty()
                || layers[i].interface.is_empty()
                || layers[i - 1].interface.is_empty()
            {
                continue;
            }
            let (below, here) = painted.split_at_mut(i);
            let (current, above) = here.split_first_mut().unwrap();
            needle_contacts(current, &below[i - 1], &above[0], &layers[i].interface);
        }
    }
    painted
}

/// A tip row must cross the full width of a thin strip and sit on an
/// identical continuous road. Keep split lines and wider roofs intact.
/// Check each strip locally so an unrelated tree does not veto the layer.
pub(super) fn needle_contacts(
    paths: &mut Vec<Extrusion>,
    below: &[Extrusion],
    above: &[Extrusion],
    interface: &[Loop],
) {
    const MAX_WIDTH: f64 = 0.8;
    const MIN_LENGTH: f64 = 4.0;
    let strips: Vec<_> = interface
        .iter()
        .filter(|ring| crate::poly::signed_area(ring) > 0.0)
        .filter_map(|ring| loop_bounds(std::slice::from_ref(ring)))
        .filter(|(min, max)| max[0] - min[0] >= MIN_LENGTH && max[1] - min[1] <= 1.1 * MAX_WIDTH)
        .collect();
    if strips.is_empty() {
        return;
    }

    let eligible = |row: &Extrusion| {
        let &[a, b] = row.points.as_slice() else {
            return false;
        };
        let w = row.width;
        if row.kind != PathKind::SupportInterface
            || w > MAX_WIDTH
            || (a[1] - b[1]).abs() > 0.1 * w
            || (a[0] - b[0]).abs() < MIN_LENGTH
        {
            return false;
        }
        let full_strip = strips.iter().any(|(min, max)| {
            max[1] - min[1] <= 1.1 * w
                && a[1] >= min[1]
                && a[1] <= max[1]
                && (a[0].min(b[0]) - min[0]).abs() < 0.1 * w
                && (a[0].max(b[0]) - max[0]).abs() < 0.1 * w
        });
        if !full_strip
            || !below.iter().any(|p| {
                p.kind == PathKind::SupportInterface
                    && p.width >= w
                    && (p.points == [a, b] || p.points == [b, a])
            })
        {
            return false;
        }
        // Never interrupt the load path to an upper interface or branch.
        !above.iter().any(|p| {
            p.points.windows(2).any(|seg| {
                let pad = w.max(p.width);
                (0..2).all(|d| {
                    seg[0][d].min(seg[1][d]) <= a[d].max(b[d]) + pad
                        && seg[0][d].max(seg[1][d]) >= a[d].min(b[d]) - pad
                })
            })
        })
    };
    let Some(first) = paths.iter().position(&eligible) else {
        return;
    };
    let tail = paths.split_off(first);
    for row in tail {
        if !eligible(&row) {
            paths.push(row);
            continue;
        }
        // One bead long, at most 2 mm centre to centre (45 degree belt coupon).
        // Pin both ends so the first bead can land from either direction.
        let [a, b] = [row.points[0], row.points[1]];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        let intervals = ((length - row.width) / 2.0).ceil() as usize;
        let at = |t: f64| [a[0] + dx * t, a[1] + dy * t];
        paths.extend((0..=intervals).map(|k| {
            let start = (length - row.width) * k as f64 / intervals as f64;
            let mut tip = row.clone();
            tip.points[0] = at(start / length);
            tip.points[1] = at((start + row.width) / length);
            tip.speed = tip.speed.min(20.0);
            tip
        }));
    }
}

/// Paths printed from one layer's support regions and branches.
#[allow(clippy::too_many_arguments)]
pub(super) fn support_paths(
    z: f64,
    height: f64,
    contours: &[Loop],
    layer: &SupportLayer,
    shaft_scale: f64,
    blend: &BlendMode,
    settings: &SliceSettings,
    min: [f64; 3],
    max: [f64; 3],
    layer_index: usize,
    floor: Option<FloorPlane>,
    feet: &[Foot],
    belt_brim: Option<&BeltBrim>,
    belt_anchor: Option<&BeltBrim>,
) -> Vec<Extrusion> {
    let line_width = settings.line_width;
    let (disks, foot, foot_fill) = belt_trunks(&layer.disks, feet, floor, z, contours, settings);
    // On a flat bed the trunks of layer 0 are their feet, filled as a belt
    // foot is. `disks` stays whole for the support brim.
    let foot_fill = foot_fill.as_deref();
    let (trunks, foot) = if floor.is_none() && layer_index == 0 && !disks.is_empty() {
        let (thin, feet) = bed_feet(&disks, line_width);
        (Cow::Owned(thin), feet)
    } else {
        (Cow::Borrowed(&disks[..]), foot)
    };
    // A grid column on the belt falls along gravity, which moves it in slice
    // Y from layer to layer. Its lines fall with it, through a point fixed
    // in the lab, so each layer's lines stand on the lines below.
    let through = floor.map(|floor| [0.0, -z * floor.tan_a()]);
    // A column the slender rule widened. On a flat bed it is filled with its
    // own grid lines carried on, which start from the edge of the column as
    // it was, so they stand on the lines under them as the widening grows.
    // On a belt the column prints as it did, and the widening adds only ribs
    // across its thin direction (`plan_support_ribs`, below).
    let widened;
    let walls_strategy = (!layer.walls.is_empty()).then(|| match blend {
        BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
        other => layer_strategy(other, z, settings),
    });
    let (sparse, through) = match &walls_strategy {
        None => (&layer.sparse[..], through),
        Some(_) if floor.is_some() => (&layer.sparse[..], through),
        Some(strategy) => {
            let spacing = (line_width / support_density(strategy)).clamp(line_width * 1.05, 8.0);
            let pin = through.or_else(|| {
                loop_bounds(&layer.sparse)
                    .map(|(min, max)| [max[0] - spacing * 0.5, min[1] + spacing * 0.5])
            });
            widened = boolean_union(&layer.sparse, &layer.walls);
            (&widened[..], pin)
        }
    };
    // Only supports standing on layer 0 are on the bed. A belt has no flat
    // bed there (`skirt` is off); its brim comes from `belt_brim`.
    let brim_mm = if layer_index == 0 && settings.skirt {
        settings.support_tree_brim_mm.unwrap_or(0.0)
    } else {
        0.0
    };
    let mut paths = Vec::new();
    match blend {
        BlendMode::ByRegion { axis, at_mm } => {
            let split = split_rects(*axis, *at_mm, min, max, contours);
            let tough = resolve(pure(StrategyId::Toughness), settings);
            let speed = resolve(pure(StrategyId::Speed), settings);
            emit_supports(
                &mut paths,
                sparse,
                &layer.interface,
                &trunks,
                &foot,
                foot_fill,
                shaft_scale,
                height,
                &tough,
                &speed,
                Some(split),
                line_width,
                through,
                floor.is_some() && !settings.classic,
            );
        }
        other => {
            let resolved = layer_strategy(other, z, settings);
            emit_supports(
                &mut paths,
                sparse,
                &layer.interface,
                &trunks,
                &foot,
                foot_fill,
                shaft_scale,
                height,
                &resolved,
                &resolved,
                None,
                line_width,
                through,
                floor.is_some() && !settings.classic,
            );
        }
    }
    if let Some(strategy) = walls_strategy.as_ref().filter(|_| shaft_scale > 0.0) {
        let density = support_density(strategy);
        let mut walls = match floor {
            Some(_) => plan_support_ribs(
                &layer.walls,
                strategy,
                line_width,
                density,
                through.unwrap_or_default(),
            ),
            None => plan_support_walls(&layer.walls, strategy, line_width, density),
        };
        if shaft_scale > 1.01 {
            for path in &mut walls {
                path.bead_height = height * shaft_scale;
            }
        }
        paths.extend(walls);
    }
    if let Some(anchor) = belt_anchor {
        // The anchor crosses the support beads on its line, which ties the
        // feet to it; a bead that runs along the anchor is left to itself.
        let along: Vec<[f64; 2]> = paths
            .iter()
            .flat_map(|p| p.points.windows(2))
            .filter(|w| w.iter().all(|q| (q[1] - anchor.y).abs() < line_width))
            .map(|w| [w[0][0].min(w[1][0]), w[0][0].max(w[1][0])])
            .collect();
        let spans = subtract_spans(&anchor.spans, &merge_spans(along));
        let strategy = match blend {
            BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
            other => layer_strategy(other, z, settings),
        };
        // The anchor goes down first, so the layer's feet print onto a line
        // already stuck to the belt.
        let lines = plan_brim_lines(&spans, anchor.y, &strategy, line_width);
        paths.splice(0..0, lines);
    }
    if brim_mm > 1e-6 || belt_brim.is_some() {
        let strategy = match blend {
            BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
            other => layer_strategy(other, z, settings),
        };
        if brim_mm > 1e-6 {
            let region = boolean_union(sparse, &layer.interface);
            let gap = settings
                .support_xy_gap_mm
                .unwrap_or_else(|| SupportOpts::default().xy_gap);
            paths.extend(plan_support_brim(
                &region, &disks, contours, &strategy, line_width, brim_mm, gap,
            ));
        }
        if let Some(brim) = belt_brim {
            paths.extend(plan_brim_lines(&brim.spans, brim.y, &strategy, line_width));
        }
    }
    if let Some(gentle) = settings.gentle() {
        print_gently(&mut paths, gentle);
    }
    paths
}

/// Every support path at the gentle feed and acceleration, the interface at
/// the interface feed when that is slower. The same for every support style:
/// a grid line, a tree tip, a trunk, a foot, and a brim alike. Never faster
/// than the path already was.
pub(super) fn print_gently(paths: &mut [Extrusion], gentle: Gentle) {
    for path in paths.iter_mut() {
        let speed = match path.kind {
            PathKind::SupportInterface => gentle.speed.min(GENTLE_INTERFACE_MM_S),
            PathKind::Support => gentle.speed,
            _ => continue,
        };
        path.speed = path.speed.min(speed);
        path.accel = path.accel.min(gentle.accel);
    }
}

/// How supports print when they print gently.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Gentle {
    pub speed: f64,
    pub accel: f64,
}

/// Support feed under "Print supports gently" when the request names none.
/// Half the Speed strategy's 80 mm/s support feed, and the Toughness
/// strategy's outer wall feed.
pub(crate) const GENTLE_SUPPORT_MM_S: f64 = 40.0;
/// Support acceleration under "Print supports gently" when the request
/// names none. A 40 mm/s line is at speed within 0.4 mm, so it costs almost
/// no time over the feed alone, while the head pushes a standing support
/// with under 60 % of the Speed strategy's 3500 mm/s².
pub(crate) const GENTLE_SUPPORT_ACCEL: f64 = 2000.0;
/// Support interface under "Print supports gently".
pub(super) const GENTLE_INTERFACE_MM_S: f64 = 30.0;

#[allow(clippy::too_many_arguments)]
pub(super) fn support_seed_weight(blend: &BlendMode) -> f64 {
    match blend {
        BlendMode::Single { strategy } => match strategy {
            StrategyId::Toughness => 1.0,
            StrategyId::Speed => 0.15,
        },
        BlendMode::Weight { toughness } => toughness.clamp(0.0, 1.0),
        BlendMode::ByLayer { .. } => 0.45,
        BlendMode::ByRegion { .. } => 0.55,
    }
}

/// 0 is speed, 1 is toughness. Mixed blends sit between them.
pub(super) fn support_toughness(blend: &BlendMode) -> f64 {
    match blend {
        BlendMode::Single { strategy } => match strategy {
            StrategyId::Toughness => 1.0,
            StrategyId::Speed => 0.0,
        },
        BlendMode::Weight { toughness } => toughness.clamp(0.0, 1.0),
        BlendMode::ByLayer { .. } => 0.45,
        BlendMode::ByRegion { .. } => 0.55,
    }
}

/// Interface may bridge this far to the tip that carries it.
/// Speed is 10.8 mm; toughness keeps a 3.5 mm contact grid.
pub(super) fn support_tip_spacing(blend: &BlendMode) -> f64 {
    let t = support_toughness(blend);
    (10.8 - 7.3 * t).clamp(3.2, 12.0)
}

/// Tip-units one tip-sized cross-section may carry.
/// Speed is 5.2; toughness is 1.5, so trunks stay more numerous.
pub(super) fn support_load_factor(blend: &BlendMode) -> f64 {
    let t = support_toughness(blend);
    (5.2 - 3.7 * t).clamp(1.05, 8.0)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_supports(
    paths: &mut Vec<Extrusion>,
    support: &[Loop],
    interface: &[Loop],
    disks: &[Disk],
    feet: &[Loop],
    foot_fill: Option<&[Loop]>,
    shaft_scale: f64,
    layer_height: f64,
    low: &ResolvedStrategy,
    high: &ResolvedStrategy,
    split: Option<RegionSplit>,
    line_width: f64,
    through: Option<[f64; 2]>,
    belt: bool,
) {
    if support.is_empty() && interface.is_empty() && disks.is_empty() && feet.is_empty() {
        return;
    }
    // Hold-thin decides which extra ledges to support and which columns
    // to widen. Once promised, every belt strip needs an actual bead:
    // a scan can miss a column or a dense row on just one layer.
    let fill = if belt {
        plan_belt_support
    } else {
        plan_support
    };
    let paint = |paths: &mut Vec<Extrusion>,
                 region_s: &[Loop],
                 region_i: &[Loop],
                 disks: &[Disk],
                 feet: &[Loop],
                 strategy: &ResolvedStrategy| {
        if shaft_scale > 0.0 {
            let mut sparse = if disks.is_empty() && feet.is_empty() {
                fill(
                    region_s,
                    strategy,
                    line_width,
                    support_density(strategy),
                    false,
                    through,
                )
            } else {
                plan_tree_support(disks, feet, foot_fill, strategy, line_width)
            };
            if shaft_scale > 1.01 {
                for path in &mut sparse {
                    path.bead_height = layer_height * shaft_scale;
                }
            }
            paths.extend(sparse);
        }
        paths.extend(fill(
            region_i,
            strategy,
            line_width,
            support_interface_density(strategy),
            true,
            None,
        ));
    };
    if let Some((low_rect, high_rect)) = split {
        // Part rects stop 2 mm outside this layer's outline. Trunks stand in
        // the air beside that outline. Plan every branch once, then cut the
        // beads on the plane, so a trunk that leans across the cut is not
        // drawn twice and a trunk outside the outline is not dropped.
        if (!disks.is_empty() || !feet.is_empty()) && shaft_scale > 0.0 {
            let mut trunks = plan_tree_support(disks, feet, foot_fill, low, line_width);
            if shaft_scale > 1.01 {
                for path in &mut trunks {
                    path.bead_height = layer_height * shaft_scale;
                }
            }
            if let Some((axis, at)) = split_edge(low_rect, high_rect) {
                let (low_paths, high_paths) = split_extrusions(trunks, axis, at);
                retarget_supports(paths, low_paths, low);
                retarget_supports(paths, high_paths, high);
            } else {
                paths.extend(trunks);
            }
        }
        let (low_cover, high_cover) =
            support_half_rects(support, interface, disks, low_rect, high_rect);
        for (rect, strategy) in [(low_cover, low), (high_cover, high)] {
            let Some(rect) = rect else {
                continue;
            };
            if disks.is_empty() && feet.is_empty() {
                paint(
                    paths,
                    &clip_to_rect(support, rect.0, rect.1),
                    &clip_to_rect(interface, rect.0, rect.1),
                    &[],
                    &[],
                    strategy,
                );
            } else {
                paths.extend(fill(
                    &clip_to_rect(interface, rect.0, rect.1),
                    strategy,
                    line_width,
                    support_interface_density(strategy),
                    true,
                    None,
                ));
            }
        }
    } else {
        paint(paths, support, interface, disks, feet, low);
    }
}

pub(super) fn retarget_supports(
    paths: &mut Vec<Extrusion>,
    side: Vec<Extrusion>,
    strategy: &ResolvedStrategy,
) {
    for mut path in side {
        path.strategy = strategy.id;
        path.speed = support_speed(strategy, false);
        path.travel_speed = strategy.travel_speed;
        path.accel = strategy.accel;
        path.retract_mm = strategy.retract_mm;
        path.retract_min_travel = strategy.retract_min_travel;
        path.fan = strategy.fan;
        path.travel_accel = if strategy.feature_speeds {
            strategy.travel_accel
        } else {
            strategy.accel
        };
        paths.push(path);
    }
}
