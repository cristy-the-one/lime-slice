import { editPanel, editRefusal, editedOp } from "./model-edit.ts";
import { springRowText } from "./model-part.ts";
import { primitiveMesh, type PrimitiveSpec } from "./model-primitive.ts";
import { IDENTITY_POSE } from "./model-space.ts";
import { newTree } from "./model-tree.ts";
import {
  resolveSpring,
  springCoilGap,
  springForce,
  springMesh,
  springMinInstalled,
  springMinLength,
  springPitch,
  springRate,
  springReplyNote,
  springSizingAt,
  springSolidHeight,
} from "./model-spring.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` (${detail})` : ""}`);
}

function near(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

/** Signed volume of a closed triangle soup (positive for outward-oriented triangles). */
function signedVolume(pos: Float32Array): number {
  let vol6 = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i]!;
    const ay = pos[i + 1]!;
    const az = pos[i + 2]!;
    const bx = pos[i + 3]!;
    const by = pos[i + 4]!;
    const bz = pos[i + 5]!;
    const cx = pos[i + 6]!;
    const cy = pos[i + 7]!;
    const cz = pos[i + 8]!;
    vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return vol6 / 6;
}

function meshBounds(pos: Float32Array): [[number, number, number], [number, number, number]] {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      const v = pos[i + a]!;
      if (v < min[a]!) min[a] = v;
      if (v > max[a]!) max[a] = v;
    }
  }
  return [min, max];
}

/**
 * Verify that a triangle soup is watertight and consistently oriented:
 *  - no degenerate (zero-area) triangles
 *  - every directed half-edge (u -> v) appears once and has an exact twin (v -> u)
 */
function checkWatertight(pos: Float32Array): { ok: boolean; detail: string } {
  const q = (x: number, y: number, z: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const halfEdges = new Map<string, number>();
  let degenerate = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i]!, ay = pos[i + 1]!, az = pos[i + 2]!;
    const bx = pos[i + 3]!, by = pos[i + 4]!, bz = pos[i + 5]!;
    const cx = pos[i + 6]!, cy = pos[i + 7]!, cz = pos[i + 8]!;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const crx = uy * vz - uz * vy, cry = uz * vx - ux * vz, crz = ux * vy - uy * vx;
    if (crx * crx + cry * cry + crz * crz <= 1e-20) degenerate += 1;

    const ka = q(ax, ay, az);
    const kb = q(bx, by, bz);
    const kc = q(cx, cy, cz);
    for (const [u, v] of [[ka, kb], [kb, kc], [kc, ka]] as const) {
      const k = `${u}|${v}`;
      halfEdges.set(k, (halfEdges.get(k) ?? 0) + 1);
    }
  }
  let unmatched = 0;
  let duplicate = 0;
  for (const [k, count] of halfEdges) {
    if (count !== 1) duplicate += 1;
    const sep = k.indexOf("|");
    const twin = `${k.slice(sep + 1)}|${k.slice(0, sep)}`;
    if (halfEdges.get(twin) !== 1) unmatched += 1;
  }
  return {
    ok: degenerate === 0 && unmatched === 0 && duplicate === 0 && pos.length > 0,
    detail: `tris=${pos.length / 9}, degenerate=${degenerate}, unmatched=${unmatched}, duplicate=${duplicate}`,
  };
}

