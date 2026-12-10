/**
 * Dimensions on a render (docs/plan-kicad-parts.md D13, milestone 10), on the renderer alone. A 20 × 10 × 5 box seen
 * from the top shows 20.00 and 10.00 and no height; from the front 20.00 and 5.00; a point pair reads its distance;
 * the picture carries the ink; and the colour an import takes from a STEP file's solids (D10) is the one on the most
 * volume.
 */
import { inflateSync } from "node:zlib";

import { renderMesh } from "./render.ts";
import { DIM_INK, drawable, mmText, niceLength } from "./render-dims.ts";
import { colourOfMostVolume } from "../src/step-text.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${JSON.stringify(detail)}`);
}

/** A box's twelve triangles, min corner at the origin. */
function box(dx: number, dy: number, dz: number): Float32Array {
  const v = (x: number, y: number, z: number) => [x * dx, y * dy, z * dz];
  const quads = [
    [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0)],
    [v(0, 0, 1), v(0, 1, 1), v(1, 1, 1), v(1, 0, 1)],
    [v(0, 0, 0), v(0, 0, 1), v(1, 0, 1), v(1, 0, 0)],
    [v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1)],
    [v(0, 0, 0), v(0, 1, 0), v(0, 1, 1), v(0, 0, 1)],
    [v(1, 0, 0), v(1, 0, 1), v(1, 1, 1), v(1, 1, 0)],
  ];
  const out: number[] = [];
  for (const [a, b, c, d] of quads) out.push(...a!, ...b!, ...c!, ...a!, ...c!, ...d!);
  return Float32Array.from(out);
}

/** The RGB pixels of an 8-bit RGB PNG the renderer wrote. */
function pixels(png: Uint8Array, width: number, height: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let at = 8;
  while (at < png.length) {
    const length = new DataView(png.buffer, png.byteOffset + at).getUint32(0);
    const type = String.fromCharCode(...png.slice(at + 4, at + 8));
    if (type === "IDAT") chunks.push(png.slice(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) rgb.set(raw.subarray(y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1)), y * width * 3);
  return rgb;
}
const inkCount = (rgb: Uint8Array) => {
  let n = 0;
  for (let i = 0; i < rgb.length; i += 3) if (rgb[i] === DIM_INK[0] && rgb[i + 1] === DIM_INK[1] && rgb[i + 2] === DIM_INK[2]) n += 1;
  return n;
};

const mesh = box(20, 10, 5);
const top = renderMesh(mesh, "top", 512, undefined, { dims: { box: true, pairs: [] } });
check("from the top: 20.00 along X and 10.00 along Y, no height", JSON.stringify(top.dims) === JSON.stringify([{ kind: "box", axis: "x", mm: 20 }, { kind: "box", axis: "y", mm: 10 }]), top.dims);
check("the numbers are drawn as 20.00 and 10.00", mmText(20) === "20.00" && mmText(10) === "10.00");
check("the picture carries the dimension ink", inkCount(pixels(top.png, top.width, top.height)) > 200, inkCount(pixels(top.png, top.width, top.height)));
const front = renderMesh(mesh, "front", 512, undefined, { dims: { box: true, pairs: [] } });
check("from the front: 20.00 along X and 5.00 high", JSON.stringify(front.dims) === JSON.stringify([{ kind: "box", axis: "x", mm: 20 }, { kind: "box", axis: "z", mm: 5 }]), front.dims);
const iso = renderMesh(mesh, "iso", 512, undefined, { dims: { box: true, pairs: [] } });
check("from iso every extent shows", (iso.dims ?? []).map((row) => (row.kind === "box" ? row.axis : "")).sort().join("") === "xyz", iso.dims);

// A point pair: two lead feet 2.54 mm apart.
const pair = renderMesh(mesh, "top", 512, undefined, { dims: { box: true, pairs: [{ from: [2, 2, 5], to: [4.54, 2, 5], label: "pitch" }] } });
const row = pair.dims?.find((r) => r.kind === "distance");
check("a point pair reads its distance", row?.kind === "distance" && row.mm === 2.54 && row.label === "pitch", pair.dims);
check("and draws more ink than the box alone", inkCount(pixels(pair.png, pair.width, pair.height)) > inkCount(pixels(top.png, top.width, top.height)));

// Without dims nothing changes: the same picture as before, byte for byte, and no rows.
const plain = renderMesh(mesh, "top", 512);
const plainAgain = renderMesh(mesh, "top", 512, undefined, {});
check("a render without dims has no rows and no ink", plain.dims === undefined && inkCount(pixels(plain.png, plain.width, plain.height)) === 0 && Buffer.compare(Buffer.from(plain.png), Buffer.from(plainAgain.png)) === 0);

// The font and the scale bar.
check("labels are drawn in capitals, unknown marks as spaces", drawable("Pin 1 é") === "PIN 1  ");
check("a scale bar is 1, 2 or 5 times a power of ten", [niceLength(7), niceLength(23), niceLength(0.3), niceLength(1)].join(",") === "5,20,0.2,1");

// D10: the colour of the most volume, as both imports take it.
check("the colour on the most volume wins", colourOfMostVolume([{ volumeMm3: 10, colour: "#111111" }, { volumeMm3: 4, colour: "#EEEEEE" }, { volumeMm3: 8, colour: "#eeeeee" }]) === "#eeeeee");
check("no colour: none", colourOfMostVolume([{ volumeMm3: 10 }, { volumeMm3: 3, colour: "red" }]) === undefined);

if (failed) {
  console.error(`render-dims: ${failed} failed`);
  process.exit(1);
}
console.log("render-dims: all passed");
