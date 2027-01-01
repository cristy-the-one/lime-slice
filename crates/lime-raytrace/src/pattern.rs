//! Materials that vary over a part (docs/plan-materials.md, M4). `src/material-nodes.ts` compiles a material's nodes into
//! steps of nine numbers: the step, where its result goes, three results it reads, four constants. This runs them at a
//! hit. `raytrace_cuda.cu` has the same code, and `runProgram` in TypeScript: the three stay in step.
use super::*;

pub(crate) const STEP: usize = 9;
/// The results it holds at a time: a place is used again once nothing reads what was in it.
const MAX_SLOTS: usize = 96;
const MAX_STEPS: usize = 512;
/// What a program may give, by the number its last steps carry.
const COLOUR: usize = 0;
const ROUGHNESS: usize = 1;
const METAL: usize = 2;
const COAT: usize = 3;
const CLEAR: usize = 4;
const BUMP: usize = 5;

/// Why these steps cannot run, so a damaged request is refused and never read past its end.
pub(crate) fn refusal(code: &[f32]) -> Option<&'static str> {
    let whole = |v: f32, most: usize| v >= 0.0 && v < most as f32 && v.fract() == 0.0;
    let fine = code.len() % STEP == 0
        && code.len() <= MAX_STEPS * STEP
        && code.chunks_exact(STEP).all(|s| s.iter().all(|v| v.is_finite()) && whole(s[0], 21) && s[1..5].iter().all(|v| whole(*v, MAX_SLOTS)) && (s[0] != 15.0 || whole(s[5], 6)) && (!(s[0] == 6.0 || s[0] == 7.0 || s[0] == 18.0) || whole(s[5], 3)) && (s[0] != 17.0 || whole(s[8], 7)) && (s[0] != 19.0 || whole(s[5], 4)));
    (!fine).then_some("A material's steps are damaged.")
}

fn hash(x: i32, y: i32, z: i32) -> u32 {
    let mut h = (x as u32).wrapping_mul(0x8da6_b343) ^ (y as u32).wrapping_mul(0xd816_3841) ^ (z as u32).wrapping_mul(0xcb1a_b31f);
    h = (h ^ (h >> 13)).wrapping_mul(0x5bd1_e995);
    h ^ (h >> 15)
}

/// Smooth noise, about -1 to 1, that is 0 on whole numbers.
fn noise(p: Vec3) -> f32 {
    let (fx, fy, fz) = (p.x.floor(), p.y.floor(), p.z.floor());
    let (ix, iy, iz) = (fx as i32, fy as i32, fz as i32);
    let (x, y, z) = (p.x - fx, p.y - fy, p.z - fz);
    let corner = |i: i32, j: i32, k: i32| {
        let h = hash(ix.wrapping_add(i), iy.wrapping_add(j), iz.wrapping_add(k)) & 15;
        let (gx, gy, gz) = (x - i as f32, y - j as f32, z - k as f32);
        let u = if h < 8 { gx } else { gy };
        let v = if h < 4 { gy } else if h == 12 || h == 14 { gx } else { gz };
        (if h & 1 != 0 { -u } else { u }) + (if h & 2 != 0 { -v } else { v })
    };
    let fade = |t: f32| t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    let lerp = |a: f32, b: f32, t: f32| a + (b - a) * t;
    let (u, v, w) = (fade(x), fade(y), fade(z));
    let row = |j, k| lerp(corner(0, j, k), corner(1, j, k), u);
    lerp(lerp(row(0, 0), row(1, 0), v), lerp(row(0, 1), row(1, 1), v), w)
}

/// Up from 0 to 1 and down again, once a spacing.
fn wave(v: f32) -> f32 { 1.0 - (2.0 * (v - v.floor()) - 1.0).abs() }

fn cell(p: Vec3) -> f32 {
    let base = [p.x.floor() as i32, p.y.floor() as i32, p.z.floor() as i32];
    let (mut best, mut value) = (1e30, 0.0);
    for k in -1..=1 {
        for j in -1..=1 {
            for i in -1..=1 {
                let at = [base[0].wrapping_add(i), base[1].wrapping_add(j), base[2].wrapping_add(k)];
                let h = hash(at[0], at[1], at[2]);
                let place = |axis: usize, bits: u32| at[axis] as f32 + (bits & 1023) as f32 / 1023.0;
                let d = Vec3::new(place(0, h), place(1, h >> 10), place(2, h >> 20)).sub(p).len_sq();
                if d < best {
                    best = d;
                    value = (hash(at[2], at[0], at[1]) & 65535) as f32 / 65535.0;
                }
            }
        }
    }
    value
}

