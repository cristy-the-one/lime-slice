//! Takes the grain out of a traced picture without softening what the scene draws.
//!
//! The renderers measure how grainy each pixel is. An à-trous filter then averages only over the same part, the same
//! direction and the same plane, and no further than the grain explains. Both backends share this one pass.
use rayon::prelude::*;

use super::*;

/// A pixel in linear light, exposed, and the variance of its brightness.
pub(crate) type Pixel = [f32; 4];

/// Each pass looks twice as far as the one before.
const PASSES: usize = 5;
const KERNEL: [f32; 5] = [1. / 16., 1. / 4., 3. / 8., 1. / 4., 1. / 16.];
/// Rows filtered at a time, and how far a pixel's result can reach: it keeps a 4K picture's memory small.
const BAND: usize = 384;
const REACH: usize = 72;
/// What a pixel shows, looked up this often across an outline.
const PARTS: usize = 8;

/// A picture without its grain: `normal` keeps what the grain cannot explain, `strongest` nothing.
#[derive(PartialEq)]
pub(crate) struct Clean {
    normal: Vec<u8>,
    strongest: Vec<u8>,
}

impl Clean {
    /// 0 is the traced picture, 50 the normal one and 100 the strongest.
    pub(crate) fn at(&self, raw: &[u8], strength: u8) -> Vec<u8> {
        let (from, to, part) = if strength <= 50 { (raw, &self.normal[..], strength) } else { (&self.normal[..], &self.strongest[..], strength - 50) };
        let part = u32::from(part);
        from.par_iter().zip(to).map(|(a, b)| ((u32::from(*a) * (50 - part) + u32::from(*b) * part + 25) / 50) as u8).collect()
    }
}

/// What a pixel shows: the first surface that is not clear glass, and through which ones.
#[derive(Clone, Copy)]
struct Look {
    normal: Vec3,
    at: Vec3,
    /// 0 is the sky.
    key: u32,
    /// How wide a pixel is there.
    width: f32,
    /// The pattern's colour there: Denoise smooths the light on it, never the pattern.
    drawn: Vec3,
    /// Seen through clear glass.
    glass: bool,
}

impl Look {
    const SKY: Self = Self { normal: Vec3::new(0.0, 0.0, 0.0), at: Vec3::new(0.0, 0.0, 0.0), key: 0, width: 0.0, drawn: Vec3::new(1.0, 1.0, 1.0), glass: false };

    fn through(scene: &SceneData, p: &GpuRenderParams, x: f32, y: f32) -> Self {
        let mut ray = camera_ray(p, x, y);
        let (mut key, mut way, mut glass) = (0u32, 0.0, false);
        let mut look = Self::SKY;
        for _ in 0..6 {
            let Some(hit) = bvh_intersect(&scene.nodes, &scene.tris, &scene.mats, &ray, 1e-3, 1e18) else { return Self { key, glass, ..Self::SKY } };
            let mat = &scene.mats[hit.mat_id as usize];
            way += hit.t;
            // The bed's grid is drawn by its colour.
            let drawn = if mat.is_bed_grid == 1 { surface_albedo(mat, hit.point).x.to_bits() } else { 0 };
            key = (key ^ hit.mat_id.wrapping_add(1) ^ drawn).wrapping_mul(0x9E37_79B1).rotate_left(13);
            let width = way * 2.0 * p.half_h / p.height as f32;
            look = Self { normal: hit.normal, at: hit.point, key: key.max(1), width, drawn: scene.drawn(&hit, width), glass };
            if mat.transmission < CLEAR { break; }
            glass = true;
            look.glass = true;
            let bent = refract_vec(ray.dir, hit.normal, if hit.front_face { 1.0 / mat.ior } else { mat.ior });
            let off = if bent.is_some() { hit.geo_normal.neg() } else { hit.geo_normal };
            ray = Ray::new(hit.point.add(off.scale(1e-3)), bent.unwrap_or_else(|| ray.dir.reflect(hit.normal).norm()));
        }
        look
    }

    /// How far `other` is from being the same surface, `step` pixels away: 0 is the same, 9 next to nothing in common.
    #[inline(always)]
    fn apart(&self, other: &Self, step: f32) -> f32 {
        if self.key != other.key { return f32::INFINITY; }
        if self.width == 0.0 { return 0.0; }
        128.0 * (1.0 - self.normal.dot(other.normal)) + self.normal.dot(other.at.sub(self.at)).abs() / (self.width * step)
    }

    /// A pixel's light with the pattern taken off, and put back on.
    fn bare(&self, c: Pixel) -> Pixel {
        let off = 1.0 / super::brightness(self.drawn);
        [c[0] / self.drawn.x, c[1] / self.drawn.y, c[2] / self.drawn.z, c[3] * off * off]
    }
    fn paint(&self, c: Pixel) -> Pixel {
        let on = super::brightness(self.drawn);
        [c[0] * self.drawn.x, c[1] * self.drawn.y, c[2] * self.drawn.z, c[3] * on * on]
    }

