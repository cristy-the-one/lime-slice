//! `Shape::primitive`, and the steps that make their own tool: an extrude, a revolve, a loft, a sweep, a sheet, a patch or
//! a NURBS sheet. On a solid (`feature_on`) the tool meets it; with none (`feature`, K2) the tool is the solid.

use std::os::raw::c_int;

use serde_json::Value;

use super::ffi::{lime_tree_extrude, lime_tree_extrude_loops, lime_tree_loft, lime_tree_primitive, lime_tree_revolve, lime_tree_revolve_loops};
use super::gear::build_gear;
use super::group::extrude_cells;
use super::k1::{
    build_loft_v2_shape, build_nurbs_shape, build_patch_shape, build_sheet_shape, build_sweep_shape, encode_loops, extent_flags,
    k1_has_loops, loft_needs_v2, push_shape, NurbsSurfaceSpec,
};
use super::ops::{Op, Primitive, Solid};
use super::part::build_part;
use super::shape::Shape;

const SHAPE_NOTE: &str = "smooth and corners are for a point profile. A loop uses arc and spline segments.";

/// The kernel's numbers for an outline: its plane, then the op's own.
fn numbers(origin: &[f64; 3], turn: &[f64; 3], own: &[f64]) -> Vec<f64> {
    [origin.as_slice(), turn, own].concat()
}

/// K1: a step with loops takes no point profile, and none of what shapes one.
fn loops_alone(profile: &[[f64; 2]], smooth: bool, corners: &[u32]) -> Result<(), String> {
    if !profile.is_empty() {
        return Err("Give a profile or loops, not both.".into());
    }
    if smooth || !corners.is_empty() {
        return Err(SHAPE_NOTE.into());
    }
    Ok(())
}

impl Shape {
    pub(super) fn primitive(solid: &Solid) -> Result<Shape, String> {
        if solid.primitive == Primitive::Gear {
            return build_gear(solid);
        }
        if solid.primitive == Primitive::Part {
            return build_part(solid);
        }
        let p = solid.numbers();
        Shape::made(|error| unsafe {
            lime_tree_primitive(solid.primitive.name().as_ptr(), p.as_ptr(), error)
        })
    }

    /// K2: a feature with no solid under it. The tool is the solid.
    pub(super) fn feature(op: &Op) -> Result<Shape, String> {
        Self::feature_on(None, op, &[]).map(|(shape, _)| shape)
    }

