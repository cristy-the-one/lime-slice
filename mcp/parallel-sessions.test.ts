/** Two agents using the same stdio connection. Exercise the four-tool discovery interface through the MCP SDK. */
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const server = process.env.LIME_MCP_SERVER || join(root, "mcp", "server.ts");
const real = process.argv.includes("--occt");
const workspace = mkdtempSync(join(tmpdir(), "lime-parallel-"));
const sessionsDir = join(realpathSync(workspace), "sessions");
let visits = 0;
const desktop = createServer((req, res) => {
  visits++;
  req.resume();
  res.writeHead(204).end();
});
await new Promise<void>((ready) => desktop.listen(0, "127.0.0.1", ready));
const address = desktop.address();
assert.ok(address && typeof address === "object");
const client = new Client({ name: "parallel-agents", version: "1" });
const transport = (isolated = false) => new StdioClientTransport({
  command: process.execPath,
  args: server.endsWith(".mjs") ? [server] : ["--experimental-strip-types", "--no-warnings", server],
  cwd: root,
  env: {
    ...process.env, LIME_MCP_WORKSPACE: workspace, LIME_MCP_FAKE: real ? "0" : "1",
    LIME_MCP_ISOLATED: isolated ? "1" : "0", LIME_MCP_MAX_SESSIONS: "2",
    // concurrentJobs needs a slow Model batch to outlast the reply time and become a job. A save on a busy runner must
    // not: its reply would be a job handle without a path. So the batch takes 3 s against 2 s, and only the shared server
    // has the short time; the standalone ones start no job.
    ...(!real && !isolated ? { LIME_MCP_REPLY_S: "2", LIME_MCP_FAKE_MODEL_MS: "600" } : {}),
    LIME_MCP_BRIDGE: `http://127.0.0.1:${address.port}/`, LIME_MCP_BRIDGE_TOKEN: "test",
  },
  stderr: "pipe",
});

async function call(tool: string, args: Record<string, unknown> = {}, session?: string, progress?: () => void) {
  const reply = await client.callTool({ name: "call", arguments: { tool, args, session } }, undefined, { onprogress: progress });
  const text = (reply.content as { text: string }[])[0]!.text;
  assert.ok(!reply.isError, text);
  return JSON.parse(text) as Record<string, unknown>;
}

async function concurrentJobs(a: string, b: string) {
  const ops = Array.from({ length: 5 }, (_, i) => ({ kind: "boolean", op: "fuse", primitive: "box", corner: [-1.8 + i * 0.7, -0.5, 0.8], dx: 0.5, dy: 1, dz: 1 }));
  const plan = { steps: [{ tool: "model_apply_batch", args: { object: "obj_1", ops } }] };
  let started!: () => void;
  const progress = new Promise<void>((resolve) => { started = resolve; });
  const first = call("plan_run", plan, a, started);
  const second = call("plan_run", plan, b);
  // While the first step is still in the foreground a second writer on its plate must not sneak into the plan.
  await Promise.race([progress, first]);
  const conflict = await call("project_create", { discard: true }, a);
  const jobs = await Promise.all([first, second]);
  assert.equal(conflict.code, "job-running", JSON.stringify(conflict));
  assert.deepEqual(jobs.map((job) => [job.status, job.job]), [["running", "job_1"], ["running", "job_1"]]);
  assert.equal((await call("session_close", { session: a })).code, "job-running");
  const [cancelled, completed] = await Promise.all([
    call("slice_cancel", { job: "job_1" }, a),
    call("slice_wait", { job: "job_1" }, b),
  ]);
  assert.equal(cancelled.ok, false, JSON.stringify(cancelled));
  assert.equal(completed.ok, true, JSON.stringify(completed));
  const steps = async (session: string) => ((await call("model_history", { object: "obj_1" }, session)).nodes as unknown[]).length;
  assert.deepEqual(await Promise.all([steps(a), steps(b)]), [1, 6]);
  const nested = await call("plan_run", { steps: [{ tool: "call", args: { session: b, tool: "project_create", args: { discard: true } } }] }, a);
  assert.equal(nested.code, "plan-step-failed", JSON.stringify(nested));
  assert.match(String(nested.reason), /outer MCP call/);
  console.log("Both agents ran job_1. Cancelling one rolled back only its edits.");
}

async function open() {
  const reply = await call("session_open");
  assert.ok(reply.ok && typeof reply.session === "string" && reply.session, JSON.stringify(reply));
  return reply.session;
}