/// How far from a place to the edge of its cell, 0 at the edge and about 1 in the middle: the nearest plane halfway to
/// another cell's point.
fn cell_edge(p: Vec3) -> f32 {
    let base = [p.x.floor() as i32, p.y.floor() as i32, p.z.floor() as i32];
    let mut points = [Vec3::default(); 27];
    let (mut best, mut near, mut away, mut n) = (1e30, Vec3::default(), 1e30_f32, 0);
    for k in -1..=1 {
        for j in -1..=1 {
            for i in -1..=1 {
                let at = [base[0].wrapping_add(i), base[1].wrapping_add(j), base[2].wrapping_add(k)];
                let h = hash(at[0], at[1], at[2]);
                let place = |axis: usize, bits: u32| at[axis] as f32 + (bits & 1023) as f32 / 1023.0;
                let to = Vec3::new(place(0, h), place(1, h >> 10), place(2, h >> 20)).sub(p);
                points[n] = to;
                n += 1;
                if to.len_sq() < best { (best, near) = (to.len_sq(), to); }
            }
        }
    }
    for to in points {
        let across = to.sub(near);
        let long = across.len_sq();
        if long > 1e-8 { away = away.min(0.5 * across.dot(to.add(near)) / long.sqrt()); }
    }
    (2.0 * away).clamp(0.0, 1.0)
}

/// What the steps give at `at`, in the part's own millimetres. A field no step sets stays None.
fn run(code: &[f32], at: Vec3, own: Vec3) -> [Option<Vec3>; 6] {
    let mut held = [Vec3::default(); MAX_SLOTS];
    let mut out = [None; 6];
    for s in code.chunks_exact(STEP) {
        let (a, b, c, k) = (held[s[2] as usize], held[s[3] as usize], held[s[4] as usize], &s[5..9]);
        let scaled = || a.scale(1.0 / b.x.max(1e-4));
        let one = |v: f32| v.clamp(0.0, 1.0);
        held[s[1] as usize] = match s[0] as u32 {
            0 => Vec3::new(k[0], k[1], k[2]),
            1 => at,
            2 => own,
            3 => Vec3::new(a.x / k[0], a.y / k[1], a.z / k[2]),
            4 => {
                let p = scaled();
                a.add(Vec3::new(noise(p), noise(p.add(Vec3::new(17.3, 0.0, 0.0))), noise(p.add(Vec3::new(0.0, 31.7, 0.0)))).scale(c.x))
            }
            5 => {
                let (mut p, mut sum, mut weight, mut total) = (scaled(), 0.0, 1.0, 0.0);
                for _ in 0..(c.x.round() as i32).clamp(0, 6) {
                    sum += weight * noise(p);
                    total += weight;
                    weight *= 0.5;
                    p = p.scale(2.0).add(Vec3::new(5.1, 1.7, 9.2));
                }
                Vec3::splat(one(0.5 + 0.8 * sum / f32::max(total, 1e-4)))
            }
            6 => {
                let (u, v) = match k[0] as u32 { 0 => (a.y, a.z), 1 => (a.x, a.z), _ => (a.x, a.y) };
                Vec3::splat(wave((u * u + v * v).sqrt() / b.x.max(1e-4)))
            }
            7 => Vec3::splat(wave(a.axis(k[0] as usize) / b.x.max(1e-4))),
            8 => {
                let p = scaled();
                Vec3::splat(((p.x.floor() as i32).wrapping_add(p.y.floor() as i32).wrapping_add(p.z.floor() as i32) & 1) as f32)
            }
            9 => {
                let row = (a.z / k[1]).floor();
                let along = (a.x + a.y) / k[0] + 0.5 * (row as i32 & 1) as f32;
                let gap = (along - along.floor()) * k[0] < k[2] || (a.z / k[1] - row) * k[1] < k[2];
                Vec3::splat(if gap { 0.0 } else { 1.0 })
            }
            10 => Vec3::splat(cell(scaled())),
            11 => b.lerp(c, one((a.x - k[0]) / (k[1] - k[0]).max(1e-5))),
            12 => a.lerp(b, one(c.x)),
            13 => Vec3::splat(match k[0] as u32 {
                0 => a.x + b.x,
                1 => a.x - b.x,
                2 => a.x * b.x,
                3 => a.x / if b.x.abs() < 1e-6 { 1e-6 } else { b.x },
                4 => a.x.min(b.x),
                5 => a.x.max(b.x),
                _ => a.x.max(0.0).powf(b.x),
            }),
            14 => Vec3::splat(b.x + (c.x - b.x) * one(a.x)),
            16 => a.sub(Vec3::new(k[0], k[1], k[2])),
            17 => {
                let mut d = a.sub(Vec3::new(k[0], k[1], k[2]));
                match k[3] as u32 { 1 => d.x = 0.0, 2 => d.y = 0.0, 3 => d.z = 0.0, _ => {} }
                Vec3::splat(if k[3] > 3.0 { d.axis(k[3] as usize - 4) } else { d.len_sq().sqrt() } / b.x.max(1e-4))
            }
            18 => {
                let (u, v) = match k[0] as u32 { 0 => (a.y, a.z), 1 => (a.x, a.z), _ => (a.x, a.y) };
                let turn = v.atan2(u) / std::f32::consts::TAU;
                Vec3::splat(if turn < 0.0 { turn + 1.0 } else { turn } * b.x)
            }
            19 => {
                let v = a.x / b.x.max(1e-4);
                Vec3::splat(match k[0] as u32 {
                    0 => wave(v),
                    1 => v - v.floor(),
                    2 => 0.5 - 0.5 * (std::f32::consts::TAU * v).cos(),
                    _ => if v >= 1.0 { 1.0 } else { 0.0 },
                })
            }
            20 => Vec3::splat(cell_edge(scaled())),
            _ => {
                out[k[0] as usize] = Some(a);
                continue;
            }
        };
    }
    out
}