// 1. Worked valve spring from docs/plan-spring.md §8 & §9
{
  const res = resolveSpring({
    wire: 1.8,
    diameter: 15,
    coils: 5,
    ends: "closed-ground",
    freeLength: 24,
  });
  check("worked valve spring resolves", !("reason" in res), JSON.stringify(res));
  if (!("reason" in res)) {
    const { params, sizing } = res;
    check("valve spring active coils = 3", sizing.active === 3, String(sizing.active));
    check("valve spring solid height = 9.00", sizing.solidHeight === 9, String(sizing.solidHeight));
    check("valve spring min working length = 9.54", sizing.minLength === 9.54, String(sizing.minLength));
    check("valve spring free pitch = 6.80", sizing.pitch === 6.8, String(sizing.pitch));
    check("valve spring helix deg = 8.2", sizing.helixDeg === 8.2, String(sizing.helixDeg));
    check("valve spring outside = 16.8", sizing.outside === 16.8, String(sizing.outside));
    check("valve spring inside = 13.2", sizing.inside === 13.2, String(sizing.inside));
    check("valve spring index = 8.33", sizing.index === 8.33, String(sizing.index));
    check("valve spring steel rate = 10.28", sizing.rate === 10.28, String(sizing.rate));
    check("valve spring rateFrom = steel", sizing.rateFrom === "steel", sizing.rateFrom);
    check("valve spring printLength = 24", sizing.printLength === 24, String(sizing.printLength));

    const minInst = springMinInstalled(1.8, 5, "closed-ground", 7);
    check("valve spring min installed for 7 mm lift = 16.54", near(minInst, 16.54, 1e-9), String(minInst));

    const atInstalled = springSizingAt(params, 21);
    check("installed pitch = 5.80", atInstalled.pitch === 5.8, String(atInstalled.pitch));
    check("installed coilGap = 3.99", atInstalled.coilGap === 3.99, String(atInstalled.coilGap));
    const exactRate = springRate(1.8, 15, 5, "closed-ground");
    check("installed force ≈ 30.8 N", near(springForce(exactRate, 24, 21), 30.83, 0.05), String(springForce(exactRate, 24, 21)));

    const atLift = springSizingAt(params, 14);
    check("full lift pitch = 3.47", atLift.pitch === 3.47, String(atLift.pitch));
    check("full lift coilGap = 1.66", atLift.coilGap === 1.66, String(atLift.coilGap));
    check("full lift force ≈ 102.8 N", near(springForce(exactRate, 24, 14), 102.77, 0.05), String(springForce(exactRate, 24, 14)));

    const note = springReplyNote("Valve spring", params, sizing);
    check(
      "note has plain-language disclaimer and numbers",
      note.includes("5 coils of 1.8 mm wire, 3 active, solid at 9.00 mm") &&
        note.includes("Printed at its free length, 24.00 mm") &&
        note.includes("not a working one"),
      note,
    );
  }
}

// 2. Open and closed solid height & pitch formulas
check("open solid height = (n_t + 1) d", near(springSolidHeight(1.5, 6, "open"), 10.5, 1e-9));
check("closed solid height = (n_t + 1) d", near(springSolidHeight(1.5, 6, "closed"), 10.5, 1e-9));
check("closed-ground solid height = n_t d", near(springSolidHeight(1.5, 6, "closed-ground"), 9.0, 1e-9));
check("open pitch = (L - d) / n", near(springPitch(1.5, 6, "open", 25.5), 4.0, 1e-9));
check("closed pitch = (L - 3d) / n", near(springPitch(1.5, 6, "closed", 20.5), 4.0, 1e-9));
check("closed-ground pitch = (L - 2d) / n", near(springPitch(1.5, 6, "closed-ground", 19.0), 4.0, 1e-9));
check("min length open", near(springMinLength(2.0, 5, "open"), 13.0, 1e-9));
check("coil gap positive", springCoilGap(1.8, 15, 5.8) > 3.9);

// 3. Refusals (including overlap band just above Hs)
const refuseCases: [string, Parameters<typeof resolveSpring>[0], string][] = [
  ["wire <= 0", { wire: 0 }, "wire diameter must be above 0"],
  ["diameter <= 0", { diameter: 0 }, "mean coil diameter must be above 0"],
  ["D < 1.5 d", { wire: 8, diameter: 10 }, "at least 1.5 times the wire diameter"],
  ["coils <= 0", { coils: 0 }, "coil count must be above 0"],
  ["coils > 100", { coils: 101 }, "at most 100 coils"],
  ["active < 1", { coils: 2, ends: "closed-ground" }, "at least 1 active coil"],
  [
    "freeLength <= solidHeight exact sentence",
    { wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 9 },
    "5 coils of 1.8 mm wire with closed, ground ends are solid at 9.00 mm: give a free length above that.",
  ],
  [
    "overlap band freeLength just above Hs",
    { wire: 2, diameter: 3, coils: 12, ends: "closed-ground", freeLength: 24.1 },
    "tilted coils overlap",
  ],
  [
    "overlap band printLength just above Hs",
    { wire: 2, diameter: 3, coils: 12, ends: "closed-ground", freeLength: 30, printLength: 24.1 },
    "tilted coils overlap",
  ],
  ["helix angle > 30°", { wire: 1, diameter: 10, coils: 3, ends: "open", freeLength: 80 }, "above 30°"],
  ["printLength > freeLength", { wire: 1.8, diameter: 15, coils: 5, freeLength: 24, printLength: 25 }, "cannot be longer than the free length"],
  ["printLength <= solidHeight", { wire: 1.8, diameter: 15, coils: 5, freeLength: 24, printLength: 9 }, "above the solid height"],
  ["bad ends", { ends: "squared" }, "open, closed, or closed-ground"],
  ["bad hand", { hand: "up" }, "right or left"],
  ["rate <= 0", { rate: 0 }, "rate must be above 0"],
];
for (const [label, input, needle] of refuseCases) {
  const res = resolveSpring(input);
  check(`refusal: ${label}`, "reason" in res && res.reason.includes(needle), JSON.stringify(res));
}

