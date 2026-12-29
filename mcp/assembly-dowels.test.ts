/**
 * A torso built by solid_new from a loft, then made an assembly member, then split with dowels
 * (the chameleon session). The loft does not sit on the origin, so its own frame is not the identity.
 * As the assembly root its frame stays model and a move turns that pose; as a child its frame is part.
 * The cut is typed in that declared frame: model space through the root's pose, the loft's own frame
 * for the child. A dowel inside the section is placed either way. A point outside it is refused,
 * including one that sits inside the loft and was typed on the root without that pose.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundsOf } from "../src/mesh-place.ts";
import { applyPose, turnDir, typedPoseOf, type Affine } from "../src/model-space.ts";
import { defaultU } from "../src/modeling/partition.ts";
import { sectionLoops } from "../src/section-cap.ts";
import { storedPartition } from "../src/split-print.ts";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { type V } from "./test-kit.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-assembly-dowels-"));

/** The loft's solid: a box from the two sections, not on the origin. */
const min: V = [30, -20, 8];
const max: V = [110, 20, 70];
const centre: V = [70, 0, 39];
const normal: V = [0, 0, 1];

function boxMesh(lo: V, hi: V): Float32Array {
  const c = (x: number, y: number, z: number): number[] => [
    lo[0] + x * (hi[0] - lo[0]),
    lo[1] + y * (hi[1] - lo[1]),
    lo[2] + z * (hi[2] - lo[2]),
  ];
  const quads = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  return Float32Array.from(quads.flatMap((quad) => [0, 1, 2, 0, 2, 3].flatMap((index) => quad[index]!)));
}

const mesh = boxMesh(min, max);
const partBox = boundsOf(mesh);
const partU = defaultU(normal, partBox);
const section = sectionLoops(mesh, centre, normal, partU);
assert.ok(section, "the loft's own plane cuts it");
const inside: [number, number] = [30, 0];
const outside: [number, number] = [0, 80];

function ringHolds(point: [number, number], ring: [number, number][]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1]! > point[1]! !== b[1]! > point[1]! && point[0]! < ((b[0]! - a[0]!) * (point[1]! - a[1]!)) / (b[1]! - a[1]!) + a[0]!) hit = !hit;
  }
  return hit;
}
assert.equal(ringHolds(inside, section.outer), true);
assert.equal(ringHolds(outside, section.outer), false);

const loft = {
  kind: "loft",
  op: "fuse",
  sections: [
    { origin: [70, 0, 8], radius: 40, radiusV: 20 },
    { origin: [70, 0, 70], radius: 40, radiusV: 20 },
  ],
};

const s = new Session(fakeEngine());
const call = (name: string, input: Record<string, unknown> = {}) => s.call(name, input);

/** The stand-in kernel answers a loft with a cube on the origin. The torso's solid is the loft's own box. */
function seatLoft(id: string) {
  const obj = s.find(id)!;
  const seated = new Float32Array(mesh.length);
  seated.set(mesh);
  obj.solid!.positions = seated;
  obj.solid!.bounds = boundsOf(seated);
}

const made = await call("solid_new", { feature: loft, name: "Torso" });
assert.equal(made.ok, true, JSON.stringify(made));
assert.equal(made.frame, "part");
assert.equal(made.root, "loft");
const torso = String(made.object);
assert.equal(s.find(torso)!.name, "Torso");
assert.equal(s.find(torso)!.frame, undefined);

const peg = String((await call("solid_new", { primitive: "box", dx: 4, dy: 4, dz: 4, name: "Peg" })).object);
const asRoot = await call("model_place", { object: peg, to: torso, x: 80 });
assert.equal(asRoot.ok, true, JSON.stringify(asRoot));
assert.equal(asRoot.parent, torso);
const moved = await call("model_place", { object: torso, x: 200, y: 40, turnZ: 90 });
assert.equal(moved.ok, true, JSON.stringify(moved));
assert.notEqual(s.find(torso)!.frame, "part");
const rootPose = s.find(torso)!.modelPose;
assert.ok(rootPose.t.some((value) => value !== 0) || rootPose.m.some((value, index) => value !== [1, 0, 0, 0, 1, 0, 0, 0, 1][index]), JSON.stringify(rootPose));
seatLoft(torso);

