use super::*;
use crate::shapes::KEPT_FOR;
use crate::tree::{build_tree, subdivide, update_node_bounds};
use base64::engine::general_purpose::STANDARD;
use std::sync::RwLock;

fn triangle() -> Value {
    json!({ "mesh": "vertex -1 -1 0\nvertex 1 -1 0\nvertex -1 1 0" })
}

/// The renderer holds one scene, the shapes go with the last of its pictures, and every picture makes them older. Tests of
/// that have the renderer alone.
static TURN: RwLock<()> = RwLock::new(());

/// A part of a test holds its corners as text, "vertex x y z" a line. Here they become a shape, which has that text for its
/// name, and its numbers beside the JSON.
fn with_meshes(ask: &Value) -> (String, Vec<u8>) {
    let (mut ask, mut shapes, mut bytes) = (ask.clone(), Vec::new(), Vec::new());
    for part in ask["parts"].as_array_mut().unwrap() {
        let mesh = part.as_object_mut().unwrap().remove("mesh").unwrap();
        let numbers: Vec<f32> = mesh.as_str().unwrap().split_whitespace().filter_map(|word| word.parse().ok()).collect();
        shapes.push(json!({ "name": mesh, "floats": numbers.len() }));
        bytes.extend(numbers.iter().flat_map(|v| v.to_le_bytes()));
        part["shape"] = mesh;
    }
    ask["shapes"] = json!(shapes);
    (ask.to_string(), bytes)
}

fn render_alone(ask: &Value) -> Result<String, String> { let (json, meshes) = with_meshes(ask); render_oneshot_json(&json, &meshes) }

fn render(ask: &Value) -> Result<String, String> { let _turn = TURN.read(); render_alone(ask) }

fn scene_of(parts: &[Value], floor: &str, crease: f32, fit: Option<Fit>) -> Result<SceneData, String> {
    let _turn = TURN.read();
    let (json, meshes) = with_meshes(&json!({ "parts": parts }));
    let ask: OneShotRequest = serde_json::from_str(&json).unwrap();
    build_scene_data(&ask.parts, Shapes::find(&ask.parts, crease, &ask.shapes, &meshes)?.expect("each part has its mesh"), floor, fit)
}

fn scene() -> SceneData {
    scene_of(&[triangle()], "none", 0.0, None).unwrap()
}

#[test]
fn live_camera_preserves_roll_near_and_at_the_pole() {
    let scene = scene();
    let camera = |y, up| {
        build_camera_params(
            &scene, 64, 64, 1, 1, "eevee", "iso",
            Some([0.0, y, 1.0]), Some([0.0; 3]), up, 40.0, 0.0, 1.0, 1.0,
        )
    };
    // Both sides of the old 0.995 cutoff should still face the same way.
    for y in [0.11, 0.09, 0.00001] {
        assert!(camera(y, None).right_x < -0.999);
    }
    let rolled = camera(0.0, Some([1.0, 0.0, 0.0]));
    assert!(rolled.up_x > 0.999 && rolled.right_y < -0.999);
    let fallback = camera(0.0, None);
    assert!(fallback.up_y > 0.999 && fallback.right_x > 0.999);
}

#[test]
fn only_auto_falls_back_when_cuda_is_unavailable() {
    let scene = scene();
    assert!(scene.gpu_for("cpu").unwrap().is_none());
    assert!(scene.gpu.get().is_none(), "CPU must skip native initialization");
    // Simulate a failed upload on any test machine, including a CUDA host.
    assert!(scene.gpu.set(None).is_ok());
    assert!(scene.gpu_for("auto").unwrap().is_none());
    assert!(matches!(scene.gpu_for("gpu"), Err(e) if e.contains("CUDA")));
}

#[test]
fn release_only_drops_the_matching_scene_and_is_idempotent() {
    let _turn = TURN.write();
    let (upload, meshes) = with_meshes(&json!({ "parts": [triangle()], "device": "cpu" }));
    let create = || {
        let reply = upload_scene_json(&upload, &meshes).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["cudaGpu"], false);
        reply["sceneId"].clone()
    };
    let old = create();
    let current = create();
    release_scene_json(&json!({ "sceneId": old }).to_string()).unwrap();
    let request = json!({
        "sceneId": current, "device": "cpu", "engine": "eevee",
        "width": 64, "height": 64, "samples": 1,
        "eye": [0, 0, 4], "target": [0, 0, 0], "up": [1, 0, 0]
    }).to_string();
    let frame = render_session_rgba(&request).unwrap();
    assert_eq!(frame.device, "rust-cpu");
    assert_eq!(frame.rgba.len(), 64 * 64 * 4);
    // Live RT's refined frame is the still, with or without Denoise.
    for denoise in [0, 30, 50, 100] {
        let mut ask = json!({
            "sceneId": current, "device": "cpu", "engine": "cycles", "width": 64, "height": 64, "samples": 8,
            "eye": [0, 0, 4], "target": [0, 0, 0], "up": [1, 0, 0], "denoise": denoise
        });
        let live = render_session_rgba(&ask.to_string()).unwrap().rgba;
        ask["parts"] = json!([triangle()]);
        ask["returnRgb"] = json!(true);
        assert!(live == rgb_to_rgba(&pixels(&ask, &render_alone(&ask).unwrap())), "at {denoise}");
    }
    let release = json!({ "sceneId": current }).to_string();
    for _ in 0..2 {
        assert_eq!(release_scene_json(&release).unwrap(), r#"{"ok":true}"#);
    }
    assert!(render_session_rgba(&request).is_err());
}

#[test]
fn one_shot_respects_camera_roll_in_the_encoded_png() {
    let render = |up| {
        let payload = json!({
            "parts": [triangle()], "floor": "none", "device": "cpu",
            "width": 64, "height": 64, "samples": 1, "bounces": 1,
            "eye": [0, 0, 4], "target": [0, 0, 0], "up": up, "envStrength": 0.0
        });
        let reply = render(&payload).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["device"], "rust-cpu");
        let png = STANDARD.decode(reply["pngB64"].as_str().unwrap()).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels).unwrap();
        pixels
    };
    // The triangle occupies the lower left. Rolling 180° moves it to the upper right.
    let left = (40 * 64 + 24) * 3;
    let right = (24 * 64 + 40) * 3;
    let upright = render([0, 1, 0]);
    let inverted = render([0, -1, 0]);
    assert!(upright[left] > 0 && upright[right] == 0);
    assert!(inverted[left] == 0 && inverted[right] > 0);
}

/// Three of the surfaces in `src/looks.ts`.
fn look(name: &str) -> Value {
    match name {
        "glass" => json!({ "roughness": 0.04, "metal": 0, "coat": 0.15, "coatRoughness": 0.04, "clear": 0.92, "ior": 1.52 }),
        "stainless steel" => json!({ "roughness": 0.18, "metal": 0.96, "coat": 0, "coatRoughness": 0.1, "ior": 1.5 }),
        _ => json!({}),
    }
}

fn raw_frame(payload: &Value) -> Vec<u8> { pixels(payload, &render(payload).unwrap()) }

fn pixels(payload: &Value, reply: &str) -> Vec<u8> {
    let reply: Value = serde_json::from_str(reply).unwrap();
    assert!(reply.get("pngB64").is_none());
    assert_eq!(reply["device"], if payload["device"] == "gpu" { "cuda-gpu" } else { "rust-cpu" });
    STANDARD.decode(reply["rgbB64"].as_str().unwrap()).unwrap()
}

fn check_glow(device: &str) {
    // The camera points down at a white surface. All of the red emitter
    // is outside its field of view. A vertical screen can block only the lamp.
    let part = |vertices: &str, color: &str| {
        json!({ "mesh": vertices, "color": color })
    };
    let receiver = part("vertex -4 -4 0\nvertex 4 -4 0\nvertex 0 4 0", "#ffffff");
    let lamp = part("vertex 1 -1 1\nvertex 1 1 1\nvertex 2 0 1", "#ff0000");
    let wall = part("vertex 0.6 -4 0\nvertex 0.6 4 0\nvertex 0.6 0 3", "#000000");
    let center = |image: &[u8]| {
        let offset = 3 * (32 * 64 + 32);
        [image[offset], image[offset + 1], image[offset + 2]]
    };
    for engine in ["eevee", "cycles"] {
        let mut payload = json!({
            "parts": [receiver, lamp], "engine": engine, "floor": "none", "device": device,
            "width": 64, "height": 64, "samples": 8, "bounces": 1, "returnRgb": true,
            "eye": [0, 0, 2], "target": [0, 0, 0], "up": [0, 1, 0],
            "envStrength": 0.0, "lighting": "night", "backdrop": "#ffff00",
            "fit": { "min": [-4, -4, 0], "max": [4, 4, 3] }
        });
        let dark = center(&raw_frame(&payload));
        payload["parts"][1]["glow"] = json!(20);
        let lit = center(&raw_frame(&payload));
        assert!(lit[0] > dark[0].saturating_add(80) && lit[1] < lit[0] / 2, "{engine}: {lit:?} vs {dark:?}");
        payload["parts"].as_array_mut().unwrap().push(wall.clone());
        let shaded = center(&raw_frame(&payload));
        assert!(shaded[0] < lit[0] / 2, "{engine}: {shaded:?} vs {lit:?}");
    }
}