/// A world place in the part's own millimetres.
fn in_part(m: &GpuMaterial, p: Vec3) -> Vec3 {
    let row = |i: usize| m.frame[i] * p.x + m.frame[i + 1] * p.y + m.frame[i + 2] * p.z + m.frame[i + 3];
    Vec3::new(row(0), row(4), row(8))
}

fn code_of<'a>(m: &GpuMaterial, steps: &'a [f32]) -> &'a [f32] { &steps[m.first_step as usize * STEP..(m.first_step + m.steps) as usize * STEP] }

/// The light a glowing pattern gives at a place: its colour there, as bright as the part glows.
pub(crate) fn light(m: &GpuMaterial, steps: &[f32], point: Vec3) -> Vec3 {
    let colour = run(code_of(m, steps), in_part(m, point), Vec3::new(m.own_r, m.own_g, m.own_b))[COLOUR].unwrap_or(Vec3::new(m.base_r, m.base_g, m.base_b));
    Vec3::new(colour.x.clamp(0.0, 1.0), colour.y.clamp(0.0, 1.0), colour.z.clamp(0.0, 1.0)).scale(m.glow)
}

impl SceneData {

    /// The material at a hit, with what its pattern says there, and the hit turned by its bump.
    pub(crate) fn surface(&self, hit: &mut Hit) -> GpuMaterial {
        let mut m = self.mats[hit.mat_id as usize];
        if m.steps == 0 { return m; }
        let (code, own, at) = (code_of(&m, &self.steps), Vec3::new(m.own_r, m.own_g, m.own_b), in_part(&m, hit.point));
        let said = run(code, at, own);
        if let Some(c) = said[COLOUR] { (m.base_r, m.base_g, m.base_b) = (c.x.clamp(0.0, 1.0), c.y.clamp(0.0, 1.0), c.z.clamp(0.0, 1.0)); }
        (m.emit_r, m.emit_g, m.emit_b) = (m.base_r * m.glow, m.base_g * m.glow, m.base_b * m.glow);
        let share = |v: Option<Vec3>, was: f32, least: f32| v.map_or(was, |v| v.x.clamp(least, 1.0));
        m.roughness = share(said[ROUGHNESS], m.roughness, 0.02);
        m.metallic = share(said[METAL], m.metallic, 0.0);
        m.clearcoat = share(said[COAT], m.clearcoat, 0.0);
        m.transmission = share(said[CLEAR], m.transmission, 0.0);
        if let (Some(here), true) = (said[BUMP], m.reach > 0.0) {
            let slope = |step: Vec3| (run(code, at.add(step), own)[BUMP].map_or(here.x, |v| v.x) - here.x) / m.reach;
            let g = Vec3::new(slope(Vec3::new(m.reach, 0.0, 0.0)), slope(Vec3::new(0.0, m.reach, 0.0)), slope(Vec3::new(0.0, 0.0, m.reach)));
            let f = &m.frame;
            let g = Vec3::new(f[0] * g.x + f[4] * g.y + f[8] * g.z, f[1] * g.x + f[5] * g.y + f[9] * g.z, f[2] * g.x + f[6] * g.y + f[10] * g.z);
            let turned = hit.normal.sub(g.sub(hit.normal.scale(g.dot(hit.normal)))).norm();
            if turned.dot(hit.geo_normal) > 0.05 { hit.normal = turned; }
        }
        m
    }

    /// The pattern's colour about a place, `width` wide and seen along `normal`: what Denoise sets aside.
    pub(crate) fn drawn(&self, hit: &Hit, width: f32) -> Vec3 {
        let m = &self.mats[hit.mat_id as usize];
        if m.steps == 0 { return Vec3::splat(1.0); }
        let (code, own, basis) = (code_of(m, &self.steps), Vec3::new(m.own_r, m.own_g, m.own_b), Onb::from_normal(hit.normal));
        let plain = Vec3::new(m.base_r, m.base_g, m.base_b);
        let sum = [(-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)].iter().fold(Vec3::default(), |sum, (u, v)| {
            let at = hit.point.add(basis.to_world(Vec3::new(u * width, v * width, 0.0)));
            sum.add(run(code, in_part(m, at), own)[COLOUR].unwrap_or(plain))
        });
        sum.scale(0.25).max_elem(Vec3::splat(0.02))
    }
}

#[cfg(test)]
pub(crate) fn run_for_test(code: &[f32], at: [f32; 3], own: [f32; 3]) -> [Option<Vec3>; 6] { run(code, Vec3::new(at[0], at[1], at[2]), Vec3::new(own[0], own[1], own[2])) }
