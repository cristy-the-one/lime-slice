/**
 * A gear train with real kernel geometry (docs/plan-gear-kinds.md, stage 1), against Open CASCADE: three gears made by
 * solid_new {gear} and placed at mesh, with no frame, no hinge and no assembly. model_place {gears:"couple"} gives each a
 * hinge about its own axis and couples them; the root turns on the plate, and at every sampled turn of the train the
 * real solids share no volume by model_check {interference, exact}. Turned by hand out of phase (the coupling taken
 * off), the same solids cross: the exact check is a real judge of the poses the coupling writes. Skips when
 * LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";
import { ORIGIN_REFUSAL } from "../src/modeling/placement.ts";
import { AppRecipeCalls } from "../src/recipe/app-calls.ts";
import { check, done } from "../src/test-kit.ts";
import { bridge, ci, type Reply, show } from "./test-kit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("gear-train-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("gear-train-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-gear-train-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";

const session = new Session(loadEngineWorker(root));
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Reply;

await call("project_create", {});

// mate_phase(0, 12, 0, 24) = 172.5; mate_phase(172.5, 24, 0, 18) = 180, 42 mm on from the wheel.
const make = async (gear: Reply, name: string) => {
  const made = await call("solid_new", { gear: { module: 2, thickness: 6, bore: 5, ...gear }, name });
  if (made.ok !== true) throw new Error(show(made));
  return String(made.object);
};
const pinion = await make({ teeth: 12 }, "pinion");
const wheel = await make({ teeth: 24, phaseDeg: 172.5 }, "wheel");
const third = await make({ teeth: 18, phaseDeg: 180 }, "third");
for (const [object, x] of [[wheel, 36], [third, 78]] as const) {
  const placed = await call("model_place", { object, x, y: 0, z: 0 });
  if (placed.ok !== true) throw new Error(show(placed));
}

type Pair = { a: string; b: string; verdict: string; exact?: boolean; volumeMm3?: number };
/** The exact verdict for the pair of `a` and `b`; undefined when the boxes do not meet. */
async function exact(a: string, b: string): Promise<Pair | undefined> {
  const reply = await call("model_check", { object: a, interference: true, exact: true });
  return ((reply.pairs as Pair[] | undefined) ?? []).find((row) => [row.a, row.b].includes(a) && [row.a, row.b].includes(b));
}
const clear = (pair: Pair | undefined) => !pair || pair.verdict !== "crossing";

check("placed at mesh, the real gears share no volume", clear(await exact(pinion, wheel)) && clear(await exact(wheel, third)));

const coupled = await call("model_place", { object: pinion, gears: "couple" });
check("Couple gears gives each a hinge and makes the train", coupled.ok === true && show(coupled.hinged) === show(["pinion", "wheel", "third"]) && coupled.madeAssembly === "Gear train" && (coupled.couplings as unknown[]).length === 2 && (coupled.checked as { bad: unknown[] }).bad.length === 0, show(coupled));

// Turn the root through angles that are no whole number of teeth of any gear; at each one the exact check passes.
let bad = 0;
for (const angle of [7, 23.5, 61, 97, 154, 233]) {
  const turned = await call("model_place", { object: pinion, angle });
  if (turned.ok !== true) { bad += 1; console.error(show(turned)); continue; }
  const one = await exact(pinion, wheel), two = await exact(wheel, third);
  if (!clear(one) || !clear(two)) { bad += 1; console.error(`at ${angle}: ${show([one, two])}`); }
}
check("at six turns of the train the real solids share no volume", bad === 0);
const wheelAt = (session.objects.find((obj) => obj.id === wheel)!.modelPose.t).map((v) => Math.round(v * 1e6) / 1e6);
check("the wheel stayed on its pin", show(wheelAt) === show([36, 0, 0]), show(wheelAt));

// The judge is real: the coupling taken off, the wheel turned alone by half a tooth, the solids cross.
await call("model_place", { object: pinion, gears: "uncouple" });
const wheelAngle = (session.assemblies[0]!.members.find((row) => row.object === wheel)!.joint as { angle?: number }).angle ?? 0;
const alone = await call("model_place", { object: wheel, angle: wheelAngle + 7.5 });
const crossed = await exact(pinion, wheel);
check("turned alone by half a tooth, the real gears cross", alone.ok === true && crossed?.verdict === "crossing" && Number(crossed.volumeMm3) > 0, show(crossed));

