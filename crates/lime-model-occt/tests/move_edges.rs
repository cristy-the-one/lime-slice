//! An edge moved by hand (docs/plan-direct-edit.md, DE2a): it stays parallel to itself, the flat faces beside it turn
//! about their far sides, and nothing else moves. Tilted (DE2d), one end stays, and each flat face beside the edge turns
//! about its side there. The wanted solids are worked out here from half-spaces and closed
//! forms, without the kernel. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::f64::consts::PI;
use std::time::Instant;

use base64::Engine;
use serde_json::{json, Value};

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn plus(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|i| a[i] + b[i] * by)
}

fn length(a: V3) -> f64 {
    dot(a, a).sqrt()
}

fn unit(a: V3) -> V3 {
    let long = length(a);
    a.map(|x| x / long)
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

/// A box with a corner at the origin, or `None` without a kernel.
fn open(key: &str, size: V3) -> Option<Value> {
    let opened = call(json!({ "call": "open", "key": key, "box": size }));
    if opened.get("error").is_some() {
        assert!(
            std::env::var_os("LIME_REQUIRE_OCCT").is_none(),
            "OCCT was required: {opened}"
        );
        return None;
    }
    Some(opened)
}

fn apply(key: &str, parent: u32, node: u32, op: &Value) -> Value {
    call(json!({ "call": "apply", "key": key, "parent": parent, "node": node, "op": op }))
}

/// A step that has to land.
fn made(key: &str, parent: u32, node: u32, op: &Value) -> Value {
    let reply = apply(key, parent, node, op);
    assert!(reply.get("error").is_none(), "{op}: {reply}");
    reply
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"]
        .as_f64()
        .unwrap_or_else(|| panic!("no volume: {reply}"))
}

fn near(got: f64, want: f64, what: &str) {
    assert!(
        (got - want).abs() <= 1e-6 * want.abs().max(1.0),
        "{what}: {got}, not {want}"
    );
}

fn words(reply: &Value, field: &str) -> Vec<[u8; 4]> {
    let text = reply[field]
        .as_str()
        .unwrap_or_else(|| panic!("no {field}: {reply}"));
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .expect("base64")
        .chunks_exact(4)
        .map(|w| [w[0], w[1], w[2], w[3]])
        .collect()
}

/// Every edge's points as drawn.
fn edges(reply: &Value) -> Vec<Vec<V3>> {
    let flat: Vec<f64> = words(reply, "edgePoints")
        .into_iter()
        .map(|w| f64::from(f32::from_le_bytes(w)))
        .collect();
    let at: Vec<V3> = flat.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    let offsets: Vec<usize> = words(reply, "edgeOffsets")
        .into_iter()
        .map(|w| u32::from_le_bytes(w) as usize)
        .collect();
    offsets
        .windows(2)
        .map(|w| at[w[0]..w[1]].to_vec())
        .collect()
}

/// The one edge whose every drawn point passes `keep`.
fn edge(reply: &Value, keep: impl Fn(V3) -> bool) -> usize {
    let found: Vec<usize> = edges(reply)
        .iter()
        .enumerate()
        .filter(|(_, points)| !points.is_empty() && points.iter().all(|p| keep(*p)))
        .map(|(i, _)| i)
        .collect();
    assert_eq!(found.len(), 1, "one edge there: {found:?}");
    found[0]
}

fn move_edge(edge: usize, offset: V3) -> Value {
    json!({ "kind": "moveEdges", "edges": [edge], "offset": offset })
}

fn settle_edge(edge: usize, offset: V3) -> Value {
    json!({ "kind": "moveEdges", "edges": [edge], "offset": offset, "settle": true })
}

fn tilt_edge(edge: usize, stay: V3, offset: V3) -> Value {
    json!({ "kind": "moveEdges", "edges": [edge], "offset": offset, "stay": stay })
}

/// A solid with flat faces, three at each corner: the faces' planes `normal . p = level`, and round each face, seen from
/// outside, the corners it has. A corner is named by its three faces, so it is found again after a face has turned.
#[derive(Clone)]
struct Flat {
    planes: Vec<(V3, f64)>,
    corners: Vec<[usize; 3]>,
    rings: Vec<Vec<usize>>,
}

impl Flat {
    /// The convex solid behind every plane.
    fn behind(planes: Vec<(V3, f64)>) -> Self {
        let mut solid = Self {
            planes,
            corners: Vec::new(),
            rings: Vec::new(),
        };
        let count = solid.planes.len();
        for i in 0..count {
            for j in i + 1..count {
                for k in j + 1..count {
                    if solid
                        .meet([i, j, k])
                        .is_some_and(|at| solid.planes.iter().all(|(n, d)| dot(*n, at) <= d + 1e-7))
                    {
                        solid.corners.push([i, j, k]);
                    }
                }
            }
        }
        // A cut can take a whole face away.
        if let Some(gone) = (0..count).find(|face| !solid.corners.iter().any(|c| c.contains(face)))
        {
            solid.planes.remove(gone);
            return Self::behind(solid.planes);
        }
        for face in 0..count {
            let mut ring: Vec<usize> = (0..solid.corners.len())
                .filter(|&c| solid.corners[c].contains(&face))
                .collect();
            let hub = ring.iter().fold([0.0; 3], |sum, &c| {
                plus(sum, solid.at(c), 1.0 / ring.len() as f64)
            });
            let u = unit(plus(solid.at(ring[0]), hub, -1.0));
            let v = cross(solid.planes[face].0, u);
            let turn = |c: usize| {
                let arm = plus(solid.at(c), hub, -1.0);
                dot(arm, v).atan2(dot(arm, u))
            };
            ring.sort_by(|&a, &b| turn(a).total_cmp(&turn(b)));
            solid.rings.push(ring);
        }
        solid
    }

    fn meet(&self, [i, j, k]: [usize; 3]) -> Option<V3> {
        let (a, b, c) = (self.planes[i], self.planes[j], self.planes[k]);
        let det = dot(a.0, cross(b.0, c.0));
        if det.abs() < 1e-9 {
            return None;
        }
        let mut at = cross(b.0, c.0).map(|x| x * a.1);
        at = plus(at, cross(c.0, a.0), b.1);
        at = plus(at, cross(a.0, b.0), c.1);
        Some(at.map(|x| x / det))
    }

    fn at(&self, corner: usize) -> V3 {
        self.meet(self.corners[corner])
            .expect("three planes that meet")
    }

    fn ring(&self, face: usize) -> Vec<V3> {
        self.rings[face].iter().map(|&c| self.at(c)).collect()
    }

    fn volume(&self) -> f64 {
        (0..self.planes.len())
            .map(|face| {
                let (normal, level) = self.planes[face];
                let ring = self.ring(face);
                let twice: f64 = (0..ring.len())
                    .map(|k| dot(cross(ring[k], ring[(k + 1) % ring.len()]), normal))
                    .sum();
                twice * level / 6.0
            })
            .sum()
    }

    /// Every edge: its two faces and its two corners.
    fn edges(&self) -> Vec<(usize, usize, usize, usize)> {
        let mut found = Vec::new();
        for (i, ring) in self.rings.iter().enumerate() {
            for k in 0..ring.len() {
                let (a, b) = (ring[k], ring[(k + 1) % ring.len()]);
                let other = (0..self.planes.len())
                    .find(|&f| {
                        f != i && self.corners[a].contains(&f) && self.corners[b].contains(&f)
                    })
                    .unwrap_or_else(|| {
                        panic!(
                            "no two faces between corners {:?} and {:?}",
                            self.corners[a], self.corners[b]
                        )
                    });
                if i < other {
                    found.push((i, other, a, b));
                }
            }
        }
        found
    }

    /// The faces still close a sound solid: every corner is there, no edge is shorter than 0.05 mm, every outline runs
    /// the way it did without crossing itself, and no edge goes through a face.
    fn sound(&self) -> bool {
        if (0..self.corners.len()).any(|c| self.meet(self.corners[c]).is_none()) {
            return false;
        }
        for face in 0..self.planes.len() {
            let ring = self.ring(face);
            let count = ring.len();
            let normal = self.planes[face].0;
            let left = |a: V3, b: V3, c: V3| dot(cross(plus(b, a, -1.0), plus(c, a, -1.0)), normal);
            if (0..count)
                .map(|k| dot(cross(ring[k], ring[(k + 1) % count]), normal))
                .sum::<f64>()
                <= 1e-9
            {
                return false;
            }
            for k in 0..count {
                let (a, b) = (ring[k], ring[(k + 1) % count]);
                let run = plus(b, a, -1.0);
                // An edge of exactly 0.05 mm is let through, here as in the kernel.
                if dot(run, run).sqrt() < 0.05 - 1e-9 {
                    return false;
                }
                for m in k + 2..count {
                    if (m + 1) % count == k {
                        continue;
                    }
                    let (c, d) = (ring[m], ring[(m + 1) % count]);
                    if left(a, b, c) * left(a, b, d) <= 0.0 && left(c, d, a) * left(c, d, b) <= 0.0
                    {
                        return false;
                    }
                }
            }
        }
        self.edges().iter().all(|&(i, j, a, b)| {
            (0..self.planes.len()).all(|face| {
                let (from, to) = (self.at(a), self.at(b));
                if face == i
                    || face == j
                    || self.corners[a].contains(&face)
                    || self.corners[b].contains(&face)
                {
                    return true;
                }
                let (normal, level) = self.planes[face];
                let (x, y) = (dot(normal, from) - level, dot(normal, to) - level);
                if x * y > 0.0 {
                    return true;
                }
                let hit = plus(from, plus(to, from, -1.0), x / (x - y));
                let ring = self.ring(face);
                let around: f64 = (0..ring.len())
                    .map(|k| {
                        let (p, q) = (
                            plus(ring[k], hit, -1.0),
                            plus(ring[(k + 1) % ring.len()], hit, -1.0),
                        );
                        dot(cross(p, q), normal).atan2(dot(p, q))
                    })
                    .sum();
                around.abs() < 1.0
            })
        })
    }

    /// The edge moved by `by`: each of its faces turns about its corner farthest from the edge. `None` where that is no
    /// sound solid.
    fn moved(&self, (i, j, a, b): (usize, usize, usize, usize), by: V3) -> Option<Self> {
        let from = self.at(a);
        let along = unit(plus(self.at(b), from, -1.0));
        let mut out = self.clone();
        for face in [i, j] {
            let normal = self.planes[face].0;
            // The outline runs from a to b in face i and back in face j, with the face on its left.
            let into = if face == i {
                cross(normal, along)
            } else {
                cross(along, normal)
            };
            let reach = self
                .ring(face)
                .iter()
                .map(|p| dot(plus(*p, from, -1.0), into))
                .fold(0.0, f64::max);
            let run = reach - dot(by, into);
            if run < 0.05 {
                return None;
            }
            let turned = unit(plus(normal.map(|x| x * run), into, dot(by, normal)));
            out.planes[face] = (turned, dot(turned, plus(from, into, reach)));
        }
        out.sound().then_some(out)
    }

    /// The edge's far corner moved by `by` while `stays` keeps its place: each of its faces turns about its side at that
    /// corner, and the corner that goes slides on the third face it has. `None` where that is no sound solid.
    fn tilted(
        &self,
        (i, j, a, b): (usize, usize, usize, usize),
        stays: usize,
        by: V3,
    ) -> Option<Self> {
        let goes = if stays == a { b } else { a };
        let third = |corner: usize| {
            self.corners[corner]
                .into_iter()
                .find(|&f| f != i && f != j)
                .expect("three faces")
        };
        let from = self.at(stays);
        let along = unit(plus(self.at(goes), from, -1.0));
        let mut to = plus(self.at(goes), by, 1.0);
        let (end, level) = self.planes[third(goes)];
        if dot(end, along).abs() > 0.2 {
            to = plus(to, along, (level - dot(end, to)) / dot(end, along));
        }
        let arm = plus(to, from, -1.0);
        let mut out = self.clone();
        for face in [i, j] {
            let normal = self.planes[face].0;
            let side = unit(cross(normal, self.planes[third(stays)].0));
            let mut away = cross(normal, side);
            if dot(away, along) < 0.0 {
                away = away.map(|x| -x);
            }
            if dot(away, along) <= 0.2 {
                away = along;
            }
            let run = dot(arm, away);
            if run < 0.05 {
                return None;
            }
            let turned = unit(plus(normal.map(|x| x * run), away, -dot(arm, normal)));
            out.planes[face] = (turned, dot(turned, from));
        }
        out.sound().then_some(out)
    }
}

/// Numbers that look random and are the same on every run.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, low: f64, high: f64) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        low + (high - low) * ((self.0 >> 33) as f64 / (1u64 << 31) as f64)
    }
}

