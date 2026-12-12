/**
 * The KiCad model check (docs/plan-kicad-parts.md, milestone 7, section 8) on triangle boxes, no kernel: the hand-made
 * four-lead SMD footprint (mcp/fixtures/kicad/SW_Lime_4Lead.kicad_mod, pads asymmetric in y) against a model built
 * right, and against the same model with y not negated, moved 0.3 mm, turned 90°, lifted 0.1 mm, uncoloured, and
 * with its body past the courtyard; a THT two-pin part; the checks left without a footprint; and leads by name, on a
 * QFN whose body is flush with its terminals (mcp/fixtures/kicad/QFN_Lime_16_3x3_EP.kicad_mod); and a named
 * LQFP-64 turned 90° or 180°, whose pads row pairs each pad with its own pin. The MCP test
 * (mcp/kicad-check-occt.test.ts) makes the same model in the real kernel.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

import { StepNames } from "./step-name.ts";
import { checkMember, pluginCheck } from "./kicad-project.ts";
import { kicadCheck, kicadModelPose, placeCall, sectionAt, type KicadMember } from "./kicad-check.ts";
import { readFootprint, toModelFrame, type KicadFootprint, type KicadPad } from "./kicad-footprint.ts";
import { applyPose, posedBounds, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { eulerOrient } from "./mesh-place.ts";

const fixture = (name: string) => readFileSync(new URL(`../mcp/fixtures/kicad/${name}`, import.meta.url), "utf8");
const smd = readFootprint(fixture("SW_Lime_4Lead.kicad_mod")) as KicadFootprint;
const tht = readFootprint(fixture("THT_Lime_2Pin.kicad_mod")) as KicadFootprint;

// A new pose copies the plate row. A duplicate may share its bytes, but has a different id.
{
  const names = new StepNames<{ id: string; bytes: ArrayBuffer }>(row => row.bytes);
  const body = { id: "body", bytes: new ArrayBuffer(8) };
  const pin = { id: "pin", bytes: new ArrayBuffer(8) };
  names.remember([body, pin], "models\\\\SW_Lime_4Lead.step");
  names.remember([pin], "Pin_Lime_1.step");
  assert.equal(names.lookup([pin, { ...body }]), "SW_Lime_4Lead.step");
  assert.equal(names.lookup([pin]), "Pin_Lime_1.step");
  assert.equal(names.lookup([body]), undefined);
  assert.equal(names.lookup([body, { ...pin, id: "other" }]), undefined);
  assert.equal(names.lookup([body, { ...pin, bytes: new ArrayBuffer(8) }]), undefined);
}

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

// Preview and Apply read the meshes at their assembly poses, without changing the source.
{
  const file = fixture("SW_Lime_4Lead.kicad_mod");
  const parts = switchModel();
  const original = parts[0]!.positions.slice();
  const at = (x: number) => parts.map((p, index) => checkMember(p.object, p.name, p.positions,
    { m: IDENTITY_POSE.m, t: [x, 0, 0] }, p.colour, index));
  assert.match(pluginCheck(file, at(0)), /passed for SW_Lime_4Lead .*4 pads/);
  assert.match(pluginCheck(file, at(0.3)), /failed for SW_Lime_4Lead .*0\.3 mm/);
  const compensated = file.replace("offset (xyz 0 0 0)", "offset (xyz -0.3 0 0)");
  assert.match(pluginCheck(compensated, at(0.3)), /failed for SW_Lime_4Lead .*as stored.*entry applied, the model passed/);
  assert.deepEqual(parts[0]!.positions, original);
}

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
  assert.deepEqual((r.seating.leads as string[]).sort(), ["Lead 1", "Lead 2", "Lead 3", "Lead 4"], "the parts named after pads are the leads");
  assert.ok((reply.pins as { ok: boolean }[]).every((row) => row.ok), "Lead 1 to Lead 4 lie over pads 1 to 4");
  assert.match(String(reply.verdict), /^KiCad model \(SMD, footprint SW_Lime_4Lead\.kicad_mod\): seating plane at z = 0; 4 feet on 4 pads, largest overhang 0 mm \(Lead \d\); origin at the anchor; every part coloured; inside the courtyard by 0\.5 mm; standoff 0\.1 mm; leads by name: 4 parts named after pads\.$/, String(reply.verdict));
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

// Entry adjustments belong to the referenced file. A recipe always checks the newly built geometry.
{
  const file = fixture("SW_Lime_4Lead.kicad_mod")
    .replace("SW_Lime_4Lead.step", "Other.step")
    .replace("offset (xyz 0 0 0)", "offset (xyz 0.3 0 0)");
  const footprint = readFootprint(file) as KicadFootprint;
  const parts = switchModel();
  const recipe = run(parts, { footprint });
  const result = recipe.reply as Reply;
  assert.equal(recipe.passed, true);
  assert.equal(result.asPlaced.passed, false);
  assert.equal((result.modelEntry.warnings as string[]).length, 1);
  assert.equal(recipe.rows.filter(row => row.warn).length, 1);
  assert.match(String(result.modelEntry.text), /Other\.step.*offset is \(0\.3, 0, 0\).*rotation is.*scale is.*Set offset and rotation to 0 and scale to 1/);
  assert.match(pluginCheck(file, parts), /passed.*entry applied, the model failed.*Other\.step/);
  const stepName = "SW_Lime_4Lead.step";
  assert.equal(run(parts, { footprint, stepName }).passed, true);
  assert.equal(run(parts, { footprint, stepName: "Other.stl" }).passed, true);
  assert.equal(run(parts, { footprint, stepName: "Other.stp" }).passed, true);
  const explicit = run(parts, { footprint, stepName, placement: "entry" });
  assert.equal(explicit.passed, false);
  assert.equal((explicit.reply as Reply).asStored.passed, true);
  const named = readFootprint(file.replace("Other.step", stepName)) as KicadFootprint;
  const matched = run(parts, { footprint: named, stepName: "test\\SW_Lime_4Lead.step" });
  assert.equal(matched.passed, false);
  assert.equal((matched.reply as Reply).asStored.passed, true);
  const second = run(parts, { footprint: { ...smd, models: [...smd.models, ...footprint.models] }, stepName: "/models/Other.step" });
  assert.equal(second.passed, false);
  assert.match(String((second.reply as Reply).modelEntry.text), /Only the matching entry \(Other\.step\)/);
}

// A synthetic footprint with non-uniform scale, three rotations and a translated anchor.
// Measurements taken independently from KiCad CLI 10.0.8 PCB -> GLB (see plan R8).
{
  const file = fixture("SW_Lime_4Lead.kicad_mod")
    .replace("offset (xyz 0 0 0)", "offset (xyz 2 -3 4)")
    .replace("rotate (xyz 0 0 0)", "rotate (xyz 25 40 65)")
    .replace("scale (xyz 1 1 1)", "scale (xyz 1.2 0.8 1.6)");
  const footprint = readFootprint(file) as KicadFootprint;
  const transform = kicadModelPose(footprint.models[0]!);
  const measured = applyPose(transform, [0.605, 1.5, 0.575]);
  const expected = [3.48435271, -2.68979622, 4.71690083];
  measured.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 1e-6, JSON.stringify(measured)));

  // Inverse of the measured GLB transform, independent of the app's rotation helpers.
  const parts = switchModel({ pose: {
    m: [0.26978698, -0.57856004, 0.53565634, 1.17024957, 0.17102535, -0.40468046, 0.08551268, 0.44161747, 0.43392003],
    t: [-4.41787943, -0.20870122, -0.58185305],
  } });
  const before = structuredClone({ parts, footprint });
  const placed = run(parts, { footprint, stepName: "SW_Lime_4Lead.step" });
  const r = placed.reply as Reply;
  assert.equal(placed.passed, true, JSON.stringify(placed.reply));
  assert.equal(r.asStored.passed, false);
  assert.equal(r.pads.ok, true);
  assert.equal(r.courtyard.insideByMm, 0.5);
  assert.equal(placed.reply.standoffMm, 0.1);
  assert.match(String(r.modelEntry.text), /scale is \(1\.2, 0\.8, 1\.6\)/);
  assert.ok(placed.rows.some(row => row.check === "asStored" && row.warn));
  assert.match(pluginCheck(file, parts), /failed.*as stored.*entry applied, the model passed/);
  assert.deepEqual({ parts, footprint }, before, "the check is read-only");
  const invalid = run(switchModel(), { footprint, stepName: "SW_Lime_4Lead.step" });
  assert.equal(invalid.passed, false, "the same entry spoils a correctly stored switch");
  assert.equal((invalid.reply as Reply).asStored.passed, true);
  const hidden = { ...footprint.models[0]!, hidden: true as const };
  assert.equal(run(switchModel(), { footprint: { ...smd, models: [hidden, ...smd.models] } }).passed, true);
  assert.equal(run(switchModel(), { footprint: { ...smd, models: [hidden] } }).passed, true);
  const multiple = run(switchModel(), { footprint: { ...smd, models: [...smd.models, ...footprint.models] } });
  assert.equal(multiple.passed, true);
  assert.match(String((multiple.reply as Reply).modelEntry.text), /Only the first visible entry/);
  const shifted = switchModel({ pose: { m: IDENTITY_POSE.m, t: [-0.3, 0, 0] } });
  const corrected = run(shifted, { stepName: "SW_Lime_4Lead.step", footprint: { ...smd, models: [{ ...smd.models[0]!, offset: [0.3, 0, 0] }] } });
  assert.equal(corrected.passed, true);
  assert.deepEqual((corrected.reply.asStored as Reply).origin.fix, { object: "Body", x: 0.3 });
  assert.equal((corrected.reply as Reply).origin.fix, undefined);
  const lifted = switchModel({ pose: { m: IDENTITY_POSE.m, t: [0, 0, 0.1] } });
  const seated = run(lifted, { stepName: "SW_Lime_4Lead.step", footprint: { ...smd, models: [{ ...smd.models[0]!, offset: [0, 0, -0.1] }] } });
  assert.equal(seated.passed, true);
  assert.match(String((seated.reply.asStored as Reply).seating.text), /model_place/);
  assert.ok(seated.rows.some(row => row.check === "asStored" && row.text.includes("model_place")));
}

// --- THT: two leads through two holes, pin 1 on the anchor.
{
  const lead = (x: number, i: number): KicadMember => {
    const positions = new Float32Array(box([x - 0.25, -0.25, -3], [x + 0.25, 0.25, 1]));
    return { object: `obj_${i}`, name: `Pin ${i}`, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour: "#c0c0c0", colourFrom: "part" };
  };
  const body = new Float32Array(box([-1, -1, 1], [3.54, 1, 3]));
  const members = [{ object: "obj_0", name: "Housing", positions: body, bboxMm: posedBounds(body, IDENTITY_POSE), colour: "#202020", colourFrom: "part" as const }, lead(0, 1), lead(2.54, 2)];
  const { reply, passed } = kicadCheck({ members, kind: null, footprint: tht, placement: "entry", placeTarget: { name: "Housing", pose: IDENTITY_POSE } });
  const r = reply as Reply;
  assert.equal(passed, false, "the entry turns pin 2 out of its hole");
  assert.equal(r.asStored.passed, true);
  assert.equal(reply.kind, "tht");
  assert.equal(r.pads.ok, false);
  assert.equal(reply.standoffMm, 1.5);
  assert.equal(r.origin.fix, undefined, "a placement mismatch cannot prescribe an edit to the stored model");
  assert.equal(r.modelEntry.ok, false, "(g): offset, rotation and file name are warnings");
  assert.equal((r.modelEntry.warnings as string[]).length, 3, JSON.stringify(r.modelEntry));
  // Check the untransformed version of the same holes and housing.
  const plain = { ...tht, models: [] };
  const straight = kicadCheck({ members, kind: null, footprint: plain });
  assert.equal(straight.passed, true);
  assert.equal((straight.reply as Reply).pads.ok, true);
  assert.equal(straight.reply.standoffMm, 1);
  // Moved by half a pitch: no lead in hole 2, and (d) finds the move.
  const shifted = members.map((m) => ({ ...m, positions: posed(Array.from(m.positions), { m: [...IDENTITY_POSE.m], t: [1.27, 0, 0] }) }));
  const moved = kicadCheck({ members: shifted.map((m) => ({ ...m, bboxMm: posedBounds(m.positions, IDENTITY_POSE) })), kind: null, footprint: plain, placeTarget: { name: "Housing", pose: { m: [...IDENTITY_POSE.m], t: [1.27, 0, 0] } } });
  assert.ok(!moved.passed);
  assert.deepEqual((moved.reply as Reply).origin.fix, { object: "Housing", x: 0 }, JSON.stringify((moved.reply as Reply).origin));
  // A lead with no hole under it: the body goes below the board instead.
  const sunk = kicadCheck({ members: [{ ...members[0]!, positions: new Float32Array(box([-1, -1, -1], [3.54, 1, 3])), bboxMm: { min: [-1, -1, -1], max: [3.54, 1, 3] } }, members[1]!, members[2]!], kind: null, footprint: plain });
  assert.equal((sunk.reply as Reply).seating.ok, false, "a body below the board away from the holes");
}

// --- Leads by name: a QFN whose moulded body is flush with its terminals (A1 = 0) on the hand-made 16-pin footprint
// (mcp/fixtures/kicad/QFN_Lime_16_3x3_EP.kicad_mod). A terminal 0.2 mm tall under each pad, the exposed pad too, and a
// body 3 × 3 × 0.85 standing on z = 0 over all of them.
{
  const qfn = readFootprint(fixture("QFN_Lime_16_3x3_EP.kicad_mod")) as KicadFootprint;
  const qfnModel = (opts: { names?: "pins" | "none" | "pin1"; nudge?: { pad: string; dy: number }; bodyZ?: number } = {}): KicadMember[] => {
    const member = (i: number, name: string, tri: number[], colour: string): KicadMember => {
      const positions = new Float32Array(tri);
      return { object: `obj_${i}`, name, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour, colourFrom: "part" };
    };
    const terminals = qfn.pads.map((pad, i) => {
      const xs = pad.corners.map((c) => c[0]);
      const ys = pad.corners.map((c) => c[1]);
      const dy = opts.nudge?.pad === pad.number ? opts.nudge.dy : 0;
      const name = opts.names === "none" || (opts.names === "pin1" && pad.number !== "1") ? (pad.number === "17" ? "EP" : `Terminal ${pad.number}`) : pad.number === "17" ? "Pad 17" : `Pin ${pad.number}`;
      return member(i + 1, name, box([Math.min(...xs) + 0.03, Math.min(...ys) + 0.03 + dy, 0], [Math.max(...xs) - 0.03, Math.max(...ys) - 0.03 + dy, 0.2]), "#c0c0c0");
    });
    return [member(0, "Body", box([-1.5, -1.5, opts.bodyZ ?? 0], [1.5, 1.5, 0.85]), "#1c1c1e"), ...terminals];
  };
  const runQfn = (members: KicadMember[]) => kicadCheck({ members, kind: null, footprint: qfn, footprintFile: "QFN_Lime_16_3x3_EP.kicad_mod", placeTarget: { name: "Body", pose: IDENTITY_POSE } });

  // (a) Named terminals: they are the leads, the flush body is not, and the standoff is 0.
  const right = runQfn(qfnModel());
  const r = right.reply as Reply;
  assert.ok(right.passed, JSON.stringify(right.reply, null, 1));
  assert.equal(r.seating.leadsFrom, "name");
  assert.equal((r.seating.leads as string[]).length, 17);
  assert.ok(!(r.seating.leads as string[]).includes("Body"), "a body on the seating plane is no lead when the leads are named");
  assert.equal(r.pads.ok, true, JSON.stringify(r.pads));
  assert.equal(r.pads.offPad, undefined, "the body's outline is no foot");
  assert.equal(right.reply.standoffMm, 0, "a flush body stands 0 mm off the board");
  assert.match(String(right.reply.verdict), /; standoff 0 mm; leads by name: 17 parts named after pads\.$/, String(right.reply.verdict));

  // (b) The same model unnamed: by height, as before. The body stands on z = 0 over every pad, so it is a lead whose
  // one foot spans them all, and (c) fails.
  const unnamed = runQfn(qfnModel({ names: "none" }));
  const u = unnamed.reply as Reply;
  assert.ok(!unnamed.passed);
  assert.equal(u.seating.leadsFrom, "height");
  assert.ok((u.seating.leads as string[]).includes("Body"), JSON.stringify(u.seating));
  assert.equal(u.pads.ok, false);
  assert.ok((u.pads.bridges as { part: string }[]).some((row) => row.part === "Body"), JSON.stringify(u.pads));
  assert.match(String(unnamed.reply.verdict), /; leads by height\.$/, String(unnamed.reply.verdict));

  // Only Pin 1 named, on a body raised 0.02 mm: the names do not cover the pads, so the leads are found by height as
  // they were before leads by name, the model passes, and the verdict says why.
  const some = runQfn(qfnModel({ names: "pin1", bodyZ: 0.02 }));
  const s1 = some.reply as Reply;
  assert.ok(some.passed, JSON.stringify(some.reply, null, 1));
  assert.equal(s1.seating.leadsFrom, "height");
  assert.equal(s1.seating.leadsFromWhy, "1 of 17 pads has a part named after it");
  assert.equal((s1.seating.leads as string[]).length, 17);
  assert.ok(!(s1.seating.leads as string[]).includes("Body"));
  assert.equal(some.reply.standoffMm, 0.02);
  assert.match(String(some.reply.verdict), /; standoff 0\.02 mm; leads by height \(1 of 17 pads has a part named after it\)\.$/, String(some.reply.verdict));

  // (c) A named lead off its pad still fails: Pin 3 moved half a pitch, between pads 2 and 3.
  const off = runQfn(qfnModel({ nudge: { pad: "3", dy: 0.25 } }));
  const o = off.reply as Reply;
  assert.ok(!off.passed);
  assert.equal(o.pads.ok, false);
  assert.deepEqual(o.pads.noFoot, ["3"], JSON.stringify(o.pads));
  assert.ok((off.reply.pins as { part: string; ok: boolean }[]).some((row) => row.part === "Pin 3" && !row.ok), "Pin 3 is not over pad 3");

  // (d) A body that is no lead may touch z = 0, never go below it.
  const sunk = runQfn(qfnModel({ bodyZ: -0.05 }));
  const k = sunk.reply as Reply;
  assert.ok(!sunk.passed);
  assert.equal(k.seating.ok, false);
  assert.match(String(k.seating.text), /^Body goes below the board's top, to z = −0\.05 mm/, String(k.seating.text));
  // The exposed pad can have a word as its identifier or share a peripheral pin's net.
  const ep = qfn.pads.at(-1)!;
  for (const id of ["EP", "GND", "1"]) {
    ep.number = id;
    const model = qfnModel();
    const result = runQfn(model);
    assert.ok(result.passed, JSON.stringify(result.reply));
    assert.equal((result.reply as Reply).seating.leadsFrom, "name");
    if (id === "1") {
      const missing = runQfn(model.filter((part) => part.object !== "obj_1"));
      assert.equal(missing.passed, false);
      assert.deepEqual((missing.reply as Reply).pads.noFoot, ["1"]);
    }
  }

}

// --- Pads that share a number are one net: a QFN whose exposed pad 17 has a back-copper copy and five plated thermal
// vias, all numbered 17. One foot over the whole cluster is no bridge; a foot over pads of different numbers still is.
{
  const base = fixture("QFN_Lime_16_3x3_EP.kicad_mod");
  const vias = [[-0.5, -0.5], [0.5, -0.5], [0, 0], [-0.5, 0.5], [0.5, 0.5]].map(([x, y]) => `\t(pad "17" thru_hole circle (at ${x} ${y}) (size 0.5 0.5) (drill 0.25) (layers "*.Cu"))`).join("\n");
  const back = '\t(pad "17" smd rect (at 0 0) (size 1.7 1.7) (layers "B.Cu"))';
  const text = base.replace('\t(model ', `${back}\n${vias}\n\t(model `);
  const qfn = readFootprint(text) as KicadFootprint;
  assert.equal(qfn.pads.filter((pad) => pad.number === "17").length, 6, "the exposed pad and five vias (the back copy is left out)");
  const model = (opts: { bridge?: boolean; epOver?: number } = {}): KicadMember[] => {
    const member = (i: number, name: string, tri: number[], colour: string): KicadMember => {
      const positions = new Float32Array(tri);
      return { object: `obj_${i}`, name, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour, colourFrom: "part" };
    };
    const terminals = base.match(/\(pad "\d+"/g)!.map((_, i) => i + 1).map((n) => {
      const pad = qfn.pads.find((row) => row.number === String(n))!;
      const xs = pad.corners.map((c) => c[0]);
      const ys = pad.corners.map((c) => c[1]);
      // The bridging foot for pad 16 reaches across to pad 1.
      const wide = opts.bridge && n === 16;
      const [x0, y0, x1, y1] = [Math.min(...xs) + 0.03, Math.min(...ys) + 0.03, Math.max(...xs) - 0.03, Math.max(...ys) - 0.03];
      if (n === 17 && opts.epOver) return member(n, "Pin 17", box([x0, y0, 0], [x1 + opts.epOver, y1, 0.2]), "#c0c0c0");
      return member(n, n === 17 ? "Pin 17" : `Pin ${n}`, wide ? box([-1.7, 0.6, 0], [x1, y1, 0.2]) : box([x0, y0, 0], [x1, y1, 0.2]), "#c0c0c0");
    });
    return [member(0, "Body", box([-1.5, -1.5, 0], [1.5, 1.5, 0.85]), "#1c1c1e"), ...terminals];
  };
  const runQfn = (members: KicadMember[]) => kicadCheck({ members, kind: null, footprint: qfn, footprintFile: "QFN_Lime_16_3x3_EP_vias.kicad_mod", placeTarget: { name: "Body", pose: IDENTITY_POSE } });

  // (a) Built right: Pin 1 to Pin 16 and Pin 17 over the exposed pad, which covers its five vias. It passes.
  const right = runQfn(model());
  const r = right.reply as Reply;
  assert.ok(right.passed, JSON.stringify(right.reply, null, 1));
  assert.equal(r.pads.ok, true, JSON.stringify(r.pads));
  assert.ok(!/spans/.test(JSON.stringify(right.reply)), "a same-number cluster is no bridge");
  assert.equal(r.pads.bridges, undefined);
  assert.equal(r.origin.ok, true, JSON.stringify(r.origin));
  // (c) The count is by number: 17 pads, 17 feet; the vias need no foot of their own.
  assert.match(String(r.pads.text), /^17 feet on 17 pads/, String(r.pads.text));

  // (c) The EP foot sits on its pad and covers the vias: no overhang, and no "Pin 17" overhang in the verdict.
  assert.ok((r.pads.largestOverhangMm as number) <= 0.05, JSON.stringify(r.pads));
  assert.ok(!/overhang[^.]*Pin 17/.test(String(right.reply.verdict)) || (r.pads.largestOverhangMm as number) <= 0.05, String(right.reply.verdict));
  assert.ok(!/1\.9\d? mm/.test(String(r.pads.text)), String(r.pads.text));
  assert.ok((r.pads.pads as { pad: string; overhangMm?: number }[]).filter((row) => row.pad === "17").every((row) => (row.overhangMm ?? 0) <= 0.05), JSON.stringify(r.pads));

  // (c) An EP foot 0.3 mm larger than the EP on one side (the 0.03 is the inset the test feet have) overhangs by 0.3 on
  // every row of net 17. Such a foot also reaches the lead pads beside the EP, so only the 17 rows are read here.
  const big = runQfn(model({ epOver: 0.33 }));
  const g = big.reply as Reply;
  const rows17 = (g.pads.pads as { pad: string; overhangMm?: number }[]).filter((row) => row.pad === "17");
  assert.equal(rows17.length, 6);
  assert.ok(rows17.every((row) => Math.abs((row.overhangMm ?? 0) - 0.3) <= 0.02), JSON.stringify(rows17));

  // (b) A foot over pad 16 and pad 1 (different numbers) is still a bridge, said with each number once.
  const bridged = runQfn(model({ bridge: true }));
  const b = bridged.reply as Reply;
  assert.ok(!bridged.passed);
  assert.equal(b.pads.ok, false);
  const rows = b.pads.bridges as { part: string; pads: string[] }[];
  assert.ok(rows.some((row) => row.part === "Pin 16" && row.pads.includes("16") && row.pads.includes("1")), JSON.stringify(b.pads));
  assert.ok(!/(\d+) and \1\b/.test(String(b.pads.text)), String(b.pads.text));

  // (c) With Pin 17 moved off the exposed pad, the count is 16 of 17 (the vias do not add five), and 17 is named once.
  const moved = (m: KicadMember): KicadMember => {
    const positions = m.positions.map((v, i) => (i % 3 === 0 ? v + 5 : v));
    return { ...m, positions, bboxMm: posedBounds(positions, IDENTITY_POSE) };
  };
  const noEp = runQfn(model().map((m) => (m.name === "Pin 17" ? moved(m) : m)));
  const n = noEp.reply as Reply;
  assert.equal(n.pads.ok, false);
  assert.deepEqual(n.pads.noFoot, ["17"], JSON.stringify(n.pads));
  assert.match(String(n.pads.text), /^16 of 17 pads have a foot; no foot on pad 17/, String(n.pads.text));
}

// --- A part named after pad N is over it when it lies over any lead pad of N's net, not one picked at random: an
// HTSSOP whose exposed pad 17 has four plated thermal vias outside it, at y = ±2.4, all numbered 17 and listed before it.
{
  const base = fixture("HTSSOP_Lime_16_EP.kicad_mod");
  const vias = [[-1.12, -2.4], [1.12, -2.4], [-1.12, 2.4], [1.12, 2.4]].map(([x, y]) => `\t(pad "17" thru_hole circle (at ${x} ${y}) (size 0.5 0.5) (drill 0.25) (layers "*.Cu"))`).join("\n");
  const ht = readFootprint(base.replace("\t(pad \"17\" ", `${vias}\n\t(pad "17" `)) as KicadFootprint;
  assert.equal(ht.pads.filter((pad) => pad.number === "17").length, 5, "the exposed pad and four vias");
  const model = (opts: { epAway?: number } = {}): KicadMember[] => {
    const member = (i: number, name: string, tri: number[], colour: string): KicadMember => {
      const positions = new Float32Array(tri);
      return { object: `obj_${i}`, name, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour, colourFrom: "part" };
    };
    const terminals = Array.from({ length: 17 }, (_, i) => i + 1).map((n) => {
      // Pin 17 is the exposed pad's own foot (the biggest pad of its net), not any via.
      const pad = ht.pads.filter((row) => row.number === String(n)).reduce((best, row) => (row.size[0] * row.size[1] > best.size[0] * best.size[1] ? row : best));
      const xs = pad.corners.map((c) => c[0]);
      const ys = pad.corners.map((c) => c[1]);
      const dy = n === 17 ? (opts.epAway ?? 0) : 0;
      return member(n, `Pin ${n}`, box([Math.min(...xs) + 0.03, Math.min(...ys) + 0.03 + dy, 0], [Math.max(...xs) - 0.03, Math.max(...ys) - 0.03 + dy, 0.2]), "#c0c0c0");
    });
    return [member(0, "Body", box([-2, -2, 0.1], [2, 2, 1.1]), "#1c1c1e"), ...terminals];
  };
  const runHt = (members: KicadMember[]) => kicadCheck({ members, kind: null, footprint: ht, footprintFile: "HTSSOP_Lime_16_EP_vias.kicad_mod", placeTarget: { name: "Body", pose: IDENTITY_POSE } });

  // (a) Built right: Pin 17 over the exposed pad passes, with its Pin 17 row ok.
  const right = runHt(model());
  const r = right.reply as Reply & { pins: { part: string; pad: string; ok: boolean; text: string }[] };
  const row17 = r.pins.find((row) => row.part === "Pin 17")!;
  assert.ok(row17.ok, JSON.stringify(row17));
  assert.equal(row17.text, "Pin 17 is over pad 17.");
  assert.ok(right.passed, JSON.stringify(right.reply, null, 1));

  // (b) Pin 17 moved 8 mm off the exposed pad and clear of every via: it fails, and names the exposed pad's place
  // (0, 0), never a via's.
  const off = runHt(model({ epAway: 8 }));
  const o = off.reply as typeof r;
  assert.ok(!off.passed);
  const bad = o.pins.find((row) => row.part === "Pin 17")!;
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.match(bad.text, /^Pin 17 is named after pad 17 but is not over it \(pad 17 is at \(0, 0\) in the footprint's numbers\)\.$/, bad.text);
  assert.ok(!/2\.4/.test(bad.text), bad.text);
}

// --- Uneven rows: lands that sit outward of the feet do not bias the origin (SOT-23-3 is 2+1, SOT-23-5 is 3+2).
type Land = { n: string; x: number; y: number }; // a land's centre in the footprint's numbers
/** A body and feet named "Pin N", each 0.3 mm inward of its land's centre (the land sits outward of the foot). */
function landed(lands: Land[], at: [number, number] = [0, 0], bodyHalfX = 1.5): { members: KicadMember[]; pads: KicadPad[] } {
  const tri = [
    { name: "Body", tri: box([-bodyHalfX, -1.3, 0.1], [bodyHalfX, 1.3, 1.1]) },
    ...lands.map((l) => {
      const x = l.x - Math.sign(l.x) * 0.3;
      return { name: `Pin ${l.n}`, tri: box([x - 0.3, -l.y - 0.2, 0], [x + 0.3, -l.y + 0.2, 0.2]) };
    }),
  ];
  const members = tri.map((t, i): KicadMember => {
    const positions = posed(t.tri, { m: [...IDENTITY_POSE.m], t: [at[0], at[1], 0] } as Affine);
    return { object: `obj_${i + 1}`, name: t.name, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour: "#808080", colourFrom: "part" };
  });
  const pads = lands.map((l) => toModelFrame({ number: l.n, type: "smd", shape: "rect", x: l.x, y: l.y, w: 0.9, h: 0.6, angle: 0 }));
  return { members, pads };
}
function placeMembers(model: ReturnType<typeof landed>, pose: Affine) {
  const members = model.members.map((member) => {
    const positions = posed(Array.from(member.positions), pose);
    return { ...member, positions, bboxMm: posedBounds(positions, IDENTITY_POSE) };
  });
  return { ...model, members };
}
const checkLanded = (m: { members: KicadMember[]; pads: KicadPad[] }, pose: Affine = IDENTITY_POSE) => kicadCheck({ members: m.members, kind: "smd", footprint: null, pads: m.pads, placeTarget: { name: "Body", pose } });
{
  const sot3: Land[] = [{ n: "1", x: -1.3, y: -0.95 }, { n: "2", x: -1.3, y: 0.95 }, { n: "3", x: 1.3, y: 0 }];
  const sot5: Land[] = [{ n: "1", x: -1.3, y: -0.95 }, { n: "2", x: -1.3, y: 0 }, { n: "3", x: -1.3, y: 0.95 }, { n: "4", x: 1.3, y: 0.95 }, { n: "5", x: 1.3, y: -0.95 }];
  for (const [label, lands] of [["SOT-23-3", sot3], ["SOT-23-5", sot5]] as const) {
    // (a) Built right: it passes, the origin is the anchor, nothing is "off its pad".
    for (const angle of [90, 180, 270]) {
      const m = eulerOrient(0, 0, angle) as Affine["m"];
      for (const dx of [0, 0.1]) {
        const model = placeMembers(landed(lands), { m, t: [dx, 0, 0] });
        model.pads = lands.map(({ n, x, y }) => toModelFrame({
          number: n, type: "smd", shape: "rect", w: 0.9, h: 0.6, angle,
          x: m[0] * x - m[1] * y, y: m[4] * y - m[3] * x,
        }));
        const result = checkLanded(model);
        assert.equal(result.passed, dx === 0, label);
        assert.equal((result.reply as Reply).pads.shiftMm, dx, label);
      }
    }
    const right = checkLanded(landed(lands));
    const rr = right.reply as Reply;
    assert.ok(right.passed, `${label}: ${JSON.stringify(right.reply, null, 1)}`);
    assert.equal(rr.pads.shiftMm, 0, `${label}: the lands' outward offset is no shift`);
    assert.equal(rr.origin.ok, true, label);
    assert.ok(!/off its pad/.test(String(rr.pads.text)), label);
    assert.match(String(right.reply.verdict), /origin at the anchor/, label);
    // (b) The same model 0.1 mm off in X: it fails, the origin row is off, and the call moves it back by -0.1.
    const pose: Affine = { m: [...IDENTITY_POSE.m], t: [0.1, 0, 0] };
    const moved = checkLanded(landed(lands, [0.1, 0]), pose);
    const mr = moved.reply as Reply;
    assert.ok(!moved.passed, label);
    assert.equal(mr.pads.shiftMm, 0.1, `${label}: ${JSON.stringify(mr.pads)}`);
    assert.match(String(mr.pads.text), /0\.1 mm off its pad/, label);
    assert.equal(mr.origin.ok, false, label);
    assert.ok(Math.abs(Number((mr.origin.fixMoveMm as number[])[0]) + 0.1) < 1e-6, `${label}: the move is -0.1 in X: ${JSON.stringify(mr.origin)}`);
    assert.ok(Math.abs(Number((mr.origin.fix as { x: number }).x)) < 1e-6, `${label}: the call puts the part back at x 0: ${JSON.stringify(mr.origin.fix)}`);
  }
  // (c) A symmetric SOIC-like part (2+2, lands outward of the feet) keeps the plain mean.
  const soic: Land[] = [{ n: "1", x: -2.7, y: -0.635 }, { n: "2", x: -2.7, y: 0.635 }, { n: "3", x: 2.7, y: 0.635 }, { n: "4", x: 2.7, y: -0.635 }];
  // Geometry alone admits two orientations. Reapply the actual absolute model_place arguments.
  for (const [angle, x] of [[90, 0.2], [180, 0.2], [180, 0]] as const) {
    const model = landed(soic);
    const pose: Affine = { m: eulerOrient(0, 0, angle) as Affine["m"], t: [x, 0, 0] };
    const result = checkLanded(placeMembers(model, pose), pose);
    assert.equal(result.passed, false);
    const fix = (result.reply as Reply).origin.fix as { turnZ?: number; x?: number; y?: number };
    assert.ok(fix);
    const next: Affine = { m: eulerOrient(0, 0, fix.turnZ ?? angle) as Affine["m"], t: [fix.x ?? x, fix.y ?? 0, 0] };
    const checked = checkLanded(placeMembers(model, next), next);
    assert.ok(checked.passed, JSON.stringify(checked.reply));
  }
  const sym = checkLanded(landed(soic, [0, 0], 2));
  assert.ok(sym.passed, JSON.stringify(sym.reply, null, 1));
  assert.equal((sym.reply as Reply).pads.shiftMm, 0);
  const symMoved = checkLanded(landed(soic, [0.1, 0], 2), { m: [...IDENTITY_POSE.m], t: [0.1, 0, 0] });
  assert.equal((symMoved.reply as Reply).pads.shiftMm, 0.1);
}