// --- Stage 2: a real planetary stage. A ring of 36 (module 1) is the root and the housing; the sun and a carrier sit on
// it; three planets on the carrier. Couple gears, then the sun turned through angles that are no whole tooth: every planet
// shares no volume with the sun or the ring, by exact common volume.
{
  const { matePhase, matePhaseInternal } = await import("../src/gear-pair.ts");
  const planetPhase = (deg: number) => matePhase(0, 12, deg, 12);
  const solid = async (input: Reply) => {
    const made = await call("solid_new", input);
    if (made.ok !== true) throw new Error(show(made));
    return String(made.object);
  };
  const ring = await solid({ gear: { teeth: 36, module: 1, thickness: 6, internal: true, phaseDeg: matePhaseInternal(planetPhase(0), 12, 0, 36) }, name: "ring" });
  const sun = await solid({ gear: { teeth: 12, module: 1, thickness: 6, bore: 3 }, name: "sun" });
  const carrier = await solid({ primitive: "cylinder", radius: 15, height: 2, name: "carrier" });
  for (const [object, z] of [[sun, 0], [carrier, 6]] as const) {
    const placed = await call("model_place", { object, to: ring, x: 0, y: 0, z });
    if (placed.ok !== true) throw new Error(show(placed));
  }
  const planets: string[] = [];
  for (const [i, deg] of [0, 120, 240].entries()) {
    const planet = await solid({ gear: { teeth: 12, module: 1, thickness: 6, phaseDeg: planetPhase(deg) }, name: `planet ${i + 1}` });
    const placed = await call("model_place", { object: planet, to: carrier, x: 12 * Math.cos((deg * Math.PI) / 180), y: 12 * Math.sin((deg * Math.PI) / 180), z: -6 });
    if (placed.ok !== true) throw new Error(show(placed));
    planets.push(planet);
  }
  const stage = await call("model_place", { object: sun, gears: "couple" });
  check("the planetary stage couples through the carrier", stage.ok === true && (stage.couplings as unknown[]).length === 6 && stage.locked === undefined && (stage.checked as { bad: unknown[] }).bad.length === 0, show(stage));
  let crossings = 0;
  for (const angle of [0, 11, 37.5, 83, 151, 262]) {
    const turned = await call("model_place", { object: sun, angle });
    if (turned.ok !== true) { crossings += 1; console.error(show(turned)); continue; }
    for (const planet of planets) {
      for (const other of [sun, ring]) {
        const pair = await exact(planet, other);
        if (!clear(pair)) { crossings += 1; console.error(`sun ${angle}: ${show(pair)}`); }
      }
    }
  }
  check("at six turns of the sun no planet shares volume with the sun or the ring", crossings === 0);
  const carrierAngle = (session.assemblies.find((row) => row.members.some((one) => one.object === carrier))!.members.find((one) => one.object === carrier)!.joint as { angle?: number }).angle ?? 0;
  check("the carrier turned a quarter of the sun", Math.abs(carrierAngle - 262 / 4) < 1e-9, String(carrierAngle));
  // The judge is real here too: the carrier turned alone by 5 degrees, its planets leave their mesh and cross.
  await call("model_place", { object: sun, gears: "uncouple" });
  await call("model_place", { object: carrier, angle: carrierAngle + 5 });
  const crossed = await exact(planets[0]!, ring);
  const crossedSun = await exact(planets[0]!, sun);
  check("the carrier turned alone, a planet crosses the ring or the sun", crossed?.verdict === "crossing" || crossedSun?.verdict === "crossing", show([crossed, crossedSun]));
}

