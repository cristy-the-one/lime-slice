/** Requests to the raytracer: the desktop app's own, or in the browser lime-raytrace-server, which Vite passes them on to. */
import { isTauri } from "../platform.ts";
import { askWithShapes, type TracedPart } from "../raytrace-part.ts";

type Action = "scene" | "render" | "frame" | "finish" | "release";

/** What the app's own renderer answers (src-tauri/src/raytrace.rs). */
export async function native<T>(action: Action | "info", body?: string | Uint8Array<ArrayBuffer>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(`raytrace_${action}`, typeof body === "string" ? { payload: body } : body);
}

export async function served(action: Action | "info", body?: string | Uint8Array<ArrayBuffer>): Promise<Response> {
  const type = typeof body === "string" ? "application/json" : "application/octet-stream";
  // A release may be the last thing a closing window asks for.
  const res = await fetch(`/api/raytrace/${action}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": type }, body, keepalive: action === "release" }).catch(() => null);
  if (!res?.ok) {
    const reply = await res?.json().catch(() => null) as { error?: string } | null | undefined;
    throw new Error(reply?.error || "Raytracer unavailable. Start lime-raytrace-server or use the desktop app.");
  }
  return res;
}

/** A request with its shapes, as `lime_raytrace::with_shapes` reads it. */
function withShapes(json: string, shapes: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const head = new TextEncoder().encode(json), body = new Uint8Array(shapes.reduce((sum, part) => sum + part.length, 4 + head.length));
  new DataView(body.buffer).setUint32(0, head.length, true);
  body.set(head, 4);
  let at = 4 + head.length;
  for (const part of shapes) { body.set(part, at); at += part.length; }
  return body;
}

// The app never writes into a mesh that it shows, so the array is the shape. The renderer may still hold the shapes of a
// window before this one: the first half of a name is this window's own.
const mine = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`, names = new WeakMap<Float32Array, string>();
let named = 0;
function nameOf(mesh: Float32Array): string {
  let name = names.get(mesh);
  if (!name) names.set(mesh, name = `${mine}-${named++}`);
  return name;
}

/** A render, or the scene of Live RT. `say` is told what there is to wait for. */
export const askOfParts = <T>(action: "scene" | "render", request: object, parts: readonly TracedPart[], say: (text: string) => void): Promise<T> =>
  askWithShapes<T>(request, parts, nameOf, async (json, shapes) => isTauri() ? await native<string>(action, withShapes(json, shapes)) : (await served(action, shapes.length ? withShapes(json, shapes) : json)).text(),
    (done, of) => say(`Reading surfaces ${done}/${of}…`));

export async function ask<T>(action: "finish" | "release", request: object): Promise<T> {
  const body = JSON.stringify(request);
  return JSON.parse(isTauri() ? await native<string>(action, body) : await (await served(action, body)).text());
}