/** The loft plane in the frame this part's model_probe reads: its pose when the frame is model, itself when the frame is part. */
function dowels(id: string, at: [number, number]) {
  const pose = typedPoseOf(s.find(id)!);
  return {
    kind: "partition",
    cuts: [{ origin: applyPose(pose, centre), normal: turnDir(pose, normal), connectors: { on: true, types: [{ type: "dowel", place: "fixed", at: [at], radius: 2, depth: 6 }] } }],
  };
}

const rootInside = await call("model_probe", { object: torso, plan: true, op: dowels(torso, inside) });
const rootPlaced = (rootInside.connectors as { placed: { id: string }[] } | undefined)?.placed ?? [];
assert.equal(rootPlaced.length, 1, JSON.stringify(rootInside.notes ?? rootInside));
assert.equal(rootPlaced[0]!.id, "c1-1");
assert.equal(JSON.stringify(rootInside.notes ?? []).includes("lies outside the section"), false, JSON.stringify(rootInside.notes));

const rootOutside = await call("model_probe", { object: torso, plan: true, op: dowels(torso, outside) });
assert.equal(JSON.stringify(rootOutside.notes ?? []).includes("Cut 1: dowel 1 lies outside the section. It was left out."), true, JSON.stringify(rootOutside.notes ?? rootOutside));
assert.equal(((rootOutside.connectors as { placed: unknown[] } | undefined)?.placed ?? []).length, 0);

// The same inside point, typed as the loft's own numbers on the model-frame root. One conversion through the
// pose puts it outside the section. It is not placed by rereading those numbers in the loft frame.
const rootUnposed = await call("model_probe", {
  object: torso,
  plan: true,
  op: { kind: "partition", cuts: [{ origin: centre, normal, connectors: { on: true, types: [{ type: "dowel", place: "fixed", at: [inside], radius: 2, depth: 6 }] } }] },
});
assert.equal(JSON.stringify(rootUnposed.notes ?? []).includes("lies outside the section"), true, JSON.stringify(rootUnposed.notes ?? rootUnposed));
assert.equal(((rootUnposed.connectors as { placed: unknown[] } | undefined)?.placed ?? []).length, 0);

const body = String((await call("solid_new", { primitive: "box", dx: 10, dy: 10, dz: 10, name: "Body" })).object);
const childMade = await call("solid_new", { feature: loft, name: "Torso" });
assert.equal(childMade.ok, true, JSON.stringify(childMade));
const child = String(childMade.object);
const joined = await call("model_place", { object: child, to: body, x: 30, y: 10, turnZ: 90 });
assert.equal(joined.ok, true, JSON.stringify(joined));
assert.equal(joined.frame, "part");
assert.equal(s.find(child)!.frame, "part");
seatLoft(child);

const childInside = await call("model_probe", { object: child, plan: true, op: dowels(child, inside) });
assert.equal(((childInside.connectors as { placed: unknown[] } | undefined)?.placed ?? []).length, 1, JSON.stringify(childInside.notes ?? childInside));
const childOutside = await call("model_probe", { object: child, plan: true, op: dowels(child, outside) });
assert.equal(JSON.stringify(childOutside.notes ?? []).includes("lies outside the section"), true, JSON.stringify(childOutside.notes ?? childOutside));

// A cut typed in model space, the root's frame, is still stored in the solid's frame. One conversion.
const pose: Affine = rootPose;
const modelOrigin = applyPose(pose, centre) as V;
const modelNormal = turnDir(pose, normal) as V;
const modelU = turnDir(pose, partU) as V;
const modelCut = storedPartition(
  { cuts: [{ origin: modelOrigin, normal: modelNormal, u: modelU, connectors: { on: true, types: [{ type: "dowel", place: "fixed", at: [inside], radius: 2, depth: 6 }] } }] },
  { plateTarget: { printer: "lime-220", process: "fdm", volumeMm: [220, 220, 250] }, featureMm: 0.4, layerMm: 0.2, material: "PLA", box: partBox },
  pose,
  { positions: mesh, up: [0, 0, 1] },
);
assert.ok(!("reason" in modelCut), JSON.stringify(modelCut));
if (!("reason" in modelCut)) {
  const stored = modelCut.op.cuts[0]!;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  assert.ok(stored.origin.every((value, index) => near(value, centre[index]!)), JSON.stringify(stored.origin));
  assert.ok(stored.normal.every((value, index) => near(value, normal[index]!)), JSON.stringify(stored.normal));
  assert.equal(stored.connectors?.placed?.length, 1);
}

console.log("assembly dowels: ok");
