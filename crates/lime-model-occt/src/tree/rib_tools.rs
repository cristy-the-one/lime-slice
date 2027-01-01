//! Exact unions of overlapping, collinear rib prisms before the OCCT boolean.
use super::ops::{BooleanOp, Op, Primitive};

pub(super) fn enabled(source: &serde_json::Value) -> bool {
    source.get("kind").and_then(serde_json::Value::as_str) == Some("ribNet")
        && source.get("ribTools").and_then(serde_json::Value::as_u64) == Some(1)
}

pub(super) fn compact_rib_tools(steps: &[Op]) -> Vec<Op> {
    let mut out: Vec<Op> = Vec::new();
    for step in steps {
        let mut next = step.clone();
        let mut i = 0;
        while i < out.len() {
            if let Some(merged) = merge_rib_tools(&next, &out[i]) {
                next = merged;
                out.remove(i);
                i = 0;
            } else {
                i += 1;
            }
        }
        out.push(next);
    }
    out
}

fn merge_rib_tools(a: &Op, b: &Op) -> Option<Op> {
    if matches!(a, Op::Extrude { .. }) {
        return merge_rib_extrudes(a, b);
    }
    let (
        Op::Boolean {
            op: BooleanOp::Fuse,
            tool: a,
            merge: ma,
            ..
        },
        Op::Boolean {
            op: BooleanOp::Fuse,
            tool: b,
            merge: mb,
            ..
        },
    ) = (a, b)
    else {
        return None;
    };
    if a.primitive != Primitive::Box || a.corner_radius.unwrap_or(0.0) != 0.0 || ma != mb {
        return None;
    }
    let mut same = b.clone();
    same.origin = a.origin;
    same.size[2] = a.size[2];
    if same != *a
        || a.size
            .iter()
            .chain(&b.size)
            .any(|s| !s.is_finite() || *s <= 0.0)
    {
        return None;
    }
    let [x, y, z] = a.turn.map(f64::to_radians);
    let (sx, cx) = x.sin_cos();
    let (sy, cy) = y.sin_cos();
    let (sz, cz) = z.sin_cos();
    let axis = [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx];
    let ac: [f64; 3] = std::array::from_fn(|k| a.origin[k] + a.size[k] * 0.5);
    let bc: [f64; 3] = std::array::from_fn(|k| b.origin[k] + b.size[k] * 0.5);
    let d: [f64; 3] = std::array::from_fn(|k| bc[k] - ac[k]);
    let along: f64 = d.iter().zip(axis).map(|(d, w)| d * w).sum();
    if (0..3).any(|k| (d[k] - along * axis[k]).abs() > 1e-9) {
        return None;
    }
    let (a0, a1) = (-a.size[2] * 0.5, a.size[2] * 0.5);
    let (b0, b1) = (along - b.size[2] * 0.5, along + b.size[2] * 0.5);
    // Never close even a tiny opening. Only positive overlap is eligible.
    if a1.min(b1) <= a0.max(b0) {
        return None;
    }
    let (lo, hi) = (a0.min(b0), a1.max(b1));
    let mut tool = a.clone();
    tool.size[2] = hi - lo;
    tool.origin = std::array::from_fn(|k| ac[k] + axis[k] * (lo + hi) * 0.5 - tool.size[k] * 0.5);
    Some(Op::Boolean {
        op: BooleanOp::Fuse,
        tool,
        merge: *ma,
        separate: false,
    })
}

