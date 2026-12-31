/**
 * The preview is a real PNG, centred, with the near face in front.
 * A hole on the open solid shows in the top view.
 */
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeEngine } from "./engine.ts";
import { filmView, pictureSize, readAspect, renderMesh, renderRgb } from "./render.ts";
import { resolveSpring, springMesh, type SpringParams } from "../src/model-spring.ts";
import { Session } from "./session.ts";
import { compileMaterial, type Program } from "../src/material-nodes.ts";
import { framePieces } from "./frame-draw.ts";
import type { AnimationFrame } from "../src/pose-anim.ts";
import { IDENTITY_POSE } from "../src/model-space.ts";
import { check, done } from "../src/test-kit.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-render-"));
process.env.LIME_MCP_WORKSPACE = workspace;

function box(min: number[], max: number[]): Float32Array {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const corners = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads = [[4, 5, 6, 7], [0, 3, 2, 1], [1, 2, 6, 5], [0, 4, 7, 3], [3, 7, 6, 2], [0, 1, 5, 4]];
  const positions = new Float32Array(quads.length * 18);
  quads.forEach((quad, face) => {
    const corner = (index: number) => corners[quad[index]!]!;
    const write = (tri: number, a: number[], b: number[], d: number[]) => {
      positions.set([...a, ...b, ...d], (face * 2 + tri) * 9);
    };
    write(0, corner(0), corner(1), corner(2));
    write(1, corner(0), corner(2), corner(3));
  });
  return positions;
}

function rawRows(png: Uint8Array): Buffer {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  const parts: Uint8Array[] = [];
  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(png[offset + 4]!, png[offset + 5]!, png[offset + 6]!, png[offset + 7]!);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IDAT") parts.push(data);
    offset += 12 + length;
  }
  return inflateSync(Buffer.concat(parts.map((part) => Buffer.from(part))));
}

function shades(png: Uint8Array, width: number, height: number): number[] {
  if (png[0] !== 137 || png[1] !== 80 || png[2] !== 78 || png[3] !== 71) return [];
  const raw = rawRows(png);
  const found: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) found.push(raw[row + 1 + x * 3] ?? 0);
  }
  return found;
}

const ledge = box([10, -4, 0], [40, 16, 8]);
for (const camera of ["top", "front", "iso"] as const) {
  const combined = renderMesh(ledge, camera, 96, undefined, { pixels: true });
  check(`GIF-only pixels match PNG + GIF for ${camera}`, Buffer.from(renderRgb(ledge, camera, 96, {})).equals(combined.rgb!));
  const drawn = renderMesh(ledge, camera, 96);
  let decoded: number[] = [];
  try {
    decoded = shades(drawn.png, drawn.width, drawn.height);
  } catch (err) {
    check(`${camera} opens as a PNG`, false, err instanceof Error ? err.message : "");
    continue;
  }
  check(`${camera} opens as a PNG`, decoded.length === drawn.width * drawn.height);
  const ink = decoded.filter((shade) => shade !== 248);
  check(`${camera} draws the part`, ink.length > 20);
  if (camera === "iso") {
    const mean = ink.reduce((sum, shade) => sum + shade, 0) / ink.length;
    check("the iso view shows the lit top, not the far side", mean > 140, String(mean));
  }
}

const top = renderMesh(box([0, 0, 0], [20, 20, 20]), "top", 96);
const topShades = shades(top.png, top.width, top.height);
let minX = top.width;
let maxX = 0;
topShades.forEach((shade, index) => {
  if (shade === 248) return;
  const x = index % top.width;
  if (x < minX) minX = x;
  if (x > maxX) maxX = x;
});
const left = minX;
const right = top.width - 1 - maxX;
check("the part is centred in the frame", Math.abs(left - right) <= 8, `${left} ${right}`);

