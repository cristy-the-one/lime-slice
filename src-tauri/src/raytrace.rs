//! In-process Rust + CUDA RTX raytracer bridge for the desktop shell.
//! Keeps the BVH + meshes + materials resident in GPU VRAM for real-time Pose viewport updates.

use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};

/// A scene or a render, sent as bytes because its shapes may come with it (`lime_raytrace::with_shapes`).
async fn answer(request: Request<'_>, with: fn(&str, &[u8]) -> Result<String, String>) -> Result<String, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        // Where the webview cannot post bytes, Tauri sends them as a list of numbers.
        InvokeBody::Json(list) => serde_json::from_value(list.clone()).map_err(|e| e.to_string())?,
    };
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::with_shapes(&bytes).and_then(|(json, meshes)| with(json, meshes)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn raytrace_info() -> Value {
    lime_raytrace::info_json()
}

#[tauri::command]
pub async fn raytrace_scene(request: Request<'_>) -> Result<String, String> {
    answer(request, lime_raytrace::upload_scene_json).await
}

#[tauri::command]
pub async fn raytrace_release(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::release_scene_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}

/// A frame as bytes, since Live asks for 30 a second: six numbers (width, height, ms, samples, on the card, and what
/// cleaned it: 0 nothing, 1 Lime, 2 OptiX), then the pixels, RGBA.
#[tauri::command]
pub async fn raytrace_frame(payload: String) -> Result<tauri::ipc::Response, String> {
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
pub async fn raytrace_render(request: Request<'_>) -> Result<String, String> {
    answer(request, lime_raytrace::render_oneshot_json).await
}

#[tauri::command]
pub async fn raytrace_finish(payload: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || lime_raytrace::refinish_json(&payload))
        .await
        .map_err(|e| e.to_string())?
}
