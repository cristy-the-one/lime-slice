import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import needleFrequencies from "../crates/lime-model-occt/tests/fixtures/needle-frequencies.json" with { type: "json" };
import kernelLayouts from "../crates/lime-model-occt/tests/fixtures/bearing-layouts.json" with { type: "json" };
import {
  NEEDLE_BEARING_TABLE,
  needleLayout,
  needleRow,
  defaultBearingSeatFit,
  ALL_BEARING_ROWS,
  BEARING_DESIGNATIONS,
  BEARING_TABLE,
  ROLLER_BEARING_TABLE,
  ROLLER_FORMS,
  bearingAxialLine,
  bearingComponentMeshes,
  bearingFrequencies,
  bearingGhostMesh,
  bearingKinematics,
  bearingPitchDiameter,
  bearingRow,
  cageLayout,
  derivedBallDiameter,
  innerLandRadius,
  resolveBearing,
  ringLayout,
  rollerCageLayout,
  rollerLayout,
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
  assert.ok("reason" in printVar && printVar.reason.includes("Give a clearance: the fit coupon sets the print default (milestone 6)."));

  const clearRef = resolveBearing({ nominal: "608", clearance: 0.2 });
  assert.ok("reason" in clearRef && clearRef.reason.includes("zero radial clearance"));

  const tooMany = resolveBearing({ nominal: "608", elementCount: 20 });
  assert.ok("reason" in tooMany && tooMany.reason.includes("At most"));

  const bigBall = resolveBearing({ nominal: "608", elementDiameter: 6.8 });
  assert.ok("reason" in bigBall && bigBall.reason.includes("ring wall"));

  // R1: rollers are built now; 608 is not a roller size.
  const rollerRef = resolveBearing({ nominal: "608", rolling: "roller" });
  assert.ok("reason" in rollerRef && rollerRef.reason.startsWith('Unknown roller bearing size "608".'));

  const needleRef = resolveBearing({ nominal: "608", rolling: "needle" });
  assert.ok("reason" in needleRef && needleRef.reason === 'Unknown needle bearing size "608". Pick HK0810, NA4900, RNA4900 or custom.');

  const ballOk = resolveBearing({ nominal: "608", rolling: "ball" });
  assert.ok(!("reason" in ballOk) && ballOk.rolling === "ball");
}