const holed = box([0, 0, 0], [20, 20, 20]);
const marked = new Float32Array(holed.length + 9);
marked.set(holed);
marked.set([6, 6, 20.2, 6, 12, 20.2, 12, 6, 20.2], holed.length);
const after = shades(renderMesh(marked, "top", 96).png, 96, 96);
// The part's outline is drawn dark now; inside it, the top face itself has no dark pixels until the hole is marked.
const inside = (shadesRow: number[]) => shadesRow.filter((shade, index) => {
  const x = index % 96;
  const y = Math.floor(index / 96);
  return x > minX + 3 && x < maxX - 3 && y > minX + 3 && y < maxX - 3 && shade < 100;
}).length;
const darkBefore = inside(topShades);
const darkAfter = inside(after);
check("a hole on the top face is darker than the top", darkBefore === 0 && darkAfter > 8, `${darkBefore} ${darkAfter}`);
const outline = topShades.filter((shade) => shade < 100).length;
check("the part's outline is drawn", outline > 40, String(outline));

const engine = fakeEngine();
const session = new Session(engine);
const solid = await session.call("solid_new", { dx: 20, dy: 20, dz: 20 });
const beforeFile = await session.call("render_view", { object: solid.object, camera: "top", name: "before.png", longEdge: 64 });
const hole = { kind: "hole", diameterMm: 4, through: true, origin: [10, 10, 20], axis: [0, 0, -1] };
await session.call("model_probe", { object: solid.object, op: hole });
await session.call("model_apply", { object: solid.object, op: hole });
const afterFile = await session.call("render_view", { object: solid.object, camera: "top", name: "after.png", longEdge: 64 });
const beforeBytes = beforeFile.ok === true ? readFileSync(String(beforeFile.path)) : Buffer.alloc(0);
const afterBytes = afterFile.ok === true ? readFileSync(String(afterFile.path)) : Buffer.alloc(0);
let beforeDark = 0;
let afterDark = 0;
let decodedPixels = 0;
try {
  decodedPixels = shades(beforeBytes, 64, 64).length;
  beforeDark = shades(beforeBytes, 64, 64).filter((shade) => shade < 100).length;
  afterDark = shades(afterBytes, 64, 64).filter((shade) => shade < 100).length;
} catch (err) {
  check("render_view writes a PNG a decoder can open", false, err instanceof Error ? err.message : "");
}
check("render_view writes a PNG a decoder can open", decodedPixels === 64 * 64);
check("the top view shows the hole", afterDark > beforeDark, `${beforeDark} ${afterDark}`);

// One model-space box keeps an unmoving part at the same pixels when another part moves.
const fit = { min: [-20, -20, -5] as [number, number, number], max: [60, 20, 15] as [number, number, number] };
const fixed = box([0, 0, 0], [10, 10, 10]);
const otherA = box([20, 0, 0], [30, 10, 10]);
const otherB = box([40, 0, 0], [50, 10, 10]);
const merge = (a: Float32Array, b: Float32Array) => Float32Array.from([...a, ...b]);
const fixedA = shades(renderMesh(merge(fixed, otherA), "top", 128, undefined, { fit }).png, 128, 128);
const fixedB = shades(renderMesh(merge(fixed, otherB), "top", 128, undefined, { fit }).png, 128, 128);
const fixedOnly = shades(renderMesh(fixed, "top", 128, undefined, { fit }).png, 128, 128);
check("fixed framing keeps the stationary part on the same pixels", fixedOnly.every((shade, i) => shade === 248 || (fixedA[i] === shade && fixedB[i] === shade)));
// Colour is attached to triangle ownership, even where parts have overlapping bounds.
const redLeft = shades(renderMesh(merge(fixed, otherA), "top", 128, undefined, { fit, partTints: [{ start: 0, end: fixed.length / 9, rgb: [220, 30, 30] }] }).png, 128, 128);
const blueLeft = shades(renderMesh(merge(fixed, otherA), "top", 128, undefined, { fit, partTints: [{ start: 0, end: fixed.length / 9, rgb: [30, 30, 220] }] }).png, 128, 128);
check("part colour changes only its own pixels", redLeft.some((v, i) => v > blueLeft[i]! + 20) && fixedOnly.every((v, i) => v !== 248 || redLeft[i] === blueLeft[i]));
const colourView = await session.call("render_view", { object: solid.object, view: "assembly", partColours: { [String(solid.object)]: "#e02020" }, camera: "top", longEdge: 64, inline: false, name: "part-colour.png" });
check("render_view accepts part colours by handle", colourView.ok === true, JSON.stringify(colourView));
const missingColour = await session.call("render_view", { object: solid.object, view: "assembly", partColours: { missing: "#e02020" }, inline: false });
check("render_view refuses a colour for a missing part", missingColour.ok === false && String(missingColour.reason).includes('No part named "missing"') && !String(missingColour.reason).includes("did you mean"), JSON.stringify(missingColour));
const badColour = await session.call("render_view", { object: solid.object, view: "assembly", partColours: { [String(solid.object)]: "red" }, inline: false });
check("render_view refuses an invalid part colour", badColour.ok === false, JSON.stringify(badColour));
const fitResult = await session.call("render_view", { object: solid.object, camera: "top", fit, longEdge: 64, inline: false, name: "fixed-fit.png" });
check("render_view accepts fixed model-space framing", fitResult.ok === true, JSON.stringify(fitResult));
const sectionFit = await session.call("render_view", { object: solid.object, fit, section: { normal: [0, -1, 0] }, inline: false, longEdge: 64, name: "fixed-section.png" });
check("fixed framing works with a section", sectionFit.ok === true, JSON.stringify(sectionFit));
const ghostFit = await session.call("render_view", { object: solid.object, fit, op: { kind: "boolean", op: "cut", primitive: "box", dx: 2, dy: 2, dz: 2 }, inline: false, longEdge: 64, name: "fixed-ghost.png" });
check("fixed framing works with a boolean preview", ghostFit.ok === true, JSON.stringify(ghostFit));
const badFit = await session.call("render_view", { object: solid.object, fit: { min: [5, 0, 0], max: [0, 1, 1] }, inline: false });
check("render_view refuses inverted framing boxes", badFit.ok === false, JSON.stringify(badFit));

