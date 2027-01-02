//! Local helper for the Vite raytrace proxy. One request per connection.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

const MAX_HEADERS: u64 = 32 * 1024;
// Only scene uploads and renders carry base64 STL data. The other routes take settings and an id.
const MAX_SCENE: u64 = 256 * 1024 * 1024;
const MAX_SETTINGS: u64 = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, PartialEq)]
enum Route {
    Info,
    Scene,
    Release,
    Frame,
    Render,
    Finish,
}

type HttpError = (&'static str, &'static str);
const BAD_REQUEST: HttpError = ("400 Bad Request", "Malformed raytrace request.");

fn read_error(err: io::Error) -> HttpError {
    match err.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => {
            ("408 Request Timeout", "Timed out reading raytrace request.")
        }
        _ => BAD_REQUEST,
    }
}

/// The route, its JSON, and the shapes that came with it.
type Request = (Route, String, Vec<u8>);

fn read_request(mut reader: impl BufRead) -> Result<Request, HttpError> {
    let mut headers = (&mut reader).take(MAX_HEADERS);
    let mut line = String::new();
    headers.read_line(&mut line).map_err(read_error)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or(BAD_REQUEST)?;
    let path = parts
        .next()
        .ok_or(BAD_REQUEST)?
        .split('?')
        .next()
        .unwrap_or("");
    let route = match (method, path.strip_prefix("/api/raytrace").unwrap_or(path)) {
        ("GET", "/info") => Route::Info,
        ("POST", "/scene") => Route::Scene,
        ("POST", "/release") => Route::Release,
        ("POST", "/frame") => Route::Frame,
        ("POST", "/render") => Route::Render,
        ("POST", "/finish") => Route::Finish,
        _ => return Err(("404 Not Found", "Unknown raytrace endpoint.")),
    };

    let mut length = None;
    // A scene or a render whose shapes come with it is bytes (`lime_raytrace::with_shapes`), the rest is JSON.
    let (mut json, mut shapes) = (false, false);
    let mut host = String::new();
    let mut origin = None;
    loop {
        line.clear();
        let n = headers.read_line(&mut line).map_err(read_error)?;
        if headers.limit() == 0 {
            return Err((
                "431 Request Header Fields Too Large",
                "Raytrace headers exceed 32 KiB.",
            ));
        }
        if n == 0 {
            return Err(BAD_REQUEST);
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
        let (key, value) = line.split_once(':').ok_or(BAD_REQUEST)?;
        let value = value.trim();
        if key.eq_ignore_ascii_case("content-length") {
            if length.is_some() {
                return Err(BAD_REQUEST);
            }
            length = Some(value.parse::<u64>().map_err(|_| BAD_REQUEST)?);
        } else if key.eq_ignore_ascii_case("transfer-encoding") {
            return Err((
                "400 Bad Request",
                "Use Content-Length for raytrace requests.",
            ));
        } else if key.eq_ignore_ascii_case("content-type") {
            let mime = value.split(';').next().unwrap_or("").trim();
            json = mime.eq_ignore_ascii_case("application/json");
            shapes = mime.eq_ignore_ascii_case("application/octet-stream") && matches!(route, Route::Scene | Route::Render);
        } else if key.eq_ignore_ascii_case("host") {
            host = value.to_owned();
        } else if key.eq_ignore_ascii_case("origin") {
            origin = Some(value.to_owned());
        }
    }

    // Vite preserves the browser's Host header. CLI clients need no Origin.
    if let Some(origin) = origin {
        let authority = origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"));
        if authority != Some(host.as_str()) {
            return Err(("403 Forbidden", "Use the same-origin raytrace proxy."));
        }
    }
    if route == Route::Info {
        return Ok((route, String::new(), Vec::new()));
    }
    if !json && !shapes {
        return Err((
            "415 Unsupported Media Type",
            "Send application/json to the raytracer.",
        ));
    }
    let length = length.ok_or(("411 Length Required", "Missing Content-Length."))?;
    let limit = match route {
        Route::Scene | Route::Render => MAX_SCENE,
        _ => MAX_SETTINGS,
    };
    if length > limit {
        return Err((
            "413 Payload Too Large",
            "Raytrace request exceeds the size limit.",
        ));
    }
    let mut body = Vec::new();
    let read = reader
        .take(length)
        .read_to_end(&mut body)
        .map_err(read_error)?;
    if read as u64 != length {
        return Err(("400 Bad Request", "Incomplete raytrace request body."));
    }
    if shapes {
        let (json, meshes) = lime_raytrace::with_shapes(&body).map_err(|_| BAD_REQUEST)?;
        return Ok((route, json.to_owned(), meshes.to_vec()));
    }
    Ok((route, String::from_utf8(body).map_err(|_| BAD_REQUEST)?, Vec::new()))
}

fn send_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &[(&str, String)],
    body: &[u8],
) {
    let mut header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        header.push_str(&format!("{k}: {v}\r\n"));
    }
    header.push_str("\r\n");
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
}

fn send_error(stream: &mut TcpStream, status: &str, message: &str) {
    let body = serde_json::json!({ "ok": false, "error": message }).to_string();
    send_response(stream, status, "application/json", &[], body.as_bytes());
}

