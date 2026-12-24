//! Profile v2 (K1): sketches with loops, arcs and holes build on their own path.

use std::os::raw::c_int;

use super::build::{BuildFail, Built};
use super::ffi::{
    lime_tree_blend_surface,
    lime_tree_extrude_loops,
    lime_tree_extrude_loops_extent,
    lime_tree_loft_loops,
    lime_tree_loft_v2,
    lime_tree_nurbs_surface,
    lime_tree_patch,
    lime_tree_replace_face,
    lime_tree_revolve_loops,
    lime_tree_sew,
    lime_tree_sheet,
    lime_tree_split_face,
    lime_tree_sweep,
    lime_tree_thicken,
    lime_tree_trim_split,
    RawShape,
};
use super::group::extrude_cells;
use super::ops::{
    BooleanOp,
    Curve3D,
    Curve3DSegment,
    EdgePick,
    FacePick,
    LoftBoundary,
    LoftSection,
    Op,
    ProfileLoop,
    ProfileSegment,
    SheetMode,
    SheetSpec,
    SurfaceBoundary,
    SurfaceContinuity,
    SweepCap,
    SweepMode,
    SweepTransition,
    ThickenDirection,
    TrimKeep,
};
use super::resolve::Resolved;
use super::shape::Shape;

/// S3: true when a Loft op uses any Loft v2 control (apex, guides, boundary continuity, closed periodic, smoothing, max degree).
pub(super) fn loft_needs_v2(
    sections: &[LoftSection],
    guides: &[Curve3D],
    start_condition: Option<&LoftBoundary>,
    end_condition: Option<&LoftBoundary>,
    closed: bool,
    smoothing: bool,
    max_degree: Option<u8>,
) -> bool {
    sections.iter().any(|s| s.apex.is_some())
        || !guides.is_empty()
        || start_condition.is_some()
        || end_condition.is_some()
        || closed
        || smoothing
        || max_degree.is_some()
}

/// K1. True when an extrude, revolve, or any plain loft section carries loops (Loft v2 handles its own loops).
pub(super) fn k1_has_loops(op: &Op) -> bool {
    match op {
        Op::Extrude { loops, .. } | Op::Revolve { loops, .. } => !loops.is_empty(),
        Op::Loft {
            sections,
            guides,
            start_condition,
            end_condition,
            closed,
            smoothing,
            max_degree,
            ..
        } => {
            !loft_needs_v2(
                sections,
                guides,
                start_condition.as_ref(),
                end_condition.as_ref(),
                *closed,
                *smoothing,
                *max_degree,
            ) && sections.iter().any(|section| !section.loops.is_empty())
        }
        _ => false,
    }
}

/// The blob `decode_profile_loops` reads: loop count, then each loop.
pub(super) fn encode_loops(loops: &[ProfileLoop], out: &mut Vec<f64>) {
    out.push(loops.len() as f64);
    for loop_ in loops {
        out.push(loop_.start[0]);
        out.push(loop_.start[1]);
        out.push(loop_.segments.len() as f64);
        for seg in &loop_.segments {
            match seg {
                ProfileSegment::Line { to } => {
                    out.extend([0.0, to[0], to[1], 0.0]);
                }
                ProfileSegment::Arc { through, to } => {
                    out.extend([1.0, to[0], to[1], 1.0, through[0], through[1]]);
                }
                ProfileSegment::Spline { through, to } => {
                    out.extend([2.0, to[0], to[1], through.len() as f64]);
                    for point in through {
                        out.push(point[0]);
                        out.push(point[1]);
                    }
                }
                ProfileSegment::Nurbs {
                    poles,
                    weights,
                    degree,
                    knots,
                    mults,
                    to,
                } => {
                    out.extend([3.0, to[0], to[1], poles.len() as f64]);
                    for point in poles {
                        out.push(point[0]);
                        out.push(point[1]);
                    }
                    out.push(f64::from(degree.unwrap_or(0)));
                    out.push(weights.len() as f64);
                    out.push(knots.len().min(mults.len()) as f64);
                    out.extend_from_slice(weights);
                    let nk = knots.len().min(mults.len());
                    out.extend_from_slice(&knots[..nk]);
                    for &m in &mults[..nk] {
                        out.push(f64::from(m));
                    }
                }
            }
        }
    }
}

const KNOTS_AND_MULTS: &str = "NURBS knots and multiplicities must be the same length.";

