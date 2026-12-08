// Writes the SketchUp test files in crates/lime-slice-core/tests/fixtures/skp/ with OpenSKP's own writer (the npm
// package `openskp`, a pinned devDependency that never ships). docs/plan-skp-import.md section 9 lists what each file
// proves; crates/lime-slice-core/tests/skp_import.rs reads them.
//
//   node tools/gen_skp_fixtures.mjs [file.skp ...]
//
// Every file is drawn here, in millimetres turned into SketchUp's inches. No file comes from SketchUp, a company or
// the web. Classic files are SketchUp 2017 (`create`), the others the 2021+ zip format (`createVff`). Re-running it
// writes new GUIDs and timestamps, so the bytes change while the geometry stays the same.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { create, createVff } from "openskp";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "crates", "lime-slice-core", "tests", "fixtures", "skp");

/** Millimetres to SketchUp's inches. */
const mm = (v) => v / 25.4;
const pt = (x, y, z) => [mm(x), mm(y), mm(z)];

/**
 * The six faces of a box from (x, y, z) to (x + w, y + d, z + h), each wound so its front faces out.
 * `skip` leaves faces out by name; `reverse` winds those faces the other way, so their front faces in.
 */
function boxFaces(x, y, z, w, d, h, { skip = [], reverse = [] } = {}) {
  const [x1, y1, z1] = [x + w, y + d, z + h];
  const faces = {
    bottom: [pt(x, y, z), pt(x, y1, z), pt(x1, y1, z), pt(x1, y, z)],
    top: [pt(x, y, z1), pt(x1, y, z1), pt(x1, y1, z1), pt(x, y1, z1)],
    front: [pt(x, y, z), pt(x1, y, z), pt(x1, y, z1), pt(x, y, z1)],
    back: [pt(x, y1, z), pt(x, y1, z1), pt(x1, y1, z1), pt(x1, y1, z)],
    left: [pt(x, y, z), pt(x, y, z1), pt(x, y1, z1), pt(x, y1, z)],
    right: [pt(x1, y, z), pt(x1, y1, z), pt(x1, y1, z1), pt(x1, y, z1)],
  };
  return Object.entries(faces)
    .filter(([name]) => !skip.includes(name))
    .map(([name, points]) => (reverse.includes(name) ? [...points].reverse() : points));
}

function addBox(target, x, y, z, w, d, h, options) {
  for (const face of boxFaces(x, y, z, w, d, h, options)) target.addFace(face);
}

/**
 * The parts file: a 20 mm cube component placed five times (plain, painted blue, hidden, on a hidden tag, mirrored),
 * a red group, a box with no top, a box with one face reversed, and one loose line. Six parts come in.
 */
function parts(skp, vff) {
  // The classic writer takes materials before layers.
  const blue = skp.addMaterial("Blue", [0, 0, 255, 255]);
  const red = skp.addMaterial("Red", [255, 0, 0, 255]);
  const hiddenTag = skp.addLayer("Hidden tag", { hidden: true });
  const cube = skp.addComponentDefinition("Cube", (def) => addBox(def, 0, 0, 0, 20, 20, 20));
  // The classic writer takes definitions and groups before placements and loose geometry.
  const group = (name, at, build, extra = {}) =>
    vff
      ? skp.addGroup(name, build, { translation: at, ...extra })
      : skp.addGroup(build, { name, translation: at, ...extra });
  group("Red box", pt(0, 40, 0), (g) => addBox(g, 0, 0, 0, 20, 20, 20), { material: red });
  group("Open box", pt(40, 40, 0), (g) => addBox(g, 0, 0, 0, 20, 20, 20, { skip: ["top"] }));
  group("Reversed box", pt(80, 40, 0), (g) => addBox(g, 0, 0, 0, 20, 20, 20, { reverse: ["right"] }));
  skp.addInstance(cube, { name: "Cube plain", translation: pt(0, 0, 0) });
  skp.addInstance(cube, { name: "Cube blue", translation: pt(40, 0, 0), material: blue });
  skp.addInstance(cube, { name: "Cube hidden", translation: pt(80, 0, 0), hidden: true });
  skp.addInstance(cube, { name: "Cube tagged", translation: pt(120, 0, 0), layer: hiddenTag });
  // Mirrored in X: SketchUp keeps the faces' fronts outward, so the placed triangles must be wound back.
  skp.addInstance(cube, { name: "Cube mirrored", translation: pt(180, 0, 0), matrix3x3: [-1, 0, 0, 0, 1, 0, 0, 0, 1] });
  skp.addPolyline([pt(0, -20, 0), pt(100, -20, 0)]);
}