// 5. TypeScript ghost mesher: measure innerRace and outerRace ALONE (no balls!) for groove contact,
//    and compare TS ringLayout directly against the kernel-verified layout fixture within 1e-9.
/** A ball row of the kernel's layout fixture (the roller rows are checked in section 9). */
type BallFixture = {
  name: string; rInBot: number; rOutBot: number; rInSh: number; rOutSh: number; dzIn: number; dzOut: number; chamfer: number;
  cageRIn: number; cageROut: number; cageZLo: number; cageZHi: number; cagePocketR: number;
};
const ballFixtures = kernelLayouts.filter((row) => (row as { rolling?: string }).rolling !== "roller" && (row as { rolling?: string }).rolling !== "needle") as unknown as BallFixture[];
assert.equal(ballFixtures.length, 3);
for (const fx of ballFixtures) {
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

// 9. R1 (§13 B10–B13): cylindrical roller bearings, NU/NJ/NUP/N 202–204.
{
  assert.equal(ROLLER_BEARING_TABLE.length, 3, "202, 203, 204");
  assert.equal(ALL_BEARING_ROWS.length, 38, "25 ball rows + 3 roller rows in one shared table");
  assert.ok(BEARING_TABLE.every((row) => row.rolling === "ball"), "every ball row says rolling ball");
  assert.deepEqual(BEARING_DESIGNATIONS, BEARING_TABLE.map((row) => row.name), "the ball card lists ball rows only");
  for (const row of ROLLER_BEARING_TABLE) {
    assert.deepEqual(row.forms, ["nu", "nj", "nup", "n"]);
    assert.ok(row.source.includes("https://"), `${row.name} cites its pages`);
    for (const form of ROLLER_FORMS) {
      const designation = `${form.toUpperCase()}${row.name}`;
      const res = resolveBearing({ rolling: "roller", nominal: designation });
      assert.ok(!("reason" in res), `${designation}: ${"reason" in res ? res.reason : ""}`);
      assert.equal(res.name, designation);
      assert.equal(res.form, form);
      assert.equal(res.elementCount, row.elementCount);
      assert.equal(res.elementDiameter, row.elementDiameter);
      assert.equal(res.elementLength, row.elementLength);
      // "204" with form nj is NJ204.
      const byField = resolveBearing({ rolling: "roller", nominal: row.name, form });
      assert.ok(!("reason" in byField) && byField.name === designation);
    }
    // Derived against sourced (§13 B12), recorded as B3 does for balls.
    const derivedD = 0.25 * (row.outer - row.bore);
    const dm = (row.bore + row.outer) / 2;
    const derivedN = Math.floor((Math.PI * dm * 0.8) / derivedD);
    console.log(`roller ${row.name}: Dw ${row.elementDiameter} vs derived ${derivedD} (${(((derivedD - row.elementDiameter) / row.elementDiameter) * 100).toFixed(1)}%), count ${row.elementCount} vs derived ${derivedN}`);
  }

  // Row text (B13), and the ball row text is unchanged.
  const nu204 = bearingRowText({ partKind: "bearing", rolling: "roller", nominal: "NU204", height: 0 });
  assert.equal(nu204, "NU204 · 20 × 47 × 14 · 12 rollers ⌀7.5 × 7.5 · pitch ⌀34 · cage 0.39× shaft · BPFO 4.68× · BPFI 7.32× · derived");
  assert.equal(bearingRowText({ partKind: "bearing", nominal: "608", height: 0 }), "608 · 8 × 22 × 7 · 7 balls ⌀3.969 · pitch ⌀15 · cage 0.37× shaft · BPFO 2.57× · BPFI 4.43×");
  const custom = bearingRowText({ partKind: "bearing", rolling: "roller", nominal: "custom", bore: 25, diameter: 52, height: 15 });
  assert.ok(custom.startsWith("custom · 25 × 52 × 15 · ") && custom.endsWith(" · derived"), custom);

  // The axial line per form.
  const line = (form: string) => {
    const res = resolveBearing({ rolling: "roller", nominal: "204", form });
    assert.ok(!("reason" in res));
    return bearingAxialLine(res);
  };
  assert.equal(line("nu"), "Floats along the shaft: locate the shaft with a ball bearing or a shoulder.");
  assert.equal(line("n"), "Floats along the shaft: locate the shaft with a ball bearing or a shoulder.");
  assert.equal(line("nj"), "Locates the shaft one way.");
  assert.equal(line("nup"), "Locates the shaft both ways.");
  const b608 = resolveBearing({ nominal: "608" });
  assert.ok(!("reason" in b608) && bearingAxialLine(b608) === null);

  // Refusals: the kernel's sentences.
  const why = (input: Parameters<typeof resolveBearing>[0]) => {
    const res = resolveBearing(input);
    return "reason" in res ? res.reason : "";
  };
  assert.equal(why({ nominal: "608", form: "nu" }), "form is for roller and needle bearings.");
  assert.equal(why({ nominal: "608", elementLength: 3 }), "elementLength is for roller and needle bearings.");
  assert.equal(why({ nominal: "NU204" }), "NU204 is a cylindrical roller bearing: use rolling: roller.");
  assert.equal(why({ rolling: "needle", nominal: "NU204" }), 'Unknown needle bearing size "NU204". Pick HK0810, NA4900, RNA4900 or custom.');
  assert.equal(why({ rolling: "roller", nominal: "NU204", shields: "both" }), "Roller bearings have no shields here.");
  assert.ok(why({ rolling: "roller", nominal: "NU204", variant: "print" }).startsWith("Give a clearance: the fit coupon sets the print default (milestone 6)."));
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementCount: 2 }), "A roller bearing needs at least 3 rollers.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementCount: 13 }), "At most 12 rollers of 7.500 mm fit on a 34.0 mm pitch circle with a cage.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementCount: 15, cage: false }), "At most 14 rollers of 7.500 mm fit on a 34.0 mm pitch circle without a cage.");
  // A typed-over size keeps Dm = (d + D)/2.
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementDiameter: 7.5, elementCount: 14, cage: false }), "At most 13 rollers of 7.500 mm fit on a 33.5 mm pitch circle without a cage.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementDiameter: 6, elementLength: 13 }), "Rollers of 13.000 mm do not fit the 14.0 mm width less its ribs and end play: use at most 12.700 mm.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementDiameter: 4.5, elementLength: 12 }), "A roller longer than 2.5 × its diameter is a needle: use rolling: needle.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", elementDiameter: 13.2 }), "Rollers of 13.200 mm leave less than 0.2 mm of ring wall: use at most 13.100 mm.");
  assert.equal(why({ rolling: "roller", nominal: "NU204", form: "nj" }), "NU204 is form nu; form says nj.");
  assert.equal(partProblem({ partKind: "nut", nominal: "M6", form: "nu", height: 0 }), "Only a roller bearing takes a form.");
  assert.equal(partProblem({ partKind: "nut", nominal: "M6", elementLength: 3, height: 0 }), "Only a roller bearing takes an element length.");

  // partFrom keeps the roller fields.
  const parsed = partFrom({ partKind: "bearing", rolling: "roller", nominal: "NUP204", elementLength: 7 });
  assert.ok(!("reason" in parsed), "reason" in parsed ? parsed.reason : "");
  assert.equal(parsed.fields.rolling, "roller");
  assert.equal(parsed.fields.elementLength, 7);
  assert.equal(partLabel({ partKind: "bearing", rolling: "roller", nominal: "NUP204", height: 0 }), "Bearing NUP204 (20×47×14)");

  // The ghost against the kernel's layout fixture (NU, NJ, NUP and N of 202–204), and measured on its own meshes.
  const rollerFixtures = kernelLayouts.filter((fx) => (fx as { rolling?: string }).rolling === "roller") as unknown as {
    name: string; form: string; pitchDiameter: number; raceIn: number; raceOut: number; ribH: number; zRace: number; chamfer: number; corner: number;
    outerRibs: number; innerRibs: number; washer: boolean; innerLandR: number;
    cageRIn: number; cageROut: number; cageZHalf: number; cageWindowR: number; cageWindowHalfL: number;
  }[];
  assert.equal(rollerFixtures.length, 12);
  for (const fx of rollerFixtures) {
    const b = resolveBearing({ rolling: "roller", nominal: fx.name });
    assert.ok(!("reason" in b));
    const lay = rollerLayout(b);
    const cl = rollerCageLayout(lay);
    const near = (a: number, want: number, label: string) => assert.ok(Math.abs(a - want) < 1e-9, `${fx.name} ${label}: ${a} vs kernel ${want}`);
    near(bearingPitchDiameter(b), fx.pitchDiameter, "pitchDiameter");
    near(bearingKinematics(b).pitchDiameter, fx.pitchDiameter, "kinematics pitchDiameter");
    near(lay.raceIn, fx.raceIn, "raceIn");
    near(lay.raceOut, fx.raceOut, "raceOut");
    near(lay.ribH, fx.ribH, "ribH");
    near(lay.zRace, fx.zRace, "zRace");
    near(lay.chamfer, fx.chamfer, "chamfer");
    near(lay.corner, fx.corner, "corner");
    near(lay.innerLandR, fx.innerLandR, "innerLandR");
    near(innerLandRadius(b), fx.innerLandR, "innerLandRadius");
    near(cl.rIn, fx.cageRIn, "cageRIn");
    near(cl.rOut, fx.cageROut, "cageROut");
    near(cl.zHalf, fx.cageZHalf, "cageZHalf");
    near(cl.windowR, fx.cageWindowR, "cageWindowR");
    near(cl.windowHalfL, fx.cageWindowHalfL, "cageWindowHalfL");
    assert.equal(lay.outerRibs, fx.outerRibs);
    assert.equal(lay.innerRibs, fx.innerRibs);
    assert.equal(lay.washer, fx.washer);

    const comps = bearingComponentMeshes(b, false);
    const radii = (mesh: Float32Array, keep: (r: number, z: number) => boolean) => {
      const out: number[] = [];
      for (let i = 0; i < mesh.length; i += 3) {
        const r = Math.hypot(mesh[i]!, mesh[i + 1]!);
        if (keep(r, mesh[i + 2]!)) out.push(r);
      }
      return out;
    };
    /** Radii of the corners of every triangle that crosses the plane z: they lie on the faces the plane cuts. */
    const crossingRadii = (mesh: Float32Array, z: number) => {
      const out: number[] = [];
      for (let i = 0; i < mesh.length; i += 9) {
        const zs = [mesh[i + 2]!, mesh[i + 5]!, mesh[i + 8]!];
        if (!zs.some((v) => v < z - 1e-6) || !zs.some((v) => v > z + 1e-6)) continue;
        for (let k = 0; k < 9; k += 3) out.push(Math.hypot(mesh[i + k]!, mesh[i + k + 1]!));
      }
      return out;
    };
    const mid = b.width / 2;
    // Rings alone: the raceways where the rollers touch, within 0.01 mm (the chord tolerance) of Dm ∓ Dw.
    const inRace = Math.max(...crossingRadii(comps.innerRace, mid));
    const outRace = Math.min(...crossingRadii(comps.outerRace, mid));
    assert.ok(Math.abs(inRace - fx.raceIn) < 0.01, `${fx.name} ghost inner raceway ${inRace}`);
    assert.ok(Math.abs(outRace - fx.raceOut) < 0.01, `${fx.name} ghost outer raceway ${outRace}`);
    // nu's inner ring has no rib anywhere; the others reach a rib's height.
    const inMax = Math.max(...radii(comps.innerRace, () => true));
    if (fx.innerRibs === 0 && !fx.washer) assert.ok(Math.abs(inMax - fx.raceIn) < 1e-5, `${fx.name} inner ring has a rib`);
    else assert.ok(Math.abs(inMax - (fx.raceIn + fx.ribH)) < 1e-5, `${fx.name} inner ring rib`);
    assert.equal(comps.washer !== null && comps.washer !== undefined, fx.washer, `${fx.name} washer mesh`);
    assert.ok(comps.cage !== null && comps.cage.length % 9 === 0);
    // The roller mesh spans Dw across and Lw along.
    let rMax = 0, zLo = Infinity, zHi = -Infinity;
    for (let i = 0; i < comps.ball.length; i += 3) {
      rMax = Math.max(rMax, Math.hypot(comps.ball[i]!, comps.ball[i + 1]!));
      zLo = Math.min(zLo, comps.ball[i + 2]!);
      zHi = Math.max(zHi, comps.ball[i + 2]!);
    }
    assert.ok(Math.abs(rMax - b.elementDiameter / 2) < 1e-5 && Math.abs(zHi - zLo - b.elementLength!) < 1e-5, `${fx.name} roller mesh`);
    // The whole ghost: D × D × W.
    const mesh = bearingGhostMesh(b, false);
    let minZ = Infinity, maxZ = -Infinity, maxR = 0;
    for (let i = 0; i < mesh.length; i += 3) {
      minZ = Math.min(minZ, mesh[i + 2]!);
      maxZ = Math.max(maxZ, mesh[i + 2]!);
      maxR = Math.max(maxR, Math.hypot(mesh[i]!, mesh[i + 1]!));
    }
    assert.ok(Math.abs(minZ) < 1e-5 && Math.abs(maxZ - b.width) < 1e-5, `${fx.name} ghost Z bounds`);
    assert.ok(Math.abs(maxR - b.outer / 2) < 1e-4, `${fx.name} ghost outer radius ${maxR}`);
    const noCage = bearingGhostMesh({ ...b, cage: false }, true);
    assert.ok(bearingGhostMesh(b, true).length > noCage.length, `${fx.name} cage adds triangles`);
  }

  // The catalogue, measured on the ghost: for 202, 203 and 204 the outer raceway is the printed E (Schaeffler medias),
  // and the cage and pass orders are Bearinx's basic frequency factors FTFF_i, BPFFO and BPFFI (§12).
  const printed: [string, number, number, number, number][] = [
    ["202", 30.3, 0.3891, 4.2802, 6.7198],
    ["203", 35.1, 0.3864, 4.25, 6.75],
    ["204", 41.5, 0.3897, 4.6765, 7.3235],
  ];
  const crossing = (mesh: Float32Array, z: number) => {
    const out: number[] = [];
    for (let i = 0; i < mesh.length; i += 9) {
      const zs = [mesh[i + 2]!, mesh[i + 5]!, mesh[i + 8]!];
      if (!zs.some((v) => v < z - 1e-6) || !zs.some((v) => v > z + 1e-6)) continue;
      for (let k = 0; k < 9; k += 3) out.push(Math.hypot(mesh[i + k]!, mesh[i + k + 1]!));
    }
    return out;
  };
  for (const [size, e, ftf, bpfo, bpfi] of printed) {
    const b = resolveBearing({ rolling: "roller", nominal: `NU${size}` });
    assert.ok(!("reason" in b));
    const comps = bearingComponentMeshes(b, false);
    const outRace = Math.min(...crossing(comps.outerRace, b.width / 2));
    const inRace = Math.max(...crossing(comps.innerRace, b.width / 2));
    assert.ok(Math.abs(2 * outRace - e) < 0.01, `NU${size} ghost outer raceway ${2 * outRace} vs printed E ${e}`);
    // Measured: the rollers touch both raceways, so Dw is their gap and Dm their sum.
    const gamma = (outRace - inRace) / (outRace + inRace);
    const n = b.elementCount;
    assert.ok(Math.abs((1 - gamma) / 2 - ftf) < 0.002, `NU${size} measured FTF ${(1 - gamma) / 2} vs ${ftf}`);
    assert.ok(Math.abs((n * (1 - gamma)) / 2 - bpfo) < 0.002, `NU${size} measured BPFO vs ${bpfo}`);
    assert.ok(Math.abs((n * (1 + gamma)) / 2 - bpfi) < 0.002, `NU${size} measured BPFI vs ${bpfi}`);
    // The kinematics the row text and Pose read.
    const kin = bearingKinematics(b);
    assert.ok(Math.abs(kin.pitchDiameter + b.elementDiameter - e) < 1e-9, `NU${size} Dm = E − Dw`);
    assert.ok(Math.abs(kin.ftfOrder - ftf) < 0.002, `NU${size} FTF ${kin.ftfOrder} vs Bearinx ${ftf}`);
    assert.ok(Math.abs(kin.bpfoOrder - bpfo) < 0.002, `NU${size} BPFO ${kin.bpfoOrder} vs Bearinx ${bpfo}`);
    assert.ok(Math.abs(kin.bpfiOrder - bpfi) < 0.002, `NU${size} BPFI ${kin.bpfiOrder} vs Bearinx ${bpfi}`);
    console.log(`NU${size}: E ${(2 * outRace).toFixed(4)} (printed ${e}), Dm ${kin.pitchDiameter}, FTF ${kin.ftfOrder.toFixed(4)} (${ftf}), BPFO ${kin.bpfoOrder.toFixed(4)} (${bpfo}), BPFI ${kin.bpfiOrder.toFixed(4)} (${bpfi})`);
  }
  // Custom and typed-over sizes keep Dm = (d + D)/2.
  for (const input of [{ nominal: "custom" }, { nominal: "NU204", bore: 20 }, { nominal: "NU204", elementDiameter: 7.5 }]) {
    const b = resolveBearing({ rolling: "roller", ...input });
    assert.ok(!("reason" in b));
    assert.equal(bearingKinematics(b).pitchDiameter, (b.bore + b.outer) / 2, JSON.stringify(input));
  }

  // The part's box and label.
  const part = resolvedPart({ partKind: "bearing", rolling: "roller", nominal: "N204", height: 0 });
  assert.ok(part !== null);
  assert.deepEqual(part.min, [-23.5, -23.5, 0]);
  assert.deepEqual(part.max, [23.5, 23.5, 14]);
}



