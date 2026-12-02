/**
 * Compression spring (docs/plan-spring.md milestone 1) through the MCP server against real Open CASCADE.
 *
 * Verifies:
 *  - guide {topic:"ops", section:"part"} spring documentation and sizing table
 *  - solid_new {primitive:"part", partKind:"spring", ...} sizing reply, note, and bounds
 *  - refusals (freeLength <= solidHeight, overlap band, zero coils, wire thicker than coil, active < 1, helix > 30°,
 *    printLength > freeLength) leave plate objects, selection, and undo stack unchanged
 *  - TypeScript spring mesher stays within chord tolerance of the kernel solid in BOTH directions
 *    (mesher -> kernel AND kernel -> mesher) at five lengths (24, 21, 18, 14, 10.5 mm)
 *
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveSpring, springMesh, springRootAt } from "../src/model-spring.ts";
import { decodeSolid } from "../src/model-reply.ts";
import { newSolidRequest } from "../src/model-request.ts";
import type { PrimitiveSpec } from "../src/model-primitive.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("spring: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("spring: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-spring-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-mcp-spring-plugins-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail.slice(0, 1500)}` : ""}`);
}

type Reply = Record<string, unknown>;
const session = new Session(loadEngineWorker(root));
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Reply;
const show = (value: unknown) => JSON.stringify(value);

/** Shortest distance from point P to triangle ABC. */
function pointToTriDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = ax + v * abx - px, dy = ay + v * aby - py, dz = az + v * abz - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = ax + w * acx - px, dy = ay + w * acy - py, dz = az + w * acz - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = bx + w * (cx - bx) - px, dy = by + w * (cy - by) - py, dz = bz + w * (cz - bz) - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = ax + abx * v + acx * w - px;
  const dy = ay + aby * v + acy * w - py;
  const dz = az + abz * v + acz * w - pz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Max distance from `query` vertices (subsampled by `sampleStride`) to triangle soup `target`.
 * Returns Infinity if any query vertex finds no candidate triangle in its Z bucket (never skips silently).
 */
function directedMaxDeviation(query: Float32Array, target: Float32Array, sampleStride = 9): number {
  const nTris = target.length / 9;
  const bucketSize = 1.5;
  const buckets = new Map<number, number[]>();
  for (let t = 0; t < nTris; t += 1) {
    const i = t * 9;
    const zMin = Math.min(target[i + 2]!, target[i + 5]!, target[i + 8]!);
    const zMax = Math.max(target[i + 2]!, target[i + 5]!, target[i + 8]!);
    const b0 = Math.floor(zMin / bucketSize) - 1;
    const b1 = Math.floor(zMax / bucketSize) + 1;
    for (let b = b0; b <= b1; b += 1) {
      let arr = buckets.get(b);
      if (!arr) {
        arr = [];
        buckets.set(b, arr);
      }
      arr.push(i);
    }
  }
  let worstSq = 0;
  for (let v = 0; v < query.length; v += 3 * sampleStride) {
    const px = query[v]!, py = query[v + 1]!, pz = query[v + 2]!;
    const cand = buckets.get(Math.floor(pz / bucketSize));
    if (!cand || cand.length === 0) return Infinity;
    let bestSq = Infinity;
    for (let k = 0; k < cand.length; k += 1) {
      const i = cand[k]!;
      const dSq = pointToTriDistSq(
        px, py, pz,
        target[i]!, target[i + 1]!, target[i + 2]!,
        target[i + 3]!, target[i + 4]!, target[i + 5]!,
        target[i + 6]!, target[i + 7]!, target[i + 8]!,
      );
      if (dSq < bestSq) bestSq = dSq;
    }
    if (bestSq > worstSq) worstSq = bestSq;
  }
  return Math.sqrt(worstSq);
}

await call("project_create", {});

// 1. Guide check
const guide = await call("guide", { topic: "ops", section: "part" });
const guideText = String(guide.text ?? "");
check(
  "guide {topic:ops, section:part} has spring fields and sizing table",
  guide.ok === true &&
    guideText.includes("Compression spring") &&
    guideText.includes("Spring sizing") &&
    guideText.includes("closed-ground") &&
    guideText.includes("not a working one"),
  guideText.slice(Math.max(0, guideText.indexOf("Compression spring")), Math.max(0, guideText.indexOf("Compression spring")) + 400),
);

