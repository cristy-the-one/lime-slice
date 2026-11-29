/**
 * A3: Orient rows are scoreTurn, in orient_compare's order. A flat bed has six turns, a belt four.
 * Time and grams stay the estimate. Nothing here slices.
 */
import { better, defaultTurns, scoreTurn, type OrientPrinter, type OrientScore } from "./orient-score.ts";
import { orientReasonFor, orientRows } from "./orient-list.ts";
import { COMMANDS } from "./ui/commands.ts";

let failed = 0;

function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  console.error(`FAIL ${name}${text ? ` ${text}` : ""}`);
}

function box(min: number[], max: number[]): Float32Array {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const c = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads = [
    [4, 5, 6, 7],
    [0, 3, 2, 1],
    [1, 2, 6, 5],
    [0, 4, 7, 3],
    [3, 7, 6, 2],
    [0, 1, 5, 4],
  ];
  const positions = new Float32Array(quads.length * 18);
  quads.forEach((quad, face) => {
    const corner = (index: number) => c[quad[index]!]!;
    const write = (tri: number, a: number[], b: number[], d: number[]) => {
      positions.set([...a, ...b, ...d], (face * 2 + tri) * 9);
    };
    write(0, corner(0), corner(1), corner(2));
    write(1, corner(0), corner(2), corner(3));
  });
  return positions;
}

const mesh = box([0, 0, 0], [20, 30, 40]);
const flat: OrientPrinter = {
  kind: "cartesian",
  bedX: 220,
  bedY: 220,
  bedZ: 250,
  maxVolumetricMm3S: 12,
  belt: { angleDeg: 45, maxLengthMm: null },
};
const belt: OrientPrinter = { ...flat, kind: "belt" };

function ranked(printer: OrientPrinter): OrientScore[] {
  return defaultTurns(printer.kind === "belt")
    .map((turn, index) => ({ score: scoreTurn(mesh, 1, turn, printer, 0.2, 0.4, 1.24), index }))
    .sort((a, b) => better(a.score, b.score) || a.index - b.index)
    .map((row) => row.score);
}

function shown(row: OrientScore) {
  return {
    rotX: row.rotX,
    rotY: row.rotY,
    rotZ: row.rotZ,
    unheldLengthMm: row.unheldLengthMm,
    overhangAreaMm2: row.overhangAreaMm2,
    seconds: row.seconds,
    grams: row.grams,
  };
}

const flatRows = orientRows(mesh, 1, flat, 0.2, 0.4, 1.24);
const flatExpected = ranked(flat);
check("a box on a flat bed has six turns", flatRows.length === 6, flatRows.length);
check(
  "flat rows match scoreTurn and better",
  JSON.stringify(flatRows.map(shown)) === JSON.stringify(flatExpected.map(shown)),
  { got: flatRows.map(shown), expected: flatExpected.map(shown) },
);

const beltRows = orientRows(mesh, 1, belt, 0.2, 0.4, 1.24);
const beltExpected = ranked(belt);
check("a box on a belt has four turns", beltRows.length === 4, beltRows.length);
check(
  "belt rows match scoreTurn and better",
  JSON.stringify(beltRows.map(shown)) === JSON.stringify(beltExpected.map(shown)),
  { got: beltRows.map(shown), expected: beltExpected.map(shown) },
);

const orient = COMMANDS.find((command) => command.id === "orient");
check("orient is Orient, in Tools, with no key", !!orient && orient.label === "Orient" && orient.group === "Tools" && !orient.keys?.length);

check("Orient is in Prepare", orientReasonFor({ stage: "model", selected: true, inAssembly: false }) === "Orient is in Prepare.");
check("nothing selected asks for a part", orientReasonFor({ stage: "prepare", selected: false, inAssembly: false }) === "Select a part to orient.");
check(
  "a part in an assembly stays, with the reason",
  orientReasonFor({ stage: "prepare", selected: true, inAssembly: true }) === "Prepare does not turn a part in an assembly.",
);
check("a selected part in Prepare can orient", orientReasonFor({ stage: "prepare", selected: true, inAssembly: false }) === null);

if (failed) {
  console.error(`orient-list: ${failed} failed`);
  process.exit(1);
}
console.log("orient-list: ok");
