# Plan: ball bearings that turn

Status: approved 2026-12-06, D1–D6 as recommended (section 11). Written 2026-12-06 against `main` at `537a621a` (app 7.10.2). This is the spec an implementation
follows. It answers the six questions in `CLAUDE.md` ("Where a feature goes").

It is written for an ambitious implementer. Go big: real raceways, instanced balls, a bearing you can spin with your
mouse and watch the cage lag behind the shaft, a coast-down you can feel, a bearing that prints in place. The limits
in this plan are not about doing less. They say where each piece plugs into the app, so the boldness lands in one
coherent product and not in a second app inside the first. Section 9 lists what the first attempt
(`feat/ball-bearings`, cd03b757) got right, and the traps it fell into. Read it before writing code.

## Why

A bearing is the most common bought part in a printed mechanism (608s in spool holders, MR-series in clocks and
gearboxes), and the app cannot show one. Today a person models the envelope as a tube, cuts a counterbore for it by
hand, and puts a plain hinge where the bearing is. Nothing turns inside it, nothing says what it costs in friction,
and nothing helps print a seat that fits.

What a person should get:

- **Model:** New solid → Part → **Ball bearing**: pick 608 and get a real deep-groove bearing (rings, raceways,
  balls) that edits later and cuts its own seat as a boolean tool.
- **Pose:** seat it on a shaft. When the shaft turns (a Turn drag, an animation, a motion run, a gear train), the
  balls roll and the cage orbits at the true epicyclic ratio. Spin a mechanism and see every bearing in it work.
- **Motion:** a hinge carried by bearings coasts like it is on bearings, not on a plain pin.
- **Print:** the reference bearing is not printed by default. A print-in-place variant with captured balls is its
  own kind, sized from a fit coupon.

## 1. What exists today (read on `537a621a`)

| Area | What the code does | Where |
|---|---|---|
| Mechanical parts | One primitive, `part`, with a `partKind`, built in Rust from tables in the kernel. 13 kinds; the spring is the newest. | `crates/lime-model-occt/src/tree/part.rs`, `ops.rs` (`Solid`), `src/model-part.ts`, `docs/plan-mech-parts.md` |
| Bearing sizes | `horology::bearing(name)` returns bore, outer diameter and width for 20 small bearings (608, 623–626, 683–685, 693–695, MR63, MR74, MR83–MR85, MR95, MR104, MR105, MR115). The widths are the shielded (ZZ) widths: 683 is 3 mm, its open width is 2 mm. No ball counts, no ball sizes. | `crates/lime-recipe/src/lib.rs` (`horology`) |
| Fits | `horology::hole`, `shaft`, `fit_clearance`: ISO 286 running, sliding and press clearances to 30 mm, plus a printer allowance. | same |
| MCP part schema | `partKind` is an enum of the 13 kinds; every field a part takes is listed. A field not listed is refused before any code runs. | `mcp/schema.ts` (lines ~127, ~1977, ~2302) |
| Seated parts in Pose | A spring is seated between two members (`Assembly.springs`), solved after loops, drawn per frame from its numbers (a cached mesh per length), exported per frame. Its Pose home is the Joint tool's "Seat a spring" section, command `pose-seat-spring`. | `src/pose-springs.ts`, `src/app/pose.ts`, `docs/plan-spring.md` |
| Assembly persistence | `readAssemblies` rebuilds every assembly from saved rows and keeps only known fields (couplings, closures, springs). `liveAssemblies()` returns that rebuilt copy, so writing a field onto it stores nothing. | `src/assembly.ts` (`readAssemblies`), `src/app/assemblies.ts` |
| Pose drawing | Each part is one triangle array placed by `part.matrix` from `assembledParts(...)`: bed placement, joints, the scene shift, animation frames. `modelPoseOf(obj)` is the Model-frame pose, not where Pose draws it. | `src/app/pose.ts` (`syncPose`), `src/pose-view.ts` |
| Clocks | One playback clock for animations (`src/pose-anim.ts`, `sampleAnimationSteps`), and `motion_run` for dynamics (`src/dynamics.ts`, `src/motion.ts`). Friction is one Coulomb coefficient at every pin, with a pin radius, plus a viscous term per hinge. | as named |
| Couplings | Gear meshes and declared ratios turn other members when one turns. | `src/gear-train.ts`, `docs/plan-coupling-kinds.md` |
| Don't print | Not built. The spring plan (S6) asked for it as its own plan. | `docs/plan-spring.md` §5 |

