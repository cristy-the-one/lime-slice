/**
 * Placement, layer lines, slice scope, export review, and measure.
 * These are the checks the review named for F-12, F-14, F-16, F-17, F-22, and F-26.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { mirrorPlate, type BridgeMessage } from "../src/bridge.ts";
import { placeMesh } from "../src/mesh-place.ts";
import { builtinLibrary, fileFromSelection, heatFor, serializeMachineFile } from "../src/ui/machine-library.ts";

import { FAKE_LAYER_SECONDS, FAKE_PART_HOLD, fakeEngine, fakeSliceGcode } from "./engine.ts";
import { exportGcode } from "./export-gcode.ts";
import { TOOLS } from "./schema.ts";
import { Session } from "./session.ts";
import { standsOnNothing } from "./session/shared.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-numbers-"));
process.env.LIME_MCP_WORKSPACE = workspace;

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

const engine = fakeEngine();
const session = new Session(engine);
const call = (name: string, args: unknown = {}) => session.call(name, args);
const cube = new URL("../samples/calibration_cube_20mm.stl", import.meta.url);
const ledgePath = new URL("../samples/overhang_ledge.stl", import.meta.url);

const first = await call("mesh_import", { path: fileURLToPath(cube) });
const second = await call("mesh_import", { path: fileURLToPath(cube) });
check("a second import notes the overlap", String(second.note).includes("These parts overlap"));
const crowded = await call("plate_list", {});
const crowdedRows = Array.isArray(crowded.objects) ? crowded.objects as { notes?: string[] }[] : [];
check("plate_list notes the overlap", crowdedRows.length === 2 && crowdedRows.every((row) => (row.notes ?? []).some((note) => note.includes("These parts overlap"))));

const cubePlace = await call("object_place", { object: first.object, centreX: 50, centreY: 60 });
const cubeCentre = cubePlace.centreMm as number[];
check("the cube centre is 50, 60", Math.abs(cubeCentre[0]! - 50) < 0.01 && Math.abs(cubeCentre[1]! - 60) < 0.01, JSON.stringify(cubeCentre));
const mirror = session.bridgeSnapshot() as BridgeMessage | null;
const preview = JSON.parse(String(await engine.meshPreview(JSON.stringify({ filename: "cube.stl", dataB64: "" })))) as { positionsB64?: string };
const raw = Buffer.from(preview.positionsB64 ?? "", "base64");
const positions = new Float32Array(Uint8Array.from(raw).buffer);
// The desktop already holds the cube from its import, at the pose it had then: only the new pose is mirrored.
const held = (mirror?.plate ?? []).map((row) => ({ ...row, id: row.object, meshHash: row.meshHash ?? "", offset: { x: 0, y: 0, z: 0 }, extra: null }));
const patch = mirror ? mirrorPlate(held, mirror, { session: "", seq: 0 }).plate.find((row) => row.id === mirror.objectId) : undefined;
const desktop = patch
  ? placeMesh(positions, patch.orient, patch.scalePercent / 100, 220, 220, patch.centered, patch.offset)
  : null;
const desktopX = desktop ? (desktop.bounds.min[0] + desktop.bounds.max[0]) / 2 : 0;
const desktopY = desktop ? (desktop.bounds.min[1] + desktop.bounds.max[1]) / 2 : 0;
check("the desktop mirror matches the placed centre within 0.01 mm", Math.abs(desktopX - 50) < 0.01 && Math.abs(desktopY - 60) < 0.01 && patch?.offset?.x !== 50, JSON.stringify(patch?.offset));

const ledge = await call("mesh_import", { path: fileURLToPath(ledgePath) });
const ledgePlace = await call("object_place", { object: ledge.object, centreX: 50, centreY: 60 });
const ledgeCentre = ledgePlace.centreMm as number[];
check("an off-origin mesh centres on 50, 60", Math.abs(ledgeCentre[0]! - 50) < 0.01 && Math.abs(ledgeCentre[1]! - 60) < 0.01, JSON.stringify(ledgeCentre));
const listed = await call("plate_list", {});
const rows = Array.isArray(listed.objects) ? listed.objects as { object?: string; notes?: string[] }[] : [];
const placedRows = rows.filter((row) => row.object === first.object || row.object === ledge.object);
check("placed parts are not off the bed", placedRows.length === 2 && placedRows.every((row) => !(row.notes ?? []).some((note) => note.includes("outside the bed"))), JSON.stringify(placedRows));

let tall: Record<string, unknown> = { ok: true };
try {
  tall = await call("settings_apply", { layerHeight: 0.9 });
} catch (err) {
  tall = { ok: false, reason: err instanceof Error ? err.message : String(err) };
}
check("layer height 0.9 is refused with the range", tall.ok === false && String(tall.reason).includes("0.4"), JSON.stringify(tall));

await call("object_select", { object: first.object });
await call("settings_apply", { preset: "region" });
const regionStart = await call("slice_start", {});
await call("slice_wait", { job: regionStart.job });
const regionBody = JSON.parse(engine.lastSlice) as { blend?: { mode?: string; atMm?: number } };
await call("settings_apply", { preset: "speed" });
const speedStart = await call("slice_start", {});
check("the slice result names the object", speedStart.ok === true && speedStart.object === first.object && typeof speedStart.name === "string", JSON.stringify(speedStart));
await call("slice_wait", { job: speedStart.job });
const speedBody = JSON.parse(engine.lastSlice) as { blend?: { mode?: string } };
check("a region slice of the cube differs from speed", regionBody.blend?.mode === "byRegion" && regionBody.blend.atMm !== 10 && JSON.stringify(regionBody) !== JSON.stringify(speedBody), JSON.stringify(regionBody.blend));

const sliceTool = TOOLS.find((tool) => tool.name === "slice_start");
check("slice_start says it slices the selected object", !!sliceTool && sliceTool.description.includes("selected object") && !sliceTool.description.includes("Slice the plate"));

const library = builtinLibrary();
const file = fileFromSelection(library);
const machine = file
  ? { ...file, printer: { ...file.printer, startGcode: "M502\nM500", endGcode: file.printer.endGcode } }
  : null;
check("a machine file can be built", machine !== null);
const machinePath = join(workspace, "custom.limemachine.json");
if (machine) writeFileSync(machinePath, serializeMachineFile(machine));
const loaded = await call("machine_load", { path: machinePath });
check("the custom machine loads", loaded.ok === true, JSON.stringify(loaded));
const reviewedStart = await call("slice_start", {});
await call("slice_wait", { job: reviewedStart.job });
const summary = await call("gcode_summary", { job: reviewedStart.job });
const review = Array.isArray(summary.review) ? summary.review as { text: string }[] : [];
const reviewText = review.map((line) => line.text).join("\n");
check("the review lists M502 and M500", reviewText.includes("M502") && reviewText.includes("M500"), JSON.stringify(review));
check("slice_start asks the engine for the part-bead check", (JSON.parse(engine.lastSlice) as { partHold?: boolean }).partHold === true);
const hold = summary.standsOnNothing as { unheldMm: number; danglingMm: number; longestSpanMm: number; partMm: number; patches: number; largest: { mm: number; longestSpanMm: number; layers: number[]; at: number[]; object?: string; name?: string }[] } | undefined;
check(
  "gcode_summary reports the part beads that stand on nothing, rounded",
  hold?.unheldMm === 61.3 && hold.danglingMm === 40.5 && hold.partMm === 1234.6 && hold.patches === 2
    && hold.longestSpanMm === 8.2 && hold.largest[1]?.longestSpanMm === 2.4
    && hold.largest[0]?.mm === 50 && hold.largest[0]?.layers.join() === "12,13" && hold.largest[0]?.at.join() === "10.1,20.5,2.6",
  JSON.stringify(hold),
);
const holdMore = summary.standsOnNothing as { bridgedMm?: number; largest?: { bridgedMm?: number }[]; worstLayers?: { layer: number; mm: number; bridgedMm: number; kind: string; at: number[] }[] } | undefined;
check(
  "standsOnNothing says how much is bridged and which layers it comes from",
  holdMore?.bridgedMm === 9.9 && holdMore.largest?.[1]?.bridgedMm === 9.9 && holdMore.worstLayers?.length === 2
    && holdMore.worstLayers[0]?.layer === 12 && holdMore.worstLayers[0]?.mm === 41 && holdMore.worstLayers[0]?.kind === "solid"
    && holdMore.worstLayers[1]?.bridgedMm === 9.9 && holdMore.worstLayers[0]?.at.join() === "10.1,20.5,2.6",
  JSON.stringify(holdMore),
);
const { bridgedMm: _bridged, worstLayers: _worst, ...olderHold } = FAKE_PART_HOLD;
const older = standsOnNothing({ ...olderHold, largest: olderHold.largest.map(({ bridgedMm: _b, ...row }) => row) }).standsOnNothing as Record<string, unknown> & { largest: Record<string, unknown>[] };
check(
  "an older engine's reply has no bridgedMm or worstLayers, rather than 0 and none",
  !("bridgedMm" in older) && !("worstLayers" in older) && older.largest.every((row) => !("bridgedMm" in row)) && older.unheldMm === 61.3,
  JSON.stringify(older),
);
check(
  "standsOnNothing entries name the sliced object",
  !!hold && hold.largest[0]?.object === first.object && hold.largest[0]?.name === speedStart.name && hold.largest.every((row) => row.object === first.object && row.name === speedStart.name && Array.isArray(row.at)),
  JSON.stringify(hold?.largest),
);
const bareHold = hold && {
  ...hold,
  largest: hold.largest.map(({ object: _object, name: _name, ...row }) => row),
};
check(
  "naming a patch leaves the rest of standsOnNothing as it was",
  JSON.stringify(bareHold) === JSON.stringify(standsOnNothing(FAKE_PART_HOLD).standsOnNothing),
  JSON.stringify(bareHold),
);
const withLines = await call("gcode_summary", { job: reviewedStart.job, lines: true });
const lineHold = withLines.standsOnNothing as { largest?: { object?: string; name?: string; at?: number[] }[] } | undefined;
check(
  "gcode_summary lines:true names the sliced object too",
  lineHold?.largest?.[0]?.object === first.object && lineHold?.largest?.[0]?.name === speedStart.name && lineHold?.largest?.[0]?.at?.join() === "10.1,20.5,2.6",
  JSON.stringify(lineHold?.largest?.[0]),
);

const layers = await call("layer_summary", { job: reviewedStart.job });
const exported = await call("gcode_export", { job: reviewedStart.job, name: "layers.gcode", now: "2020-01-02T03:04:05.000Z" });
const text = exported.ok === true ? readFileSync(String(exported.path), "utf8") : "";
const markers = text.split("\n").filter((line) => line.startsWith(";LAYER:")).length;
check("layer_summary counts the layer markers", layers.layers === markers && markers === FAKE_LAYER_SECONDS.length, JSON.stringify(layers));
const printer = library.printers[0]!;
const filament = library.filaments[0]!;
const expected = machine
  ? exportGcode({
      gcode: fakeSliceGcode(""),
      grams: 1,
      now: new Date("2020-01-02T03:04:05.000Z"),
      layerSeconds: FAKE_LAYER_SECONDS,
      layerHeight: 0.2,
      nozzleDiameter: 0.4,
      filamentType: filament.material,
      printerName: machine.printer.name,
      startGcode: machine.printer.startGcode,
      endGcode: machine.printer.endGcode,
      startOwnsHoming: machine.printer.startOwnsHoming,
      heat: heatFor(printer, filament.nozzleTemp, filament.bedTemp),
    })
  : "";
const m73 = (value: string) => value.split("\n").filter((line) => line.startsWith("M73 ")).join("\n");
check("exported M73 lines match the app file", m73(text) !== "" && m73(text) === m73(expected), m73(text));

const solid = await call("solid_new", { dx: 20, dy: 20, dz: 20 });
const turned = await call("model_place", { object: solid.object, turnZ: 30 });
const shifted = await call("model_place", { object: solid.object, x: 5 });
check("an omitted turn stays", turned.ok === true && Math.abs(Number(shifted.turnZ) - 30) < 0.05 && shifted.x === 5, JSON.stringify(shifted));
const measured = await call("measure", { object: solid.object, faceA: 2, faceB: 3 });
check("opposite faces of the 20 mm cube are 20 mm apart", measured.ok === true && Math.abs(Number(measured.distanceMm) - 20) < 0.05, JSON.stringify(measured));
const points = await call("measure", { object: solid.object, a: [0, 0, 0], b: [10, 0, 0] });
check("two points are still a distance", points.ok === true && points.distanceMm === 10);

await call("settings_apply", { layerHeight: 0.28 });
const settingsMirror = session.bridgeSnapshot()?.settings as { layerHeight?: number } | undefined;
check("the settings mirror carries 0.28", settingsMirror?.layerHeight === 0.28);

// A plate slice names the one object whose box holds the patch. A patch in no box is not given a guessed name.
{
  const plate = new Session(fakeEngine());
  const callPlate = (name: string, args: unknown = {}) => plate.call(name, args);
  const ledge = await callPlate("mesh_import", { path: fileURLToPath(cube) });
  const other = await callPlate("mesh_import", { path: fileURLToPath(cube) });
  await callPlate("object_select", { object: ledge.object, name: "Ledge" });
  await callPlate("object_select", { object: other.object, name: "Other" });
  await callPlate("object_place", { object: ledge.object, centreX: 10, centreY: 20 });
  await callPlate("object_place", { object: other.object, centreX: 180, centreY: 180 });
  await callPlate("object_select", { object: other.object });
  const one = await callPlate("slice_start", { scope: "object" });
  await callPlate("slice_wait", { job: one.job });
  const oneHold = (await callPlate("gcode_summary", { job: one.job })).standsOnNothing as { largest: { object?: string; name?: string }[] };
  check(
    "one sliced object is named even when the patch is outside its box",
    oneHold.largest.every((row) => row.object === other.object && row.name === "Other"),
    JSON.stringify(oneHold.largest),
  );
  const whole = await callPlate("slice_start", { scope: "plate" });
  await callPlate("slice_wait", { job: whole.job });
  const wholeHold = (await callPlate("gcode_summary", { job: whole.job })).standsOnNothing as { largest: { object?: string; name?: string; at?: number[] }[] };
  check(
    "a plate patch is named from the one object whose box holds it",
    wholeHold.largest[0]?.object === ledge.object && wholeHold.largest[0]?.name === "Ledge" && wholeHold.largest[0]?.at?.join() === "10.1,20.5,2.6",
    JSON.stringify(wholeHold.largest[0]),
  );
  check(
    "a patch in no object's box is not given a guessed name",
    wholeHold.largest[1]?.object === undefined && wholeHold.largest[1]?.name === undefined && wholeHold.largest[1]?.at?.join() === "1,2,6.2",
    JSON.stringify(wholeHold.largest[1]),
  );
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("numbers: ok");
