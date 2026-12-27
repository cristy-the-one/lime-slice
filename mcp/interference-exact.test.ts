/**
 * Assemblies M7 (docs/plan-assemblies.md, section 6 and D11), through the MCP server against real Open CASCADE:
 * model_check {interference, exact} measures each pair's common volume. A pin that fits its hole shares no volume; one
 * too wide shares the ring it overlaps; one wider by a sliver reads as a touch. Skips when LIME_OCCT_BRIDGE is unset,
 * and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("interference-exact: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("interference-exact: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-interference-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

type Pair = { a: string; b: string; verdict: string; gapMm?: number; exact?: boolean; volumeMm3?: number; overlapMm?: { min: number[]; max: number[] }; nested?: boolean; note?: string };
type Reply = { [key: string]: unknown; pairs?: Pair[] };
const session = new Session(loadEngineWorker(root));
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Reply;

await call("project_create", {});
const body = String((await call("solid_new", { primitive: "box", dx: 40, dy: 40, dz: 10 })).object);
const hole = { kind: "boolean", op: "cut", primitive: "cylinder", radius: 3, height: 20, centre: [0, 0, 5] };
await call("model_probe", { object: body, op: hole });
const cut = await call("model_apply", { object: body, op: hole });
check("a 6 mm hole goes through the body", cut.ok === true, JSON.stringify(cut));

/** A pin of `radius` standing in the hole, in the body's assembly, and the exact check's pair for it. */
async function pinIn(radius: number): Promise<{ pin: string; pair: Pair | undefined; cheap: Pair | undefined; reply: Reply; gap: Reply }> {
  const pin = String((await call("solid_new", { primitive: "cylinder", radius, height: 10 })).object);
  const placed = await call("model_place", { object: pin, to: body, x: 0, y: 0, z: 0 });
  if (placed.ok !== true) throw new Error(JSON.stringify(placed));
  const mesh = await call("model_check", { object: pin, interference: true });
  const reply = await call("model_check", { object: pin, interference: true, exact: true });
  const gap = await call("measure", { object: pin, to: body });
  const find = (rows: Pair[]) => rows.find((row) => [row.a, row.b].includes(pin) && [row.a, row.b].includes(body));
  await call("object_remove", { object: pin });
  return { pin, pair: find(reply.pairs ?? []), cheap: find(mesh.pairs ?? []), reply, gap };
}

// A touch is contact (7.9.1): a 5.8 mm pin in the 6 mm hole stands 0.1 mm off its wall, so it is clear by both passes,
// counted in clearPairs and not listed. A 5.94 mm pin, 0.03 mm off the wall, is within the 0.05 mm tolerance: a touch,
// with its gap, and the exact pass measures it at no common volume.
const loose = await pinIn(2.9);
check("a 5.8 mm pin in the 6 mm hole is clear: 0.1 mm off its wall", loose.reply.ok === true && loose.reply.pass === "exact" && loose.pair === undefined && loose.cheap === undefined && Number(loose.reply.clearPairs) >= 1, JSON.stringify(loose.reply));
const fits = await pinIn(2.97);
check("a 5.94 mm pin in the 6 mm hole touches by the mesh, its gap within the tolerance", fits.cheap?.verdict === "touch" && typeof fits.cheap.gapMm === "number" && fits.cheap.gapMm <= 0.05, JSON.stringify(fits.cheap));
check("measure {to} gives the same nearest gap, in the app's words", fits.gap.ok === true && fits.gap.gapMm === fits.cheap?.gapMm && String(fits.gap.text).startsWith("Nearest gap ") && String(fits.gap.text).includes("Curved faces are meshed to within 0.05 mm."), JSON.stringify(fits.gap));
check("the loose pin's nearest gap is about 0.1 mm less the chord, past the tolerance", typeof loose.gap.gapMm === "number" && loose.gap.gapMm > 0.05 && loose.gap.gapMm <= 0.1001, JSON.stringify(loose.gap));
check("and is measured, sharing no volume", fits.reply.ok === true && fits.pair?.exact === true && fits.pair.volumeMm3 === 0 && fits.pair.verdict === "touch", JSON.stringify(fits.pair));

// Two parts whose boxes overlap but which are nowhere near each other: a block in the open corner of an L, 10 mm from
// either arm. The mesh pass alone used to list them as a touch.
{
  const ell = String((await call("solid_new", { primitive: "box", dx: 60, dy: 60, dz: 10 })).object);
  const notch = { kind: "boolean", op: "cut", primitive: "box", dx: 45, dy: 45, dz: 20, centre: [7.5, 7.5, 5] };
  await call("model_probe", { object: ell, op: notch });
  check("an L of two 15 mm arms is cut", (await call("model_apply", { object: ell, op: notch })).ok === true);
  const block = String((await call("solid_new", { primitive: "box", dx: 10, dy: 10, dz: 10 })).object);
  const placed = await call("model_place", { object: block, to: ell, x: 0, y: 0, z: 0 });
  check("a 10 mm block stands in the L's open corner", placed.ok === true, JSON.stringify(placed));
  const apart = await call("model_check", { object: block, interference: true });
  const listed = (apart.pairs ?? []).find((row) => [row.a, row.b].includes(block) && [row.a, row.b].includes(ell));
  const between = await call("measure", { object: block, to: ell });
  check("measure {to} gives the block's nearest gap to the L, 10 mm", between.ok === true && Math.abs(Number(between.gapMm) - 10) < 1e-3 && between.text === "Nearest gap 10 mm." && between.frame === "model", JSON.stringify(between));
  const mixed = await call("measure", { object: block, to: ell, faceA: 0, faceB: 1 });
  check("measure {to} with faces is refused, naming them", mixed.ok === false && String(mixed.reason).includes("faceA, faceB"), JSON.stringify(mixed));
  check("a block 10 mm from both arms is clear, not a touch", apart.ok === true && listed === undefined && Number(apart.clearPairs) >= 1, JSON.stringify(apart));
  const exactApart = await call("model_check", { object: block, interference: true, exact: true });
  check("and the exact pass does not list it either", exactApart.ok === true && !(exactApart.pairs ?? []).some((row) => [row.a, row.b].includes(block) && [row.a, row.b].includes(ell)), JSON.stringify(exactApart.pairs));
  await call("object_remove", { object: block });
  await call("object_remove", { object: ell });
}

