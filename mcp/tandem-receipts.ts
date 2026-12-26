/**
 * The window's answer to a plate snapshot, in the reply of the call that made it (Tandem feedback 2026-11-09, section 2:
 * a commit answered `ok:true` with "pending" while the window had held the change back, so the agent told the person it
 * was in the app). A call waits up to `RECEIPT_WAIT_MS` for the window's receipt; what has not come by then is given
 * with the next call's reply (`tandemEarlier`). A snapshot nothing received is `no-bridge`, never pending forever.
 *
 * `status` is one of:
 * - `applied`: the window shows MCP's change. `applied-replaced`: it does, over the window's own version of the parts in
 *   `replaced` (a person's edits, or a Model history MCP's does not continue); that version is one Ctrl+Z away there.
 * - `diverged`: applied, and the window kept a person's change to a part this snapshot did not touch.
 * - `waiting`: the person is editing (`reason`: gesture, typing, model-edit); it applies when they finish.
 * - `conflict` (`held`): an older window held parts back. `missing`: it lacked a mesh; the next call resends it.
 * - `failed`, `stale`: the window could not show it, or had newer.
 * - `no-bridge`: no window took the snapshot (`why`). `unconfirmed`: an older window that gives no receipts took it.
 * - `pending`: taken, no answer within the wait; the next reply gives it.
 * - `partial`: the window applied the snapshot, but MCP could not put every changed part in it whole (`notMirrored`, each
 *   with why: `too-large` for the message's mesh bound, `no-shape` for a part with no shape yet). The window keeps its
 *   last version of those and marks its slice stale; the next snapshot tries them again. `no-history` is a part whose
 *   shape is there and whose steps are not, so Model in the window calls it a mesh.
 * - `older-app`: a Model or assembly change, and the window is an app older than the live mirror: it does not take them,
 *   so they show only after a plate change or app_open.
 *
 * `parked` (with any status that shows the snapshot): new parts MCP dropped on the person's parts, which the window put
 * on free plate space as its own Add would, each with its plate offset. The session takes those places (`tandemParked`),
 * so both sides agree; a window older than `tandem-park` sends none and shows the parts where MCP put them.
 */
import { bridgeDelivery, bridgeFeatures, bridgeReceipts } from "./bridge-client.ts";
import type { BridgeLeftOut } from "../src/bridge.ts";

export const RECEIPT_WAIT_MS = 1500;
/** A snapshot the window took but never answered for this long counts as lost: the window went away. */
const LOST_AFTER_MS = 30_000;
const POLL_MS = 100;

/** A new part the window put on free plate space, and its plate offset there. */
export interface TandemParked {
  object: string;
  name: string;
  offset: { x: number; y: number; z: number };
}

interface ReceiptHost {
  readonly bridgeSession: string;
  readonly tandemPending: { seq: number; at: number }[];
  /** Parts a snapshot could not carry, by its sequence number. */
  readonly tandemLeftOut?: ReadonlyMap<number, readonly BridgeLeftOut[]>;
  /** Take the places the window gave new parts of snapshot `seq`; the ids it took. */
  tandemParked?(seq: number, rows: readonly TandemParked[]): string[];
}

type Receipt = { session?: unknown; seq?: unknown; outcome?: unknown; held?: unknown; replaced?: unknown; reason?: unknown; parked?: unknown };

/** The receipt's `parked` rows that read as one: a part, its name, three finite numbers. */
function parkedRows(row: Receipt): TandemParked[] {
  if (!Array.isArray(row.parked)) return [];
  return row.parked.flatMap((raw): TandemParked[] => {
    const item = raw as { object?: unknown; name?: unknown; offset?: { x?: unknown; y?: unknown; z?: unknown } } | null;
    const offset = item?.offset;
    const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
    if (!item || typeof item.object !== "string" || typeof item.name !== "string" || !offset || !finite(offset.x) || !finite(offset.y) || !finite(offset.z)) return [];
    return [{ object: item.object, name: item.name, offset: { x: offset.x, y: offset.y, z: offset.z } }];
  });
}

/** The newest receipt the window wrote for `seq` of this session, or null. */
function receiptFor(receipts: readonly unknown[], session: string, seq: number): Receipt | null {
  for (let at = receipts.length - 1; at >= 0; at -= 1) {
    const row = receipts[at] as Receipt;
    if (row && row.session === session && row.seq === seq) return row;
  }
  return null;
}

/** Outcomes that say the window shows the snapshot: with parts left out of it, they are `partial`. */
const SHOWN = new Set(["applied", "applied-replaced", "diverged", "unconfirmed"]);

/** A receipt as the reply gives it. */
function described(host: ReceiptHost, seq: number, row: Receipt): Record<string, unknown> {
  const replaced = Array.isArray(row.replaced) && row.replaced.length ? row.replaced : null;
  const held = Array.isArray(row.held) && row.held.length ? row.held : null;
  const outcome = String(row.outcome);
  const shown = outcome === "applied" && replaced ? "applied-replaced" : outcome;
  // The window's places for MCP's new parts it moved off the person's: taken here, so plate_list and the next snapshot
  // have them. The session takes each only while its place is still the one this snapshot sent.
  const parkedHere = SHOWN.has(shown) ? parkedRows(row) : [];
  const taken = parkedHere.length && host.tandemParked ? new Set(host.tandemParked(seq, parkedHere)) : new Set<string>();
  const parked = parkedHere.filter((item) => taken.has(item.object));
  const parkedNote = parked.length ? `The window put ${parked.length === 1 ? parked[0]!.name : `${parked.length} new parts (${parked.slice(0, 5).map((item) => item.name).join(", ")})`} on free plate space, off the person's parts; MCP's plate has ${parked.length === 1 ? "it" : "them"} there now (plate_list).` : "";
  const left = host.tandemLeftOut?.get(seq);
  if (left?.length && SHOWN.has(shown)) return partial(seq, left, shown, { ...(replaced ? { replaced } : {}), ...(parked.length ? { parked } : {}) });
  const status = shown;
  const notes: Record<string, string> = {
    "applied-replaced": "Applied live. It replaced the window's own version of the parts in replaced; tell the person: Ctrl+Z in the window puts theirs back.",
    waiting: "The person is editing that part in the window; the change applies when they finish.",
    conflict: "This window held the parts in held back; the rest applied.",
    missing: "The window lacked a mesh; the next call sends it again.",
    failed: "The window could not show this change.",
  };
  const note = [notes[status] ?? "", parkedNote].filter(Boolean).join(" ");
  return {
    seq,
    status,
    ...(replaced ? { replaced } : {}),
    ...(held ? { held } : {}),
    ...(parked.length ? { parked } : {}),
    ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
    ...(note ? { note } : {}),
  };
}