// R2: all forms resolve, share the kernel fixture, and measure correctly on ghost meshes.
{
  for (const form of ["hk", "na", "rna"]) {
    const p = resolveBearing({ rolling: "needle", form });
    assert.ok(!("reason" in p), JSON.stringify(p));
    assert.equal(p.form, form);
  }
  assert.equal(NEEDLE_BEARING_TABLE.length, 10);
  assert.equal(needleFrequencies.length, 12);
  for (const reading of needleFrequencies) {
    const p = resolveBearing({ rolling: "needle", nominal: reading.nominal });
    assert.ok(!("reason" in p), JSON.stringify(p));
    const kin = bearingKinematics(p);
    assert.equal(p.elementDiameter, reading.usedDiameter);
    assert.equal(p.elementCount, reading.bpfo + reading.bpfi);
    assert.ok(Math.abs(kin.ftfOrder-reading.ftf)<0.002, `${reading.nominal} FTF`);
    assert.ok(Math.abs(kin.bpfoOrder-reading.bpfo)<0.002, `${reading.nominal} BPFO`);
    assert.ok(Math.abs(kin.bpfiOrder-reading.bpfi)<0.002, `${reading.nominal} BPFI`);
    assert.ok(!p.derived!.includes("elementDiameter") && !p.derived!.includes("elementCount"));
    console.log(`needle ${reading.nominal}: FTF ${kin.ftfOrder.toFixed(6)}, BPFO ${kin.bpfoOrder.toFixed(6)}, BPFI ${kin.bpfiOrder.toFixed(6)}, Dw ${reading.unsnappedDiameter.toFixed(9)} -> ${p.elementDiameter}, snapped ${reading.snapped}`);
  }
  assert.equal(needleRow("RNA4900"), needleRow("NA4900"));
  for (const row of NEEDLE_BEARING_TABLE) {
    for (const form of row.forms!) {
      const nominal = form === "rna" ? row.name.replace("NA", "RNA") : row.name;
      const p = resolveBearing({ rolling: "needle", nominal });
      assert.ok(!("reason" in p), JSON.stringify(p));
      assert.equal(p.form, form);
      assert.equal(p.bore, form === "rna" ? row.racewayDiameter : row.bore);
      assert.equal(defaultBearingSeatFit(p), form === "hk" ? "press" : "sliding");
      assert.ok(bearingAxialLine(p)?.startsWith("Floats along the shaft"));
      assert.ok(p.derived!.length > 0);
      if (row.frequencies) {
        const k = bearingKinematics(p);
        assert.ok(Math.abs(k.ftfOrder - row.frequencies.ftf) < 0.002);
        assert.ok(Math.abs(k.bpfoOrder - row.frequencies.bpfo) < 0.002);
        assert.ok(Math.abs(k.bpfiOrder - row.frequencies.bpfi) < 0.002);
      }
      const full = resolveBearing({ rolling: "needle", nominal, cage: false });
      assert.ok(!("reason" in full));
      assert.ok(full.elementCount <= Math.floor(Math.PI * bearingPitchDiameter(full) / (full.elementDiameter + 0.02)));
      assert.ok(bearingPitchDiameter(full) * Math.sin(Math.PI / full.elementCount) >= full.elementDiameter + 0.02 - 1e-9);
    }
  }
  const cases = JSON.parse(fs.readFileSync(new URL("../crates/lime-model-occt/tests/fixtures/needle-refusals.json", import.meta.url), "utf8"));
  for (const c of cases) assert.deepEqual(resolveBearing(c.input), { reason: c.reason }, JSON.stringify(c.input));
  const fixtures = kernelLayouts.filter(fx => (fx as { rolling?: string }).rolling === "needle");
  assert.equal(fixtures.length, 3);
  for (const fx of fixtures) {
    const p = resolveBearing({ rolling: "needle", nominal: fx.name });
    assert.ok(!("reason" in p));
    const l = needleLayout(p), c = rollerCageLayout(l);
    const near = (a: number, b: number) => assert.ok(Math.abs(a-b) < 1e-9, `${fx.name}: ${a} vs ${b}`);
    for (const [key, val] of Object.entries({ raceIn:l.raceIn, raceOut:l.raceOut, ribH:l.ribH, zRace:l.zRace, chamfer:l.chamfer, corner:l.corner, innerLandR:l.innerLandR,
      cageRIn:c.rIn, cageROut:c.rOut, cageZHalf:c.zHalf, cageWindowR:c.windowR, cageWindowHalfL:c.windowHalfL })) near(val, (fx as unknown as Record<string,number>)[key]!);
    near(innerLandRadius(p), l.raceIn);
    const mesh = bearingComponentMeshes(p);
    assert.equal(mesh.innerRace.length > 0, p.form === "na");
    const crossing = (m: Float32Array, z: number) => {
      const radii: number[]=[];
      for(let i=0;i<m.length;i+=9) {
        const zs=[m[i+2]!,m[i+5]!,m[i+8]!];
        if(zs.some(v=>v<z-1e-6) && zs.some(v=>v>z+1e-6)) for(let j=0;j<9;j+=3) radii.push(Math.hypot(m[i+j]!,m[i+j+1]!));
      }
      return radii;
    };
    assert.ok(Math.abs(Math.min(...crossing(mesh.outerRace,p.width/2))-l.raceOut)<0.01);
    if(p.form==="na") assert.ok(Math.abs(Math.max(...crossing(mesh.innerRace,p.width/2))-l.raceIn)<0.01);
    let radius=0,zmin=Infinity,zmax=-Infinity;
    for(let i=0;i<mesh.ball.length;i+=3) {radius=Math.max(radius,Math.hypot(mesh.ball[i]!,mesh.ball[i+1]!));zmin=Math.min(zmin,mesh.ball[i+2]!);zmax=Math.max(zmax,mesh.ball[i+2]!);}
    assert.ok(Math.abs(radius-p.elementDiameter/2)<1e-5 && Math.abs(zmax-zmin-p.elementLength!)<1e-5);
    const ghost=bearingGhostMesh(p); let lo=Infinity,hi=-Infinity,maxR=0;
    for(let i=0;i<ghost.length;i+=3) {lo=Math.min(lo,ghost[i+2]!);hi=Math.max(hi,ghost[i+2]!);maxR=Math.max(maxR,Math.hypot(ghost[i]!,ghost[i+1]!));}
    assert.ok(Math.abs(lo)<1e-5 && Math.abs(hi-p.width)<1e-5 && Math.abs(maxR-p.outer/2)<1e-5);
    console.log(`needle ${fx.name}: ghost matches kernel fixture; box ${p.outer} x ${p.outer} x ${p.width}; pitch ${bearingPitchDiameter(p)}; through bore ${Math.min(2*innerLandRadius(p)+1,p.outer-1)}; default ${defaultBearingSeatFit(p)}`);
  }
  assert.equal(bearingRowText({ partKind:"bearing", rolling:"needle", nominal:"HK0810", height:0 }), "HK0810 · 8 × 12 × 10 · 12 needles ⌀1.5 × 8.8 · runs on a ⌀8 shaft · pitch ⌀9.5 · cage 0.42× shaft · BPFO 5.05× · BPFI 6.95× · derived");
}

// The calibrated B12 coefficient reproduces the original three sourced HK counts for custom sizes.
for (const [bore, diameter, expected] of [[8,12,12],[10,14,15],[12,16,18]]) {
  const p = resolveBearing({ rolling: "needle", nominal: "custom", bore, diameter, width: 10 });
  assert.ok(!("reason" in p), JSON.stringify(p));
  assert.equal(p.elementDiameter, 1.5);
  assert.equal(p.elementCount, expected);
}

// A small custom shaft needs the chord limit as well as B11's circumference bound.
{
  const full = resolveBearing({ rolling: "needle", nominal: "custom", bore: 1, diameter: 8, width: 10, cage: false });
  assert.ok(!("reason" in full), JSON.stringify(full));
  assert.equal(full.elementCount, 3);
  assert.ok(bearingPitchDiameter(full) * Math.sin(Math.PI / full.elementCount) >= full.elementDiameter + 0.02);
}

console.log("model-bearing.test.ts: all assertions passed");
