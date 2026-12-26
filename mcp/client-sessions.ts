/**
 * An agent sharing a stdio connection gets a server process of its own. In particular it has its own engine
 * workers, process-wide workspace and PID for lust's slot leases. A second Session in this process would share
 * the slot table, native cancellation and autosave names. Only the outer server speaks on the client's stdio.
 */
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import { autosaveName } from "./autosave.ts";
import { extraLibraries, pluginsDir } from "./plugins.ts";
import { handleRpc, type RpcMessage } from "./protocol.ts";
import type { CallMeta, Session } from "./session.ts";
import { closePrivateWorkspace, createPrivateWorkspace } from "./workspace.ts";

type Reply = Record<string, unknown>;
type Request = { kind: "open" | "close" } | { kind: "rpc"; message: RpcMessage; clientName?: string; token?: string | number };
type Incoming = (Request | { kind: "cancel" }) & { seq: number };
type Outgoing = { seq: number; reply: Reply } | { seq: number; error: string } | { progress: Parameters<NonNullable<Session["onProgress"]>> };

// Each private plate can start several native workers. Bound the total on a shared connection.
const configuredLimit = Number(process.env.LIME_MCP_MAX_SESSIONS);
const MAX_SESSIONS = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 8;

// Even when the default plate is private, give children the original inputs and read-only libraries.
const childEnv = { ...process.env, LIME_MCP_ISOLATED: "1" };

/** Once, at startup in the private process. Never switch directories or environment around an asynchronous call. */
export function privateWorkspace(): void {
  const dir = createPrivateWorkspace();
  // Covers an isolated stdio process, a lost connection and a cancelled session_open.
  process.once("exit", () => closePrivateWorkspace());
  // Keep the existing libraries available for reading. A recipe's keep, its presets and lessons write here only.
  process.env.LIME_PLUGINS_EXTRA = [pluginsDir(), ...extraLibraries().map((row) => row.dir)].join(delimiter);
  process.env.LIME_PLUGINS_DIR = join(dir, "plugins");
}

/**
 * What to say of a private session whose process ended by itself. V8 aborts when it runs out of memory: nothing in that
 * process can answer then. Its plate was autosaved on the way, and stays in its folder.
 */
function endedByItself(workspace: string, pid: number | undefined, code: number | null, signal: string | null): Error {
  const aborted = code === 134 || signal === "SIGABRT";
  const copy = workspace && pid !== undefined ? join(workspace, autosaveName(pid)) : "";
  return new Error(`The private session ended by itself${aborted ? ", most likely out of memory" : ""}. ${copy && existsSync(copy)
    ? `Its plate was autosaved: open a new session and call project_open {path: ${JSON.stringify(copy)}}.`
    : "Open a new session and reopen its saved project."}`);
}

/** One peer. Internal request numbers are independent of the client's JSON-RPC ids and progress tokens. */
class Peer {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, { resolve: (value: Reply) => void; reject: (error: Error) => void }>();
  private seq = 0;
  readonly tasks = new Set<string>();
  private closing = false;
  private stopped = false;
  /** The folder the session opened in. */
  private workspace = "";

  /** `ended` hears that the process is gone, and what to say of it when nobody asked it to go. */
  constructor(server: URL, owner: Session, ended: (error?: Error) => void) {
    const child = this.child = fork(server, ["--session-worker"], {
      execArgv: server.pathname.endsWith(".ts") ? ["--experimental-strip-types", "--no-warnings"] : [],
      env: childEnv,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      serialization: "advanced",
    });
    const fail = (error: Error) => {
      ended(this.closing || this.stopped ? undefined : error);
      this.stop();
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    child.on("error", fail);
    child.once("exit", (code, signal) => fail(endedByItself(this.workspace, child.pid, code, signal)));
    child.on("message", (data: Outgoing) => {
      if ("progress" in data) {
        owner.onProgress?.(...data.progress);
        return;
      }
      if ("error" in data) {
        this.pending.get(data.seq)?.reject(new Error(data.error));
        return;
      }
      const result = data.reply.result as { resultType?: string; taskId?: string } | undefined;
      if (result?.resultType === "task" && result.taskId) this.tasks.add(result.taskId);
      this.pending.get(data.seq)?.resolve(data.reply);
    });
  }

  async request(request: Request, signal?: AbortSignal): Promise<Reply> {
    if (this.closing) throw new Error("This private session is closing.");
    if (request.kind === "close") {
      if (this.pending.size) throw new Error("Wait for this session's active call before closing it.");
      this.closing = true;
    }
    const seq = ++this.seq;
    const cancel = () => { if (this.child.connected) this.child.send({ kind: "cancel", seq }); };
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.pending.set(seq, { resolve, reject });
        this.child.send({ ...request, seq }, (err) => { if (err) reject(err); });
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      });
      if (request.kind === "open" && typeof reply.workspace === "string") this.workspace = reply.workspace;
      if (request.kind === "close" && reply.ok) this.stop();
      return reply;
    } finally {
      this.pending.delete(seq);
      signal?.removeEventListener("abort", cancel);
      if (request.kind === "close" && this.child.connected) this.closing = false;
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.child.connected) this.child.disconnect();
  }
}