// --- Named leads pair pad N with Pin N. A square LQFP turned 90° or 180° lands every foot on another pin's pad;
// nearest-foot pairing would call that a full set of feet, a fraction of a millimetre off. An unrotated model passes.
{
  const lqfp = readFootprint(fixture("LQFP_Lime_64_10x10.kicad_mod")) as KicadFootprint;
  const lqfpModel = (named: boolean): KicadMember[] => {
    const member = (i: number, partName: string, tri: number[], colour: string): KicadMember => {
      const positions = new Float32Array(tri);
      return { object: `obj_${i}`, name: partName, positions, bboxMm: posedBounds(positions, IDENTITY_POSE), colour, colourFrom: "part" };
    };
    const pins = lqfp.pads.map((pad, i) => {
      const xs = pad.corners.map((c) => c[0]);
      const ys = pad.corners.map((c) => c[1]);
      return member(i + 1, named ? `Pin ${pad.number}` : `Terminal ${pad.number}`, box([Math.min(...xs) + 0.02, Math.min(...ys) + 0.02, 0], [Math.max(...xs) - 0.02, Math.max(...ys) - 0.02, 0.2]), "#c0c0c0");
    });
    return [member(0, "Body", box([-5, -5, 0.1], [5, 5, 1.4]), "#1c1c1e"), ...pins];
  };
  const at = (members: KicadMember[], pose: Affine) => members.map((member) => {
    const positions = posed(Array.from(member.positions), pose);
    return { ...member, positions, bboxMm: posedBounds(positions, IDENTITY_POSE) };
  });
  const runLqfp = (members: KicadMember[], pose: Affine = IDENTITY_POSE) => kicadCheck({ members, kind: null, footprint: lqfp, footprintFile: "LQFP_Lime_64_10x10.kicad_mod", placeTarget: { name: "Body", pose } });
  type PadRow = { pad: string; lead: string | null };

  const right = runLqfp(lqfpModel(true));
  const rr = right.reply as Reply;
  assert.ok(right.passed, JSON.stringify(right.reply, null, 1));
  assert.equal(rr.seating.leadsFrom, "name");
  assert.equal(rr.pads.ok, true);
  assert.match(String(rr.pads.text), /^64 feet on 64 pads/, String(rr.pads.text));
  assert.ok(!/another pin/.test(String(rr.pads.text)), String(rr.pads.text));
  assert.ok((rr.pads.pads as PadRow[]).every((row) => row.lead === `Pin ${row.pad}`), JSON.stringify(rr.pads.pads));

  for (const deg of [90, 180]) {
    const pose: Affine = { m: eulerOrient(0, 0, deg) as Affine["m"], t: [0, 0, 0] };
    const turned = runLqfp(at(lqfpModel(true), pose), pose);
    const tr = turned.reply as Reply;
    assert.equal(tr.seating.leadsFrom, "name", String(deg));
    assert.equal(tr.pads.ok, false, JSON.stringify(tr.pads));
    assert.equal(tr.pads.text, "0 of 64 pads have a foot; 64 feet are on another pin's pad.", String(tr.pads.text));
    assert.ok(!/off its pad/.test(String(tr.pads.text)), String(tr.pads.text));
    assert.ok((tr.pads.pads as PadRow[]).every((row) => row.lead === null), `${deg}: a pad must not take the nearest foot`);
    assert.ok((turned.reply.pins as { ok: boolean }[]).some((row) => !row.ok), String(deg));
    assert.equal(tr.origin.ok, false, String(deg));
  }

  // The same named model moved 0.1 mm, still on its own pads: the shared shift, not a swapped pin.
  const shiftedPose: Affine = { m: [...IDENTITY_POSE.m], t: [0.1, 0, 0] };
  const shifted = runLqfp(at(lqfpModel(true), shiftedPose), shiftedPose);
  const sr = shifted.reply as Reply;
  assert.equal(sr.pads.ok, false);
  assert.equal(sr.pads.shiftMm, 0.1, JSON.stringify(sr.pads));
  assert.match(String(sr.pads.text), /0\.1 mm off its pad/, String(sr.pads.text));
  assert.ok(!/another pin/.test(String(sr.pads.text)), String(sr.pads.text));

  // Leads found by height keep nearest-foot pairing: a turn does not say the feet are on another pin's pad.
  const pose90: Affine = { m: eulerOrient(0, 0, 90) as Affine["m"], t: [0, 0, 0] };
  const unnamed = runLqfp(at(lqfpModel(false), pose90), pose90);
  const ur = unnamed.reply as Reply;
  assert.equal(ur.seating.leadsFrom, "height");
  assert.ok(!/another pin/.test(String(ur.pads.text)), String(ur.pads.text));
}