const handles: string[] = [];
for (let i = 0; i < 12; i += 1) {
  const started = await session.call("slice_start", {});
  handles.push(String(started.job));
  await session.call("slice_wait", { job: started.job });
}
const dropped = await session.call("gcode_summary", { job: handles[0] });
const kept = await session.call("gcode_summary", { job: handles[11] });
check("old slice jobs are dropped", dropped.ok === false, JSON.stringify(dropped));
check("a recent slice is still there", kept.ok === true, JSON.stringify(kept));

const closesBefore = engine.calls.filter((call) => call === "close").length;
await session.call("object_remove", { object: solid.object });
check("removing a solid closes its tree", engine.calls.filter((call) => call === "close").length === closesBefore + 1);
const again = await session.call("solid_new", { dx: 10, dy: 10, dz: 10 });
const opens = engine.calls.filter((call) => call === "close").length;
await session.call("project_create", {});
check("a new project closes the open solid", again.ok === true && engine.calls.filter((call) => call === "close").length === opens + 1);

// A chosen background: every corner of the PNG and of the raw pixels is exactly that colour, and the part is still drawn.
const cornersOf = (png: Uint8Array, edge: number, tall = edge) => {
  const raw = rawRows(png), at = (x: number, y: number) => [...raw.subarray(y * (edge * 3 + 1) + 1 + x * 3, y * (edge * 3 + 1) + 4 + x * 3)].join();
  return [at(0, 0), at(edge - 1, 0), at(0, tall - 1), at(edge - 1, tall - 1)];
};
const chosen = renderMesh(ledge, "iso", 96, undefined, { background: [18, 171, 86], pixels: true });
check("a frame's corner pixels are the chosen background", cornersOf(chosen.png, 96).every((pixel) => pixel === "18,171,86"), cornersOf(chosen.png, 96).join(" "));
check("so are the raw pixels the GIF encoder reads", [...chosen.rgb!.subarray(0, 3)].join() === "18,171,86");
check("the part is still drawn over it", shades(chosen.png, 96, 96).some((shade) => shade !== 18));
const paper = renderMesh(ledge, "iso", 96).png;
check("no choice keeps the pale background", cornersOf(paper, 96).every((pixel) => pixel === "248,248,255"), cornersOf(paper, 96).join(" "));
const backgroundSession = new Session(fakeEngine());
const backgroundPart = String((await backgroundSession.call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 2 })).object);
const shown = await backgroundSession.call("render_view", { object: backgroundPart, camera: "iso", background: "#12AB56", name: "background.png", inline: false, longEdge: 64 });
check("render_view takes a background", shown.ok === true && cornersOf(readFileSync(String(shown.path)), Number(shown.width), Number(shown.height)).every((pixel) => pixel === "18,171,86"), JSON.stringify(shown));
// render_view sizes the picture to the part: a plate from the front is a strip, at the scale of the square picture.
const plate = box([0, 0, 0], [100, 80, 10]);
const strip = renderMesh(plate, "front", 96, undefined, { crop: true });
const square = renderMesh(plate, "front", 96);
check("a cropped picture keeps the long edge and drops the empty rows", strip.width === 96 && strip.height < 32 + 1 && square.width === 96 && square.height === 96, `${strip.width}x${strip.height}`);
const stripShades = shades(strip.png, strip.width, strip.height), squareShades = shades(square.png, 96, 96);
const drawnIn = (list: number[]) => list.filter((shade) => shade !== 248).length;
check("the part is drawn at the same scale", Math.abs(drawnIn(stripShades) - drawnIn(squareShades)) <= 96 * 2, `${drawnIn(stripShades)} against ${drawnIn(squareShades)}`);
check("a fixed box keeps the square", renderMesh(plate, "front", 96, undefined, { crop: true, fit: { min: [0, 0, 0], max: [100, 80, 10] } }).height === 96);
const plateSession = new Session(fakeEngine());
const platePart = String((await plateSession.call("solid_new", { primitive: "box", dx: 100, dy: 80, dz: 10 })).object);
const plateShown = await plateSession.call("render_view", { object: platePart, camera: "front", name: "plate.png", inline: false, longEdge: 128 });
check("render_view answers the cropped size", plateShown.ok === true && plateShown.width === 128 && Number(plateShown.height) < 64, JSON.stringify(plateShown));
for (const bad of ["red", "#abc", "12ab56", "#12ab5g", "#12ab566", ""]) {
  const refused = await backgroundSession.call("render_view", { object: backgroundPart, background: bad, inline: false });
  check(`render_view refuses the background ${JSON.stringify(bad)} with a sentence`, refused.ok === false && String(refused.reason).includes("#rrggbb"), JSON.stringify(refused));
}

