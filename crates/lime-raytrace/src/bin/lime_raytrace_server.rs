//! Ultra-low-latency local HTTP server for Lime Slice real-time viewport raytracing.
//! Keeps the BVH + triangles + materials resident in RTX CUDA VRAM between frames.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};

fn send_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &[(&str, String)],
    body: &[u8],
) {
    let mut header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Expose-Headers: X-Render-Ms, X-Render-Device, X-Render-Width, X-Render-Height\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        header.push_str(&format!("{k}: {v}\r\n"));
    }
    header.push_str("\r\n");
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream) {
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });

    let mut req_line = String::new();
    if reader.read_line(&mut req_line).is_err() || req_line.is_empty() {
        return;
    }
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("").split('?').next().unwrap_or("");

    let mut content_len: usize = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() {
            return;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }

    if method == "OPTIONS" {
        send_response(&mut stream, "204 No Content", "text/plain", &[], &[]);
        return;
    }

    let mut body = vec![0u8; content_len];
    if content_len > 0 && reader.read_exact(&mut body).is_err() {
        return;
    }
    let body_str = String::from_utf8_lossy(&body);

    match (method, path) {
        ("GET", "/info") | ("GET", "/api/raytrace/info") => {
            let out = lime_raytrace::info_json().to_string();
            send_response(&mut stream, "200 OK", "application/json", &[], out.as_bytes());
        }
        ("POST", "/scene") | ("POST", "/api/raytrace/scene") => {
            match lime_raytrace::upload_scene_json(&body_str) {
                Ok(json) => send_response(&mut stream, "200 OK", "application/json", &[], json.as_bytes()),
                Err(err) => {
                    let out = serde_json::json!({ "ok": false, "error": err }).to_string();
                    send_response(&mut stream, "400 Bad Request", "application/json", &[], out.as_bytes());
                }
            }
        }
        ("POST", "/frame") | ("POST", "/api/raytrace/frame") => {
            match lime_raytrace::render_session_rgba(&body_str) {
                Ok(frame) => {
                    let headers = [
                        ("X-Render-Ms", frame.elapsed_ms.to_string()),
                        ("X-Render-Device", frame.device.to_string()),
                        ("X-Render-Width", frame.width.to_string()),
                        ("X-Render-Height", frame.height.to_string()),
                    ];
                    send_response(&mut stream, "200 OK", "application/octet-stream", &headers, &frame.rgba);
                }
                Err(err) => {
                    let out = serde_json::json!({ "ok": false, "error": err }).to_string();
                    send_response(&mut stream, "400 Bad Request", "application/json", &[], out.as_bytes());
                }
            }
        }
        ("POST", "/render") | ("POST", "/api/raytrace/render") => {
            match lime_raytrace::render_oneshot_json(&body_str) {
                Ok(json) => send_response(&mut stream, "200 OK", "application/json", &[], json.as_bytes()),
                Err(err) => {
                    let out = serde_json::json!({ "ok": false, "error": err }).to_string();
                    send_response(&mut stream, "500 Internal Server Error", "application/json", &[], out.as_bytes());
                }
            }
        }
        _ => {
            send_response(&mut stream, "404 Not Found", "text/plain", &[], b"Not Found");
        }
    }
}

fn main() {
    let addr = std::env::var("LIME_RAYTRACE_ADDR").unwrap_or_else(|_| "127.0.0.1:43118".to_string());
    let listener = TcpListener::bind(&addr).expect("bind lime-raytrace-server");
    let cuda = lime_raytrace::cuda::cuda_available();
    eprintln!("lime-raytrace-server listening on http://{addr} (cuda_gpu={cuda})");
    for conn in listener.incoming().flatten() {
        let _ = conn.set_nodelay(true);
        std::thread::spawn(move || handle_client(conn));
    }
}
