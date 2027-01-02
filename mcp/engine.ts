/**
 * The slicer behind the tools. The session calls this interface.
 * The first implementation loads `lime-mcp-engine` in-process.
 * A later transport can replace the loader without changing the tool schemas.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ChildProcess, fork } from "node:child_process";
import { totalmem } from "node:os";
import { fileURLToPath } from "node:url";

import { encodePaths } from "../src/preview-wire.ts";
import { primitiveBox } from "../src/model-feasibility.ts";
import { setOriginBox, setOriginPositions } from "../src/model-set-origin.ts";
import type { PrimitiveSpec } from "../src/model-primitive.ts";
import { SOLVER_STAND_IN } from "./sim.ts";
import { appVersion } from "./version.ts";
import { roundTo } from "../src/values.ts";

/**
 * This file's folder. In a checkout that is `mcp/`; in an installed app it is the
 * `mcp` folder the installer wrote, with the engine library beside the bundled server
 * and Open CASCADE in `../occt/lib`.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
/** The bundle is plain JavaScript. The checkout runs the TypeScript with type stripping. */
const BUNDLED = import.meta.url.endsWith(".mjs");

export function occtLibraryName(): string {
  return process.platform === "win32" ? "lime_model_occt.dll" : process.platform === "darwin" ? "liblime_model_occt.dylib" : "liblime_model_occt.so";
}

/** The Open CASCADE bridge an installed app carries, or null in a checkout. */
export function installedOcctBridge(): string | null {
  const path = join(HERE, "..", "occt", "lib", occtLibraryName());
  return existsSync(path) ? path : null;
}

/** The bridge search is next to the running program. For this server, that program is node. */
export function occtHint(error: string): string {
  if (!error.includes("Open CASCADE")) return error;
  if (error.includes("LIME_OCCT_BRIDGE")) return error;
  return `${error} Set LIME_OCCT_BRIDGE to the bridge library, or put it next to node.`;
}

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

/**
 * --- R-C. An engine process ended under a call it did not kill: a crash in the kernel, a stack overflow, or the memory
 * cap. `why` says which in plain words. The process is started again on the next call; what it held open is gone.
 */
export class EngineStopped extends ProtocolError {
  readonly why: string;
  readonly role: string;
  constructor(role: string, why: string) {
    super(`The engine stopped (${why}). The next call starts it again.`);
    this.name = "EngineStopped";
    this.role = role;
    this.why = why;
  }
}

/** The marker the engine process writes on stdout before it ends itself over the memory cap. */
export const MEMORY_CAP_MARK = "lime-mcp-engine: memory cap ";

/** Why an engine process ended, from its exit code or signal, in words a reply can carry. */
export function stopReason(code: number | null, signal: NodeJS.Signals | null, memoryMb?: number): string {
  if (memoryMb !== undefined) return `it passed its memory cap of ${memoryMb >= 1024 ? `${Math.round((memoryMb / 1024) * 10) / 10} GB` : `${Math.round(memoryMb)} MB`}`;
  const unsigned = code === null ? null : code >>> 0;
  const known: Record<number, string> = {
    0xc0000005: "an access violation in the kernel",
    0xc00000fd: "a stack overflow in the kernel",
    0xc0000409: "the kernel aborted",
    0xc0000017: "it ran out of memory",
    0xc000001d: "an illegal instruction in the kernel",
    0xe06d7363: "an exception the kernel did not catch",
  };
  if (unsigned !== null && known[unsigned]) return known[unsigned]!;
  if (signal === "SIGSEGV" || signal === "SIGBUS") return "a memory fault in the kernel";
  if (signal === "SIGABRT" || code === 134) return "the kernel aborted";
  if (signal === "SIGKILL" || code === 137) return "the system stopped it, most often for memory";
  if (signal) return `signal ${signal}`;
  return unsigned !== null && unsigned > 0xffff ? `exit code 0x${unsigned.toString(16).toUpperCase()}` : `exit code ${code}`;
}

export interface Engine {
  version(): string | Promise<string>;
  occt(): boolean | Promise<boolean>;
  /** `bytes` is encoded in the worker. The string stays small. */
  meshPreview(body: string, bytes?: Uint8Array): string | Promise<string>;
  modelTree(body: string): string | Promise<string>;
  /** `bytes` is the mesh. The worker inserts `dataB64` before the slicer sees the body. */
  sliceStart(body: string, bytes?: Uint8Array): string | Promise<string>;
  slicePoll(id: string): string | Promise<string>;
  /** Fast poll returning raw unescaped `wire` JSON and leaving parked G-code lazy. Optional for older addons / stand-ins. */
  slicePollWire?(id: string): string | Promise<string>;
  /** Materialize parked G-code for a finished slice on demand. Optional for older addons / stand-ins. */
  sliceGcode?(id: string): string | Promise<string>;
  sliceCancel(id: string): string | Promise<string>;
  /** A calibration tower. The body is the app's calibrate request plus `kind`. */
  calibrate(body: string): string | Promise<string>;
  /** Blend estimates for one slice body. No G-code. */
  pareto(body: string): string | Promise<string>;
  /** One sliced stress study: the same JSON `lime_sim_bridge::study_json` reads. */
  simStudy(body: string): string | Promise<string>;
  /**
   * One raytraced still or animation frame, optional on older engines. `meshes`: the corners of the shapes the body lists,
   * 32-bit floats. The reply is only `missing` where a part names a shape the renderer does not hold.
   */
  raytrace?(body: string, meshes?: Uint8Array, signal?: AbortSignal): string | Promise<string>;
  /**
   * Auto ribs (`lime_sim_bridge::ribs`): start a plan as a job from `ribWall`'s request plus rules, goal and options
   * (`{id}` or `{error}`); poll it for its stage, fraction, the progress events since the last poll and, once done, the
   * plan; cancel it (the plan as it stands comes back, stoppedEarly). Absent on an engine built before them.
   */
  ribPlanStart?(body: string): string | Promise<string>;
  ribPlanPoll?(id: string): string | Promise<string>;
  ribPlanCancel?(id: string): string | Promise<string>;
  /**
   * SketchUp files (`lime_slice_core::skp_job_*`, docs/plan-skp-import.md milestone 3): start a read from
   * `{filename, pieces?, hiddenTags?}` plus the file's bytes (`{id}`), poll it (`{state: "running", progress}`, then once
   * `{state: "done", import}` or `{state: "error", code, error}`), cancel it. The same job the window runs. Absent on an
   * engine built before them.
   */
  skpStart?(body: string, bytes?: Uint8Array): string | Promise<string>;
  skpPoll?(id: string): string | Promise<string>;
  skpCancel?(id: string): string | Promise<string>;
  /** Which library answers, and whether it is the installed app's, for session_info. */
  where?(): { path: string; installed: boolean } | Promise<{ path: string; installed: boolean }>;
  /** Drop a stuck modeler and start another. Slicing keeps its own worker. */
  resetModeler(): void | Promise<void>;
  /** Drop a stuck mesh preview. Open model trees and the slicer are kept. */
  resetPreview?(): void | Promise<void>;
}

type NativeExports = {
  version: () => string;
  occt: () => string;
  meshPreview: (body: string) => string;
  modelTree: (body: string) => string;
  sliceStart: (body: string) => string;
  slicePoll: (id: string) => string;
  slicePollWire?: (id: string) => string;
  sliceGcode?: (id: string) => string;
  sliceCancel: (id: string) => string;
  calibrate?: (body: string) => string;
  pareto?: (body: string) => string;
  simStudy?: (body: string) => string;
  raytrace?: (body: string, meshes?: Uint8Array) => string;
  ribPlanStart?: (body: string) => string;
  ribPlanPoll?: (id: string) => string;
  ribPlanCancel?: (id: string) => string;
  skpStart?: (body: string) => string;
  skpPoll?: (id: string) => string;
  skpCancel?: (id: string) => string;
};

/** What an engine built before Auto ribs answers. */
export const NO_RIB_PLANNER = "Rebuild the in-process engine. This one has no rib planner.";
/** What an engine built before SketchUp files answers. */
export const NO_SKP_READER = "Rebuild the in-process engine. This one does not read SketchUp files.";
export const NO_RAYTRACER = "This MCP engine has no raytracer. Update Lime Slice or rebuild lime-mcp-engine.";

export function engineLibraryName(): string {
  if (process.platform === "win32") return "lime_mcp_engine.dll";
  if (process.platform === "darwin") return "liblime_mcp_engine.dylib";
  return "liblime_mcp_engine.so";
}

export function engineCandidates(root: string): string[] {
  const name = engineLibraryName();
  // A set path is the library. A missing file fails here instead of falling through to another build.
  if (process.env.LIME_MCP_ENGINE) return [process.env.LIME_MCP_ENGINE];
  // An installed app ships the library beside the bundled server; a checkout builds it under target.
  return [join(HERE, name), join(root, "target", "release", name), join(root, "target", "debug", name)];
}

/**
 * Where an installed Lime Slice keeps its MCP folder: the engine and server.mjs, with Open CASCADE in `../occt/lib`.
 * Null when this platform has no known install place.
 */
export function installedMcpDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  if (platform === "win32") return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Lime Slice", "mcp") : null;
  if (platform === "darwin") return "/Applications/Lime Slice.app/Contents/Resources/mcp";
  return "/usr/lib/Lime Slice/mcp";
}