// 4. Spring index outside 4..12 allowed and noted
{
  const res = resolveSpring({ wire: 1, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 20 });
  check("index 15 allowed", !("reason" in res), JSON.stringify(res));
  if (!("reason" in res)) {
    const note = springReplyNote("Wide spring", res.params, res.sizing);
    check("index 15 noted", note.includes("outside 4 to 12"), note);
  }
}

// 5. Model Edit enabled in Milestone 2: editRefusal is null, editPanel populates all spring fields, springRowText formats sizing
{
  const tree = newTree(
    "spring-edit-test",
    {
      kind: "primitive",
      solid: {
        primitive: "part",
        partKind: "spring",
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
        wire: 1.8,
        diameter: 15,
        coils: 5,
        ends: "closed-ground",
        hand: "left",
        freeLength: 24,
        printLength: 21,
        rate: 9.5,
      },
    },
    "Valve spring",
    null,
  );
  const why = editRefusal(tree, 0);
  check("editRefusal allows editing a spring root", why === null, String(why));
  const op = editedOp(tree, 0);
  check("editedOp returns spring root op", op !== null);
  if (op) {
    const panel = editPanel(op, IDENTITY_POSE, [0, 0, 0]);
    check(
      "editPanel populates spring choices and fields",
      panel.partKind === "spring" &&
        panel.ends === "closed-ground" &&
        panel.hand === "left" &&
        panel.printTyped === true &&
        panel.freeDefault === false &&
        panel.fields.modelPartWire === 1.8 &&
        panel.fields.modelPartDiameter === 15 &&
        panel.fields.modelPartCoils === 5 &&
        panel.fields.modelPartFreeLength === 24 &&
        panel.fields.modelPartPrintLength === 21 &&
        panel.fields.modelPartRate === 9.5,
      JSON.stringify(panel),
    );
  }

  // Exact freeLength (20.004) must not be rounded when opening Edit, and absent freeLength stays freeDefault: true.
  const exactTree = newTree(
    "spring-exact-test",
    {
      kind: "primitive",
      solid: {
        primitive: "part",
        partKind: "spring",
        wire: 1,
        diameter: 10,
        coils: 6,
        ends: "closed-ground",
        freeLength: 20.004,
        printLength: 20.004,
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
      },
    },
    "Exact spring",
    null,
  );
  const exactOp = editedOp(exactTree, 0);
  check("exact freeLength 20.004 is preserved unrounded in editPanel", exactOp !== null && (() => {
    const p = editPanel(exactOp, IDENTITY_POSE, [0, 0, 0]);
    return p.fields.modelPartFreeLength === 20.004 && p.fields.modelPartPrintLength === 20.004 && p.freeDefault === false && p.printTyped === true;
  })());

  const defaultFreeTree = newTree(
    "spring-default-free-test",
    {
      kind: "primitive",
      solid: {
        primitive: "part",
        partKind: "spring",
        wire: 1,
        diameter: 10,
        coils: 6,
        ends: "closed-ground",
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
      },
    },
    "Default free spring",
    null,
  );
  const defaultFreeOp = editedOp(defaultFreeTree, 0);
  check("absent freeLength sets freeDefault: true in editPanel", defaultFreeOp !== null && editPanel(defaultFreeOp, IDENTITY_POSE, [0, 0, 0]).freeDefault === true);

  const rowText = springRowText({ partKind: "spring", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24, height: 0 });
  check(
    "springRowText includes sizing and disclaimer",
    rowText.includes("3 active coils") &&
      rowText.includes("solid 9.00 mm") &&
      rowText.includes("min 9.54 mm") &&
      rowText.includes("10.28 N/mm (steel)") &&
      rowText.includes("not a working one") &&
      !rowText.includes("print "),
    rowText,
  );
  const typedRowText = springRowText({ partKind: "spring", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24, printLength: 21, height: 0 });
  check("springRowText includes typed print length", typedRowText.includes("print 21.00 mm"), typedRowText);
}

