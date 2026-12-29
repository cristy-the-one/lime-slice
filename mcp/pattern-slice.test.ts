/**
 * SR-20. Each pattern patch is a toughness on the slice request. The layer
 * note names the pattern that toughness sliced as.
 */
import { fileURLToPath } from "node:url";

import { bytesToBase64 } from "../src/base64.ts";
import { encodeStl } from "../src/mesh-place.ts";
import { patternBlend, PATTERN_TOUGHNESS, type PatternName } from "../src/sim/pattern-patch.ts";

import { loadNativeEngine } from "./engine.ts";
import { check, done } from "../src/test-kit.ts";
import { boxPositions } from "./test-kit.ts";

function syncText(value: string | Promise<string>): string {
  if (typeof value !== "string") throw new Error("the engine answered asynchronously");
  return value;
}

function patternToken(note: string): string | null {
  const matched = /infill=\d+% (\S+)/.exec(note);
  return matched?.[1] ?? null;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const engine = loadNativeEngine(root);
const dataB64 = bytesToBase64(new Uint8Array(encodeStl(boxPositions([-5, -5, 0], [5, 5, 2]), "pattern-box")));
const names = Object.keys(PATTERN_TOUGHNESS) as PatternName[];

check(
  "the patch toughness sits on the mix thresholds",
  PATTERN_TOUGHNESS.lightning === 0 && PATTERN_TOUGHNESS.lines === 0.3 && PATTERN_TOUGHNESS.grid === 0.6 && PATTERN_TOUGHNESS.gyroid === 0.9,
);

for (const pattern of names) {
  const blend = patternBlend(pattern);
  const body = {
    filename: "pattern-box.stl",
    dataB64,
    blend,
    printer: {
      name: "Generic Marlin 0.4 mm PLA",
      nozzleDiameter: 0.4,
      filamentDiameter: 1.75,
      nozzleTemp: 200,
      bedTemp: 60,
      bedX: 220,
      bedY: 220,
    },
    supports: false,
    baseline: false,
    includeGcode: false,
    includePreview: true,
  };
  const started = JSON.parse(syncText(engine.sliceStart(JSON.stringify(body)))) as { id?: number; error?: string };
  if (typeof started.id !== "number") {
    check(`${pattern} slices`, false, started.error ?? "no id");
    continue;
  }
  let note = "";
  let error = "";
  for (let i = 0; i < 200 && !note && !error; i += 1) {
    const poll = JSON.parse(syncText(engine.slicePoll(String(started.id)))) as {
      status?: string;
      result?: string;
      error?: string;
    };
    if (poll.status === "done" && poll.result) {
      const wire = JSON.parse(poll.result) as { layers?: { note?: string }[]; error?: string };
      note = wire.layers?.[0]?.note ?? "";
      if (!note) error = `no layer note in ${Object.keys(wire).join(",")}`;
    } else if (poll.status === "error" || poll.error) {
      error = poll.error ?? poll.status ?? "error";
    } else {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  const token = patternToken(note);
  // mix turns gyroid's 3D flag on, so the note says gyroid3d.
  const want = pattern === "gyroid" ? token === "gyroid" || token === "gyroid3d" : token === pattern;
  check(
    `${pattern} slices as ${pattern}`,
    !error && want,
    error || `note ${JSON.stringify(note)} token ${token ?? "none"}`,
  );
}

done("pattern slice: ok");