/**
 * The installed app's engine, for a checkout that has not built its own. Only a checkout falls back to it, and only
 * when LIME_MCP_ENGINE is unset; the worker then loads it only if its version is the server's own.
 */
export function installedEngineFallback(): string | null {
  if (BUNDLED || process.env.LIME_MCP_ENGINE) return null;
  const dir = installedMcpDir();
  if (!dir) return null;
  const path = join(dir, engineLibraryName());
  return existsSync(path) ? path : null;
}

/** What to do when no engine was found: the installed server, a build, or LIME_MCP_ENGINE. */
export function engineNotFound(searched: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const installed = platform === "win32"
    ? "%LOCALAPPDATA%\\Lime Slice\\mcp\\server.mjs"
    : platform === "darwin"
      ? "/Applications/Lime Slice.app/Contents/Resources/mcp/server.mjs"
      : "the server.mjs in the installed app's mcp folder";
  return [
    `The Lime Slice engine (${engineLibraryName()}) was not found. Looked in: ${searched.join(", ")}.`,
    `If Lime Slice is installed, point the MCP client's node at the installed server, ${installed}, which finds its engine and Open CASCADE itself.`,
    "From a checkout, build the engine with cargo build -p lime-mcp-engine --release, or set LIME_MCP_ENGINE to the library's full path.",
    "The next call looks again; the client does not need to reconnect.",
  ].join(" ");
}

/** The release a bundled server.mjs in `dir` was built for, read from its text; null when it cannot be read. */
export function bundledVersion(dir: string): string | null {
  try {
    const text = readFileSync(join(dir, "server.mjs"), "utf8");
    return /function appVersion\(\)\s*\{\s*if \(true\) return "([^"]+)"/.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The installed engine is used only when it is the same release as this server, so its replies match these tools. */
export function installedVersionRefusal(path: string, engine: string, server: string): string | null {
  if (engine === server) return null;
  return `The installed engine at ${path} is ${engine}, but this server is ${server}. Build the engine from this checkout with cargo build -p lime-mcp-engine --release, or point the MCP client at the installed server.mjs.`;
}

export function loadNativeEngine(root: string, expectVersion?: string): Engine & { path: string; installed: boolean } {
  const searched = engineCandidates(root);
  let path = searched.find((candidate) => existsSync(candidate));
  let installed = false;
  if (!path) {
    const fallback = installedEngineFallback();
    const dir = BUNDLED || process.env.LIME_MCP_ENGINE ? null : installedMcpDir();
    if (!fallback) throw new ProtocolError(engineNotFound([...searched, ...(dir ? [join(dir, engineLibraryName())] : [])]));
    // The installed server beside the engine names its release: another release is refused before its library is
    // loaded, so it is neither run nor held open.
    const theirs = bundledVersion(dirname(fallback));
    if (expectVersion && theirs) {
      const refusal = installedVersionRefusal(fallback, theirs, expectVersion);
      if (refusal) throw new ProtocolError(refusal);
    }
    path = fallback;
    installed = true;
  }
  const mod = { exports: {} as NativeExports };
  process.dlopen(mod, path);
  const native = mod.exports;
  if (typeof native.sliceStart !== "function") {
    throw new ProtocolError("The in-process engine loaded, but it did not export the slicer.");
  }
  if (installed && expectVersion) {
    const refusal = installedVersionRefusal(path, native.version(), expectVersion);
    if (refusal) throw new ProtocolError(refusal);
    // The installed engine brings the installed Open CASCADE, unless the client chose another.
    const bridge = join(dirname(path), "..", "occt", "lib", occtLibraryName());
    if (!process.env.LIME_OCCT_BRIDGE && existsSync(bridge)) process.env.LIME_OCCT_BRIDGE = bridge;
  }
  return {
    path,
    installed,
    version: () => native.version(),
    occt: () => native.occt() === "true",
    meshPreview: (body, bytes) => native.meshPreview(withMesh(body, bytes)),
    modelTree: (body) => native.modelTree(body),
    sliceStart: (body, bytes) => native.sliceStart(withMesh(body, bytes)),
    slicePoll: (id) => native.slicePoll(id),
    ...(native.slicePollWire ? { slicePollWire: (id: string) => native.slicePollWire!(id) } : {}),
    ...(native.sliceGcode ? { sliceGcode: (id: string) => native.sliceGcode!(id) } : {}),
    sliceCancel: (id) => native.sliceCancel(id),
    calibrate: (body) => native.calibrate?.(body) ?? JSON.stringify({ error: "Rebuild the in-process engine. This one has no calibration." }),
    pareto: (body) => native.pareto?.(body) ?? JSON.stringify({ error: "Rebuild the in-process engine. This one has no blend comparison." }),
    simStudy: (body) => native.simStudy?.(body) ?? JSON.stringify({ ok: false, reason: "Rebuild the in-process engine. This one has no stress study." }),
    raytrace: native.raytrace,
    ribPlanStart: (body) => native.ribPlanStart?.(body) ?? JSON.stringify({ error: NO_RIB_PLANNER }),
    ribPlanPoll: (id) => native.ribPlanPoll?.(id) ?? JSON.stringify({ error: NO_RIB_PLANNER }),
    ribPlanCancel: (id) => native.ribPlanCancel?.(id) ?? JSON.stringify({ ok: false, error: NO_RIB_PLANNER }),
    skpStart: (body, bytes) => native.skpStart?.(withMesh(body, bytes)) ?? JSON.stringify({ state: "error", code: "engine-old", error: NO_SKP_READER }),
    skpPoll: (id) => native.skpPoll?.(id) ?? JSON.stringify({ state: "error", code: "engine-old", error: NO_SKP_READER }),
    skpCancel: (id) => native.skpCancel?.(id) ?? JSON.stringify({ ok: false }),
    resetModeler: () => undefined,
  };
}

/** Put the mesh into `dataB64`. Used when the caller is already off the stdio thread. */
export function withMesh(body: string, bytes?: Uint8Array): string {
  if (!bytes) return body;
  // Fast splice avoids a full JSON.parse + JSON.stringify round-trip on multi-MB requests when dataB64 is absent.
  const trimmed = body.trimEnd();
  if (trimmed.endsWith("}") && !trimmed.includes('"dataB64"')) {
    const b64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    const empty = trimmed.slice(0, -1).trimEnd().endsWith("{");
    return `${trimmed.slice(0, -1)}${empty ? "" : ","}"dataB64":"${b64}"}`;
  }
  const parsed = JSON.parse(body) as Record<string, unknown>;
  if (typeof parsed.dataB64 !== "string" || parsed.dataB64 === "") parsed.dataB64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  return JSON.stringify(parsed);
}

/**
 * --- R-C. The memory an engine process may use before it ends itself: LIME_MCP_ENGINE_CAP_MB, else 70 % of the
 * machine's memory for the modeler and the mesh preview. The slicer has no cap. 0 is none.
 */
export function engineCapMb(role: string, env: NodeJS.ProcessEnv = process.env, totalBytes = totalmem()): number {
  if (role === "slice") return 0;
  const set = Number(env.LIME_MCP_ENGINE_CAP_MB);
  if (env.LIME_MCP_ENGINE_CAP_MB !== undefined && Number.isFinite(set) && set >= 0) return set;
  return Math.round((totalBytes * 0.7) / (1024 * 1024));
}

interface WorkerCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/** Every engine process this server started, so none outlives it. */
const children = new Set<ChildProcess>();
let reaping = false;

function reapOnExit(): void {
  if (reaping) return;
  reaping = true;
  process.on("exit", () => {
    for (const child of children) child.kill("SIGKILL");
  });
}

/**
 * One addon in a child process. A native call cannot be stopped inside a
 * thread, so a call that runs past its budget is stopped by killing the
 * process; its memory goes with it. A load failure fails the calls waiting on
 * it, and the next call starts a fresh process, so an engine built or installed
 * later is found without reconnecting the client.
 * Each role can be restarted without dropping the others.
 * The child's stdout goes to this process's stderr, because stdout is the protocol.
 */
class EngineWorker {
  private child: ChildProcess | null = null;
  private seq = 0;
  private generation = 0;
  private pending = new Map<number, WorkerCall>();
  private failed: Error | null = null;
  private readonly root: string;
  private readonly role: "slice" | "model" | "preview" | "raytrace";
  private readonly capMb: number;

  constructor(root: string, role: EngineWorker["role"]) {
    this.root = root;
    this.role = role;
    this.capMb = engineCapMb(role);
    reapOnExit();
  }

  private spawn(): ChildProcess {
    const generation = this.generation;
    const occt = process.env.LIME_OCCT_BRIDGE ? null : installedOcctBridge();
    const child = fork(join(HERE, BUNDLED ? "engine-worker.mjs" : "engine-worker.ts"), [], {
      execArgv: BUNDLED ? [] : ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"],
      env: {
        ...process.env,
        LIME_MCP_ENGINE_ROOT: this.root,
        LIME_MCP_ENGINE_ROLE: this.role,
        LIME_MCP_ENGINE_CAP_MB: String(this.capMb),
        // An installed app's own Open CASCADE, unless the client chose another.
        ...(occt ? { LIME_OCCT_BRIDGE: occt } : {}),
      },
      serialization: "advanced",
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    });
    children.add(child);
    // --- R-C. The engine writes one line before it ends itself over the memory cap; the rest is passed on.
    let memoryMb: number | undefined;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      const at = chunk.indexOf(MEMORY_CAP_MARK);
      if (at >= 0) memoryMb = Number.parseFloat(chunk.slice(at + MEMORY_CAP_MARK.length)) || 0;
      process.stderr.write(chunk);
    });
    child.on("message", (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      if (process.env.LIME_PLATE_RETRY_TRACE && process.env.LIME_PLATE_RETRY_TRACE !== "0") {
        process.stderr.write(`plate-retry phase=hop where=parent-recv wall_ms=${Date.now()} mono_us=${Number(process.hrtime.bigint() / 1000n)}\n`);
      }
      if (generation !== this.generation) return;
      if (msg.id === -1) {
        fail(new ProtocolError(msg.error || "The in-process engine did not load."));
        return;
      }
      const slot = this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      if (msg.ok) slot.resolve(msg.result);
      else slot.reject(new ProtocolError(msg.error || "The engine call failed."));
    });
    const fail = (err: Error) => {
      if (generation !== this.generation) return;
      this.failed = err;
      for (const slot of this.pending.values()) slot.reject(err);
      this.pending.clear();
    };
    child.on("error", (err) => fail(err instanceof ProtocolError ? err : new ProtocolError(err.message)));
    child.on("exit", (code, signal) => {
      children.delete(child);
      if (generation !== this.generation || this.failed) return;
      // The memory cap's line can still be in the pipe when the exit arrives.
      let told = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const tell = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (told || generation !== this.generation || this.failed) return;
        told = true;
        fail(new EngineStopped(this.role, stopReason(code, signal, memoryMb)));
      };
      if (child.stdout && !child.stdout.readableEnded) {
        child.stdout.once("end", tell);
        // Keep the loop alive while a caller is awaiting this worker; clear immediately once stdout ends.
        timer = setTimeout(tell, 200);
        if (this.pending.size === 0) timer.unref();
      } else tell();
    });
    // An idle engine does not keep the server alive; the stdio loop does.
    child.unref();
    child.channel?.unref();
    return child;
  }

  call(method: string, arg = "", bytes?: Uint8Array): Promise<unknown> {
    // Spawn lazily on first call, and respawn after a load failure so an engine built or installed later is found.
    if (!this.child) this.child = this.spawn();
    else if (this.failed) this.respawn();
    const child = this.child;
    return new Promise((resolve, reject) => {
      const id = this.seq;
      this.seq += 1;
      if (this.pending.size === 0) {
        child.ref();
        child.channel?.ref();
      }
      this.pending.set(id, {
        resolve: (value) => {
          this.settled();
          resolve(value);
        },
        reject: (err) => {
          this.settled();
          reject(err);
        },
      });
      if (method === "modelTree" && process.env.LIME_PLATE_RETRY_TRACE && process.env.LIME_PLATE_RETRY_TRACE !== "0") {
        process.stderr.write(`plate-retry phase=hop where=parent-send wall_ms=${Date.now()} mono_us=${Number(process.hrtime.bigint() / 1000n)}\n`);
      }
      child.send({ id, method, arg, bytes });
    });
  }

  private settled(): void {
    if (this.pending.size === 0) {
      this.child?.unref();
      this.child?.channel?.unref();
    }
  }

  private respawn(): void {
    this.generation += 1;
    this.failed = null;
    if (this.child) {
      children.delete(this.child);
      this.child.kill("SIGKILL");
    }
    this.child = this.spawn();
  }

  /** Kill a runaway engine process. The next call loads a fresh one. Pending calls are rejected. */
  restart(): void {
    const previous = this.child;
    this.generation += 1;
    this.failed = null;
    const stopped = [...this.pending.values()];
    this.pending.clear();
    if (previous) {
      previous.kill("SIGKILL");
      children.delete(previous);
      this.child = null;
    }
    for (const slot of stopped) slot.reject(new ProtocolError("The modeler was restarted."));
  }
}