/// --- Organic surfaces S2: encode `Curve3D` for `decode_curve3d` in kernel.cpp.
pub(super) fn encode_curve3d(curve: &Curve3D, resolved_edges: &[c_int], out: &mut Vec<f64>) -> Result<(), String> {
    match curve {
        Curve3D::Polyline { points, closed } => {
            out.extend([0.0, if *closed { 1.0 } else { 0.0 }, points.len() as f64]);
            for p in points {
                out.extend_from_slice(p);
            }
        }
        Curve3D::Spline { points, closed } => {
            out.extend([1.0, if *closed { 1.0 } else { 0.0 }, points.len() as f64]);
            for p in points {
                out.extend_from_slice(p);
            }
        }
        Curve3D::Nurbs {
            poles,
            weights,
            degree,
            knots,
            mults,
            periodic,
        } => {
            if knots.len() != mults.len() {
                return Err(KNOTS_AND_MULTS.into());
            }
            let nk = knots.len();
            out.extend([
                2.0,
                if *periodic { 1.0 } else { 0.0 },
                f64::from(degree.unwrap_or(0)),
                poles.len() as f64,
                weights.len() as f64,
                nk as f64,
            ]);
            for p in poles {
                out.extend_from_slice(p);
            }
            out.extend_from_slice(weights);
            out.extend_from_slice(&knots[..nk]);
            for &m in &mults[..nk] {
                out.push(f64::from(m));
            }
        }
        Curve3D::Segments { start, segments } => {
            out.extend([3.0, 0.0, start[0], start[1], start[2], segments.len() as f64]);
            for seg in segments {
                match seg {
                    Curve3DSegment::Line { to } => {
                        out.extend([0.0, to[0], to[1], to[2], 0.0]);
                    }
                    Curve3DSegment::Arc { through, to } => {
                        out.extend([1.0, to[0], to[1], to[2], 1.0, through[0], through[1], through[2]]);
                    }
                    Curve3DSegment::Spline { through, to } => {
                        out.extend([2.0, to[0], to[1], to[2], through.len() as f64]);
                        for p in through {
                            out.extend_from_slice(p);
                        }
                    }
                    Curve3DSegment::Nurbs {
                        poles,
                        weights,
                        degree,
                        knots,
                        mults,
                        to,
                    } => {
                        if knots.len() != mults.len() {
                            return Err(KNOTS_AND_MULTS.into());
                        }
                        let nk = knots.len();
                        out.extend([3.0, to[0], to[1], to[2], poles.len() as f64]);
                        for p in poles {
                            out.extend_from_slice(p);
                        }
                        out.extend([f64::from(degree.unwrap_or(0)), weights.len() as f64, nk as f64]);
                        out.extend_from_slice(weights);
                        out.extend_from_slice(&knots[..nk]);
                        for &m in &mults[..nk] {
                            out.push(f64::from(m));
                        }
                    }
                }
            }
        }
        Curve3D::Edges { edges } => {
            if resolved_edges.is_empty() && !edges.is_empty() {
                return Err("An edge spine needs an existing solid.".into());
            }
            out.extend([4.0, 0.0, resolved_edges.len() as f64]);
            for &idx in resolved_edges {
                out.push(f64::from(idx));
            }
        }
    }
    Ok(())
}