/** One bounded set per stdio transport. A stale or mistyped handle must never fall back to the default plate. */
export class ClientSessions {
  private readonly peers = new Map<string, Peer>();
  /** The sessions whose process ended by itself, and what to say of each. */
  private readonly gone = new Map<string, Error>();
  private readonly server: URL;
  private readonly owner: Session;

  constructor(server: URL, owner: Session) {
    this.server = server;
    this.owner = owner;
  }

  async open(signal?: AbortSignal): Promise<Reply> {
    if (this.peers.size >= MAX_SESSIONS) throw new Error(`All ${MAX_SESSIONS} private sessions are in use. Save and close a finished session first.`);
    const session = randomUUID();
    const peer = new Peer(this.server, this.owner, (error) => {
      if (this.peers.delete(session) && error) this.gone.set(session, error);
    });
    this.peers.set(session, peer);
    try {
      const opened = await peer.request({ kind: "open" });
      if (signal?.aborted) throw new Error("Opening the session was cancelled.");
      return { ...opened, session, note: 'Use call {session, tool, args} for every operation here. Save or export before call {tool:"session_close", args:{session}}.' };
    } catch (err) {
      this.peers.delete(session);
      peer.stop();
      throw err;
    }
  }

  private get(id: string): Peer {
    const peer = this.peers.get(id);
    if (!peer) throw this.gone.get(id) ?? new Error("Unknown or closed session. Use the session from session_open on this connection.");
    return peer;
  }

  async close(id: string): Promise<Reply> {
    const reply = await this.get(id).request({ kind: "close" });
    if (reply.ok) this.peers.delete(id);
    return reply;
  }

  forward(id: string, message: RpcMessage, meta?: CallMeta): Promise<Reply> {
    return this.get(id).request({ kind: "rpc", message, clientName: this.owner.clientName, token: meta?.progressToken }, meta?.signal);
  }

  /** A native task is polled by UUID alone. Each agent can have a job_1 under it. */
  taskOwner(taskId: unknown): string | undefined {
    if (typeof taskId === "string") {
      for (const [id, peer] of this.peers) if (peer.tasks.has(taskId)) return id;
    }
    return undefined;
  }

  stop(): void {
    for (const peer of this.peers.values()) peer.stop();
    this.peers.clear();
  }
}

/** Only the forked process runs this. Reuse the normal RPC path for validation, inline images and native tasks. */
export function servePrivate(session: Session): void {
  const active = new Map<number, { controller: AbortController; done: ReturnType<typeof handleRpc> }>();
  let workspace = "";
  const finish = async (listFiles: boolean) => {
    session.flushAutosave();
    await session.autosaveSettled();
    return closePrivateWorkspace(listFiles);
  };
  const send = (data: Outgoing) => { if (process.connected) process.send?.(data); };
  session.onProgress = (job, fraction, stage, token) => {
    if (token !== undefined) send({ progress: [job, fraction, stage, token] });
  };
  const receive = async (request: Incoming) => {
    const { seq } = request;
    if (request.kind === "cancel") {
      active.get(seq)?.controller.abort();
    } else if (request.kind === "rpc") {
      const controller = new AbortController();
      session.clientName = request.clientName;
      const done = handleRpc(session, request.message, { progressToken: request.token, signal: controller.signal });
      active.set(seq, { controller, done });
      try {
        const reply = await done;
        if (!reply) throw new Error("The private session expected a request.");
        send({ seq, reply });
      } finally {
        active.delete(seq);
      }
    } else if (request.kind === "open") {
      privateWorkspace();
      workspace = process.env.LIME_MCP_WORKSPACE ?? "";
      send({ seq, reply: { ok: true, workspace } });
    } else if (session.inflight || session.running || session.workJobs.some((job) => !job.done)) {
      send({ seq, reply: { ok: false, code: "job-running", reason: "Wait for or cancel this session's work before closing it." } });
    } else {
      send({ seq, reply: { ok: true, workspace, files: await finish(true) } });
    }
  };
  process.on("message", (request: Incoming) => {
    void receive(request).catch((err: unknown) => send({ seq: request.seq, error: err instanceof Error ? err.message : "The private session failed." }));
  });
  const shutdown = async () => {
    // Aborting a request moves detachable work to a job. Stop those jobs too, and let a build release its
    // slot only after lust has finished writing the executable.
    for (const { controller } of active.values()) controller.abort();
    await Promise.allSettled(Array.from(active.values(), ({ done }) => done));
    const jobs = session.workJobs.filter((job) => !job.done);
    for (const job of jobs) job.stop.abort();
    await Promise.allSettled(jobs.map((job) => job.settled));
    await finish(false);
  };
  process.once("disconnect", () => { void shutdown().finally(() => process.exit(0)); });
}