// --- One named foot on another pin's pad: singular, and that pad stays paired with its own pin.
{
  const swapped = run(switchModel({ feetAt: [[-3, 2], [3, -1.5], [3, -1.5], [-3, -1.5]] }));
  const r = swapped.reply as Reply;
  assert.ok(!swapped.passed);
  assert.equal(r.seating.leadsFrom, "name");
  assert.equal(r.pads.ok, false);
  assert.equal(r.pads.text, "3 of 4 pads have a foot; 1 foot is on another pin's pad.", String(r.pads.text));
  const rows = r.pads.pads as { pad: string; lead: string | null }[];
  assert.equal(rows.find((row) => row.pad === "2")!.lead, null);
  assert.equal(rows.find((row) => row.pad === "3")!.lead, "Lead 3");
}

// --- The call composes with the pose the part has.
const call = placeCall({ name: "Root", pose: { m: eulerOrient(0, 0, 90) as Affine["m"], t: [1, 2, 0] } }, -90, [0.5, 0], 0);
assert.deepEqual(call.args, { object: "Root", turnZ: 0, x: 2.5, y: -1 }, JSON.stringify(call.args));

// --- toModelFrame is the one negation: a pad typed at footprint y 2 is at model y −2.
assert.deepEqual(toModelFrame({ number: "1", type: "smd", shape: "rect", x: 1, y: 2, w: 1, h: 1, angle: 0 }).at, [1, -2]);

console.log("kicad-check tests passed");