    /// `op` on `from`, with `picks` its faces and edges there. The value is what became of an array's cells.
    pub(super) fn feature_on(from: Option<&Shape>, op: &Op, picks: &[c_int]) -> Result<(Shape, Option<Value>), String> {
        let raw = from.map_or(std::ptr::null(), Shape::raw);
        let with_loops = k1_has_loops(op);
        let built = match op {
            Op::Extrude {
                op: which,
                separate: _,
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
                let mut p = numbers(origin, turn, &[*depth, f64::from(u8::from(*symmetric))]);
                let flags = extent_flags(*depth2, *draft_deg, up_to.as_ref());
                let (depth2, draft_deg) = (depth2.unwrap_or(0.0), draft_deg.unwrap_or(0.0));
                let face = picks.first().copied().unwrap_or(-1);
                if with_loops {
                    loops_alone(profile, *smooth, corners)?;
                    if !clip.is_empty() || corner_radius.is_some() || min_area.is_some() {
                        return extrude_cells(from, op).map(|(shape, cells)| (shape, Some(cells)));
                    }
                    let mut blob = Vec::new();
                    encode_loops(loops, &mut blob);
                    let len = blob.len() as c_int;
                    Shape::made(|error| unsafe {
                        lime_tree_extrude_loops(raw, which.name().as_ptr(), p.as_ptr(), blob.as_ptr(), len, depth2, draft_deg, face, flags, error)
                    })
                } else {
                    push_shape(&mut p, *smooth, corners);
                    let points = profile.as_flattened();
                    let count = profile.len() as c_int;
                    Shape::made(|error| unsafe {
                        lime_tree_extrude(raw, which.name().as_ptr(), p.as_ptr(), points.as_ptr(), count, depth2, draft_deg, face, flags, error)
                    })
                }
            }
            Op::Revolve {
                op: which,
                separate: _,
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
                let [au, av] = axis_origin.unwrap_or([0.0, 0.0]);
                let [du, dv] = axis_dir.unwrap_or([0.0, 1.0]);
                let mut p = numbers(origin, turn, &[au, av, du, dv, angle_deg.unwrap_or(360.0)]);
                if with_loops {
                    loops_alone(profile, *smooth, corners)?;
                    let mut blob = Vec::new();
                    encode_loops(loops, &mut blob);
                    Shape::made(|error| unsafe {
                        lime_tree_revolve_loops(raw, which.name().as_ptr(), p.as_ptr(), blob.as_ptr(), blob.len() as c_int, error)
                    })
                } else {
                    push_shape(&mut p, *smooth, corners);
                    let points = profile.as_flattened();
                    Shape::made(|error| unsafe {
                        lime_tree_revolve(raw, which.name().as_ptr(), p.as_ptr(), points.as_ptr(), profile.len() as c_int, error)
                    })
                }
            }
            Op::Loft {
                op: which,
                separate: _,
                sections,
                ruled,
                guides,
                start_condition,
                end_condition,
                closed,
                smoothing,
                max_degree,
            } => {
                let (start, end) = (start_condition.as_ref(), end_condition.as_ref());
                if loft_needs_v2(sections, guides, start, end, *closed, *smoothing, *max_degree) {
                    build_loft_v2_shape(from, *which, sections, *ruled, guides, start, end, *closed, *smoothing, *max_degree)
                } else {
                    let mut head = Vec::with_capacity(sections.len() * 11);
                    let mut data = Vec::new();
                    let mut blob = Vec::new();
                    let mut loop_at = Vec::with_capacity(sections.len());
                    for (index, section) in sections.iter().enumerate() {
                        let has_loops = !section.loops.is_empty();
                        if with_loops {
                            let kinds = [section.radius.unwrap_or(0.0) > 0.0, !section.profile.is_empty(), has_loops];
                            let why = match kinds.iter().filter(|&&kind| kind).count() {
                                0 => "A section needs a radius, a profile, or loops.",
                                1 if has_loops && (section.smooth || !section.corners.is_empty()) => SHAPE_NOTE,
                                1 => "",
                                _ => "A section takes a radius, a profile, or loops, not more than one.",
                            };
                            if !why.is_empty() {
                                return Err(format!("Section {index}: {why}"));
                            }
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
                    let loop_at = if with_loops { loop_at.as_ptr() } else { std::ptr::null() };
                    Shape::made(|error| unsafe {
                        lime_tree_loft(
                            raw,
                            which.name().as_ptr(),
                            head.as_ptr(),
                            sections.len() as c_int,
                            data.as_ptr(),
                            c_int::from(*ruled),
                            loop_at,
                            blob.as_ptr(),
                            blob.len() as c_int,
                            error,
                        )
                    })
                }
            }
            Op::Sweep {
                op: which,
                separate: _,
                sections,
                spine,
                mode,
                transition,
                scale,
                twist_deg,
                aux_spine,
                cap_start,
                cap_end,
                cap_length,
            } => build_sweep_shape(
                from,
                *which,
                sections,
                spine,
                mode.as_ref(),
                *transition,
                scale,
                *twist_deg,
                aux_spine.as_deref(),
                *cap_start,
                *cap_end,
                *cap_length,
                picks,
            ),
            Op::Sheet { spec } => build_sheet_shape(from, spec),
            Op::Patch {
                boundaries,
                guides,
                points,
                tolerance,
            } => {
                if from.is_none() && boundaries.iter().any(|bound| !bound.edges.is_empty() || bound.face.is_some()) {
                    return Err("A patch that starts a new part uses curves. Pick edges on a sheet that is already open.".into());
                }
                build_patch_shape(from, boundaries, guides, points, *tolerance)
            }
            Op::NurbsSurface {
                poles,
                weights,
                degree_u,
                degree_v,
                knots_u,
                mults_u,
                knots_v,
                mults_v,
                periodic_u,
                periodic_v,
                insert_u,
                insert_v,
                elevate_u,
                elevate_v,
            } => build_nurbs_shape(
                from,
                &NurbsSurfaceSpec {
                    poles,
                    weights,
                    degree_u: *degree_u,
                    degree_v: *degree_v,
                    knots_u,
                    knots_v,
                    mults_u,
                    mults_v,
                    periodic_u: *periodic_u,
                    periodic_v: *periodic_v,
                    insert_u,
                    insert_v,
                    elevate_u: *elevate_u,
                    elevate_v: *elevate_v,
                },
            ),
            _ => Err("A new solid starts from an extrude, a revolve, a loft, a sweep, a sheet, or a patch.".into()),
        };
        built.map(|shape| (shape, None))
    }
}