/** Faces on a hidden tag, at the root and inside a group, beside faces that show. */
function taggedFaces(skp) {
  const hiddenTag = skp.addLayer("Hidden tag", { hidden: true });
  addBox(skp, 0, 0, 0, 20, 20, 20);
  skp.addFace([pt(0, 0, 50), pt(20, 0, 50), pt(20, 20, 50), pt(0, 20, 50)], { layer: hiddenTag });
  skp.addGroup("Shelf", (g) => {
    addBox(g, 0, 0, 0, 20, 20, 20);
    g.addFace([pt(0, 0, 50), pt(20, 0, 50), pt(20, 20, 50), pt(0, 20, 50)], { layer: hiddenTag });
  }, { translation: pt(40, 0, 0) });
}

/** One flat face with a hole: it encloses nothing. */
function flatPlan(skp) {
  skp.addGroup((g) => {
    g.addFace([pt(0, 0, 0), pt(100, 0, 0), pt(100, 60, 0), pt(0, 60, 0)], {
      holes: [[pt(40, 20, 0), pt(40, 40, 0), pt(60, 40, 0), pt(60, 20, 0)]],
    });
  }, { name: "Floor plan" });
}

/** A component made of components (a table of four legs), and a group holding a group and a component. */
function nested(skp) {
  const leg = skp.addComponentDefinition("Leg", (def) => addBox(def, 0, 0, 0, 5, 5, 40));
  const table = skp.addComponentDefinition("Table", (def) => {
    addBox(def, 0, 0, 40, 100, 60, 5);
    for (const [x, y] of [[0, 0], [95, 0], [0, 55], [95, 55]]) def.addInstance(leg, { translation: pt(x, y, 0) });
  });
  skp.addInstance(table, { translation: pt(0, 0, 0) });
  skp.addGroup("Lamp", (lamp) => {
    lamp.addGroup("Shade", (shade) => addBox(shade, 0, 0, 40, 30, 30, 20));
    lamp.addInstance(leg, { translation: pt(12.5, 12.5, 0) });
  }, { translation: pt(150, 0, 0) });
}

/**
 * A doll's-house chair and table at 1:12, and a rug under them: what the window's screenshot and the plan's section 6
 * show. The chair is a group of a seat, a back and four placements of one leg component; the table a component with
 * its own legs; the rug one face, which encloses nothing. Three parts come in, the rug with Don't print set.
 */
function chairAndTable(skp) {
  const wood = skp.addMaterial("Oak", [176, 132, 84, 255]);
  const cloth = skp.addMaterial("Wool", [150, 40, 40, 255]);
  const chairLeg = skp.addComponentDefinition("Chair leg", (def) => addBox(def, 0, 0, 0, 3, 3, 38));
  const tableLeg = skp.addComponentDefinition("Table leg", (def) => addBox(def, 0, 0, 0, 5, 5, 62));
  const table = skp.addComponentDefinition("Table", (def) => {
    addBox(def, 0, 0, 62, 90, 60, 4);
    for (const [x, y] of [[2, 2], [83, 2], [2, 53], [83, 53]]) def.addInstance(tableLeg, { translation: pt(x, y, 0) });
  });
  skp.addGroup((chair) => {
    addBox(chair, 0, 0, 38, 36, 36, 4);
    addBox(chair, 0, 32, 42, 36, 4, 40);
    for (const [x, y] of [[1, 1], [32, 1], [1, 32], [32, 32]]) chair.addInstance(chairLeg, { translation: pt(x, y, 0) });
  }, { name: "Chair", translation: pt(27, 65, 0), material: wood });
  skp.addGroup((rug) => {
    rug.addFace([pt(0, 0, 0), pt(130, 0, 0), pt(130, 120, 0), pt(0, 120, 0)]);
  }, { name: "Rug", translation: pt(-20, -15, 0), material: cloth });
  skp.addInstance(table, { name: "Table", translation: pt(0, 0, 0), material: wood });
}

const files = [
  ["parts_classic.skp", () => { const s = create(); parts(s, false); return s; }],
  ["parts_vff.skp", () => { const s = createVff(); parts(s, true); return s; }],
  ["tagged_faces.skp", () => { const s = createVff(); taggedFaces(s); return s; }],
  ["flat_plan.skp", () => { const s = create(); flatPlan(s); return s; }],
  ["nested.skp", () => { const s = createVff(); nested(s); return s; }],
  ["chair_and_table.skp", () => { const s = create(); chairAndTable(s); return s; }],
];

// Names on the command line write only those files, so the others keep their bytes.
const only = process.argv.slice(2);
mkdirSync(out, { recursive: true });
for (const [name, build] of files) {
  if (only.length > 0 && !only.includes(name)) continue;
  const bytes = build().toBytes();
  writeFileSync(join(out, name), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
}
