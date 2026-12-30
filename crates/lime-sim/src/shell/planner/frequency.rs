//! What a plan for the lowest natural frequency says of itself (`modal.rs` plans it).

/// What a frequency plan does, and does not do. `unreached` is the clean
/// ratio when selection stopped short of the ask. The loads sentence is
/// only there when the request carried loads: an empty request is planned
/// under the default pressure, which was not given. `vent` adds the note
/// that a frequency plan is not notched.
pub(super) fn notes(unreached: Option<f64>, loads_given: bool, vent: bool) -> Vec<String> {
    let mut notes = vec![
        if loads_given {
            "Loads are ignored for the goal. Ribs follow the lowest mode shape.".to_string()
        } else {
            "Ribs follow the lowest mode shape.".to_string()
        },
        "Loose ends are not extended or closed, and ribs stay at full height.".to_string(),
    ];
    if vent {
        notes.push("Venting was skipped: a frequency plan is not notched.".to_string());
    }
    if let Some(ratio) = unreached {
        notes.push(format!(
            "The frequency ratio cannot be reached. The plan reaches ×{ratio:.6}."
        ));
    }
    notes
}

#[cfg(test)]
mod tests {
    use super::super::field::Field;
    use super::super::surface::Surface;
    use super::super::{Holds, RibPlanRequest};
    use super::super::modal::{mode_results, Ask};
    use super::notes;

    #[test]
    fn a_resin_frequency_plan_says_venting_was_skipped() {
        let said = notes(None, false, true);
        assert!(said.iter().any(|note| note == "Venting was skipped: a frequency plan is not notched."));
        assert!(!notes(None, true, false).iter().any(|note| note.contains("Venting")));
        assert!(notes(None, true, false).iter().any(|note| note.contains("Loads are ignored")));
        assert!(notes(None, false, false).iter().any(|note| note == "Ribs follow the lowest mode shape."));
    }
    use crate::shell::{IsotropicShell, ShellLoad, ShellMesh, ShellModel, ShellOptions};
    use crate::units::norm;

    fn centroid(field: &Field, s: &Surface) -> [f64; 2] {
        let mut w = 0.0;
        let mut c = [0.0, 0.0];
        for (t, &d) in field.density.iter().enumerate() {
            let p = s.centroid(t as u32);
            c[0] += d * p[0];
            c[1] += d * p[1];
            w += d;
        }
        [c[0] / w, c[1] / w]
    }

    /// The study's point-load panel. The mode field's energy sits nearer
    /// the middle than the static field, which sits by the load.
    #[test]
    fn mode_field_leaves_the_point_load() {
        let mesh = ShellMesh::rectangle([120.0, 70.0], [24, 14], 2.0);
        let mat = IsotropicShell::new(2000.0, 0.3)
            .unwrap()
            .with_density(1.0e-9)
            .unwrap();
        let s = Surface::new(&mesh, None);
        let mut req = RibPlanRequest::new(mesh.clone(), mat);
        req.holds = Holds::AllBoundaryClamped;
        let node = mesh
            .vertices
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                let da = (a[0] - 15.0).powi(2) + (a[1] - 35.0).powi(2);
                let db = (b[0] - 15.0).powi(2) + (b[1] - 35.0).powi(2);
                da.total_cmp(&db)
            })
            .map(|(i, _)| i as u32)
            .unwrap();
        let holds = super::super::resolve_holds(&s, &req.holds);
        let mut model = ShellModel::new(mesh, mat, &holds, ShellOptions::default()).unwrap();
        model.set_threads(1);
        let load = vec![ShellLoad::Force {
            node,
            force: [0.0, 0.0, -10.0],
        }];
        let static_result = model.solve(&load).unwrap();
        let static_field = Field::new(&s, &[static_result], 0.8, &[1.0]);
        let ask = Ask::Frequency(1.0e-9);
        let mut modes = ask.lowest(&mut model, 4).unwrap();
        let shapes = mode_results(&model, &mut modes, &ask).unwrap();
        let mode_field = Field::new(&s, &shapes, 0.8, &vec![1.0; shapes.len()]);
        let cs = centroid(&static_field, &s);
        let cm = centroid(&mode_field, &s);
        println!(
            "point-load field centroid ({:.2}, {:.2}), mode field ({:.2}, {:.2}), load vertex {node}",
            cs[0], cs[1], cm[0], cm[1]
        );
        let apart = norm([cs[0] - cm[0], cs[1] - cm[1], 0.0]);
        assert!(
            apart > 10.0,
            "the two fields sit {apart:.2} mm apart, under 10"
        );
        let mid = 60.0;
        assert!(
            (cm[0] - mid).abs() < (cs[0] - mid).abs(),
            "mode centroid x {:.2} is not nearer the middle than the load's {:.2}",
            cm[0],
            cs[0]
        );
    }
}