/// A 5 mm lamp, bright, over a wide plate of `material`; the camera sees the plate alone, or with `mirror` the lamp in it.
fn small_lamp(device: &str, material: &str, mirror: bool, samples: u32) -> Vec<u8> {
    let part = |vertices: &str, material: &str, glow: f32| {
        json!({ "mesh": vertices, "color": "#ffffff", "look": look(material), "glow": glow })
    };
    let plate = part("vertex -400 -400 0\nvertex 400 -400 0\nvertex 0 400 0", material, 0.0);
    let lamp = part("vertex -2.5 57.5 60\nvertex 2.5 57.5 60\nvertex 0 62.5 60", "filament", 100.0);
    raw_frame(&json!({
        "parts": [plate, lamp], "engine": "cycles", "floor": "none", "device": device,
        "width": 128, "height": 128, "samples": samples, "bounces": 3, "returnRgb": true,
        "eye": [0, if mirror { -60 } else { 0 }, 60], "target": [0, 0, 0], "up": [0, 1, 0],
        "envStrength": 0.0, "lighting": "night", "exposure": 1.0
    }))
}

#[test]
fn only_lamps_leaves_out_the_studio_lights_and_the_sky() {
    let mut payload = json!({
        "parts": [triangle()], "engine": "cycles", "floor": "none", "device": "cpu", "width": 64, "height": 64,
        "samples": 4, "returnRgb": true, "eye": [0, 0, 4], "target": [0, 0, 0], "up": [0, 1, 0], "lighting": "lamps"
    });
    assert!(raw_frame(&payload).iter().all(|v| *v <= 1), "nothing glows: no light at all");
    payload["parts"][0]["glow"] = json!(2);
    assert!(raw_frame(&payload).iter().any(|v| *v > 100), "the lamp shows");
}

fn check_small_lamp(device: &str) {
    // The glossy rays that hit the lamp are rare and bright: each used to leave a white speck on a matt part.
    let image = small_lamp(device, "filament", false, 64);
    let red = |x: usize, y: usize| image[(y * 128 + x) * 3] as i32;
    let specks = (2..126).flat_map(|y| (2..126).map(move |x| (x, y))).filter(|&(x, y)| {
        let mut near: Vec<i32> = (0..25).map(|k| red(x + k % 5 - 2, y + k / 5 - 2)).collect();
        near.sort_unstable();
        red(x, y) > near[12] + 50
    }).count();
    assert!(specks < 3, "{specks} specks of 15376 pixels");
    // A mirror still shows the lamp in it.
    let image = small_lamp(device, "stainless steel", true, 64);
    let brightest = image.chunks(3).map(|p| p[0]).max().unwrap();
    let mean = image.iter().map(|v| *v as u32).sum::<u32>() / image.len() as u32;
    assert!(brightest > 240 && mean < 120, "the lamp's image: {brightest}, the plate {mean}");
}

#[test]
fn a_small_bright_lamp_leaves_no_specks_on_a_matt_part() {
    check_small_lamp("cpu");
}

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_small_bright_lamp_leaves_no_specks_on_a_matt_part() {
    check_small_lamp("gpu");
}

#[test]
fn emitters_light_neighbors_and_respect_occlusion() {
    check_glow("cpu");
}

#[test]
#[ignore = "requires a CUDA GPU and matching LIME_RAYTRACE_CUDA_DLL"]
fn gpu_emitters_light_neighbors_and_respect_occlusion() {
    check_glow("gpu");
    check_hidden_frame("gpu");
}

#[test]
fn lighting_and_backdrop_are_independent() {
    let mut payload = json!({
        "parts": [triangle()], "engine": "eevee", "floor": "none", "device": "cpu",
        "width": 64, "height": 64, "samples": 2, "returnRgb": true, "exposure": 2.3,
        "eye": [0, 0, 4], "target": [0, 0, 0], "up": [0, 1, 0]
    });
    let day = raw_frame(&payload);
    assert_eq!(day, raw_frame(&payload), "dither must not flicker");
    payload["backdrop"] = json!("#302040");
    let swatch = raw_frame(&payload);
    assert_eq!(&swatch[..3], &[48, 32, 64]);
    let interior = (40 * 64 + 24) * 3;
    assert_eq!(&day[interior..interior + 3], &swatch[interior..interior + 3]);
    payload["lighting"] = json!("evening");
    let evening = raw_frame(&payload);
    payload["lighting"] = json!("night");
    let night = raw_frame(&payload);
    assert_eq!(&night[..3], &swatch[..3]);
    assert!(day[interior + 1] > evening[interior + 1] && evening[interior + 1] > night[interior + 1]);
}

#[test]
fn height_is_bounded_like_width_and_accepts_portrait_frames() {
    let payload = json!({
        "parts": [triangle()], "width": 64, "height": u32::MAX,
        "device": "cpu", "samples": 1, "bounces": 1,
        "returnRgb": true, "denoise": true, "floor": "none", "backdrop": "#000000"
    });
    let frame = raw_frame(&payload);
    assert_eq!(frame.len(), 64 * 3840 * 3);
    assert!(frame.iter().any(|&v| v > 0));
    for row in frame.chunks_exact(64 * 3) {
        assert_eq!(&row[..3], &[0; 3]);
        assert_eq!(&row[row.len() - 3..], &[0; 3]);
    }
}

fn check_hidden_frame(device: &str) {
    let mut payload = json!({
        "parts": [], "device": device, "engine": "cycles", "returnRgb": true,
        "width": 64, "height": 64, "samples": 1, "floor": "none", "lighting": "night",
        "eye": [0, -6, 3], "target": [0, 0, 0], "up": [0, 0, 1]
    });
    assert!(render(&payload).is_err(), "empty stills need explicit bounds");
    payload["fit"] = json!({ "min": [-1, -1, 0], "max": [1, 1, 1] });
    let sky = raw_frame(&payload);
    assert_ne!(&sky[..3], &sky[sky.len() - 3..], "retain the night gradient");
    payload["floor"] = json!("studio");
    let floor = raw_frame(&payload);
    assert_ne!(floor, sky, "retain the floor even when all parts are hidden");
}

#[test]
fn hidden_film_frames_keep_the_sky_and_floor() {
    check_hidden_frame("cpu");
}

#[test]
fn patterns_say_what_the_app_says() {
    // Written by src/material-nodes.test.ts: every step, and every built-in material with a pattern.
    let samples: Vec<Value> = serde_json::from_str(include_str!("pattern-samples.json")).unwrap();
    assert!(samples.len() > 8);
    for sample in &samples {
        let floats = |v: &Value| v.as_array().unwrap().iter().map(|n| n.as_f64().unwrap() as f32).collect::<Vec<_>>();
        let code = floats(&sample["code"]);
        assert_eq!(pattern::refusal(&code), None, "{}", sample["name"]);
        for place in sample["places"].as_array().unwrap() {
            let at = floats(&place["at"]);
            let said = pattern::run_for_test(&code, [at[0], at[1], at[2]], [0.1, 0.4, 0.2]);
            for (is, wanted) in said.iter().zip(place["out"].as_array().unwrap()) {
                match is {
                    None => assert!(wanted.is_null(), "{} at {at:?}", sample["name"]),
                    Some(is) => for (is, wanted) in [is.x, is.y, is.z].iter().zip(floats(wanted)) {
                        assert!((is - wanted).abs() < 2e-3, "{} at {at:?}: {is}, not {wanted}", sample["name"]);
                    },
                }
            }
        }
    }
}

/// A wall of a pattern: `mine` is where the part's own millimetres lie, a quarter turn about Z and a move.
fn patterned(device: &str, samples: u32, denoise: u8, turned: bool) -> Vec<u8> { patterned_as("walnut", device, samples, denoise, turned) }

fn patterned_as(name: &str, device: &str, samples: u32, denoise: u8, turned: bool) -> Vec<u8> {
    let all: Vec<Value> = serde_json::from_str(include_str!("pattern-samples.json")).unwrap();
    let sample = all.iter().find(|s| s["name"] == name).unwrap();
    let wall = "vertex -20 -20 0\nvertex 20 -20 0\nvertex 20 20 0\nvertex -20 -20 0\nvertex 20 20 0\nvertex -20 20 0";
    let frame = if turned { json!([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0]) } else { json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) };
    raw_frame(&json!({
        "parts": [{ "mesh": wall, "color": "#806040", "look": { "roughness": 0.6, "coat": 0, "code": sample["code"], "reach": sample["reach"], "frame": frame } }],
        "engine": "cycles", "floor": "none", "device": device, "width": 128, "height": 128, "samples": samples, "bounces": 2, "returnRgb": true, "denoise": denoise,
        "eye": [0, 0, 60], "target": [0, 0, 0], "up": [0, 1, 0], "fov": 34
    }))
}