/// Ten parts: a box, and boxes with one to three slanted cuts. No four faces meet at a corner.
const CUTS: [&[(V3, V3)]; 10] = [
    &[],
    &[([30.0, 0.0, 20.0], [1.0, 0.0, 1.0])],
    &[([40.0, 30.0, 12.0], [1.0, 1.0, 1.0])],
    &[([28.0, 0.0, 20.0], [2.0, 0.5, 1.0])],
    &[
        ([32.0, 0.0, 20.0], [1.0, 0.0, 2.0]),
        ([0.0, 22.0, 20.0], [0.0, 1.0, 1.3]),
    ],
    &[
        ([6.0, 0.0, 20.0], [-3.0, 0.0, 1.0]),
        ([34.0, 0.0, 20.0], [3.0, 0.0, 1.0]),
    ],
    &[
        ([40.0, 24.0, 0.0], [1.0, 1.5, 0.1]),
        ([0.0, 6.0, 0.0], [-1.0, -1.0, 0.2]),
    ],
    &[
        ([20.0, 5.0, 20.0], [0.1, -1.0, 0.7]),
        ([20.0, 25.0, 20.0], [-0.1, 1.0, 0.8]),
    ],
    &[
        ([36.0, 0.0, 0.0], [1.0, 0.0, 0.2]),
        ([4.0, 0.0, 0.0], [-1.0, 0.1, 0.3]),
        ([0.0, 26.0, 0.0], [0.0, 1.0, 0.25]),
    ],
    &[
        ([32.0, 27.0, 20.0], [1.0, 1.0, 0.5]),
        ([7.0, 2.0, 20.0], [-1.0, -0.8, 0.6]),
        ([20.0, 15.0, 17.0], [0.1, 0.2, 1.0]),
    ],
];