    fn same(&self, other: &Self) -> bool { self.apart(other, 1.0) < 6.4 }
}

fn brightness(c: &Pixel) -> f32 { 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }

/// Some rows of the picture with what they show.
struct Rows<'a> {
    width: usize,
    height: usize,
    /// The first row's place in the picture.
    top: usize,
    seen: &'a [Pixel],
    looks: Vec<Look>,
    /// Pixels beside another surface, so they may show two.
    outline: Vec<bool>,
}

impl Rows<'_> {
    /// The pixels around `i` that lie in the picture, `step` apart, and how many steps away they are.
    #[inline(always)]
    fn near(&self, i: usize, reach: i32, step: i32) -> impl Iterator<Item = (usize, i32, i32)> {
        let inside = |at: usize, size: usize| -reach.min(at as i32 / step)..=reach.min((size - 1 - at) as i32 / step);
        let (row, across) = (self.width as i32 * step, inside(i % self.width, self.width));
        inside(i / self.width, self.height).flat_map(move |dy| across.clone().map(move |dx| ((i as i32 + dy * row + dx * step) as usize, dx, dy)))
    }

    fn all<T: Send>(&self, f: impl Fn(usize) -> T + Sync + Send) -> Vec<T> { (0..self.width * self.height).into_par_iter().map(f).collect() }

    /// Too few samples say nothing about the grain; the neighbours on the same surface do.
    fn guess_grain(&self, seen: &[Pixel]) -> Vec<Pixel> {
        self.all(|i| {
            let (mut n, mut sum, mut squares) = (0.0, 0.0, 0.0);
            for (q, ..) in self.near(i, 2, 1).filter(|&(q, ..)| self.looks[i].same(&self.looks[q])) {
                let l = brightness(&seen[q]);
                n += 1.0;
                sum += l;
                squares += l * l;
            }
            let [r, g, b, _] = seen[i];
            [r, g, b, (squares / n - (sum / n) * (sum / n)).max(0.0)]
        })
    }

    /// A pixel whose samples all missed the lamps measures no grain: it looks clean, and stays as a black dot if it is
    /// believed. One that is much darker than those round it on the same surface has at least their grain on average. Only
    /// a dark one: on a screw head or an engraving neighbours differ too, and that is no grain.
    fn share_grain(&self, seen: &[Pixel]) -> Vec<Pixel> {
        self.all(|i| {
            let (mut n, mut grain, mut light) = (0.0, 0.0, 0.0);
            for (q, ..) in self.near(i, 2, 1).filter(|&(q, ..)| self.looks[i].same(&self.looks[q])) {
                n += 1.0;
                grain += seen[q][3];
                light += brightness(&seen[q]);
            }
            let [r, g, b, own] = seen[i];
            [r, g, b, if brightness(&seen[i]) < 0.35 * light / n { own.max(grain / n) } else { own }]
        })
    }

    fn smooth(&self, from: &[Pixel], pass: usize) -> Vec<Pixel> {
        let step = 1 << pass;
        self.all(|i| {
            let (look, here) = (&self.looks[i], brightness(&from[i]));
            // One pixel's variance is grainy itself.
            let (mut grain, mut parts) = (0.0, 0.0);
            for (q, dx, dy) in self.near(i, 1, 1) {
                let w = [0.25, 0.125, 0.0625][(dx.abs() + dy.abs()) as usize];
                grain += w * from[q][3];
                parts += w;
            }
            let least = 1.0 / (4.0 * (grain / parts).sqrt() + 1e-4);
            let (mut sum, mut total) = ([0.0; 4], 0.0);
            self.near(i, 2, step).for_each(|(q, dx, dy)| {
                let c = &from[q];
                let apart = look.apart(&self.looks[q], step as f32) + (brightness(c) - here).abs() * least;
                let w = KERNEL[(dx + 2) as usize] * KERNEL[(dy + 2) as usize] * (-apart).exp();
                sum = [sum[0] + w * c[0], sum[1] + w * c[1], sum[2] + w * c[2], sum[3] + w * w * c[3]];
                total += w;
            });
            [sum[0] / total, sum[1] / total, sum[2] / total, sum[3] / (total * total)]
        })
    }

    /// A pixel on an outline is put together again from the surfaces it covers, each as it looks beside the outline.
    fn outlines(&self, scene: &SceneData, p: &GpuRenderParams, from: &[Pixel]) -> Vec<Pixel> {
        self.all(|i| {
            let drawn = |c: Pixel| self.looks[i].paint(c);
            if !self.outline[i] { return drawn(from[i]); }
            let (x, y) = ((i % self.width) as f32, (self.top + i / self.width) as f32);
            let mut sum = [0.0; 4];
            for part in 0..PARTS {
                let look = Look::through(scene, p, x + (part as f32 + 0.5) / PARTS as f32, y + ((part * 3 % PARTS) as f32 + 0.5) / PARTS as f32);
                let mut got = [0.0; 4];
                for reach in 1..=2 {
                    for (q, dx, dy) in self.near(i, reach, 1).filter(|&(q, ..)| !self.outline[q] && look.same(&self.looks[q])) {
                        let w = 1.0 / (dx * dx + dy * dy).max(1) as f32;
                        for (g, c) in got.iter_mut().zip(from[q]).take(3) { *g += w * c; }
                        got[3] += w;
                    }
                    if got[3] > 0.0 { break; }
                }
                if got[3] == 0.0 { return if look.glass || self.looks[i].glass { self.lonely(from, i) } else { drawn(from[i]) }; }
                for (c, s) in sum.iter_mut().enumerate().take(3) { *s += got[c] / got[3] / PARTS as f32 * look.drawn.axis(c); }
            }
            sum
        })
    }

    /// A pixel like none beside it, as on the rim of a bottle, where each one shows something else through the glass: the
    /// filter found nothing to average it with. It moves towards the middle of those round it, the darkest and the
    /// brightest left out, no further than the grain still in it explains. A thin line has been averaged along itself,
    /// has hardly any left, and stays.
    fn lonely(&self, from: &[Pixel], i: usize) -> Pixel {
        let mut round: Vec<Pixel> = self.near(i, 1, 1).map(|(q, ..)| self.looks[q].paint(from[q])).collect();
        let (own, grain) = (self.looks[i].paint(from[i]), round.iter().map(|c| c[3]).sum::<f32>() / round.len() as f32);
        round.sort_unstable_by(|a, b| brightness(a).total_cmp(&brightness(b)));
        let middle = &round[round.len() / 4..round.len() - round.len() / 4];
        let mean: Pixel = std::array::from_fn(|c| middle.iter().map(|p| p[c]).sum::<f32>() / middle.len() as f32);
        let grain = if brightness(&own) < 0.35 * brightness(&mean) { grain.max(own[3]) } else { own[3] };
        let off = (brightness(&own) - brightness(&mean)).powi(2);
        let keep = (1.0 - 2.0 * grain / off.max(1e-12)).max(0.0);
        std::array::from_fn(|c| mean[c] + (own[c] - mean[c]) * keep)
    }

    /// Bring back what differs by more than the grain can explain.
    fn unexplained(&self, smooth: &[Pixel], grains: &[f32]) -> Vec<Pixel> {
        let seen = self.seen;
        self.all(|i| {
            let (mut off, mut grain) = (0.0, 0.0);
            for (q, ..) in self.near(i, 1, 1) {
                off += (brightness(&seen[q]) - brightness(&smooth[q])).powi(2);
                grain += grains[q];
            }
            let keep = (1.0 - 2.0 * grain / off.max(1e-12)).max(0.0);
            std::array::from_fn(|c| smooth[i][c] + (seen[i][c] - smooth[i][c]) * keep)
        })
    }
}