// 2. Worked valve spring over MCP
const valve = await call("solid_new", {
  primitive: "part",
  partKind: "spring",
  name: "Valve spring",
  wire: 1.8,
  diameter: 15,
  coils: 5,
  ends: "closed-ground",
  freeLength: 24,
});
check("solid_new valve spring succeeds", valve.ok === true, show(valve));
const sp = (valve.spring ?? {}) as Record<string, unknown>;
check(
  "valve spring sizing numbers match plan §9",
  sp.active === 3 &&
    sp.solidHeight === 9 &&
    sp.minLength === 9.54 &&
    sp.pitch === 6.8 &&
    sp.helixDeg === 8.2 &&
    sp.outside === 16.8 &&
    sp.inside === 13.2 &&
    sp.index === 8.33 &&
    sp.rate === 10.28 &&
    sp.rateFrom === "steel" &&
    sp.printLength === 24,
  show(sp),
);
const note = String(valve.note ?? "");
check(
  "valve spring note has disclaimer and sizing",
  note.includes("Valve spring: 5 coils of 1.8 mm wire, 3 active, solid at 9.00 mm") &&
    note.includes("A printed spring is a model of the spring, not a working one."),
  note,
);

// 3. Variants: kind alias, typed rate, left hand, open ends
const typedRate = await call("solid_new", {
  primitive: "part",
  kind: "spring",
  name: "Custom spring",
  wire: 1.5,
  diameter: 12,
  coils: 6,
  ends: "open",
  hand: "left",
  freeLength: 26,
  printLength: 20,
  rate: 8.5,
});
check(
  "solid_new kind:'spring' with open/left/typed printLength/rate succeeds",
  typedRate.ok === true &&
    (typedRate.spring as Record<string, unknown>)?.rate === 8.5 &&
    (typedRate.spring as Record<string, unknown>)?.rateFrom === "typed" &&
    (typedRate.spring as Record<string, unknown>)?.printLength === 20,
  show(typedRate),
);

// 4. Refusals change nothing (objects, selection, undo stack)
const beforeCount = session.objects.length;
const beforeSelected = session.selected;
const beforeUndo = session.undoStack.length;
const refusals: [string, Record<string, unknown>, string][] = [
  [
    "freeLength below solid height",
    { primitive: "part", partKind: "spring", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 9 },
    "5 coils of 1.8 mm wire with closed, ground ends are solid at 9.00 mm: give a free length above that.",
  ],
  [
    "overlap band just above solid height",
    { primitive: "part", partKind: "spring", wire: 2, diameter: 3, coils: 12, ends: "closed-ground", freeLength: 24.1 },
    "tilted coils overlap",
  ],
  [
    "wire thicker than coil",
    { primitive: "part", partKind: "spring", wire: 8, diameter: 10 },
    "at least 1.5 times the wire diameter",
  ],
  [
    "fewer than one active coil",
    { primitive: "part", partKind: "spring", coils: 2, ends: "closed-ground" },
    "at least 1 active coil",
  ],
  [
    "helix angle above 30°",
    { primitive: "part", partKind: "spring", wire: 1, diameter: 10, coils: 3, ends: "open", freeLength: 80 },
    "above 30°",
  ],
  [
    "printLength above freeLength",
    { primitive: "part", partKind: "spring", wire: 1.8, diameter: 15, coils: 5, freeLength: 24, printLength: 26 },
    "cannot be longer than the free length",
  ],
];
for (const [label, args, needle] of refusals) {
  const rep = await call("solid_new", args);
  check(
    `refusal: ${label}`,
    rep.ok === false && String(rep.reason ?? "").includes(needle),
    show(rep),
  );
}
// Schema-level exclusiveMinimum: 0 rejects zero coils and zero rate before building
for (const [label, args, needle] of [
  ["zero coils", { primitive: "part", partKind: "spring", coils: 0 }, "coils"],
  ["zero rate", { primitive: "part", partKind: "spring", rate: 0 }, "rate"],
] as [string, Record<string, unknown>, string][]) {
  let msg = "";
  try {
    await call("solid_new", args);
  } catch (err) {
    msg = err instanceof Error ? err.message : String(err);
  }
  check(`schema refusal: ${label}`, msg.includes(needle) && msg.includes("greater than 0"), msg);
}
check(
  "refusals left objects, selection, and undo stack unchanged",
  session.objects.length === beforeCount && session.selected === beforeSelected && session.undoStack.length === beforeUndo,
  `objects=${session.objects.length}/${beforeCount}, selected=${session.selected}/${beforeSelected}, undo=${session.undoStack.length}/${beforeUndo}`,
);