// 6. Mesher watertightness, volume, bounds, flat ground caps, guard, and speed
{
  for (const ends of ["open", "closed"] as const) {
    const res = resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends, freeLength: 24 });
    if (!("reason" in res)) {
      const mesh = springMesh(res.params, 24);
      const wt = checkWatertight(mesh);
      check(`${ends} mesher is watertight and manifold`, wt.ok, wt.detail);
      if (ends === "open") {
        const vol = signedVolume(mesh);
        const pitch = (24 - 1.8) / 5;
        const len = 5 * Math.hypot(Math.PI * 15, pitch);
        const analytic = Math.PI * 0.9 * 0.9 * len;
        const ratio = vol / analytic;
        check(`open mesher closed volume ratio (${ratio.toFixed(4)}) matches 12-gon tube`, ratio > 0.94 && ratio < 1.0, `vol=${vol}, analytic=${analytic}`);
      }
    }
  }

  const groundRes = resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 });
  if (!("reason" in groundRes)) {
    for (const L of [24, 21, 18, 14, 10.5]) {
      const mesh = springMesh(groundRes.params, L);
      const wt = checkWatertight(mesh);
      const [min, max] = meshBounds(mesh);
      const vol = signedVolume(mesh);
      check(`ground mesher L=${L} is watertight and manifold`, wt.ok, wt.detail);
      check(`ground mesher L=${L} z in [0, ${L}]`, Math.abs(min[2]) < 1e-4 && Math.abs(max[2] - L) < 1e-4, JSON.stringify([min, max]));
      check(`ground mesher L=${L} positive closed volume (${vol.toFixed(1)})`, vol > 500 && vol < 600, String(vol));
    }

    // Guard at/below solid height and in overlap band
    let threwSolid = false;
    try {
      springMesh(groundRes.params, 9.0);
    } catch {
      threwSolid = true;
    }
    check("springMesh refuses length at solid height", threwSolid);

    let threwOverlap = false;
    try {
      springMesh(groundRes.params, 9.001);
    } catch {
      threwOverlap = true;
    }
    check("springMesh refuses length in coil overlap band", threwOverlap);
  }

  // Speed measurement for 10-coil closed-ground spring (printed, not asserted to avoid flakes)
  const benchRes = resolveSpring({ wire: 1.5, diameter: 12, coils: 10, ends: "closed-ground", freeLength: 35 });
  if (!("reason" in benchRes)) {
    springMesh(benchRes.params, 35);
    const runs = 20;
    const t0 = performance.now();
    let tris = 0;
    for (let i = 0; i < runs; i += 1) {
      const m = springMesh(benchRes.params, 35 - i * 0.5);
      tris = m.length / 9;
    }
    const avgMs = (performance.now() - t0) / runs;
    console.log(`TIMING ts mesher 10-coil closed-ground: ${avgMs.toFixed(2)} ms/frame (${tris} triangles)`);
  }
}

// The coarse mesh of a long spring is for the live ghost only: every other caller of primitiveMesh (toolMesh, the
// tree-file check, the e2e engine mocks) gets the full 48 steps a turn.
{
  const spec: PrimitiveSpec = {
    primitive: "part",
    partKind: "spring",
    origin: [0, 0, 0],
    size: [0, 0, 0],
    radius: 0,
    height: 0,
    turn: [0, 0, 0],
    wire: 1,
    diameter: 12,
    coils: 100,
    ends: "closed",
  };
  const res = resolveSpring({ wire: 1, diameter: 12, coils: 100, ends: "closed" });
  check("100-coil closed spring resolves", !("reason" in res), JSON.stringify(res));
  if (!("reason" in res)) {
    const full = springMesh(res.params, res.params.printLength).length;
    const plain = primitiveMesh(spec).length;
    const preview = primitiveMesh(spec, { preview: true }).length;
    check("primitiveMesh of a 100-coil spring has the full 48 steps a turn", plain === full, `${plain} vs ${full}`);
    check("the ghost preview of a 100-coil spring is coarser", preview > 0 && preview < full, `${preview} vs ${full}`);
    const short = { ...spec, coils: 10 };
    check("a 10-coil spring's preview is not coarsened", primitiveMesh(short, { preview: true }).length === primitiveMesh(short).length);
  }
}

if (failed > 0) {
  console.error(`${failed} spring unit test(s) failed`);
  process.exit(1);
}
console.log("all spring unit tests passed");