fn apart(a: &[u8], b: &[u8]) -> f64 { a.iter().zip(b).map(|(a, b)| f64::from(a.abs_diff(*b))).sum::<f64>() / a.len() as f64 }

#[test]
fn a_pattern_turns_with_its_part_and_denoise_keeps_it() {
    let clean = patterned("cpu", 512, 0, false);
    let red = |x: usize, y: usize| i32::from(clean[(y * 128 + x) * 3]);
    let across = (20..108).map(|x| red(x, 64)).max().unwrap() - (20..108).map(|x| red(x, 64)).min().unwrap();
    assert!(across > 40, "the rings show: {across}");
    // A quarter turn of the part is a quarter turn of the picture's pattern.
    let turned = patterned("cpu", 512, 0, true);
    let back: Vec<u8> = (0..128 * 128).flat_map(|i| { let (x, y) = (i % 128, i / 128); let at = ((127 - x) * 128 + y) * 3; turned[at..at + 3].to_vec() }).collect();
    let other: Vec<u8> = (0..128 * 128).flat_map(|i| { let (x, y) = (i % 128, i / 128); let at = (x * 128 + 127 - y) * 3; turned[at..at + 3].to_vec() }).collect();
    assert!(apart(&back, &clean).min(apart(&other, &clean)) < 6.0 && apart(&turned, &clean) > 8.0, "{} {} {}", apart(&back, &clean), apart(&other, &clean), apart(&turned, &clean));
    let [noisy, smooth] = [0, 50].map(|strength| apart(&patterned("cpu", 8, strength, false), &clean));
    assert!(smooth < noisy * 0.45, "off by {noisy:.2} before, {smooth:.2} after");
}

#[test]
#[ignore = "requires a CUDA GPU and matching LIME_RAYTRACE_CUDA_DLL"]
fn gpu_draws_the_same_pattern_as_the_cpu() {
    for name in ["walnut", "every step", "the later steps", "a long material"] {
        let off = apart(&patterned_as(name, "gpu", 16, 0, true), &patterned_as(name, "cpu", 16, 0, true));
        assert!(off < 0.5, "{name}: the two differ by {off:.2}");
    }
}

#[test]
fn damaged_steps_are_refused() {
    for code in [vec![0.0; 8], vec![0.0, 200.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], vec![15.0, 0.0, 0.0, 0.0, 0.0, 9.0, 0.0, 0.0, 0.0], vec![7.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0], vec![0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]] {
        assert!(pattern::refusal(&code).is_some(), "{code:?}");
    }
}

#[test]
fn denoise_accepts_legacy_flags_and_only_integer_strengths_in_range() {
    let frame = |value| serde_json::from_value::<FrameRequest>(json!({ "sceneId": "s1", "denoise": value }));
    for (value, strength) in [(json!(false), 0), (json!(true), 50), (json!(0), 0), (json!(39), 39), (json!(100), 100)] {
        assert_eq!(frame(value).unwrap().finish.denoise, strength);
    }
    for value in [json!(-1), json!(101), json!(2.5), json!(null), json!("50")] {
        assert!(frame(value.clone()).is_err());
        let request = json!({ "parts": [], "denoise": value, "denoiseId": "d0" });
        assert!(render(&request).unwrap_err().contains("denoise"));
        assert!(refinish_json(&request.to_string()).unwrap_err().contains("denoise"));
    }
}

/// Two boards of one colour stand side by side, the right one turned a little and carrying a thin rib; a lamp off to
/// the side lights them.
fn boards(device: &str, samples: u32, denoise: u8, glass: bool) -> Vec<u8> {
    let part = |vertices: &str, color: &str, material: &str, glow: f32| {
        json!({ "mesh": vertices, "color": color, "look": look(material), "glow": glow })
    };
    let quad = |a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]| {
        [a, b, c, a, c, d].map(|[x, y, z]| format!("vertex {x} {y} {z}")).join("\n")
    };
    let left = quad([-40.0, -40.0, 0.0], [0.0, -40.0, 0.0], [0.0, 40.0, 0.0], [-40.0, 40.0, 0.0]);
    let right = quad([0.0, -40.0, 0.0], [40.0, -40.0, 18.0], [40.0, 40.0, 18.0], [0.0, 40.0, 0.0]);
    let rib = quad([-20.4, -40.0, 0.5], [-19.6, -40.0, 0.5], [-19.6, 40.0, 0.5], [-20.4, 40.0, 0.5]);
    let lamp = quad([-60.0, -5.0, 40.0], [-60.0, 5.0, 40.0], [-50.0, 5.0, 50.0], [-50.0, -5.0, 50.0]);
    let mut parts = vec![
        part(&left, "#c0c0c0", "filament", 0.0), part(&right, "#c0c0c0", "filament", 0.0),
        part(&rib, "#c03020", "filament", 0.0), part(&lamp, "#ffffff", "filament", 40.0),
    ];
    if glass { parts.push(part(&quad([-30.0, -30.0, 30.0], [30.0, -30.0, 30.0], [30.0, 30.0, 30.0], [-30.0, 30.0, 30.0]), "#ffffff", "glass", 0.0)); }
    raw_frame(&json!({
        "parts": parts, "engine": "cycles", "floor": "none", "device": device, "lighting": "lamps", "exposure": 1.5,
        "width": 128, "height": 128, "samples": samples, "bounces": 4, "returnRgb": true, "denoise": denoise,
        "eye": [0, 0, 100], "target": [0, 0, 0], "up": [0, 1, 0], "crease": 10
    }))
}

/// How much neighbours differ on the open right board. The clean picture's shading and rounding count too.
fn grain(image: &[u8]) -> f64 {
    let at = |x: usize, y: usize| f64::from(image[(y * 128 + x) * 3 + 1]);
    let sum: f64 = (4..124).flat_map(|y| (70..120).map(move |x| (x, y))).map(|(x, y)| (at(x, y) - at(x + 1, y)).abs()).sum();
    sum / 6000.0
}

/// The mean of a column, in one channel.
fn column(image: &[u8], x: usize, channel: usize) -> f64 {
    (4..124).map(|y| f64::from(image[(y * 128 + x) * 3 + channel])).sum::<f64>() / 120.0
}

/// How red the rib is at its reddest.
fn rib(image: &[u8]) -> f64 { (10..60).map(|x| column(image, x, 0) - column(image, x, 2)).fold(0.0, f64::max) }

fn check_denoise(device: &str) {
    let clean = boards(device, 1024, 0, false);
    let [noisy, half, normal, strongest] = [0, 25, 50, 100].map(|strength| boards(device, 16, strength, false));
    let [before, some, after, most] = [&noisy, &half, &normal, &strongest].map(|image| grain(image) - grain(&clean));
    assert!(after < before * 0.1 && most < before * 0.1, "grain: {before:.2} before, {after:.2} after, {most:.2} at the strongest");
    assert!(after < some && some < before, "25 lies between: {some:.2}");
    for image in [&normal, &strongest] {
        for x in [30, 60, 80, 110] {
            let (is, was) = (column(image, x, 1), column(&clean, x, 1));
            assert!((is - was).abs() < 2.5, "column {x} is {is:.1}, not {was:.1}");
        }
        // The fold between two boards of one colour stays as sharp as it was.
        let [step, wanted] = [image, &clean].map(|i| column(i, 65, 1) - column(i, 62, 1));
        assert!(wanted.abs() > 8.0 && (step - wanted).abs() < 2.5, "the fold: {step:.1} of {wanted:.1}");
        // A rib little more than a pixel wide keeps its colour.
        assert!(rib(image) > rib(&clean) * 0.9, "the rib: {:.1} of {:.1}", rib(image), rib(&clean));
    }
}

#[test]
fn denoise_takes_out_the_grain_and_keeps_folds_and_ribs() {
    check_denoise("cpu");
}

#[test]
#[ignore = "requires a CUDA GPU and matching LIME_RAYTRACE_CUDA_DLL"]
fn gpu_denoise_gets_the_same_picture_as_the_cpu() {
    check_denoise("gpu");
    for strength in [0, 50, 100] {
        let [gpu, cpu] = ["gpu", "cpu"].map(|device| boards(device, 16, strength, true));
        let off = gpu.iter().zip(&cpu).map(|(a, b)| f64::from(a.abs_diff(*b))).sum::<f64>() / gpu.len() as f64;
        assert!(off < 1.0, "at {strength} the two differ by {off:.2}");
    }
}