// A seated spring at its length is a smooth tube (RenderOptions.smoothSpans): its wire's facets draw no edge lines and
// shade as one surface, where a part's 25 degree crease striped it along the wire.
{
  const params = (resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 }) as { params: SpringParams }).params;
  const tube = springMesh(params, 21);
  const inked = (smooth: boolean) => {
    const drawn = renderMesh(tube, "iso", 256, undefined, { pixels: true, background: [255, 255, 255], ...(smooth ? { smoothSpans: [{ start: 0, end: tube.length / 9 }] } : {}) });
    let dark = 0;
    for (let i = 0; i < drawn.rgb!.length; i += 3) if (drawn.rgb![i]! + drawn.rgb![i + 1]! + drawn.rgb![i + 2]! < 200) dark += 1;
    return dark;
  };
  const striped = inked(false), smooth = inked(true);
  check("a spring drawn smooth has no edge lines along its wire", smooth < striped * 0.75, `${smooth} dark pixels smooth, ${striped} striped`);
  // pose_animate's frames draw the spring smooth too (PR #980 review): the frame's pieces give the spring's span, at its
  // length on that frame, as the span to draw smooth, and the block's is not one.
  const block = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const frame = { time: 0, assembly: { id: "a", name: "A", members: [] }, poses: new Map(), colors: new Map(), springs: new Map([["spring", { length: 18 }]]) } as unknown as AnimationFrame;
  const pieces = framePieces([{ object: "block", positions: block }, { object: "spring", positions: tube, spring: params }], frame);
  const springTris = pieces.meshes[1]!.length / 9;
  check("pose_animate's frame draws its seated spring smooth, at the frame's length", pieces.smoothSpans.length === 1 && pieces.smoothSpans[0]!.start === 1 && pieces.smoothSpans[0]!.end === 1 + springTris && pieces.tints[1]!.start === 1, JSON.stringify({ spans: pieces.smoothSpans, tints: pieces.tints.map(({ start, end }) => [start, end]) }));
}