/// --- Organic surfaces S2: build `Op::Sweep` via `lime_tree_sweep` (standalone when `from` is `None`).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_sweep_shape(
    from: Option<&Shape>,
    which: BooleanOp,
    sections: &[LoftSection],
    spine: &Curve3D,
    mode: Option<&SweepMode>,
    transition: Option<SweepTransition>,
    scale: &[[f64; 2]],
    twist_deg: Option<f64>,
    aux_spine: Option<&Curve3D>,
    cap_start: Option<SweepCap>,
    cap_end: Option<SweepCap>,
    cap_length: Option<f64>,
    resolved_edges: &[c_int],
) -> Result<Shape, String> {
    if sections.is_empty() {
        return Err("A sweep needs at least one profile section.".into());
    }
    let shape_note = "smooth and corners are for a point profile. A loop uses arc, spline, and nurbs segments.";
    let mut head = Vec::with_capacity(sections.len() * 11);
    let mut data = Vec::new();
    let mut blob = Vec::new();
    let mut loop_at = Vec::with_capacity(sections.len());
    for (index, section) in sections.iter().enumerate() {
        let has_radius = section.radius.unwrap_or(0.0) > 0.0;
        let has_profile = !section.profile.is_empty();
        let has_loops = !section.loops.is_empty();
        let kinds = usize::from(has_radius) + usize::from(has_profile) + usize::from(has_loops);
        let prefix = format!("Section {index}: ");
        if kinds > 1 {
            return Err(format!("{prefix}A section takes a radius, a profile, or loops, not more than one."));
        }
        if kinds == 0 {
            return Err(format!("{prefix}A section needs a radius, a profile, or loops."));
        }
        if has_loops && (section.smooth || !section.corners.is_empty()) {
            return Err(format!("{prefix}{shape_note}"));
        }
        head.extend_from_slice(&section.origin);
        head.extend_from_slice(&section.turn);
        head.push(section.radius.unwrap_or(0.0));
        head.push(section.radius_v.unwrap_or(0.0));
        head.push(f64::from(u8::from(section.smooth)));
        head.push(section.profile.len() as f64);
        head.push(section.corners.len() as f64);
        if has_loops {
            loop_at.push(blob.len() as c_int);
            encode_loops(&section.loops, &mut blob);
        } else {
            loop_at.push(-1);
            data.extend(section.profile.iter().flatten().copied());
            data.extend(section.corners.iter().map(|&c| f64::from(c)));
        }
    }
    let mut spine_blob = Vec::new();
    encode_curve3d(spine, resolved_edges, &mut spine_blob)?;
    let mut aux_blob = Vec::new();
    // An auxiliary spine comes as the sweep's `auxSpine` or as `mode: {kind: "auxSpine"}`, never both.
    let from_mode = match mode {
        Some(SweepMode::AuxSpine { spine, .. }) => Some(spine.as_ref()),
        _ => None,
    };
    if from_mode.is_some() && aux_spine.is_some() {
        return Err("Give the auxiliary spine once: as mode {kind: \"auxSpine\"} or as auxSpine, not both.".into());
    }
    if let Some(aux) = from_mode.or(aux_spine) {
        encode_curve3d(aux, &[], &mut aux_blob)?;
    }
    // Mode 3 is an auxiliary spine with its two flags, carried in the binormal's numbers, which it does not use.
    let (mode_id, binormal) = match mode.cloned().unwrap_or_default() {
        SweepMode::CorrectedFrenet => (0, [0.0, 0.0, 1.0]),
        SweepMode::Frenet => (1, [0.0, 0.0, 1.0]),
        SweepMode::FixedBinormal { dir } => (2, dir),
        SweepMode::Through => (4, [0.0, 0.0, 1.0]),
        SweepMode::AuxSpine { curvilinear, keep_contact, .. } => {
            (3, [f64::from(u8::from(curvilinear.unwrap_or(true))), f64::from(u8::from(keep_contact.unwrap_or(false))), 0.0])
        }
    };
    let trans_id = match transition.unwrap_or_default() {
        SweepTransition::Round => 0,
        SweepTransition::Right => 1,
        SweepTransition::Transformed => 2,
    };
    let scale_flat: Vec<f64> = scale.iter().flatten().copied().collect();
    let cap_code = |cap: Option<SweepCap>| match cap {
        None | Some(SweepCap::Flat) => 0,
        Some(SweepCap::Round) => 1,
        Some(SweepCap::Point) => 2,
    };
    let length = cap_length.unwrap_or(0.0);
    if !(0.0..=1000.0).contains(&length) {
        return Err("capLength is how far a round or point cap reaches, in millimetres, above 0 and at most 1000.".into());
    }
    let raw_from = from.map_or(std::ptr::null(), Shape::raw);
    Shape::made(|error| unsafe {
        lime_tree_sweep(
            raw_from,
            which.name().as_ptr(),
            head.as_ptr(),
            sections.len() as c_int,
            if data.is_empty() { std::ptr::null() } else { data.as_ptr() },
            if blob.is_empty() { std::ptr::null() } else { blob.as_ptr() },
            blob.len() as c_int,
            loop_at.as_ptr(),
            spine_blob.as_ptr(),
            spine_blob.len() as c_int,
            if aux_blob.is_empty() { std::ptr::null() } else { aux_blob.as_ptr() },
            aux_blob.len() as c_int,
            mode_id,
            binormal.as_ptr(),
            trans_id,
            if scale_flat.is_empty() { std::ptr::null() } else { scale_flat.as_ptr() },
            scale_flat.len() as c_int,
            twist_deg.unwrap_or(0.0),
            cap_code(cap_start),
            cap_code(cap_end),
            length,
            error,
        )
    })
}

fn encode_loft_boundary(cond: Option<&LoftBoundary>, out: &mut [f64; 6]) {
    *out = [0.0, 0.0, 0.0, 0.0, 1.0, 1.0];
    match cond {
        None | Some(LoftBoundary::Free) => {}
        Some(LoftBoundary::Normal { tension }) => {
            out[0] = 1.0;
            out[5] = tension.unwrap_or(1.0);
        }
        Some(LoftBoundary::Tangent { dir, tension }) => {
            out[0] = 2.0;
            out[1] = 1.0;
            out[2] = dir[0];
            out[3] = dir[1];
            out[4] = dir[2];
            out[5] = tension.unwrap_or(1.0);
        }
        Some(LoftBoundary::Curvature { dir, tension }) => {
            out[0] = 3.0;
            if let Some(d) = dir {
                out[1] = 1.0;
                out[2] = d[0];
                out[3] = d[1];
                out[4] = d[2];
            }
            out[5] = tension.unwrap_or(1.0);
        }
    }
}

