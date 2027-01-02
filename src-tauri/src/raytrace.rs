//! In-process Rust + CUDA RTX raytracer bridge for the desktop shell.
//! Keeps the BVH + meshes + materials resident in GPU VRAM for real-time Pose viewport updates.

use serde_json::Value;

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

/// A frame as bytes, since Live asks for 30 a second: six numbers (width, height, ms, samples, on the card, and what
/// cleaned it: 0 nothing, 1 Lime, 2 OptiX), then the pixels, RGBA.
#[tauri::command]
pub async fn raytrace_render_frame(payload: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let frame = lime_raytrace::render_session_rgba(&payload)?;
        let by = match frame.denoiser { "optix" => 2, "lime" => 1, _ => 0 };
        let head = [frame.width, frame.height, frame.elapsed_ms as u32, frame.samples, u32::from(frame.device == "cuda-gpu"), by];
        let mut bytes = Vec::with_capacity(24 + frame.rgba.len());
        for number in head { bytes.extend(number.to_le_bytes()); }
        bytes.extend(frame.rgba);
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_render(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::render_oneshot_json(&payload, &[]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn raytrace_finish(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::refinish_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}