/// The part, its half-spaces, and the step it stands at.
fn part(key: &str, cuts: &[(V3, V3)]) -> Option<(Value, Flat, u32)> {
    let mut reply = open(key, [40.0, 30.0, 20.0])?;
    let mut planes: Vec<(V3, f64)> = Vec::new();
    for (i, size) in [40.0, 30.0, 20.0].into_iter().enumerate() {
        let mut out = [0.0; 3];
        out[i] = 1.0;
        planes.push((out, size));
        planes.push((out.map(|x| -x), 0.0));
    }
    for (i, (at, normal)) in cuts.iter().enumerate() {
        let normal = unit(*normal);
        reply = made(
            key,
            i as u32,
            i as u32 + 1,
            &json!({ "kind": "split", "origin": at, "normal": normal }),
        );
        planes.push((normal, dot(normal, *at)));
    }
    let solid = Flat::behind(planes);
    near(volume(&reply), solid.volume(), key);
    Some((reply, solid, cuts.len() as u32))
}

fn refusal(reply: &Value) -> &str {
    reply["error"]
        .as_str()
        .unwrap_or_else(|| panic!("not refused: {reply}"))
}

const BREAKS: &str = "This edge cannot go there: the part would break or cross itself.";

/// The step's solid written to STEP and read back has the same volume and faces.
fn survives_step(key: &str, node: u32, reply: &Value) {
    let file = call(json!({ "call": "export", "key": key, "node": node, "format": "step" }));
    let back = call(json!({ "call": "stepSolids", "dataB64": file["bytesBase64"] }));
    let solids = back["solids"]
        .as_array()
        .unwrap_or_else(|| panic!("{back}"));
    assert_eq!(solids.len(), 1, "{back}");
    let read = solids[0]["volumeMm3"]
        .as_f64()
        .unwrap_or_else(|| panic!("{back}"));
    near(read, volume(reply), "after STEP");
}