async function emptySessions() {
  const elsewhere = mkdtempSync(join(workspace, "elsewhere-"));
  symlinkSync(elsewhere, sessionsDir, "junction");
  await assert.rejects(open, /sessions folder/i);
  assert.deepEqual(readdirSync(elsewhere), []);
  unlinkSync(sessionsDir);

  const empty = await call("session_open");
  assert.equal(dirname(String(empty.workspace)), sessionsDir);
  assert.ok(existsSync(String(empty.workspace)));
  const closed = await call("session_close", { session: empty.session });
  assert.equal(closed.ok, true);
  assert.deepEqual(closed.files, []);
  assert.ok(!existsSync(String(empty.workspace)), "close removes the empty directory before replying");

  const standalone = new Client({ name: "standalone", version: "1" });
  let dir: string;
  try {
    await standalone.connect(transport(true));
    const info = await standalone.callTool({ name: "session_info", arguments: {} });
    dir = (JSON.parse((info.content as { text: string }[])[0]!.text) as { workspace: string }).workspace;
    assert.equal(dirname(dir), sessionsDir);
    assert.ok(existsSync(dir));
  } finally {
    await standalone.close();
  }
  assert.ok(!existsSync(dir), "disconnect removes an unused standalone directory");
  console.log("Private sessions refuse a linked parent and remove empty directories on close and disconnect.");
}

/** A private session whose process dies, as one does without memory, says so and where its plate is. */
async function diedByItself() {
  const reply = await call("session_open");
  const dir = String(reply.workspace), session = String(reply.session);
  assert.equal((await call("solid_new", { name: "Kept", primitive: "box", dx: 4, dy: 2, dz: 1 }, session)).object, "obj_1");
  const autosave = () => readdirSync(dir).find((file) => /^autosave-\d+\.lime$/.test(file));
  for (let wait = 0; !autosave() && wait < 100; wait += 1) await new Promise((next) => setTimeout(next, 100));
  const file = autosave();
  assert.ok(file, "a private plate autosaves");
  process.kill(Number(/\d+/.exec(file)![0]), "SIGKILL");
  let said = "";
  for (let wait = 0; !/ended by itself/.test(said) && wait < 100; wait += 1) {
    said = await call("plate_list", {}, session).then(JSON.stringify, String);
    await new Promise((next) => setTimeout(next, 50));
  }
  assert.match(said, /The private session ended by itself\. Its plate was autosaved/);
  const again = await open();
  const opened = await call("project_open", { path: join(dir, file) }, again);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.deepEqual(((await call("plate_list", {}, again)).objects as { name: string }[]).map((obj) => obj.name), ["Kept"]);
  await assert.rejects(() => call("plate_list", {}, "never-opened"), /Unknown or closed session/);
  await call("session_close", { session: again });
  console.log("A private session that dies says so, and its autosaved plate opens in the next one.");
}

// Hosts that launch a server per agent can use ordinary direct tools with automatic isolation.
async function separateClients() {
  const agents = ["Diode", "Switch"].map((name) => new Client({ name, version: "1" }));
  const before = visits;
  const dirs: string[] = [];
  try {
    const saved = await Promise.all(agents.map(async (agent) => {
      await agent.connect(transport(true));
      const direct = async (name: string, args = {}) => {
        const reply = await agent.callTool({ name, arguments: args });
        const text = (reply.content as { text: string }[])[0]!.text;
        assert.ok(!reply.isError, text);
        return JSON.parse(text) as Record<string, unknown>;
      };
      const info = await direct("session_info");
      assert.equal(dirname(String(info.workspace)), sessionsDir);
      dirs.push(String(info.workspace));
      assert.equal((await direct("solid_new", { primitive: "box", dx: 4, dy: 2, dz: 1 })).object, "obj_1");
      const file = await direct("project_save", { name: "same" });
      assert.equal(file.path, join(String(info.workspace), "same.lime"));
      return file.path;
    }));
    assert.notEqual(saved[0], saved[1]);
    assert.equal(visits, before);
  } finally {
    await Promise.all(agents.map((agent) => agent.close()));
  }
  for (const dir of dirs) assert.ok(readdirSync(dir).some((file) => /^autosave-\d+\.lime$/.test(file)), "disconnect flushes the private plate");
  console.log("Two independent MCP clients sharing a workspace kept their own files and autosaves.");
}

