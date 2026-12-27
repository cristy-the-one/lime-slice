//! A small bilateral filter for finished frames. Both backends produce sRGB8
//! here, so one pass works without another trip to the GPU or a driver SDK.
use std::borrow::Cow;

use rayon::prelude::*;

// Spatial weights approximate a Gaussian with a radius of two pixels.
const KERNEL: [f32; 5] = [1., 4., 6., 4., 1.];

fn difference(a: &[u8], b: &[u8]) -> u8 {
    a[0].abs_diff(b[0])
        .max(a[1].abs_diff(b[1]))
        .max(a[2].abs_diff(b[2]))
}

// A bright isolated sample rejects every neighbour in a bilateral filter.
// Use the median-luminance pixel as its guide. Requiring two neighbours
// of similar colour protects narrow lines, including diagonal detail.
fn guide(src: &[u8], x: usize, y: usize, stride: usize) -> &[u8] {
    let at = y * stride + x * 3;
    let center = &src[at..at + 3];
    if y == 0 || x == 0 || (x + 1) * 3 == stride || (y + 1) * stride == src.len() {
        return center;
    }
    let mut near = 0;
    let mut samples = [(0u32, 0usize); 9];
    for (i, sample) in samples.iter_mut().enumerate() {
        let start = (y + i / 3 - 1) * stride + (x + i % 3 - 1) * 3;
        let p = &src[start..start + 3];
        if i != 4 && difference(p, center) <= 35 {
            near += 1;
            if near == 2 {
                return center;
            }
        }
        *sample = (
            54 * u32::from(p[0]) + 183 * u32::from(p[1]) + 19 * u32::from(p[2]),
            start,
        );
    }
    let median = samples.select_nth_unstable(4).1.1;
    &src[median..median + 3]
}

/// Read from the original frame for every adjustment. At zero strength the
/// PNG encoder can use the original bytes directly.
pub(crate) fn denoise_rgb(src: &[u8], width: usize, height: usize, strength: u8) -> Cow<'_, [u8]> {
    if strength == 0 || width == 0 || height == 0 {
        return Cow::Borrowed(src);
    }
    let stride = width * 3;
    debug_assert_eq!(src.len(), stride * height);
    // At 50 the original bilateral filter is unchanged. Above 50 widen
    // both the spatial kernel and its colour tolerance in a single pass.
    let blend = f32::from(strength.min(50)) / 50.;
    let extra = f32::from(strength.saturating_sub(50)) / 50.;
    let kernel = KERNEL.map(|k| k + extra * (6. - k) * 0.5);
    let tolerance = 22. * (1. + extra);
    // Weight by the largest channel difference to protect saturated edges
    // (brass on painted parts, for instance), even at equal luminance.
    let range: [f32; 256] = std::array::from_fn(|i| (-0.5 * (i as f32 / tolerance).powi(2)).exp());
    let mut rgb = src.to_vec();
    rgb.par_chunks_exact_mut(stride)
        .enumerate()
        .for_each(|(y, row)| {
            for (x, pixel) in row.chunks_exact_mut(3).enumerate() {
                let guide = guide(src, x, y, stride);
                let mut sum = [0.; 3];
                let mut total = 0.;
                let mut contrast = difference(pixel, guide);
                let left = x.saturating_sub(2);
                let right = (x + 3).min(width);
                for yy in y.saturating_sub(2)..(y + 3).min(height) {
                    let base = yy * stride;
                    let neighbors = &src[base + left * 3..base + right * 3];
                    for (i, p) in neighbors.chunks_exact(3).enumerate() {
                        let d = difference(p, guide);
                        contrast = contrast.max(d);
                        let w = kernel[yy + 2 - y] * kernel[left + i + 2 - x] * range[d as usize];
                        total += w;
                        for c in 0..3 {
                            sum[c] += w * f32::from(p[c]);
                        }
                    }
                }
                // Leave one-level dithering alone on smooth backgrounds.
                if contrast > 1 {
                    for c in 0..3 {
                        let original = f32::from(pixel[c]);
                        pixel[c] = ((1. - blend) * original + blend * (sum[c] / total)).round() as u8;
                    }
                }
            }
        });
    Cow::Owned(rgb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smooths_noise_without_erasing_fine_edges() {
        let mut pixels = Vec::new();
        for i in 0..15 * 9 {
            let v = if i % 2 == 0 { 109 } else { 91 };
            pixels.extend(if i % 15 == 7 { [230, 40, 10] } else { [v; 3] });
        }
        let pixels = denoise_rgb(&pixels, 15, 9, 50);
        for (i, p) in pixels.chunks_exact(3).enumerate() {
            if i % 15 == 7 {
                assert_eq!(p, [230, 40, 10]);
            } else {
                assert!(p[0].abs_diff(100) < 5);
                assert_eq!(p, [p[0]; 3]);
            }
        }
    }

    #[test]
    fn isolated_highlights_do_not_survive_as_bright_speckles() {
        let mut pixels = [12; 11 * 7 * 3];
        let at = (3 * 11 + 5) * 3;
        pixels[at..at + 3].copy_from_slice(&[255, 98, 36]);
        let pixels = denoise_rgb(&pixels, 11, 7, 50);
        assert!(pixels.iter().all(|&v| v < 18));
    }

    #[test]
    fn keeps_flat_backdrops_and_dither() {
        let pixels = [21, 22, 23, 21, 23, 23, 20, 22, 23];
        for strength in [1, 50, 100] {
            assert_eq!(denoise_rgb(&pixels, 1, 3, strength).as_ref(), pixels);
        }
    }

    #[test]
    fn strength_blends_then_smooths_wider_colour_variation_without_erasing_lines() {
        let mut pixels = Vec::new();
        for i in 0..15 * 9 {
            let v = if i % 2 == 0 { 125 } else { 75 };
            pixels.extend(if i % 15 == 7 { [0, 0, 255] } else { [v, v, 0] });
        }
        let sample = |strength| {
            let filtered = denoise_rgb(&pixels, 15, 9, strength);
            let line = (4 * 15 + 7) * 3;
            assert_eq!(&filtered[line..line + 3], [0, 0, 255]);
            filtered[(4 * 15 + 4) * 3]
        };
        assert_eq!(sample(0), 125);
        assert!(sample(0) > sample(25) && sample(25) > sample(50));
        assert!(sample(50) > sample(100));
    }
}
