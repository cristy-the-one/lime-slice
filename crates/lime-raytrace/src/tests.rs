use super::*;
use base64::engine::general_purpose::STANDARD;

fn triangle() -> Value {
    let stl = b"solid face\nfacet normal 0 0 1\nouter loop\nvertex -1 -1 0\nvertex 1 -1 0\nvertex -1 1 0\nendloop\nendfacet\nendsolid face\n";
    json!({ "stlB64": STANDARD.encode(stl) })
}

fn scene() -> SceneData {
    let part = serde_json::from_value(triangle()).unwrap();
    build_scene_data(&[part], "none", 0.0, None).unwrap()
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
    let upload = json!({ "parts": [triangle()], "device": "cpu" }).to_string();
    let create = || {
        let reply = upload_scene_json(&upload).unwrap();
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
        let reply = render_oneshot_json(&payload.to_string()).unwrap();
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

fn raw_frame(payload: &Value) -> Vec<u8> {
    let reply: Value =
        serde_json::from_str(&render_oneshot_json(&payload.to_string()).unwrap()).unwrap();
    assert!(reply.get("pngB64").is_none());
    assert_eq!(reply["device"], if payload["device"] == "gpu" { "cuda-gpu" } else { "rust-cpu" });
    STANDARD.decode(reply["rgbB64"].as_str().unwrap()).unwrap()
}

fn check_glow(device: &str) {
    // The camera points down at a white surface. All of the red emitter
    // is outside its field of view. A vertical screen can block only the lamp.
    let part = |vertices: &str, color: &str| {
        json!({ "stlB64": STANDARD.encode(vertices), "color": color })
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
        json!({ "stlB64": STANDARD.encode(vertices), "color": "#ffffff", "material": material, "glow": glow })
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
    assert!(render_oneshot_json(&payload.to_string()).is_err(), "empty stills need explicit bounds");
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
fn denoise_accepts_legacy_flags_and_only_integer_strengths_in_range() {
    let frame = |value| serde_json::from_value::<FrameRequest>(json!({ "sceneId": "s1", "denoise": value }));
    for (value, strength) in [(json!(false), 0), (json!(true), 50), (json!(0), 0), (json!(39), 39), (json!(100), 100)] {
        assert_eq!(frame(value).unwrap().finish.denoise, strength);
    }
    for value in [json!(-1), json!(101), json!(2.5), json!(null), json!("50")] {
        assert!(frame(value.clone()).is_err());
        let request = json!({ "parts": [], "denoise": value, "denoiseId": "d0" });
        assert!(render_oneshot_json(&request.to_string()).unwrap_err().contains("denoise"));
        assert!(refinish_json(&request.to_string()).unwrap_err().contains("denoise"));
    }
}

#[test]
fn retained_stills_refinish_from_raw_and_release_only_by_matching_id() {
    let render = |strength: Value, retain: bool, raw: bool| {
        let request = json!({
            "parts": [triangle()], "width": 80, "height": 64, "samples": 1, "bounces": 1,
            "floor": "studio", "device": "cpu", "engine": "cycles",
            "denoise": strength, "retainForDenoise": retain, "returnRgb": raw
        });
        serde_json::from_str::<Value>(&render_oneshot_json(&request.to_string()).unwrap()).unwrap()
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
    let image = || RawStill { width: 1, height: 1, rgb: vec![0; 3] };
    let id = slot.retain(3, image()).unwrap();
    assert!(slot.retain(1, image()).is_none());
    assert_eq!(slot.id(), id);
    slot.image = None;
    assert!(slot.retain(2, image()).is_none());
    assert!(slot.image.is_none());
}
