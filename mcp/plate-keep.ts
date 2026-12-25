/**
 * What the plate's undo steps hold. A step keeps every part whole (its file, its triangles, its solid), and a recipe run
 * again makes each of them anew: 260 parts were 190 MB more a run, up to 32 steps of it, though the run had only moved
 * them (found 2026-12-25). A moment after each step, equal contents become one buffer, and what no part on the plate uses
 * is packed, the oldest first, once it is more than `COLD_LIMIT`. A packed field reads as before: it unpacks when asked.
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { deflateRaw, inflateRawSync } from "node:zlib";

import { inStl, stlPositions } from "../src/mesh-pack.ts";

const deflated = promisify(deflateRaw) as (data: Uint8Array, options: { level: number }) => Promise<Buffer>;
const COLD_LIMIT = 128 * 1024 * 1024;

type Field = "bytes" | "source" | "brep";
/** A part's triangles before its file: they are read back from it. */
const FIELDS: readonly Field[] = ["source", "bytes", "brep"];
export interface KeptRow {
  bytes: Uint8Array;
  source: Float32Array;
  brep?: Uint8Array;
}
type Kept = Uint8Array | Float32Array;

/** A field's buffer when it holds one, not when it is packed: reading it then would unpack it. */
const plain = (row: KeptRow, field: Field): Kept | undefined => Object.getOwnPropertyDescriptor(row, field)?.value as Kept | undefined;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Reads a packed field back, once while it is in use. Made out here, where no unpacked buffer is in reach to be kept. */
function reader(data: Buffer, floats: boolean): () => Kept {
  let read: WeakRef<Kept> | null = null;
  return () => {
    const kept = read?.deref();
    if (kept) return kept;
    const raw = inflateRawSync(data);
    const made = floats ? new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    read = new WeakRef(made);
    return made;
  };
}

/** Triangles read back from the part's own file. */
const fromFile = (row: KeptRow) => () => stlPositions(row.bytes);

function packField(row: KeptRow, field: Field, get: () => Kept): void {
  Object.defineProperty(row, field, { configurable: true, enumerable: true, get });
}

const inItsFile = (row: KeptRow, value: Float32Array): boolean => {
  const file = plain(row, "bytes");
  return file !== undefined && inStl(file as Uint8Array, value);
};

export class PlateKeep {
  private running = false;
  private again = false;
  private readonly digests = new WeakMap<Kept, string>();
  private readonly live: () => readonly KeptRow[];
  private readonly steps: () => readonly { objects: readonly KeptRow[] }[];
  private readonly limit: number;

  constructor(live: () => readonly KeptRow[], steps: () => readonly { objects: readonly KeptRow[] }[], limit = COLD_LIMIT) {
    this.live = live;
    this.steps = steps;
    this.limit = limit;
  }

  /** A step was made: tidy in a moment, never in the way of the call that made it. */
  soon(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    setTimeout(() => {
      void this.tidy().catch((err: unknown) => console.error("lime-mcp: undo steps stay unpacked:", err)).finally(() => {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.soon();
        }
      });
    }, 300).unref();
  }

  async tidy(): Promise<void> {
    await this.share();
    await this.pack();
  }

  private digest(value: Kept): string {
    let text = this.digests.get(value);
    if (!text) {
      text = createHash("sha1").update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).digest("base64");
      this.digests.set(value, text);
    }
    return text;
  }

  /** Equal contents, one buffer: the plate's own when it has them. */
  private async share(): Promise<void> {
    const one = new Map<string, Kept>();
    let read = 0;
    const visit = async (row: KeptRow, ours: boolean) => {
      for (const field of FIELDS) {
        const value = plain(row, field);
        if (!value?.byteLength) continue;
        if (!this.digests.has(value)) read += value.byteLength;
        const key = `${field === "source"} ${this.digest(value)}`, first = one.get(key);
        if (!first) one.set(key, value);
        else if (ours && first !== value) (row as unknown as Record<Field, Kept>)[field] = first;
        if (read > 8 * 1024 * 1024) {
          read = 0;
          await turn();
        }
      }
    };
    for (const row of [...this.live()]) await visit(row, false);
    for (const step of [...this.steps()].reverse()) for (const row of step.objects) await visit(row, true);
  }

  private async pack(): Promise<void> {
    const here = new Set(this.live().flatMap((row) => FIELDS.map((field) => plain(row, field))));
    const cold = new Map<Kept, [KeptRow, Field][]>();
    for (const step of this.steps()) {
      for (const row of step.objects) {
        for (const field of FIELDS) {
          const value = plain(row, field);
          if (!value?.byteLength || here.has(value)) continue;
          const held = cold.get(value);
          if (held) held.push([row, field]);
          else cold.set(value, [[row, field]]);
        }
      }
    }
    let size = [...cold.keys()].reduce((sum, value) => sum + value.byteLength, 0);
    for (const [value, holders] of cold) {
      if (size <= this.limit) return;
      size -= value.byteLength;
      const floats = value instanceof Float32Array;
      const read = floats && holders.every(([row]) => inItsFile(row, value)) ? null : reader(await deflated(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), { level: 1 }), floats);
      // An undo may have taken the step meanwhile: it has what it needs, and a row it left is packed all the same.
      for (const [row, field] of holders) if (plain(row, field) === value) packField(row, field, read ?? fromFile(row));
      if (!read) await turn();
    }
  }
}
