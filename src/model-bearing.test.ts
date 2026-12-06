import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import kernelLayouts from "../crates/lime-model-occt/tests/fixtures/bearing-layouts.json" with { type: "json" };
import {
  BEARING_TABLE,
  bearingComponentMeshes,
  bearingFrequencies,
  bearingGhostMesh,
  bearingKinematics,
  bearingRow,
  cageLayout,
  derivedBallDiameter,
  resolveBearing,
  ringLayout,
} from "./model-bearing.ts";
import { bearingRowText, fitClearance, holeDiameter, ISO_286_CLEARANCE, partFrom, partLabel, partProblem, resolvedPart } from "./model-part.ts";

// 1. Shared table (`crates/lime-model-occt/data/bearings.json`): all 25 rows resolve cleanly with sources.
assert.equal(BEARING_TABLE.length, 25, "20 horology rows + 6000, 6001, 6200, 6201, 6202");
let maxDerivedErr = 0;
for (const row of BEARING_TABLE) {
  assert.ok(row.source.length > 0, `${row.name} must name its catalogue source`);
  const openRes = resolveBearing({ nominal: row.name, shields: "none" });
  assert.ok(!("reason" in openRes), `${row.name} open should resolve: ${"reason" in openRes ? openRes.reason : ""}`);
  assert.equal(openRes.width, row.openWidth ?? row.width, `${row.name} open width`);

  const zzRes = resolveBearing({ nominal: row.name, shields: "both" });
  assert.ok(!("reason" in zzRes), `${row.name} ZZ should resolve`);
  assert.equal(zzRes.width, row.width, `${row.name} shielded ZZ width`);

  const kin = bearingKinematics(openRes);
  assert.ok(kin.gamma > 0 && kin.gamma < 1, `${row.name} gamma in (0, 1)`);
  assert.ok(Math.abs(kin.cageRatioInner + kin.cageRatioOuter - 1) < 1e-12);
  assert.ok(Math.abs(kin.bpfoOrder + kin.bpfiOrder - row.elementCount) < 1e-12);

  // Track derived ball size error vs catalogue (§2 B3)
  const derived = derivedBallDiameter(row.bore, row.outer);
  maxDerivedErr = Math.max(maxDerivedErr, Math.abs(derived - row.elementDiameter) / row.elementDiameter);
}
console.log(`derived ball diameter max relative error across 25 sourced rows: ${(maxDerivedErr * 100).toFixed(1)}%`);

// 2. 608 exact kinematics & orders (§2 B4).
{
  const b608 = resolveBearing({ nominal: "608" });
  assert.ok(!("reason" in b608));
  const kin = bearingKinematics(b608);
  assert.equal(kin.pitchDiameter, 15);
  assert.equal(kin.pitchRadius, 7.5);
  const g = 3.969 / 15;
  assert.ok(Math.abs(kin.gamma - g) < 1e-12);
  assert.ok(Math.abs(kin.ftfOrder - (1 - g) / 2) < 1e-12);
  assert.ok(Math.abs(kin.bpfoOrder - 3.5 * (1 - g)) < 1e-12);
  assert.ok(Math.abs(kin.bpfiOrder - 3.5 * (1 + g)) < 1e-12);
  assert.ok(Math.abs(kin.bsfOrder - (15 / (2 * 3.969)) * (1 - g * g)) < 1e-12);

  // Verify exact zero-slip rolling at arbitrary inner & outer angular speeds
  for (const [wi, wo] of [[10, 0], [0, 10], [15, -7]]) {
    const f = bearingFrequencies(b608, kin, wi, wo);
    const wBallWorld = f.cageOmega + f.ballSpinOmega;
    const vInRace = wi * (kin.pitchRadius - kin.ballRadius);
    const vInBall = f.cageOmega * kin.pitchRadius - wBallWorld * kin.ballRadius;
    const vOutRace = wo * (kin.pitchRadius + kin.ballRadius);
    const vOutBall = f.cageOmega * kin.pitchRadius + wBallWorld * kin.ballRadius;
    assert.ok(Math.abs(vInBall - vInRace) < 1e-12, "zero slip at inner groove");
    assert.ok(Math.abs(vOutBall - vOutRace) < 1e-12, "zero slip at outer groove");
  }

  // Row text format matches §2 B4
  const text = bearingRowText({ partKind: "bearing", nominal: "608", height: 0 });
  assert.ok(text.includes("608 · 8 × 22 × 7 · 7 balls ⌀3.969 · pitch ⌀15 · cage 0.37× shaft · BPFO 2.57× · BPFI 4.43×"), text);
}