#[test]
fn denoise_sees_what_lies_behind_clear_glass() {
    let [clean, noisy, image] = [(1024, 0), (16, 0), (16, 50)].map(|(samples, strength)| boards("cpu", samples, strength, true));
    assert!(grain(&image) < grain(&noisy) * 0.35, "grain: {:.2} of {:.2}", grain(&image), grain(&noisy));
    assert!(rib(&image) > rib(&clean) * 0.9, "the rib: {:.1} of {:.1}", rib(&image), rib(&clean));
}

#[test]
fn a_single_sample_still_loses_most_of_its_grain() {
    let [noisy, image] = [0, 50].map(|strength| grain(&boards("cpu", 1, strength, false)));
    assert!(image < noisy * 0.35, "grain: {image:.2} of {noisy:.2}");
}

#[test]
fn denoise_in_bands_is_the_same_as_in_one_piece() {
    let ball = |x: f32| json!({ "mesh": format!("vertex {x} -9 0\nvertex 9 {x} 4\nvertex -9 9 {x}"), "color": "#c08040" });
    let scene = scene_of(&[ball(-9.0), ball(2.0)], "bed", 0.0, None).unwrap();
    let params = build_camera_params(&scene, 64, 400, 4, 3, "cycles", "iso", None, None, None, 40.0, 0.0, 1.0, 1.0);
    let pixels = render_cpu(&scene, &params);
    let whole = denoise::in_bands(&scene, &params, &pixels, 400);
    assert!(whole == denoise::in_bands(&scene, &params, &pixels, 90), "a band's edge shows");
}

#[test]
fn retained_stills_refinish_from_raw_and_release_only_by_matching_id() {
    let _turn = TURN.write();
    let render = |strength: Value, retain: bool, raw: bool| {
        let request = json!({
            "parts": [triangle()], "width": 80, "height": 64, "samples": 1, "bounces": 1,
            "floor": "studio", "device": "cpu", "engine": "cycles",
            "denoise": strength, "retainForDenoise": retain, "returnRgb": raw
        });
        serde_json::from_str::<Value>(&render_alone(&request).unwrap()).unwrap()
    };
    let adjust = |id: &Value, strength: Value| {
        refinish_json(&json!({ "denoiseId": id, "denoise": strength }).to_string())
            .map(|reply| serde_json::from_str::<Value>(&reply).unwrap())
    };
    let release = |id: &Value| release_scene_json(&json!({ "sceneId": id }).to_string()).unwrap();

    let first = render(json!(true), true, false);
    let id = &first["denoiseId"];
    assert!(id.as_str().unwrap().starts_with('d'));
    let raw = render(json!(false), false, false);
    assert!(raw.get("denoiseId").is_none());
    assert!(render(json!(33), true, true).get("denoiseId").is_none());
    assert_ne!(first["pngB64"], raw["pngB64"]);
    for strength in [json!(100), json!(25), json!(false), json!(true)] {
        let adjusted = adjust(id, strength.clone()).unwrap();
        assert_eq!(adjusted["ok"], true);
        assert_eq!(adjusted["width"], 80);
        assert_eq!(adjusted["height"], 64);
        assert!(adjusted["elapsedMs"].is_u64());
        assert_eq!(adjusted["pngB64"], render(strength, false, false)["pngB64"]);
    }
    assert_eq!(adjust(id, json!(50)).unwrap()["pngB64"], first["pngB64"]);
    assert_eq!(adjust(id, json!(0)).unwrap()["pngB64"], raw["pngB64"]);

    let next = render(json!(0), true, false);
    let current = &next["denoiseId"];
    assert_ne!(current, id);
    assert!(adjust(id, json!(50)).is_err());
    release(id);
    assert_eq!(adjust(current, json!(50)).unwrap()["pngB64"], first["pngB64"]);
    release(current);
    release(current);
    assert!(adjust(current, json!(0)).is_err());
}

#[test]
fn late_render_cannot_replace_or_reopen_a_newer_still() {
    let mut slot = StillSlot { serial: 0, image: None };
    let image = || {
        let params = build_camera_params(&scene(), 1, 1, 1, 1, "eevee", "iso", None, None, None, 40.0, 0.0, 1.0, 1.0);
        Still::new(scene(), params, vec![[0.0; 4]])
    };
    let id = slot.retain(3, image()).unwrap();
    assert!(slot.retain(1, image()).is_none());
    assert_eq!(slot.id(), id);
    slot.image = None;
    assert!(slot.retain(2, image()).is_none());
    assert!(slot.image.is_none());
}

/// A pattern: the place, how far it is from the plane x = 0, and one colour or the other.
fn red_and_green() -> Value {
    json!([
        1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 17, 2, 0, 1, 0, 0, 0, 0, 4, 0, 3, 0, 0, 0, 0.9, 0.02, 0.02, 0, 0, 4, 0, 0, 0, 0.02, 0.9, 0.02, 0,
        11, 5, 2, 3, 4, 0, 0, 0, 0, 15, 0, 5, 0, 0, 0, 0, 0, 0
    ])
}

/// A glowing ceiling, red on the left and green on the right, over a white floor: it is seen in both colours, and the floor
/// takes each of them on its own side. Until 10.4.0 a glowing part gave the light of its plain colour.
fn check_glowing_pattern(device: &str) {
    let quad = |z: f32, h: f32| format!("vertex -{h} -{h} {z}\nvertex {h} -{h} {z}\nvertex {h} {h} {z}\nvertex -{h} -{h} {z}\nvertex {h} {h} {z}\nvertex -{h} {h} {z}");
    let frame = raw_frame(&json!({
        "parts": [
            { "mesh": quad(16.0, 20.0), "color": "#000000", "glow": 4, "look": { "roughness": 0.9, "code": red_and_green(), "reach": 0, "frame": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] } },
            { "mesh": quad(0.0, 20.0), "color": "#ffffff", "look": { "roughness": 0.9 } }
        ],
        "engine": "cycles", "lighting": "lamps", "floor": "none", "device": device, "width": 96, "height": 96, "samples": 256, "bounces": 1, "returnRgb": true, "denoise": 0,
        "eye": [0, -70, 8], "target": [0, 0, 8], "up": [0, 0, 1], "fov": 34
    }));
    let mean = |x0: usize, y0: usize| {
        let mut sum = [0u32; 3];
        for y in y0..y0 + 6 { for x in x0..x0 + 10 { for (k, sum) in sum.iter_mut().enumerate() { *sum += u32::from(frame[(y * 96 + x) * 3 + k]); } } }
        sum.map(|v| v as f32 / 60.0)
    };
    let rows = |lit: &dyn Fn([f32; 3]) -> bool| (0..90).filter(|y| lit(mean(20, *y))).collect::<Vec<_>>();
    let (ceiling, floor) = (rows(&|c| c[0] > 150.0 && c[1] < 90.0), rows(&|c| c[0] > 25.0 && c[0] < 240.0));
    assert!(!ceiling.is_empty(), "{device}: the ceiling is red on the left");
    let low = *floor.last().unwrap();
    let (left, right, up) = (mean(20, low), mean(66, low), mean(66, ceiling[0]));
    assert!(up[1] > 150.0 && up[0] < 90.0, "{device}: and green on the right: {up:?}");
    assert!(left[0] > 1.25 * left[1] && right[1] > 1.25 * right[0], "{device}: the floor takes each colour on its side: {left:?} {right:?}");
}