// --- Stage 3: a real rack and pinion, free and at mesh. Couple gears gives the pinion a hinge and the rack a slide; at
// every sampled turn of the pinion the rack has travelled with it and the two share no volume.
{
  const solid = async (input: Reply) => {
    const made = await call("solid_new", input);
    if (made.ok !== true) throw new Error(show(made));
    return String(made.object);
  };
  const pin = await solid({ gear: { teeth: 12, module: 1, thickness: 6, bore: 3, phaseDeg: -90 }, name: "rack pinion" });
  const bar = await solid({ gear: { teeth: 40, module: 1, thickness: 6, rack: true }, name: "rack" });
  // Away from the other trains: the pinion over U = 10 PI of the rack, the rack's tooth 0 half a pitch on.
  for (const [object, x, y] of [[pin, 300 + 10 * Math.PI, 6], [bar, 300 + Math.PI / 2, 0]] as const) {
    const placed = await call("model_place", { object, x, y, z: 0 });
    if (placed.ok !== true) throw new Error(show(placed));
  }
  check("a real rack and pinion share no volume at mesh", clear(await exact(pin, bar)));
  const pair = await call("model_place", { object: pin, gears: "couple" });
  check("Couple gears gives a hinge and a slide", pair.ok === true && show(pair.slid) === show(["rack"]) && (pair.couplings as unknown[]).length === 1 && (pair.checked as { bad: unknown[] }).bad.length === 0, show(pair));
  let touching = 0;
  for (const angle of [9, 33.3, 71, -47, -88]) {
    const turned = await call("model_place", { object: pin, angle });
    if (turned.ok !== true) { touching += 1; console.error(show(turned)); continue; }
    if (!clear(await exact(pin, bar))) { touching += 1; console.error(`pinion ${angle}: crossing`); }
  }
  check("at five turns of the pinion the real rack and pinion share no volume", touching === 0);
  await call("model_place", { object: pin, gears: "uncouple" });
  const slid = session.assemblies.find((row) => row.members.some((one) => one.object === bar))!.members.find((one) => one.object === bar)!.joint as { travel?: number };
  await call("model_place", { object: bar, travel: (slid.travel ?? 0) + Math.PI / 2 });
  const crossed = await exact(pin, bar);
  check("the rack moved alone by half a pitch, they cross", crossed?.verdict === "crossing", show(crossed));
}
{
  // Said as model_apply says it, a gear or a primitive with nothing there yet to join is the part itself.
  const volume = (made: Reply) => Number((made.fingerprint as { volumeMm3?: number } | undefined)?.volumeMm3);
  const same = await call("solid_new", { feature: { kind: "gear", teeth: 12, module: 2, thickness: 6, bore: 5 }, name: "a first gear" });
  const plain = await call("solid_new", { gear: { teeth: 12, module: 2, thickness: 6, bore: 5 }, name: "a plain gear" });
  check("a gear as solid_new's feature is the same gear", same.ok === true && plain.ok === true && volume(same) > 0 && volume(same) === volume(plain), show([same, plain]));
  const block = await call("solid_new", { feature: { kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 10, dz: 10 }, name: "a first box" });
  check("a fused primitive as solid_new's feature is that primitive", block.ok === true && Math.abs(volume(block) - 1000) < 1e-6, show(block));
  const cut = await call("solid_new", { feature: { kind: "boolean", op: "cut", primitive: "box", dx: 10, dy: 10, dz: 10 } });
  check("a cut has nothing to cut yet, and says so", cut.ok === false && /starts with something added/.test(show(cut)), show(cut));

  // It stands where the same step puts it on a part, however it is placed, over MCP and in a run in the window alike.
  const engine = loadEngineWorker(root), ask = async (request: object) => JSON.parse(await engine.modelTree(JSON.stringify(request))) as Record<string, unknown>;
  const window = new AppRecipeCalls(null, { tree: async (_key, _node, request) => ask(request), open: ask }, { chordMm: 0.05 });
  const inWindow = async (args: Record<string, unknown>) => {
    const reply = await window.call({ id: 1, tool: "solid_new", line: 1, col: 1, args });
    return reply.ok ? (reply.result as Reply) : { ok: false, reason: reply.error };
  };
  // As the recipe helper ops::gear("fuse", &Gear::new(12, 2.0), 6.0, [10.0, 0.0, 5.0]) writes it: tips at 14 mm.
  const helper = { kind: "gear", op: "fuse", teeth: 12, module: 2, thickness: 6, pressureDeg: 20, backlash: 0.1, profileShift: 0 };
  for (const [name, feature, low, high] of [
    ["ops::gear with its origin", { ...helper, origin: [10, 0, 5] }, [null, null, 5], [24, null, 11]],
    ["a gear by its centre, the hub not counted", { ...helper, hubDiameter: 12, hubHeight: 4, centre: [0, 0, 3] }, [null, null, 0], [14, null, 10]],
    ["a box by its corner", { kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 20, dz: 5, corner: [1, 2, 3] }, [1, 2, 3], [11, 22, 8]],
    ["a cylinder by its centre", { kind: "boolean", op: "fuse", primitive: "cylinder", radius: 4, height: 10, centre: [0, 0, 0] }, [null, null, -5], [4, null, 5]],
    ["an extrude", { kind: "extrude", op: "fuse", profile: [[0, 0], [9, 0], [9, 6], [0, 6]], depth: 7 }, [0, 0, 0], [9, 6, 7]],
  ] as const) for (const [where, made] of [["over MCP", await call("solid_new", { feature })], ["in the window", await inWindow({ feature })]] as const) {
    const box = made.bounds as { min: number[]; max: number[] } | undefined;
    const near = (asked: readonly (number | null)[], got: number[] | undefined) => asked.every((v, k) => v === null || Math.abs(v - (got?.[k] ?? NaN)) < 0.06);
    check(`${name} starts a part ${where}, where the step would put it`, made.ok === true && near(low, box?.min) && near(high, box?.max), show(made));
  }
  for (const [where, made] of [["over MCP", call], ["in the window", (_: string, args: Record<string, unknown>) => inWindow(args)]] as const) {
    const vague = await made("solid_new", { feature: { kind: "boolean", op: "fuse", primitive: "box", dx: 5, dy: 5, dz: 5, origin: [0, 0, 0] } });
    check(`a first box by origin is asked for its centre or corner ${where}`, vague.ok === false && vague.reason === ORIGIN_REFUSAL, show(vague));
  }
}
done("gear-train-occt: a train of real gears turns without crossing, a planetary stage and a rack too");
process.exit(0);
