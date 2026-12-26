/**
 * A new fixed root keeps every coupling whose drive can be said from there (`carryCouplings`). A link that turns round
 * carries the same joint on the other part, so the coupling names that part. The proof is the motion: turning one joint
 * moves every pair of parts against each other as it did from the old root.
 */
import { readAssemblies, rerooted, solveAssembly, couplingSeat, type Assembly, type Coupling, type Member } from "./assembly.ts";
import { carryCouplings, couplingLine, trainTurn } from "./gear-train.ts";
import { IDENTITY_POSE, relativePose, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const Z: Vec3 = [0, 0, 1], X: Vec3 = [1, 0, 0];
const part = (object: string, parent: string | null, at: Vec3, joint?: Member["joint"], turnZ = 0): Member => ({ object, parent, offset: at, turn: [0, 0, turnZ], ...(joint ? { joint } : {}) });
const hinge = (axis: Vec3 = Z): Member["joint"] => ({ kind: "hinge", pivot: [0, 0, 0], axis, angle: 0 });
const slide = (axis: Vec3 = X): Member["joint"] => ({ kind: "slide", pivot: [0, 0, 0], axis, travel: 0 });
const nameOf = (id: string) => id.toUpperCase();

/** Two parts' motion against each other, for every pair. */
function against(assembly: Assembly): Map<string, Affine> {
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  const ids = assembly.members.map((row) => row.object).sort();
  return new Map(ids.flatMap((a) => ids.filter((b) => b > a).map((b) => [`${a}-${b}`, relativePose(poses.get(a)!, poses.get(b)!)] as const)));
}
const apart = (a: Affine, b: Affine) => Math.max(...a.m.map((v, i) => Math.abs(v - b.m[i]!)), ...a.t.map((v, i) => Math.abs(v - b.t[i]!)));

/** `assembly` from the root `to`, its couplings carried, as model_place {root: true} does it. */
function fromRoot(assembly: Assembly, to: string) {
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  // The new root stands where it stood; the poses the plate would hold.
  const turned = rerooted(assembly, to, (id) => poses.get(id));
  if ("reason" in turned) throw new Error(turned.reason);
  return carryCouplings(assembly, turned, nameOf);
}
/** The part that carries the joint `id` had: `id`, or the part it sat on once that link turned round. */
const carrierOf = (before: Assembly, after: Assembly, id: string) => {
  const parent = before.members.find((row) => row.object === id)!.parent!;
  return after.members.find((row) => row.object === parent)!.parent === id ? parent : id;
};

const gears = (assembly: Assembly, row: Pick<Coupling, "driver" | "driven" | "ratio" | "carrier">): Coupling => {
  const refs: Coupling["gears"] = [{ object: row.driver, step: null, name: nameOf(row.driver) }, { object: row.driven, step: null, name: nameOf(row.driven) }];
  return { ...row, gears: refs, seat: couplingSeat(assembly, refs, row.carrier?.body)! };
};

// A frame with a gear pair (a, b), a shelf seated on it that holds a wheel (c) and a weight on a slide (w), a hand on a
// that carries a pin (tip), and a sun held in the frame with a planet (p) on its carrier (k).
const bare: Assembly = {
  id: "asm", name: "Works",
  members: [
    part("frame", null, [0, 0, 0]),
    part("a", "frame", [0, 0, 5], hinge()),
    part("b", "frame", [20, 0, 5], hinge([0, 0, -1])),
    part("tip", "a", [6, 0, 2], hinge(X)),
    part("shelf", "frame", [0, 30, 0], undefined, 40),
    part("c", "shelf", [4, 0, 0], hinge(X)),
    part("w", "shelf", [9, 0, 0], slide([0, 1, 0])),
    part("k", "frame", [-40, 0, 0], hinge()),
    part("p", "k", [12, 0, 0], hinge()),
  ],
};
const assembly: Assembly = {
  ...bare,
  couplings: [
    gears(bare, { driver: "a", driven: "b", ratio: 0.5 }),
    { driver: "b", driven: "c", ratio: -3, kind: "ratio", names: ["B", "C"], on: ["hinge", "hinge"] },
    { driver: "c", driven: "w", ratio: 0.2, kind: "winch", names: ["C", "W"], on: ["hinge", "slide"], radius: 11.459155902616466, wind: "in" },
    { driver: "a", driven: "tip", ratio: 2, kind: "ratio", names: ["A", "TIP"], on: ["hinge", "hinge"] },
    { driver: "b", driven: "k", ratio: 0.25, kind: "ratio", names: ["B", "K"], on: ["hinge", "hinge"] },
    // The sun is the frame's own gear: only the carrier turns the planet, by 1 + 12/12.
    gears(bare, { driver: "frame", driven: "p", ratio: -1, carrier: { body: "k", name: "K", ratio: 1 } }),
  ],
};
const turn = (from: Assembly, id: string, delta: number): Assembly => {
  const done = trainTurn(from, id, delta);
  if ("reason" in done) throw new Error(`${id}: ${done.reason}`);
  return done.assembly;
};

for (const to of ["a", "b", "tip", "shelf", "c", "w", "k", "p"]) {
  const { assembly: next, moved, dropped } = fromRoot(assembly, to);
  check(`${to} as the root keeps every coupling`, dropped.length === 0 && next.couplings?.length === 6, dropped.map(couplingLine).join("; "));
  check(`${to} as the root names the parts that turn now`, to === "shelf" || moved.length > 0);
  for (const lead of ["a", "b", "c", "k"]) {
    const was = against(turn(assembly, lead, 37)), now = against(turn(next, carrierOf(assembly, next, lead), 37));
    const worst = Math.max(...[...was].map(([pair, pose]) => apart(pose, now.get(pair)!)));
    check(`from ${to}, turning ${lead}'s joint moves every pair as before`, worst < 1e-9, String(worst));
  }
  const kept = readAssemblies(JSON.parse(JSON.stringify([next])), next.members.map((row) => ({ id: row.object })));
  check(`${to} as the root survives the file with its couplings`, kept[0]?.couplings?.length === 6, String(kept[0]?.couplings?.length));
  const back = fromRoot(next, "frame");
  const home = against(turn(back.assembly, "a", 37)), was = against(turn(assembly, "a", 37));
  check(`${to} and back turns as at first`, back.dropped.length === 0 && Math.max(...[...was].map(([pair, pose]) => apart(pose, home.get(pair)!))) < 1e-9);
}

// The words: who drives whom now, and a mesh whose gear is the root stays as its ratio.
{
  const { assembly: next, moved } = fromRoot(assembly, "a");
  check("the frame turns where the gear did", JSON.stringify(next.couplings!.slice(0, 1).map((row) => [row.driver, row.driven, row.ratio, row.kind, row.names])) === JSON.stringify([["frame", "b", 0.5, "ratio", ["FRAME", "B"]]]), JSON.stringify(next.couplings![0]));
  check("a mesh away from the turned links stays a mesh", !!next.couplings!.find((row) => row.driven === "c" && row.names?.[0] === "B"));
  check("only the couplings of turned links are said", moved.length === 3, moved.map(couplingLine).join("; "));
}

// A ratchet holds its wheel against a part that stays. From a root beyond the frame the frame turns, so nothing says it.
{
  const held: Assembly = { ...bare, couplings: [{ driver: "a", driven: "frame", ratio: 1, kind: "ratchet", names: ["A", "FRAME"], on: ["hinge", "fixed"], free: 1 }, assembly.couplings![1]!] };
  const away = fromRoot(held, "b");
  check("a ratchet on a part that no longer stays is given back by name", away.dropped.length === 1 && couplingLine(away.dropped[0]!).startsWith("A turns forward only") && away.assembly.couplings?.length === 1, away.dropped.map(couplingLine).join("; "));
  const near = fromRoot(held, "shelf");
  check("a part seated on the frame stays for it", near.dropped.length === 0 && near.assembly.couplings![0]!.driven === "shelf", JSON.stringify(near.assembly.couplings));
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("re-root couplings: same motion from eight roots, file, round trip, words and what is dropped ok");
