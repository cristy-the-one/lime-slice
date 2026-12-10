/**
 * The KiCad model check (docs/plan-kicad-parts.md, milestone 7, section 8) on triangle boxes, no kernel: the hand-made
 * four-lead SMD footprint (mcp/fixtures/kicad/SW_Lime_4Lead.kicad_mod, pads asymmetric in y) against a model built
 * right, and against the same model with y not negated, moved 0.3 mm, turned 90°, lifted 0.1 mm, uncoloured, and
 * with its body past the courtyard; a THT two-pin part; and the checks left without a footprint. The MCP test
 * (mcp/kicad-check-occt.test.ts) makes the same model in the real kernel.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

import { kicadCheck, placeCall, sectionAt, type KicadMember } from "./kicad-check.ts";
import { readFootprint, toModelFrame, type KicadFootprint, type KicadPad } from "./kicad-footprint.ts";
import { posedBounds, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { eulerOrient } from "./mesh-place.ts";

const fixture = (name: string) => readFileSync(new URL(`../mcp/fixtures/kicad/${name}`, import.meta.url), "utf8");
const smd = readFootprint(fixture("SW_Lime_4Lead.kicad_mod")) as KicadFootprint;
const tht = readFootprint(fixture("THT_Lime_2Pin.kicad_mod")) as KicadFootprint;

type V3 = [number, number, number];
/** A box as 12 triangles. */
function box(min: V3, max: V3): number[] {
  const c = (i: number): V3 => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return quads.flatMap(([a, b, d, e]) => [...c(a!), ...c(b!), ...c(d!), ...c(a!), ...c(d!), ...c(e!)]);
}
function posed(positions: number[], pose: Affine): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    out[i] = pose.m[0] * x + pose.m[1] * y + pose.m[2] * z + pose.t[0];
    out[i + 1] = pose.m[3] * x + pose.m[4] * y + pose.m[5] * z + pose.t[1];
    out[i + 2] = pose.m[6] * x + pose.m[7] * y + pose.m[8] * z + pose.t[2];
  }
  return out;
}

/** The switch, right as built: a body 5 × 5 × 2 at a 0.1 mm standoff, a lead foot 1.2 × 0.8 × 0.3 under each pad (model frame). */
function switchModel(opts: { pose?: Affine; feetAt?: [number, number][]; bodyY?: number; colour?: boolean } = {}): KicadMember[] {
  const pose = opts.pose ?? IDENTITY_POSE;
  const feet = opts.feetAt ?? [[-3, 2], [3, 2], [3, -1.5], [-3, -1.5]];
  const bodyY = opts.bodyY ?? 2.5;
  const parts: { name: string; tri: number[]; colour?: string }[] = [
    { name: "Body", tri: box([-2.5, -bodyY, 0.1], [2.5, bodyY, 2.1]), colour: "#1c1c1e" },
    ...feet.map(([x, y], i) => ({ name: `Lead ${i + 1}`, tri: box([x - 0.6, y - 0.4, 0], [x + 0.6, y + 0.4, 0.3]), colour: "#c0c0c0" })),
  ];
  return parts.map((part, i) => {
    const positions = posed(part.tri, pose);
    return {
      object: `obj_${i + 1}`,
      name: part.name,
      positions,
      bboxMm: posedBounds(positions, IDENTITY_POSE),
      ...(opts.colour === false && part.name === "Lead 4" ? { colourFrom: "palette" as const, colour: "#68b8c8" } : { colour: part.colour!, colourFrom: "part" as const }),
    };
  });
}
const target = (pose: Affine = IDENTITY_POSE) => ({ name: "Body", pose });
const run = (members: KicadMember[], extra: Partial<Parameters<typeof kicadCheck>[0]> = {}) => kicadCheck({ members, kind: null, footprint: smd, footprintFile: "SW_Lime_4Lead.kicad_mod", placeTarget: target(), ...extra });
type Reply = Record<string, Record<string, unknown> & { ok: unknown }> & Record<string, unknown>;

// --- The section finds a box's outline.
const cut = sectionAt(new Float32Array(box([0, 0, 0], [2, 1, 1])), 0.5);
assert.ok(cut.length >= 4, "a box cut across has at least four segments");