// A part of glass (RenderOptions.glass) shows what is behind it, as Pose draws it; without one nothing changes.
{
  const merged = (...list: Float32Array[]) => { const out = new Float32Array(list.reduce((n, one) => n + one.length, 0)); let at = 0; for (const one of list) { out.set(one, at); at += one.length; } return out; };
  const fish = box([-6, -3, 3], [6, 3, 7]), pond = box([-20, -20, 0], [20, 20, 10]), rock = box([-20, -26, 0], [0, -22, 10]);
  const scene = merged(fish, pond, rock), n = fish.length / 9;
  const partTints = [{ start: 0, end: n, rgb: [240, 120, 20] as [number, number, number] }, { start: n, end: 2 * n, rgb: [80, 120, 170] as [number, number, number] }, { start: 2 * n, end: 3 * n, rgb: [60, 60, 60] as [number, number, number] }];
  const drawn = (camera: "top" | "front" | "iso", glass: boolean, more = {}) => renderMesh(scene, camera, 128, undefined, { partTints, pixels: true, background: [255, 255, 255], ...(glass ? { glass: [{ start: n, end: 2 * n }] } : {}), ...more });
  const at = (picture: { rgb?: Uint8Array }, x: number, y: number) => [...picture.rgb!.subarray((y * 128 + x) * 3, (y * 128 + x) * 3 + 3)] as [number, number, number];
  const warm = (picture: { rgb?: Uint8Array }) => { let count = 0; for (let i = 0; i < picture.rgb!.length; i += 3) if (picture.rgb![i]! > picture.rgb![i + 2]! + 20) count += 1; return count; };
  for (const camera of ["top", "iso"] as const) {
    check(`${camera}: a solid pond hides its fish`, warm(drawn(camera, false)) === 0, String(warm(drawn(camera, false))));
    check(`${camera}: a pond of glass shows it`, warm(drawn(camera, true)) > 200, String(warm(drawn(camera, true))));
  }
  // From above: two faces of glass over the paper beside the fish, one over the fish and none over the rock. The middle of
  // the picture is the scene's middle, y = -3.
  const top = drawn("top", true), solid = drawn("top", false);
  const over = (under: number[], layers: number, hue: number[]) => under.map((v, k) => v * (1 - 0.28) ** layers + hue[k]! * (1 - (1 - 0.28) ** layers));
  const plain = at(top, 90, 60), pondSolid = at(solid, 90, 60);
  check("the paper shows through the glass", plain[0] > pondSolid[0] + 60 && plain[0] < 240 && plain[2] > plain[0], `${plain} against ${pondSolid} solid`);
  const fishOpen = at(renderMesh(scene.subarray(0, fish.length), "top", 128, undefined, { partTints: partTints.slice(0, 1), pixels: true, fit: { min: [-20, -26, 0], max: [20, 20, 10] } }), 64, 56), fishSeen = at(top, 64, 56);
  // One face lies over the fish. Its own colour is not known here, but it is within the two extremes of the light on it.
  const dark = over(fishOpen, 1, [0, 0, 0]), light = over(fishOpen, 1, [255, 255, 255]);
  check("the fish keeps 72 % of its light under one face of glass", fishSeen.every((v, k) => v >= dark[k]! - 1 && v <= light[k]! + 1), `${fishSeen} from ${fishOpen}`);
  check("a flat face of glass is one even colour: no triangle's edge is laid on twice", (() => { for (let y = 25; y < 45; y += 1) for (let x = 45; x < 85; x += 1) if (at(top, x, y).join() !== at(top, 45, 25).join()) return false; return true; })());
  // Glass behind a solid part is hidden by it: from the front the rock covers the pond's left half.
  check("glass behind a solid part does not show over it", at(drawn("front", true), 40, 64).join() === at(drawn("front", false), 40, 64).join(), `${at(drawn("front", true), 40, 64)}`);
  check("the pond keeps its outline", (() => { let least = 765; for (let x = 100; x < 128; x += 1) { const p = at(top, x, 60); least = Math.min(least, p[0] + p[1] + p[2]); } return least < 0.6 * (plain[0] + plain[1] + plain[2]); })());
  check("GIF-only pixels match with glass too", Buffer.from(renderRgb(scene, "iso", 128, { partTints, background: [255, 255, 255], glass: [{ start: n, end: 2 * n }] })).equals(drawn("iso", true).rgb!));
  const cut = { section: { point: [0, 0, 5] as [number, number, number], normal: [0, -1, 0] as [number, number, number] } };
  check("a section draws glass solid", Buffer.from(drawn("iso", true, cut).png).equals(drawn("iso", false, cut).png));
  check("no part of glass, the same picture", Buffer.from(drawn("iso", false, { glass: [] }).png).equals(drawn("iso", false).png));

  // The tools: model_place {glass} marks the part, and render_view and an animation's frame draw it so.
  const s = new Session(fakeEngine());
  const solidNew = async (dx: number, dy: number, dz: number, name: string, colour: string) => String((await s.call("solid_new", { primitive: "box", dx, dy, dz, name, colour })).object);
  const water = await solidNew(40, 40, 10, "Water", "#5078aa"), koi = await solidNew(12, 6, 4, "Koi", "#f07814");
  check("the fish is in the pond", (await s.call("model_place", { object: koi, to: water, z: 3 })).ok === true);
  const seen = async (input: Record<string, unknown>) => {
    const made = await s.call("render_view", { view: "assembly", object: water, camera: "top", longEdge: 128, inline: false, ...input });
    if (made.ok !== true) return -1;
    const raw = rawRows(readFileSync(String(made.path))), wide = Number(made.width);
    let count = 0;
    for (let y = 0; y < Number(made.height); y += 1) for (let x = 0; x < wide; x += 1) { const i = y * (wide * 3 + 1) + 1 + x * 3; if (raw[i]! > raw[i + 2]! + 20) count += 1; }
    return count;
  };
  check("render_view hides the fish in a solid pond", await seen({}) === 0, String(await seen({})));
  const bed = async () => readFileSync(String((await s.call("render_view", { view: "print", object: water, camera: "iso", longEdge: 128, inline: false })).path));
  const printed = await bed();
  const said = await s.call("model_place", { object: water, glass: true });
  check("model_place says where glass shows", said.ok === true && String(said.note).includes("in renders"), JSON.stringify(said));
  check("render_view shows it through the glass", await seen({}) > 200, String(await seen({})));
  check("the bed as it prints stays solid", (await bed()).equals(printed));
  const alone = await s.call("render_view", { object: water, camera: "top", longEdge: 64, background: "#000000", inline: false });
  const inside = rawRows(readFileSync(String(alone.path))), middle = 32 * (64 * 3 + 1) + 1 + 20 * 3;
  check("a part of glass on its own shows the background through it", alone.ok === true && inside[middle + 2]! > 20 && inside[middle + 2]! < 110, `${[...inside.subarray(middle, middle + 3)]}`);
  const still = { time: 0, assembly: { id: "a", name: "A", members: [] }, poses: new Map(), colors: new Map() } as unknown as AnimationFrame;
  const pieces = framePieces([{ object: "koi", positions: fish }, { object: "water", positions: pond, glass: true }], still);
  check("an animation's frame says which parts are glass", JSON.stringify(pieces.glass) === JSON.stringify([{ start: n, end: 2 * n }]), JSON.stringify(pieces.glass));
  check("a hidden part of glass is not drawn", framePieces([{ object: "water", positions: pond, glass: true }], { ...still, hidden: new Set(["water"]) }).glass.length === 0);
}

