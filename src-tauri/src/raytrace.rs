//! In-process Rust + CUDA RTX raytracer bridge for the desktop shell.
//! Keeps the BVH + meshes + materials resident in GPU VRAM for real-time Pose viewport updates.

use base64::Engine as _;
use serde_json::{json, Value};

#[tauri::command]
pub fn raytrace_info() -> Value {
    lime_raytrace::info_json()
}

#[tauri::command]
pub async fn raytrace_upload_scene(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::upload_scene_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_release_scene(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::release_scene_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_render_frame(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let frame = lime_raytrace::render_session_rgba(&payload)?;
        let rgba_b64 = base64::engine::general_purpose::STANDARD.encode(&frame.rgba);
        Ok(json!({
            "ok": true,
            "rgbaB64": rgba_b64,
            "width": frame.width,
            "height": frame.height,
            "elapsedMs": frame.elapsed_ms,
            "device": frame.device,
        })
        .to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_render(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::render_oneshot_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_finish(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::refinish_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}