## 2. The part

### Decision B1: one part kind, two variants

`partKind: "bearing"`, with `variant: "reference" | "print"` (default `reference`).

- **reference** is the steel bearing you buy: true boundary dimensions, raceways, balls in contact, optional shields.
  It is for seating, cutting seats, exports and the look of the mechanism.
- **print** is a print-in-place bearing: the same envelope, balls captured by raceway lips, a radial clearance per
  side from a fit coupon. It is printed. It ships in milestone 6, after its coupon.

One kind keeps one card, one label and one table. The variant changes the geometry and the print default.

### Decision B2: one table, in the kernel, shared

The kernel owns the table (`docs/plan-mech-parts.md` §1: a size from a standard is a row in a table in the kernel).
Put the rows in `crates/lime-model-occt/data/bearings.json`. Read it with `include_str!` in the kernel, and from
`horology::bearing` in `lime-recipe` (same file, same `include_str!` path, or a tiny shared crate if a path across
crates is refused). Have the TypeScript side import the same JSON. Three copies of one table is how a 608 ends up
7 mm wide in one place and 7.5 in another.

Columns: `name`, `bore`, `outer`, `width` (shielded), `openWidth` (where it differs), `balls`, `ballDiameter`,
`source`. **The boundary dimensions are ISO 15. Ball count and ball diameter are not in ISO 15.** They are maker data,
and each row names its catalogue in `source`. Copy them into section 12 of this file, with the catalogue and page,
before milestone 1 is merged. A row without a source ships with balls and ball diameter derived (section 2, B3) and
says "derived" in its row text.

Rows: the 20 `horology` rows, plus 6000 (10×26×8), 6001 (12×28×8), 6200 (10×30×9), 6201 (12×32×10) and 6202
(15×35×11). `custom` takes any bore, outer diameter and width.

### Decision B3: the reference geometry

About local +Z, base at z = 0, width W, like every round part (`plan-mech-parts` §1).

- **Pitch diameter** `Dm = (d + D) / 2`, ball diameter `db` from the row (or, derived, `0.3·(D − d)` rounded to
  0.001 mm, which is close to catalogue values for 6xx and MR series; record the error against sourced rows in the test).
- **Rings:** each a revolve of a profile with a groove arc of radius `0.52·db` (groove conformity 0.52, typical for deep
  groove), centred on the ball centre's circle. The balls **touch** both grooves at the bottom (zero radial clearance
  for the reference). Shoulder heights: about 0.2·db above the groove bottom on each ring, so the rings do not touch
  each other. Edge chamfers 0.1–0.3 mm by size.
- **Balls:** N spheres of `db` on the pitch circle at `k·360/N`, plus a `phase` (degrees, default 0) that turns the whole
  set. `phase` is a build input used by exports at a frame (section 5). It is never typed by a person.
- **Shields:** `shields: "none" | "both"` (default `none`, so you can see the balls). A shield is a thin annular disc
  flush with each face, from the inner ring's shoulder to the outer ring's land.
- **Cage:** `cage: boolean` (default true). A simple ribbon cage: a thin annulus at mid-width with a pocket around each
  ball. It orbits with the balls. If the cage costs the solid more than about 150 ms to build at 6202 size, draw it in
  Pose only and leave it out of the solid; record the measured time either way.
- **Contact angle:** deep groove only in this plan (α = 0). Angular contact needs a different groove and its own
  milestone.

**The solid is several bodies.** Inner ring, outer ring, N balls, the cage and shields are separate solids in one
compound. Before writing the builder, prove the app takes that: one Model object whose kernel shape holds several
solids must save, reopen, mesh, show in the plate, export to STEP as one part, and work as a boolean tool. Write that
test first (milestone 1, step 1). If something refuses a multi-solid part, fix that place, or stop and say so in the
PR; never fuse balls to rings to make it one solid.

The refusals are sentences with the limit they name (`gear.rs` is the pattern): bore 1–300 mm, outer at least
`bore + 2` mm, width 1.5–200 mm, at least 3 balls, the most balls that fit (`floor(π·Dm·0.9 / db)`), a ball that leaves
at least 0.35 mm of ring wall.

