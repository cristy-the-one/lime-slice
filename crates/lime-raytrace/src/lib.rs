//! High-speed Cycles & EEVEE raytracer for Lime Slice (Rust + Rayon CPU + resident RTX CUDA GPU).

pub mod cuda;
mod denoise;
mod exact;
mod live;
mod pattern;
mod shapes;
mod tree;

#[cfg(test)]
mod tests;

use std::borrow::Cow;
use std::collections::HashMap;
use std::f32::consts::{FRAC_1_PI, PI, TAU};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Instant;

use base64::Engine as _;
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::denoise::{clean, Clean, Pixel};
use crate::cuda::{GpuBvhNode, GpuEmitterFace, GpuLight, GpuMaterial, GpuRenderParams, GpuTriangle, ResidentGpuScene};
use crate::shapes::{NewShape, Shapes, SHAPES};
use crate::tree::{Hit, Placed, Ray, Shape, Way, World};

// ---------------- Fast f32 Vec3 & Math ----------------

#[derive(Clone, Copy, Default)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

#[allow(clippy::should_implement_trait)]
impl Vec3 {
    #[inline(always)]
    pub const fn new(x: f32, y: f32, z: f32) -> Self { Self { x, y, z } }
    #[inline(always)]
    pub const fn splat(v: f32) -> Self { Self { x: v, y: v, z: v } }
    #[inline(always)]
    pub fn add(self, b: Self) -> Self { Self::new(self.x + b.x, self.y + b.y, self.z + b.z) }
    #[inline(always)]
    pub fn sub(self, b: Self) -> Self { Self::new(self.x - b.x, self.y - b.y, self.z - b.z) }
    #[inline(always)]
    pub fn mul(self, b: Self) -> Self { Self::new(self.x * b.x, self.y * b.y, self.z * b.z) }
    #[inline(always)]
    pub fn scale(self, s: f32) -> Self { Self::new(self.x * s, self.y * s, self.z * s) }
    #[inline(always)]
    pub fn neg(self) -> Self { Self::new(-self.x, -self.y, -self.z) }
    #[inline(always)]
    pub fn dot(self, b: Self) -> f32 { self.x * b.x + self.y * b.y + self.z * b.z }
    #[inline(always)]
    pub fn cross(self, b: Self) -> Self {
        Self::new(
            self.y * b.z - self.z * b.y,
            self.z * b.x - self.x * b.z,
            self.x * b.y - self.y * b.x,
        )
    }
    #[inline(always)]
    pub fn len_sq(self) -> f32 { self.dot(self) }
    #[inline(always)]
    pub fn len(self) -> f32 { self.len_sq().sqrt() }
    #[inline(always)]
    pub fn norm(self) -> Self {
        let l = self.len();
        if l > 1e-8 { self.scale(1.0 / l) } else { Self::new(0.0, 0.0, 1.0) }
    }
    #[inline(always)]
    pub fn lerp(self, b: Self, t: f32) -> Self {
        Self::new(self.x + (b.x - self.x) * t, self.y + (b.y - self.y) * t, self.z + (b.z - self.z) * t)
    }
    #[inline(always)]
    pub fn min_elem(self, b: Self) -> Self { Self::new(self.x.min(b.x), self.y.min(b.y), self.z.min(b.z)) }
    #[inline(always)]
    pub fn max_elem(self, b: Self) -> Self { Self::new(self.x.max(b.x), self.y.max(b.y), self.z.max(b.z)) }
    #[inline(always)]
    pub fn max_comp(self) -> f32 { self.x.max(self.y.max(self.z)) }
    #[inline(always)]
    pub fn clamp_max(self, hi: f32) -> Self { Self::new(self.x.min(hi), self.y.min(hi), self.z.min(hi)) }
    #[inline(always)]
    pub fn reflect(self, n: Self) -> Self { self.sub(n.scale(2.0 * self.dot(n))) }
    #[inline(always)]
    pub fn axis(self, i: usize) -> f32 {
        match i { 0 => self.x, 1 => self.y, _ => self.z }
    }
    #[inline(always)]
    pub fn is_finite(self) -> bool { self.x.is_finite() && self.y.is_finite() && self.z.is_finite() }
}

#[derive(Clone, Copy)]
pub struct Aabb {
    pub lo: Vec3,
    pub hi: Vec3,
}

impl Aabb {
    pub const fn empty() -> Self {
        Self { lo: Vec3::splat(1e30), hi: Vec3::splat(-1e30) }
    }
    #[inline(always)]
    pub fn grow_pt(self, p: Vec3) -> Self {
        Self { lo: self.lo.min_elem(p), hi: self.hi.max_elem(p) }
    }
    #[inline(always)]
    pub fn grow_box(self, b: Self) -> Self {
        Self { lo: self.lo.min_elem(b.lo), hi: self.hi.max_elem(b.hi) }
    }
    #[inline(always)]
    pub fn center(self) -> Vec3 { self.lo.add(self.hi).scale(0.5) }
    #[inline(always)]
    pub fn extent(self) -> Vec3 { self.hi.sub(self.lo) }
    #[inline(always)]
    pub fn area(self) -> f32 {
        let e = self.extent();
        if e.x < 0.0 || e.y < 0.0 || e.z < 0.0 { 0.0 } else { 2.0 * (e.x * e.y + e.y * e.z + e.z * e.x) }
    }
}

#[derive(Clone, Copy)]
struct Onb {
    u: Vec3,
    v: Vec3,
    w: Vec3,
}

impl Onb {
    #[inline(always)]
    fn from_normal(n: Vec3) -> Self {
        let w = n.norm();
        let h = if w.x.abs() > 0.9 { Vec3::new(0.0, 1.0, 0.0) } else { Vec3::new(1.0, 0.0, 0.0) };
        let v = w.cross(h).norm();
        let u = v.cross(w);
        Self { u, v, w }
    }
    #[inline(always)]
    fn to_world(self, l: Vec3) -> Vec3 {
        self.u.scale(l.x).add(self.v.scale(l.y)).add(self.w.scale(l.z))
    }
}

#[inline(always)]
fn rng_seed(s: u64) -> u64 {
    let mut z = s.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^= z >> 31;
    if z == 0 { 0xdead_beef_cafe_babe } else { z }
}

#[inline(always)]
fn rng_next(st: &mut u64) -> f32 {
    let mut x = *st;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    *st = x;
    let r = x.wrapping_mul(0x2545_f491_4f6c_dd1d);
    ((r >> 40) as f32) * (1.0 / 16_777_216.0)
}

#[inline(always)]
fn sample_cosine_hemi(rng: &mut u64) -> Vec3 {
    let r1 = rng_next(rng);
    let r2 = rng_next(rng);
    let phi = TAU * r1;
    let r = r2.sqrt();
    Vec3::new(phi.cos() * r, phi.sin() * r, (1.0 - r2).max(0.0).sqrt())
}

#[inline(always)]
fn sample_disk(rng: &mut u64) -> (f32, f32) {
    let r = rng_next(rng).sqrt();
    let phi = TAU * rng_next(rng);
    (r * phi.cos(), r * phi.sin())
}

fn srgb_to_linear(c: f32) -> f32 {
    let x = c.clamp(0.0, 1.0);
    if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) }
}

fn parse_hex_color(hex: &str) -> Option<Vec3> {
    let s = hex.strip_prefix('#').unwrap_or(hex);
    if s.len() != 6 || !s.is_ascii() { return None; }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some(Vec3::new(
        srgb_to_linear(r as f32 / 255.0),
        srgb_to_linear(g as f32 / 255.0),
        srgb_to_linear(b as f32 / 255.0),
    ))
}

#[inline(always)]
fn to_srgb_u8(x: f32, threshold: f32) -> u8 {
    let v = x.max(0.0);
    let mapped = ((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)).clamp(0.0, 1.0);
    let s = if mapped <= 0.0031308 { 12.92 * mapped } else { 1.055 * mapped.powf(1.0 / 2.4) - 0.055 };
    (s * 255.0 + threshold).clamp(0.0, 255.0) as u8
}

// ---------------- Materials (matching lime-slice presets) ----------------

fn studio_floor_mat() -> GpuMaterial {
    GpuMaterial {
        base_r: 0.18, base_g: 0.19, base_b: 0.21,
        metallic: 0.0, roughness: 0.48, ior: 1.45, transmission: 0.0,
        clearcoat: 0.12, clearcoat_roughness: 0.25,
        emit_r: 0.0, emit_g: 0.0, emit_b: 0.0, is_bed_grid: 2,
        ..GpuMaterial::default()
    }
}

fn print_bed_mat() -> GpuMaterial {
    GpuMaterial {
        base_r: 0.06, base_g: 0.065, base_b: 0.075,
        metallic: 0.1, roughness: 0.38, ior: 1.48, transmission: 0.0,
        clearcoat: 0.18, clearcoat_roughness: 0.22,
        emit_r: 0.0, emit_g: 0.0, emit_b: 0.0, is_bed_grid: 1,
        ..GpuMaterial::default()
    }
}

// ---------------- STL parsing & Smooth Normals ----------------