// 3. Open width vs shielded width (D2: 683 is 2 mm open, 3 mm shielded).
{
  assert.equal(bearingRow("mr104")?.name, "MR104");
  const open683 = resolveBearing({ nominal: "683", shields: "none" });
  const zz683 = resolveBearing({ nominal: "683", shields: "both" });
  assert.ok(!("reason" in open683) && !("reason" in zz683));
  assert.equal(open683.width, 2);
  assert.equal(zz683.width, 3);
}

// 4. Refusals match kernel sentences (§2 B3).
{
  const unknown = resolveBearing({ nominal: "9999" });
  assert.ok("reason" in unknown && unknown.reason.includes("Unknown bearing size"));

  const printVar = resolveBearing({ nominal: "608", variant: "print" });
  assert.ok("reason" in printVar && printVar.reason.includes("Print-in-place bearings are not available yet"));

  const clearRef = resolveBearing({ nominal: "608", clearance: 0.2 });
  assert.ok("reason" in clearRef && clearRef.reason.includes("zero radial clearance"));

  const tooMany = resolveBearing({ nominal: "608", elementCount: 20 });
  assert.ok("reason" in tooMany && tooMany.reason.includes("At most"));

  const bigBall = resolveBearing({ nominal: "608", elementDiameter: 6.8 });
  assert.ok("reason" in bigBall && bigBall.reason.includes("ring wall"));

  const rollerRef = resolveBearing({ nominal: "608", rolling: "roller" });
  assert.ok("reason" in rollerRef && rollerRef.reason === "Roller and needle bearings are not built yet.");

  const needleRef = resolveBearing({ nominal: "608", rolling: "needle" });
  assert.ok("reason" in needleRef && needleRef.reason === "Roller and needle bearings are not built yet.");

  const ballOk = resolveBearing({ nominal: "608", rolling: "ball" });
  assert.ok(!("reason" in ballOk) && ballOk.rolling === "ball");
}