/// An edge of a `Flat`: its two faces and its two corners.
type Edge = (usize, usize, usize, usize);

/// The proof the plan asks for: 200 moves of random edges of ten parts, by `step`. Each one either gives exactly the
/// solid worked out by `want`, or is refused where that solid would break; and then the edge settles, about as near as it
/// can: `slack` times the distance to the nearest place more at the most, or 0.2 mm. How many were exact, and how many
/// settled. `None` without a kernel.
fn random_moves(
    name: &str,
    seed: u64,
    slack: f64,
    want_of: impl Fn(&Flat, Edge, u32, V3) -> Option<Flat>,
    step: impl Fn(&Flat, Edge, u32, usize, V3) -> Value,
) -> Option<(u32, u32)> {
    let mut dice = Dice(seed);
    let (mut good, mut settled) = (0, 0);
    for (p, cuts) in CUTS.iter().enumerate() {
        let key = format!("{name}{p}");
        let (reply, solid, tip) = part(&key, cuts)?;
        let rows = edges(&reply);
        for go in 0..20u32 {
            let what = format!("{name} {p}, move {go}");
            let list = solid.edges();
            let one = list[(dice.roll(0.0, list.len() as f64) as usize).min(list.len() - 1)];
            let middle = plus(solid.at(one.2).map(|x| x * 0.5), solid.at(one.3), 0.5);
            let index = rows
                .iter()
                .position(|points| {
                    let mid = plus(points[0].map(|x| x * 0.5), points[points.len() - 1], 0.5);
                    length(plus(mid, middle, -1.0)) < 1e-3
                })
                .expect("the edge");
            let along = unit(plus(solid.at(one.3), solid.at(one.2), -1.0));
            let raw = [0; 3].map(|_| dice.roll(-12.0, 12.0));
            let by = plus(raw, along, -dot(raw, along));
            let node = tip + 1 + go;
            let got = apply(&key, tip, node, &step(&solid, one, go, index, by));
            if let Some(want) = want_of(&solid, one, go, by) {
                near(volume(&got), want.volume(), &what);
                survives_step(&key, node, &got);
                good += 1;
                continue;
            }
            assert!(refusal(&got) == BREAKS, "{what}: {got}");
            let mut settling = step(&solid, one, go, index, by);
            settling["settle"] = json!(true);
            let there = made(&key, tip, node, &settling);
            let at = offset(&there);
            let want = want_of(&solid, one, go, at)
                .unwrap_or_else(|| panic!("{what}: settled at a broken place {at:?}"));
            near(volume(&there), want.volume(), &what);
            survives_step(&key, node, &there);
            // The nearest place this file knows, on a 0.2 mm grid across the edge. Where the kernel builds there too, the
            // edge has to have come about as near.
            let u = unit(cross(
                along,
                if along[0].abs() < 0.9 {
                    [1.0, 0.0, 0.0]
                } else {
                    [0.0, 1.0, 0.0]
                },
            ));
            let v = cross(along, u);
            let mut best = (f64::MAX, [0.0; 3]);
            for x in -120..=120 {
                for y in -120..=120 {
                    let spot = plus(u.map(|k| k * f64::from(x) * 0.2), v, f64::from(y) * 0.2);
                    let far = length(plus(by, spot, -1.0));
                    if far < best.0 && want_of(&solid, one, go, spot).is_some() {
                        best = (far, spot);
                    }
                }
            }
            let short = length(plus(by, at, -1.0));
            if short > best.0 + (slack * best.0).max(0.2) {
                let nearer = apply(&key, tip, 500 + go, &step(&solid, one, go, index, best.1));
                assert!(
                    refusal(&nearer) == BREAKS,
                    "{what}: settled {short:.2} mm short, {:.2} was possible",
                    best.0
                );
            }
            settled += 1;
        }
    }
    Some((good, settled))
}

#[test]
fn two_hundred_random_moves_are_exact_or_settle() {
    let run = random_moves(
        "part",
        20_261_223,
        0.0,
        |solid, one, _, by| solid.moved(one, by),
        |_, _, _, index, by| move_edge(index, by),
    );
    assert!(run.is_none_or(|counts| counts == (167, 33)), "{run:?}");
}

/// The same for an edge that tilts, about one end and about the other in turn. The places that work are odder patches
/// than for a move, and twice in these 200 the search stops 0.3 mm short of the best, for a pointer 9 and 14 mm too far.
#[test]
fn two_hundred_random_tilts_are_exact_or_settle() {
    let stays = |one: Edge, go: u32| if go % 2 == 0 { one.2 } else { one.3 };
    let run = random_moves(
        "tilt",
        20_261_224,
        0.04,
        |solid, one, go, by| solid.tilted(one, stays(one, go), by),
        |solid, one, go, index, by| tilt_edge(index, solid.at(stays(one, go)), by),
    );
    assert!(run.is_none_or(|counts| counts == (142, 58)), "{run:?}");
}