/**
 * The same addon, called from child processes so a long preview or slice
 * poll does not stop the stdio loop answering ping. Mesh preview and model
 * edits each have their own process, so a stuck tessellation can be killed
 * without losing the slicer or the open model trees. Each worker spawns lazily
 * on its first call so startup stays fast and unused roles cost no memory.
 */
export function loadEngineWorker(root: string): Engine {
  const slice = new EngineWorker(root, "slice");
  const model = new EngineWorker(root, "model");
  const preview = new EngineWorker(root, "preview");
  const renderer = new EngineWorker(root, "raytrace");
  let renderQueue = Promise.resolve();
  return {
    version: () => slice.call("version") as Promise<string>,
    occt: () => slice.call("occt").then((value) => value === true) as Promise<boolean>,
    where: () => slice.call("enginePath").then((value) => JSON.parse(String(value)) as { path: string; installed: boolean }),
    meshPreview: (body, bytes) => preview.call("meshPreview", body, bytes) as Promise<string>,
    modelTree: (body) => model.call("modelTree", body) as Promise<string>,
    sliceStart: (body, bytes) => slice.call("sliceStart", body, bytes) as Promise<string>,
    slicePoll: (id) => slice.call("slicePoll", id) as Promise<string>,
    slicePollWire: (id) => slice.call("slicePollWire", id) as Promise<string>,
    sliceGcode: (id) => slice.call("sliceGcode", id) as Promise<string>,
    sliceCancel: (id) => slice.call("sliceCancel", id) as Promise<string>,
    calibrate: (body) => slice.call("calibrate", body) as Promise<string>,
    pareto: (body) => slice.call("pareto", body) as Promise<string>,
    simStudy: (body) => slice.call("simStudy", body) as Promise<string>,
    async raytrace(body, meshes, signal) {
      // Queue in the parent, so killing a running native call never drops another request waiting in the same worker.
      signal?.throwIfAborted();
      let active = false;
      const task = renderQueue.then(() => {
        signal?.throwIfAborted();
        active = true;
        return renderer.call("raytrace", body, meshes) as Promise<string>;
      });
      const finish = () => { active = false; };
      renderQueue = task.then(finish, finish);
      if (!signal) return task;
      return new Promise<string>((resolve, reject) => {
        const cancel = () => {
          if (active) renderer.restart();
          reject(signal.reason);
        };
        signal.addEventListener("abort", cancel, { once: true });
        void task.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
      });
    },
    // The planner runs on a thread of its own in the slicer's process: start, poll and cancel each answer at once.
    ribPlanStart: (body) => slice.call("ribPlanStart", body) as Promise<string>,
    ribPlanPoll: (id) => slice.call("ribPlanPoll", id) as Promise<string>,
    ribPlanCancel: (id) => slice.call("ribPlanCancel", id) as Promise<string>,
    // A SketchUp read is a job on a thread of the mesh preview's process, which a runaway read can be stopped with: its
    // memory cap ends that process and leaves the slicer and the modeler. Start, poll and cancel each answer at once.
    skpStart: (body, bytes) => preview.call("skpStart", body, bytes) as Promise<string>,
    skpPoll: (id) => preview.call("skpPoll", id) as Promise<string>,
    skpCancel: (id) => preview.call("skpCancel", id) as Promise<string>,
    resetModeler: () => model.restart(),
    resetPreview: () => preview.restart(),
  };
}

/** A closed box as a lime-solid-2 reply. Face 2 is +X. */
function boxSolid(min: number[], max: number[], volume: number, id = 0): { wire: Record<string, unknown>; positions: Float32Array } {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const c = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads = [
    [4, 5, 6, 7],
    [0, 3, 2, 1],
    [1, 2, 6, 5],
    [0, 4, 7, 3],
    [3, 7, 6, 2],
    [0, 1, 5, 4],
  ];
  const normals = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  const positions = new Float32Array(quads.length * 18);
  const triangles = new Uint32Array(quads.length * 2);
  quads.forEach((quad, face) => {
    const corner = (index: number) => c[quad[index]!]!;
    const write = (tri: number, a: number[], b: number[], d: number[]) => {
      const at = (face * 2 + tri) * 9;
      positions.set([...a, ...b, ...d], at);
      triangles[face * 2 + tri] = face;
    };
    write(0, corner(0), corner(1), corner(2));
    write(1, corner(0), corner(2), corner(3));
  });
  const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const edgePoints = new Float32Array(edges.length * 6);
  edges.forEach((edge, index) => {
    edgePoints.set([...c[edge[0]!]!, ...c[edge[1]!]!], index * 6);
  });
  const edgeOffsets = new Uint32Array(edges.length + 1);
  for (let i = 0; i < edgeOffsets.length; i += 1) edgeOffsets[i] = i * 2;
  const wire = {
    format: "lime-solid-2",
    id,
    volumeMm3: volume,
    solid: true,
    fingerprint: { volumeMm3: volume, faces: 6, edges: 12 },
    positions: Buffer.from(positions.buffer).toString("base64"),
    triangles: Buffer.from(triangles.buffer).toString("base64"),
    faces: normals.map((normal) => ({ areaMm2: 1, normal })),
    edgeLengths: edges.map(() => 1),
    edgePoints: Buffer.from(edgePoints.buffer).toString("base64"),
    edgeOffsets: Buffer.from(edgeOffsets.buffer).toString("base64"),
  };
  return { wire, positions };
}

