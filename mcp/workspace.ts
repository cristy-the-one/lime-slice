import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, statSync } from "node:fs";
import { mkdir, stat as statFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { ProtocolError } from "./engine.ts";
import { filesUnder } from "./files.ts";

const MESH_EXT = new Set([".stl", ".3mf", ".step", ".stp", ".skp"]);

// Private processes write exclusively in a fresh subdirectory, but can run the caller's existing scripts and plans.
// The original directory is never a fallback for resolveWrite, plugin writes or autosave recovery.
let sharedInputs: string | null = null;
let privateDir: string | undefined;

export function createPrivateWorkspace(): string {
  sharedInputs = workspaceRoot();
  const parent = sharedInputs ? join(sharedInputs, "sessions") : realpathSync(tmpdir());
  if (sharedInputs) {
    mkdirSync(parent, { recursive: true });
    if (!lstatSync(parent).isDirectory()) throw new ProtocolError("The workspace's sessions folder is a link. Choose a workspace with a regular sessions directory.");
  }
  privateDir = mkdtempSync(join(parent, "lime-session-"));
  if (sharedInputs) process.env.LIME_MCP_WORKSPACE = privateDir;
  return privateDir;
}

/** Once after autosave. Only rmdir the directory this process created, never its contents or the shared parent. */
export function closePrivateWorkspace(listFiles = false): string[] {
  const dir = privateDir;
  privateDir = undefined;
  if (!dir) return [];
  try {
    // The operator may have moved the directory or replaced it with a link during the session.
    if (relative(dir, realpathSync(dir)) !== "") return [];
  } catch {
    return [];
  }
  try {
    rmdirSync(dir);
    return [];
  } catch {
    // A nonempty directory stays. Disconnects have no caller to collect a file list.
    return listFiles ? shortList(filesUnder(dir)) : [];
  }
}

/** Past this many files of one folder, a film's frames say, the folder is named with their number. */
const FOLDER_FILES = 12;

function shortList(files: readonly string[]): string[] {
  const folders = new Map<string, string[]>();
  for (const file of [...files].sort()) {
    const own = folders.get(dirname(file));
    if (own) own.push(file);
    else folders.set(dirname(file), [file]);
  }
  return [...folders].flatMap(([folder, own]) => (own.length > FOLDER_FILES ? [`${join(folder, "*")}: ${own.length} files, such as ${basename(own[0]!)}`] : own)).sort();
}

/** For a workspace input, prefer a private file (including the session's own exports) over a shared one. */
export function inputRoot(root: string, path: string): string {
  if (!sharedInputs) return root;
  if (isAbsolute(path)) return inside(root, path) ? root : sharedInputs;
  return existsSync(resolve(root, path)) ? root : sharedInputs;
}

export function meshByteLimit(): number {
  const raw = Number(process.env.LIME_MCP_MESH_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : 256 * 1024 * 1024;
}

/** The directory writes may use. Created only when the operator set it. */
export function workspaceRoot(): string | null {
  const raw = process.env.LIME_MCP_WORKSPACE;
  if (!raw || raw.trim() === "") return null;
  mkdirSync(raw, { recursive: true });
  return realpathSync(raw);
}

/**
 * The same directory as workspaceRoot(). mkdir runs on the thread pool.
 * The path string is realpathSync's, not fs.promises.realpath: on Windows the
 * native one spells a temp directory differently, and autosave paths are compared
 * to the workspace the caller set.
 */
export async function workspaceRootAsync(): Promise<string | null> {
  const raw = process.env.LIME_MCP_WORKSPACE;
  if (!raw || raw.trim() === "") return null;
  await mkdir(raw, { recursive: true });
  return realpathSync(raw);
}

export function requireWorkspace(): string {
  const root = workspaceRoot();
  if (!root) throw new ProtocolError("Set LIME_MCP_WORKSPACE to a directory before saving or exporting.");
  return root;
}

function extensionOf(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".limemachine.json")) return ".limemachine.json";
  if (lower.endsWith(".limeprofile.json")) return ".limeprofile.json";
  const dot = lower.lastIndexOf(".");
  return dot < 0 ? "" : lower.slice(dot);
}

type ReadKind = "mesh" | "lime" | "profile" | "machine" | "footprint";

function resolveInput(path: string, shared = true): string {
  if (!path || path.includes("\0")) throw new ProtocolError("That path is not a file this server can read.");
  const root = process.env.LIME_MCP_WORKSPACE;
  return !isAbsolute(path) && root ? resolve(shared ? inputRoot(root, path) : root, path) : resolve(path);
}

function resolvedFile(full: string, stat: { isFile(): boolean; size: number }, kind: ReadKind): string {
  if (!stat.isFile()) throw new ProtocolError("That path is not a regular file.");
  if (stat.size > meshByteLimit()) throw new ProtocolError("That file is larger than the mesh limit.");
  const ext = extensionOf(full);
  const allowed = kind === "mesh" ? MESH_EXT : kind === "lime" ? new Set([".lime"]) : kind === "profile" ? new Set([".limeprofile.json", ".json"]) : kind === "footprint" ? new Set([".kicad_mod"]) : new Set([".limemachine.json", ".json"]);
  if (!allowed.has(ext)) {
    throw new ProtocolError(kind === "mesh"
      ? "Open an STL, 3MF, STEP or SketchUp file (.stl, .3mf, .step, .stp, .skp). A .lime project uses project_open."
      : kind === "footprint"
      ? "A footprint is a KiCad .kicad_mod file (one footprint from a .pretty library folder)."
      : "That file is not the kind this tool reads.");
  }
  return full;
}