#[test]
fn one_end_goes_and_the_other_stays() {
    let Some(opened) = open("lean", [40.0, 30.0, 20.0]) else {
        return;
    };
    let block = 40.0 * 30.0 * 20.0;
    // The far top edge, along x at y = 30, z = 20. Its end at x = 0 stays.
    let far = edge(&opened, |p| {
        (p[1] - 30.0).abs() < 1e-3 && (p[2] - 20.0).abs() < 1e-3
    });
    let stay = [0.0, 30.0, 20.0];
    let up = made("lean", 0, 1, &tilt_edge(far, stay, [0.0, 0.0, 3.0]));
    near(
        volume(&up),
        block + 40.0 * 30.0 * 1.5,
        "one end 3 mm up: the top slopes along the edge",
    );
    assert_eq!(
        up["op"]["stay"],
        json!(stay),
        "the step keeps the end that stays: {up}"
    );
    survives_step("lean", 1, &up);
    let out = made("lean", 0, 2, &tilt_edge(far, stay, [0.0, 3.0, 0.0]));
    near(
        volume(&out),
        block + 40.0 * 20.0 * 1.5,
        "one end 3 mm out: the wall swings, the top stays",
    );

    // Every corner is where it should be: the ends at x = 0 stay, and at x = 40 the whole side of the top is 3 mm up.
    let corners: Vec<V3> = edges(&up).into_iter().flatten().collect();
    for want in [
        [0.0, 30.0, 20.0],
        [0.0, 0.0, 20.0],
        [40.0, 30.0, 23.0],
        [40.0, 0.0, 23.0],
    ] {
        assert!(
            corners.iter().any(|p| length(plus(*p, want, -1.0)) < 1e-4),
            "a corner at {want:?}"
        );
    }

    // The other end after it, by the same: the top is level again, 3 mm higher.
    let tipped = edge(&up, |p| {
        (p[1] - 30.0).abs() < 1e-3 && (p[2] - 20.0 - p[0] * 3.0 / 40.0).abs() < 1e-3
    });
    let level = made(
        "lean",
        1,
        3,
        &tilt_edge(tipped, [40.0, 30.0, 23.0], [0.0, 0.0, 3.0]),
    );
    near(
        volume(&level),
        40.0 * 30.0 * 23.0,
        "both ends, one after the other",
    );

    // The point only names an end: the nearest one stays.
    let rough = made(
        "lean",
        0,
        4,
        &tilt_edge(far, [15.0, 28.0, 25.0], [0.0, 0.0, 3.0]),
    );
    near(volume(&rough), volume(&up), "a point nearer that end");

    // A hole through the top that slopes stays round and gets longer by the rise at its middle.
    let drilled = made("lean", 0, 5, &hole([20.0, 15.0], 4.0, 20.0, true));
    let far = edge(&drilled, |p| {
        (p[1] - 30.0).abs() < 1e-3 && (p[2] - 20.0).abs() < 1e-3
    });
    let sloped = made("lean", 5, 6, &tilt_edge(far, stay, [0.0, 0.0, 3.0]));
    near(
        volume(&sloped),
        block + 1800.0 - PI * 16.0 * 21.5,
        "a hole through it",
    );
}

/// The top edge at x = 40 ends at a round of 3 mm at each side (DE2c). The end a person sees stays, at y = 3, and the one
/// at y = 27 goes: the top slopes by a tenth, and over the middle of the outline, at y = 15, it stands 1.2 mm higher.
#[test]
fn an_edge_between_two_rounds_tilts_about_the_end_that_is_seen() {
    let Some(opened) = open("seen", [40.0, 30.0, 20.0]) else {
        return;
    };
    let uprights: Vec<usize> = [0.0, 30.0]
        .iter()
        .map(|y| {
            edge(&opened, |p| {
                (p[0] - 40.0).abs() < 1e-3 && (p[1] - y).abs() < 1e-3
            })
        })
        .collect();
    let rounded = made("seen", 0, 1, &json!({ "kind": "fillet", "edges": uprights, "size": 3.0 }));
    let top = ridge(&rounded, 40.0, 20.0);
    let tilted = made("seen", 1, 2, &tilt_edge(top, [40.0, 3.0, 20.0], [0.0, 0.0, 2.4]));
    let outline = 40.0 * 30.0 - 2.0 * 9.0 * (1.0 - PI / 4.0);
    near(volume(&tilted), outline * 21.2, "tilted between two rounds");
    let corners: Vec<V3> = edges(&tilted).into_iter().flatten().collect();
    for want in [[40.0, 3.0, 20.0], [40.0, 27.0, 22.4]] {
        assert!(corners.iter().any(|p| length(plus(*p, want, -1.0)) < 1e-4), "an end at {want:?}");
    }
    survives_step("seen", 2, &tilted);
}

#[test]
fn what_cannot_tilt_says_why() {
    let Some(opened) = open("stiff", [40.0, 30.0, 20.0]) else {
        return;
    };
    let top = ridge(&opened, 40.0, 20.0);
    let side = ridge(&opened, 0.0, 20.0);
    let mut two = tilt_edge(top, [40.0, 0.0, 20.0], [0.0, 0.0, 3.0]);
    two["edges"] = json!([top, side]);
    assert_eq!(
        refusal(&apply("stiff", 0, 1, &two)),
        "Tilt one edge at a time."
    );
    let drilled = made("stiff", 0, 2, &hole([20.0, 15.0], 4.0, 20.0, true));
    let round = rim(&drilled, [20.0, 15.0], 20.0, 4.0);
    assert_eq!(
        refusal(&apply(
            "stiff",
            2,
            3,
            &tilt_edge(round, [24.0, 15.0, 20.0], [0.0, 0.0, 3.0])
        )),
        "A round rim has no ends. Only a straight edge between two flat faces can be tilted."
    );
    let past = apply(
        "stiff",
        0,
        4,
        &tilt_edge(top, [40.0, 0.0, 20.0], [0.0, 0.0, -30.0]),
    );
    assert!(refusal(&past) == BREAKS, "{past}");
    let along = apply(
        "stiff",
        0,
        4,
        &tilt_edge(top, [40.0, 0.0, 20.0], [0.0, 9.0, 0.0]),
    );
    assert_eq!(
        refusal(&along),
        "An edge move needs an offset across the edge."
    );
}