const SOLID_MARK = "lime-mcp-solid ";

/** The plate mesh a committed solid's STEP names, or a 20 mm cube. */
function positionsFromPreview(body: string): Float32Array {
  try {
    const asked = JSON.parse(body) as { dataB64?: string; filename?: string };
    if (asked.filename && /overhang_ledge/i.test(asked.filename)) {
      return boxSolid([10, -4, 0], [40, 16, 8], 8000).positions;
    }
    const baseName = asked.filename?.split(/[\\/]/).pop() ?? "";
    if (baseName.toLowerCase() === "two-shells.stl") {
      const left = boxSolid([0, 0, 0], [10, 10, 10], 1000).positions;
      const right = boxSolid([40, 0, 0], [50, 10, 10], 1000).positions;
      const both = new Float32Array(left.length + right.length);
      both.set(left, 0);
      both.set(right, left.length);
      return both;
    }
    if (asked.dataB64) {
      const raw = Buffer.from(asked.dataB64, "base64");
      // A binary STL reads as it is: a committed solid's plate mesh is one.
      if (raw.length >= 84 && raw.length === 84 + raw.readUInt32LE(80) * 50) {
        const count = raw.readUInt32LE(80);
        const out = new Float32Array(count * 9);
        for (let t = 0; t < count; t += 1) for (let k = 0; k < 9; k += 1) out[t * 9 + k] = raw.readFloatLE(84 + t * 50 + 12 + k * 4);
        return out;
      }
      const text = raw.toString("utf8");
      const at = text.indexOf(SOLID_MARK);
      if (at >= 0) {
        const encoded = text.slice(at + SOLID_MARK.length).split(/\s/)[0] ?? "";
        const bytes = Buffer.from(encoded, "base64");
        return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
      }
      if (asked.filename && /-shell-\d+\.stl$/i.test(asked.filename)) {
        const decoded = stlPositions(raw);
        if (decoded) return decoded;
      }
    }
  } catch {
    // A mesh that is not one of our STEP notes previews as the cube.
  }
  return boxSolid([0, 0, 0], [20, 20, 20], 8000).positions;
}

/** Triangles in a binary STL. Anything else is left to the stand-in cube. */
function stlPositions(bytes: Buffer): Float32Array | null {
  if (bytes.length < 84) return null;
  const count = bytes.readUInt32LE(80);
  if (count < 1 || bytes.length < 84 + count * 50) return null;
  const positions = new Float32Array(count * 9);
  for (let tri = 0; tri < count; tri += 1) {
    const base = 84 + tri * 50 + 12;
    for (let v = 0; v < 9; v += 1) positions[tri * 9 + v] = bytes.readFloatLE(base + v * 4);
  }
  return positions;
}

/** One `;LAYER:` line per returned layer, so a summary can be checked against the file. */
export const FAKE_LAYER_SECONDS = [6, 6];

export function fakeSliceGcode(extra = ""): string {
  const moves = FAKE_LAYER_SECONDS.map((_, index) => `;LAYER:${index}\nG1 X${index} Y0 E0.1`).join("\n");
  return `; generated by Lime Slice — FDM strategy blender\n${moves}\n; TIME:12.0s FILAMENT_MM:100.00 FILAMENT_G:0.300\n${extra}\n`;
}

/** Layer 0 of the stand-in: a skirt and a 20 mm square, in the same columns the app decodes. */
const FAKE_LAYER_PATHS = encodePaths([
  { kind: "skirt", pts: [[-3, -3], [23, -3], [23, 23], [-3, 23], [-3, -3]], width: 0.45, speed: 30, effectiveSpeed: 30 },
  { kind: "outer", pts: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]], width: 0.45, speed: 40, effectiveSpeed: 40 },
]);

const FAKE_SKELETON = {
  id: [1, 2],
  tree: [1, 1],
  into: [0, 1],
  live: [1, 1],
  siteX: [20, 22],
  siteY: [0, 0],
  siteZ: [8, 4],
  start: [0, 2, 4],
  xs: [20, 20, 22, 22],
  ys: [0, 0, 0, 0],
  zs: [8, 0, 4, 0],
  rs: [0.4, 1, 0.3, 0.6],
};

interface KeptSolid {
  volume: number;
  positions: Float32Array;
  min: number[];
  max: number[];
}

/**
 * A split to print on the stand-in's box: every cut is square to an axis, and the box falls into the boxes between the
 * cuts, in the kernel's order (the first cut's axis outermost, negative side first). Null when a cut misses the box.
 */
function partitioned(prior: KeptSolid, op: { cuts?: { origin?: number[]; normal?: number[] }[] }): KeptSolid[] | null {
  const stops = new Map<number, number[]>();
  for (const cut of op.cuts ?? []) {
    const normal = cut.normal ?? [0, 0, 1];
    const axis = [0, 1, 2].reduce((best, i) => (Math.abs(normal[i] ?? 0) > Math.abs(normal[best] ?? 0) ? i : best), 0);
    const at = cut.origin?.[axis] ?? 0;
    if (!(at > (prior.min[axis] ?? 0) && at < (prior.max[axis] ?? 0))) return null;
    stops.set(axis, [...(stops.get(axis) ?? []), at].sort((a, b) => a - b));
  }
  let boxes: { min: number[]; max: number[] }[] = [{ min: [...prior.min], max: [...prior.max] }];
  for (const [axis, at] of [...stops].reverse()) {
    const bounds = [prior.min[axis] ?? 0, ...at, prior.max[axis] ?? 0];
    boxes = bounds.slice(1).flatMap((hi, k) => boxes.map((box) => {
      const min = [...box.min];
      const max = [...box.max];
      min[axis] = bounds[k]!;
      max[axis] = hi;
      return { min, max };
    }));
  }
  const whole = [0, 1, 2].reduce((v, i) => v * ((prior.max[i] ?? 0) - (prior.min[i] ?? 0)), 1) || 1;
  return boxes.map(({ min, max }) => {
    const volume = (prior.volume * [0, 1, 2].reduce((v, i) => v * ((max[i] ?? 0) - (min[i] ?? 0)), 1)) / whole;
    return { volume, positions: boxSolid(min, max, volume).positions, min, max };
  });
}

/** What the stand-in makes of an op: a scale, a hole's mark, a box cut that cleaves the part in two, or a group's steps in order. */
function applied(prior: KeptSolid, op: { kind?: string; factor?: number; op?: string; primitive?: string; origin?: number[]; size?: number[]; steps?: unknown[]; point?: number[]; turn?: number[] } | undefined): KeptSolid {
  // --- A9. A group is the steps that landed, walked from the shape before them. Touch and lost-fuse checks stay on the outer op. ---
  if (op?.kind === "group" && Array.isArray(op.steps)) {
    let solid = prior;
    for (const step of op.steps) {
      if (step && typeof step === "object") solid = applied(solid, step as { kind?: string });
    }
    return solid;
  }
  const next: KeptSolid = { volume: prior.volume, positions: new Float32Array(prior.positions), min: [...prior.min], max: [...prior.max] };
  if (op?.kind === "scale" && typeof op.factor === "number") {
    const factor = op.factor;
    for (let i = 0; i < next.positions.length; i += 1) next.positions[i] = (next.positions[i] ?? 0) * factor;
    next.min = next.min.map((value) => value * factor);
    next.max = next.max.map((value) => value * factor);
    next.volume *= factor ** 3;
  } else if (op?.kind === "setOrigin" && Array.isArray(op.point)) {
    // --- docs/plan-kicad-parts.md D7. The same solid moved and turned in its own frame, as the kernel does it.
    next.positions = setOriginPositions(prior.positions, op.point, Array.isArray(op.turn) ? op.turn : [0, 0, 0]);
    const box = setOriginBox(prior, op.point, Array.isArray(op.turn) ? op.turn : [0, 0, 0]);
    next.min = box.min;
    next.max = box.max;
  } else if (op?.kind === "hole") {
    next.volume = Math.max(1, next.volume - 100);
    const z = (next.max[2] ?? 0) + 0.2;
    const x0 = next.min[0] ?? 0;
    const y0 = next.min[1] ?? 0;
    // A closed tetrahedron whose one corner is the part's own, so the mark stays one piece with it and the mesh closes.
    const a = [x0, y0, z - 0.2];
    const b = [x0, y0 + 6, z];
    const c = [x0 + 6, y0, z];
    const d = [x0 + 2, y0 + 2, z + 0.4];
    const mark = Float32Array.from([...a, ...b, ...c, ...a, ...d, ...b, ...b, ...d, ...c, ...c, ...d, ...a]);
    // One mark is enough: a second hole's mark on the first would share its edges, which no real hole does.
    const marked = (() => {
      for (let t = 0; t + 9 <= next.positions.length; t += 9) if (mark.every((v, i) => i >= 9 || next.positions[t + i] === v)) return true;
      return false;
    })();
    if (!marked) {
      const extra = new Float32Array(next.positions.length + 36);
      extra.set(next.positions);
      extra.set(mark, next.positions.length);
      next.positions = extra;
    }
  } else if (op?.kind === "boolean" && op.op === "cut" && op.primitive === "box" && op.origin && op.size) {
    const [ox, oy, oz] = op.origin as [number, number, number];
    const [sx, sy, sz] = op.size as [number, number, number];
    const spans = oy <= next.min[1]! && oy + sy >= next.max[1]! && oz <= next.min[2]! && oz + sz >= next.max[2]!;
    if (spans && ox > next.min[0]! && ox + sx < next.max[0]!) {
      const left = boxSolid(next.min as [number, number, number], [ox, next.max[1]!, next.max[2]!], 1).positions;
      const right = boxSolid([ox + sx, next.min[1]!, next.min[2]!], next.max as [number, number, number], 1).positions;
      next.positions = new Float32Array(left.length + right.length);
      next.positions.set(left, 0);
      next.positions.set(right, left.length);
      next.volume = Math.max(1, next.volume - sx * (next.max[1]! - next.min[1]!) * (next.max[2]! - next.min[2]!));
    }
  }
  return next;
}

