/**
 * Set origin and workplane axes over MCP (docs/plan-kicad-parts.md D7 and D9, milestones 3 and 5), on the stand-in engine.
 *
 * 1. Set origin on a free part: the probe passes without the kernel and says the new box; the apply moves the part's
 *    own frame (the box moves, the volume stays); model_undo takes it back; a step that changes nothing is refused.
 * 2. On a member of an assembly, root or not, it is refused with its sentence, and nothing changes.
 * 3. Named planes: an extrude on plane XZ is the extrude on turn [90, 0, 0], stored the same and echoed with u, v and w;
 *    flip, a loft section and workplane_set take a name too; plane with turn, flip alone and plane with a face are
 *    refused with a sentence.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SET_ORIGIN_FITS, SET_ORIGIN_MEMBER, SET_ORIGIN_NOTHING } from "../src/model-set-origin.ts";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-set-origin-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_FAKE = "1";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2000)}`);
}
type Box = { min: number[]; max: number[] };
const near = (a: readonly number[] | undefined, b: readonly number[], eps = 1e-4) => !!a && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);
const nearBox = (a: Box | undefined, b: Box, eps = 1e-4) => !!a && near(a.min, b.min, eps) && near(a.max, b.max, eps);

const session = new Session(fakeEngine());
const call = async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
};
const boundsOf = async (object: string) => (await call("model_describe", { object, limit: 0 })).bounds as Box | undefined;

// --- 1. A free part.
const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 10, dz: 6 })).object);
const before = await call("model_describe", { object: part, limit: 0 });
const box = before.bounds as Box;
const plateRow = async () => ((await call("plate_list", {})).objects as { object: string; bboxMm: Box; assembledMm: Box }[]).find((row) => row.object === part)!;
const bedBefore = (await plateRow()).bboxMm;
check("a 20 x 10 x 6 box stands centred on z = 0", nearBox(box, { min: [-10, -5, 0], max: [10, 5, 6] }), box);

const op = { kind: "setOrigin", point: [10, 5, 0], turn: [0, 0, 90] };
const probed = await call("model_probe", { object: part, op });
check("the probe passes without the kernel and says so", probed.ok === true && probed.reason === SET_ORIGIN_FITS, probed);
const after = (probed.metrics as { after?: { bbox?: Box } } | undefined)?.after?.bbox;
check("and gives the box it will have: moved to the corner at +X +Y, then turned about Z", nearBox(after, { min: [0, -20, 0], max: [10, 0, 6] }), probed.metrics);
check("the stored step is the typed one, in the part's own frame", JSON.stringify(probed.stored) === JSON.stringify(op), probed.stored);

const applied = await call("model_apply", { object: part, op, probe: true });
check("set origin applies", applied.ok === true, applied);
const moved = await call("model_describe", { object: part, limit: 0 });
check("the part's box moved and turned", nearBox(moved.bounds as Box, { min: [0, -20, 0], max: [10, 0, 6] }), moved.bounds);
check("its volume stayed", Math.abs(Number(moved.volumeMm3) - Number(before.volumeMm3)) < 1e-6, [moved.volumeMm3, before.volumeMm3]);
const history = await call("model_history", { object: part });
const labels = ((history.nodes ?? []) as { label?: string }[]).map((row) => row.label);
check("the history names the step", labels.includes("Set origin to 10, 5, 0, turn 0, 0, 90°"), labels);

const undone = await call("model_undo", { object: part });
check("model_undo takes it back", undone.ok === true && nearBox(await boundsOf(part), box), [undone, await boundsOf(part)]);
const redone = await call("model_redo", { object: part });
check("model_redo puts it again", redone.ok === true && nearBox(await boundsOf(part), { min: [0, -20, 0], max: [10, 0, 6] }), [redone, await boundsOf(part)]);

// The print layout does not move: the plate takes the turned solid with its orient turned back, so the part lies on
// the bed as it did, and only its own frame (what a part export writes) changed.
const committed = await call("model_commit", { object: part });
check("the step commits to the plate", committed.ok === true, committed);
const plated = await plateRow();
check("on the bed the part lies as it did", nearBox(plated.bboxMm, bedBefore), [plated.bboxMm, bedBefore]);
check("in design space it stands in its new frame", nearBox(plated.assembledMm, { min: [0, -20, 0], max: [10, 0, 6] }), plated.assembledMm);
const orientShown = (session.objects.find((row) => row.id === part) as unknown as { orient: number[] }).orient;
check("its orient is the quarter turn back about Z", near(orientShown, [0, 1, 0, -1, 0, 0, 0, 0, 1], 1e-9), orientShown);
await call("model_undo", { object: part });
await call("model_commit", { object: part });
const unplated = (session.objects.find((row) => row.id === part) as unknown as { orient: number[] }).orient;
check("committing the step before it turns the orient back again", near(unplated, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-9) && nearBox((await plateRow()).bboxMm, bedBefore), [unplated, (await plateRow()).bboxMm]);
await call("model_redo", { object: part });

const nothing = await call("model_probe", { object: part, op: { kind: "setOrigin", point: [0, 0, 0], turn: [0, 0, 0] } });
check("a step that changes nothing is refused with its sentence", nothing.ok === false && String(nothing.reason).includes(SET_ORIGIN_NOTHING), nothing);
const turnOnly = await call("model_probe", { object: part, op: { kind: "setOrigin", point: [0, 0, 0], turn: [90, 0, 0] } });
check("a turn alone is a step", turnOnly.ok === true, turnOnly);
const noTurn = await call("model_probe", { object: part, op: { kind: "setOrigin", point: [1, 2, 3] } });
check("a point alone is a step, with no turn", noTurn.ok === true && JSON.stringify((noTurn.stored as { turn?: unknown }).turn) === "[0,0,0]", noTurn);

// --- 2. Members of an assembly.
const base = String((await call("solid_new", { primitive: "box", dx: 30, dy: 30, dz: 4, name: "Base" })).object);
const lead = String((await call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 6, name: "Lead" })).object);
const joined = await call("model_place", { object: lead, to: base, x: 5, y: 0, z: 4 });
check("a lead joins the base's assembly", joined.ok === true, joined);
const leadBox = await boundsOf(lead);
for (const [name, object] of [["the member", lead], ["the root", base]] as const) {
  const refused = await call("model_apply", { object, op: { kind: "setOrigin", point: [1, 0, 0] }, probe: true });
  check(`set origin on ${name} is refused with its sentence`, refused.ok === false && String(refused.reason).includes(SET_ORIGIN_MEMBER), refused);
}
check("and nothing changed", nearBox(await boundsOf(lead), leadBox!), [await boundsOf(lead), leadBox]);
const leadHistory = await call("model_history", { object: lead });
check("the member's history has no new step", ((leadHistory.nodes ?? []) as unknown[]).length === 1, leadHistory.nodes);

// --- 3. Named planes.
const plate = String((await call("solid_new", { primitive: "box", dx: 40, dy: 40, dz: 10 })).object);
const profile = [[-5, 0], [5, 0], [5, 4], [-5, 4]];
const named = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", origin: [0, 20, 5], plane: "XZ", profile, depth: 3 } });
const turned = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", origin: [0, 20, 5], turn: [90, 0, 0], profile, depth: 3 } });
check("an extrude on plane XZ probes", named.ok === true, named);
check("and stores the same step as turn [90, 0, 0]", JSON.stringify(named.stored) === JSON.stringify(turned.stored), { named: named.stored, turned: turned.stored });
check("its echo gives U = +X, V = +Z and W = -Y", near(named.u as number[], [1, 0, 0]) && near(named.v as number[], [0, 0, 1]) && near(named.w as number[], [0, -1, 0]), [named.u, named.v, named.w]);
const flipped = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", origin: [0, 20, 5], plane: "XZ", flip: true, profile, depth: 3 } });
check("flipped, U and W reverse and V stays up", near(flipped.u as number[], [-1, 0, 0]) && near(flipped.v as number[], [0, 0, 1]) && near(flipped.w as number[], [0, 1, 0]), [flipped.u, flipped.v, flipped.w]);
const yz = await call("model_probe", { object: plate, op: { kind: "revolve", op: "fuse", origin: [20, 0, 5], plane: "YZ", profile: [[0, 0], [4, 0], [4, 4], [0, 4]], angleDeg: 180 } });
check("a revolve takes a plane: YZ is U = +Y, V = +Z, W = +X", near(yz.u as number[], [0, 1, 0]) && near(yz.v as number[], [0, 0, 1]) && near(yz.w as number[], [1, 0, 0]), [yz.ok, yz.reason, yz.u, yz.v, yz.w]);
const loft = await call("model_probe", { object: plate, op: { kind: "loft", op: "fuse", sections: [{ origin: [0, 0, 10], plane: "XY", radius: 4 }, { origin: [0, 0, 16], radius: 2 }] } });
check("a loft section takes a plane", (loft.stored as { sections?: { turn?: number[] }[] } | undefined)?.sections?.[0]?.turn?.join() === "0,0,0", loft);

const both = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", plane: "XZ", turn: [90, 0, 0], profile, depth: 3 } });
check("plane with turn is refused", both.ok === false && String(both.reason).includes("Give plane or turn, not both."), both);
const flipAlone = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", origin: [0, 0, 10], flip: true, profile, depth: 3 } });
check("flip without a plane is refused", flipAlone.ok === false && String(flipAlone.reason).includes("flip turns a named plane over"), flipAlone);
const onFace = await call("model_probe", { object: plate, op: { kind: "extrude", op: "fuse", faceIndex: 0, plane: "XY", profile, depth: 3 } });
check("plane with a face is refused", onFace.ok === false && String(onFace.reason).includes("Give plane or a face, not both."), onFace);

const wp = await call("workplane_set", { object: plate, plane: "YZ", flip: true, origin: [1, 2, 3] });
check("workplane_set takes a plane and answers u, v and w", wp.ok === true && near(wp.u as number[], [0, -1, 0]) && near(wp.v as number[], [0, 0, 1]) && near(wp.w as number[], [-1, 0, 0]) && near(wp.origin as number[], [1, 2, 3]), wp);
const wpTurn = await call("workplane_set", { object: plate, origin: [0, 0, 0], turn: [90, 0, 0] });
check("workplane_set by turn answers w too", near(wpTurn.w as number[], [0, -1, 0]), wpTurn);
const wpBoth = await call("workplane_set", { object: plate, plane: "XY", faceIndex: 0 });
check("workplane_set refuses plane with a face", wpBoth.ok === false && String(wpBoth.reason).includes("not both"), wpBoth);

if (failed) {
  console.error(`set-origin: ${failed} failed`);
  process.exit(1);
}
console.log("set-origin: ok");
process.exit(0);