fn make_tri(v0: Vec3, v1: Vec3, v2: Vec3) -> Option<GpuTriangle> {
    // In doubles: a needle's normal is a small difference of large products, and hits are taken from its plane.
    let side = |to: Vec3| [f64::from(to.x) - f64::from(v0.x), f64::from(to.y) - f64::from(v0.y), f64::from(to.z) - f64::from(v0.z)];
    let (a, b) = (side(v1), side(v2));
    let gn = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let long = gn.iter().map(|v| v * v).sum::<f64>().sqrt();
    if long <= 1e-7 { return None; }
    let n = Vec3::new((gn[0] / long) as f32, (gn[1] / long) as f32, (gn[2] / long) as f32);
    Some(GpuTriangle {
        v0x: v0.x, v0y: v0.y, v0z: v0.z,
        v1x: v1.x, v1y: v1.y, v1z: v1.z,
        v2x: v2.x, v2y: v2.y, v2z: v2.z,
        n0x: n.x, n0y: n.y, n0z: n.z,
        n1x: n.x, n1y: n.y, n1z: n.z,
        n2x: n.x, n2y: n.y, n2z: n.z,
        gnx: n.x, gny: n.y, gnz: n.z,
    })
}

fn parse_stl_bytes(data: &[u8]) -> Vec<GpuTriangle> {
    if data.len() >= 84 {
        let count = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        if 84 + count * 50 == data.len() {
            let mut tris = Vec::with_capacity(count);
            for i in 0..count {
                let b = 84 + i * 50;
                let rf = |o: usize| f32::from_le_bytes([data[b + o], data[b + o + 1], data[b + o + 2], data[b + o + 3]]);
                let v0 = Vec3::new(rf(12), rf(16), rf(20));
                let v1 = Vec3::new(rf(24), rf(28), rf(32));
                let v2 = Vec3::new(rf(36), rf(40), rf(44));
                if let Some(t) = make_tri(v0, v1, v2) {
                    tris.push(t);
                }
            }
            return tris;
        }
    }
    // ASCII STL fallback
    let Ok(text) = std::str::from_utf8(data) else { return Vec::new() };
    let mut tris = Vec::new();
    let mut verts = Vec::with_capacity(3);
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("vertex ") {
            let mut it = rest.split_whitespace();
            if let (Some(x), Some(y), Some(z)) = (it.next(), it.next(), it.next()) {
                if let (Ok(x), Ok(y), Ok(z)) = (x.parse::<f32>(), y.parse::<f32>(), z.parse::<f32>()) {
                    verts.push(Vec3::new(x, y, z));
                    if verts.len() == 3 {
                        if let Some(tri) = make_tri(verts[0], verts[1], verts[2]) {
                            tris.push(tri);
                        }
                        verts.clear();
                    }
                }
            }
        }
    }
    tris
}

fn quantize_key(x: f32, y: f32, z: f32) -> (i64, i64, i64) {
    ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64, (z * 1000.0).round() as i64)
}

/// The angle of a triangle at one of its corners.
fn corner_angle(t: &GpuTriangle, key: (i64, i64, i64)) -> f32 {
    let p = t.corners();
    let Some(i) = p.iter().position(|q| quantize_key(q.x, q.y, q.z) == key) else { return 0.0 };
    let (a, b) = (p[(i + 1) % 3].sub(p[i]).norm(), p[(i + 2) % 3].sub(p[i]).norm());
    a.dot(b).clamp(-1.0, 1.0).acos()
}

/// A corner's normal is the mean of the faces round it, each by its angle there: how many slivers a face was cut into
/// must not turn it, or glass looks wavy.
fn compute_smooth_normals(tris: &mut [GpuTriangle], crease_deg: f32) {
    if tris.is_empty() || crease_deg <= 0.0 { return; }
    let cos_thresh = (crease_deg * PI / 180.0).cos();
    let mut buckets: HashMap<(i64, i64, i64), Vec<u32>> = HashMap::with_capacity(tris.len());
    for (i, t) in tris.iter().enumerate() {
        let idx = i as u32;
        buckets.entry(quantize_key(t.v0x, t.v0y, t.v0z)).or_default().push(idx);
        buckets.entry(quantize_key(t.v1x, t.v1y, t.v1z)).or_default().push(idx);
        buckets.entry(quantize_key(t.v2x, t.v2y, t.v2z)).or_default().push(idx);
    }
    let orig: Vec<GpuTriangle> = tris.to_vec();
    tris.par_iter_mut().for_each(|t| {
        let gn = Vec3::new(t.gnx, t.gny, t.gnz);
        let smooth = |px: f32, py: f32, pz: f32| -> Vec3 {
            let key = quantize_key(px, py, pz);
            let Some(list) = buckets.get(&key) else { return gn };
            let mut acc = Vec3::default();
            for &idx in list {
                let o = &orig[idx as usize];
                let ogn = Vec3::new(o.gnx, o.gny, o.gnz);
                if ogn.dot(gn) >= cos_thresh {
                    acc = acc.add(ogn.scale(corner_angle(o, key)));
                }
            }
            if acc.len_sq() > 1e-10 { acc.norm() } else { gn }
        };
        let n0 = smooth(t.v0x, t.v0y, t.v0z);
        let n1 = smooth(t.v1x, t.v1y, t.v1z);
        let n2 = smooth(t.v2x, t.v2y, t.v2z);
        t.n0x = n0.x; t.n0y = n0.y; t.n0z = n0.z;
        t.n1x = n1.x; t.n1y = n1.y; t.n1z = n1.z;
        t.n2x = n2.x; t.n2y = n2.y; t.n2z = n2.z;
    });
}

// ---------------- Shading on the processor ----------------

/// From here on a part counts as clear glass: a ray looks through it, and a lamp shines through it.
const CLEAR: f32 = 0.85;

/// How much of a lamp's light comes straight through: none past anything solid, tinted by every clear surface on the way.
fn let_through(scene: &SceneData, r: &Ray, t_min: f32, t_max: f32) -> Vec3 {
    let mut light = Vec3::splat(1.0);
    scene.world.crossed(r, t_min, t_max, |hit| {
        let mat = &scene.mats[hit.part as usize];
        let clear = if mat.transmission < CLEAR { 0.0 } else { mat.transmission * (1.0 - fresnel_dielectric(hit.normal.dot(r.dir).abs(), mat.ior)) };
        light = light.mul(Vec3::new(mat.base_r, mat.base_g, mat.base_b).scale(clear));
        clear > 0.0
    });
    light
}

fn sample_env(dir: Vec3, p: &GpuRenderParams, primary: bool) -> Vec3 {
    if primary && p.backdrop[0] >= 0.0 {
        return Vec3::new(p.backdrop[0], p.backdrop[1], p.backdrop[2]);
    }
    let d = dir.norm();
    let t = (d.z * 0.5 + 0.5).clamp(0.0, 1.0);
    let ground = Vec3::new(0.05, 0.055, 0.065);
    let horizon = Vec3::new(0.24, 0.26, 0.30);
    let zenith = Vec3::new(0.42, 0.48, 0.58);
    let base = if t < 0.5 { ground.lerp(horizon, t * 2.0) } else { horizon.lerp(zenith, (t - 0.5) * 2.0) };
    let top = d.dot(Vec3::new(0.32, -0.36, 0.88).norm()).max(0.0).powf(22.0) * 3.2;
    let fill = d.dot(Vec3::new(-0.82, -0.28, 0.50).norm()).max(0.0).powf(16.0) * 1.4;
    let rim = d.dot(Vec3::new(-0.25, 0.86, 0.44).norm()).max(0.0).powf(28.0) * 1.8;
    base.add(Vec3::new(1.0, 0.96, 0.90).scale(top))
        .add(Vec3::new(0.75, 0.88, 1.0).scale(fill))
        .add(Vec3::new(0.95, 0.98, 1.0).scale(rim))
        .scale(p.env_strength)
        .mul(light_tint(p))
}

fn light_tint(p: &GpuRenderParams) -> Vec3 {
    Vec3::new(p.light_tint[0], p.light_tint[1], p.light_tint[2])
}

fn surface_albedo(m: &GpuMaterial, pt: Vec3) -> Vec3 {
    let base = Vec3::new(m.base_r, m.base_g, m.base_b);
    if m.is_bed_grid != 1 { return base; }
    let gx = (pt.x - (pt.x / 10.0).round() * 10.0).abs();
    let gy = (pt.y - (pt.y / 10.0).round() * 10.0).abs();
    let mx = (pt.x - (pt.x / 50.0).round() * 50.0).abs();
    let my = (pt.y - (pt.y / 50.0).round() * 50.0).abs();
    if mx < 0.25 || my < 0.25 { Vec3::new(0.18, 0.24, 0.20) }
    else if gx < 0.14 || gy < 0.14 { Vec3::new(0.11, 0.13, 0.14) }
    else { base }
}

fn fresnel_schlick(cos_t: f32, f0: Vec3) -> Vec3 {
    let m = (1.0 - cos_t).clamp(0.0, 1.0);
    let m2 = m * m;
    let m5 = m2 * m2 * m;
    f0.add(Vec3::new(1.0 - f0.x, 1.0 - f0.y, 1.0 - f0.z).scale(m5))
}

fn fresnel_dielectric(cos_t: f32, ior: f32) -> f32 {
    let r0 = ((1.0 - ior) / (1.0 + ior)).powi(2);
    let m = (1.0 - cos_t).clamp(0.0, 1.0);
    let m2 = m * m;
    r0 + (1.0 - r0) * (m2 * m2 * m)
}

