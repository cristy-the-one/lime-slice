use super::*;
use base64::engine::general_purpose::STANDARD;

fn triangle() -> Value {
    let stl = b"solid face\nfacet normal 0 0 1\nouter loop\nvertex -1 -1 0\nvertex 1 -1 0\nvertex -1 1 0\nendloop\nendfacet\nendsolid face\n";
    json!({ "stlB64": STANDARD.encode(stl) })
}

fn scene() -> SceneData {
    let part = serde_json::from_value(triangle()).unwrap();
    build_scene_data(&[part], "none", 0.0).unwrap()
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