#[test]
fn a_glowing_pattern_shows_and_lights_in_its_colours() { check_glowing_pattern("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_glowing_pattern_shows_and_lights_in_its_colours() { check_glowing_pattern("gpu"); }

/// A disc of 480 mm in needles from rim to rim, as the kernel meshes a large flat face, turned by `lean`.
fn needle_disc(lean: f32) -> (String, Vec3) {
    let (count, (sin, cos)) = (720, lean.sin_cos());
    let at = |i: usize| {
        let (y, x) = (i as f32 / count as f32 * std::f32::consts::TAU).sin_cos();
        Vec3::new(480.0 * x, 480.0 * y * cos, 480.0 * y * sin)
    };
    let mut stl = String::new();
    let (mut a, mut b) = (0, count - 1);
    while b > a + 1 {
        let c = if a < count - 1 - b { a + 1 } else { b - 1 };
        for p in [at(b), at(a), at(c)] { stl += &format!("vertex {} {} {}\n", p.x, p.y, p.z); }
        if c == a + 1 { a = c } else { b = c }
    }
    (stl, Vec3::new(0.0, -sin, cos))
}

/// Found on 10.4.0: hits up to 0.016 mm under a large disc, which then lay in its own shadow: dark wedges.
#[test]
fn a_ray_ends_on_a_large_flat_face_and_not_under_it() {
    for lean in [0.0, 0.4, 1.1] {
        let (disc, up) = needle_disc(lean);
        let scene = scene_of(&[json!({ "mesh": disc })], "none", 38.0, None).unwrap();
        let eye = up.scale(1900.0).add(Vec3::new(900.0, -700.0, 300.0));
        let mut rng = 7u64;
        let (mut deepest, mut lost) = (0.0f32, 0);
        for t in &scene.world.parts[0].shape.tris {
            let corner = t.corners();
            for n in 0..60 {
                // Twenty points inside each needle, and twenty on each of two edges it shares with its neighbours.
                let (u, v) = (rng_next(&mut rng), rng_next(&mut rng));
                let to = match n % 3 {
                    0 => corner[0].scale(1.0 - u.sqrt()).add(corner[1].scale(u.sqrt() * (1.0 - v))).add(corner[2].scale(u.sqrt() * v)),
                    k => corner[k - 1].lerp(corner[k], 0.05 + 0.9 * u),
                };
                if to.len_sq() > 470.0 * 470.0 { continue; }
                match scene.hit(&Ray::new(eye, to.sub(eye))) {
                    None => lost += 1,
                    Some(hit) => deepest = deepest.max(-hit.point.dot(up)),
                }
            }
        }
        assert!(deepest < 4e-4, "lean {lean}: a hit lies {deepest} mm under the face");
        assert_eq!(lost, 0, "lean {lean}: rays that fell through between two needles");
    }
}

#[test]
fn the_tree_is_the_same_on_one_thread_and_on_many() {
    // A lumpy cloud of 20,000 triangles, with many at one place: more than one thread's share.
    let mut seed = 7u32;
    let mut next = || { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 8) as f32 / 16_777_216.0 };
    let cloud: Vec<GpuTriangle> = (0..20_000).filter_map(|i| {
        let at = if i % 5 == 0 { Vec3::new(3.0, 4.0, 5.0) } else { Vec3::new(next() * 200.0, next() * next() * 90.0, (i % 40) as f32) };
        make_tri(at, at.add(Vec3::new(next(), 0.2, 0.0)), at.add(Vec3::new(0.0, next(), 0.7)))
    }).collect();
    let (mut one, mut many) = (cloud.clone(), cloud);
    let mut nodes = vec![GpuBvhNode::over(0, one.len() as u32)];
    update_node_bounds(&mut nodes, &one, 0);
    subdivide(&mut nodes, &mut one, 0, 0);
    let grown = build_tree(&mut many);
    let words = |n: &GpuBvhNode| ([n.lo_x, n.lo_y, n.lo_z, n.hi_x, n.hi_y, n.hi_z].map(f32::to_bits), n.first, n.count);
    assert_eq!(grown.len(), nodes.len());
    assert!(grown.iter().zip(&nodes).all(|(a, b)| words(a) == words(b)), "the nodes differ");
    assert!(one.iter().zip(&many).all(|(a, b)| [a.v0x, a.v1y, a.v2z, a.n0x].map(f32::to_bits) == [b.v0x, b.v1y, b.v2z, b.n0x].map(f32::to_bits)), "the triangles are in another order");
}

/// A flat piece: its middle, half its sides along X and Y, and its height.
fn sheet(x: f32, y: f32, w: f32, h: f32, z: f32) -> String {
    let (a, b, c, d) = (format!("vertex {} {} {z}", x - w, y - h), format!("vertex {} {} {z}", x + w, y - h), format!("vertex {} {} {z}", x + w, y + h), format!("vertex {} {} {z}", x - w, y + h));
    [&a, &b, &c, &a, &c, &d].map(String::as_str).join("\n")
}

/// Seen from above, 96 x 96 pixels over 60 mm of a matt floor of one colour, lit only by what glows in `more`.
fn from_above(device: &str, floor: &str, samples: u32, denoise: u8, more: Vec<Value>) -> Vec<u8> {
    let mut parts = vec![json!({ "mesh": sheet(0.0, 0.0, 300.0, 300.0, 0.0), "color": floor, "look": { "roughness": 1.0, "coat": 0.0 } })];
    parts.extend(more);
    raw_frame(&json!({
        "parts": parts, "engine": "cycles", "floor": "none", "device": device, "lighting": "lamps", "exposure": 1.0, "width": 96, "height": 96,
        "samples": samples, "bounces": 6, "returnRgb": true, "denoise": denoise, "eye": [0, 0, 150], "target": [0, 0, 0], "up": [0, 1, 0], "fov": 22.6
    }))
}

fn greens(image: &[u8]) -> Vec<i32> { image.chunks(3).map(|p| i32::from(p[1])).collect() }

fn middle(mut v: Vec<i32>) -> i32 { v.sort_unstable(); v[v.len() / 2] }

/// The pixels that are `by` brighter, or with a minus darker, than the middle of the 25 round them.
fn lone(image: &[u8], by: i32) -> Vec<usize> {
    let seen = greens(image);
    (2..94).flat_map(|y| (2..94).map(move |x| y * 96 + x)).filter(|&i| {
        let near = middle((0..25).map(|k| seen[i + k % 5 + k / 5 * 96 - 194]).collect());
        (seen[i] - near) * by.signum() > by.abs()
    }).collect()
}

fn specks(image: &[u8], by: i32) -> usize { lone(image, by).len() }

fn check_lamp_through_glass(device: &str) {
    let lamp = || json!({ "mesh": sheet(70.0, 0.0, 10.0, 10.0, 60.0), "color": "#ffffff", "glow": 30 });
    let pane = |color: &str, clear: f32| json!({ "mesh": sheet(70.0, 0.0, 30.0, 30.0, 50.0), "color": color, "look": { "roughness": 0.02, "coat": 0.0, "clear": clear } });
    let mean = |v: Vec<i32>| v.iter().sum::<i32>() / v.len() as i32;
    let lit = |more: Vec<Value>| mean(greens(&from_above(device, "#c0c0c0", 256, 0, more)));
    let (open, glass, solid) = (lit(vec![lamp()]), lit(vec![lamp(), pane("#ffffff", 1.0)]), lit(vec![lamp(), pane("#ffffff", 0.0)]));
    assert!(open > 60 && solid < open / 4, "{device}: the lamp lights the floor ({open}), a board stops it ({solid})");
    // Once by its shadow ray, and not again when a path finds the lamp behind the glass.
    assert!((glass - open).abs() < open / 20, "{device}: clear glass lets it through once: {glass} of {open}");
    // Twice through the same colour: red glass leaves red light.
    let red = from_above(device, "#c0c0c0", 64, 0, vec![lamp(), pane("#ff2020", 1.0)]);
    let (r, g): (Vec<i32>, Vec<i32>) = red.chunks(3).map(|p| (i32::from(p[0]), i32::from(p[1]))).unzip();
    assert!(middle(r) > 3 * middle(g), "{device}: and tints it");
}

#[test]
fn a_lamp_shines_through_clear_glass() { check_lamp_through_glass("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_lamp_shines_through_clear_glass() { check_lamp_through_glass("gpu"); }

fn check_glass_without_specks(device: &str) {
    // A small bright lamp beside the picture lights the little in the glass that is not clear. Below it all is black.
    let lamp = json!({ "mesh": sheet(60.0, 0.0, 4.0, 4.0, 40.0), "color": "#ffffff", "glow": 300 });
    let pane = json!({ "mesh": sheet(0.0, 0.0, 40.0, 40.0, 10.0), "color": "#ffffff", "look": { "roughness": 0.02, "coat": 0.0, "clear": 0.94 } });
    let count = specks(&from_above(device, "#000000", 32, 0, vec![lamp, pane]), 40);
    assert!(count < 5, "{device}: {count} white specks of 8464 pixels");
}

#[test]
fn glass_that_is_not_wholly_clear_has_no_specks() { check_glass_without_specks("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_glass_that_is_not_wholly_clear_has_no_specks() { check_glass_without_specks("gpu"); }

#[test]
fn denoise_leaves_no_black_dots() {
    // Most shadow rays go to a large lamp behind a board and come back empty. Many pixels never find the small lamp that
    // does light the floor: all their samples agree on black.
    let hidden = json!({ "mesh": sheet(0.0, 0.0, 60.0, 60.0, 190.0), "color": "#ffffff", "glow": 40 });
    let board = json!({ "mesh": sheet(0.0, 0.0, 150.0, 150.0, 170.0), "color": "#000000" });
    let lamp = json!({ "mesh": sheet(60.0, 0.0, 6.0, 6.0, 60.0), "color": "#ffffff", "glow": 60 });
    let of = |denoise| specks(&from_above("cpu", "#c0c0c0", 24, denoise, vec![hidden.clone(), board.clone(), lamp.clone()]), -20);
    let (before, after) = (of(0), of(50));
    assert!(before > 1000, "the raw picture has them: {before}");
    assert!(after < 10, "{after} black dots are left of {before}");
}

#[test]
fn denoise_keeps_what_a_metal_mirrors() {
    // Bright stripes overhead, 3 mm wide, in a polished plate. Neighbours differ all over it, and none of that is grain.
    let plate = json!({ "mesh": sheet(0.0, 0.0, 60.0, 60.0, 1.0), "color": "#d0d0d0", "look": { "roughness": 0.05, "metal": 1.0, "coat": 0.0 } });
    let stripes = (-20..=20).map(|i| json!({ "mesh": sheet(i as f32 * 6.0, 0.0, 1.5, 120.0, 20.0), "color": "#ffffff", "glow": 1 }));
    let seen = |samples, denoise| {
        // From the side, under the stripes, so that they do not stand in the way.
        let mut parts = vec![plate.clone()];
        parts.extend(stripes.clone());
        raw_frame(&json!({
            "parts": parts, "engine": "cycles", "floor": "none", "device": "cpu", "lighting": "lamps", "exposure": 1.0, "width": 96, "height": 96,
            "samples": samples, "bounces": 3, "returnRgb": true, "denoise": denoise, "eye": [0, -40, 17], "target": [0, 0, 1], "up": [0, 0, 1], "fov": 24
        }))
    };
    let steps = |image: &[u8]| { let g = greens(image); (48..90).flat_map(|y| (1..96).map(move |x| y * 96 + x)).map(|i| (g[i] - g[i - 1]).abs()).sum::<i32>() };
    let (clean, after) = (steps(&seen(1024, 0)), steps(&seen(16, 50)));
    assert!(clean > 20_000, "the stripes show: {clean}");
    assert!(after * 100 > clean * 85, "they keep their edges: {after} of {clean}");
}

#[test]
fn the_rim_of_a_glass_has_no_specks() {
    // Thin glass tubes side by side. At their rims every pixel shows another place through the glass, and is like none beside it.
    let (mut tube, count) = (Vec::new(), 48);
    for (radius, out, x0) in (-7..=7).flat_map(|i| [(2.6f32, true, i as f32 * 5.5), (2.1, false, i as f32 * 5.5)]) {
        for i in 0..count {
            let at = |k: usize| { let (x, z) = (k as f32 / count as f32 * std::f32::consts::TAU).sin_cos(); (x0 + x * radius, z * radius + 20.0) };
            let (a, b) = if out { (at(i), at(i + 1)) } else { (at(i + 1), at(i)) };
            tube.push(format!("vertex {} -50 {}\nvertex {} 50 {}\nvertex {} 50 {}\nvertex {} -50 {}\nvertex {} 50 {}\nvertex {} -50 {}", a.0, a.1, a.0, a.1, b.0, b.1, a.0, a.1, b.0, b.1, b.0, b.1));
        }
    }
    let glass = json!({ "mesh": tube.join("\n"), "color": "#ffffff", "look": { "roughness": 0.02, "coat": 0.0, "clear": 0.96 } });
    let lamps = [(70.0, 30.0, 90.0), (-60.0, -50.0, 60.0), (30.0, 80.0, 45.0)].map(|(x, y, z)| json!({ "mesh": sheet(x, y, 4.0, 4.0, z), "color": "#ffffff", "glow": 400 }));
    let seen = |samples, denoise| { let mut parts = vec![glass.clone()]; parts.extend(lamps.clone()); from_above("cpu", "#808080", samples, denoise, parts) };
    // The glass draws fine lines of its own. Specks are the pixels that stand alone here and not in the clean picture.
    let clean = seen(1024, 0);
    let wrong = |image: Vec<u8>| [40, -40].iter().map(|&by| { let real = lone(&clean, by / 2); lone(&image, by).iter().filter(|i| !real.contains(i)).count() }).sum::<usize>();
    let (before, after) = (wrong(seen(16, 0)), wrong(seen(16, 50)));
    assert!(before > 100, "the raw picture has them: {before}");
    assert!(after * 2 < before, "{after} specks are left of {before}");
}

#[test]
fn slivers_do_not_bend_a_smooth_corner() {
    // A fold of 30 degrees. One side is whole, the other cut into more and more slivers that meet in the corner.
    let (sin, cos) = 30f32.to_radians().sin_cos();
    let corner = |cuts: usize| {
        let o = Vec3::new(0.0, 0.0, 0.0);
        let flat = |a: f32| Vec3::new(a.cos(), a.sin(), 0.0);
        let mut tris = vec![make_tri(o, Vec3::new(-cos, 0.0, -sin), Vec3::new(0.0, -1.0, 0.0)).unwrap(), make_tri(o, Vec3::new(0.0, 1.0, 0.0), Vec3::new(-cos, 0.0, -sin)).unwrap()];
        for i in 0..cuts {
            let at = |k: usize| PI * (k as f32 / cuts as f32 - 0.5);
            tris.push(make_tri(o, flat(at(i)), flat(at(i + 1))).unwrap());
        }
        compute_smooth_normals(&mut tris, 60.0);
        Vec3::new(tris[2].n0x, tris[2].n0y, tris[2].n0z)
    };
    let (few, many) = (corner(2), corner(40));
    assert!(few.dot(many) > 0.9999, "the normal turned by {:.1} degrees", few.dot(many).clamp(-1.0, 1.0).acos().to_degrees());
}

#[test]
fn a_pixel_takes_in_a_little_of_its_neighbours() {
    let mut rng = rng_seed(7);
    let all: Vec<f32> = (0..20_000).map(|_| soft_offset(&mut rng)).collect();
    let mean = all.iter().sum::<f32>() / all.len() as f32;
    let outside = all.iter().filter(|v| **v < 0.0 || **v > 1.0).count();
    assert!((mean - 0.5).abs() < 0.01 && all.iter().all(|v| (-0.25..=1.25).contains(v)), "about the middle: {mean}");
    assert!(outside > 50 && outside < 2_000, "{outside} of 20,000 lie outside the pixel");
}

/// A turned and moved pose, its axes stretched by `by` first; a minus mirrors.
fn posed(by: [f64; 3]) -> [f64; 12] {
    let ((s, c), (t, d)) = (0.7f64.sin_cos(), 0.4f64.sin_cos());
    let turn = [c, -s * d, s * t, s, c * d, -c * t, 0.0, t, d];
    std::array::from_fn(|i| if i % 4 == 3 { [6.0, -4.0, 9.0][i / 4] } else { turn[i / 4 * 3 + i % 4] * by[i % 4] })
}

fn at(pose: &[f64; 12], p: [f64; 3]) -> [f64; 3] { std::array::from_fn(|r| (0..3).map(|k| pose[r * 4 + k] * p[k]).sum::<f64>() + pose[r * 4 + 3]) }

/// A box between two corners, its top pushed aside so that two sides slope.
fn block(lo: [f64; 3], hi: [f64; 3]) -> Vec<[f64; 3]> {
    let c = |i: usize| [if i & 1 == 0 { lo[0] } else { hi[0] } + if i & 4 == 0 { 0.0 } else { 0.5 * (hi[2] - lo[2]) }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }];
    [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].iter().flat_map(|&[a, b, d, e]| [a, b, d, a, d, e].map(c)).collect()
}

fn text(points: impl Iterator<Item = [f64; 3]>) -> String { points.map(|[x, y, z]| format!("vertex {x} {y} {z}\n")).collect() }

/// A lamp and a block of two colours and a glass block over a floor, each drawn in place or drawn elsewhere and placed.
fn placed_parts(device: &str, by: [f64; 3], placed: bool) -> Vec<u8> {
    let pose = posed(by);
    let coloured = json!({ "roughness": 0.6, "code": red_and_green(), "reach": 0 });
    let mut parts = vec![json!({ "mesh": text(block([-60.0, -60.0, -22.0], [60.0, 60.0, -20.0]).into_iter()), "color": "#c0c0c0", "look": { "roughness": 0.9, "coat": 0.0 } })];
    for (lo, hi, glow, mut look) in [
        ([-10.0, -6.0, -8.0], [2.0, 6.0, 4.0], 0.0, coloured.clone()),
        ([4.0, -5.0, -6.0], [9.0, 5.0, 5.0], 0.0, json!({ "roughness": 0.0, "coat": 0.0, "clear": 0.95, "ior": 1.5 })),
        ([-4.0, -4.0, 8.0], [4.0, 4.0, 9.0], 6.0, coloured),
    ] {
        let solid = block(lo, hi);
        let mut part = json!({ "color": "#9ec8b0", "glow": glow });
        // Its pattern lies in the block's own millimetres.
        if placed {
            look["frame"] = json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
            part["pose"] = json!(pose);
            part["mesh"] = json!(text(solid.into_iter()));
        } else {
            look["frame"] = json!(crate::tree::inverse(&pose).unwrap());
            // A mirrored box drawn in place keeps its sides facing out.
            let mirrored = by.iter().product::<f64>() < 0.0;
            part["mesh"] = json!(text(solid.chunks(3).flat_map(|t| if mirrored { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] }).map(|p| at(&pose, p))));
        }
        part["look"] = look;
        parts.push(part);
    }
    raw_frame(&json!({
        "parts": parts, "engine": "cycles", "floor": "none", "crease": 0, "device": device, "width": 96, "height": 96, "samples": 64, "bounces": 6, "returnRgb": true, "denoise": 0,
        "eye": [70, -80, 60], "target": [4, -4, 4], "up": [0, 0, 1], "fov": 30
    }))
}

fn check_placed(device: &str) {
    for by in [[1.0; 3], [1.5; 3], [-1.0, 1.0, 1.0], [1.3, 0.7, 1.0]] {
        let (drawn, placed) = (greens(&placed_parts(device, by, false)), greens(&placed_parts(device, by, true)));
        // The same samples fall in both, so they differ only where a path went another way by a rounding.
        let off: Vec<i32> = drawn.iter().zip(&placed).map(|(a, b)| (a - b).abs()).collect();
        let (mean, sum) = (off.iter().sum::<i32>() as f32 / off.len() as f32, |v: &[i32]| v.iter().sum::<i32>() as f32 / v.len() as f32);
        assert!(mean < 1.5, "{device} {by:?}: a pixel is off by {mean}");
        assert!((sum(&drawn) - sum(&placed)).abs() < 0.3, "{device} {by:?}: {} became {}", sum(&drawn), sum(&placed));
    }
}

#[test]
fn a_placed_part_looks_as_if_drawn_there() { check_placed("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_placed_part_looks_as_if_drawn_there() { check_placed("gpu"); }

#[test]
fn both_trees_find_what_a_look_at_every_triangle_finds() {
    let mut rng = 11u64;
    let mut next = |most: f32| (rng_next(&mut rng) * 2.0 - 1.0) * most;
    let shapes: Vec<Arc<Shape>> = (0..5).map(|n| Arc::new(Shape::new((0..n * 90).filter_map(|_| {
        let at = Vec3::new(next(9.0), next(9.0), next(9.0));
        make_tri(at, at.add(Vec3::new(next(3.0), next(3.0), next(3.0))), at.add(Vec3::new(next(3.0), next(3.0), next(3.0))))
    }).collect()))).collect();
    // Sixty parts of five shapes, one of them empty; a dozen stand in the same place.
    let parts: Vec<Placed> = (0..60).map(|i| {
        let mut pose = posed([1.0 + (i % 3) as f64 * 0.4, 1.0, if i % 4 == 0 { -1.0 } else { 1.0 }]);
        if i % 5 != 4 { for k in 0..3 { pose[k * 4 + 3] = f64::from(next(50.0)); } }
        Placed::new(shapes[i % 5].clone(), Some(&pose), false).unwrap()
    }).collect();
    for part in parts.iter().filter(|p| !p.shape.tris.is_empty()) {
        let exact = part.shape.tris.iter().flat_map(GpuTriangle::corners).fold(Aabb::empty(), |b, p| b.grow_pt(part.at(p)));
        assert!(part.bounds.lo.sub(exact.lo).len() < 1e-4 && part.bounds.hi.sub(exact.hi).len() < 1e-4, "a box is as tight as its corners");
    }
    let world = World::new(parts);
    let (mut found, mut nothing) = (0, 0);
    for _ in 0..4000 {
        let ray = Ray::new(Vec3::new(next(70.0), next(70.0), next(70.0)), Vec3::new(next(1.0), next(1.0), next(1.0)));
        let nearest = world.parts.iter().flat_map(|p| p.shape.tris.iter().map(move |t| (p, t))).filter_map(|(p, t)| {
            let [a, b, c] = t.corners().map(|q| p.at(q));
            let n = b.sub(a).cross(c.sub(a));
            let far = a.sub(ray.orig).dot(n) / ray.dir.dot(n);
            let on = ray.orig.add(ray.dir.scale(far));
            let inside = [(a, b), (b, c), (c, a)].iter().all(|(u, v)| v.sub(*u).cross(on.sub(*u)).dot(n) >= 0.0);
            (far > 1e-3 && inside).then_some(far)
        }).fold(f32::INFINITY, f32::min);
        let hit = world.hit(&ray, 1e-3, 1e18);
        if nearest.is_finite() { found += 1 } else { nothing += 1 }
        assert!(hit.map_or(f32::INFINITY, |h| h.t) == nearest || (hit.unwrap().t - nearest).abs() < 2e-3, "{:?} and {nearest}", hit.map(|h| h.t));
        assert_eq!(world.blocked(&ray, 1e-3, 1e18), nearest.is_finite());
        if let Some(h) = hit { assert!(h.point.sub(ray.orig.add(ray.dir.scale(h.t))).len() < 1e-2 && h.geo_normal.dot(ray.dir) < 0.0); }
    }
    assert!(found > 500 && nothing > 500, "{found} rays hit, {nothing} did not");
}

#[test]
fn a_pose_that_flattens_a_part_is_refused() {
    let with = |pose: [f64; 12]| {
        let mut part = triangle();
        part["pose"] = json!(pose);
        scene_of(&[part], "none", 0.0, None).err()
    };
    assert_eq!(with(posed([1.0; 3])), None);
    assert!(with(posed([1.0, 0.0, 1.0])).unwrap().contains("pose"));
}

/// Draws parts of one shape, which comes along as plain numbers or came before.
fn named(device: &str, name: &str, poses: &[[f64; 12]], mesh: Option<&[[f64; 3]]>, change: Value) -> Result<Value, String> {
    let meshes: Vec<u8> = mesh.unwrap_or_default().iter().flatten().flat_map(|v| (*v as f32).to_le_bytes()).collect();
    let parts: Vec<Value> = poses.iter().map(|pose| json!({ "shape": name, "pose": pose, "color": "#9ec8b0" })).collect();
    let mut ask = json!({
        "parts": parts, "shapes": if mesh.is_some() { json!([{ "name": name, "floats": meshes.len() / 4 }]) } else { json!([]) },
        "engine": "cycles", "floor": "none", "device": device, "width": 64, "height": 64, "samples": 16, "returnRgb": true, "more": true,
        "eye": [70, -80, 60], "target": [4, -4, 4], "up": [0, 0, 1], "fov": 30
    });
    for (key, value) in change.as_object().unwrap() { ask[key] = value.clone(); }
    render_oneshot_json(&ask.to_string(), &meshes).map(|reply| serde_json::from_str(&reply).unwrap())
}

fn check_kept_shapes(device: &str) {
    let _turn = TURN.write();
    let (name, solid) = (format!("block on {device}"), block([-8.0, -6.0, -8.0], [6.0, 6.0, 4.0]));
    let (here, there) = (posed([1.0; 3]), posed([-1.0, 1.2, 1.0]));
    let ask = |poses: &[[f64; 12]], mesh: Option<&[[f64; 3]]>, change: Value| named(device, &name, poses, mesh, change);
    let picture = |reply: Value| {
        assert_eq!(reply["device"], if device == "gpu" { "cuda-gpu" } else { "rust-cpu" });
        reply["rgbB64"].as_str().unwrap().to_owned()
    };
    let on_card = || SHAPES.lock().unwrap().all.iter().any(|(key, kept)| key.0 == name && kept.shape.on_card.lock().unwrap().strong_count() > 0);

    assert_eq!(ask(&[here, there], None, json!({})).unwrap(), json!({ "ok": false, "missing": [name] }), "asked for once, though two parts show it");
    let first = picture(ask(&[here], Some(&solid), json!({})).unwrap());
    assert_eq!(on_card(), device == "gpu", "more pictures follow, so it stays on the card");
    // The next picture names it, turned, mirrored and twice: as if it all came anew.
    let moved = picture(ask(&[here, there], None, json!({})).unwrap());
    assert!(moved != first && moved == picture(ask(&[here, there], Some(&solid), json!({})).unwrap()));
    assert_eq!(ask(&[here], None, json!({ "crease": 0 })).unwrap()["missing"], json!([name]), "its edges are not those of another angle");
    // Hidden for a while it is still there; then it is forgotten.
    let other = format!("{name}, another");
    for frame in 0..KEPT_FOR - 1 { named(device, &other, &[here], (frame == 0).then_some(&solid[..]), json!({})).unwrap(); }
    assert!(first == picture(ask(&[here], None, json!({})).unwrap()));
    for _ in 0..KEPT_FOR { named(device, &other, &[here], None, json!({})).unwrap(); }
    assert_eq!(ask(&[here], None, json!({})).unwrap()["missing"], json!([name]));
    picture(ask(&[here], Some(&solid), json!({ "more": false })).unwrap());
    assert!(!on_card(), "nothing stays on the card after the last picture");
    assert!(ask(&[here], Some(&solid), json!({ "shapes": [{ "name": name, "floats": 9000 }] })).unwrap_err().contains("cut short"));
    // What follows a mesh is its solid. One that is cut short is refused; one that the kernel cannot read leaves the mesh as it is.
    let floats = solid.len() * 3;
    assert!(ask(&[here], Some(&solid), json!({ "shapes": [{ "name": name, "floats": floats, "solid": 1 }] })).unwrap_err().contains("cut short"));
    let (fewer, last) = (&solid[..solid.len() - 3], json!({ "shapes": [{ "name": name, "floats": floats - 9, "solid": 36, "chord": 0.05 }] }));
    assert!(picture(ask(&[here], Some(&solid), last).unwrap()) == picture(ask(&[here], Some(fewer), json!({})).unwrap()));
}

#[test]
fn a_shape_comes_once_and_stays_for_the_next_pictures() { check_kept_shapes("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_shape_comes_once_and_stays_for_the_next_pictures() { check_kept_shapes("gpu"); }

/// Live RT's scene: a block that stands or moves, in front of a wall, and perhaps one far off. The mesh comes with the first.
fn stage(device: &str, scene: Option<&Value>, pose: [f64; 12], third: bool) -> Value {
    let meshes = [block([-4.0, -4.0, -4.0], [4.0, 4.0, 4.0]), block([-40.0, 20.0, -40.0], [40.0, 22.0, 40.0])];
    let numbers = |mesh: &Vec<[f64; 3]>| mesh.iter().flatten().flat_map(|v| (*v as f32).to_le_bytes()).collect::<Vec<u8>>();
    let still = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let mut ask = json!({ "device": device, "floor": "none", "sceneId": scene, "parts": [
        { "shape": "stage block", "pose": pose, "color": "#e0a030" }, { "shape": "stage wall", "pose": still, "color": "#3060a0" },
    ] });
    if third { ask["parts"].as_array_mut().unwrap().push(json!({ "shape": "stage block", "pose": shifted(9000.0), "color": "#e0a030" })); }
    let reply: Value = serde_json::from_str(&upload_scene_json(&ask.to_string(), &[]).unwrap()).unwrap();
    if reply["ok"] == true { return reply; }
    assert!(scene.is_none(), "a scene that goes on sends nothing twice: {reply}");
    ask["shapes"] = json!([{ "name": "stage block", "floats": meshes[0].len() * 3 }, { "name": "stage wall", "floats": meshes[1].len() * 3 }]);
    serde_json::from_str(&upload_scene_json(&ask.to_string(), &meshes.iter().flat_map(numbers).collect::<Vec<u8>>()).unwrap()).unwrap()
}

fn live_frame(device: &str, scene: &Value, side: u32, samples: u32, live: Value) -> RenderedFrame {
    render_session_rgba(&json!({
        "sceneId": scene, "device": device, "engine": "cycles", "width": side, "height": side, "samples": samples, "denoise": 50, "live": live,
        "eye": [0, -60, 0], "target": [0, 0, 0], "up": [0, 0, 1], "fov": 30,
    }).to_string()).unwrap()
}

fn shifted(x: f64) -> [f64; 12] { [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0] }

fn check_a_moved_part(device: &str) {
    let _turn = TURN.write();
    let first = stage(device, None, shifted(-8.0), false);
    let scene = &first["sceneId"];
    let rest = json!({ "start": false });
    live_frame(device, scene, 64, 4, json!({ "start": true }));
    assert_eq!(live_frame(device, scene, 64, 4, rest.clone()).samples, 8, "samples add up at rest");
    let second = stage(device, Some(scene), shifted(8.0), false);
    assert_eq!(second["sceneId"], *scene, "it is the same scene");
    let moved = live_frame(device, scene, 64, 4, rest);
    assert_eq!(moved.samples, 4, "the samples of the scene before do not count");
    let bright = |frame: &RenderedFrame, x: usize| i32::from(frame.rgba[(32 * 64 + x) * 4]);
    assert!(bright(&moved, 48) > bright(&moved, 16) + 40, "the block is on the right now");
    // Another window's scene is a new one.
    assert_ne!(stage(device, None, shifted(0.0), false)["sceneId"], *scene);
    release_scene_json(&json!({ "sceneId": scene }).to_string()).unwrap();
    assert!(!SHAPES.lock().unwrap().all.is_empty(), "a picture still shows them");
    let last = stage(device, None, shifted(0.0), false);
    release_scene_json(&json!({ "sceneId": last["sceneId"] }).to_string()).unwrap();
    assert!(SHAPES.lock().unwrap().all.is_empty(), "the shapes go with the last picture");
}

#[test]
fn a_part_moves_in_the_same_live_scene() { check_a_moved_part("cpu"); }

#[test]
#[ignore = "needs the CUDA library and a card"]
fn gpu_a_part_moves_in_the_same_live_scene() { check_a_moved_part("gpu"); }

/// OptiX holds the frames together by how far each point moved. Unless it is told that the part moved, the part smears.
#[test]
#[ignore = "needs the CUDA library built with OptiX, and an RTX card"]
fn gpu_a_dragged_part_does_not_smear() {
    let _turn = TURN.write();
    // A part far off that comes and goes: then nobody can say which part was which, as before poses were kept.
    let dragged = |lost: bool| {
        let first = stage("gpu", None, shifted(-9.0), false);
        let scene = &first["sceneId"];
        let drag = json!({ "moving": true, "start": true, "optix": true });
        let mut frame = live_frame("gpu", scene, 128, 1, drag.clone());
        for step in 1..=12 {
            stage("gpu", Some(scene), shifted(-9.0 + 1.5 * f64::from(step)), lost && step % 2 == 1);
            frame = live_frame("gpu", scene, 128, 1, drag.clone());
        }
        assert_eq!((frame.denoiser, frame.width), ("optix", 256));
        let truth = live_frame("gpu", scene, 256, 512, json!({ "start": true }));
        // The rows the block is in.
        let rows = 256 * 4 * 96..256 * 4 * 160;
        frame.rgba[rows.clone()].iter().zip(&truth.rgba[rows]).map(|(a, b)| f64::from(a.abs_diff(*b))).sum::<f64>() / f64::from(256 * 4 * 64)
    };
    let (told, lost) = (dragged(false), dragged(true));
    println!("off by {told:.2}, and by {lost:.2} where the renderer cannot know");
    assert!(told < 0.6 * lost, "off by {told:.2}, and by {lost:.2} where the renderer cannot know");
}

/// A roof of two slopes 30° apart, as the kernel meshes it, and the same triangles with one more in the part, set down lower.
#[test]
fn an_edge_of_the_solid_stays_an_edge_at_any_angle() {
    let (rise, run) = ((15.0 * PI / 180.0).sin() * 10.0, (15.0 * PI / 180.0).cos() * 10.0);
    let slope = |side: f32| [[0.0, 0.0, 7.0 + rise], [side * run, 0.0, 7.0], [0.0, side * 10.0, 7.0 + rise]];
    let (left, right) = (slope(-1.0), slope(1.0));
    let normal = |t: [[f32; 3]; 3]| { let v = t.map(|p| Vec3::new(p[0], p[1], p[2])); v[1].sub(v[0]).cross(v[2].sub(v[0])).norm() };
    let mesh: Vec<f32> = [left, right].into_iter().flatten().flatten().collect();
    let normals: Vec<f32> = [left, right].into_iter().flat_map(|t| { let n = normal(t); [n.x, n.y, n.z].repeat(3) }).collect();
    let lower = |t: [[f32; 3]; 3]| { let [a, b, c] = t.map(|p| Vec3::new(p[0], p[1], p[2] - 7.0)); make_tri(a, b, c).unwrap() };
    let mended = [[run, 0.0, 7.0], [run, 9.0, 8.0], [0.0, 10.0, 7.0 + rise]];
    let mut part = vec![lower(left), lower(right), lower([[0.0, 0.0, 7.0], [1.0, 0.0, 7.0], [0.0, 1.0, 7.0]]), lower(mended)];
    compute_smooth_normals(&mut part, 38.0);
    let ridge = |t: &GpuTriangle| Vec3::new(t.n0x, t.n0y, t.n0z);
    assert!(ridge(&part[0]).dot(normal(left)) < 0.999, "by angle alone the ridge is blended");
    let guessed = [part[3].n0x, part[3].n0y, part[3].n0z];
    exact::lay(&mut part, &mesh, &normals);
    for (t, side) in part.iter().zip([left, right]) { assert!(ridge(t).dot(normal(side)) > 0.999_999); }
    assert_eq!([part[3].n0x, part[3].n0y, part[3].n0z], guessed, "a triangle the kernel does not know keeps its own");
}