// 5. Two-way mesher vs kernel surface distance within chord tolerance at five lengths
const resolved = resolveSpring({
  wire: 1.8,
  diameter: 15,
  coils: 5,
  ends: "closed-ground",
  freeLength: 24,
});
if ("reason" in resolved) {
  check("valve spring params resolve", false, resolved.reason);
} else {
  // Exact chord sag of the 48×12 mesher tube:
  //   wire 12-gon sag = r_w * (1 - cos(pi/12)) = 0.0307 mm
  //   helix 48-seg outer sag = (D/2 + r_w) * (1 - cos(pi/48)) = 0.0180 mm
  // plus kernel mesh chord 0.01 mm -> ~0.0587 mm bound in BOTH directions.
  const CHORD_BOUND_MM = 0.9 * (1 - Math.cos(Math.PI / 12)) + 8.4 * (1 - Math.cos(Math.PI / 48)) + 0.01;
  for (const length of [24, 21, 18, 14, 10.5]) {
    const made = await call("solid_new", {
      primitive: "part",
      partKind: "spring",
      name: `Valve-${length}`,
      wire: 1.8,
      diameter: 15,
      coils: 5,
      ends: "closed-ground",
      freeLength: 24,
      printLength: length,
    });
    check(`kernel build at L=${length}`, made.ok === true, show(made));
    const obj = session.objects.find((o) => o.id === made.object);
    if (!obj) continue;
    await call("model_describe", { object: obj.id, limit: 0 });
    const kernelPos = obj.solid?.positions ?? new Float32Array();
    const mesherPos = springMesh(resolved.params, length);
    const devMtoK = directedMaxDeviation(mesherPos, kernelPos, 9);
    const devKtoM = directedMaxDeviation(kernelPos, mesherPos, 9);
    console.log(
      `mesher vs kernel at L=${length} mm: mesher->kernel=${devMtoK.toFixed(4)} mm, kernel->mesher=${devKtoM.toFixed(4)} mm (bound ${CHORD_BOUND_MM} mm)`,
    );
    check(
      `two-way mesher/kernel within ${CHORD_BOUND_MM} mm at L=${length} mm`,
      kernelPos.length > 0 && devMtoK <= CHORD_BOUND_MM && devKtoM <= CHORD_BOUND_MM,
      `mesher->kernel=${devMtoK.toFixed(4)} mm, kernel->mesher=${devKtoM.toFixed(4)} mm`,
    );
  }

  // 6. The app's own path to a spring at a length (src/app/model/assembly.ts springSolidAt, which Measure and the
  // window's assembly exports use): its request (newSolidRequest of springRootAt) on the real kernel, read by the app's
  // decodeSolid, is a solid in the frame the mesher draws in: standing on z = 0, centred on the axis, the length tall,
  // within the same chord bound both ways.
  for (const length of [21, 14]) {
    const key = `app-spring-at-${length}`;
    const raw = JSON.parse(await session.engine.modelTree(JSON.stringify(newSolidRequest(key, springRootAt(resolved.params, length) as unknown as PrimitiveSpec, 0.01)))) as Record<string, unknown>;
    await session.engine.modelTree(JSON.stringify({ call: "close", key }));
    const solid = decodeSolid(raw);
    if (typeof solid === "string") {
      check(`decodeSolid reads the kernel's spring at L=${length}`, false, solid);
      continue;
    }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < solid.positions.length; i += 1) {
      min[i % 3] = Math.min(min[i % 3]!, solid.positions[i]!);
      max[i % 3] = Math.max(max[i % 3]!, solid.positions[i]!);
    }
    const mesherPos = springMesh(resolved.params, length);
    const devMtoK = directedMaxDeviation(mesherPos, solid.positions, 9);
    const devKtoM = directedMaxDeviation(solid.positions, mesherPos, 9);
    check(
      `the app's spring request at L=${length}, read by decodeSolid, stands on z = 0 in the mesher's frame`,
      Math.abs(min[2]!) < 0.02 && Math.abs(max[2]! - length) < 0.02 && Math.abs(min[0]! + max[0]!) < 0.1 && Math.abs(min[1]! + max[1]!) < 0.1 && devMtoK <= CHORD_BOUND_MM && devKtoM <= CHORD_BOUND_MM,
      show({ min, max, devMtoK, devKtoM }),
    );
  }
}

if (failed > 0) {
  console.error(`${failed} MCP spring test(s) failed`);
  process.exit(1);
}
console.log("all MCP spring tests passed");
process.exit(0);