// The pictures of the renderer as it was before its edges moved into typed arrays (2026-12-26): sha256 of the pixels,
// taken from that renderer. A change that means to draw differently replaces them; one that means to draw faster must not.
{
  const merged = (...list: Float32Array[]) => { const out = new Float32Array(list.reduce((n, one) => n + one.length, 0)); let at = 0; for (const one of list) { out.set(one, at); at += one.length; } return out; };
  // Whole steps of a grid, so the numbers are the same on every machine: triangles that share corners, fold over, cross,
  // and stand three and more on one edge.
  let seed = 4711;
  const step = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor(seed / 65536) % n; };
  const crossed = Float32Array.from({ length: 160 * 9 }, (_, i) => [30, 0, 0][i % 3]! + step(5) * 4);
  // A lid of one fan of 200 round its middle, over a wall whose points stand elsewhere: a seam of edges with no partner.
  const rim = (i: number, n: number): [number, number] => { const s = 4 * (i % n) / n, k = Math.floor(s), f = s - k; return ([[1 - 2 * f, 1], [-1, 1 - 2 * f], [2 * f - 1, -1], [1, 2 * f - 1]] as [number, number][])[k]!; };
  const fan: number[] = [];
  for (let i = 0; i < 200; i += 1) { const [ax, ay] = rim(i, 200), [bx, by] = rim(i + 1, 200); fan.push(10 * ax, 40 + 10 * ay, 9, 10 * bx, 40 + 10 * by, 9, 0, 40, 9); }
  for (let i = 0; i < 24; i += 1) { const [ax, ay] = rim(i, 24), [bx, by] = rim(i + 1, 24); fan.push(10 * ax, 40 + 10 * ay, 0, 10 * bx, 40 + 10 * by, 0, 10 * bx, 40 + 10 * by, 9, 10 * ax, 40 + 10 * ay, 0, 10 * bx, 40 + 10 * by, 9, 10 * ax, 40 + 10 * ay, 9); }
  const coil = (resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 }) as { params: SpringParams }).params;
  // To 1/1024 mm, so a sine's last bit cannot show.
  const tube = springMesh(coil, 21).map((v) => Math.round(v * 1024) / 1024);
  // A third triangle on an edge: a fin on the diagonal of a flat plate, which alone has no line there. And a fourth: flaps
  // on one hinge, the last in front of the others.
  const fins = Float32Array.from([
    30, -20, 0, 44, -20, 0, 44, -10, 0, 30, -20, 0, 44, -10, 0, 30, -10, 0, 30, -20, 0, 44, -10, 0, 37, -15, 6,
    ...[36, 33, 29, 24].flatMap((y) => [30, 30, 2, 44, 30, 2, 37, y, -4]),
  ]);
  const parts = [box([-20, -20, 0], [20, 20, 3]), box([-6, -3, 3], [6, 3, 9]), crossed, Float32Array.from(fan), tube, fins, box([-22, -22, -1], [24, 24, 14])];
  const scene = merged(...parts);
  let end = 0;
  const spans = parts.map((part) => { const start = end; end += part.length / 9; return { start, end }; });
  const partTints = spans.map((span, i) => ({ ...span, rgb: [40 + 35 * i, 200 - 30 * i, 90 + 20 * i] as [number, number, number] }));
  const lastIsGlass = { partTints, glass: [spans[6]!] };
  const faces = Array.from({ length: end }, (_, t) => (t >= spans[5]!.start && t < spans[5]!.end ? 100 + t : Math.floor(t / 2) % 50));
  const solid = merged(...parts.slice(0, 6));
  const cases: [string, Float32Array, Parameters<typeof renderRgb>[3], string][] = [
    ["solid", solid, { partTints: partTints.slice(0, 6) }, "69fe69598338f84f"],
    ["glass", scene, lastIsGlass, "ceb10b1662337020"],
    ["a spring drawn smooth", scene, { ...lastIsGlass, smoothSpans: [spans[4]!] }, "94ad4130ff435834"],
    ["glass over a spring of glass", scene, { partTints, glass: [spans[4]!, spans[6]!], smoothSpans: [spans[4]!] }, "f27f0e2d57579fee"],
    ["faces", solid, { faces: faces.slice(0, solid.length / 9) }, "dc6734fdb9c8bdc1"],
    ["a section", solid, { partTints: partTints.slice(0, 6), section: { point: [2, 1, 4], normal: [0, -1, 0] } }, "48eaafa507170231"],
    ["a section with faces", solid, { faces: faces.slice(0, solid.length / 9), section: { point: [2, 1, 4], normal: [1, 0, 1] } }, "a25725cf1c735491"],
    ["colours out of order, under a label's", solid, { tints: [{ min: [-7, -4, 2], max: [7, 4, 10], rgb: [250, 60, 60] }], partTints: partTints.slice(0, 6).reverse().map((span, i) => ({ ...span, under: i % 2 === 0 })) }, "43c77e5bbae12f08"],
  ];
  for (const [name, mesh, options, want] of cases) {
    const hash = createHash("sha256");
    for (const camera of ["iso", "front", "top"] as const) hash.update(renderRgb(mesh, camera, 320, options));
    const got = hash.digest("hex").slice(0, 16);
    check(`the same pixels as ever: ${name}`, got === want, `${got} against ${want}`);
  }
}