/** A stand-in for scripted tests. It does not slice. A committed STEP round-trips its mesh. */
/** What the fake engine answers for `partHold`: two patches of unheld part beads. */
export const FAKE_PART_HOLD = {
  partMm: 1234.56,
  noBeadUnderMm: 80.04,
  unheldMm: 61.25,
  danglingMm: 40.5,
  bridgedMm: 9.87,
  longestSpanMm: 8.24,
  patches: 2,
  largest: [
    { mm: 50.04, danglingMm: 38.2, bridgedMm: 0, longestSpanMm: 8.24, layers: [12, 13], at: [10.123, 20.456, 2.6], first: [[10.123, 20.456, 2.6], [14.5, 20.456, 2.6]] },
    { mm: 11.21, danglingMm: 2.3, bridgedMm: 9.87, longestSpanMm: 2.36, layers: [30, 30], at: [1, 2, 6.2], first: [[1, 2, 6.2]] },
  ],
  worstLayers: [
    { layer: 12, at: [10.123, 20.456, 2.6], mm: 41.04, bridgedMm: 0, kind: "solid" },
    { layer: 30, at: [1, 2, 6.2], mm: 11.21, bridgedMm: 9.87, kind: "top" },
  ],
};

/**
 * LIME_MCP_FAKE_DAMAGE=1: a cut that Open CASCADE builds wrong, as it did on an imported ribbed part. The result,
 * probed or applied, carries a chain of blocks beside the part, each meeting the next only along an edge; its volume
 * is the cut's as reported.
 */
function damagedCut(prior: { max: number[] }, next: { volume: number; positions: Float32Array; min: number[]; max: number[] }, op: object | undefined) {
  if (process.env.LIME_MCP_FAKE_DAMAGE !== "1" || (op as { op?: unknown } | undefined)?.op !== "cut") return next;
  const [x, y, z] = [prior.max[0] ?? 20, prior.max[1] ?? 20, 0];
  const blocks = [0, 1, 2, 3, 4, 5].map((i) => boxSolid([x + 5 + i * 2, y + 5 + i * 2, z], [x + 7 + i * 2, y + 7 + i * 2, z + 2], 8).positions);
  const both = new Float32Array(next.positions.length + blocks.reduce((sum, b) => sum + b.length, 0));
  both.set(next.positions, 0);
  let at = next.positions.length;
  for (const b of blocks) {
    both.set(b, at);
    at += b.length;
  }
  return { ...next, positions: both };
}

