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