// 5. TypeScript ghost mesher: measure innerRace and outerRace ALONE (no balls!) for groove contact,
//    and compare TS ringLayout directly against the kernel-verified layout fixture within 1e-9.
for (const fx of kernelLayouts) {
  const b = resolveBearing({ nominal: fx.name, shields: "none" });
  assert.ok(!("reason" in b));
  const lay = ringLayout(b);
  assert.ok(Math.abs(lay.rInBot - fx.rInBot) < 1e-9, `${fx.name} rInBot vs kernel`);
  assert.ok(Math.abs(lay.rOutBot - fx.rOutBot) < 1e-9, `${fx.name} rOutBot vs kernel`);
  assert.ok(Math.abs(lay.rInSh - fx.rInSh) < 1e-9, `${fx.name} rInSh vs kernel`);
  assert.ok(Math.abs(lay.rOutSh - fx.rOutSh) < 1e-9, `${fx.name} rOutSh vs kernel`);
  assert.ok(Math.abs(lay.dzIn - fx.dzIn) < 1e-9, `${fx.name} dzIn vs kernel`);
  assert.ok(Math.abs(lay.dzOut - fx.dzOut) < 1e-9, `${fx.name} dzOut vs kernel`);
  assert.ok(Math.abs(lay.chamfer - fx.chamfer) < 1e-9, `${fx.name} chamfer vs kernel`);

  const cl = cageLayout(b, lay);
  assert.ok(cl !== null, `${fx.name} cageLayout`);
  assert.ok(Math.abs(cl.rIn - fx.cageRIn) < 1e-9, `${fx.name} cageRIn vs kernel`);
  assert.ok(Math.abs(cl.rOut - fx.cageROut) < 1e-9, `${fx.name} cageROut vs kernel`);
  assert.ok(Math.abs(cl.zLo - fx.cageZLo) < 1e-9, `${fx.name} cageZLo vs kernel`);
  assert.ok(Math.abs(cl.zHi - fx.cageZHi) < 1e-9, `${fx.name} cageZHi vs kernel`);
  assert.ok(Math.abs(cl.pocketR - fx.cagePocketR) < 1e-9, `${fx.name} cagePocketR vs kernel`);

  const kin = bearingKinematics(b);
  const comps = bearingComponentMeshes(b, false);
  assert.ok(comps.innerRace.length > 0 && comps.innerRace.length % 9 === 0);
  assert.ok(comps.outerRace.length > 0 && comps.outerRace.length % 9 === 0);
  assert.ok(comps.ball.length > 0 && comps.ball.length % 9 === 0);
  assert.ok(comps.cage !== null && comps.cage.length > 0 && comps.cage.length % 9 === 0, `${fx.name} crown cage mesh present`);
  assert.equal(comps.shields, null);

  // Toggling cage off removes the crown cage triangles from the ghost mesh.
  const noCageMesh = bearingGhostMesh({ ...b, cage: false }, true);
  const withCageMesh = bearingGhostMesh({ ...b, cage: true }, true);
  assert.ok(withCageMesh.length > noCageMesh.length, `${fx.name} cage adds triangles to ghost`);

  // Inner race ALONE: groove bottom at z ≈ W/2 must sit at Rm - rb within 0.01 mm
  let inGrooveR = -Infinity;
  for (let i = 0; i < comps.innerRace.length; i += 3) {
    const x = comps.innerRace[i]!, y = comps.innerRace[i + 1]!, z = comps.innerRace[i + 2]!;
    const r = Math.hypot(x, y);
    if (Math.abs(z - b.width / 2) < 0.05 && r > b.bore / 2 + 0.05) {
      if (r > inGrooveR) inGrooveR = r;
    }
  }
  assert.ok(Math.abs(inGrooveR - kin.innerGrooveBotR) < 0.01, `${fx.name} innerRace groove ${inGrooveR} != ${kin.innerGrooveBotR}`);

  // Outer race ALONE: groove bottom at z ≈ W/2 must sit at Rm + rb within 0.01 mm
  let outGrooveR = Infinity;
  for (let i = 0; i < comps.outerRace.length; i += 3) {
    const x = comps.outerRace[i]!, y = comps.outerRace[i + 1]!, z = comps.outerRace[i + 2]!;
    const r = Math.hypot(x, y);
    if (Math.abs(z - b.width / 2) < 0.05 && r < b.outer / 2 - 0.05) {
      if (r < outGrooveR) outGrooveR = r;
    }
  }
  assert.ok(Math.abs(outGrooveR - kin.outerGrooveBotR) < 0.01, `${fx.name} outerRace groove ${outGrooveR} != ${kin.outerGrooveBotR}`);

  // Combined ghost envelope bounds
  const mesh = bearingGhostMesh(b, false);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.length; i += 3) {
    const x = mesh[i]!, y = mesh[i + 1]!, z = mesh[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const halfD = b.outer / 2;
  assert.ok(Math.abs(minX - (-halfD)) < 0.03 && Math.abs(maxX - halfD) < 0.03, `${fx.name} X bounds`);
  assert.ok(Math.abs(minY - (-halfD)) < 0.03 && Math.abs(maxY - halfD) < 0.03, `${fx.name} Y bounds`);
  assert.ok(Math.abs(minZ - 0) < 1e-5 && Math.abs(maxZ - b.width) < 1e-5, `${fx.name} Z bounds`);
}

// 6. Native Part integration (`src/model-part.ts`).
{
  assert.equal(partProblem({ partKind: "bearing", nominal: "608", height: 0 }), null);
  assert.ok(partProblem({ partKind: "nut", elementCount: 7, height: 0 })?.includes("ball bearing"));
  const resolved = resolvedPart({ partKind: "bearing", nominal: "608", height: 0 });
  assert.ok(resolved !== null);
  assert.deepEqual(resolved.min, [-11, -11, 0]);
  assert.deepEqual(resolved.max, [11, 11, 7]);
  assert.equal(partLabel({ partKind: "bearing", nominal: "608", height: 0 }), "Bearing 608 (8×22×7)");

  const parsed = partFrom({ partKind: "bearing", nominal: "683", shields: "both", cage: false, phase: 15 });
  assert.ok(!("reason" in parsed));
  assert.equal(parsed.fields.partKind, "bearing");
  assert.equal(parsed.fields.shields, "both");
  assert.equal(parsed.fields.cage, false);
  assert.equal(parsed.fields.phase, 15);
}

// 7. M2: Card ↔ resolveBearing round trip (every table row, custom override, seat & allowance).
{
  for (const row of BEARING_TABLE) {
    for (const shields of ["none", "both"] as const) {
      const parsed = partFrom({ partKind: "bearing", nominal: row.name, shields, cage: true });
      assert.ok(!("reason" in parsed), `${row.name} (${shields}) partFrom failed`);
      const resolved = resolveBearing({
        nominal: parsed.fields.nominal,
        bore: parsed.fields.bore,
        diameter: parsed.fields.diameter,
        width: parsed.height > 0 ? parsed.height : undefined,
        shields: parsed.fields.shields,
        cage: parsed.fields.cage,
        elementCount: parsed.fields.elementCount,
        elementDiameter: parsed.fields.elementDiameter,
      });
      assert.ok(!("reason" in resolved), `${row.name} (${shields}) resolveBearing failed`);
      assert.equal(resolved.name, row.name);
      assert.equal(resolved.bore, row.bore);
      assert.equal(resolved.outer, row.outer);
      assert.equal(resolved.width, shields === "both" ? row.width : (row.openWidth ?? row.width));
      assert.equal(resolved.elementCount, row.elementCount);
      assert.equal(resolved.elementDiameter, row.elementDiameter);
    }
  }

  // Typing over a row value turns the row text's name to "custom" and marks it derived.
  const customText = bearingRowText({ partKind: "bearing", nominal: "608", diameter: 24, height: 0 });
  assert.ok(customText.startsWith("custom · "), `expected custom prefix, got: ${customText}`);
  assert.ok(customText.endsWith(" · derived"), `expected derived suffix, got: ${customText}`);

  // Allowance is refused on a plain bearing, allowed with seat.
  assert.ok(partProblem({ partKind: "bearing", nominal: "608", allowance: 0.1, height: 0 })?.includes("no allowance"));
  assert.equal(partProblem({ partKind: "bearing", nominal: "608", seat: "sliding", allowance: 0.1, height: 0 }), null);
  assert.equal(partProblem({ partKind: "bearing", nominal: "6202", seat: "sliding", allowance: 0.1, height: 0 }), null);
  assert.ok(partProblem({ partKind: "bearing", nominal: "custom", bore: 20, diameter: 52, height: 12, seat: "sliding" })?.includes("50 mm"));
  assert.ok(partProblem({ partKind: "nut", nominal: "M6", seat: "sliding", height: 0 })?.includes("Only a ball bearing"));

  const seatParsed = partFrom({ partKind: "bearing", nominal: "608", seat: "sliding", allowance: 0.1 });
  assert.ok(!("reason" in seatParsed));
  assert.equal(seatParsed.fields.seat, "sliding");
  assert.equal(seatParsed.fields.allowance, 0.1);
  assert.equal(partLabel({ partKind: "bearing", nominal: "608", seat: "sliding", allowance: 0.1, height: 0 }), "Bearing 608 seat (sliding)");
}

// 8. M2: TS ISO 286 fit clearance table agrees exactly with Rust `crates/lime-recipe/src/lib.rs`.
{
  const rustSrc = fs.readFileSync(path.resolve("crates/lime-recipe/src/lib.rs"), "utf8");
  const extract = (variant: string): number[] => {
    const m = rustSrc.match(new RegExp(`Fit::${variant}\\s*=>\\s*\\[([^\\]]+)\\]`));
    assert.ok(m, `Could not find Fit::${variant} table in crates/lime-recipe/src/lib.rs`);
    return m[1]!.split(",").map((s) => Number(s.trim()));
  };
  assert.deepEqual([...ISO_286_CLEARANCE.running], extract("Running"), "Running ISO 286 table matches Rust");
  assert.deepEqual([...ISO_286_CLEARANCE.sliding], extract("Sliding"), "Sliding ISO 286 table matches Rust");
  assert.deepEqual([...ISO_286_CLEARANCE.press], extract("Press"), "Press ISO 286 table matches Rust");

  // Spot-check 608 (OD 22 -> 18–30 mm row) and 6202 (OD 35 -> 30–50 mm row) and >50 mm out-of-range.
  assert.equal(fitClearance(22, "sliding"), 0.017);
  assert.equal(fitClearance(35, "running"), 0.142);
  assert.equal(fitClearance(35, "sliding"), 0.0205);
  assert.equal(fitClearance(35, "press"), -0.0215);
  assert.ok(Math.abs((holeDiameter(22, "sliding", 0.1) ?? 0) - 22.117) < 1e-12);
  assert.ok(Math.abs((holeDiameter(35, "sliding", 0.1) ?? 0) - 35.1205) < 1e-12);
  assert.equal(fitClearance(51, "sliding"), null);
}

console.log("model-bearing.test.ts: all assertions passed");