export function fakeEngine(): Engine & { lastSlice: string; calls: string[]; opens: Record<string, unknown>[]; lastProbe: unknown; lastProbeBody: unknown; lastFind: unknown; resets: number; previewResets: number; folds: number } {
  const jobs = new Map<number, { status: string; body: string; polls: number }>();
  const kept = new Map<string, KeptSolid>();
  // --- A9. One solid per history node, so goto restores that step instead of a fresh cube. ---
  const atNode = new Map<string, Map<number, KeptSolid>>();
  const cloneSolid = (solid: KeptSolid): KeptSolid => ({ volume: solid.volume, positions: new Float32Array(solid.positions), min: [...solid.min], max: [...solid.max] });
  const keepNode = (key: string, id: number, solid: KeptSolid) => {
    let map = atNode.get(key);
    if (!map) {
      map = new Map();
      atNode.set(key, map);
    }
    map.set(id, cloneSolid(solid));
  };
  let next = 0;
  const remember = (key: string, solid: KeptSolid, id = 0) => {
    kept.set(key, solid);
    const count = solid.positions.length / 9;
    const triangles = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) triangles[i] = i < 12 ? Math.floor(i / 2) : 0;
    const edges = 12;
    const [x0, y0, z0] = solid.min;
    const [x1, y1, z1] = solid.max;
    const corners = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    const pairs = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    const edgePoints = new Float32Array(edges * 6);
    pairs.forEach((pair, index) => {
      edgePoints.set([...(corners[pair[0]!] ?? [0, 0, 0]), ...(corners[pair[1]!] ?? [0, 0, 0])], index * 6);
    });
    const edgeOffsets = new Uint32Array(edges + 1);
    for (let i = 0; i < edgeOffsets.length; i += 1) edgeOffsets[i] = i * 2;
    const positions = Buffer.from(solid.positions.buffer, solid.positions.byteOffset, solid.positions.byteLength);
    return {
      format: "lime-solid-2",
      id,
      volumeMm3: solid.volume,
      solid: true,
      fingerprint: { volumeMm3: solid.volume, faces: 6, edges },
      positions: positions.toString("base64"),
      triangles: Buffer.from(triangles.buffer).toString("base64"),
      faces: [
        { areaMm2: 1, normal: [0, 0, 1] },
        { areaMm2: 1, normal: [0, 0, -1] },
        { areaMm2: 1, normal: [1, 0, 0] },
        { areaMm2: 1, normal: [-1, 0, 0] },
        { areaMm2: 1, normal: [0, 1, 0] },
        { areaMm2: 1, normal: [0, -1, 0] },
      ],
      edgeLengths: pairs.map((pair) => {
        const a = corners[pair[0]!] ?? [0, 0, 0];
        const b = corners[pair[1]!] ?? [0, 0, 0];
        return Math.hypot((b[0] ?? 0) - (a[0] ?? 0), (b[1] ?? 0) - (a[1] ?? 0), (b[2] ?? 0) - (a[2] ?? 0)) || 1;
      }),
      edgePoints: Buffer.from(edgePoints.buffer).toString("base64"),
      edgeOffsets: Buffer.from(edgeOffsets.buffer).toString("base64"),
    };
  };
  const engine = {
    lastSlice: "",
    calls: [] as string[],
    /** Every open's request, so a test can tell a whole-history rebuild (it carries `nodes`) from a first open. */
    opens: [] as Record<string, unknown>[],
    /** Trees a reset dropped: a call on one fails until it is opened again, as the real modeler's do. */
    lost: new Set<string>(),
    lastProbe: null as unknown,
    lastProbeBody: null as unknown,
    /** --- Print transitions, auto-find: the last transitionFind request. */
    lastFind: null as unknown,
    resets: 0,
    previewResets: 0,
    /** Composite runs the engine folded into a group without building it again. */
    folds: 0,
    hung: false,
    version: () => appVersion(),
    occt: () => true,
    meshPreview: async (body: string, bytes?: Uint8Array) => {
      const block = Number(process.env.LIME_MCP_FAKE_BLOCK_MS ?? 0);
      if (block > 0) await new Promise((resolve) => setTimeout(resolve, block));
      const text = withMesh(body, bytes);
      const asked = JSON.parse(text) as { filename?: string };
      const positions = positionsFromPreview(text);
      return JSON.stringify({
        triangles: positions.length / 9,
        min: [0, 0, 0],
        max: [20, 20, 20],
        seatMm: 0,
        positionsB64: Buffer.from(positions.buffer).toString("base64"),
        filename: asked.filename ?? "mesh.stl",
      });
    },
    slowing: false,
    modelTree: (body: string): string | Promise<string> => {
      // A request that starts with the timing marker (recipe_run {profile}) is answered with `kernelUs` added: fixed
      // numbers by call, so a test can add them up. The mesh is counted unless the apply asked for none.
      if (body.startsWith('{"timing":true,')) {
        const unmarked = `{${body.slice('{"timing":true,'.length)}`;
        const plain = JSON.parse(unmarked) as { call?: string; mesh?: boolean };
        const counted = (text: string): string => {
          let reply: Record<string, unknown>;
          try { reply = JSON.parse(text) as Record<string, unknown>; } catch { return text; }
          const boolean = plain.call === "apply" || plain.call === "probe" ? 1500 : 0;
          const mesh = (plain.call === "apply" && plain.mesh !== false) || plain.call === "goto" ? 700 : 0;
          reply.kernelUs = { us: boolean + (boolean ? 200 : 0) + mesh + (mesh ? 100 : 0) + 400, booleanUs: boolean, volumeUs: boolean ? 200 : 0, meshUs: mesh, readoutUs: mesh ? 100 : 0, describeUs: 100, builds: boolean ? 1 : 0, meshes: mesh ? 1 : 0 };
          return JSON.stringify(reply);
        };
        const answer = engine.modelTree(unmarked);
        return typeof answer === "string" ? counted(answer) : answer.then(counted);
      }
      // A slow whole-history open, as a project with no saved solids replays every step.
      const slowOpen = Number(process.env.LIME_MCP_FAKE_OPEN_MS ?? 0);
      if (slowOpen > 0 && !engine.slowing && /"call":"open"/.test(body) && /"nodes":\[\{/.test(body)) {
        return new Promise((resolve) => setTimeout(resolve, slowOpen)).then(() => {
          engine.slowing = true;
          try {
            return engine.modelTree(body);
          } finally {
            engine.slowing = false;
          }
        });
      }
      // A slow kernel for long-call tests: each probe and apply waits this long first.
      const slow = Number(process.env.LIME_MCP_FAKE_MODEL_MS ?? 0);
      if (slow > 0 && !engine.slowing && /"call":"(apply|probe)"/.test(body)) {
        return new Promise((resolve) => setTimeout(resolve, slow)).then(() => {
          engine.slowing = true;
          try {
            return engine.modelTree(body);
          } finally {
            engine.slowing = false;
          }
        });
      }
      const req = JSON.parse(body) as {
        call?: string;
        key?: string;
        op?: { kind?: string; radius?: number; factor?: number; edges?: number[] };
        node?: number;
        parent?: number;
        otherKey?: string;
        pieceKeys?: (string | null)[];
        aIndex?: number;
        bIndex?: number;
        preview?: boolean;
        mesh?: boolean;
        replay?: { id?: number; op?: unknown }[];
        primitive?: { origin?: number[]; size?: number[] };
        filename?: string;
        dataB64?: string;
      };
      engine.calls.push(req.call ?? "open");
      const key = req.key ?? "solid";
      if (!req.call || req.call === "open") {
        engine.opens.push(JSON.parse(body) as Record<string, unknown>);
        engine.lost.delete(key);
      } else if (engine.lost.has(key)) {
        return JSON.stringify({ error: "unknown", missing: [0] });
      }
      // An exact ray is the Open CASCADE bridge. Falling through would replace the solid with a box.
      if (req.call === "surfaceAt") return JSON.stringify({ error: "exact surface_at needs the Open CASCADE bridge" });
      // The exact volume is a real-kernel read. An empty reply leaves the quick volume in place.
      if (req.call === "exactVolume") return JSON.stringify({});
      if (req.call === "probe") {
        engine.lastProbe = req.op ?? null;
        engine.lastProbeBody = req;
      }
      // --- Print transitions, auto-find: a corner whose 2 mm wedge builds, a shorter one that refuses, and a lip whose
      // fix waits for lips; two curved edges counted. The fix's numbers come back in the corner's wedge.
      if (req.call === "transitionFind") {
        engine.lastFind = req;
        const fix = (req as { fix?: { angleDeg?: number; size?: number | "face" } }).fix ?? {};
        const reach = typeof fix.size === "number" ? fix.size : 20;
        const wedge = { edge: 3, case: "corner", path: "chamfer", farFace: 4, nearFace: 1, farDeg: 25, nearDeg: 90, normal: [0, -Math.SQRT1_2, Math.SQRT1_2], angleToLayersDeg: fix.angleDeg ?? 45, reachMm: reach, nearReachMm: reach, farEndMm: 20, volumeMm3: 0.5 * reach * reach * 20 };
        return JSON.stringify({ id: req.node ?? 0, curvedSkipped: 2, curvedEdges: [11, 12], rows: [
          { edge: 7, case: "lip", lengthMm: 20, mid: [10, 20, 10], farFace: 2, nearFace: 5, farDeg: 0, nearDeg: 90, probe: { ok: false, error: "This edge is convex. A corner wedge goes in a concave corner, on the inner side of a bend; a lip under a convex edge comes in a later step." } },
          { edge: 3, case: "corner", lengthMm: 20, mid: [10, 0, 20], farFace: 4, nearFace: 1, farDeg: 25, nearDeg: 90, probe: { ok: true, transition: [wedge] } },
          { edge: 9, case: "corner", lengthMm: 12.5, mid: [0, 10, 20], farFace: 4, nearFace: 0, farDeg: 46, nearDeg: 90, curved: true, probe: { ok: false, error: "The flatter face here already grows at 46.0° to the layers, as steep as the 45° asked, so a wedge adds nothing. A steeper angle makes one." } },
        ] });
      }
      // --- R-C. A loft of more than four sections stops the stand-in kernel as a crash would: its trees are gone.
      const sections = (req.op as { sections?: unknown[] } | undefined)?.sections;
      if (process.env.LIME_MCP_FAKE_STOP_LOFT === "1" && req.op?.kind === "loft" && (req.call === "probe" || req.call === "apply") && Array.isArray(sections) && sections.length > 4) {
        for (const lost of kept.keys()) if (!lost.includes("#")) engine.lost.add(lost);
        return Promise.reject(new EngineStopped("model", stopReason(0xc00000fd, null)));
      }
      // A section of a damaged solid: Open CASCADE never answers, and never looks at its deadline.
      if (process.env.LIME_MCP_HANG_SECTION === "1" && req.call === "section" && !engine.hung) {
        engine.hung = true;
        return new Promise<string>(() => undefined);
      }
      if (process.env.LIME_MCP_HANG_MODEL === "1" && req.op?.kind === "fillet" && (req.call === "probe" || req.call === "apply") && !engine.hung) {
        engine.hung = true;
        return new Promise<string>(() => undefined);
      }
      const fallback = (): KeptSolid => ({ volume: 8000, positions: boxSolid([0, 0, 0], [20, 20, 20], 8000).positions, min: [0, 0, 0], max: [20, 20, 20] });
      // --- docs/plan-native-recipes.md 7.1. A queued box's tool alone (other tools are not modelled here, so they are
      // built in their place), and queued groups stored as one step per op with the last group's solid.
      if (req.call === "toolBox") {
        const op = req.op as { kind?: string; turn?: unknown } | undefined;
        if (op?.kind !== "boolean") return JSON.stringify({ error: "The stand-in builds only primitive tools alone." });
        const box = primitiveBox({ turn: [0, 0, 0], ...(op as object) } as PrimitiveSpec);
        return JSON.stringify({ min: box.min, max: box.max });
      }
      if (req.call === "unfold") {
        const u = req as { last?: number; nodes?: { id: number }[] };
        const solid = atNode.get(key)?.get(u.last ?? -1) ?? kept.get(key);
        const tip = u.nodes?.[u.nodes.length - 1]?.id;
        if (!solid || tip === undefined) return JSON.stringify({ error: "The last group's solid is no longer held" });
        keepNode(key, tip, solid);
        return JSON.stringify({ id: tip, fingerprint: { volumeMm3: solid.volume, faces: 6, edges: 12 } });
      }
      // --- Split to print: the box between the cuts, each piece after the first a tree of its own under its key.
      const cut = (from: KeptSolid) => partitioned(from, req.op as { cuts?: { origin?: number[]; normal?: number[] }[] });
      const startPieces = (rest: KeptSolid[]) => {
        const keys = req.pieceKeys ?? [];
        return rest.map((piece, at) => {
          const pieceKey = keys[at];
          if (!pieceKey) return null;
          atNode.delete(pieceKey);
          keepNode(pieceKey, 0, piece);
          return { ...remember(pieceKey, piece), key: pieceKey, part: at + 2 };
        });
      };
      if (req.op?.kind === "partition" && (req.call === "probe" || req.call === "apply" || req.call === "edit")) {
        const from = atNode.get(key)?.get(req.call === "probe" ? (req.node ?? 0) : (req.parent ?? 0)) ?? kept.get(key) ?? fallback();
        const pieces = cut(from);
        const max = Math.min(24, Math.max(2, Math.round(Number((req.op as { maxPieces?: unknown }).maxPieces ?? 12))));
        const refused = !pieces ? "The plane is outside the part" : pieces.length > max ? `This cut makes ${pieces.length} pieces. Max pieces is ${max}.` : null;
        if (refused || !pieces) return JSON.stringify(req.call === "probe" ? { ok: false, error: refused } : { error: refused });
        const [first, ...rest] = pieces;
        // --- Milestone 5: every placed connector is built; the dowels' pins are a 10 mm cube of their own.
        const placedIds = ((req.op as { cuts?: { connectors?: { on?: boolean; placed?: { id?: string; type?: string }[] } }[] }).cuts ?? []).flatMap((one) => (one.connectors?.on ? (one.connectors.placed ?? []) : []));
        const dowels = placedIds.filter((row) => row.type === "dowel").length;
        const joints = placedIds.length > 0 ? { connectors: { placed: placedIds.map((row) => ({ id: row.id, at: [0, 0, 0], teardrop: false })), dropped: [] }, notes: [] } : {};
        const pinsSolid: KeptSolid | null = dowels > 0 ? { volume: 1000, positions: boxSolid([0, 30, 0], [10, 40, 10], 1000).positions, min: [0, 30, 0], max: [10, 40, 10] } : null;
        if (req.call === "probe") {
          const measure = (solid: KeptSolid) => ({ volumeMm3: solid.volume, solids: 1, shells: 1 });
          return JSON.stringify({ ok: true, ...measure(first!), before: measure(from), parts: pieces.map((piece) => ({ volumeMm3: piece.volume, min: piece.min, max: piece.max })), ...(pinsSolid ? { pins: { volumeMm3: 1000, count: dowels } } : {}), ...joints });
        }
        if ((req.pieceKeys?.length ?? 0) > 0 && rest.length > req.pieceKeys!.length) {
          return JSON.stringify({ error: `This cut makes ${pieces.length} pieces, and keys came for ${req.pieceKeys!.length + 1}.` });
        }
        const replay = req.call === "edit" && Array.isArray(req.replay) ? req.replay : [];
        const tip = replay.length > 0 ? (replay[replay.length - 1]!.id ?? 1) : (req.node ?? 1);
        keepNode(key, req.node ?? 1, first!);
        if (tip !== req.node) keepNode(key, tip, first!);
        const wire = remember(key, first!);
        wire.id = tip;
        const listed = startPieces(rest);
        const pinsKey = (req as { pinsKey?: string }).pinsKey;
        let pinsReply: Record<string, unknown> | null = null;
        if (pinsSolid && pinsKey) {
          atNode.delete(pinsKey);
          keepNode(pinsKey, 0, pinsSolid);
          pinsReply = { ...remember(pinsKey, pinsSolid), key: pinsKey };
        }
        const fields = { parts: pieces.length, ...((req.pieceKeys?.length ?? 0) > 0 ? { pieces: listed } : {}), ...(pinsReply ? { pins: pinsReply } : {}), ...joints };
        if (req.call === "apply") return JSON.stringify({ ...wire, op: req.op, ...fields });
        const steps = [{ id: req.node ?? 1, op: req.op }, ...replay.map((step) => ({ id: step.id, op: step.op }))];
        return JSON.stringify({ ...wire, built: steps.map((step) => ({ id: step.id, op: step.op, fingerprint: wire.fingerprint })), ...fields });
      }
      // --- docs/plan-native-recipes.md 7.1. LIME_MCP_FAKE_QUEUE_MISS=x: a cut at that X changes nothing, as a tool whose
      // box meets the part's but not the part: refused alone, reported as missed inside a queued boolean.
      const missX = process.env.LIME_MCP_FAKE_QUEUE_MISS;
      const misses = (op: unknown) => missX !== undefined && (op as { op?: string } | undefined)?.op === "cut" && (op as { origin?: number[] }).origin?.[0] === Number(missX);
      if (req.call === "probe" && misses(req.op)) return JSON.stringify({ ok: false, error: "The cut does not change the part." });
      const queuedMissed = req.call === "apply" && req.op?.kind === "group" && (req.op as { source?: { kind?: string } }).source?.kind === "queue"
        ? ((req.op as { steps?: unknown[] }).steps ?? []).flatMap((step, index) => (misses(step) ? [index] : []))
        : null;
      if (req.call === "probe") {
        const radius = req.op?.radius ?? 0;
        if (req.op?.kind === "hole" && radius > 8) return JSON.stringify({ ok: false, error: "The hole misses the solid." });
        // A shell wall over 3 mm does not fit the stand-in's smallest feature.
        if (req.op?.kind === "shell" && ((req.op as { thickness?: number }).thickness ?? 0) > 3) return JSON.stringify({ ok: false, error: "This wall is too thick for the part's smallest feature." });
        if (!req.preview) return JSON.stringify({ ok: true });
        const prior = kept.get(key) ?? { volume: 8000, positions: boxSolid([0, 0, 0], [20, 20, 20], 8000).positions, min: [0, 0, 0], max: [20, 20, 20] };
        const shown = remember(`${key}#preview`, damagedCut(prior, applied(prior, req.op), req.op), 0);
        return JSON.stringify({ ok: true, preview: shown });
      }
      if (req.call === "distance") {
        const solid = kept.get(key);
        const a = req.aIndex ?? -1;
        const b = req.bIndex ?? -1;
        const opposite: Record<number, number> = { 0: 1, 1: 0, 2: 3, 3: 2, 4: 5, 5: 4 };
        const axisOf: Record<number, number> = { 0: 2, 1: 2, 2: 0, 3: 0, 4: 1, 5: 1 };
        const axis = axisOf[a] ?? 0;
        const distance = solid && opposite[a] === b ? Math.abs((solid.max[axis] ?? 0) - (solid.min[axis] ?? 0)) : 0;
        return JSON.stringify({ id: req.node ?? 0, distanceMm: distance });
      }
      if (req.call === "apply") {
        const prior = kept.get(key) ?? { volume: 8000, positions: boxSolid([0, 0, 0], [20, 20, 20], 8000).positions, min: [0, 0, 0], max: [20, 20, 20] };
        const nextSolid = damagedCut(prior, applied(prior, req.op), req.op);
        if (req.op?.kind === "split") nextSolid.volume = Math.max(1, prior.volume / 2);
        const fuse = req.op?.kind === "boolean" && (req.op as { op?: string }).op === "fuse";
        // Kernel failures the session must catch: a fuse that hands back only its tool, or a box that meets the part
        // only along an edge.
        if (fuse && process.env.LIME_MCP_FAKE_LOSE_FUSE === "1") nextSolid.volume = 307;
        // A mesher crack too wide to mend: one loose triangle beside the part.
        if (process.env.LIME_MCP_FAKE_OPEN === "1") {
          const [x, y, z] = [prior.max[0] ?? 20, prior.max[1] ?? 20, prior.max[2] ?? 20];
          const open = new Float32Array(nextSolid.positions.length + 9);
          open.set(nextSolid.positions, 0);
          open.set([x + 5, y, z, x + 6, y, z, x + 5, y + 1, z], nextSolid.positions.length);
          nextSolid.positions = open;
        }
        if (fuse && process.env.LIME_MCP_FAKE_TOUCH === "1") {
          // Outside the part's vertical edge nearest the tool, sharing that edge.
          const at = (req.op as { origin?: number[] }).origin ?? [0, 0, 0];
          const pick = (i: number): [number, number] => (Math.abs((at[i] ?? 0) - (prior.min[i] ?? 0)) < Math.abs((at[i] ?? 0) - (prior.max[i] ?? 0)) ? [prior.min[i] ?? 0, -5] : [prior.max[i] ?? 0, 5]);
          const [x1, dx] = pick(0);
          const [y1, dy] = pick(1);
          const touching = boxSolid([Math.min(x1, x1 + dx), Math.min(y1, y1 + dy), prior.min[2] ?? 0], [Math.max(x1, x1 + dx), Math.max(y1, y1 + dy), prior.max[2] ?? 20], 1).positions;
          const both = new Float32Array(nextSolid.positions.length + touching.length);
          both.set(nextSolid.positions, 0);
          both.set(touching, nextSolid.positions.length);
          nextSolid.positions = both;
        }
        // --- A9. Snapshot after the volume changes, so a later goto of this node is this solid. ---
        keepNode(key, req.node ?? 1, nextSolid);
        const wire = remember(key, nextSolid);
        wire.id = req.node ?? 1;
        if (queuedMissed) return JSON.stringify({ ...wire, combined: { tools: ((req.op as { steps?: unknown[] }).steps ?? []).length, failed: [], missed: queuedMissed } });
        if (req.op?.kind === "split" && req.otherKey) {
          const piece = remember(req.otherKey, { ...nextSolid, positions: new Float32Array(nextSolid.positions) });
          return JSON.stringify({ ...wire, other: { ...piece, key: req.otherKey } });
        }
        // An apply that asked for no mesh: the step and its fingerprint (the real bridge's lite reply).
        if (req.mesh === false) return JSON.stringify({ id: wire.id, format: "lime-solid-lite", fingerprint: wire.fingerprint });
        return JSON.stringify(wire);
      }
      if (req.call === "edit") {
        const replay = Array.isArray(req.replay) ? req.replay : [];
        const steps = [{ id: req.node ?? 1, op: req.op }, ...replay.map((step) => ({ id: step.id, op: step.op }))];
        const prior = kept.get(key);
        // --- D9. A hole whose origin is off the stand-in's box misses it: the edit keeps nothing, or with keepBroken
        // the first step that misses is kept broken with the rest, and the tree shows the last step that built.
        const misses = (op: unknown) => {
          const hole = op as { kind?: string; origin?: number[] } | undefined;
          return !!prior && hole?.kind === "hole" && Array.isArray(hole.origin) && [0, 1].some((i) => (hole.origin![i] ?? 0) < (prior.min[i] ?? 0) - 1e-6 || (hole.origin![i] ?? 0) > (prior.max[i] ?? 0) + 1e-6);
        };
        const missed = steps.findIndex((step) => misses(step.op));
        if (missed === 0 && !(req as { keepBroken?: boolean }).keepBroken) return JSON.stringify({ error: "The hole missed this solid" });
        if (missed === 0 && prior) {
          const wire = remember(key, prior);
          wire.id = req.parent ?? 0;
          return JSON.stringify({ ...wire, built: [], broken: { id: steps[0]!.id, error: "The hole missed this solid" } });
        }
        const volume = prior ? Math.max(1, prior.volume / 2) : 500;
        const base = prior ?? { volume, positions: boxSolid([0, 0, 0], [20, 20, 20], volume).positions, min: [0, 0, 0], max: [20, 20, 20] };
        const edited = { ...base, volume, positions: new Float32Array(base.positions) };
        keepNode(key, steps[steps.length - 1]?.id ?? 1, edited);
        const wire = remember(key, edited);
        wire.id = steps[steps.length - 1]?.id ?? 1;
        wire.volumeMm3 = volume;
        wire.fingerprint = { volumeMm3: volume, faces: 6, edges: 12 };
        return JSON.stringify({
          ...wire,
          built: steps.map((step) => ({ id: step.id, op: step.op, fingerprint: wire.fingerprint })),
        });
      }
      if (req.call === "export") {
        const solid = kept.get(key);
        const encoded = solid ? Buffer.from(solid.positions.buffer, solid.positions.byteOffset, solid.positions.byteLength).toString("base64") : "";
        // A `brep` export starts as the real engine's binary solid does; the mark still carries the mesh.
        const head = (req as { format?: string }).format === "brep" ? "LIMEBREP 1 fake 0 *\n" : "ISO-10303-21;\n";
        // --- Split to print: a STEP of a partition's pieces holds one solid for this tree and one for each piece named,
        // each a product of the name sent for it.
        const pieces = (req as { pieces?: unknown[] }).pieces;
        const products = Array.isArray(pieces) ? ((req as { names?: string[] }).names ?? []).map((name, at) => `#${at + 1}=PRODUCT('${name}','${name}','',());\n`).join("") : "";
        const step = `${head}/* ${SOLID_MARK}${encoded} */\n${products}ENDSEC;\n`;
        const bytes = Buffer.from(step, "utf8");
        return JSON.stringify({ bytesBase64: bytes.toString("base64"), byteLength: bytes.length, ...(Array.isArray(pieces) ? { solids: 1 + pieces.length } : {}) });
      }
      if (req.call === "close") return JSON.stringify({ ok: true });
      // --- 3.1 F1. A run folds into one group with the solid its last step left. LIME_MCP_FAKE_NO_FOLD acts as an engine
      // that cannot, so the group is built instead.
      if (req.call === "fold") {
        const solid = kept.get(key);
        if (!solid || process.env.LIME_MCP_FAKE_NO_FOLD === "1") return JSON.stringify({ error: "The last step's solid is no longer held, so the group is built instead" });
        engine.folds += 1;
        keepNode(key, req.node ?? 1, solid);
        const wire = remember(key, cloneSolid(solid));
        wire.id = req.node ?? 1;
        return JSON.stringify(wire);
      }
      // --- A face's outline (I5, picked faces of API 1.2): the box of that face's corners in the asked frame.
      if (req.call === "faceOutline") {
        const solid = (typeof req.node === "number" ? atNode.get(key)?.get(req.node) : undefined) ?? kept.get(key) ?? fallback();
        const face = Number((req as { face?: unknown }).face);
        const frame = ((req as { frame?: number[] }).frame ?? [0, 0, 0, 1, 0, 0, 0, 1, 0]).map(Number);
        const inset = Number((req as { insetMm?: unknown }).insetMm ?? 0) || 0;
        const us: number[] = [];
        const vs: number[] = [];
        for (let tri = 0; tri < 12; tri += 1) {
          if (Math.floor(tri / 2) !== face) continue;
          for (let k = 0; k < 3; k += 1) {
            const at = tri * 9 + k * 3;
            const d = [0, 1, 2].map((axis) => (solid.positions[at + axis] ?? 0) - frame[axis]!);
            us.push(d[0]! * frame[3]! + d[1]! * frame[4]! + d[2]! * frame[5]!);
            vs.push(d[0]! * frame[6]! + d[1]! * frame[7]! + d[2]! * frame[8]!);
          }
        }
        if (us.length === 0) return JSON.stringify({ error: "That face is not on this solid." });
        const [u0, u1, v0, v1] = [Math.min(...us) + inset, Math.max(...us) - inset, Math.min(...vs) + inset, Math.max(...vs) - inset].map((v: number) => roundTo(v, 6)) as [number, number, number, number];
        if (u1 <= u0 || v1 <= v0) return JSON.stringify({ loops: [], regions: [], areaMm2: 0 });
        const outer = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
        const loop = { start: outer[0], segments: [...outer.slice(1), outer[0]].map((to) => ({ kind: "line", to })) };
        return JSON.stringify({ loops: [loop], regions: [{ outer, holes: [] }], areaMm2: roundTo((u1 - u0) * (v1 - v0), 6) });
      }
      if (req.call === "exactVolume") return JSON.stringify({});
      // --- A9. goto returns the solid that node held. A node with no snapshot keeps the current solid. ---
      if (req.call === "goto") {
        const id = typeof req.node === "number" ? req.node : 0;
        const saved = atNode.get(key)?.get(id) ?? kept.get(key);
        const solid = saved ?? { volume: 8000, positions: boxSolid([0, 0, 0], [20, 20, 20], 8000).positions, min: [0, 0, 0], max: [20, 20, 20] };
        return JSON.stringify(remember(key, cloneSolid(solid), id));
      }
      const spec = req.primitive;
      const origin = spec?.origin ?? [0, 0, 0];
      const size = spec?.size && spec.size.some((value) => value > 0) ? spec.size : [20, 20, 20];
      const min = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
      const max = [min[0]! + (size[0] ?? 20), min[1]! + (size[1] ?? 20), min[2]! + (size[2] ?? 20)];
      const volume = Math.abs((max[0]! - min[0]!) * (max[1]! - min[1]!) * (max[2]! - min[2]!)) || 8000;
      const solid = { volume, positions: boxSolid(min, max, volume).positions, min, max };
      // --- A9. A fresh open replaces that tree's snapshots. The root is node 0. ---
      if (!req.call || req.call === "open") {
        atNode.delete(key);
        keepNode(key, 0, solid);
      }
      return JSON.stringify(remember(key, solid));
    },
    sliceStart: (body: string, bytes?: Uint8Array) => {
      engine.lastSlice = withMesh(body, bytes);
      const id = next;
      next += 1;
      jobs.set(id, { status: "running", body, polls: 0 });
      return JSON.stringify({ id });
    },
    slicePoll: (id: string) => {
      const job = jobs.get(Number(id));
      if (!job) return JSON.stringify({ error: "That slice job is not in this session." });
      job.polls += 1;
      const need = Number(process.env.LIME_MCP_POLLS_UNTIL_DONE ?? 1);
      const untilDone = Number.isFinite(need) && need > 0 ? need : 1;
      if (job.status === "running" && job.polls >= untilDone) job.status = "done";
      const request = JSON.parse(job.body) as { layerActions?: { kind?: string; gcode?: string }[]; partHold?: boolean };
      const actions = request.layerActions ?? [];
      const extra = [
        ...actions.filter((action) => action.kind === "customGcode" && action.gcode).map((action) => action.gcode),
        actions.some((action) => action.kind === "filamentChange") ? "M600" : "",
      ].filter((line) => line).join("\n");
      const gcode = fakeSliceGcode(extra);
      return JSON.stringify({
        status: job.status,
        stage: job.status === "done" ? "done" : "toolpaths",
        fraction: job.status === "done" ? 1 : 0.4,
        result: job.status === "done" ? JSON.stringify({
          gcode,
          estimate: {
            seconds: 12,
            filamentMm: 100,
            filamentG: 0.3,
            byFeature: [{ kind: "outer", seconds: 12, filamentMm: 100, filamentG: 0.3 }],
          },
          warnings: [],
          layers: FAKE_LAYER_SECONDS.map((seconds, index) => ({
            z: 0.2 * (index + 1),
            index,
            seconds,
            height: 0.2,
            paths: index === 0 ? FAKE_LAYER_PATHS : encodePaths([]),
          })),
          skeleton: FAKE_SKELETON,
          coverage: [{ z: [4, 8], areaMm2: 40, min: [10, -4], max: [40, 16], outline: [[[10, -4], [40, -4], [40, 16], [10, 16]]] }],
          ...(request.partHold ? { partHold: FAKE_PART_HOLD } : {}),
          mesh: { triangles: 12 },
        }) : undefined,
      });
    },
    sliceCancel: (id: string) => {
      const job = jobs.get(Number(id));
      if (!job) return JSON.stringify({ ok: false, error: "That slice job is not in this session." });
      if (job.status === "running") job.status = "cancelled";
      return JSON.stringify({ ok: true, status: job.status });
    },
    resetModeler: () => {
      engine.resets += 1;
      engine.hung = false;
      for (const key of kept.keys()) if (!key.includes("#")) engine.lost.add(key);
    },
    resetPreview: () => {
      engine.previewResets += 1;
    },
    calibrate: (body: string) => {
      const req = JSON.parse(body) as { kind?: string; start?: number; end?: number; step?: number; bandHeight?: number };
      const start = req.start ?? 0;
      const end = req.end ?? start;
      const step = req.step && req.step > 0 ? req.step : 1;
      const height = req.bandHeight ?? (req.kind === "pa" ? 2 : 5);
      const bands: { index: number; value: number; z0: number; z1: number }[] = [];
      for (let value = start, index = 0; index < 80 && value <= end + step * 0.25; value += step, index += 1) {
        bands.push({ index, value, z0: index * height, z1: (index + 1) * height });
      }
      return JSON.stringify({ bands, gcode: `; ${req.kind ?? "cal"} calibration\n` });
    },
    pareto: () => JSON.stringify([
      { label: "speed", toughness: 0, seconds: 10, filamentG: 0.2, score: 0.2 },
      { label: "mix", toughness: 0.5, seconds: 14, filamentG: 0.28, score: 0.5 },
      { label: "tough", toughness: 1, seconds: 20, filamentG: 0.4, score: 0.9 },
    ]),
    simStudy: () => JSON.stringify({ ok: false, reason: SOLVER_STAND_IN }),
  };
  return engine;
}