fn eval_direct_bsdf(mat: &GpuMaterial, albedo: Vec3, n: Vec3, v: Vec3, l: Vec3) -> Vec3 {
    let ndl = n.dot(l);
    let ndv = n.dot(v);
    if ndl <= 0.0 || ndv <= 0.0 { return Vec3::default(); }
    let h = v.add(l).norm();
    let ndh = n.dot(h).max(0.0);
    let vdh = v.dot(h).max(0.0);
    let r = mat.roughness.clamp(0.04, 1.0);
    let alpha = r * r;
    let a2 = alpha * alpha;
    let denom = ndh * ndh * (a2 - 1.0) + 1.0;
    let d = a2 / (PI * denom * denom + 1e-7);
    let k = (r + 1.0) * (r + 1.0) * 0.125;
    let g = (ndv / (ndv * (1.0 - k) + k + 1e-7)) * (ndl / (ndl * (1.0 - k) + k + 1e-7));
    let f0 = Vec3::splat(0.04).lerp(albedo, mat.metallic);
    let f = fresnel_schlick(vdh, f0);
    let spec = f.scale(d * g / (4.0 * ndv * ndl + 1e-6));
    let kd = Vec3::new(1.0 - f.x, 1.0 - f.y, 1.0 - f.z).scale((1.0 - mat.metallic) * (1.0 - mat.transmission));
    let mut out = kd.mul(albedo).scale(FRAC_1_PI).add(spec);
    if mat.clearcoat > 0.001 {
        let cr = mat.clearcoat_roughness.clamp(0.04, 1.0);
        let ca2 = cr * cr * cr * cr;
        let cd = ca2 / (PI * (ndh * ndh * (ca2 - 1.0) + 1.0).powi(2) + 1e-7);
        let ck = (cr + 1.0) * (cr + 1.0) * 0.125;
        let cg = (ndv / (ndv * (1.0 - ck) + ck + 1e-7)) * (ndl / (ndl * (1.0 - ck) + ck + 1e-7));
        let cf = fresnel_dielectric(vdh, 1.5);
        out = out.add(Vec3::splat(mat.clearcoat * cf * cd * cg / (4.0 * ndv * ndl + 1e-6)));
    }
    out.scale(ndl)
}

fn sample_ggx_half(n: Vec3, roughness: f32, rng: &mut u64) -> Vec3 {
    let a = roughness * roughness;
    let r1 = rng_next(rng);
    let r2 = rng_next(rng);
    let phi = TAU * r1;
    let cos_t = ((1.0 - r2) / (1.0 + (a * a - 1.0) * r2 + 1e-7)).sqrt();
    let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
    Onb::from_normal(n).to_world(Vec3::new(sin_t * phi.cos(), sin_t * phi.sin(), cos_t)).norm()
}

fn refract_vec(uv: Vec3, n: Vec3, eta: f32) -> Option<Vec3> {
    let cos_t = uv.neg().dot(n).min(1.0);
    let sin2_t = eta * eta * (1.0 - cos_t * cos_t).max(0.0);
    if sin2_t > 1.0 { return None; }
    let r_perp = uv.add(n.scale(cos_t)).scale(eta);
    let r_par = n.scale(-(1.0 - r_perp.len_sq()).max(0.0).sqrt());
    Some(r_perp.add(r_par).norm())
}

/// A lamp's share of the shadow rays from `orig`: by apparent size and radiance.
fn lamp_weight(lt: &GpuLight, orig: Vec3) -> f32 {
    let d = Vec3::new(lt.px, lt.py, lt.pz).sub(orig);
    lt.intensity * lt.cr.max(lt.cg).max(lt.cb) / (d.len_sq() + lt.radius * lt.radius)
}

fn lamp_total(lamps: &[GpuLight], orig: Vec3) -> f32 {
    lamps.iter().map(|lt| lamp_weight(lt, orig)).sum()
}

/// A point of a lamp that a surface point sees: the way to it, its light, and how likely `mesh_light` was to pick that
/// way, per solid angle.
struct Lamp {
    dir: Vec3,
    light: Vec3,
    pdf: f32,
}

// Importance-sample one glowing part by apparent size and radiance, then sample
// its actual surface uniformly by area. This adds at most one shadow ray per hit.
fn mesh_light(scene: &SceneData, hit: &Hit, orig: Vec3, rng: &mut u64) -> Option<Lamp> {
    let lamps = &scene.lights[STUDIO_LIGHTS..];
    let total = lamp_total(lamps, orig);
    if total <= 0.0 { return None; }
    let mut pick = total * rng_next(rng);
    let lt = lamps.iter().find(|lt| {
        pick -= lamp_weight(lt, orig);
        pick <= 0.0
    }).unwrap_or(&lamps[lamps.len() - 1]);
    let faces = &scene.faces[lt.first as usize..(lt.first + lt.count) as usize];
    let area = rng_next(rng) * lt.intensity;
    let index = faces.partition_point(|f| f.cumulative_area < area).min(faces.len() - 1);
    let placed = &scene.world.parts[lt.part as usize];
    let t = &placed.shape.tris[faces[index].triangle as usize];
    let u = rng_next(rng).sqrt();
    let v = u * rng_next(rng);
    let [a, b, c] = t.corners();
    let point = placed.at(a.scale(1.0 - u).add(b.scale(u - v)).add(c.scale(v)));
    let delta = point.sub(orig);
    let d2 = delta.len_sq();
    if d2 <= 1e-6 { return None; }
    let ray = Ray::new(orig, delta);
    let facing = placed.facing(t.face()).dot(ray.dir).abs();
    if hit.normal.dot(ray.dir) <= 0.0 || facing <= 0.0 { return None; }
    let through = let_through(scene, &ray, 1e-3, d2.sqrt() - 2e-3);
    if through.max_comp() <= 0.0 { return None; }
    let glows = &scene.mats[lt.part as usize];
    Some(Lamp {
        dir: ray.dir,
        light: if glows.steps > 0 { pattern::light(glows, &scene.steps, point) } else { Vec3::new(lt.cr, lt.cg, lt.cb) }.mul(through),
        pdf: lamp_weight(lt, orig) * d2 / (total * lt.intensity * facing),
    })
}

/// How likely `mesh_light` was to pick the way a ray took from `orig` to the lamp it hit.
fn lamp_pdf(scene: &SceneData, orig: Vec3, dir: Vec3, hit: &Hit) -> f32 {
    let lamps = &scene.lights[STUDIO_LIGHTS..];
    lamps.iter().find(|lt| lt.part == hit.part).map_or(0.0, |lt| {
        let facing = hit.geo_normal.dot(dir).abs().max(1e-6);
        lamp_weight(lt, orig) * hit.point.sub(orig).len_sq() / (lamp_total(lamps, orig) * lt.intensity * facing)
    })
}

/// The chance that `sample_ggx_half` turns a ray seen along `v` into `l`, per solid angle.
fn ggx_pdf(n: Vec3, v: Vec3, l: Vec3, roughness: f32) -> f32 {
    let h = v.add(l).norm();
    let (ndh, vdh) = (n.dot(h), v.dot(h));
    if ndh <= 0.0 || vdh <= 0.0 { return 0.0; }
    let a2 = roughness.powi(4);
    let d = ndh * ndh * (a2 - 1.0) + 1.0;
    a2 / (PI * d * d) * ndh / (4.0 * vdh)
}

/// The two glossy layers of a surface, and how often a path follows each: the clear coat, then what lies under it.
struct Gloss {
    coat: f32,
    coat_roughness: f32,
    base: f32,
    roughness: f32,
    f0: Vec3,
}

impl Gloss {
    fn of(mat: &GpuMaterial, albedo: Vec3, ndv: f32) -> Self {
        let coat = mat.clearcoat * fresnel_dielectric(ndv, 1.5) * 0.5;
        let f0 = Vec3::splat(0.04).lerp(albedo, mat.metallic);
        Self {
            coat: if coat > 0.01 { coat } else { 0.0 },
            coat_roughness: mat.clearcoat_roughness.clamp(0.04, 1.0),
            base: mat.metallic.max(fresnel_schlick(ndv, f0).max_comp()).clamp(0.05, 0.98),
            roughness: mat.roughness.clamp(0.03, 1.0),
            f0,
        }
    }

    /// The highlight a lamp leaves on the surface, by its shadow ray. A path that follows a glossy layer finds the same
    /// lamp by chance (`trace_cpu_cycles`): each counts by how likely it was, so a small bright lamp leaves no specks on
    /// a matt part, and a mirror still shows it.
    fn highlight(&self, mat: &GpuMaterial, n: Vec3, v: Vec3, lamp: &Lamp) -> Vec3 {
        let opaque = 1.0 - if mat.transmission > 0.01 { mat.transmission } else { 0.0 };
        let coat = opaque * self.coat * ggx_pdf(n, v, lamp.dir, self.coat_roughness);
        let base = opaque * (1.0 - self.coat) * self.base * ggx_pdf(n, v, lamp.dir, self.roughness);
        let seen = fresnel_schlick(v.dot(v.add(lamp.dir).norm()).max(1e-5), self.f0).scale(base / (self.base * (lamp.pdf + base)));
        lamp.light.mul(seen.add(Vec3::splat(coat / (lamp.pdf + coat))))
    }
}

/// A point a ray hit, what it is made of, and the way back along the ray.
struct Surface<'a> {
    hit: &'a Hit,
    mat: &'a GpuMaterial,
    albedo: Vec3,
    v: Vec3,
}