### Decision B4: the readouts are numbers, not a simulation

The kinematics are exact and cheap. Show them everywhere the bearing is named.

- γ = db·cos α / Dm.
- Cage speed (outer ring still): `(1 − γ)/2` of the shaft. In general `ωc = (1−γ)/2·ωi + (1+γ)/2·ωo`.
- Ball spin relative to the cage: `Dm/(2·db)·(1 − γ²)·(ωo − ωi)`.
- Defect frequencies as **orders** (multiples of shaft speed, outer still): FTF = (1−γ)/2, BPFO = N/2·(1−γ),
  BPFI = N/2·(1+γ), BSF = Dm/(2·db)·(1−γ²).

The Model card's row says: `608 · 8 × 22 × 7 · 7 balls ⌀3.969 · pitch ⌀15 · cage 0.37× shaft · BPFO 2.57× ·
BPFI 4.43×` (γ = 3.969/15 = 0.265). `solid_new` and `model_describe` replies carry the same numbers. Pose shows them in hertz once the
shaft's speed is known (section 4). The formulas in the first attempt's `src/model-bearing.ts` are right; keep them,
with their tests.

## 3. Seating it in Pose

### Decision B5: a seat names the shaft; the bearing sits in its housing

```ts
interface BearingSeat {
  id: string;
  /** The bearing part: a member of this assembly. Its parent is the housing; its outer ring moves with it. */
  bearing: string;
  /** The member on the bore: the shaft, or a gear on the shaft. Its inner ring moves with it. */
  inner: string;
}
interface Assembly { /* as now */ bearings?: BearingSeat[] }
```

- The bearing is a member placed in its housing like any part, with no joint (its outer ring is fixed to the parent).
- The inner ring's angle is the turn of the `inner` member relative to the bearing, about the bearing's +Z.
- Read and write `bearings` in `readAssemblies` and the save path, beside `springs`, and drop a row whose bearing or
  inner member is gone. Add the round-trip test (save, reopen, same seats) before the UI. The project version stays 4;
  an older app ignores the field.
- **Every change to seats goes through the Pose edit path** that springs and loops use, so Ctrl+Z undoes it,
  `plate_undo` undoes it over MCP, and autosave sees it. Never mutate an assembly object in place.

**Make the hinge (the assist).** If the inner member has no joint, the Seat a bearing section offers **Make the hinge**:
a hinge on the inner member, pivot at the bearing's centre, axis along the bearing's +Z. It is the Joint tool's hinge
with those numbers filled in (rule R2), one Pose undo step. If the inner member already turns on a hinge more than 1°
off the bearing's axis, or with its pivot more than 0.05 mm off the axis, the panel says so in one line ("The shaft
turns 3° off the bearing's axis."), like the spring's lean line.

**Several bearings on one shaft** are several seats with the same `inner`. A shaft in two bearings is the common case;
test it.

### Angles that unwrap

The cage turns `(1−γ)/2` as fast as the shaft, which is not a whole fraction of a turn. If the shaft's angle is read
wrapped to ±180°, the balls jump each time it crosses. So:

- When the inner member's own hinge is coaxial with the bearing (within 1°), use the hinge's typed angle. Hinge angles
  are not wrapped.
- Otherwise read the relative twist from the poses, and unwrap it from the previous frame (animation sampling and
  drags both pass frames in order). Keep the unwrapped angle per seat in the Pose session, not in the file.

## 4. Turning it: one clock

### Decision B6: bearings turn when the mechanism turns

There is no bearing clock. The balls and cage are drawn from the inner angle at whatever moment Pose is showing:

| What moves the shaft | What the bearing shows |
|---|---|
| A Turn drag on the shaft, or on a gear coupled to it | Balls roll as you drag. |
| An animation keyed on the shaft's hinge | Balls roll in playback, in `pose_animate` GIFs and in frame exports. |
| `motion_run` | Balls roll in the run's playback, and the panel shows the cage speed and BPFO/BPFI in Hz from the run's shaft speed. |
| Nothing | The balls rest where the last frame left them. |

**Spin** (the bold part, done the app's way): the Seat a bearing section, and the panel line of a selected seated
bearing, carry a **Spin** control with an RPM field. Spin is a looping animation on the shaft's hinge, made on the fly
and not saved: it turns the shaft at that speed and plays. Everything coupled to the shaft turns with it: gears,
pulleys, other bearings. Stop ends it and puts the shaft back. Its command is `pose-spin`, label "Spin", group Tools.
It works on any hinge, not only a shaft in a bearing, which is why it is worth building. A spinning bearing in
isolation, with its own loop, would show less and duplicate playback.

Rendering speed:

- Draw the balls as one `THREE.InstancedMesh` per bearing size, and the rings as normal meshes. The first attempt's
  zero-allocation matrix writer is good; keep it.
- **Place every piece with the matrix Pose gives that part** (`part.matrix` from `assembledParts`), never with
  `modelPoseOf`. That matrix carries the bed placement, joints, scene shift and the frame.
- A sphere's spin is invisible. If you want it visible, a two-tone band texture on the ball instance is fine; keep it
  in the Pose view only, never in exports or the solid.
- The ring meshes are symmetric, so they do not need to turn. Only the balls and the cage move.
- Hiding the part's static mesh to draw the rig in its place is fine if picking, selection outline, glass, hover and
  the crossing check still work on the bearing. Test each.

### Decision B7: bearing friction in motion runs (milestone 5)

A hinge carried by seated bearings uses rolling friction instead of the pin's Coulomb friction:
`τ = μb · F · Dm/2`, with `μb = 0.0015` for a deep-groove bearing (a typed override per seat, `frictionMu`), and `F`
from the run's own reaction at that hinge. Add it to `src/dynamics.ts` as a per-hinge friction torque, the way
viscous drag is per hinge already. Then a flywheel on two 608s coasts for minutes, and on a plain printed pin for
seconds, and `motion_run` says which. Record a coast-down on a fixture (a disc on a shaft in two 608s) against the
same disc on pins. The first attempt's exponential coast integrator is sound math. Here, the integrator is
`src/dynamics.ts`'s, with one more torque term.

## 5. Print and export

### Decision B8: the reference bearing is bought, not printed

- A new reference bearing is created with "Don't print" on, if that option exists by then (the spring plan's S6). Until
  then it prints like any part, and the Prepare object row says "Bearings are usually bought: hide it from the print
  by deleting it from the print layout." Do not build a bearing-only print flag.
- **Seat from bearing** in Model: the bearing as a boolean cut tool already makes a seat. Add a "Seat" option on the
  bearing's card: the cut uses the outer diameter plus the fit's clearance (`horology::hole`, running/sliding/press)
  plus the printer allowance, and a through bore for the shaft. This is the "bearing housing" row in
  `plan-mech-parts` §7, built here.
- **Exports at a frame** (STEP, glTF, 3MF, STL): the balls at that frame's cage angle. STEP builds the solid with
  `phase` set; the meshes use the Pose mesh. Part-scope and print-layout exports use phase 0.

### Decision B9: print-in-place (milestone 6)

`variant: "print"`: lips on both rings that capture the balls (lip inner radius below the ball centre's circle by
`0.15·db`), a radial clearance per side, `clearance` (default from the coupon, 0.2 mm as the placeholder), no cage,
no shields, minimum ball 3 mm. It prints flat on a face, with no support inside. First make a fit coupon like the
needle coupon (#985): three 608-envelope bearings at 0.15, 0.2 and 0.25 mm. Print them, record which spin freely and
which rattle, and make the coupon's winner the default. The row text says "Print-in-place: balls are printed in the
races."

## 6. The six questions

| # | Question | Answer |
|---|---|---|
| 1 | Which stage? | **Model** shapes the bearing (size, variant, shields, cage) and cuts its seat. **Pose** seats it on a shaft and shows it turning (design space). Friction in a motion run is Pose's dynamics. |
| 2 | Its one home? | Model: **New solid → Part → Bearings → Ball bearing** (the part card in `src/app/model/markup.ts`). Pose: a **"Seat a bearing"** section in the **Joint** tool, beside "Seat a spring", picking the bearing and then the shaft. Selecting a seated bearing shows its line in the Pose panel; its Edit button opens the Joint tool with the seat filled in. Spin lives in that section and the panel line, and both open the same control. |
| 3 | Its command? | Model: none new. It is `model-new` (Shift+N); add "bearing 608 ball" to its keywords. Pose: `pose-seat-bearing`, label "Seat bearing", group Tools, no key (J opens the Joint tool). `pose-spin`, label "Spin", group Tools, no key. |
| 4 | When can it not run? | "Seat bearing" is disabled, with the reason in its tip, when: no part is selected ("Select a bearing part."); the part is not a bearing ("Wheel is not a bearing: make one with New solid → Part → Ball bearing."); the bearing has a joint ("Bearing 608 turns on a hinge: a seated bearing sits in its housing with no joint."); it is in no assembly ("Link the bearing to its housing first."). "Spin" is disabled when the selection turns on no hinge ("Spin turns a hinge: Shaft has no joint."). |
| 5 | Its word? | **bearing** for the part (label "Ball bearing", `partKind: "bearing"`, the guide section), **seat** for placing it on a shaft (`model_place {bearing: {inner}}`, recipe `bearing_seat`, the field `bearings`), **spin** for turning a hinge at a speed (`pose_spin {member, rpm}`). The card's width field is labelled **Width**, never Length. |
| 6 | How is it undone? | Making or editing the bearing is one Model History step. Seating, editing or removing a seat, and Make the hinge, are each one Pose step (Ctrl+Z, `plate_undo`). Spin changes nothing saved; Stop puts the shaft back. |

## 7. MCP and recipes

- `solid_new {primitive:"part", partKind:"bearing", nominal:"608"}`. Fields: `nominal`, `bore`, `diameter`, `height`
  (width), `variant`, `shields`, `cage`, `balls`, `ballDiameter`, `clearance` (print variant only). **Add `"bearing"` to
  every `partKind` enum in `mcp/schema.ts` and each field to the schema in the same PR**, with a test that calls
  `validateTool` on the guide's own example. The first attempt's guide example was refused by the schema.
- `model_place {bearing: {bearing, inner}}` seats; `{bearing, remove:true}` removes. The reply has the seat, the
  readouts, and any axis line.
- `pose_spin {member, rpm}` and `pose_spin {stop:true}`; the reply says what turns with it.
- `motion_run` replies name the bearings in the run and their friction.
- The guide gets one row for the bearing in the part table, inside the budgets `mcp/schema.test.ts` enforces.
- Recipes (milestone 7): `ops::bearing("608")`, `bearing_seat(bearing, inner)`, `horology::bearing` reading the
  shared table.

## 8. Milestones

Each is its own PR into `main`, with this plan as its spec. Each PR's body lists the proofs it ran, with their output.

| # | What | Proof | Size |
|---|---|---|---|
| 1 | **The solid.** Step 1: a test that a multi-solid part saves, reopens, meshes, exports to STEP and cuts (B3). Then the shared table (B2), `partKind: "bearing"` reference variant in the kernel, `solid_new` with schema and refusals, readouts in the reply, the guide row, the TypeScript mesher for the ghost. | `cargo clippy -p lime-model-occt --all-targets --locked -- -D warnings` clean, and a Rust test against real OCCT: box exactly `D × D × W`, volume within 0.5% of rings + N balls (+ cage, shields), balls touching both grooves within 0.01 mm. Mesher vs kernel within the chord tolerance. `validateTool` passes the guide's examples. Build time for 608 and 6202, recorded. | large |
| 2 | **In the Model window.** Card fields (Size, Width, Balls, Ball ⌀, Shields, Cage), the row text, the ghost, Edit step, and **Seat** (B8) as a cut with fit and allowance. | e2e in `test:smoke`: make a 608, edit to 6202, undo; cut a seat in a plate and check the hole diameter. Screenshot in the owner's dark 1440×1000 view. | medium |
| 3 | **Seats.** `Assembly.bearings` read, save and drop rules, `model_place {bearing}`, Make the hinge, the axis line, `plate_undo`. | Unit tests for the inner angle and the unwrap. `mcp` test with the fake engine: seat, turn, two bearings on one shaft, remove, undo, save and reopen. | medium |
| 4 | **Turning in Pose.** The Joint tool section and `pose-seat-bearing`, instanced balls and cage placed by `part.matrix`, playback and `pose_animate`, Spin and `pose-spin`, frame exports with `phase`. | e2e: seat a 608 on a shaft, Make the hinge, Turn drag (cage angle = 0.37 × shaft within 0.1°, read from the view's debug data), Spin at 60 RPM through a coupled gear. A GIF. Picking, outline, glass and crossings work on the bearing. | large |
| 5 | **Friction in motion runs** (B7). | A disc on two 608s against the same disc on printed pins: coast-down times in the PR; `motion_run` reply names the bearing friction. | medium |
| 6 | **Print-in-place** (B9), after its coupon is printed and read. | The coupon's results in this file; a kernel test that the balls are captured (cannot leave through either lip) and clear the races by the clearance. | medium |
| 7 | **Recipes.** API bump with `ops::bearing`, `bearing_seat`; `horology::bearing` on the shared table; a sample (a spool holder on two 608s). | Same calls under lust and rustc; the sample runs. | small |

## 9. Lessons from the first attempt (`feat/ball-bearings`, cd03b757)

Keep:

- The kinematics in `src/model-bearing.ts` (γ, cage, ball spin, FTF/BPFO/BPFI/BSF) and their tests. They are right.
- The zero-allocation instance-matrix writer for the balls.
- The card plumbing pattern (`markup.ts`, `model-chrome.ts`, `model-drag.ts`, `model-edit.ts`) and the refusal sentences.

Do not repeat:

- **A kernel that was never compiled.** `part.rs` called a `boolean` function that does not exist there; clippy stops
  with E0425. The report said the link failed in the shell and moved on. If the Rust build cannot run where you are,
  the milestone is not done: run it from a Visual Studio developer shell (`vcvars64.bat`, then
  `cargo clippy -p lime-model-occt --all-targets --locked -- -D warnings` with `OCCT_ROOT` set), or say plainly in the PR
  that Rust is unverified and leave it a draft.
- **An MCP feature the schema refuses.** The guide's example failed `validateTool`. The schema test passed only because
  the schema had not changed.
- **A rig placed in the wrong frame.** `applyRigPose` read `rows[12..15]` from `affineRows()`, which returns 12 numbers.
  The matrix's last row came out `null`, every vertex went to NaN, and the real mesh was hidden, so the bearing vanished
  from Pose. Even fixed, `modelPoseOf` is the Model pose, not where Pose draws.
- **Settings written to a copy.** The sim settings were written onto `liveAssemblies()`'s rebuilt copy, which
  `readAssemblies` also does not read, so nothing was saved, even within a session, and nothing was undoable.
- **A second clock.** A per-bearing 240 Hz loop with its own RPM, torque and "coupled" modes duplicated playback and
  `motion_run`, and it could not turn anything else. Here, Spin and motion runs do that job (B6, B7), and every coupled part
  turns too.
- **Balls that float.** A groove radius of 1.03 × the ball radius plus clearance left the balls touching nothing, and
  `contact angle` and `cage` changed nothing in the geometry. The reference balls touch (B3), and every field changes
  the solid or is not offered.
- **Unsourced "ISO 15" data.** Ball counts and diameters are not in ISO 15, and some widths were shielded widths with no
  note saying so. Sources go in section 12.
- **Words.** The Width field sat under the screw's "Length" label and its "Under the head" tip.
- **Tests that never touch the risky part.** The unit tests passed while the kernel, the schema, the Pose placement and the
  persistence were all broken. Each milestone's proof above targets the part that can break.

## 10. Not in this plan

Angular-contact, thrust, needle, roller and flanged bearings; bearing life (L10) and load ratings; preload; thermal
effects; a ball spin you can see in exports; a bearing-only "don't print" flag.

## 11. Questions for the owner

| # | Question | Recommended |
|---|---|---|
| D1 | One kind with `variant: reference \| print`, or two kinds? | One kind (B1). |
| D2 | Widths: shielded widths (as `horology` has them) with an `openWidth` column where it differs, used when `shields: "none"`? | Yes (B2). |
| D3 | Which catalogue for ball counts and diameters? | One maker's miniature and 6000/6200 tables, named per row (B2). |
| D4 | Spin as a general Pose control on any hinge (`pose-spin`), instead of a bearing-only loop? | Yes (B6). |
| D5 | Rolling friction in `motion_run` (B7) in this plan, or with the clock-feedback hinge stiffness? | In this plan, milestone 5. It is one per-hinge torque term. |
| D6 | Close `feat/ball-bearings` once milestone 1 lands, keeping its kinematics and matrix writer? | Yes. |

## 12. Sourced data (filled before milestone 1 merges)

Boundary dimensions ($d$, $D$, $B$) follow ISO 15 / `horology::bearing`. Ball counts ($z$) and ball diameters ($D_w$) are from NSK's online per-bearing product datasheets; `MR104` is marked `derived` ($D_w = 0.3\,(D - d) = 1.800$ mm, $z = 6$) because NSK does not publish its ball complement on an open datasheet.

| Name | Bore | Outer | Width (ZZ) | Open width | Balls | Ball ⌀ | Source |
|---|---:|---:|---:|---:|---:|---:|---|
| 608 | 8 | 22 | 7 | 7 | 7 | 3.969 | https://www.nsk.com/products/bearing/detail?partId=608_1 |
| 623 | 3 | 10 | 4 | 4 | 7 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=623_1 |
| 624 | 4 | 13 | 5 | 5 | 7 | 2.381 | https://www.nsk.com/products/bearing/detail?partId=624_1 |
| 625 | 5 | 16 | 5 | 5 | 7 | 2.778 | https://www.nsk.com/products/bearing/detail?partId=625_1 |
| 626 | 6 | 19 | 6 | 6 | 6 | 3.500 | https://www.nsk.com/products/bearing/detail?partId=626_1 |
| 683 | 3 | 7 | 3 | 2 | 7 | 1.200 | https://www.nsk.com/products/bearing/detail?partId=683_1 |
| 684 | 4 | 9 | 4 | 2.5 | 7 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=684_1 |
| 685 | 5 | 11 | 5 | 3 | 8 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=685_1 |
| 693 | 3 | 8 | 4 | 3 | 6 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=693_1 |
| 694 | 4 | 11 | 4 | 4 | 7 | 2.000 | https://www.nsk.com/products/bearing/detail?partId=694_1 |
| 695 | 5 | 13 | 4 | 4 | 8 | 2.000 | https://www.nsk.com/products/bearing/detail?partId=695_1 |
| MR63 | 3 | 6 | 2.5 | 2 | 8 | 0.800 | https://www.nsk.com/products/bearing/detail?partId=MR63_1 |
| MR74 | 4 | 7 | 2.5 | 2 | 11 | 0.800 | https://www.nsk.com/products/bearing/detail?partId=MR74_1 |
| MR83 | 3 | 8 | 3 | 2.5 | 6 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=MR83_1 |
| MR84 | 4 | 8 | 3 | 2 | 7 | 1.200 | https://www.nsk.com/products/bearing/detail?partId=MR84_1 |
| MR85 | 5 | 8 | 2.5 | 2 | 13 | 0.800 | https://www.nsk.com/products/bearing/detail?partId=MR85_1 |
| MR95 | 5 | 9 | 3 | 2.5 | 8 | 1.200 | https://www.nsk.com/products/bearing/detail?partId=MR95_1 |
| MR104 | 4 | 10 | 4 | 3 | 6 | 1.800 | derived |
| MR105 | 5 | 10 | 4 | 3 | 8 | 1.200 | https://www.nsk.com/products/bearing/detail?partId=MR105_1 |
| MR115 | 5 | 11 | 4 | 4 | 8 | 1.588 | https://www.nsk.com/products/bearing/detail?partId=MR115_1 |
| 6000 | 10 | 26 | 8 | 8 | 7 | 4.762 | https://www.nsk.com/products/bearing/detail?partId=6000_1 |
| 6001 | 12 | 28 | 8 | 8 | 8 | 4.762 | https://www.nsk.com/products/bearing/detail?partId=6001_1 |
| 6200 | 10 | 30 | 9 | 9 | 8 | 4.762 | https://www.nsk.com/products/bearing/detail?partId=6200_1 |
| 6201 | 12 | 32 | 10 | 10 | 7 | 5.953 | https://www.nsk.com/products/bearing/detail?partId=6201_1 |
| 6202 | 15 | 35 | 11 | 11 | 8 | 5.953 | https://www.nsk.com/products/bearing/detail?partId=6202_1 |
