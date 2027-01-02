/**
 * Loads the in-process addon in a child process, off the server's stdio loop.
 * The parent sends `{id, method, arg, bytes}` and receives `{id, ok, result}`.
 * A load failure is sent as id -1. The parent kills this process to stop a call that runs too long.
 */
import { writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";

import { type Engine, loadNativeEngine, MEMORY_CAP_MARK, NO_RAYTRACER, withMesh } from "./engine.ts";
import { appVersion } from "./version.ts";

if (!process.send) throw new Error("The engine process needs an IPC channel.");
const send = (msg: unknown) => process.send?.(msg);

// A native call blocks this thread, so a closed channel cannot be noticed here.
// This thread checks that the server is still alive and ends the process when it is not. --- R-C. It also ends the
// process when its memory passes the cap the server set (LIME_MCP_ENGINE_CAP_MB), after one line on stdout that names
// it: a kernel call that eats the machine's memory stops here, and the server and its plate stay.
const parent = process.ppid;
const capMb = Number(process.env.LIME_MCP_ENGINE_CAP_MB) || 0;
new Worker(`
  const { workerData } = require("node:worker_threads");
  const { writeSync } = require("node:fs");
  const capped = () => {
    if (workerData.capMb > 0 && process.memoryUsage.rss() / 1048576 > workerData.capMb) {
      try { writeSync(1, workerData.mark + Math.round(workerData.capMb) + "\\n"); } catch {}
      process.kill(workerData.self, "SIGKILL");
    }
  };
  capped();
  let tick = 0;
  setInterval(() => {
    tick += 1;
    if (tick % 4 === 0) {
      try { process.kill(workerData.parent, 0); } catch { process.kill(workerData.self, "SIGKILL"); }
    }
    capped();
  }, 250);
`, { eval: true, workerData: { parent, self: process.pid, capMb, mark: MEMORY_CAP_MARK } }).unref();
process.on("disconnect", () => process.exit(0));
// A cap below what the engine needs before its first call is met here, before any call is taken.
if (capMb > 0 && process.memoryUsage.rss() / 1048576 > capMb) {
  writeSync(1, `${MEMORY_CAP_MARK}${Math.round(capMb)}\n`);
  process.exit(1);
}

let engine: Engine & { path: string; installed: boolean };
try {
  engine = loadNativeEngine(String(process.env.LIME_MCP_ENGINE_ROOT ?? ""), appVersion());
  // The host executable is Node. The optional CUDA library ships beside the app, one level above mcp/.
  if (process.env.LIME_MCP_ENGINE_ROLE === "raytrace" && process.env.LIME_RAYTRACE_CUDA_DLL === undefined) {
    const installed = engine.installed || (import.meta.url.endsWith(".mjs") && !process.env.LIME_MCP_ENGINE);
    process.env.LIME_RAYTRACE_CUDA_DLL = resolve(dirname(engine.path), installed ? ".." : ".", "lime_raytrace_cuda.dll");
  }
} catch (err) {
  send({ id: -1, ok: false, error: err instanceof Error ? err.message : "The in-process engine did not load." });
  process.exit(1);
}

function hopTrace(where: string): void {
  const flag = process.env.LIME_PLATE_RETRY_TRACE;
  if (!flag || flag === "0") return;
  // wall is Date (CLOCK_REALTIME). mono is hrtime (CLOCK_MONOTONIC). A gap that shows up in wall and not in mono is a clock step.
  const wall = Date.now();
  const mono = Number(process.hrtime.bigint() / 1000n);
  process.stderr.write(`plate-retry phase=hop where=${where} wall_ms=${wall} mono_us=${mono}\n`);
}

process.on("message", (msg: { id: number; method: string; arg: string; bytes?: Uint8Array }) => {
  const traceHop = msg.method === "modelTree";
  if (traceHop) hopTrace("worker-recv");
  try {
    let result: string | boolean;
    const mesh = () => withMesh(msg.arg, msg.bytes);
    switch (msg.method) {
      case "version":
        result = engine.version() as string;
        break;
      case "occt":
        result = engine.occt() as boolean;
        break;
      case "enginePath":
        result = JSON.stringify({ path: engine.path, installed: engine.installed });
        break;
      case "meshPreview":
        result = engine.meshPreview(mesh()) as string;
        break;
      case "modelTree":
        hopTrace("native-start");
        result = engine.modelTree(msg.arg) as string;
        hopTrace("native-end");
        break;
      case "sliceStart":
        result = engine.sliceStart(mesh()) as string;
        break;
      case "slicePoll":
        result = engine.slicePoll(msg.arg) as string;
        break;
      case "slicePollWire":
        result = engine.slicePollWire ? (engine.slicePollWire(msg.arg) as string) : (engine.slicePoll(msg.arg) as string);
        break;
      case "sliceGcode":
        result = engine.sliceGcode ? (engine.sliceGcode(msg.arg) as string) : JSON.stringify({ error: "No parked G-code on this engine." });
        break;
      case "sliceCancel":
        result = engine.sliceCancel(msg.arg) as string;
        break;
      case "calibrate":
        result = engine.calibrate(msg.arg) as string;
        break;
      case "pareto":
        result = engine.pareto(msg.arg) as string;
        break;
      case "simStudy":
        result = engine.simStudy(msg.arg) as string;
        break;
      case "raytrace":
        if (!engine.raytrace) throw new Error(NO_RAYTRACER);
        result = engine.raytrace(msg.arg, msg.bytes) as string;
        break;
      case "ribPlanStart":
        result = engine.ribPlanStart!(msg.arg) as string;
        break;
      case "ribPlanPoll":
        result = engine.ribPlanPoll!(msg.arg) as string;
        break;
      case "ribPlanCancel":
        result = engine.ribPlanCancel!(msg.arg) as string;
        break;
      case "skpStart":
        result = engine.skpStart!(mesh()) as string;
        break;
      case "skpPoll":
        result = engine.skpPoll!(msg.arg) as string;
        break;
      case "skpCancel":
        result = engine.skpCancel!(msg.arg) as string;
        break;
      default:
        throw new Error("That engine call is not on this worker.");
    }
    if (traceHop) hopTrace("worker-send");
    send({ id: msg.id, ok: true, result });
  } catch (err) {
    send({ id: msg.id, ok: false, error: err instanceof Error ? err.message : "The engine call failed." });
  }
});
