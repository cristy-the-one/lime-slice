//! Live RT: a coarse picture at once while the camera moves, and samples that add up once it rests, as in Blender's
//! viewport. On an RTX card OptiX may clean each frame (`cuda/live_optix.cuh`); everywhere else Lime's own filter does.

use std::time::Instant;

use serde::Deserialize;

use crate::cuda::{GpuRenderParams, LiveFrame};
use crate::denoise::{clean, Pixel};
use crate::{develop, render_pixels, rgb_to_rgba, RenderedFrame, SceneData};

/// Cycles holds indirect light to 10 in its viewport and blurs what is glossy after a matt bounce.
const MOST_BOUNCED: f32 = 10.0;
const LEAST_ROUGH: f32 = 0.3;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Pass {
    /// The camera moves: one sample a pixel, and the next frame starts anew.
    #[serde(default)]
    moving: bool,
    /// Forget the samples so far.
    #[serde(default)]
    start: bool,
    /// Only add the samples: no picture comes back.
    #[serde(default)]
    quiet: bool,
    /// Ask OptiX, where there is one.
    #[serde(default)]
    optix: bool,
}

#[derive(Default)]
pub(crate) struct Live {
    /// Samples taken since the scene came: each pass draws others.
    drawn: u32,
    size: (u32, u32),
    samples: u32,
    sum: Vec<Pixel>,
}

fn brightness(c: &Pixel) -> f32 { 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }

/// The mean of two lots of samples, and how far off it may be: each pixel's fourth number is the variance of its mean.
fn join(a: &Pixel, n: f32, b: &Pixel, m: f32) -> Pixel {
    let all = n + m;
    let mean = [0, 1, 2].map(|k| (a[k] * n + b[k] * m) / all);
    let apart = brightness(a) - brightness(b);
    let spread = a[3] * n * (n - 1.0) + b[3] * m * (m - 1.0) + apart * apart * n * m / all;
    [mean[0], mean[1], mean[2], spread / (all * (all - 1.0))]
}

impl Live {
    /// The scene changed: the samples so far show another.
    pub(crate) fn start_over(&mut self) { self.samples = 0; }

    pub(crate) fn frame(&mut self, scene: &SceneData, mut params: GpuRenderParams, device: &str, denoise: u8, pass: &Pass, started: Instant) -> Result<RenderedFrame, String> {
        let size = (params.width, params.height);
        let start = pass.moving || pass.start || self.samples == 0 || self.size != size;
        params.centred = u32::from(pass.moving);
        params.clamp_bounced = MOST_BOUNCED;
        params.blur_glossy = LEAST_ROUGH;
        // Never 0, which is a still's first sample.
        self.drawn = self.drawn.wrapping_add(params.samples).max(1);
        params.first = self.drawn;
        let samples = if start { params.samples } else { self.samples + params.samples };
        let ended = |rgba, (width, height), device, denoiser| RenderedFrame { rgba, width, height, elapsed_ms: started.elapsed().as_millis() as u64, device, samples, denoiser };
        if pass.optix && denoise > 0 {
            if let Some(gpu) = scene.gpu_for(device)? {
                let blend = 1.0 - (f32::from(denoise) / 50.0).min(1.0);
                let mut frame = LiveFrame { start: start.into(), moving: pass.moving.into(), quiet: pass.quiet.into(), blend: if pass.moving { 0.0 } else { blend }, width: 0, height: 0 };
                if let Some(rgba) = gpu.render_live(&params, &mut frame) {
                    (self.samples, self.size) = (if pass.moving { 0 } else { samples }, size);
                    self.sum.clear();
                    return Ok(ended(rgba, (frame.width, frame.height), "cuda-gpu", "optix"));
                }
            }
        }
        // The samples so far may be OptiX's, on the card: then these are the first.
        let start = start || self.sum.len() != params.width as usize * params.height as usize;
        let samples = if start { params.samples } else { samples };
        let (taken, device) = render_pixels(scene, &params, device)?;
        if start {
            self.sum = taken;
        } else {
            let (n, m) = (self.samples as f32, params.samples as f32);
            for (a, b) in self.sum.iter_mut().zip(&taken) { *a = join(a, n, b, m); }
        }
        (self.samples, self.size) = (if pass.moving { 0 } else { samples }, size);
        if pass.quiet { return Ok(RenderedFrame { samples, ..ended(Vec::new(), (0, 0), device, "none") }); }
        params.samples = samples;
        let raw = develop(&params, 0, &self.sum);
        let rgb = if denoise == 0 { raw } else { clean(scene, &params, &self.sum).at(&raw, denoise) };
        Ok(RenderedFrame { samples, ..ended(rgb_to_rgba(&rgb), size, device, if denoise == 0 { "none" } else { "lime" }) })
    }
}

#[cfg(test)]
mod tests {
    use super::join;

    #[test]
    fn samples_in_two_lots_are_as_good_as_in_one() {
        let grey = |values: &[f32]| {
            let n = values.len() as f32;
            let mean = values.iter().sum::<f32>() / n;
            let spread: f32 = values.iter().map(|v| (v - mean).powi(2)).sum();
            [mean, mean, mean, if n > 1.0 { spread / (n * (n - 1.0)) } else { 0.0 }]
        };
        let all = [0.1, 0.7, 0.2, 0.9, 0.4, 0.35];
        for cut in 1..all.len() {
            let joined = join(&grey(&all[..cut]), cut as f32, &grey(&all[cut..]), (all.len() - cut) as f32);
            for (a, b) in joined.iter().zip(grey(&all)) { assert!((a - b).abs() < 1e-6, "{cut}: {joined:?}"); }
        }
    }
}