/** The window shows the snapshot, but not the parts in `left`: never "applied" (docs/plan-tandem.md D3). */
function partial(seq: number, left: readonly BridgeLeftOut[], window: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const gone = left.filter((row) => row.why !== "no-history");
  const meshes = left.filter((row) => row.why === "no-history");
  const listed = (rows: readonly BridgeLeftOut[]) => rows.length === 1 ? rows[0]!.name : `${rows.length} parts (${rows.slice(0, 5).map((row) => row.name).join(", ")}${rows.length > 5 ? ", ..." : ""})`;
  const why = gone.some((row) => row.why === "too-large") ? "too large for one live message" : "no shape yet";
  const one = meshes.length === 1;
  return {
    seq,
    status: "partial",
    window,
    notMirrored: left.slice(0, 20).map((row) => ({ object: row.object, name: row.name, why: row.why })),
    notMirroredCount: left.length,
    ...extra,
    note: [
      gone.length ? `The window shows this change except ${listed(gone)}: ${why}. It keeps its last version of ${gone.length === 1 ? "it" : "them"} and its slice is stale; the next change tries again, and app_open shows everything.` : "",
      meshes.length ? `The window shows ${listed(meshes)} as ${one ? "a mesh" : "meshes"}: the shape is right, but ${one ? "its" : "their"} steps did not travel (a split's pieces, or a join to an older app), so Model there cannot edit ${one ? "it" : "them"}. app_open opens the project with the steps its file keeps.` : "",
    ].filter(Boolean).join(" "),
  };
}

function settled(status: unknown): boolean {
  return status !== "pending" && status !== "waiting";
}

/**
 * The window's outcome for snapshot `seq`, waiting up to `waitMs` for it. `sent` says whether a window took it. What is
 * not settled by then (pending, waiting) is remembered for the next reply.
 */
export async function tandemOutcome(host: ReceiptHost, seq: number, sent: Promise<boolean>, waitMs: number, options: { needs?: string } = {}): Promise<Record<string, unknown>> {
  const deadline = Date.now() + waitMs;
  const delivered = await Promise.race([sent, new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(0, waitMs)))]);
  if (delivered === false) return { seq, status: "no-bridge", why: bridgeDelivery().why || "no window took the snapshot" };
  // A Model or assembly change to a window that does not take them: say so now, rather than wait for a receipt.
  if (delivered === true && options.needs && !bridgeFeatures()?.has(options.needs)) {
    return { seq, status: "older-app", note: "The window is an older Lime Slice: it shows Model edits and assembly moves made over MCP only after the next plate change (a commit, a move on the plate) or app_open. Update the app to see them live." };
  }
  let last: Record<string, unknown> = { seq, status: "pending" };
  while (delivered === true) {
    const receipts = await bridgeReceipts();
    if (receipts === null) {
      const left = host.tandemLeftOut?.get(seq);
      last = left?.length ? partial(seq, left, "unconfirmed") : { seq, status: "unconfirmed", note: "The window took the change but gives no receipts (an older app)." };
      break;
    }
    const row = receiptFor(receipts, host.bridgeSession, seq);
    if (row) last = described(host, seq, row);
    if (settled(last.status) || Date.now() + POLL_MS > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  if (!settled(last.status)) {
    host.tandemPending.push({ seq, at: Date.now() });
    if (host.tandemPending.length > 16) host.tandemPending.shift();
    if (last.status === "pending") last.note = "The window has not answered yet; the next reply gives its outcome (tandemEarlier).";
  }
  return last;
}

/**
 * Outcomes of earlier snapshots that were not settled in their own reply, now settled: one receipts read, only while
 * some are open. `except` is this call's own snapshot. Older than `LOST_AFTER_MS` with no answer, or nothing answers:
 * `no-bridge`.
 */
export async function tandemEarlier(host: ReceiptHost, except: number | null): Promise<Record<string, unknown>[]> {
  const open = host.tandemPending.filter((row) => row.seq !== except);
  if (open.length === 0) return [];
  const receipts = await bridgeReceipts();
  const out: Record<string, unknown>[] = [];
  const keep: { seq: number; at: number }[] = host.tandemPending.filter((row) => row.seq === except);
  for (const pending of open) {
    const row = receipts ? receiptFor(receipts, host.bridgeSession, pending.seq) : null;
    const now = row ? described(host, pending.seq, row) : null;
    if (now && settled(now.status)) out.push(now);
    else if (!receipts || Date.now() - pending.at > LOST_AFTER_MS) out.push({ seq: pending.seq, status: "no-bridge", why: receipts ? "the window never answered for this change" : bridgeDelivery().why || "the window is not answering" });
    else keep.push(pending);
  }
  host.tandemPending.splice(0, host.tandemPending.length, ...keep);
  return out;
}