fn merge_rib_extrudes(a: &Op, b: &Op) -> Option<Op> {
    let Op::Extrude {
        op: BooleanOp::Fuse,
        origin,
        turn,
        depth,
        symmetric: false,
        depth2: None,
        draft_deg: None,
        up_to: None,
        ..
    } = a
    else {
        return None;
    };
    let Op::Extrude {
        origin: bo,
        depth: bd,
        ..
    } = b
    else {
        return None;
    };
    if !depth.is_finite() || !bd.is_finite() || *depth <= 0.0 || *bd <= 0.0 {
        return None;
    }
    let mut same = b.clone();
    if let Op::Extrude {
        origin: so,
        depth: sd,
        ..
    } = &mut same
    {
        *so = *origin;
        *sd = *depth;
    }
    if same != *a {
        return None;
    }
    let [x, y, z] = turn.map(f64::to_radians);
    let (sx, cx) = x.sin_cos();
    let (sy, cy) = y.sin_cos();
    let (sz, cz) = z.sin_cos();
    let axis = [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx];
    let d: [f64; 3] = std::array::from_fn(|k| bo[k] - origin[k]);
    let along: f64 = d.iter().zip(axis).map(|(d, w)| d * w).sum();
    if (0..3).any(|k| (d[k] - along * axis[k]).abs() > 1e-9)
        || depth.min(along + bd) <= 0.0f64.max(along)
    {
        return None;
    }
    let (lo, hi) = (0.0f64.min(along), depth.max(along + bd));
    let mut merged = a.clone();
    if let Op::Extrude {
        origin: o,
        depth: d,
        ..
    } = &mut merged
    {
        *o = std::array::from_fn(|k| origin[k] + lo * axis[k]);
        *d = hi - lo;
    }
    Some(merged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn box_at(z: f64, length: f64) -> Op {
        serde_json::from_value(json!({"kind":"boolean","op":"fuse","primitive":"box","origin":[0,0,z],"size":[2,5,length]})).unwrap()
    }

    #[test]
    fn only_overlapping_equal_sections_merge() {
        let pieces = [box_at(9.0, 11.0), box_at(0.0, 5.0), box_at(4.0, 6.0)];
        let before = pieces.clone();
        let merged = compact_rib_tools(&pieces);
        assert_eq!(merged, vec![box_at(0.0, 20.0)]);
        assert_eq!(pieces, before, "history steps stay unchanged");
        for z in [20.0, 20.000_001, 25.0] {
            assert_eq!(
                compact_rib_tools(&[merged[0].clone(), box_at(z, 5.0)]).len(),
                2,
                "do not close openings or join touching tools"
            );
        }
        for patch in [
            json!({"origin":[0.01,0,9]}),
            json!({"size":[3,5,11]}),
            json!({"size":[2,6,11]}),
            json!({"turn":[0,0,1]}),
            json!({"op":"cut"}),
        ] {
            let mut other = serde_json::to_value(box_at(9.0, 11.0)).unwrap();
            for (key, value) in patch.as_object().unwrap() {
                other[key] = value.clone();
            }
            assert_eq!(
                compact_rib_tools(&[box_at(0.0, 10.0), serde_json::from_value(other).unwrap()])
                    .len(),
                2
            );
        }
    }

    #[test]
    fn rotated_box_centres_and_extrude_origins_are_distinct() {
        // Rotated boxes turn about their centres; the origin remains the unturned box's corner.
        let box_op = |y| {
            serde_json::from_value::<Op>(json!({"kind":"boolean","op":"fuse","primitive":"box","origin":[0,y,0],"size":[2,5,10],"turn":[90,0,0]})).unwrap()
        };
        let got = compact_rib_tools(&[box_op(0.0), box_op(-9.0)]);
        let Op::Boolean { tool, .. } = &got[0] else {
            panic!("a box")
        };
        assert_eq!(got.len(), 1);
        assert!((tool.size[2] - 19.0).abs() < 1e-10);
        assert!((tool.origin[1] + 4.5).abs() < 1e-10);
        assert!((tool.origin[2] + 4.5).abs() < 1e-10);
        let extrude = |y, height| {
            serde_json::from_value::<Op>(json!({"kind":"extrude","op":"fuse","origin":[0,y,0],"turn":[90,0,0],"depth":10,"profile":[[-1,-0.5],[1,-0.5],[0.8,height],[-0.8,height]]})).unwrap()
        };
        let got = compact_rib_tools(&[extrude(0.0, 5.0), extrude(-9.0, 5.0)]);
        let Op::Extrude { origin, depth, .. } = &got[0] else {
            panic!("an extrude")
        };
        assert_eq!(got.len(), 1);
        assert!(origin.iter().all(|v| v.abs() < 1e-10));
        assert!((depth - 19.0).abs() < 1e-10);
        assert_eq!(
            compact_rib_tools(&[extrude(0.0, 5.0), extrude(-9.0, 4.0)]).len(),
            2
        );
    }
}