// --- Right as built: every check passes.
{
  const { reply, passed } = run(switchModel());
  const r = reply as Reply;
  assert.ok(passed, JSON.stringify(reply, null, 1));
  assert.equal(r.seating.ok, true);
  assert.equal(r.pads.ok, true);
  assert.equal((r.pads.pads as unknown[]).length, 4);
  assert.equal(r.pads.largestOverhangMm, 0, "the feet sit inside their pads");
  assert.equal(r.origin.ok, true);
  assert.equal(r.colours.ok, true);
  assert.equal(r.courtyard.ok, true);
  assert.equal(r.courtyard.insideByMm, 0.5, "the body is 0.5 mm inside the courtyard in y");
  assert.equal(r.modelEntry.ok, true);
  assert.equal(reply.standoffMm, 0.1, "the body stands 0.1 mm off the board");
  assert.deepEqual((r.seating.leads as string[]).sort(), ["Lead 1", "Lead 2", "Lead 3", "Lead 4"], "the parts over a pad are the leads");
  assert.ok((reply.pins as { ok: boolean }[]).every((row) => row.ok), "Lead 1 to Lead 4 lie over pads 1 to 4");
  assert.match(String(reply.verdict), /^KiCad model \(SMD, footprint SW_Lime_4Lead\.kicad_mod\): seating plane at z = 0; 4 feet on 4 pads, largest overhang 0 mm \(Lead \d\); origin at the anchor; every part coloured; inside the courtyard by 0\.5 mm; standoff 0\.1 mm\.$/, String(reply.verdict));
}

// --- With y not negated (the reader bypassed: the footprint's numbers used as model numbers), (c) fails.
{
  const raw: KicadPad[] = smd.pads.map((pad) => ({ ...pad, at: pad.fp, corners: pad.corners.map(([x, y]) => [x, -y] as [number, number]) }));
  const { reply, passed } = kicadCheck({ members: switchModel(), kind: "smd", footprint: null, pads: raw, placeTarget: target() });
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.pads.ok, false, "without the negation the feet miss the pads");
}

// --- Moved 0.3 mm in x: (c) and (d) say 0.3 mm, and the call that fixes it.
{
  const pose: Affine = { m: [...IDENTITY_POSE.m], t: [0.3, 0, 0] };
  const { reply, passed } = kicadCheck({ members: switchModel({ pose }), kind: null, footprint: smd, placeTarget: target(pose) });
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.pads.ok, false);
  assert.equal(r.pads.shiftMm, 0.3, JSON.stringify(r.pads));
  assert.match(String(r.pads.text), /0\.3 mm off its pad/);
  assert.equal(r.origin.ok, false);
  assert.equal(r.origin.movedMm, 0.3);
  assert.equal(r.origin.turnedDeg, 0);
  assert.deepEqual(r.origin.fix, { object: "Body", x: 0 }, JSON.stringify(r.origin));
  assert.match(String(r.origin.text), /moved 0\.3 mm off the anchor.*model_place \{object:"Body", x:0\} on the assembly's root fixes it/);
}

// --- Turned 90° about Z (the geometry itself, the root unturned): (c) fails, (d) says turned 90° and turnZ:-90.
{
  const pose: Affine = { m: eulerOrient(0, 0, 90) as Affine["m"], t: [0, 0, 0] };
  const members = switchModel({ pose });
  const { reply, passed } = kicadCheck({ members, kind: null, footprint: smd, placeTarget: target() });
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.pads.ok, false, JSON.stringify(r.pads));
  assert.equal(r.origin.turnedDeg, 90, JSON.stringify(r.origin));
  assert.deepEqual(r.origin.fix, { object: "Body", turnZ: -90 });
  assert.match(String(r.origin.text), /^The model is turned 90° about Z: a turn of -90° about Z puts its feet on their pads\. model_place \{object:"Body", turnZ:-90\}/);
  // The same model with its root turned: the call puts the root back at 0.
  const { reply: rooted } = kicadCheck({ members, kind: null, footprint: smd, placeTarget: target(pose) });
  assert.deepEqual((rooted as Reply).origin.fix, { object: "Body", turnZ: 0 }, "a root turned 90° goes back to turnZ 0");
}

// --- Lifted 0.1 mm: (b) says so, with the call.
{
  const pose: Affine = { m: [...IDENTITY_POSE.m], t: [0, 0, 0.1] };
  const { reply, passed } = kicadCheck({ members: switchModel({ pose }), kind: null, footprint: smd, placeTarget: target(pose) });
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.seating.ok, false);
  assert.match(String(r.seating.text), /lifted by 0\.1 mm\. model_place \{object:"Body", z:0\} sets it on the board\./, String(r.seating.text));
  assert.equal(r.pads.ok, true, "the feet are still over their pads; the lift is (b)'s");
}