// A pattern is read where the pixel's depth was measured. A wall at x = 10 is blue, and gold from 0.1 mm further out, so
// no pixel of it is gold however steeply it is seen (half a pixel off, the wall of a lettered ring turned gold).
{
  const gold = compileMaterial({ nodes: [{ id: "out", kind: "distance", shape: "plane", axis: "x", in: { x: 10.1, size: 0.01 } }, { id: "far", kind: "range", in: { value: { node: "out" }, from: 0, to: 1 } }, { id: "c", kind: "mix", in: { a: "#2040a0", b: "#ffd040", share: { node: "far" } } }], surface: { colour: { node: "c" } } }) as Program;
  const wall = box([-10, -10, -10], [10, 10, 10]), pattern = { program: gold, own: [0.5, 0.5, 0.5] as [number, number, number], toPart: IDENTITY_POSE };
  for (const direction of [[1, -8, 0], [1, 8, 3], [1, -20, 0], [1, 1, 1]] as [number, number, number][]) {
    const rgb = renderRgb(wall, { direction }, 240, { partTints: [{ start: 0, end: wall.length / 9, rgb: [128, 128, 128], pattern }] });
    let golden = 0, blue = 0;
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i]! > rgb[i + 2]! + 20) golden += 1;
      else if (rgb[i + 2]! > rgb[i]! + 20) blue += 1;
    }
    check(`a pattern stays on its own side of a wall seen along ${direction}`, golden === 0 && blue > 1000, `${golden} gold, ${blue} blue`);
  }
}