/// The light that reaches a surface straight from the lamps. With `gloss`, also their highlights on its glossy layers;
/// without, a path or a mirror ray has to find those.
fn direct_lighting(scene: &SceneData, p: &GpuRenderParams, at: &Surface, gloss: Option<&Gloss>, rng: &mut u64) -> Vec3 {
    let &Surface { hit, mat, albedo, v } = at;
    let mut total = Vec3::default();
    let orig = hit.point.add(hit.geo_normal.scale(1e-3));
    // In clear glass the sky shows the studio's lights already.
    let studio = if mat.transmission < CLEAR { STUDIO_LIGHTS } else { 0 };
    for lt in scene.lights.iter().take(studio) {
        let lp = Vec3::new(lt.px, lt.py, lt.pz);
        let lb = Onb::from_normal(lp.sub(orig).norm());
        let (dx, dy) = sample_disk(rng);
        let sp = lp.add(lb.u.scale(dx * lt.radius)).add(lb.v.scale(dy * lt.radius));
        let to_l = sp.sub(orig);
        let d2 = to_l.len_sq();
        if d2 < 1e-6 { continue; }
        let dist = d2.sqrt();
        let l = to_l.scale(1.0 / dist);
        if hit.normal.dot(l) <= 0.0 { continue; }
        if !scene.world.blocked(&Ray::new(orig, l), 1e-3, dist - 2e-3) {
            let bsdf = eval_direct_bsdf(mat, albedo, hit.normal, v, l);
            let rad = Vec3::new(lt.cr, lt.cg, lt.cb).scale(lt.intensity / d2);
            total = total.add(bsdf.mul(rad));
        }
    }
    total = total.mul(light_tint(p));
    let lamp = if scene.faces.is_empty() { None } else { mesh_light(scene, hit, orig, rng) };
    let mut highlight = Vec3::default();
    if let Some(lamp) = lamp {
        let matt = (1.0 - mat.metallic) * (1.0 - mat.transmission) * FRAC_1_PI;
        total = total.add(lamp.light.mul(albedo).scale(matt * hit.normal.dot(lamp.dir) / lamp.pdf));
        if let Some(gloss) = gloss { highlight = gloss.highlight(mat, hit.normal, v, &lamp); }
    }
    if gloss.is_some() { total.clamp_max(BRIGHTEST).add(highlight) } else { total }
}

/// The most one shadow ray may count, and a lamp or its highlight once the light has scattered on the way to the eye.
const BRIGHTEST: f32 = 12.0;

fn trace_cpu_cycles(scene: &SceneData, p: &GpuRenderParams, mut ray: Ray, rng: &mut u64) -> Vec3 {
    let mut radiance = Vec3::default();
    let mut throughput = Vec3::splat(1.0);
    // How likely the last glossy bounce was to take this way. None for the camera and for glass: only they find a lamp.
    let mut glossy: Option<f32> = None;
    let mut sampled_diffuse = false;
    let mut scattered = false;
    // The ray as it left the last surface that was not passed straight through: the shadow rays to the lamps began there.
    let mut from = ray;
    // Light that reached the eye over a bounce is held to a limit in Live: early samples have no others to hide a speck in.
    let seen_light = |light: Vec3, bounce: u32| if bounce > 0 && p.clamp_bounced > 0.0 { light.clamp_max(p.clamp_bounced) } else { light };
    for bounce in 0..=p.max_bounces {
        let Some(mut hit) = scene.hit(&ray) else {
            radiance = radiance.add(seen_light(throughput.mul(sample_env(ray.dir, p, bounce == 0)), bounce));
            break;
        };
        let mat = &scene.surface(&mut hit);
        let albedo = surface_albedo(mat, hit.point);
        let v = ray.dir.neg();
        let emit = Vec3::new(mat.emit_r, mat.emit_g, mat.emit_b);
        if !sampled_diffuse && emit.max_comp() > 0.0 {
            let share = glossy.map_or(1.0, |pdf| pdf / (pdf + lamp_pdf(scene, from.orig, from.dir, &hit)));
            let seen = throughput.mul(emit).scale(share);
            radiance = radiance.add(seen_light(if scattered { seen.clamp_max(BRIGHTEST) } else { seen }, bounce));
        }
        let asked = (glossy.take(), std::mem::take(&mut sampled_diffuse));
        let ndv = hit.normal.dot(v).clamp(1e-5, 1.0);
        let mut gloss = Gloss::of(mat, albedo, ndv);
        if scattered {
            gloss.roughness = gloss.roughness.max(p.blur_glossy);
            gloss.coat_roughness = gloss.coat_roughness.max(p.blur_glossy);
        }
        // Glass is hardly ever wholly clear. What is left of it asks the lamps too: by chance alone it finds them rarely,
        // and each time leaves a white speck.
        let direct = mat.transmission < 0.9995;
        if direct {
            let light = direct_lighting(scene, p, &Surface { hit: &hit, mat, albedo, v }, Some(&gloss), rng);
            radiance = radiance.add(seen_light(throughput.mul(if scattered { light.clamp_max(BRIGHTEST) } else { light }), bounce));
        }
        if bounce >= p.max_bounces { break; }

        let r = gloss.roughness;
        let (next_dir, weight, is_trans) = if mat.transmission > 0.01 && rng_next(rng) < mat.transmission {
            let eta = if hit.front_face { 1.0 / mat.ior } else { mat.ior };
            let h = if r > 0.04 { sample_ggx_half(hit.normal, r, rng) } else { hit.normal };
            let cos_i = v.dot(h).clamp(0.0, 1.0);
            if rng_next(rng) < fresnel_dielectric(cos_i, mat.ior) {
                (ray.dir.reflect(h).norm(), Vec3::splat(1.0), false)
            } else if let Some(refr) = refract_vec(ray.dir, h, eta) {
                (refr, albedo, true)
            } else {
                (ray.dir.reflect(h).norm(), Vec3::splat(1.0), false)
            }
        } else {
            // A lamp's shadow ray covered its highlight here: this ray shares it, by how likely it was.
            let opaque = 1.0 - if mat.transmission > 0.01 { mat.transmission } else { 0.0 };
            if gloss.coat > 0.0 && rng_next(rng) < gloss.coat {
                let h = sample_ggx_half(hit.normal, gloss.coat_roughness, rng);
                let d = ray.dir.reflect(h).norm();
                if d.dot(hit.normal) <= 0.0 { break; }
                if direct { glossy = Some(opaque * gloss.coat * ggx_pdf(hit.normal, v, d, gloss.coat_roughness)); }
                (d, Vec3::splat(1.0), false)
            } else if rng_next(rng) < gloss.base {
                let h = sample_ggx_half(hit.normal, gloss.roughness, rng);
                let d = ray.dir.reflect(h).norm();
                if d.dot(hit.normal) <= 0.0 { break; }
                if direct { glossy = Some(opaque * (1.0 - gloss.coat) * gloss.base * ggx_pdf(hit.normal, v, d, gloss.roughness)); }
                (d, fresnel_schlick(v.dot(h).max(1e-5), gloss.f0).scale(1.0 / gloss.base), false)
            } else {
                sampled_diffuse = direct;
                scattered = true;
                let d = Onb::from_normal(hit.normal).to_world(sample_cosine_hemi(rng)).norm();
                (d, albedo.scale((1.0 - mat.metallic) / (1.0 - gloss.base)), false)
            }
        };

        throughput = throughput.mul(weight).clamp_max(8.0);
        if bounce >= 2 {
            let rr = throughput.max_comp().clamp(0.08, 0.95);
            if rng_next(rng) > rr { break; }
            throughput = throughput.scale(1.0 / rr);
        }
        let off = if is_trans { hit.geo_normal.neg() } else { hit.geo_normal };
        ray = Ray::new(hit.point.add(off.scale(1e-3)), next_dir);
        // A lamp behind clear glass has shone through it already.
        if is_trans && mat.transmission >= CLEAR { (glossy, sampled_diffuse) = asked; } else { from = ray; }
    }
    if radiance.is_finite() { radiance } else { Vec3::default() }
}

fn trace_cpu_eevee(scene: &SceneData, p: &GpuRenderParams, primary: Ray, rng: &mut u64) -> Vec3 {
    let Some(mut hit) = scene.hit(&primary) else {
        return sample_env(primary.dir, p, true);
    };
    let mat = &scene.surface(&mut hit);
    let albedo = surface_albedo(mat, hit.point);
    let v = primary.dir.neg();
    let orig = hit.point.add(hit.geo_normal.scale(1e-3));
    let mut color = Vec3::new(mat.emit_r, mat.emit_g, mat.emit_b)
        .add(direct_lighting(scene, p, &Surface { hit: &hit, mat, albedo, v }, None, rng));

    let basis = Onb::from_normal(hit.normal);
    let mut ao_open = 0.0f32;
    for _ in 0..4 {
        let d = basis.to_world(sample_cosine_hemi(rng)).norm();
        if !scene.world.blocked(&Ray::new(orig, d), 1e-3, p.ao_radius) {
            ao_open += 0.25;
        }
    }
    let ao = 0.22 + 0.78 * ao_open;
    color = color.add(
        albedo.mul(sample_env(hit.normal, p, false))
            .scale((1.0 - mat.metallic) * (1.0 - mat.transmission) * ao * 0.55),
    );

    let refl_str = mat.metallic.max((mat.clearcoat * 0.6).max((1.0 - mat.roughness) * 0.35));
    if refl_str > 0.08 {
        let rdir = primary.dir.reflect(hit.normal).norm();
        let rray = Ray::new(orig, rdir);
        let rcol = if let Some(mut rh) = scene.hit(&rray) {
            let rm = &scene.surface(&mut rh);
            let ra = surface_albedo(rm, rh.point);
            Vec3::new(rm.emit_r, rm.emit_g, rm.emit_b)
                .add(direct_lighting(scene, p, &Surface { hit: &rh, mat: rm, albedo: ra, v: rray.dir.neg() }, None, rng))
                .add(ra.mul(sample_env(rh.normal, p, false)).scale(0.35))
        } else {
            sample_env(rdir, p, false)
        };
        let f0 = Vec3::splat(0.04).lerp(albedo, mat.metallic);
        color = color.add(rcol.mul(fresnel_schlick(hit.normal.dot(v).clamp(0.0, 1.0), f0)).scale(1.0 - mat.roughness * 0.7));
    }

    if mat.transmission > 0.1 {
        let eta = if hit.front_face { 1.0 / mat.ior } else { mat.ior };
        let tdir = refract_vec(primary.dir, hit.normal, eta).unwrap_or_else(|| primary.dir.reflect(hit.normal).norm());
        let tray = Ray::new(hit.point.sub(hit.geo_normal.scale(1e-3)), tdir);
        let behind = if let Some(mut th) = scene.hit(&tray) {
            let tm = &scene.surface(&mut th);
            let ta = surface_albedo(tm, th.point);
            Vec3::new(tm.emit_r, tm.emit_g, tm.emit_b)
                .add(direct_lighting(scene, p, &Surface { hit: &th, mat: tm, albedo: ta, v: tray.dir.neg() }, None, rng))
                .add(ta.mul(sample_env(th.normal, p, false)).scale(0.45))
        } else {
            sample_env(tdir, p, false)
        };
        color = color.add(behind.mul(albedo).scale(mat.transmission));
    }
    if color.is_finite() { color } else { Vec3::default() }
}