/// --- Organic surfaces S3: controlled Loft v2 (apex caps, guide rails, boundary tangency/curvature, closed periodic, degree cap).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_loft_v2_shape(
    from: Option<&Shape>,
    which: BooleanOp,
    sections: &[LoftSection],
    ruled: bool,
    guides: &[Curve3D],
    start_condition: Option<&LoftBoundary>,
    end_condition: Option<&LoftBoundary>,
    closed: bool,
    smoothing: bool,
    max_degree: Option<u8>,
) -> Result<Shape, String> {
    if max_degree.is_some_and(|d| !(2..=10).contains(&d)) {
        return Err("A loft's maxDegree is 2 to 10.".into());
    }
    if smoothing {
        if let Some(degree) = max_degree.filter(|degree| *degree < 5) {
            return Err(format!(
                "maxDegree {degree} cannot be used with smoothing: smoothing builds a C2 surface, which needs maxDegree 5 or higher. Raise maxDegree, or leave smoothing off."
            ));
        }
    }
    let mut head = Vec::with_capacity(sections.len() * 11);
    let mut data = Vec::new();
    let mut blob = Vec::new();
    let mut loop_at = Vec::with_capacity(sections.len());
    let mut apex_flags = Vec::with_capacity(sections.len());
    for (index, section) in sections.iter().enumerate() {
        if let Some(apex) = section.apex {
            head.extend_from_slice(&apex);
            head.extend_from_slice(&[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
            loop_at.push(-1);
            apex_flags.push(1);
            continue;
        }
        let has_radius = section.radius.unwrap_or(0.0) > 0.0;
        let has_profile = !section.profile.is_empty();
        let has_loops = !section.loops.is_empty();
        let kinds = usize::from(has_radius) + usize::from(has_profile) + usize::from(has_loops);
        if kinds != 1 {
            return Err(format!(
                "Section {index}: A section needs exactly one of radius, profile, loops, or apex."
            ));
        }
        // The kernel reads no corners for a loop section, so sending them would shift every later section.
        if has_loops && (section.smooth || !section.corners.is_empty()) {
            return Err(format!(
                "Section {index}: smooth and corners are for a point profile. A loop uses arc, spline, and nurbs segments."
            ));
        }
        head.extend_from_slice(&section.origin);
        head.extend_from_slice(&section.turn);
        head.push(section.radius.unwrap_or(0.0));
        head.push(section.radius_v.unwrap_or(0.0));
        head.push(f64::from(u8::from(section.smooth)));
        head.push(section.profile.len() as f64);
        head.push(section.corners.len() as f64);
        data.extend(section.profile.iter().flatten().copied());
        data.extend(section.corners.iter().map(|&c| f64::from(c)));
        if has_loops {
            loop_at.push(blob.len() as c_int);
            encode_loops(&section.loops, &mut blob);
        } else {
            loop_at.push(-1);
        }
        apex_flags.push(0);
    }
    // One offset copy of the end section steers an end: that sets a direction, never a curvature.
    if matches!(start_condition, Some(LoftBoundary::Curvature { .. })) || matches!(end_condition, Some(LoftBoundary::Curvature { .. })) {
        return Err(
            "A loft cannot match curvature at an end: it steers an end by its direction only. Use a normal or tangent condition."
                .into(),
        );
    }
    let mut guides_blob = Vec::new();
    for g in guides {
        encode_curve3d(g, &[], &mut guides_blob)?;
    }
    let mut s_cond = [0.0; 6];
    let mut e_cond = [0.0; 6];
    encode_loft_boundary(start_condition, &mut s_cond);
    encode_loft_boundary(end_condition, &mut e_cond);
    let conds = [
        s_cond[0], s_cond[1], s_cond[2], s_cond[3], s_cond[4], s_cond[5],
        e_cond[0], e_cond[1], e_cond[2], e_cond[3], e_cond[4], e_cond[5],
    ];
    let raw_from = from.map_or(std::ptr::null(), Shape::raw);
    Shape::made(|error| unsafe {
        lime_tree_loft_v2(
            raw_from,
            which.name().as_ptr(),
            head.as_ptr(),
            sections.len() as c_int,
            if data.is_empty() { std::ptr::null() } else { data.as_ptr() },
            if blob.is_empty() { std::ptr::null() } else { blob.as_ptr() },
            blob.len() as c_int,
            loop_at.as_ptr(),
            apex_flags.as_ptr(),
            c_int::from(ruled),
            c_int::from(closed),
            c_int::from(smoothing),
            c_int::from(max_degree.unwrap_or(0)),
            conds.as_ptr(),
            if guides_blob.is_empty() { std::ptr::null() } else { guides_blob.as_ptr() },
            guides_blob.len() as c_int,
            guides.len() as c_int,
            error,
        )
    })
}

fn encode_sheet_spec(spec: &SheetSpec) -> Result<(c_int, [f64; 10], Vec<f64>, c_int), String> {
    if spec.curves.is_empty() {
        return Err("A sheet needs at least one 3D curve.".into());
    }
    let mode_id: c_int = match spec.mode {
        SheetMode::Extrude => 0,
        SheetMode::Revolve => 1,
        SheetMode::Loft => 2,
        SheetMode::Planar => 3,
    };
    let dir = spec.dir.unwrap_or([0.0, 0.0, 1.0]);
    let axis_origin = spec.axis_origin.unwrap_or([0.0, 0.0, 0.0]);
    let params = [
        dir[0],
        dir[1],
        dir[2],
        spec.distance.unwrap_or(10.0),
        axis_origin[0],
        axis_origin[1],
        axis_origin[2],
        spec.angle_deg.unwrap_or(360.0),
        f64::from(u8::from(spec.ruled)),
        f64::from(u8::from(spec.symmetric)),
    ];
    let mut curves_blob = Vec::new();
    for c in &spec.curves {
        encode_curve3d(c, &[], &mut curves_blob)?;
    }
    Ok((mode_id, params, curves_blob, spec.curves.len() as c_int))
}

/// --- Organic surfaces S4: build an open surface ("Sheet"), standalone when `from` is None.
pub(super) fn build_sheet_shape(from: Option<&Shape>, spec: &SheetSpec) -> Result<Shape, String> {
    let (mode_id, params, curves_blob, curve_count) = encode_sheet_spec(spec)?;
    let raw_from = from.map_or(std::ptr::null(), Shape::raw);
    Shape::made(|error| unsafe {
        lime_tree_sheet(
            raw_from,
            mode_id,
            params.as_ptr(),
            curves_blob.as_ptr(),
            curves_blob.len() as c_int,
            curve_count,
            error,
        )
    })
}

/// --- Organic surfaces S4: sew open faces/shells and auto-promote to solid when watertight.
pub(super) fn build_sew_shape(
    from: &Shape,
    tolerance: Option<f64>,
    make_solid: bool,
    cap_planar: bool,
) -> Result<(Shape, bool, i32), String> {
    let mut promoted: c_int = 0;
    let mut naked: c_int = 0;
    let shape = Shape::made(|error| unsafe {
        lime_tree_sew(
            from.raw(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            tolerance.unwrap_or(1e-3),
            c_int::from(make_solid),
            c_int::from(cap_planar),
            &mut promoted,
            &mut naked,
            error,
        )
    })?;
    Ok((shape, promoted != 0, naked))
}

/// --- Organic surfaces S4: thicken an open sheet into a watertight solid.
pub(super) fn build_thicken_shape(
    from: &Shape,
    thickness: f64,
    direction: Option<ThickenDirection>,
    tolerance: Option<f64>,
) -> Result<Shape, String> {
    let dir_id: c_int = match direction.unwrap_or(ThickenDirection::Normal) {
        ThickenDirection::Normal => 0,
        ThickenDirection::Reverse => 1,
        ThickenDirection::Both => 2,
    };
    Shape::made(|error| unsafe {
        lime_tree_thicken(from.raw(), thickness, dir_id, tolerance.unwrap_or(1e-3), error)
    })
}

/// --- Organic surfaces S4: split a solid or sheet using a sculpted open surface.
pub(super) fn build_trim_split_shape(
    from: &Shape,
    sheet: &SheetSpec,
    keep: Option<TrimKeep>,
) -> Result<(Shape, Option<Shape>), String> {
    let (mode_id, params, curves_blob, curve_count) = encode_sheet_spec(sheet)?;
    let keep_id: c_int = match keep.unwrap_or(TrimKeep::Above) {
        TrimKeep::Above => 0,
        TrimKeep::Below => 1,
        TrimKeep::Both => 2,
    };
    let mut other_raw: *mut RawShape = std::ptr::null_mut();
    let kept = Shape::made(|error| unsafe {
        lime_tree_trim_split(
            from.raw(),
            std::ptr::null(),
            std::ptr::null(),
            mode_id,
            params.as_ptr(),
            curves_blob.as_ptr(),
            curves_blob.len() as c_int,
            curve_count,
            keep_id,
            &mut other_raw,
            error,
        )
    })?;
    let other = std::ptr::NonNull::new(other_raw).map(Shape::own);
    Ok((kept, other))
}

/// --- Organic surfaces S4: replace a face on a solid with a sculpted surface.
pub(super) fn build_replace_face_shape(
    from: &Shape,
    face_index: c_int,
    sheet: &SheetSpec,
) -> Result<Shape, String> {
    let (mode_id, params, curves_blob, curve_count) = encode_sheet_spec(sheet)?;
    Shape::made(|error| unsafe {
        lime_tree_replace_face(
            from.raw(),
            face_index,
            std::ptr::null(),
            std::ptr::null(),
            mode_id,
            params.as_ptr(),
            curves_blob.as_ptr(),
            curves_blob.len() as c_int,
            curve_count,
            error,
        )
    })
}

/// --- Organic surfaces S4: project/imprint a 3D curve onto selected face(s), splitting them.
pub(super) fn build_split_face_shape(
    from: &Shape,
    face_indexes: &[c_int],
    curve: &Curve3D,
    direction: Option<[f64; 3]>,
) -> Result<Shape, String> {
    let mut curve_blob = Vec::new();
    encode_curve3d(curve, &[], &mut curve_blob)?;
    let (has_dir, dir) = match direction {
        Some(d) => (1 as c_int, d),
        None => (0 as c_int, [0.0, 0.0, 1.0]),
    };
    Shape::made(|error| unsafe {
        lime_tree_split_face(
            from.raw(),
            face_indexes.as_ptr(),
            face_indexes.len() as c_int,
            curve_blob.as_ptr(),
            curve_blob.len() as c_int,
            has_dir,
            dir.as_ptr(),
            error,
        )
    })
}

fn continuity_code(continuity: Option<SurfaceContinuity>) -> f64 {
    match continuity {
        None => -1.0,
        Some(SurfaceContinuity::G0) => 0.0,
        Some(SurfaceContinuity::G1) => 1.0,
        Some(SurfaceContinuity::G2) => 2.0,
    }
}

fn boundary_edges(bound: &SurfaceBoundary) -> Vec<c_int> {
    bound
        .edges
        .iter()
        .filter_map(|pick| match pick {
            EdgePick::Ref(edge) => Some(edge.index),
            EdgePick::Index(index) => Some(*index),
            EdgePick::Step(_) => None,
        })
        .collect()
}

fn boundary_face(face: &Option<FacePick>) -> c_int {
    match face {
        Some(FacePick::Ref(face)) => face.index,
        Some(FacePick::Index(index)) => *index,
        None => -1,
    }
}

fn encode_boundary(bound: &SurfaceBoundary, out: &mut Vec<f64>) -> Result<(), String> {
    let edges = boundary_edges(bound);
    out.push(continuity_code(bound.continuity));
    out.push(f64::from(boundary_face(&bound.face)));
    out.push(edges.len() as f64);
    for index in edges {
        out.push(f64::from(index));
    }
    match &bound.curve {
        Some(curve) => {
            out.push(1.0);
            encode_curve3d(curve, &[], out)?;
        }
        None => out.push(0.0),
    }
    Ok(())
}

/// The blob `decode_surface_blob` reads: seven header numbers, then each side, then guides, then points.
fn encode_surface_blob(
    bounds: &[SurfaceBoundary],
    guides: &[Curve3D],
    points: &[[f64; 3]],
    tolerance: Option<f64>,
    tension_a: Option<f64>,
    tension_b: Option<f64>,
    continuity: Option<SurfaceContinuity>,
) -> Result<Vec<f64>, String> {
    let mut out = vec![
        bounds.len() as f64,
        guides.len() as f64,
        points.len() as f64,
        tolerance.unwrap_or(0.0),
        // NaN is "not sent": the kernel takes 1 then, and refuses a tension sent as 0 or less.
        tension_a.unwrap_or(f64::NAN),
        tension_b.unwrap_or(f64::NAN),
        continuity_code(continuity),
    ];
    for bound in bounds {
        encode_boundary(bound, &mut out)?;
    }
    for guide in guides {
        encode_curve3d(guide, &[], &mut out)?;
    }
    for point in points {
        out.extend_from_slice(point);
    }
    Ok(out)
}

/// --- Organic surfaces S5: fill an opening. `from` is None when the patch starts a part from curves.
pub(super) fn build_patch_shape(
    from: Option<&Shape>,
    boundaries: &[SurfaceBoundary],
    guides: &[Curve3D],
    points: &[[f64; 3]],
    tolerance: Option<f64>,
) -> Result<Shape, String> {
    let blob = encode_surface_blob(boundaries, guides, points, tolerance, None, None, None)?;
    let raw_from = from.map_or(std::ptr::null(), Shape::raw);
    Shape::made(|error| unsafe { lime_tree_patch(raw_from, blob.as_ptr(), blob.len() as c_int, error) })
}

/// --- Organic surfaces S5: bridge two open edges or chains.
pub(super) fn build_blend_shape(
    from: &Shape,
    a: &SurfaceBoundary,
    b: &SurfaceBoundary,
    continuity: Option<SurfaceContinuity>,
    tension_a: Option<f64>,
    tension_b: Option<f64>,
    tolerance: Option<f64>,
) -> Result<Shape, String> {
    let blob = encode_surface_blob(
        &[a.clone(), b.clone()],
        &[],
        &[],
        tolerance,
        tension_a,
        tension_b,
        continuity,
    )?;
    Shape::made(|error| unsafe {
        lime_tree_blend_surface(from.raw(), blob.as_ptr(), blob.len() as c_int, error)
    })
}

/// K3 bits for the C side: bit 0 a second depth, bit 1 a draft, bit 2 a face to stop at. 0 is a plain extrude.
pub(super) fn extent_flags<T>(depth2: Option<f64>, draft_deg: Option<f64>, up_to: Option<T>) -> c_int {
    c_int::from(depth2.is_some()) | (c_int::from(draft_deg.is_some()) << 1) | (c_int::from(up_to.is_some()) << 2)
}

/// K1 profile v2. Separate from the point-profile arms so those stay as they are.
pub(super) fn build_k1_loops(from: &Shape, resolved: Resolved) -> Result<Built, BuildFail> {
    let Resolved { op, picks } = resolved;
    let shape_note = "smooth and corners are for a point profile. A loop uses arc and spline segments.";
    let kept = match &op {
        Op::Extrude {
            op: which,
            origin,
            turn,
            profile,
            depth,
            symmetric,
            smooth,
            corners,
            depth2,
            draft_deg,
            up_to,
            loops,
            clip,
            corner_radius,
            min_area,
        } => {
            if !profile.is_empty() {
                return Err(BuildFail::plain("Give a profile or loops, not both."));
            }
            if *smooth || !corners.is_empty() {
                return Err(BuildFail::plain(shape_note));
            }
            if !clip.is_empty() || corner_radius.is_some() || min_area.is_some() {
                let (kept, cells) = extrude_cells(Some(from), &op).map_err(BuildFail::plain)?;
                let report = Some(("cells", cells));
                return Ok(Built {
                    op,
                    kept,
                    other: None,
                    pieces: Vec::new(),
                    pins: None,
                    numbered: None,
                    joined: None,
                    skipped: 0,
                    sides: Vec::new(),
                    report,
                });
            }
            let p = [
                origin[0],
                origin[1],
                origin[2],
                turn[0],
                turn[1],
                turn[2],
                *depth,
                f64::from(u8::from(*symmetric)),
            ];
            let mut blob = Vec::new();
            encode_loops(loops, &mut blob);
            match extent_flags(*depth2, *draft_deg, up_to.as_ref()) {
                0 => Shape::made(|error| unsafe {
                    lime_tree_extrude_loops(
                        from.raw(),
                        which.name().as_ptr(),
                        p.as_ptr(),
                        blob.as_ptr(),
                        blob.len() as c_int,
                        error,
                    )
                }),
                flags => Shape::made(|error| unsafe {
                    lime_tree_extrude_loops_extent(
                        from.raw(),
                        which.name().as_ptr(),
                        p.as_ptr(),
                        blob.as_ptr(),
                        blob.len() as c_int,
                        depth2.unwrap_or(0.0),
                        draft_deg.unwrap_or(0.0),
                        picks.first().copied().unwrap_or(-1),
                        flags,
                        error,
                    )
                }),
            }
        }
        Op::Revolve {
            op: which,
            origin,
            turn,
            profile,
            axis_origin,
            axis_dir,
            angle_deg,
            smooth,
            corners,
            loops,
        } => {
            if !profile.is_empty() {
                return Err(BuildFail::plain("Give a profile or loops, not both."));
            }
            if *smooth || !corners.is_empty() {
                return Err(BuildFail::plain(shape_note));
            }
            let [au, av] = axis_origin.unwrap_or([0.0, 0.0]);
            let [du, dv] = axis_dir.unwrap_or([0.0, 1.0]);
            let p = [
                origin[0],
                origin[1],
                origin[2],
                turn[0],
                turn[1],
                turn[2],
                au,
                av,
                du,
                dv,
                angle_deg.unwrap_or(360.0),
            ];
            let mut blob = Vec::new();
            encode_loops(loops, &mut blob);
            Shape::made(|error| unsafe {
                lime_tree_revolve_loops(
                    from.raw(),
                    which.name().as_ptr(),
                    p.as_ptr(),
                    blob.as_ptr(),
                    blob.len() as c_int,
                    error,
                )
            })
        }
        Op::Loft {
            op: which,
            sections,
            ruled,
            ..
        } => {
            let mut head = Vec::with_capacity(sections.len() * 11);
            let mut data = Vec::new();
            let mut blob = Vec::new();
            let mut loop_at = Vec::with_capacity(sections.len());
            for (index, section) in sections.iter().enumerate() {
                let has_radius = section.radius.unwrap_or(0.0) > 0.0;
                let has_profile = !section.profile.is_empty();
                let has_loops = !section.loops.is_empty();
                let kinds = usize::from(has_radius) + usize::from(has_profile) + usize::from(has_loops);
                let prefix = format!("Section {index}: ");
                if kinds > 1 {
                    return Err(BuildFail::plain(format!("{prefix}A section takes a radius, a profile, or loops, not more than one.")));
                }
                if kinds == 0 {
                    return Err(BuildFail::plain(format!("{prefix}A section needs a radius, a profile, or loops.")));
                }
                if has_loops && (section.smooth || !section.corners.is_empty()) {
                    return Err(BuildFail::plain(format!("{prefix}{shape_note}")));
                }
                head.extend_from_slice(&section.origin);
                head.extend_from_slice(&section.turn);
                head.push(section.radius.unwrap_or(0.0));
                head.push(section.radius_v.unwrap_or(0.0));
                head.push(f64::from(u8::from(section.smooth)));
                head.push(section.profile.len() as f64);
                head.push(section.corners.len() as f64);
                data.extend(section.profile.iter().flatten().copied());
                data.extend(section.corners.iter().map(|&corner| f64::from(corner)));
                if has_loops {
                    loop_at.push(blob.len() as c_int);
                    encode_loops(&section.loops, &mut blob);
                } else {
                    loop_at.push(-1);
                }
            }
            let data_ptr = if data.is_empty() { std::ptr::null() } else { data.as_ptr() };
            Shape::made(|error| unsafe {
                lime_tree_loft_loops(
                    from.raw(),
                    which.name().as_ptr(),
                    head.as_ptr(),
                    sections.len() as c_int,
                    data_ptr,
                    c_int::from(*ruled),
                    loop_at.as_ptr(),
                    blob.as_ptr(),
                    blob.len() as c_int,
                    error,
                )
            })
        }
        _ => return Err(BuildFail::plain("A profile needs a loop.")),
    };
    match kept {
        Ok(kept) => Ok(Built {
            op,
            kept,
            other: None,
            pieces: Vec::new(),
            pins: None,
            numbered: None,
            joined: None,
            skipped: 0,
            sides: Vec::new(),
            report: None,
        }),
        Err(message) => Err(BuildFail::plain(message)),
    }
}

/// A profile's smooth flag, its corner count, and its corners, after an op's own numbers.
pub(super) fn push_shape(p: &mut Vec<f64>, smooth: bool, corners: &[u32]) {
    p.push(f64::from(u8::from(smooth)));
    p.push(corners.len() as f64);
    p.extend(corners.iter().map(|&c| f64::from(c)));
}

/// One NURBS sheet: the grid, its knots, and any knot insertion or degree elevation still to apply.
/// U and V are named fields, so a swapped direction is a different field, not a swapped argument.
pub(super) struct NurbsSurfaceSpec<'a> {
    pub(super) poles: &'a [Vec<[f64; 3]>],
    pub(super) weights: &'a [Vec<f64>],
    pub(super) degree_u: Option<u32>,
    pub(super) degree_v: Option<u32>,
    pub(super) knots_u: &'a [f64],
    pub(super) knots_v: &'a [f64],
    pub(super) mults_u: &'a [u32],
    pub(super) mults_v: &'a [u32],
    pub(super) periodic_u: bool,
    pub(super) periodic_v: bool,
    /// Each pair is `[parameter, times]` in U.
    pub(super) insert_u: &'a [[f64; 2]],
    /// Each pair is `[parameter, times]` in V.
    pub(super) insert_v: &'a [[f64; 2]],
    pub(super) elevate_u: Option<u32>,
    pub(super) elevate_v: Option<u32>,
}

/// S6 blob, matching `build_nurbs_surface` in kernel.cpp:
/// `[nu, nv, degreeU, degreeV, periodicU, periodicV, nKnotsU, nKnotsV, nWeights, nInsertU, nInsertV, elevateU, elevateV,
///  poles (nu*nv*3), weights (nWeights), knotsU, multsU, knotsV, multsV, insertU pairs, insertV pairs]`.
/// Degree 0 means the kernel's default of 3. Elevate 0 means do not elevate.
pub(super) fn encode_nurbs_blob(surface: &NurbsSurfaceSpec<'_>) -> Result<Vec<f64>, String> {
    // Left out, a degree is 3; an explicit 0 is refused, in the app's words (the blob's 0 means "left out").
    if surface.degree_u == Some(0) || surface.degree_v == Some(0) {
        return Err("This NURBS surface could not be built.".into());
    }
    let nu = surface.poles.len();
    let nv = surface.poles.first().map(|row| row.len()).unwrap_or(0);
    if nu > 0 && surface.poles.iter().any(|row| row.len() != nv) {
        return Err("Every row of this surface needs the same number of poles.".into());
    }
    let mut out = Vec::with_capacity(13 + nu * nv * 3 + surface.weights.len() * nv);
    out.extend_from_slice(&[
        nu as f64,
        nv as f64,
        surface.degree_u.unwrap_or(0) as f64,
        surface.degree_v.unwrap_or(0) as f64,
        f64::from(u8::from(surface.periodic_u)),
        f64::from(u8::from(surface.periodic_v)),
        surface.knots_u.len() as f64,
        surface.knots_v.len() as f64,
        if surface.weights.is_empty() { 0.0 } else { (nu * nv) as f64 },
        surface.insert_u.len() as f64,
        surface.insert_v.len() as f64,
        surface.elevate_u.unwrap_or(0) as f64,
        surface.elevate_v.unwrap_or(0) as f64,
    ]);
    for row in surface.poles {
        for pole in row {
            out.extend_from_slice(pole);
        }
    }
    if !surface.weights.is_empty() {
        if surface.weights.len() != nu || surface.weights.iter().any(|row| row.len() != nv) {
            // The kernel counts these and refuses a grid that does not match.
            out[8] = surface.weights.iter().map(|row| row.len()).sum::<usize>() as f64;
        }
        for row in surface.weights {
            for weight in row {
                out.push(*weight);
            }
        }
    }
    out.extend_from_slice(surface.knots_u);
    out.extend(surface.mults_u.iter().map(|m| *m as f64));
    out.extend_from_slice(surface.knots_v);
    out.extend(surface.mults_v.iter().map(|m| *m as f64));
    for pair in surface.insert_u {
        out.extend_from_slice(pair);
    }
    for pair in surface.insert_v {
        out.extend_from_slice(pair);
    }
    Ok(out)
}

/// S6: one NURBS sheet. `from` is None when the surface starts a part.
pub(super) fn build_nurbs_shape(from: Option<&Shape>, surface: &NurbsSurfaceSpec<'_>) -> Result<Shape, String> {
    let blob = encode_nurbs_blob(surface)?;
    let raw_from = from.map_or(std::ptr::null(), Shape::raw);
    Shape::made(|error| unsafe { lime_tree_nurbs_surface(raw_from, blob.as_ptr(), blob.len() as c_int, error) })
}