// Pictures that are not square, and a film's camera: the same scale from every side, and right way up overhead.
{
  const sizes = [pictureSize(1920, 16 / 9), pictureSize(1024), pictureSize(1000, 9 / 16), pictureSize(5000, 2)];
  check("a picture's sides from its long one", JSON.stringify(sizes.map((s) => [s.width, s.height])) === "[[1920,1080],[1024,1024],[562,1000],[1920,960]]", JSON.stringify(sizes));
  check("an aspect is width to height", readAspect("4:3") === 4 / 3 && ["wide", "16x9", "0:1", "9:1", 1.5].every((raw) => typeof readAspect(raw) === "object"));
  const cube = box([-10, -10, -10], [10, 10, 10]), fit = { min: [-10, -10, -10] as [number, number, number], max: [10, 10, 10] as [number, number, number] };
  const drawn = (turn: number, height: number, zoom: number, at?: [number, number, number]) => {
    const { camera, lens } = filmView({ turn, height, zoom, at: at ?? [0, 0, 0], middle: at ? 0 : 1 }, fit), rgb = renderRgb(cube, camera, 320, { fit, lens, aspect: 16 / 9, background: [0, 0, 0] });
    let [x0, x1, y0, y1] = [320, -1, 180, -1];
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) if (rgb[(y * 320 + x) * 3]! > 0) [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    return { wide: x1 - x0, high: y1 - y0, x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  };
  const [front, right, top, near, aside] = [drawn(0, 0, 1), drawn(90, 0, 1), drawn(0, 90, 1), drawn(0, 0, 1.4), drawn(0, 0, 1, [10, 0, 0])];
  check("one scale from the front, the right and overhead", [right, top].every((d) => Math.abs(d.wide - front.wide) <= 1 && Math.abs(d.high - front.high) <= 1) && front.wide > 60 && Math.abs(front.wide - front.high) <= 1, JSON.stringify([front, right, top]));
  check("twice as near is twice as large", Math.abs(near.wide / front.wide - 1.4) < 0.05, JSON.stringify(near));
  check("the point it looks at is in the middle", Math.abs(front.x - 159.5) <= 1 && Math.abs(aside.x + front.wide / 2 - 159.5) <= 2, JSON.stringify(aside));
}

done("render: ok");