/// The offset a step is stored with.
fn offset(reply: &Value) -> V3 {
    [0, 1, 2].map(|i| {
        reply["op"]["offset"][i]
            .as_f64()
            .unwrap_or_else(|| panic!("no offset: {reply}"))
    })
}

/// The area of the outline `points` around.
fn area(points: &[[f64; 2]]) -> f64 {
    let count = points.len();
    let twice: f64 = (0..count)
        .map(|k| {
            points[k][0] * points[(k + 1) % count][1] - points[(k + 1) % count][0] * points[k][1]
        })
        .sum();
    twice.abs() / 2.0
}

fn hole(at: [f64; 2], radius: f64, depth: f64, through: bool) -> Value {
    json!({ "kind": "hole", "origin": [at[0], at[1], 20.0], "axis": [0.0, 0.0, -1.0], "radius": radius, "depth": depth, "through": through })
}

/// The edge of the box along y at `x`, `z`.
fn ridge(reply: &Value, x: f64, z: f64) -> usize {
    edge(reply, |p| {
        (p[0] - x).abs() < 1e-3 && (p[2] - z).abs() < 1e-3
    })
}

/// The rim about `centre` at `z`, `radius` wide.
fn rim(reply: &Value, centre: [f64; 2], z: f64, radius: f64) -> usize {
    edge(reply, |p| {
        (p[2] - z).abs() < 1e-3
            && ((p[0] - centre[0]).hypot(p[1] - centre[1]) - radius).abs() < 1e-3
    })
}

#[test]
fn the_step_and_a_hole_in_the_tilting_face() {
    let Some(opened) = open("ell", [40.0, 30.0, 20.0]) else {
        return;
    };
    // An L: its inner edge moves up and out, and two faces that meet in a notch turn.
    let notch = json!({ "kind": "boolean", "op": "cut", "primitive": "box", "origin": [20.0, 0.0, 10.0], "size": [20.0, 30.0, 10.0], "turn": [0.0, 0.0, 0.0], "merge": true });
    let ell = made("ell", 0, 1, &notch);
    let moved = made(
        "ell",
        1,
        2,
        &move_edge(ridge(&ell, 20.0, 10.0), [2.0, 7.0, 3.0]),
    );
    let outline = [
        [0.0, 0.0],
        [40.0, 0.0],
        [40.0, 10.0],
        [22.0, 13.0],
        [20.0, 20.0],
        [0.0, 20.0],
    ];
    near(
        volume(&moved),
        area(&outline) * 30.0,
        "the inner edge of an L",
    );

    // A hole through the face that tilts gets shorter by the drop at its middle, and stays round.
    let drilled = made("ell", 0, 3, &hole([20.0, 15.0], 4.0, 20.0, true));
    let moved = made(
        "ell",
        3,
        4,
        &move_edge(ridge(&drilled, 40.0, 20.0), [0.0, 0.0, -6.0]),
    );
    let outline = [[0.0, 0.0], [40.0, 0.0], [40.0, 14.0], [0.0, 20.0]];
    near(
        volume(&moved),
        area(&outline) * 30.0 - PI * 16.0 * 17.0,
        "a hole through the tilted top",
    );

    // A chamfer at the edge's end follows by itself.
    let corner = edge(&opened, |p| (p[0] - 40.0).abs() < 1e-3 && p[1].abs() < 1e-3);
    let cut = made(
        "ell",
        0,
        5,
        &json!({ "kind": "chamfer", "edges": [corner], "size": 3.0 }),
    );
    let moved = made(
        "ell",
        5,
        6,
        &move_edge(ridge(&cut, 40.0, 20.0), [0.0, 0.0, -5.0]),
    );
    let whole = area(&[[0.0, 0.0], [40.0, 0.0], [40.0, 15.0], [0.0, 20.0]]) * 30.0;
    // The corner cut away: a triangle of 4.5 mm² under the tilted top, which is 15 + 1/8 mm high at its middle.
    near(
        volume(&moved),
        whole - 4.5 * 15.125,
        "an edge that ends in a chamfer",
    );
}