/// The ray through a place on the picture, in pixels from its top left corner.
fn camera_ray(p: &GpuRenderParams, x: f32, y: f32) -> Ray {
    let sx = (2.0 * x / p.width as f32 - 1.0) * p.half_w;
    let sy = (1.0 - 2.0 * y / p.height as f32) * p.half_h;
    let right = Vec3::new(p.right_x, p.right_y, p.right_z).scale(sx);
    let up = Vec3::new(p.up_x, p.up_y, p.up_z).scale(sy);
    Ray::new(Vec3::new(p.eye_x, p.eye_y, p.eye_z), Vec3::new(p.fwd_x, p.fwd_y, p.fwd_z).add(right).add(up).norm())
}

fn pixel_seed(x: usize, y: usize) -> u64 {
    (y as u64 * 1973 + x as u64 * 9277 + 26_699).wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1)
}

/// Where in and about a pixel a sample goes: a Blackman-Harris window 1.5 pixels wide, as in Cycles. A plain square leaves
/// hard steps on every edge.
fn soft_offset(rng: &mut u64) -> f32 {
    for _ in 0..16 {
        let u = rng_next(rng);
        let c = |times: f32| (times * 2.0 * PI * u).cos();
        if rng_next(rng) < 0.35875 - 0.48829 * c(1.0) + 0.14128 * c(2.0) - 0.01168 * c(3.0) { return 0.5 + 1.5 * (u - 0.5); }
    }
    0.5
}

fn render_cpu(scene: &SceneData, p: &GpuRenderParams) -> Vec<Pixel> {
    let w = p.width as usize;
    let n = p.samples.max(1) as f32;
    (0..w * p.height as usize).into_par_iter().map(|i| {
        let (x, y) = (i % w, i / w);
        let mut rng = rng_seed(pixel_seed(x, y) ^ u64::from(p.first).wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let soft = (n > 1.0 || p.first > 0) && p.centred == 0;
        let (mut acc, mut squares) = (Vec3::default(), 0.0);
        for _ in 0..p.samples.max(1) {
            let (jx, jy) = if soft { (soft_offset(&mut rng), soft_offset(&mut rng)) } else { (0.5, 0.5) };
            let ray = camera_ray(p, x as f32 + jx, y as f32 + jy);
            let col = if p.engine == 0 { trace_cpu_cycles(scene, p, ray, &mut rng) } else { trace_cpu_eevee(scene, p, ray, &mut rng) };
            acc = acc.add(col);
            squares += brightness(col).powi(2);
        }
        let c = acc.scale(p.exposure / n);
        // The variance of the mean, from how much the samples differ.
        let grain = (squares * p.exposure * p.exposure / n - brightness(c).powi(2)).max(0.0) / (n - 1.0).max(1.0);
        [c.x, c.y, c.z, grain]
    }).collect()
}

fn brightness(c: Vec3) -> f32 { c.dot(Vec3::new(0.2126, 0.7152, 0.0722)) }

/// Linear light to sRGB8, for the rows from `first` on.
fn develop(p: &GpuRenderParams, first: usize, pixels: &[Pixel]) -> Vec<u8> {
    let w = p.width as usize;
    let mut rgb = vec![0; pixels.len() * 3];
    rgb.par_chunks_exact_mut(3).zip(pixels).enumerate().for_each(|(i, (out, c))| {
        // Stochastic rounding, fixed in screen space and shared across RGB.
        let threshold = ((rng_seed(pixel_seed(i % w, first + i / w)) >> 48) as f32 + 0.5) / 65536.0;
        for (o, v) in out.iter_mut().zip(c) { *o = to_srgb_u8(*v, threshold); }
    });
    rgb
}

// ---------------- Resident Scene Session Cache ----------------

pub struct SceneData {
    world: World,
    /// One for each part, in the same order.
    pub mats: Vec<GpuMaterial>,
    /// Every pattern's steps, one after another.
    steps: Vec<f32>,
    pub lights: Vec<GpuLight>,
    faces: Vec<GpuEmitterFace>,
    pub subject_bounds: Aabb,
    gpu: OnceLock<Option<ResidentGpuScene>>,
}

impl SceneData {
    /// The first surface a ray meets.
    #[inline(always)]
    fn hit(&self, ray: &Ray) -> Option<Hit> { self.world.hit(ray, 1e-3, 1e18) }

    fn triangles(&self) -> usize { self.world.parts.iter().map(|p| p.shape.tris.len()).sum() }

    /// A still being looked at must not hold graphics memory.
    fn without_gpu(mut self) -> Self {
        self.gpu = OnceLock::new();
        self
    }

    fn gpu_for(&self, device: &str) -> Result<Option<&ResidentGpuScene>, String> {
        if device == "cpu" {
            return Ok(None);
        }
        // A live session can switch from CPU to GPU after upload.
        let resident = self.gpu.get_or_init(|| {
            ResidentGpuScene::upload(self)
        });
        if resident.is_none() && device == "gpu" {
            return Err("CUDA is unavailable or the scene could not fit in GPU memory. Choose Auto or CPU.".into());
        }
        Ok(resident.as_ref())
    }
}

struct SessionStore {
    id: String,
    scene: Arc<SceneData>,
    live: Arc<Mutex<live::Live>>,
}

static ACTIVE_SESSION: LazyLock<Mutex<Option<SessionStore>>> = LazyLock::new(|| Mutex::new(None));

/// A traced picture that Denoise can still change. Only the last one is kept.
struct Still {
    width: u32,
    height: u32,
    raw: Vec<u8>,
    /// What the filter needs, until it has run once: after that the slider only mixes finished pictures.
    traced: Mutex<Option<Traced>>,
    clean: OnceLock<Clean>,
}

struct Traced {
    scene: SceneData,
    params: GpuRenderParams,
    pixels: Vec<Pixel>,
}

impl Still {
    fn new(scene: SceneData, params: GpuRenderParams, pixels: Vec<Pixel>) -> Self {
        let raw = develop(&params, 0, &pixels);
        let traced = Mutex::new(Some(Traced { scene: scene.without_gpu(), params, pixels }));
        Self { width: params.width, height: params.height, raw, traced, clean: OnceLock::new() }
    }

    fn at(&self, strength: u8) -> Cow<'_, [u8]> {
        if strength == 0 { return Cow::Borrowed(&self.raw); }
        let clean = self.clean.get_or_init(|| {
            let traced = self.traced.lock().unwrap_or_else(|e| e.into_inner()).take().expect("the filter runs once");
            clean(&traced.scene, &traced.params, &traced.pixels)
        });
        Cow::Owned(clean.at(&self.raw, strength))
    }

    fn png(&self, strength: u8) -> Result<String, String> {
        let png = encode_png_fast(self.width, self.height, &self.at(strength))?;
        Ok(base64::engine::general_purpose::STANDARD.encode(png))
    }
}

struct StillSlot {
    serial: u64,
    image: Option<Arc<Still>>,
}

impl StillSlot {
    fn id(&self) -> String { format!("d{}", self.serial) }

    fn retain(&mut self, serial: u64, image: Still) -> Option<String> {
        // A slower, older request must never evict a newer result or
        // repopulate the slot after that result has been closed.
        if serial <= self.serial {
            return None;
        }
        self.serial = serial;
        self.image = Some(Arc::new(image));
        Some(self.id())
    }
}

static LAST_STILL: Mutex<StillSlot> = Mutex::new(StillSlot { serial: 0, image: None });

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartInput {
    #[serde(default)]
    stl_b64: String,
    /// The name of a shape sent with this request or an earlier one, in place of an STL.
    shape: Option<String>,
    /// The base colour, `#rrggbb`.
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub glow: f32,
    #[serde(default)]
    look: Look,
    /// From the millimetres of its mesh to where it stands, three rows of four. Without one the mesh stands there already.
    pose: Option<[f64; 12]>,
}

