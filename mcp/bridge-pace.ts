/**
 * How often the steps of a run (a recipe's calls, a plan's steps) are shown in the window. Each snapshot is the whole
 * plate as it stands, so one is worth sending only when the window has shown the last: a recipe of 260 parts sent 1,148
 * of them in a minute and a half, 349 MB of which 0.4 % was new, and the window fell minutes behind (found 2026-12-25).
 * A step that is not sent is owed: the next one sent, or the snapshot at the run's end, carries it.
 */
import { bridgeReceipts } from "./bridge-client.ts";

/** The least time between two snapshots of a run: ten a second look live. */
const GAP_MS = 100;
/** A window that takes a snapshot and never answers for it is asked again after this long. */
const LOST_MS = 30_000;
const POLL_MS = 100;

export class BridgePace {
  private waitingFor: number | null = null;
  private notBefore = 0;
  /** A step changed the plate since the window was last told how a finished call left it. */
  stale = false;
  /** A step that changed the plate has not been sent. */
  unsent = false;
  /** Parts a step committed whose history the window has not been sent with that commit. */
  readonly histories = new Set<string>();
  /** Parts a step made on MCP's default spot that the window has not been sent. */
  readonly made = new Set<string>();
  private readonly session: string;
  private readonly receipts: () => Promise<unknown[] | null>;

  constructor(session: string, receipts: () => Promise<unknown[] | null> = bridgeReceipts) {
    this.session = session;
    this.receipts = receipts;
  }

  /** Whether a step may be shown now: the window has answered for the last one shown, and that was a moment ago. */
  ready(): boolean {
    return this.waitingFor === null && performance.now() >= this.notBefore;
  }

  /** What a step that is not sent leaves for the next snapshot to say. */
  owe(tool: string, object: string | null, madeHere: boolean): void {
    this.stale = true;
    this.unsent = true;
    if (!object) return;
    if (tool === "model_commit") this.histories.add(object);
    if (madeHere) this.made.add(object);
  }

  /** A snapshot goes out with all that was owed. */
  paid(): void {
    this.unsent = false;
    this.histories.clear();
    this.made.clear();
  }

  /** Snapshot `seq` of a step went out, built in `buildMs`: no other until the window answers for it. */
  async sent(seq: number, delivered: Promise<boolean>, buildMs: number): Promise<void> {
    this.waitingFor = seq;
    const until = performance.now() + LOST_MS;
    try {
      if (!(await delivered)) return;
      while (performance.now() < until) {
        const rows = await this.receipts();
        // An older window gives no receipts: the gap below is all there is to go by.
        if (rows === null) return;
        // Waiting for the person is an answer to come, not yet one.
        if (rows.some((row) => { const r = row as { session?: unknown; seq?: unknown; outcome?: unknown } | null; return r?.session === this.session && r.seq === seq && r.outcome !== "waiting"; })) return;
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } finally {
      this.waitingFor = null;
      // Building a snapshot takes the run's own time too: never more than a third of it.
      this.notBefore = performance.now() + Math.max(GAP_MS, buildMs * 2);
    }
  }
}