#[test]
fn a_round_rim_makes_its_wall_a_cone_or_moves_the_flat_face() {
    let Some(_) = open("rim", [40.0, 30.0, 20.0]) else {
        return;
    };
    let cone = |a: f64, b: f64, high: f64| PI * high * (a * a + a * b + b * b) / 3.0;
    let block = 40.0 * 30.0 * 20.0;
    let at = [20.0, 15.0];
    // The middle of a rim is where its offset is read: which way that points, the drawn edge says.
    let outward = |reply: &Value, index: usize| {
        let points = &edges(reply)[index];
        let middle = plus(
            points[(points.len() - 1) / 2],
            points[points.len() / 2],
            1.0,
        )
        .map(|x| x / 2.0);
        unit([middle[0] - at[0], middle[1] - at[1], 0.0])
    };

    let through = made("rim", 0, 1, &hole(at, 5.0, 20.0, true));
    let top = rim(&through, at, 20.0, 5.0);
    let wide = made(
        "rim",
        1,
        2,
        &move_edge(top, outward(&through, top).map(|x| x * 2.0)),
    );
    near(
        volume(&wide),
        block - cone(7.0, 5.0, 20.0),
        "a hole opened at its top",
    );
    survives_step("rim", 2, &wide);
    let narrow = made(
        "rim",
        1,
        3,
        &move_edge(top, outward(&through, top).map(|x| x * -2.0)),
    );
    near(
        volume(&narrow),
        block - cone(3.0, 5.0, 20.0),
        "a hole closed at its top",
    );
    let lifted = made("rim", 1, 4, &move_edge(top, [0.0, 0.0, 5.0]));
    near(
        volume(&lifted),
        (block / 20.0 - PI * 25.0) * 25.0,
        "a rim lifted takes the flat face along",
    );
    let both = made(
        "rim",
        1,
        5,
        &move_edge(top, plus([0.0, 0.0, -4.0], outward(&through, top), 1.0)),
    );
    near(
        volume(&both),
        block / 20.0 * 16.0 - cone(6.0, 5.0, 16.0),
        "down and out at once",
    );

    // The wall that is a cone already turns about the same far rim.
    let again = rim(&wide, at, 20.0, 7.0);
    let wider = made(
        "rim",
        2,
        6,
        &move_edge(again, outward(&wide, again).map(|x| x * 1.5)),
    );
    near(
        volume(&wider),
        block - cone(8.5, 5.0, 20.0),
        "a cone opened further",
    );
    let straight = made(
        "rim",
        2,
        7,
        &move_edge(again, outward(&wide, again).map(|x| x * -2.0)),
    );
    near(
        volume(&straight),
        block - cone(5.0, 5.0, 20.0),
        "and back to a straight hole",
    );

    // A blind hole's floor, and a post.
    let blind = made("rim", 0, 8, &hole(at, 5.0, 12.0, false));
    let floor = rim(&blind, at, 8.0, 5.0);
    let foot = made(
        "rim",
        8,
        9,
        &move_edge(floor, plus([0.0, 0.0, -3.0], outward(&blind, floor), -1.0)),
    );
    near(
        volume(&foot),
        block - cone(4.0, 5.0, 15.0),
        "the rim of a blind hole's floor",
    );
    let post = made(
        "rim",
        0,
        10,
        &json!({ "kind": "boolean", "op": "fuse", "primitive": "cylinder", "origin": [20.0, 15.0, 20.0], "radius": 6.0, "height": 10.0, "turn": [0.0, 0.0, 0.0], "merge": true }),
    );
    let tip = rim(&post, at, 30.0, 6.0);
    let pin = made(
        "rim",
        10,
        11,
        &move_edge(tip, plus([0.0, 0.0, 2.0], outward(&post, tip), -3.0)),
    );
    near(
        volume(&pin),
        block + cone(3.0, 6.0, 12.0),
        "a post drawn to a point",
    );

    // As far as the wall of the plate, and no further: the rim would run out of the face.
    let far = made(
        "rim",
        1,
        12,
        &settle_edge(top, outward(&through, top).map(|x| x * 40.0)),
    );
    let went = offset(&far);
    let (wide, up) = (dot(went, outward(&through, top)), went[2]);
    assert!(
        (9.9..10.0).contains(&wide) && up.abs() < 0.5,
        "the hole's rim stops short of the plate's side, 15 mm from its middle: {went:?}"
    );
    near(
        volume(&far),
        block / 20.0 * (20.0 + up) - cone(5.0 + wide, 5.0, 20.0 + up),
        "settled",
    );
}

/// Open CASCADE leaves out a turn of a ten-thousandth or less without a word.
#[test]
fn a_hair_on_a_long_face_moves_too() {
    let Some(opened) = open("hair", [200.0, 30.0, 20.0]) else {
        return;
    };
    let top = ridge(&opened, 200.0, 20.0);
    for (node, by) in [(1, 0.01), (2, -0.002)] {
        let moved = made("hair", 0, node, &move_edge(top, [0.0, 0.0, by]));
        near(
            volume(&moved) - 120_000.0,
            200.0 * 30.0 * by / 2.0,
            "a hair",
        );
    }
}