pub(crate) fn clean(scene: &SceneData, p: &GpuRenderParams, seen: &[Pixel]) -> Clean { in_bands(scene, p, seen, BAND) }

pub(crate) fn in_bands(scene: &SceneData, p: &GpuRenderParams, seen: &[Pixel], band: usize) -> Clean {
    let (width, height) = (p.width as usize, p.height as usize);
    let mut done = Clean { normal: Vec::with_capacity(width * height * 3), strongest: Vec::with_capacity(width * height * 3) };
    for first in (0..height).step_by(band) {
        let last = (first + band).min(height);
        let (top, end) = (first.saturating_sub(REACH), (last + REACH).min(height));
        let looks: Vec<Look> = (top * width..end * width).into_par_iter()
            .map(|i| Look::through(scene, p, (i % width) as f32 + 0.5, (i / width) as f32 + 0.5)).collect();
        let mut rows = Rows { width, height: end - top, top, seen: &seen[top * width..end * width], looks, outline: Vec::new() };
        rows.outline = rows.all(|i| rows.near(i, 1, 1).any(|(q, ..)| !rows.looks[i].same(&rows.looks[q])));
        let measured = p.samples >= 4;
        let bare = rows.all(|i| rows.looks[i].bare(rows.seen[i]));
        let grainy = if measured { rows.share_grain(&bare) } else { rows.guess_grain(&bare) };
        let grains: Vec<f32> = grainy.iter().zip(&rows.looks).map(|(c, look)| look.paint(*c)[3]).collect();
        let mut smooth = rows.smooth(&grainy, 0);
        for pass in 1..PASSES { smooth = rows.smooth(&smooth, pass); }
        let strongest = rows.outlines(scene, p, &smooth);
        // A guess at the grain explains nothing.
        let normal = if measured { rows.unexplained(&strongest, &grains) } else { strongest.clone() };
        let mine = (first - top) * width..(last - top) * width;
        done.normal.extend(develop(p, first, &normal[mine.clone()]));
        done.strongest.extend(develop(p, first, &strongest[mine]));
    }
    done
}