/** A named input mesh or project. Not confined to the workspace. A symlink to a regular file is the file. */
export function resolveRead(path: string, kind: ReadKind): string {
  const full = resolveInput(path);
  let stat;
  try {
    stat = statSync(full);
  } catch {
    throw new ProtocolError(`That file was not found: ${full}`);
  }
  return resolvedFile(full, stat, kind);
}

/** mesh_import's stat, on the thread pool, so a slow stat does not hold the stdio loop. */
export async function resolveReadAsync(path: string, kind: ReadKind): Promise<string> {
  let full = resolveInput(path, false);
  let stat;
  try {
    stat = await statFile(full).catch((err: unknown) => {
      if (!sharedInputs || isAbsolute(path)) throw err;
      full = resolve(sharedInputs, path);
      return statFile(full);
    });
  } catch {
    throw new ProtocolError(`That file was not found: ${full}`);
  }
  return resolvedFile(full, stat, kind);
}

/** A font file for a text: a .ttf, .otf or .ttc, at most 40 MB (the engine's own limit). Read like a mesh, not confined to the workspace. */
export function resolveFont(path: string): string {
  const full = resolveInput(path);
  let stat;
  try {
    stat = statSync(full);
  } catch {
    throw new ProtocolError(`That file was not found: ${full}`);
  }
  if (!stat.isFile()) throw new ProtocolError("That path is not a regular file.");
  if (![".ttf", ".otf", ".ttc"].includes(extensionOf(full))) throw new ProtocolError("This file is not a font Lime Slice can read. Use a TrueType (.ttf) or OpenType (.otf) file.");
  if (stat.size > 40 * 1024 * 1024) throw new ProtocolError("This font file is larger than 40 MB. Pick a smaller one.");
  return full;
}

/** A project or mesh already in the workspace, for the desktop app to open. A path that leaves it is refused. */
export function resolveWorkspaceFile(path: string): string {
  const root = requireWorkspace();
  if (!path || path.includes("\0")) throw new ProtocolError("That path is not a file this server can read.");
  const full = isAbsolute(path) ? resolve(path) : resolve(root, path);
  let real = "";
  try {
    real = realpathSync(full);
  } catch {
    throw new ProtocolError(`That file was not found: ${full}`);
  }
  if (!inside(root, real)) throw new ProtocolError("app_open opens files inside LIME_MCP_WORKSPACE only.");
  if (!statSync(real).isFile()) throw new ProtocolError("That path is not a regular file.");
  const ext = extensionOf(real);
  if (ext !== ".lime" && !MESH_EXT.has(ext)) throw new ProtocolError("That file is not a .lime, .stl, .3mf, .step, .stp or .skp file, so the app does not open it.");
  return real;
}

/** A data file inside the workspace (a plan's steps, say), read as text by the caller. Any extension; at most maxBytes. */
export function resolveWorkspaceData(path: string, maxBytes: number): string {
  if (!path || path.includes("\0")) throw new ProtocolError("That path is not a file this server can read.");
  const root = inputRoot(requireWorkspace(), path);
  const full = isAbsolute(path) ? resolve(path) : resolve(root, path);
  let real = "";
  try {
    real = realpathSync(full);
  } catch {
    throw new ProtocolError(`That file was not found: ${full}`);
  }
  if (!inside(root, real)) throw new ProtocolError("A plan file must be inside LIME_MCP_WORKSPACE.");
  const stat = statSync(real);
  if (!stat.isFile()) throw new ProtocolError("That path is not a regular file.");
  if (stat.size > maxBytes) throw new ProtocolError(`That file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  return real;
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * A write under the workspace. `name` may be a file name or a path.
 * A path that leaves the workspace, including through a symlink, is refused
 * before any directory is created. An existing regular file may be overwritten.
 */
export function resolveWrite(name: string, suffix: string): string {
  const root = requireWorkspace();
  if (!name || name.includes("\0")) throw new ProtocolError("That name cannot be written.");
  const withSuffix = name.toLowerCase().endsWith(suffix) ? name : `${name}${suffix}`;
  const full = resolve(isAbsolute(withSuffix) ? withSuffix : join(root, withSuffix));
  if (!inside(root, full)) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
  const parts = relative(root, full).split(sep).filter((part) => part !== "");
  if (parts.length === 0) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    const next = join(current, parts[i]!);
    const last = i === parts.length - 1;
    let stat: ReturnType<typeof lstatSync> | null = null;
    try {
      stat = lstatSync(next);
    } catch {
      stat = null;
    }
    if (stat?.isSymbolicLink()) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
    if (!stat) {
      if (last) return next;
      mkdirSync(next);
      const real = realpathSync(next);
      if (!inside(root, real)) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
      current = real;
      continue;
    }
    if (last) {
      if (!stat.isFile()) throw new ProtocolError("That name cannot be written.");
      const real = realpathSync(next);
      if (!inside(root, real)) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
      return real;
    }
    if (!stat.isDirectory()) throw new ProtocolError("That name cannot be written.");
    const real = realpathSync(next);
    if (!inside(root, real)) throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
    current = real;
  }
  throw new ProtocolError("Writes stay inside LIME_MCP_WORKSPACE.");
}