#[test]
fn what_cannot_move_says_why() {
    let Some(opened) = open("why", [40.0, 30.0, 20.0]) else {
        return;
    };
    let top = ridge(&opened, 40.0, 20.0);
    let past = apply("why", 0, 1, &move_edge(top, [0.0, 0.0, -30.0]));
    assert!(refusal(&past) == BREAKS, "{past}");
    let probe = call(
        json!({ "call": "probe", "key": "why", "node": 0, "op": move_edge(top, [0.0, 0.0, -30.0]) }),
    );
    assert_eq!(refusal(&probe), BREAKS);
    let nearest = [0, 1, 2].map(|i| {
        probe["nearest"][i]
            .as_f64()
            .unwrap_or_else(|| panic!("no place named: {probe}"))
    });
    let there = apply("why", 0, 9, &move_edge(top, nearest));
    assert!(
        there.get("error").is_none() && nearest[2] < -19.8,
        "the place a dry run names works: {there}"
    );
    let along = apply("why", 0, 1, &move_edge(top, [0.0, 9.0, 0.0]));
    assert_eq!(
        refusal(&along),
        "An edge move needs an offset across the edge."
    );
    let side = ridge(&opened, 40.0, 0.0);
    let two = json!({ "kind": "moveEdges", "edges": [top, side], "offset": [2.0, 0.0, 0.0] });
    assert_eq!(
        refusal(&apply("why", 0, 1, &two)),
        "Two of these edges are on one face. Move them one at a time."
    );

    // Two edges with no face in common, moved together: the box leans.
    let low = ridge(&opened, 0.0, 0.0);
    let lean = json!({ "kind": "moveEdges", "edges": [top, low], "offset": [3.0, 0.0, 0.0] });
    near(
        volume(&made("why", 0, 2, &lean)),
        24000.0,
        "two far edges moved alike",
    );

    // Beside a round, and the round's own edge.
    let upright = edge(&opened, |p| (p[0] - 40.0).abs() < 1e-3 && p[1].abs() < 1e-3);
    let rounded = made(
        "why",
        0,
        3,
        &json!({ "kind": "fillet", "edges": [upright], "size": 3.0 }),
    );
    let shorter = edge(&rounded, |p| {
        (p[0] - 40.0).abs() < 1e-3 && (p[2] - 20.0).abs() < 1e-3
    });
    // Beside a round it moves too (DE2c): the round comes off and goes on again. The corner it takes away stands 3 mm
    // round under a top that slopes from 20 to 15 mm, with the middle of its outline (10 - 3 pi) / (4 - pi) mm in.
    let beside = made("why", 3, 4, &move_edge(shorter, [0.0, 0.0, -5.0]));
    let into = (10.0 - 3.0 * PI) / (4.0 - PI);
    near(
        volume(&beside),
        40.0 * 30.0 * 17.5 - 9.0 * (1.0 - PI / 4.0) * (15.0 + 5.0 * into / 40.0),
        "an edge beside a round",
    );
    survives_step("why", 4, &beside);
}

#[test]
fn a_settled_step_is_kept_where_it_went_and_rebuilds_there() {
    let Some(opened) = open("kept", [40.0, 30.0, 20.0]) else {
        return;
    };
    let top = ridge(&opened, 40.0, 20.0);
    // Past the floor: the side would be turned over. It stops where the side is 0.05 mm high or a little more.
    let asked = settle_edge(top, [0.0, 0.0, -30.0]);
    let probe = call(json!({ "call": "probe", "key": "kept", "node": 0, "op": asked }));
    assert_eq!(probe["ok"], json!(true), "{probe}");
    let went = [0, 1, 2].map(|i| {
        probe["settled"]["offset"][i]
            .as_f64()
            .unwrap_or_else(|| panic!("{probe}"))
    });
    let short = probe["settled"]["shortMm"].as_f64().unwrap();
    assert!(
        (length(plus(went, [0.0, 0.0, -30.0], -1.0)) - short).abs() < 1e-6,
        "{probe}"
    );
    assert!((10.0..10.2).contains(&short), "{probe}");

    // The app applies the place the dry run named: the same solid, and an op that says where it went.
    let kept = made("kept", 0, 1, &move_edge(top, went));
    near(
        volume(&kept),
        probe["volumeMm3"].as_f64().unwrap(),
        "the dry run's solid",
    );
    assert!(
        kept["op"].get("settle").is_none() && offset(&kept) == went,
        "{kept}"
    );
    // The same call again is the same step, and an apply that settles by itself stores the place too.
    assert!(apply("kept", 0, 1, &move_edge(top, went))
        .get("error")
        .is_none());
    let direct = made("kept", 0, 2, &asked);
    assert!(
        direct["op"].get("settle").is_none() && offset(&direct) == went,
        "{direct}"
    );
    assert_eq!(direct["settled"]["offset"], probe["settled"]["offset"]);

    let again = call(json!({
        "call": "open", "key": "again", "box": [40.0, 30.0, 20.0], "current": 1,
        "nodes": [{ "id": 1, "parent": 0, "op": kept["op"], "fingerprint": kept["fingerprint"] }],
    }));
    near(volume(&again), volume(&kept), "rebuilt from a file");
}

/// Not a limit, a number to read: what a try costs on a plate with a hundred holes.
#[test]
fn a_heavy_plate_settles_in_its_second() {
    let Some(_) = open("plate", [200.0, 200.0, 20.0]) else {
        return;
    };
    let steps: Vec<Value> = (0..100)
        .map(|i| {
            hole(
                [
                    f64::from(i % 10) * 19.0 + 14.5,
                    f64::from(i / 10) * 19.0 + 14.5,
                ],
                4.0,
                20.0,
                true,
            )
        })
        .collect();
    let plate = made(
        "plate",
        0,
        1,
        &json!({ "kind": "group", "label": "Holes", "steps": steps }),
    );
    let top = ridge(&plate, 200.0, 20.0);
    let start = Instant::now();
    let moved = made("plate", 1, 2, &move_edge(top, [0.0, 0.0, -6.0]));
    let one = start.elapsed().as_secs_f64();
    let holes: f64 = (0..100)
        .map(|i| 20.0 - 6.0 * (f64::from(i % 10) * 19.0 + 14.5) / 200.0)
        .sum::<f64>()
        * PI
        * 16.0;
    near(
        volume(&moved),
        200.0 * 200.0 * 17.0 - holes,
        "the plate's top tilted over its holes",
    );
    let start = Instant::now();
    let there = made("plate", 1, 3, &settle_edge(top, [0.0, 0.0, -40.0]));
    println!(
        "one move {one:.2} s, settled in {:.2} s at {:?}",
        start.elapsed().as_secs_f64(),
        offset(&there)
    );
}