fn handle_client(mut stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(TIMEOUT));
    let _ = stream.set_write_timeout(Some(TIMEOUT));
    let (route, body, meshes) = match read_request(BufReader::new(&stream)) {
        Ok(request) => request,
        Err((status, message)) => return send_error(&mut stream, status, message),
    };
    let reply = match route {
        Route::Info => Ok(lime_raytrace::info_json().to_string()),
        Route::Scene => lime_raytrace::upload_scene_json(&body, &meshes),
        Route::Release => lime_raytrace::release_scene_json(&body),
        Route::Render => lime_raytrace::render_oneshot_json(&body, &meshes),
        Route::Finish => lime_raytrace::refinish_json(&body),
        Route::Frame => match lime_raytrace::render_session_rgba(&body) {
            Ok(frame) => {
                let headers = [
                    ("X-Render-Ms", frame.elapsed_ms.to_string()),
                    ("X-Render-Device", frame.device.to_string()),
                    ("X-Render-Samples", frame.samples.to_string()),
                    ("X-Render-Denoiser", frame.denoiser.to_string()),
                    ("X-Render-Width", frame.width.to_string()),
                    ("X-Render-Height", frame.height.to_string()),
                ];
                return send_response(
                    &mut stream,
                    "200 OK",
                    "application/octet-stream",
                    &headers,
                    &frame.rgba,
                );
            }
            Err(err) => Err(err),
        },
    };
    match reply {
        Ok(json) => send_response(
            &mut stream,
            "200 OK",
            "application/json",
            &[],
            json.as_bytes(),
        ),
        Err(err) => send_error(&mut stream, "400 Bad Request", &err),
    }
}

fn main() {
    let addr =
        std::env::var("LIME_RAYTRACE_ADDR").unwrap_or_else(|_| "127.0.0.1:43118".to_string());
    let listener = TcpListener::bind(&addr).expect("bind lime-raytrace-server");
    let cuda = lime_raytrace::cuda::cuda_available();
    eprintln!("lime-raytrace-server listening on http://{addr} (cuda_gpu={cuda})");

    // Bound concurrent scene uploads while allowing a release during a long render.
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                for conn in listener.incoming().flatten() {
                    handle_client(conn);
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(path: &str, headers: &str, body: impl AsRef<[u8]>) -> Result<Request, HttpError> {
        let mut req = format!("POST {path} HTTP/1.1\r\nHost: localhost:43117\r\n{headers}\r\n\r\n").into_bytes();
        req.extend(body.as_ref());
        read_request(&req[..])
    }

    #[test]
    fn release_accepts_both_local_and_proxied_paths() {
        let body = r#"{"sceneId":"s7"}"#;
        let headers = format!("Origin: http://localhost:43117\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}", body.len());
        for path in ["/release", "/api/raytrace/release"] {
            assert_eq!(
                post(path, &headers, body),
                Ok((Route::Release, body.into(), vec![]))
            );
        }
    }

    #[test]
    fn finish_accepts_both_local_and_proxied_paths() {
        let headers = "Content-Type: application/json\r\nContent-Length: 2";
        for path in ["/finish", "/api/raytrace/finish"] {
            assert_eq!(post(path, headers, "{}"), Ok((Route::Finish, "{}".into(), vec![])));
        }
    }

    #[test]
    fn shapes_come_with_a_scene_or_a_render_only() {
        let with = |path: &str, body: &[u8]| post(path, &format!("Content-Type: application/octet-stream\r\nContent-Length: {}", body.len()), body);
        for (path, route) in [("/scene", Route::Scene), ("/render", Route::Render)] {
            assert_eq!(with(path, b"\x02\0\0\0{}\x01\xff"), Ok((route, "{}".into(), vec![1, 255])));
        }
        assert_eq!(with("/frame", b"\x02\0\0\0{}").unwrap_err().0, "415 Unsupported Media Type");
        for short in [&b"\x02\0"[..], b"\x03\0\0\0{}"] { assert_eq!(with("/scene", short).unwrap_err().0, "400 Bad Request"); }
    }

    #[test]
    fn rejects_cross_origin_and_non_json_posts() {
        let headers =
            "Origin: https://example.com\r\nContent-Type: application/json\r\nContent-Length: 2";
        assert_eq!(
            post("/scene", headers, "{}").unwrap_err().0,
            "403 Forbidden"
        );
        assert_eq!(
            post(
                "/scene",
                "Content-Type: text/plain\r\nContent-Length: 2",
                "{}"
            )
            .unwrap_err()
            .0,
            "415 Unsupported Media Type"
        );
    }

    #[test]
    fn checks_declared_size_before_reading_and_rejects_truncation() {
        for (path, limit) in [
            ("/scene", MAX_SCENE),
            ("/render", MAX_SCENE),
            ("/finish", MAX_SETTINGS),
            ("/frame", MAX_SETTINGS),
            ("/release", MAX_SETTINGS),
        ] {
            let headers = format!(
                "Content-Type: application/json\r\nContent-Length: {}",
                limit + 1
            );
            assert_eq!(
                post(path, &headers, "").unwrap_err().0,
                "413 Payload Too Large"
            );
        }
        assert_eq!(
            post(
                "/scene",
                "Content-Type: application/json\r\nContent-Length: 3",
                "{}"
            )
            .unwrap_err()
            .0,
            "400 Bad Request"
        );
    }
}