// Two variants of the four-lead switch in kicad-check-occt. One shared input footprint, the same draft,
// object handles and STEP name. Only the sources and expected heights differ.
async function switches(a: string, b: string) {
  const footprint = "SW_Lime_4Lead.kicad_mod";
  copyFileSync(join(root, "mcp", "fixtures", "kicad", footprint), join(workspace, footprint));
  const run = async (session: string, height: number) => {
    const path = `switch-${height}.rs`;
    writeFileSync(join(workspace, path), `//! kicad: smd
//! footprint: ${footprint}
use lime_recipe::{ops, Json, Session};
fn main() {
    let mut s = Session::start();
    let body = s.solid_new(ops::cuboid(5.0, 5.0, ${height}.0).set("name", "Case").set("colour", "#1c1c1e")).unwrap();
    s.call("model_place", Json::obj().set("object", body.object.as_str()).set("z", 0.1)).unwrap();
    let feet = [[-3.0, 2.0], [3.0, 2.0], [3.0, -1.5], [-3.0, -1.5]];
    for (i, f) in feet.iter().enumerate() {
        let lead = s.solid_new(ops::cuboid(1.2, 0.8, 0.3).set("name", format!("Pin {}", i + 1).as_str()).set("colour", "#c0c0c0")).unwrap();
        s.attach(&lead, &body, [f[0], f[1], -0.1], [0.0, 0.0, 0.0]).unwrap();
    }
    s.done(&body);
}
`);
    let ran = await call("recipe_run", { path: session === a ? join(workspace, path) : path, name: "switch" }, session);
    for (let poll = 0; ran.status === "running" && poll < 10; poll++) ran = await call("slice_wait", { job: ran.job }, session);
    assert.ok(ran.ok && (ran.kicad as { passed: boolean })?.passed, JSON.stringify(ran).slice(0, 1000));
    const name = "kicad-test/ZBOE.3dshapes/switch.step";
    const out = await call("export", { scope: "assembly", object: "Case", format: "step", name }, session);
    assert.ok(out.ok && existsSync(String(out.path)), JSON.stringify(out));
    const closed = await call("session_close", { session });
    assert.equal(out.path, join(String(closed.workspace), name));
    assert.ok((closed.files as string[]).includes(String(out.path)));
    assert.ok(!existsSync(join(workspace, name)));
    return String(out.path);
  };
  const paths = await Promise.all([run(a, 2), run(b, 4)]);
  assert.notEqual(paths[0], paths[1]);
  // Read back after both writes, so overwriting even the first file would fail this check.
  const heights = await Promise.all(paths.map(async (path) => {
    const file = await call("file_inspect", { path });
    assert.ok(file.ok, JSON.stringify(file));
    return (file.bboxMm as { max: number[] }).max[2];
  }));
  assert.deepEqual(heights, [2.1, 4.1]);
  console.log("Both lust recipes passed their KiCad checks. STEP heights in mm:", heights);
}

try {
  await client.connect(transport());
  if (!real) await emptySessions();
  const [a, b] = await Promise.all([open(), open()]);
  assert.notEqual(a, b);
  await assert.rejects(open, /2 private sessions/);
  const box = (session: string, name: string) => call("solid_new", { name, primitive: "box", dx: 4, dy: 2, dz: 1 }, session);
  const parts = await Promise.all([box(a, "Diode"), box(b, "Switch")]);
  assert.deepEqual(parts.map((part) => part.object), ["obj_1", "obj_1"]);
  const [left, right] = await Promise.all([a, b].map(async (session) => {
    const info = await call("session_info", {}, session);
    assert.equal((info.tandem as { bridge: string }).bridge, "absent");
    const saved = await call("project_save", { name: "part" }, session);
    assert.equal(saved.path, join(String(info.workspace), "part.lime"));
    assert.ok(existsSync(String(saved.path)));
    return String(info.workspace);
  }));
  assert.notEqual(left, right);
  assert.ok(!existsSync(join(workspace, "part.lime")));
  const unsafe = await call("project_save", { name: join(String(right), "other") }, a);
  assert.equal(unsafe.ok, false);
  assert.ok(!existsSync(join(String(right), "other.lime")));
  assert.equal((await call("app_open", {}, b)).code, "tandem-unavailable");
  assert.equal(visits, 0, "private sessions never visit the desktop");
  if (!real) await concurrentJobs(a, b);
  const names = async (session?: string) => ((await call("plate_list", {}, session)).objects as { name: string }[]).map((obj) => obj.name);
  assert.deepEqual(await Promise.all([names(a), names(b), names()]), [["Diode"], ["Switch"], []]);
  // A film's frames are one line of the reply, not thousands.
  mkdirSync(join(left!, "film"));
  for (let k = 1; k <= 20; k += 1) writeFileSync(join(left!, "film", `frame-${String(k).padStart(3, "0")}.png`), "");
  // A directory link in one agent's workspace must not bring the other agent's files into the reply.
  symlinkSync(right!, join(left!, "other"), "junction");
  const closed = await call("session_close", { session: a });
  assert.equal(closed.ok, true);
  const autosave = readdirSync(left!).find((file) => /^autosave-\d+\.lime$/.test(file));
  assert.ok(autosave);
  assert.deepEqual(closed.files, [join(left!, autosave), `${join(left!, "film", "*")}: 20 files, such as frame-001.png`, join(left!, "part.lime")]);
  assert.ok(existsSync(join(left!, "part.lime")));
  await assert.rejects(() => box(a, "Stale"), /session/i);
  await assert.rejects(() => box("missing", "Typo"), /session/i);
  assert.deepEqual(await names(), []);
  assert.deepEqual(await names(b), ["Switch"]);
  const info = await call("session_info");
  assert.equal((info.tandem as { bridge: string }).bridge, "connected");
  assert.ok(visits > 0, "the default session can still use Tandem");
  console.log("Parallel MCP agents keep independent plates and handles.");
  await call("session_close", { session: b });
  if (real) await switches(await open(), await open());
  else {
    await diedByItself();
    await separateClients();
  }
} finally {
  await client.close();
  desktop.close();
  rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
}