// --- A part left on the palette fails (e).
{
  const { reply, passed } = run(switchModel({ colour: false }));
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.colours.ok, false);
  assert.deepEqual(r.colours.palette, ["Lead 4"]);
}

// --- A body 0.5 mm past the courtyard fails (f), with where.
{
  const { reply, passed } = run(switchModel({ bodyY: 3.5 }));
  const r = reply as Reply;
  assert.ok(!passed);
  assert.equal(r.courtyard.ok, false);
  assert.equal(r.courtyard.outMm, 0.5);
  assert.equal(r.courtyard.part, "Body");
  assert.match(String(r.courtyard.text), /^Body reaches 0\.5 mm past the F\.CrtYd courtyard, at \(/);
}

// --- Without a footprint: only (a), (b), (e) and the standoff, and the reply says so.
{
  const { reply, passed } = kicadCheck({ members: switchModel(), kind: "smd", footprint: null, placeTarget: target() });
  const r = reply as Reply;
  assert.ok(passed);
  assert.deepEqual(reply.checked, ["a", "b", "e", "standoff"]);
  assert.equal(r.pads, undefined);
  assert.equal(r.courtyard, undefined);
  assert.match(String(reply.note), /only \(a\) units, \(b\) the seating plane, \(e\) colours and the standoff are checked/);
  assert.equal(r.origin.hint, true, "(d) is a hint only");
}

// --- THT: two leads through two holes, pin 1 on the anchor.
{
  const lead = (x: number, i: number): KicadMember => {
    const positions = new Float32Array(box([x - 0.25, -0.25, -3], [x + 0.25, 0.25, 1]));
    return { object: `obj_${i}`, name: `Pin ${i}`, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour: "#c0c0c0", colourFrom: "part" };
  };
  const body = new Float32Array(box([-1, -1, 1], [3.54, 1, 3]));
  const members = [{ object: "obj_0", name: "Housing", positions: body, bboxMm: posedBounds(body, IDENTITY_POSE), colour: "#202020", colourFrom: "part" as const }, lead(0, 1), lead(2.54, 2)];
  const { reply, passed } = kicadCheck({ members, kind: null, footprint: tht, placeTarget: { name: "Housing", pose: IDENTITY_POSE } });
  const r = reply as Reply;
  assert.ok(passed, JSON.stringify(reply, null, 1));
  assert.equal(reply.kind, "tht");
  assert.equal(r.pads.ok, true);
  assert.equal(reply.standoffMm, 1);
  assert.equal(r.modelEntry.ok, false, "(g): offset, rotation and file name are warnings");
  assert.equal((r.modelEntry.warnings as string[]).length, 3, JSON.stringify(r.modelEntry));
  // Moved by half a pitch: no lead in hole 2, and (d) finds the move.
  const shifted = members.map((m) => ({ ...m, positions: posed(Array.from(m.positions), { m: [...IDENTITY_POSE.m], t: [1.27, 0, 0] }) }));
  const moved = kicadCheck({ members: shifted.map((m) => ({ ...m, bboxMm: posedBounds(m.positions, IDENTITY_POSE) })), kind: null, footprint: tht, placeTarget: { name: "Housing", pose: { m: [...IDENTITY_POSE.m], t: [1.27, 0, 0] } } });
  assert.ok(!moved.passed);
  assert.deepEqual((moved.reply as Reply).origin.fix, { object: "Housing", x: 0 }, JSON.stringify((moved.reply as Reply).origin));
  // A lead with no hole under it: the body goes below the board instead.
  const sunk = kicadCheck({ members: [{ ...members[0]!, positions: new Float32Array(box([-1, -1, -1], [3.54, 1, 3])), bboxMm: { min: [-1, -1, -1], max: [3.54, 1, 3] } }, members[1]!, members[2]!], kind: null, footprint: tht });
  assert.equal((sunk.reply as Reply).seating.ok, false, "a body below the board away from the holes");
}

// --- The call composes with the pose the part has.
const call = placeCall({ name: "Root", pose: { m: eulerOrient(0, 0, 90) as Affine["m"], t: [1, 2, 0] } }, -90, [0.5, 0], 0);
assert.deepEqual(call.args, { object: "Root", turnZ: 0, x: 2.5, y: -1 }, JSON.stringify(call.args));

// --- toModelFrame is the one negation: a pad typed at footprint y 2 is at model y −2.
assert.deepEqual(toModelFrame({ number: "1", type: "smd", shape: "rect", x: 1, y: 2, w: 1, h: 1, angle: 0 }).at, [1, -2]);

console.log("kicad-check tests passed");