/// A part's surface (`Surface` in `src/looks.ts`), and its pattern when it has one. As it stands, printed plastic.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Look {
    roughness: f32,
    metal: f32,
    coat: f32,
    coat_roughness: f32,
    clear: f32,
    ior: f32,
    code: Vec<f32>,
    /// How far apart a bump is read, mm.
    reach: f32,
    /// From the millimetres of its mesh into those its pattern is drawn in, three rows of four.
    frame: Way,
    /// The part's own colour, which a pattern may use.
    own: String,
}

impl Default for Look {
    fn default() -> Self {
        let frame = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        Self { roughness: 0.34, metal: 0.0, coat: 0.25, coat_roughness: 0.18, clear: 0.0, ior: 1.46, code: Vec::new(), reach: 0.0, frame, own: String::new() }
    }
}

impl Look {
    fn material(&self, color: &str, steps: &mut Vec<f32>) -> Result<GpuMaterial, String> {
        if let Some(wrong) = pattern::refusal(&self.code) { return Err(wrong.into()); }
        let base = parse_hex_color(color).unwrap_or(Vec3::new(0.11, 0.48, 0.14));
        let own = parse_hex_color(&self.own).unwrap_or(base);
        let first_step = (steps.len() / pattern::STEP) as u32;
        steps.extend(&self.code);
        Ok(GpuMaterial {
            base_r: base.x, base_g: base.y, base_b: base.z,
            metallic: self.metal.clamp(0.0, 1.0), roughness: self.roughness.clamp(0.02, 1.0), ior: self.ior.clamp(1.0, 3.0), transmission: self.clear.clamp(0.0, 1.0),
            clearcoat: self.coat.clamp(0.0, 1.0), clearcoat_roughness: self.coat_roughness.clamp(0.02, 1.0),
            first_step, steps: (self.code.len() / pattern::STEP) as u32, reach: self.reach.clamp(0.0, 1.0),
            own_r: own.x, own_g: own.y, own_b: own.z, frame: self.frame,
            ..GpuMaterial::default()
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadSceneRequest {
    pub parts: Vec<PartInput>,
    /// The shapes that come with this request, in the order their numbers follow each other.
    #[serde(default)]
    shapes: Vec<NewShape>,
    /// The scene that this one goes on from, under the same name.
    scene_id: Option<String>,
    #[serde(default = "def_device")]
    pub device: String,
    #[serde(default = "def_floor")]
    pub floor: String,
    #[serde(default = "def_crease")]
    pub crease: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRequest {
    pub scene_id: String,
    #[serde(default = "def_engine")]
    pub engine: String,
    #[serde(default = "def_device")]
    pub device: String,
    #[serde(default = "def_w")]
    pub width: u32,
    #[serde(default = "def_h")]
    pub height: u32,
    #[serde(default = "def_samples")]
    pub samples: u32,
    #[serde(default = "def_bounces")]
    pub bounces: u32,
    #[serde(default = "def_cam")]
    pub camera: String,
    #[serde(default)]
    pub eye: Option<[f32; 3]>,
    #[serde(default)]
    pub target: Option<[f32; 3]>,
    #[serde(default)]
    pub up: Option<[f32; 3]>,
    #[serde(default = "def_fov")]
    pub fov: f32,
    #[serde(default)]
    pub aperture: f32,
    #[serde(default = "def_exp")]
    pub exposure: f32,
    #[serde(default = "def_env")]
    pub env_strength: f32,
    /// A frame of Live, which goes on from the last; without it the picture stands alone.
    live: Option<live::Pass>,
    #[serde(flatten)]
    finish: Finish,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneShotRequest {
    pub parts: Vec<PartInput>,
    /// The shapes that come with this request, in the order their numbers follow each other.
    #[serde(default)]
    shapes: Vec<NewShape>,
    /// Another picture of these parts comes next: they stay on the card until then.
    #[serde(default)]
    more: bool,
    #[serde(default = "def_engine")]
    pub engine: String,
    #[serde(default = "def_device")]
    pub device: String,
    #[serde(default = "def_w")]
    pub width: u32,
    #[serde(default = "def_h")]
    pub height: u32,
    #[serde(default = "def_samples")]
    pub samples: u32,
    #[serde(default = "def_bounces")]
    pub bounces: u32,
    #[serde(default = "def_floor")]
    pub floor: String,
    #[serde(default = "def_cam")]
    pub camera: String,
    #[serde(default)]
    pub eye: Option<[f32; 3]>,
    #[serde(default)]
    pub target: Option<[f32; 3]>,
    #[serde(default)]
    pub up: Option<[f32; 3]>,
    #[serde(default = "def_fov")]
    pub fov: f32,
    #[serde(default)]
    pub aperture: f32,
    #[serde(default = "def_exp")]
    pub exposure: f32,
    #[serde(default = "def_env")]
    pub env_strength: f32,
    #[serde(default = "def_crease")]
    pub crease: f32,
    #[serde(flatten)]
    finish: Finish,
    fit: Option<Fit>,
    #[serde(default)]
    return_rgb: bool,
    #[serde(default)]
    retain_for_denoise: bool,
}

#[derive(Deserialize)]
struct Fit {
    min: [f32; 3],
    max: [f32; 3],
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Lighting {
    #[default]
    Day,
    Evening,
    Night,
    /// No studio lights and no sky: only what glows.
    Lamps,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Finish {
    lighting: Lighting,
    backdrop: Option<String>,
    #[serde(deserialize_with = "denoise_strength")]
    denoise: u8,
}

fn denoise_strength<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u8, D::Error> {
    match Value::deserialize(deserializer)? {
        Value::Bool(enabled) => Ok(if enabled { 50 } else { 0 }),
        value => match value.as_u64() {
            Some(strength @ 0..=100) => Ok(strength as u8),
            _ => Err(serde::de::Error::custom("denoise must be a boolean or an integer from 0 to 100")),
        },
    }
}

impl Finish {
    fn apply(&self, p: &mut GpuRenderParams) -> Result<(), String> {
        p.light_tint = match self.lighting {
            Lighting::Day => [1.0; 3],
            Lighting::Evening => [0.62, 0.30, 0.16],
            Lighting::Night => [0.035, 0.06, 0.14],
            Lighting::Lamps => [0.0; 3],
        };
        if let Some(hex) = &self.backdrop {
            let c = parse_hex_color(hex).ok_or("Backdrop must be a colour like #224466.")?;
            // Invert the filmic curve so the requested swatch survives exposure
            // while antialiased boundary pixels still blend in scene-linear space.
            p.backdrop = [c.x, c.y, c.z].map(|v| {
                let a = 2.51 - 2.43 * v;
                let b = 0.59 * v - 0.03;
                (b + (b * b + 4.0 * a * 0.14 * v).sqrt()) / (2.0 * a * p.exposure)
            });
        }
        Ok(())
    }
}

fn def_floor() -> String { "bed".to_string() }
fn def_crease() -> f32 { 38.0 }
fn def_engine() -> String { "cycles".to_string() }
fn def_device() -> String { "auto".to_string() }
fn def_w() -> u32 { 960 }
fn def_h() -> u32 { 720 }
fn def_samples() -> u32 { 32 }
fn def_bounces() -> u32 { 6 }
fn def_cam() -> String { "iso".to_string() }
fn def_fov() -> f32 { 36.0 }
fn def_exp() -> f32 { 1.05 }
fn def_env() -> f32 { 0.76 }

const STUDIO_LIGHTS: usize = 3;

/// A lamp of the scene for every part that glows, by its triangles as they stand there.
fn add_mesh_lights(lights: &mut Vec<GpuLight>, parts: &[Placed], mats: &[GpuMaterial], steps: &[f32]) -> Vec<GpuEmitterFace> {
    let mut faces = Vec::new();
    for (part, (placed, m)) in parts.iter().zip(mats).enumerate() {
        let glows = if m.steps > 0 { m.glow } else { m.emit_r.max(m.emit_g).max(m.emit_b) };
        if glows <= 0.0 { continue; }
        let mut area = 0.0;
        let first = faces.len() as u32;
        // How bright a patterned one is as a whole, from up to 512 of its faces: how often it is sampled goes by that.
        let (mut mean, mut weight, every) = (Vec3::default(), 0.0, placed.shape.tris.len().div_ceil(512));
        for (i, t) in placed.shape.tris.iter().enumerate() {
            let [a, b, c] = t.corners().map(|p| placed.at(p));
            let own = b.sub(a).cross(c.sub(a)).len() * 0.5;
            area += own;
            if m.steps > 0 && i.is_multiple_of(every) {
                mean = mean.add(pattern::light(m, steps, a.add(b).add(c).scale(1.0 / 3.0)).scale(own));
                weight += own;
            }
            faces.push(GpuEmitterFace { triangle: i as u32, cumulative_area: area });
        }
        if area > 0.0 {
            let c = placed.bounds.center();
            // A dark one with a few bright spots is still looked at now and then.
            let light = if m.steps > 0 { mean.scale(1.0 / f32::max(weight, 1e-12)).max_elem(Vec3::splat(0.02 * m.glow)) } else { Vec3::new(m.emit_r, m.emit_g, m.emit_b) };
            lights.push(GpuLight {
                px: c.x, py: c.y, pz: c.z, cr: light.x, cg: light.y, cb: light.z,
                intensity: area, radius: (area / (4.0 * PI)).sqrt(),
                first, count: faces.len() as u32 - first, part: part as u32,
            });
        }
    }
    faces
}

fn default_lights(bounds: Aabb) -> Vec<GpuLight> {
    let c = bounds.center();
    let r = (bounds.extent().len() * 0.5).max(10.0);
    let d = r * 3.2;
    let p = d * d;
    vec![
        GpuLight { px: c.x + d * 0.72, py: c.y - d * 0.65, pz: c.z + d * 0.92, cr: 1.0, cg: 0.95, cb: 0.88, intensity: p * 2.6, radius: r * 0.45, first: 0, count: 0, part: 0 },
        GpuLight { px: c.x - d * 0.95, py: c.y - d * 0.45, pz: c.z + d * 0.52, cr: 0.76, cg: 0.88, cb: 1.0, intensity: p * 1.15, radius: r * 0.70, first: 0, count: 0, part: 0 },
        GpuLight { px: c.x - d * 0.35, py: c.y + d * 0.95, pz: c.z + d * 0.78, cr: 0.95, cg: 0.98, cb: 1.0, intensity: p * 1.65, radius: r * 0.35, first: 0, count: 0, part: 0 },
    ]
}

/// The scene of the parts, whose shapes come in the same order.
fn build_scene_data(parts: &[PartInput], shapes: Vec<Arc<Shape>>, floor: &str, fit: Option<Fit>) -> Result<SceneData, String> {
    // A film may hide every part for a frame. Its fixed bounds still place the camera and floor.
    if parts.is_empty() && fit.is_none() {
        return Err("No parts on the plate to render.".to_string());
    }
    let mut mats = Vec::with_capacity(parts.len() + 1);
    let mut steps = Vec::new();
    for p in parts {
        let mut m = p.look.material(&p.color, &mut steps)?;
        let glow = p.glow.clamp(0.0, 10_000.0);
        m.glow = glow;
        m.emit_r = m.base_r * glow;
        m.emit_g = m.base_g * glow;
        m.emit_b = m.base_b * glow;
        mats.push(m);
    }

    let mut placed = parts.par_iter().zip(shapes).map(|(p, shape)| Placed::new(shape, p.pose.as_ref(), false)).collect::<Result<Vec<Placed>, String>>()?;
    for ((m, at), p) in mats.iter_mut().zip(&placed).zip(parts) { m.frame = at.pattern_frame(&p.look.frame, p.pose.as_ref()); }

    let mut subject_bounds = placed.iter().fold(Aabb::empty(), |all, p| all.grow_box(p.bounds));
    if !parts.is_empty() && placed.iter().all(|p| p.shape.tris.is_empty()) {
        return Err("Scene contained zero valid triangles.".to_string());
    }

    if let Some(Fit { min: [x, y, z], max: [u, v, w] }) = fit {
        let bounds = Aabb { lo: Vec3::new(x, y, z), hi: Vec3::new(u, v, w) };
        if !bounds.center().is_finite() || !bounds.extent().len_sq().is_finite() || x > u || y > v || z > w {
            return Err("Invalid frame bounds.".into());
        }
        subject_bounds = bounds;
    }
    if floor == "bed" || floor == "studio" {
        mats.push(if floor == "bed" { print_bed_mat() } else { studio_floor_mat() });
        let c = subject_bounds.center();
        let half = (subject_bounds.extent().len() * if floor == "bed" { 4.0 } else { 6.0 }).max(125.0);
        let z = subject_bounds.lo.z - 0.02;
        let p0 = Vec3::new(c.x - half, c.y - half, z);
        let p1 = Vec3::new(c.x + half, c.y - half, z);
        let p2 = Vec3::new(c.x + half, c.y + half, z);
        let p3 = Vec3::new(c.x - half, c.y + half, z);
        let tris = [make_tri(p0, p1, p2), make_tri(p0, p2, p3)].into_iter().flatten().collect();
        placed.push(Placed::new(Arc::new(Shape::new(tris)), None, true)?);
    }

    let mut lights = default_lights(subject_bounds);
    let faces = add_mesh_lights(&mut lights, &placed, &mats, &steps);
    Ok(SceneData { world: World::new(placed), mats, steps, lights, faces, subject_bounds, gpu: OnceLock::new() })
}

#[allow(clippy::too_many_arguments)]
fn build_camera_params(
    scene: &SceneData,
    width: u32,
    height: u32,
    samples: u32,
    bounces: u32,
    engine: &str,
    camera: &str,
    eye_opt: Option<[f32; 3]>,
    target_opt: Option<[f32; 3]>,
    up_opt: Option<[f32; 3]>,
    fov: f32,
    aperture: f32,
    exposure: f32,
    env_strength: f32,
) -> GpuRenderParams {
    let aspect = width as f32 / height.max(1) as f32;
    let (eye, target, world_up) = if let (Some(e), Some(t)) = (eye_opt, target_opt) {
        let [x, y, z] = up_opt.unwrap_or([0.0, 0.0, 1.0]);
        (Vec3::new(e[0], e[1], e[2]), Vec3::new(t[0], t[1], t[2]), Vec3::new(x, y, z))
    } else {
        let center = scene.subject_bounds.center();
        let radius = (scene.subject_bounds.extent().len() * 0.5).max(1.0);
        // The narrower side sets the framing distance for preset views.
        let half_angle = fov * PI / 360.0;
        let limiting_angle = if aspect < 1.0 { (half_angle.tan() * aspect).atan() } else { half_angle };
        let fit = (radius / limiting_angle.sin()) * 1.18;
        let dir = match camera {
            "front" => Vec3::new(0.0, -1.0, 0.14).norm(),
            "back" => Vec3::new(0.0, 1.0, 0.14).norm(),
            "left" => Vec3::new(-1.0, 0.0, 0.14).norm(),
            "right" => Vec3::new(1.0, 0.0, 0.14).norm(),
            "top" => Vec3::new(0.0, -0.02, 1.0).norm(),
            "bottom" => Vec3::new(0.0, 0.02, -1.0).norm(),
            _ => Vec3::new(0.76, -0.82, 0.52).norm(),
        };
        let up = if camera == "top" || camera == "bottom" { Vec3::new(0.0, 1.0, 0.0) } else { Vec3::new(0.0, 0.0, 1.0) };
        (center.add(dir.scale(fit)), center, up)
    };

    let to_t = target.sub(eye);
    let focus_dist = to_t.len().max(1e-3);
    let fwd = to_t.norm();
    // Keep Pose's roll near the poles. Only a parallel up vector needs a fallback.
    let mut right = fwd.cross(world_up);
    if right.len_sq() <= 1e-16 {
        let fallback = if fwd.z.abs() > 0.9 { Vec3::new(0.0, 1.0, 0.0) } else { Vec3::new(0.0, 0.0, 1.0) };
        right = fwd.cross(fallback);
    }
    let right = right.norm();
    let up = right.cross(fwd).norm();
    let half_h = (fov * PI / 360.0).tan();
    let half_w = half_h * aspect;

    GpuRenderParams {
        width,
        height,
        samples: samples.clamp(1, 1024),
        max_bounces: bounces.clamp(1, 16),
        engine: if engine == "eevee" { 1 } else { 0 },
        exposure: exposure.clamp(0.1, 64.0),
        env_strength: env_strength.clamp(0.0, 4.0),
        ao_radius: (scene.subject_bounds.extent().len() * 0.22).max(4.0),
        eye_x: eye.x, eye_y: eye.y, eye_z: eye.z,
        right_x: right.x, right_y: right.y, right_z: right.z,
        up_x: up.x, up_y: up.y, up_z: up.z,
        fwd_x: fwd.x, fwd_y: fwd.y, fwd_z: fwd.z,
        half_w,
        half_h,
        lens_radius: aperture * 0.5,
        focus_dist,
        light_tint: [1.0; 3],
        backdrop: [-1.0; 3],
        first: 0,
        centred: 0,
        clamp_bounced: 0.0,
        blur_glossy: 0.0,
    }
}

fn render_pixels(scene: &SceneData, params: &GpuRenderParams, device: &str) -> Result<(Vec<Pixel>, &'static str), String> {
    if let Some(gpu) = scene.gpu_for(device)? {
        if let Some(pixels) = gpu.render_linear(params) { return Ok((pixels, "cuda-gpu")); }
        if device == "gpu" { return Err(GPU_FAILED.into()); }
    }
    Ok((render_cpu(scene, params), "rust-cpu"))
}

/// A frame nobody denoises: the card hands over finished pixels.
fn render_rgb(scene: &SceneData, params: &GpuRenderParams, device: &str) -> Result<(Vec<u8>, &'static str), String> {
    if let Some(gpu) = scene.gpu_for(device)? {
        let mut rgb = vec![0u8; params.width as usize * params.height as usize * 3];
        if gpu.render(params, &mut rgb) { return Ok((rgb, "cuda-gpu")); }
        if device == "gpu" { return Err(GPU_FAILED.into()); }
    }
    Ok((develop(params, 0, &render_cpu(scene, params)), "rust-cpu"))
}

const GPU_FAILED: &str = "CUDA rendering failed. Choose Auto or CPU.";

pub fn encode_png_fast(width: u32, height: u32, rgb: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(rgb.len() / 2 + 1024);
    let mut enc = png::Encoder::new(&mut out, width, height);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    let mut writer = enc.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(rgb).map_err(|e| e.to_string())?;
    drop(writer);
    Ok(out)
}

pub fn rgb_to_rgba(rgb: &[u8]) -> Vec<u8> {
    let pixels = rgb.len() / 3;
    let mut rgba = Vec::with_capacity(pixels * 4);
    for px in rgb.chunks_exact(3) {
        rgba.push(px[0]);
        rgba.push(px[1]);
        rgba.push(px[2]);
        rgba.push(255);
    }
    rgba
}

// ---------------- Public JSON / Binary APIs ----------------

pub fn info_json() -> Value {
    let cuda = cuda::cuda_available();
    json!({
        "available": true,
        "backend": "rust",
        "cudaDll": cuda,
        "optix": cuda && cuda::optix_available(),
        "realtime": true,
    })
}

/// A request with its shapes: how long its JSON is (four bytes, the lowest first), the JSON, and the numbers.
pub fn with_shapes(request: &[u8]) -> Result<(&str, &[u8]), String> {
    request.split_first_chunk().and_then(|(length, rest)| rest.split_at_checked(u32::from_le_bytes(*length) as usize))
        .and_then(|(json, meshes)| Some((std::str::from_utf8(json).ok()?, meshes))).ok_or_else(|| "The request is cut short.".into())
}

/// The scene of Live RT. One that names the scene before keeps its name and its picture, so a part that moves costs no more
/// than a frame. Where a part names a shape that is not here, the reply is only `missing`.
pub fn upload_scene_json(payload: &str, meshes: &[u8]) -> Result<String, String> {
    let req: UploadSceneRequest =
        serde_json::from_str(payload).map_err(|e| format!("Invalid scene upload request: {e}"))?;
    let started = Instant::now();
    let shapes = match Shapes::find(&req.parts, req.crease, &req.shapes, meshes)? {
        Ok(shapes) => shapes,
        Err(missing) => return Ok(missed(&missing)),
    };
    let scene = build_scene_data(&req.parts, shapes, &req.floor, None)?;
    let tri_count = scene.triangles();
    let gpu = scene.gpu_for(&req.device)?;
    let has_gpu = gpu.is_some();

    static SEQ: AtomicU64 = AtomicU64::new(1);
    let mut guard = ACTIVE_SESSION.lock().map_err(|e| e.to_string())?;
    let (id, live) = match guard.take().filter(|before| Some(&before.id) == req.scene_id.as_ref()) {
        Some(before) => {
            before.live.lock().unwrap_or_else(|e| e.into_inner()).start_over();
            if let (Some(gpu), Some(Some(held))) = (gpu, before.scene.gpu.get()) { gpu.go_on(held); }
            (before.id, before.live)
        }
        None => (format!("s{}", SEQ.fetch_add(1, Ordering::Relaxed)), Arc::default()),
    };
    *guard = Some(SessionStore { id: id.clone(), scene: Arc::new(scene), live });

    Ok(json!({
        "ok": true,
        "sceneId": id,
        "triCount": tri_count,
        "partCount": req.parts.len(),
        "buildMs": started.elapsed().as_millis() as u64,
        "cudaGpu": has_gpu,
    })
    .to_string())
}

fn missed(shapes: &[String]) -> String { json!({ "ok": false, "missing": shapes }).to_string() }

/// A late release from a previous viewport must not evict its replacement. With the last picture the shapes go too.
pub fn release_scene_json(payload: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ReleaseRequest {
        scene_id: String,
    }
    let req: ReleaseRequest =
        serde_json::from_str(payload).map_err(|e| format!("Invalid scene release request: {e}"))?;
    if req.scene_id.starts_with('d') {
        let mut slot = LAST_STILL.lock().map_err(|e| e.to_string())?;
        if slot.id() == req.scene_id {
            slot.image = None;
        }
    } else {
        let mut guard = ACTIVE_SESSION.lock().map_err(|e| e.to_string())?;
        if guard.as_ref().is_some_and(|s| s.id == req.scene_id) {
            *guard = None;
        }
    }
    if ACTIVE_SESSION.lock().map_err(|e| e.to_string())?.is_none() && LAST_STILL.lock().map_err(|e| e.to_string())?.image.is_none() {
        *SHAPES.lock().unwrap_or_else(|e| e.into_inner()) = Shapes::default();
    }
    Ok(json!({ "ok": true }).to_string())
}

pub struct RenderedFrame {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub elapsed_ms: u64,
    pub device: &'static str,
    /// How many samples a pixel the picture holds, and what cleaned it: `lime`, `optix` or `none`.
    pub samples: u32,
    pub denoiser: &'static str,
}

pub fn render_session_rgba(payload: &str) -> Result<RenderedFrame, String> {
    let req: FrameRequest =
        serde_json::from_str(payload).map_err(|e| format!("Invalid frame request: {e}"))?;
    let (scene, live) = {
        let guard = ACTIVE_SESSION.lock().map_err(|e| e.to_string())?;
        match guard.as_ref() {
            Some(s) if s.id == req.scene_id => (Arc::clone(&s.scene), Arc::clone(&s.live)),
            _ => return Err("Scene session expired or not found. Re-upload scene.".to_string()),
        }
    };
    let w = req.width.clamp(64, 3840);
    let h = req.height.clamp(64, 3840);
    let started = Instant::now();
    let mut params = build_camera_params(
        &scene, w, h, req.samples, req.bounces, &req.engine,
        &req.camera, req.eye, req.target, req.up, req.fov, req.aperture, req.exposure, req.env_strength,
    );
    req.finish.apply(&mut params)?;
    if let Some(pass) = &req.live {
        let mut live = live.lock().unwrap_or_else(|e| e.into_inner());
        return live.frame(&scene, params, &req.device, req.finish.denoise, pass, started);
    }
    let (rgb, device) = if req.finish.denoise == 0 {
        render_rgb(&scene, &params, &req.device)?
    } else {
        let (pixels, device) = render_pixels(&scene, &params, &req.device)?;
        (clean(&scene, &params, &pixels).at(&develop(&params, 0, &pixels), req.finish.denoise), device)
    };
    let rgba = rgb_to_rgba(&rgb);
    Ok(RenderedFrame {
        rgba,
        width: w,
        height: h,
        elapsed_ms: started.elapsed().as_millis() as u64,
        device,
        samples: params.samples,
        denoiser: if req.finish.denoise == 0 { "none" } else { "lime" },
    })
}

/// One picture. `meshes` holds the corners of the shapes that come with the request, nine 32-bit floats a triangle. Where a
/// part names a shape that is not here, the reply is only `missing`, and nothing is drawn.
pub fn render_oneshot_json(payload: &str, meshes: &[u8]) -> Result<String, String> {
    static NEXT_STILL: AtomicU64 = AtomicU64::new(1);
    let serial = NEXT_STILL.fetch_add(1, Ordering::Relaxed);
    let req: OneShotRequest =
        serde_json::from_str(payload).map_err(|e| format!("Invalid render request: {e}"))?;
    let started = Instant::now();
    let shapes = match Shapes::find(&req.parts, req.crease, &req.shapes, meshes)? {
        Ok(shapes) => shapes,
        Err(missing) => return Ok(missed(&missing)),
    };
    let scene = build_scene_data(&req.parts, shapes, &req.floor, req.fit)?;
    let w = req.width.clamp(64, 3840);
    let h = req.height.clamp(64, 3840);
    let mut params = build_camera_params(
        &scene, w, h, req.samples, req.bounces, &req.engine,
        &req.camera, req.eye, req.target, req.up, req.fov, req.aperture, req.exposure, req.env_strength,
    );
    req.finish.apply(&mut params)?;
    let (pixels, device) = render_pixels(&scene, &params, &req.device)?;
    SHAPES.lock().unwrap_or_else(|e| e.into_inner()).on_card = scene.gpu.get().and_then(Option::as_ref).filter(|_| req.more).map_or_else(Vec::new, ResidentGpuScene::shapes);
    let still = Still::new(scene, params, pixels);
    let (field, encoded) = if req.return_rgb {
        ("rgbB64", base64::engine::general_purpose::STANDARD.encode(still.at(req.finish.denoise)))
    } else {
        ("pngB64", still.png(req.finish.denoise)?)
    };
    let mut reply = json!({
        "ok": true,
        "width": w,
        "height": h,
        "elapsedMs": started.elapsed().as_millis() as u64,
        "engine": req.engine,
        "device": device,
        "backend": "rust",
    });
    reply[field] = Value::String(encoded);
    if req.retain_for_denoise && !req.return_rgb {
        let id = LAST_STILL.lock().map_err(|e| e.to_string())?.retain(serial, still);
        if let Some(id) = id {
            reply["denoiseId"] = Value::String(id);
        }
    }
    Ok(reply.to_string())
}

/// Adjust a retained still without tracing or applying the previous filter again.
pub fn refinish_json(payload: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RefinishRequest {
        denoise_id: String,
        #[serde(deserialize_with = "denoise_strength")]
        denoise: u8,
    }
    let req: RefinishRequest =
        serde_json::from_str(payload).map_err(|e| format!("Invalid refinish request: {e}"))?;
    let started = Instant::now();
    let image = {
        let slot = LAST_STILL.lock().map_err(|e| e.to_string())?;
        slot.image.as_ref().filter(|_| slot.id() == req.denoise_id).cloned()
            .ok_or("Original still expired or not found. Render again to adjust denoise.")?
    };
    let png = image.png(req.denoise)?;
    let mut reply = json!({
        "ok": true,
        "width": image.width,
        "height": image.height,
        "elapsedMs": started.elapsed().as_millis() as u64,
    });
    reply["pngB64"] = Value::String(png);
    Ok(reply.to_string())
}