const wide = await pinIn(3.5);
const ring = Math.PI * (3.5 ** 2 - 3 ** 2) * 10;
check("measure {to} says a crossing pin is 0 apart, as the app does", wide.gap.ok === true && wide.gap.gapMm === 0 && wide.gap.text === "Nearest gap 0 mm. Curved faces are meshed to within 0.05 mm." && typeof wide.gap.note === "string", JSON.stringify(wide.gap));
check("a 7 mm pin crosses the body by the mesh", wide.cheap?.verdict === "crossing", JSON.stringify(wide.cheap));
check(`and shares the ring it overlaps, about ${ring.toFixed(1)} mm³`, wide.pair?.verdict === "crossing" && Math.abs((wide.pair.volumeMm3 ?? 0) - ring) < ring * 0.02, JSON.stringify(wide.pair));
check("the overlap's box is the ring's", !!wide.pair?.overlapMm && Math.abs(wide.pair.overlapMm.max[0]! - 3.5) < 0.05 && Math.abs(wide.pair.overlapMm.max[2]! - 10) < 0.05, JSON.stringify(wide.pair?.overlapMm));
check("the note says a pair shares volume and nothing is blocked", String(wide.reply.note).includes("share volume") && String(wide.reply.note).includes("Nothing is blocked"), String(wide.reply.note));

// D11: wider by 0.00004 mm, the ring is about 0.0075 mm³, under 0.01 mm³: a touch, however the meshes cross.
const sliver = await pinIn(3.00004);
check("a sliver of common volume reads as a touch", sliver.pair?.exact === true && sliver.pair.verdict === "touch" && (sliver.pair.volumeMm3 ?? 1) < 0.01, JSON.stringify({ cheap: sliver.cheap, exact: sliver.pair }));

// A 2 mm block wholly inside the body, touching none of its faces: the app's Measure gives its gap to the nearest
// face (3 mm, to the body's sides at x = y = 20), and measure {to} says the same.
{
  const inner = String((await call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 2 })).object);
  await call("model_place", { object: inner, to: body, x: 16, y: 16, z: 4 });
  const inside = await call("measure", { object: inner, to: body });
  check("measure {to} of a part nested without touching gives its gap, as the app does", inside.ok === true && Math.abs(Number(inside.gapMm) - 3) < 1e-3 && String(inside.text).startsWith("Nearest gap 3 mm."), JSON.stringify(inside));
  await call("object_remove", { object: inner });
}

// A peg that cut its own seat in a block: the block's history has the peg in it, so the block cannot be the peg's tool.
// Measured the other way round (found 2026-12-26: "Not measured" for just the pairs one most wants to be sure of).
{
  const block = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 })).object);
  const peg = String((await call("solid_new", { primitive: "cylinder", radius: 3, height: 10 })).object);
  // Listed first, the peg is the one asked: both orders are tried by linking each to the other.
  const linked = await call("model_place", { object: block, to: peg, x: 0, y: 0, z: -6 });
  check("the peg stands 4 mm deep in the block", linked.ok === true, JSON.stringify(linked));
  const seat = { kind: "join", op: "cut", toolObject: peg, keepTool: true };
  await call("model_probe", { object: block, op: seat });
  const made = await call("model_apply", { object: block, op: seat });
  check("the peg cuts its seat", made.ok === true, JSON.stringify(made));
  const pairOf = async () => { const reply = await call("model_check", { object: peg, interference: true, exact: true }); return (reply.pairs ?? []).find((row) => [row.a, row.b].includes(peg) && [row.a, row.b].includes(block)); };
  const seated = await pairOf();
  check("a peg in the seat it cut is measured, at nothing", seated?.exact === true && seated.verdict === "touch" && seated.volumeMm3 === 0, JSON.stringify(seated));
  await call("model_place", { object: block, x: 1, y: 0, z: -6 });
  const off = await pairOf();
  check("and at what it shares once it is moved", off?.exact === true && off.verdict === "crossing" && (off.volumeMm3 ?? 0) > 20 && (off.volumeMm3 ?? 0) < 26, JSON.stringify(off));
  await call("object_remove", { object: peg });
  await call("object_remove", { object: block });
}

// A mesh part is not measured, and says so.
const mesh = String((await call("solid_new", { primitive: "box", dx: 4, dy: 4, dz: 4 })).object);
await call("model_place", { object: mesh, to: body, x: 15, y: 15, z: 8 });
const touching = await call("model_check", { object: body, interference: true, exact: true });
const meshPair = (touching.pairs as Pair[]).find((row) => [row.a, row.b].includes(mesh));
check("a box sunk 2 mm into the body is measured at 32 mm³", meshPair?.verdict === "crossing" && Math.abs((meshPair.volumeMm3 ?? 0) - 32) < 0.1, JSON.stringify(meshPair));

if (failed > 0) {
  console.error(`interference-exact: ${failed} failed`);
  process.exit(1);
}
console.log("interference-exact: ok");
process.exit(0);
