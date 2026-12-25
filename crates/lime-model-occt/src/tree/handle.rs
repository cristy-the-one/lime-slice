//! `Store::handle`: one arm per request.

use base64::Engine;
use serde_json::json;

use super::{doc_in, lettering, rebuilt_differently, root_shape, NodeId, Store, ROOT};
use super::fit_coupon::fit_coupon_reply;
use super::group::SectionBudget;
use super::outcome::{Answer, Failure, Part};
use super::partition::PieceKeys;
use super::request::{ExportFormat, OwnEdit, Request, ToolEdit};
use super::resolve::resolve_one_face;
use super::shape::Shape;
use super::step_solids::{named_solids_of, STEP_SOLIDS_MAX};

impl Store {
    pub(super) fn handle(&mut self, request: Request) -> Result<Answer, Failure> {
        match request {
            Request::Capabilities => Ok(Answer::Plain(
                json!({"stepMeshing": cfg!(lime_occt_step)}).to_string(),
            )),
            Request::KeptSteps => Ok(Answer::Plain(self.kept.stats().to_string())),
            Request::ForgetSteps => {
                self.kept.forget();
                Ok(Answer::Plain(json!({ "ok": true }).to_string()))
            }
            Request::MeshStep { data_b64, chord_mm } => {
                if !chord_mm.is_finite() || !(0.01..=2.0).contains(&chord_mm) {
                    return Err(Failure::Message(
                        "STEP chord tolerance must be from 0.01 to 2 mm".into(),
                    ));
                }
                let mut shape = root_shape(Some(data_b64), None, None, None, None)?;
                // Asked as the view asks (`meshQuality: "display"`), the reply carries the plate mesh's corner normals:
                // Prepare and Pose shade a stored solid's plate mesh with them. The mesh itself is the same either way.
                let plate_normals = self.display;
                // meshStep keeps no document, so the kernel record notes the box before the shape is dropped.
                #[cfg(lime_occt_test_hooks)]
                let mesh_bounds = if std::env::var_os("LIME_OCCT_AB").is_some() {
                    shape.bounds()
                } else {
                    None
                };
                let made = shape.reply_with(ROOT, chord_mm, false, plate_normals)?;
                #[cfg(lime_occt_test_hooks)]
                super::ab::note_bounds(mesh_bounds);
                Ok(Answer::Object(made))
            }
            Request::SewMesh { positions_b64, tolerance_mm } => Ok(Answer::Plain(
                super::sew_mesh::sew_mesh_reply(&positions_b64, tolerance_mm).map_err(Failure::Message)?,
            )),
            Request::TextFonts => Ok(Answer::Plain(lettering::fonts_reply())),
            Request::TextFontAdd { data_b64, face } => Ok(Answer::Plain(
                crate::text::user::add_reply(&data_b64, face).map_err(Failure::Message)?,
            )),
            Request::TextFontPack { id, uses } => {
                let uses: Vec<crate::text::user::Use> = uses
                    .into_iter()
                    .map(|u| crate::text::user::Use { text: u.text, style: u.style, weight: u.weight })
                    .collect();
                Ok(Answer::Plain(
                    crate::text::user::pack_reply(&id, &uses).map_err(Failure::Message)?,
                ))
            }
            Request::TextCurved {
                key,
                node,
                point,
                text,
                font,
                style,
                height,
                depth,
                cut,
                spacing,
                line_spacing,
                align,
                angle_deg,
                along,
                flip,
                wrap,
                weight,
                stroke_mm,
                line_mm,
                step_mm,
            } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let spec = crate::text::Spec {
                    text,
                    font,
                    style,
                    height,
                    spacing,
                    line_spacing,
                    align: align.unwrap_or_default(),
                    angle_deg: angle_deg.unwrap_or(0.0),
                    weight,
                    stroke_mm,
                };
                Ok(Answer::Plain(
                    lettering::curved_reply(
                        shape,
                        &spec,
                        point,
                        depth,
                        cut,
                        along.as_deref(),
                        flip.unwrap_or(false),
                        wrap.as_deref(),
                        line_mm.unwrap_or(0.4),
                        step_mm.unwrap_or(0.5),
                    )
                    .map_err(Failure::Message)?,
                ))
            }
            Request::TextLayout {
                text,
                font,
                style,
                height,
                spacing,
                line_spacing,
                align,
                angle_deg,
                weight,
                stroke_mm,
                line_mm,
                step_mm,
            } => {
                let spec = crate::text::Spec {
                    text,
                    font,
                    style,
                    height,
                    spacing,
                    line_spacing,
                    align: align.unwrap_or_default(),
                    angle_deg: angle_deg.unwrap_or(0.0),
                    weight,
                    stroke_mm,
                };
                Ok(Answer::Plain(
                    lettering::layout_reply(&spec, line_mm.unwrap_or(0.4), step_mm.unwrap_or(0.05))
                        .map_err(Failure::Message)?,
                ))
            }
            Request::FitCoupon { spec } => Ok(Answer::Plain(
                fit_coupon_reply(&spec, true, false)
                    .map_err(Failure::Message)?
                    .to_string(),
            )),
            Request::StepSolids { data_b64, files } => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data_b64.trim())
                    .map_err(|err| Failure::Message(err.to_string()))?;
                let solids = named_solids_of(&bytes).map_err(Failure::Message)?;
                let mut rows = Vec::with_capacity(solids.len());
                for read in &solids {
                    let (name, solid) = (&read.name, &read.shape);
                    let mut row = json!({ "name": name, "volumeMm3": solid.check().volume_mm3, "bounds": solid.bounds() });
                    if let Some(colour) = &read.colour {
                        row["colour"] = json!(colour);
                    }
                    if files {
                        let piece =
                            Shape::step_bytes_of(&[solid.raw()], std::slice::from_ref(name), &[], &[])
                                .map_err(Failure::Message)?;
                        row["bytesBase64"] =
                            json!(base64::engine::general_purpose::STANDARD.encode(&piece));
                    }
                    rows.push(row);
                }
                Ok(Answer::Plain(json!({ "solids": rows }).to_string()))
            }
            Request::StepAssembly { data_b64 } => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data_b64.trim())
                    .map_err(|err| Failure::Message(err.to_string()))?;
                let json = Shape::read_step_assembly(&bytes).map_err(Failure::Message)?;
                Ok(Answer::Plain(json))
            }
            Request::ShapeSolids { data_b64 } => {
                let shape = root_shape(Some(data_b64), None, None, None, None)?;
                let more = format!("This shape has more than {STEP_SOLIDS_MAX} solids");
                let solids = shape
                    .solids_up_to(STEP_SOLIDS_MAX, &more)
                    .map_err(Failure::Message)?;
                let mut rows = Vec::with_capacity(solids.len());
                for solid in &solids {
                    let bytes = solid.brep_bytes().map_err(Failure::Message)?;
                    let mut row = json!({
                        "volumeMm3": solid.fingerprint().volume_mm3,
                        "bytesBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
                    });
                    if let Some(bounds) = solid.bounds() {
                        row["bounds"] = json!({
                            "min": [bounds[0], bounds[1], bounds[2]],
                            "max": [bounds[3], bounds[4], bounds[5]],
                        });
                    }
                    rows.push(row);
                }
                Ok(Answer::Plain(json!({ "solids": rows }).to_string()))
            }
            Request::Open {
                key,
                data_b64,
                step_path,
                box_mm,
                primitive,
                feature,
                fingerprint,
                chord_mm,
                nodes,
                current,
                seed,
                quiet,
            } => {
                let step_root = step_path.is_some() || data_b64.as_deref().is_some_and(super::is_step_data);
                let trail = self.root_trail(data_b64.as_deref(), box_mm.as_ref(), primitive.as_ref(), feature.as_deref());
                let before = trail.and_then(|trail| self.kept_root(&trail));
                let reused = before.is_some();
                let root = match before {
                    Some(root) => root,
                    None => root_shape(data_b64, step_path, box_mm, primitive, feature.map(|op| *op))?,
                };
                if let Some(saved) = fingerprint {
                    let got = root.fingerprint();
                    if !saved.matches(&got) {
                        return Err(Failure::Broken {
                            node: ROOT,
                            message: rebuilt_differently(&got, &saved),
                        });
                    }
                }
                self.open(
                    key,
                    root,
                    trail,
                    step_root,
                    nodes,
                    current,
                    seed,
                    (!quiet).then_some(chord_mm),
                )
                .map(|mut answer| {
                    if let Answer::Held { fields, .. } = &mut answer {
                        if reused {
                            fields.push(("reused", Part::Json("true".into())));
                        }
                    }
                    answer
                })
            }
            Request::Apply {
                key,
                parent,
                node,
                op,
                chord_mm,
                other_key,
                piece_keys,
                pins_key,
                mesh,
            } => {
                let keys = PieceKeys {
                    other: other_key,
                    list: piece_keys,
                    pins: pins_key,
                    mesh,
                };
                self.apply(key, parent, node, op, chord_mm, keys)
            }
            Request::Fold {
                key,
                parent,
                node,
                op,
                last,
                chord_mm,
            } => self.fold(key, parent, node, op, last, chord_mm),
            Request::ToolBox { op } => Ok(Answer::Plain(
                if self.reuse {
                    self.kept.answer("toolBox", &op, || super::group::tool_box_reply(&op))
                } else {
                    super::group::tool_box_reply(&op)
                }
                .map_err(Failure::Message)?,
            )),
            Request::Unfold {
                key,
                from,
                last,
                nodes,
            } => self.unfold(key, from, last, nodes),
            Request::Probe {
                key,
                node,
                op,
                preview,
                chord_mm,
            } => self.probe(&key, node, op, preview.then_some(chord_mm)),
            Request::Edit {
                key,
                parent,
                node,
                op,
                replay,
                tools,
                chord_mm,
                piece_keys,
                pins_key,
                keep_broken,
            } => {
                if keep_broken && !tools.is_empty() {
                    return Err(Failure::Message(
                        "keepBroken is only for an edit of one tree".into(),
                    ));
                }
                let mut levels = tools;
                levels.push(ToolEdit {
                    key,
                    parent,
                    node,
                    op,
                    replay,
                });
                let own = OwnEdit {
                    piece_keys,
                    pins_key,
                    keep_broken,
                };
                self.edit(levels, chord_mm, own)
            }
            Request::Goto {
                key,
                node,
                chord_mm,
            } => self.goto(key, node, chord_mm),
            Request::ExactVolume { key, node } => {
                self.ensure(&key, node)?;
                let text = doc_in(&mut self.docs, &key)?
                    .shape(node)
                    .exact_volume_text()
                    .map_err(Failure::Message)?;
                Ok(Answer::Plain(format!(r#"{{"exactVolumeMm3":{text}}}"#)))
            }
            Request::Refs { key, node, faces, edges } => {
                self.ensure(&key, node)?;
                let text = doc_in(&mut self.docs, &key)?
                    .shape(node)
                    .named_refs(&faces, &edges)
                    .map_err(Failure::Message)?;
                Ok(Answer::Plain(text))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::VolumePaths { key, node } => {
                self.ensure(&key, node)?;
                let text = doc_in(&mut self.docs, &key)?.shape(node).volume_paths_json();
                Ok(Answer::Plain(text))
            }
            Request::Drop { key, node } => self.drop_branch(key, node),
            Request::Close { key } => {
                if self.names_tool(&key, None) {
                    return Err(Failure::Message(
                        "A step of another part's history uses this part as its tool, so it stays open"
                            .into(),
                    ));
                }
                self.docs.remove(&key);
                self.replies.retain(|reply| reply.key != key);
                Ok(Answer::Plain(json!({ "ok": true }).to_string()))
            }
            Request::Distance {
                key,
                node,
                a_kind,
                a_index,
                b_kind,
                b_index,
            } => {
                self.ensure(&key, node)?;
                let distance = doc_in(&mut self.docs, &key)?
                    .shape(node)
                    .distance(&a_kind, a_index, &b_kind, b_index)
                    .map_err(Failure::Message)?;
                Ok(Answer::Plain(
                    json!({ "id": node, "distanceMm": distance }).to_string(),
                ))
            }
            // --- Print transitions, auto-find.
            Request::TransitionFind {
                key,
                node,
                build,
                up,
                limit_deg,
                fix,
            } => self.transition_find(&key, node, build, up, limit_deg, fix),
            Request::EdgeChain { key, node, edge } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let (edges, closed) = shape
                    .edge_chain(edge)
                    .ok_or_else(|| Failure::Message("That edge is not on this solid".into()))?;
                Ok(Answer::Plain(
                    json!({ "id": node, "edge": edge, "edges": edges, "closed": closed }).to_string(),
                ))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TextTestFont { family, fs_type, variable } => {
                use crate::text::synth::Synth;
                let mut font = Synth::simple(&family).with_fs_type(fs_type);
                if let Some([min, max]) = variable {
                    font = font.variable(min, max);
                }
                Ok(Answer::Plain(
                    json!({ "dataB64": base64::engine::general_purpose::STANDARD.encode(font.bytes()) }).to_string(),
                ))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestNurbs { key, node } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let bytes = shape.test_nurbs().map_err(Failure::Message)?;
                Ok(Answer::Plain(
                    json!({ "dataB64": base64::engine::general_purpose::STANDARD.encode(bytes) }).to_string(),
                ))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestPlace { key, node, mirror, offset } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let bytes = shape.test_place(mirror, offset).map_err(Failure::Message)?;
                Ok(Answer::Plain(
                    json!({ "dataB64": base64::engine::general_purpose::STANDARD.encode(bytes) }).to_string(),
                ))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestLastFill => Ok(Answer::Plain(
                super::shape::take_text(unsafe { super::ffi::lime_tree_test_last_fill() }).unwrap_or_default(),
            )),
            #[cfg(lime_occt_test_hooks)]
            Request::TestMesh { key, node, chord_mm } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let text = shape.test_mesh(chord_mm).map_err(Failure::Message)?;
                Ok(Answer::Plain(text))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestGaps { key, node } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                Ok(Answer::Plain(shape.test_gaps().map_err(Failure::Message)?))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestCheck { key, node } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let check = shape.check();
                let (solids, shells) = shape.counts();
                let seams: serde_json::Value =
                    serde_json::from_str(&shape.test_seams()).unwrap_or_else(|_| json!({}));
                Ok(Answer::Plain(
                    json!({
                        "valid": check.valid,
                        "brepClosed": check.closed,
                        "solids": solids,
                        "shells": shells,
                        "faces": check.faces,
                        "seams": seams,
                    })
                    .to_string(),
                ))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestText { key, node, point } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let text = shape.test_text(point).map_err(Failure::Message)?;
                Ok(Answer::Plain(text))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::EvalNurbs { curve, surface } => {
                let points = match (curve, surface) {
                    (Some(curve), None) => {
                        super::shape::eval_nurbs_curve_points(&curve).map_err(Failure::Message)?
                    }
                    (None, Some(surface)) => {
                        super::shape::eval_nurbs_surface_points(&surface).map_err(Failure::Message)?
                    }
                    _ => {
                        return Err(Failure::Message(
                            "evalNurbs takes either a curve or a surface.".into(),
                        ))
                    }
                };
                Ok(Answer::Plain(json!({ "points": points }).to_string()))
            }
            // --- A5. Edges step `node` made, found on the solid the tree is showing. ---
            Request::StepEdges { key, node, filter } => self.step_edge_indexes(key, node, filter),
            // K4: the face's loops, read from the solid the node already holds.
            Request::FaceLoops { key, node, face } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let found = resolve_one_face(shape, face).map_err(Failure::Message)?;
                let mut body = shape.face_loops(found.index).map_err(Failure::Message)?;
                if let Some(fields) = body.as_object_mut() {
                    fields.insert("id".into(), json!(node));
                    fields.insert("face".into(), json!(found.index));
                }
                Ok(Answer::Plain(body.to_string()))
            }
            // DE3: the hole, pocket or boss a face is part of.
            Request::FaceFeature { key, node, face } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let found = resolve_one_face(shape, face).map_err(Failure::Message)?;
                let mut body = shape.face_feature(found.index).map_err(Failure::Message)?;
                if let Some(fields) = body.as_object_mut() {
                    fields.insert("id".into(), json!(node));
                    fields.insert("face".into(), json!(found.index));
                }
                Ok(Answer::Plain(body.to_string()))
            }
            // --- Organic surfaces S1: lazy surface inspection (curvatures, isoparms, continuity, NURBS health).
            Request::SurfaceInspect {
                key,
                node,
                chord_mm,
                curvature,
                isoparms,
                iso_count,
            } => {
                self.ensure(&key, node)?;
                // With meshQuality "display" the per-vertex buffers describe the display mesh: they match the reply's
                // `display.positions` corner for corner (tests/surface_inspect.rs). Without it, the plate mesh.
                let display = self.display;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let body = shape.surface_inspect(node, chord_mm, curvature, isoparms, iso_count, display)?;
                Ok(Answer::Object(body))
            }
            Request::SurfaceAt { key, node, rays } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let text = shape.surface_at(&rays).map_err(Failure::Message)?;
                Ok(Answer::Plain(text))
            }
            // --- I5, I6: read from the solid the node already holds.
            Request::FaceOutline { key, node, face, inset_mm, chord_mm, frame } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let found = resolve_one_face(shape, face).map_err(Failure::Message)?;
                let mut body = shape
                    .face_region(found.index, frame.as_ref(), inset_mm, chord_mm)
                    .map_err(Failure::Message)?;
                if let Some(fields) = body.as_object_mut() {
                    fields.insert("id".into(), json!(node));
                    fields.insert("face".into(), json!(found.index));
                }
                Ok(Answer::Plain(body.to_string()))
            }
            Request::Section { key, node, origin, normal, frame, chord_mm } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                // A damaged solid stops at the deadline with a sentence instead of holding the engine for minutes.
                let _budget = SectionBudget::start();
                let mut body = shape.section(origin, normal, &frame, chord_mm).map_err(Failure::Message)?;
                if let Some(fields) = body.as_object_mut() {
                    fields.insert("id".into(), json!(node));
                }
                Ok(Answer::Plain(body.to_string()))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestFault { key, node, nested } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                Err(Failure::Message(shape.test_fault(nested)))
            }
            #[cfg(lime_occt_test_hooks)]
            Request::TestTiming => {
                let (timer_open, call_open) = super::shape::test_timing();
                Ok(Answer::Plain(
                    json!({ "timerOpen": timer_open, "callOpen": call_open }).to_string(),
                ))
            }
            Request::Export {
                key,
                node,
                format,
                pieces,
                names,
                poses,
                assembly,
                colors,
            } if !pieces.is_empty() || !poses.is_empty() || assembly.is_some() || !colors.is_empty() => {
                if format != ExportFormat::Step {
                    return Err(Failure::Message(
                        "A split to print's pieces export as STEP".into(),
                    ));
                }
                let all: Vec<(String, NodeId)> = std::iter::once((key, node))
                    .chain(pieces.into_iter().map(|at| (at.key, at.node)))
                    .collect();
                if names.len() != all.len() {
                    return Err(Failure::Message(format!(
                        "A STEP file of {} pieces needs a name for each, and {} came.",
                        all.len(),
                        names.len()
                    )));
                }
                if !poses.is_empty() && poses.len() != all.len() {
                    return Err(Failure::Message(format!(
                        "A STEP file of {} parts needs a pose for each, and {} came.",
                        all.len(),
                        poses.len()
                    )));
                }
                let mut places = Vec::with_capacity(12 * poses.len());
                for pose in &poses {
                    places.extend(pose.placement().map_err(Failure::Message)?);
                }
                // A piece whose tree this engine does not hold (a restarted engine, or a part from a project that
                // Model has not opened yet) is named as a tool to open, as a join's tool is. Missing([ROOT]) would
                // read as the exported tree itself gone, and the client would reopen the wrong tree.
                for (piece, at) in all.iter().skip(1) {
                    if !self.docs.contains_key(piece) {
                        return Err(Failure::ToolMissing {
                            node: None,
                            key: piece.clone(),
                            step: *at,
                        });
                    }
                }
                for (key, node) in &all {
                    self.ensure(key, *node)?;
                }
                let mut raw = Vec::with_capacity(all.len());
                // How many solids each piece writes, for the reply's rows (docs/plan-kicad-parts.md, section 4).
                let mut piece_solids = Vec::with_capacity(all.len());
                for (key, node) in &all {
                    let shape = doc_in(&mut self.docs, key)?.shape(*node);
                    piece_solids.push(shape.counts().0);
                    raw.push(shape.raw());
                }
                let (bytes, part_count) = if let Some(asm) = assembly {
                    if poses.len() != all.len() {
                        return Err(Failure::Message(format!(
                            "A STEP assembly of {} members needs a pose for each, and {} came.",
                            all.len(),
                            poses.len()
                        )));
                    }
                    if asm.parents.len() != all.len() || asm.part_ids.len() != all.len() {
                        return Err(Failure::Message(
                            "Each assembly member needs a parent and part id.".into(),
                        ));
                    }
                    // Pick one representative solid per distinct part index.
                    let num_parts = asm.part_names.len();
                    let mut part_raw: Vec<*const super::ffi::RawShape> = vec![std::ptr::null(); num_parts];
                    for (member_idx, &pid) in asm.part_ids.iter().enumerate() {
                        let Ok(u) = usize::try_from(pid) else {
                            return Err(Failure::Message("Invalid part id in assembly export.".into()));
                        };
                        if u >= num_parts {
                            return Err(Failure::Message("Part id out of range in assembly export.".into()));
                        }
                        if part_raw[u].is_null() {
                            part_raw[u] = raw[member_idx];
                        }
                    }
                    if part_raw.iter().any(|p| p.is_null()) {
                        return Err(Failure::Message("Every distinct part needs at least one member.".into()));
                    }
                    let parsed_colors: Vec<Option<[f64; 3]>> = (0..all.len())
                        .map(|i| asm.colors.get(i).and_then(|s| srgb_of_hex(s)))
                        .collect();
                    let bytes = Shape::step_assembly_bytes_of(
                        &asm.name,
                        &part_raw,
                        &asm.part_names,
                        &names,
                        &asm.parents,
                        &asm.part_ids,
                        &places,
                        &parsed_colors,
                    )
                    .map_err(Failure::Message)?;
                    (bytes, num_parts)
                } else {
                    if !colors.is_empty() && colors.len() != all.len() {
                        return Err(Failure::Message(format!(
                            "A STEP file of {} solids needs a colour for each, or none, and {} came.",
                            all.len(),
                            colors.len()
                        )));
                    }
                    let parsed: Vec<Option<[f64; 3]>> = colors.iter().map(|s| srgb_of_hex(s)).collect();
                    let bytes = Shape::step_bytes_of(&raw, &names, &places, &parsed)
                        .map_err(Failure::Message)?;
                    (bytes, raw.len())
                };
                let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                Ok(Answer::Plain(format!(
                    "{{\"bytesBase64\":\"{encoded}\",\"byteLength\":{},\"format\":\"step\",\"solids\":{},\"parts\":{part_count},\"pieceSolids\":{}}}",
                    bytes.len(),
                    raw.len(),
                    json!(piece_solids)
                )))
            }
            Request::Export {
                key, node, format, ..
            } => {
                self.ensure(&key, node)?;
                let shape = doc_in(&mut self.docs, &key)?.shape(node);
                let bytes = match format {
                    ExportFormat::Step => shape.step_bytes(),
                    ExportFormat::Brep => shape.brep_bytes(),
                }
                .map_err(Failure::Message)?;
                let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                let format = match format {
                    ExportFormat::Step => "step",
                    ExportFormat::Brep => "brep",
                };
                Ok(Answer::Plain(format!(
                    "{{\"bytesBase64\":\"{encoded}\",\"byteLength\":{},\"format\":\"{format}\",\"pieceSolids\":[{}]}}",
                    bytes.len(),
                    shape.counts().0
                )))
            }
        }
    }
}

/// `#rrggbb` as sRGB from 0 to 1, or none for anything else ("" included): the colour of a STEP export's solid.
fn srgb_of_hex(text: &str) -> Option<[f64; 3]> {
    let hex = text.trim().strip_prefix('#')?;
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
    Some([f64::from(r) / 255.0, f64::from(g) / 255.0, f64::from(b) / 255.0])
}
