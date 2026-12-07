# Plan: ball bearings that turn

Status: approved 2026-12-06, D1–D6 as recommended (section 11). Section 13 adds cylindrical roller and needle bearings to this round (approved 2026-12-06, D7–D11 as recommended). Written 2026-12-06 against `main` at `537a621a` (app 7.10.2). This is the spec an implementation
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
| Don't print | Not built when this was written. Built since, for any part. | `docs/plan-dont-print.md` |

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
at least 0.2 mm of ring wall for the reference, 0.35 mm for print.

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
  /** The inner member's turn about the bearing's +Z when it was seated, degrees. Left out when 0. */
  restDeg?: number;
}
interface Assembly { /* as now */ bearings?: BearingSeat[] }
```

- The bearing is a member placed in its housing like any part, with no joint (its outer ring is fixed to the parent).
- The inner ring's angle is the turn of the `inner` member relative to the bearing, about the bearing's +Z, since it
  was seated. The seat saves the angle it started from (`restDeg`), so a shaft modelled along, against or across the
  bearing's axis reads 0 when seated.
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
`τ = μb · F · d/2` (`Fw/2` for needle bearings), as SKF defines the constant coefficient (*SKF Needle roller bearings*,
PUB PSD/P1 06003/3 EN, September 2015, p. 34: `M = 0,5 µ P d` and `M = 0,5 µ P Fw`), with `μb = 0.0015` for a
deep-groove bearing (the value from SKF's general *Rolling bearings* catalogue, see B13; a typed override per seat,
`frictionMu`), and `F` from the run's own reaction at that hinge. Add it
to `src/dynamics.ts` as a per-hinge friction torque, the way viscous drag is per hinge already. Then a flywheel on two
608s coasts for minutes, and on a plain printed pin for seconds, and `motion_run` says which. Record a coast-down on a
fixture (a disc on a shaft in two 608s) against the same disc on pins. The first attempt's exponential coast integrator
is sound math. Here, the integrator is `src/dynamics.ts`'s, with one more torque term.

## 5. Print and export

### Decision B8: the reference bearing is bought, not printed

- A new reference bearing is created with "Don't print" on, the switch any part has (`docs/plan-dont-print.md`, P2).
  Its row in Prepare says "Usually bought, so it is not printed." A `variant: "print"` bearing starts printing. 7.11.0
  shipped before the switch, with a line that told people to delete the bearing from the print layout. That also took
  it out of its assembly, so the line is gone.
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

Angular-contact, thrust, tapered roller, spherical roller and flanged bearings (cylindrical roller and needle bearings are in section 13); bearing life (L10) and load ratings; preload; thermal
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

Boundary dimensions ($d$, $D$, $B$) follow ISO 15 / `horology::bearing`. Ball counts ($z$) and ball diameters ($D_w$) are read directly from NSK's online engineering specification pages (all 25 rows).

| Name | Bore | Outer | Width (ZZ) | Open width | Balls | Ball ⌀ | Source |
|---|---:|---:|---:|---:|---:|---:|---|
| 608 | 8 | 22 | 7 | 7 | 7 | 3.969 | NSK: https://www.nsk.com/engineering/608mc5-apn.html |
| 623 | 3 | 10 | 4 | 4 | 7 | 1.588 | NSK: https://www.nsk.com/engineering/623mc5-apn.html |
| 624 | 4 | 13 | 5 | 5 | 7 | 2.381 | NSK: https://www.nsk.com/engineering/624mc5-apn.html |
| 625 | 5 | 16 | 5 | 5 | 7 | 2.778 | NSK: https://www.nsk.com/engineering/625mc5-apn.html |
| 626 | 6 | 19 | 6 | 6 | 6 | 3.500 | NSK: https://www.nsk.com/engineering/626mc5-apn.html |
| 683 | 3 | 7 | 3 | 2 | 7 | 1.200 | NSK: https://www.nsk.com/engineering/683amc5-apn.html |
| 684 | 4 | 9 | 4 | 2.5 | 7 | 1.588 | NSK: https://www.nsk.com/engineering/684amc5-apn.html |
| 685 | 5 | 11 | 5 | 3 | 8 | 1.588 | NSK: https://www.nsk.com/engineering/685mc5-apn.html |
| 693 | 3 | 8 | 4 | 3 | 6 | 1.588 | NSK: https://www.nsk.com/engineering/693mc5-apn.html |
| 694 | 4 | 11 | 4 | 4 | 7 | 2.000 | NSK: https://www.nsk.com/engineering/694mc5-apn.html |
| 695 | 5 | 13 | 4 | 4 | 8 | 2.000 | NSK: https://www.nsk.com/engineering/695mc5-apn.html |
| MR63 | 3 | 6 | 2.5 | 2 | 8 | 0.800 | NSK: https://www.nsk.com/engineering/mr63mc5-apn.html |
| MR74 | 4 | 7 | 2.5 | 2 | 8 | 1.000 | NSK: https://www.nsk.com/engineering/mr74mc5-apn.html |
| MR83 | 3 | 8 | 3 | 2.5 | 6 | 1.588 | NSK: https://www.nsk.com/engineering/mr83mc5-apn.html |
| MR84 | 4 | 8 | 3 | 2 | 7 | 1.200 | NSK: https://www.nsk.com/engineering/mr84mc5-apn.html |
| MR85 | 5 | 8 | 2.5 | 2 | 8 | 1.000 | NSK: https://www.nsk.com/engineering/mr85mc5-apn.html |
| MR95 | 5 | 9 | 3 | 2.5 | 8 | 1.200 | NSK: https://www.nsk.com/engineering/mr95mc5-apn.html |
| MR104 | 4 | 10 | 4 | 3 | 8 | 1.588 | NSK: https://www.nsk.com/engineering/mr104bmc5-apn.html |
| MR105 | 5 | 10 | 4 | 3 | 8 | 1.200 | NSK: https://www.nsk.com/engineering/mr105mc5-apn.html |
| MR115 | 5 | 11 | 4 | 4 | 8 | 1.588 | NSK: https://www.nsk.com/engineering/mr115zzmc5-apn.html |
| 6000 | 10 | 26 | 8 | 8 | 7 | 4.762 | NSK: https://www.nsk.com/engineering/6000-dgbb-sr.html |
| 6001 | 12 | 28 | 8 | 8 | 8 | 4.762 | NSK: https://www.nsk.com/engineering/6001-dgbb-sr.html |
| 6200 | 10 | 30 | 9 | 9 | 8 | 4.762 | NSK: https://www.nsk.com/engineering/6200-dgbb-sr.html |
| 6201 | 12 | 32 | 10 | 10 | 7 | 5.953 | NSK: https://www.nsk.com/engineering/6201-dgbb-sr.html |
| 6202 | 15 | 35 | 11 | 11 | 8 | 5.953 | NSK: https://www.nsk.com/engineering/6202-dgbb-sr.html |

### Cylindrical roller rows (R1, §13 B12)

Boundary dimensions follow ISO 15 (the 6202–6204 envelopes). Schaeffler does not print the roller count or roller
diameter, but it publishes, per size, the outer raceway diameter E (medias product page) and the basic frequency
factors (Bearinx PDF linked from that page). The count and the diameter follow from them exactly, because the rollers
touch both raceways: `z = BPFFO + BPFFI`, `γ = 1 − 2·FTFF_i`, `Dw = E·γ/(1 + γ)` (rounded to 0.1 mm). No maker found
publishes the roller length, so `Lw` is derived (`Lw = Dw`, B12) and the row text says "derived". Each page below
was fetched on 2026-12-06 and the numbers are as read there.

| Name | Bore | Outer | Width | Rollers | Roller ⌀ | Length | Raceway (printed) | Numbers read | Source |
|---|---:|---:|---:|---:|---:|---:|---|---|---|
| 202 (NU, NJ, NUP, N) | 15 | 35 | 11 | 11 | 5.5 | 5.5 derived | E 30.3 | BPFFO 4.2802, BPFFI 6.7198, FTFF_i 0.3891 | Schaeffler N202-E-XL-TVP2: https://medias-at.schaeffler.com/en/product/rotary/rolling-and-plain-bearings/roller-bearings/cylindrical-roller-bearings/n202-e-xl-tvp2/p/367514 and https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=N202-E-XL-TVP2&locale=En_US&decimalseparator=comma |
| 203 (NU, NJ, NUP, N) | 17 | 40 | 12 | 11 | 6.5 | 6.5 derived | E 35.1 | BPFFO 4.25, BPFFI 6.75, FTFF_i 0.3864 | Schaeffler N203-E-XL-TVP2: https://medias-at.schaeffler.com/en/product/rotary/rolling-and-plain-bearings/roller-bearings/cylindrical-roller-bearings/n203-e-xl-tvp2/p/367515 and https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=N203-E-XL-TVP2&locale=En_US&decimalseparator=comma |
| 204 (NU, NJ, NUP, N) | 20 | 47 | 14 | 12 | 7.5 | 7.5 derived | E 41.5 | BPFFO 4.6765, BPFFI 7.3235, FTFF_i 0.3897 | Schaeffler N204-E-XL-TVP2: https://medias-at.schaeffler.com/en/product/rotary/rolling-and-plain-bearings/roller-bearings/cylindrical-roller-bearings/n204-e-xl-tvp2/p/367516 and https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=N204-E-XL-TVP2&locale=En_US&decimalseparator=comma |

Cross-check for 204: NSK prints the inner raceway F = 26.5 mm for NUP204ET7C4
(https://www.nsk.com/engineering/nup204et7c4-apn.html), and (E − F)/2 = (41.5 − 26.5)/2 = 7.5 mm, the same roller
diameter. The model sets the pitch circle from the printed raceway (B11), `Dm = E − Dw`: 24.8 / 28.6 / 34.0, so its
outer raceways are the printed E 30.3 / 35.1 / 41.5 (at `(d + D)/2` they would have been 30.5 / 35.0 / 41.0), and
for 204 the inner raceway is NSK's F 26.5. The cage and pass orders then meet Bearinx's factors to 0.0001: FTF
0.3891 / 0.3864 / 0.3897, BPFO 4.2802 / 4.25 / 4.6765, BPFI 6.7198 / 6.75 / 7.3235. The kernel test
`roller_rows_meet_the_printed_raceway_and_bearinx_factors` and `src/model-bearing.test.ts` measure these.

Derived against sourced (B12 derivation `Dw = 0.25·(D − d)`, `z = floor(π·Dm·0.8/Dw)`): 202 Dw 5.0 vs 5.5 (−9.1 %),
z 12 vs 11; 203 Dw 5.75 vs 6.5 (−11.5 %), z 12 vs 11; 204 Dw 6.75 vs 7.5 (−10.0 %), z 12 vs 12. The kernel test
`roller_bearing_refusals_and_derived_error` prints these.

### Needle rows (R2, fetched 2026-12-06)

Boundary dimensions: PTI HK catalogue pp. 1–2 (ISO 3245), and ZVL NA49 table (ISO 1206). NA and RNA share one geometric row; both designation PDFs were fetched independently. All 12 designations below have sourced counts and implied diameters. **Dw from Bearinx factors (implied, not printed)**: z = BPFFO + BPFFI, γ = 1 − 2 FTFF_i, Dw = Fw·γ/(1−γ). Round Dw to 0.01 mm, then snap to an ISO 3096 preferred size only when FTF, BPFO and BPFI all remain within 0.002 of every applicable PDF. HK1512 uses 2.2 mm because its preferred-size snap fails that tolerance.

No fetched page prints Lw or cup wall. Derived: t = (D − Fw)/2 − Dw, Lw = floor((width − 2.4t)·5)/5. These are geometric model estimates, not maker-printed dimensions. Only an unsourced row or custom size derives Dw by rounding down to an ISO 3096 preferred size, and derives z = floor(π·Dm·0.64/Dw). The former 0.85 count coefficient over-counted HK0810/HK1010/HK1210 by 33%; 0.64 reproduces their sourced 12/15/18.

| Row | d / Fw | D | C/B | z | Dw used | Lw derived | t (HK) derived | Fetched source |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| HK0408 | 4 / 4 | 8 | 8 | 7 | 1.5 | 6.8 | 0.5 | PTI HK catalogue p. 1: Fw 4, D 8, C 8 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK0408: BPFFO 2.5455, BPFFI 4.4545, FTFF_i 0.3636; z=7; Dw from Bearinx factors (implied, not printed): unrounded 1.500550055 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0408&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=6.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK0509 | 5 / 5 | 9 | 9 | 8 | 1.5 | 7.8 | 0.5 | PTI HK catalogue p. 1: Fw 5, D 9, C 9 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK0509: BPFFO 3.0769, BPFFI 4.9231, FTFF_i 0.3846; z=8; Dw from Bearinx factors (implied, not printed): unrounded 1.500260010 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0509&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=7.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK0608 | 6 / 6 | 10 | 8 | 8 | 1.5 | 6.8 | 0.5 | PTI HK catalogue p. 1: Fw 6, D 10, C 8 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK0608: BPFFO 3.2, BPFFI 4.8, FTFF_i 0.4; z=8; Dw from Bearinx factors (implied, not printed): unrounded 1.500000000 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0608&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=6.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK0810 | 8 / 8 | 12 | 10 | 12 | 1.5 | 8.8 | 0.5 | PTI HK catalogue p. 1: Fw 8, D 12, C 10 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK0810: BPFFO 5.0526, BPFFI 6.9474, FTFF_i 0.4211; z=12; Dw from Bearinx factors (implied, not printed): unrounded 1.498931370 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0810&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=8.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK1010 | 10 / 10 | 14 | 10 | 15 | 1.5 | 8.8 | 0.5 | PTI HK catalogue p. 1: Fw 10, D 14, C 10 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK1010: BPFFO 6.5217, BPFFI 8.4783, FTFF_i 0.4348; z=15; Dw from Bearinx factors (implied, not printed): unrounded 1.499540018 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1010&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=8.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK1210 | 12 / 12 | 16 | 10 | 18 | 1.5 | 8.8 | 0.5 | PTI HK catalogue p. 1: Fw 12, D 16, C 10 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK1210: BPFFO 8.0, BPFFI 10.0, FTFF_i 0.4444; z=18; Dw from Bearinx factors (implied, not printed): unrounded 1.501350135 mm, used 1.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1210&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.5 mm; Lw=floor((width-2.4*t)*5)/5=8.8 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK1512 | 15 / 15 | 21 | 12 | 15 | 2.2 | 10.0 | 0.8 | PTI HK catalogue p. 1: Fw 15, D 21, C 12 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK1512: BPFFO 6.5407, BPFFI 8.4593, FTFF_i 0.436; z=15; Dw from Bearinx factors (implied, not printed): unrounded 2.201834862 mm, used 2.2 mm (rounded to 0.01 mm; ISO snap fails factor tolerance). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1512&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=0.8 mm; Lw=floor((width-2.4*t)*5)/5=10.0 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| HK2010 | 20 / 20 | 26 | 10 | 21 | 2 | 7.6 | 1.0 | PTI HK catalogue p. 2: Fw 20, D 26, C 10 mm (ISO 3245). https://pti.eu/pdf/needle/HK.pdf . Schaeffler Bearinx HK2010: BPFFO 9.5455, BPFFI 11.4545, FTFF_i 0.4545; z=21; Dw from Bearinx factors (implied, not printed): unrounded 2.002200220 mm, used 2 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK2010&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=1.0 mm; Lw=floor((width-2.4*t)*5)/5=7.6 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| NA4900 / RNA4900 | 10 / 14 | 22 | 13 | 12 | 2.5 | 9.4 | — | ZVL NA49 table: d 10, Fw 14, D 22, B 13 mm (ISO 1206). https://www.zvlbearing-catalog.sk/en/katalog/ihl-3/ . Schaeffler Bearinx NA4900-XL: BPFFO 5.0909, BPFFI 6.9091, FTFF_i 0.4242; z=12; Dw from Bearinx factors (implied, not printed): unrounded 2.501650165 mm, used 2.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=NA4900-XL&locale=En_US&decimalseparator=comma . Schaeffler Bearinx RNA4900-XL: BPFFO 5.0909, BPFFI 6.9091, FTFF_i 0.4242; z=12; Dw from Bearinx factors (implied, not printed): unrounded 2.501650165 mm, used 2.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=RNA4900-XL&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=1.5 mm; Lw=floor((width-2.4*t)*5)/5=9.4 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |
| NA4901 / RNA4901 | 12 / 16 | 24 | 13 | 14 | 2.5 | 9.4 | — | ZVL NA49 table: d 12, Fw 16, D 24, B 13 mm (ISO 1206). https://www.zvlbearing-catalog.sk/en/katalog/ihl-3/ . Schaeffler Bearinx NA4901-XL: BPFFO 6.0541, BPFFI 7.9459, FTFF_i 0.4324; z=14; Dw from Bearinx factors (implied, not printed): unrounded 2.501387604 mm, used 2.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=NA4901-XL&locale=En_US&decimalseparator=comma . Schaeffler Bearinx RNA4901-XL: BPFFO 6.0541, BPFFI 7.9459, FTFF_i 0.4324; z=14; Dw from Bearinx factors (implied, not printed): unrounded 2.501387604 mm, used 2.5 mm (ISO 3096 snap within 0.002 for FTF/BPFO/BPFI). https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=RNA4901-XL&locale=En_US&decimalseparator=comma . Derived: radial wall t=(D-Fw)/2-Dw=1.5 mm; Lw=floor((width-2.4*t)*5)/5=9.4 mm. Unpublished internal length and cup wall are model estimates. Count derivation for custom needles: floor(pi*Dm*0.64/Dw). |

| Fetched designation | BPFFO | BPFFI | FTFF_i | Dw unrounded | Dw used | ISO snap? |
|---|---:|---:|---:|---:|---:|---|
| [HK0408](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0408&locale=En_US&decimalseparator=comma) | 2.5455 | 4.4545 | 0.3636 | 1.500550055 | 1.5 | yes |
| [HK0509](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0509&locale=En_US&decimalseparator=comma) | 3.0769 | 4.9231 | 0.3846 | 1.500260010 | 1.5 | yes |
| [HK0608](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0608&locale=En_US&decimalseparator=comma) | 3.2 | 4.8 | 0.4 | 1.500000000 | 1.5 | yes |
| [HK0810](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK0810&locale=En_US&decimalseparator=comma) | 5.0526 | 6.9474 | 0.4211 | 1.498931370 | 1.5 | yes |
| [HK1010](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1010&locale=En_US&decimalseparator=comma) | 6.5217 | 8.4783 | 0.4348 | 1.499540018 | 1.5 | yes |
| [HK1210](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1210&locale=En_US&decimalseparator=comma) | 8.0 | 10.0 | 0.4444 | 1.501350135 | 1.5 | yes |
| [HK1512](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK1512&locale=En_US&decimalseparator=comma) | 6.5407 | 8.4593 | 0.436 | 2.201834862 | 2.2 | no: keeps implied value |
| [HK2010](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=HK2010&locale=En_US&decimalseparator=comma) | 9.5455 | 11.4545 | 0.4545 | 2.002200220 | 2 | yes |
| [NA4900-XL](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=NA4900-XL&locale=En_US&decimalseparator=comma) | 5.0909 | 6.9091 | 0.4242 | 2.501650165 | 2.5 | yes |
| [RNA4900-XL](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=RNA4900-XL&locale=En_US&decimalseparator=comma) | 5.0909 | 6.9091 | 0.4242 | 2.501650165 | 2.5 | yes |
| [NA4901-XL](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=NA4901-XL&locale=En_US&decimalseparator=comma) | 6.0541 | 7.9459 | 0.4324 | 2.501387604 | 2.5 | yes |
| [RNA4901-XL](https://bearinx.schaeffler.com/catalog/api/v3/CatalogBearing/basicfrequencies/pdf?designation=RNA4901-XL&locale=En_US&decimalseparator=comma) | 6.0541 | 7.9459 | 0.4324 | 2.501387604 | 2.5 | yes |

ISO 3096:2018 §5, **table 2** preferred dimensions fetched at https://preview.sist.si/sist-preview/67519/8ef4abfef2164853b643007d89adb482/ISO-3096-2018.pdf . Tests print derived-vs-sourced errors and check all 12 FTF/BPFO/BPFI factors within 0.002. Needle rows stop below 50 mm OD.

### Print-in-place (M6a)

| Milestone | Scope | PR |
|---|---|---|
| M6a | Kernel `variant: "print"` for balls (B9) and NU V-groove rollers (B14), real-OCCT clearance/capture/45° tests, MCP schema/guide/refusal test, and the 6-bearing fit coupon STLs (`samples/bearing-coupon/`). UI Print stays disabled until M6b reads the coupon. | #1000 (`gemini/bearings-m6a`, opened 2026-12-06) |

#### Coupon (to print)

Six 608-envelope (`8 × 22 × 7 mm`, pitch ⌀15 mm) print-in-place bearings generated from the OCCT kernel (`samples/bearing-coupon/`):
- Balls (7 × ⌀3.969 mm): `ball-0.15.stl`, `ball-0.20.stl`, `ball-0.25.stl`
- NU V-groove rollers (9 × ⌀4.0 × 7.0 mm, 1.2 mm 45° end cones): `roller-0.15.stl`, `roller-0.20.stl`, `roller-0.25.stl`
- Combined 2 × 3 plate (balls top row, rollers bottom, 5 mm apart, flat at Z = 0): `bearing-coupon.stl`

**Notch code** on each outer ring's top rim (0.6 mm wide × 0.4 mm deep, clear of the races): **1 notch** = 0.15 mm, **2 notches** = 0.20 mm, **3 notches** = 0.25 mm.

Print settings (PETG, 0.4 mm nozzle, 0.2 mm layers; **print the rollers first**):
- **Flat-bed printer:** flat on a face, no supports.
- **45° belt printer (e.g. IR3 V2):** import the six separate STLs (not `bearing-coupon.stl`), turn each one `rotX +45` (never `-45`) so the layers run parallel to its face, and turn supports on to hold the lower face (checked on `roller-0.15`/`0.20`/`0.25`: all support paths stop 0.2 mm below the lower face; none land between a roller and a ring, between two rollers, or in the bore).
- **Balls warning:** each ball starts 1.515 mm above the bed, over the 1.19 mm slot between the lips, with nothing under it. It may fuse to the races. B9's "no support inside" is unproven for balls until the print.

Results (to be filled in M6b after printing):

| bearing | clearance | printer and orientation | result |
|---|---:|---|---|
| 608 ball (1 notch) | 0.15 mm | | |
| 608 ball (2 notches) | 0.20 mm | | |
| 608 ball (3 notches) | 0.25 mm | | |
| 608 NU roller (1 notch) | 0.15 mm | | |
| 608 NU roller (2 notches) | 0.20 mm | | |
| 608 NU roller (3 notches) | 0.25 mm | | |

### Recipes read this table (M7, shipped 2026-12-06)

Milestone 7 gave recipes these rows: recipe API 1.22, `horology::bearing` with every column above, the pitch diameter
by the kernel's rule, and `BEARINGS` naming all 38 rows. The path across crates in B2 is refused for packaging: the
recipe hosts (`mcp/recipe.ts`, the app's runner) and the installers (`tools/mcp/bundle.mjs`) copy only
`crates/lime-recipe/src/lib.rs`, so an `include_str!` of `../../lime-model-occt/data/bearings.json` would not resolve
there. `lime-recipe` has no dependencies by design (lust and a bare `rustc` build it from that one file), so a shared
crate is out too. The fallback is the copy: `lib.rs` holds the file's text, and two tests hold it to the kernel's. In
`lime-recipe`, `table_is_the_kernels` reads the file with `include_str!`, which only `cargo test` builds. In the kernel,
`recipe_bearings_are_the_kernels_rows` reads every row through `horology::bearing` against the kernel's own parse and
pitch rule. Edit the JSON file, then copy it over the text in `lib.rs`. `samples/recipes/spool_holder.rs` (two 608s
press-fitted in seat-tool pockets on a printed shaft) and `mcp/spool-holder.test.ts` are the proof.

## 13. Addendum: cylindrical roller and needle bearings

Added 2026-12-06 at the owner's request ("cylindrical and needle in this round"). D7–D11 approved as recommended the same day. Same rules as the sections above.
This section only says what differs from the ball bearing. Everything it doesn't mention stays as above:
- the seat and Make the hinge;
- the unwrap and Spin;
- the exports at a frame;
- the multi-solid part;
- the refusal style.

### Why now, and not after milestone 7

- **The field names are still free.** M1–M2 made `balls` and `ballDiameter`. No release has shipped them; the last
  tag is 7.10.2. Renaming now costs one mechanical PR. After a release it costs a migration of saved projects, MCP
  calls and recipes.
- **Rollers may print better than balls.** A roller stands on its end, so every layer is a clean circle. Small balls
  need overhangs on every layer below the equator. M6's coupon should test both before either becomes a default.
- **Most of the work is shared.** The kinematics only need the element diameter and the pitch circle. The seat,
  the Pose rig and friction take one more table column each.

### Decision B10: one kind, a `rolling` field, neutral element names

`partKind: "bearing"` stays the only kind. New and renamed fields:

| Field | Values | Note |
|---|---|---|
| `rolling` | `"ball" \| "roller" \| "needle"` | Default `"ball"`. The rolling element. |
| `form` | roller: `"nu" \| "nj" \| "nup" \| "n"`; needle: `"hk" \| "na" \| "rna"` | Rib layout or needle form, defaults `nu` and `hk`. Refused with `rolling: "ball"`. |
| `elementCount` | integer | Replaces `balls`. |
| `elementDiameter` | mm | Replaces `ballDiameter`. |
| `elementLength` | mm | Roller and needle only; refused for a ball. |

The rename has no aliases: `balls` and `ballDiameter` are refused with a sentence naming the new field ("`balls` is
now `elementCount`."). This is unreleased code, and a clean schema beats a compatible one here.

The row text uses the element's own word: `7 balls ⌀3.969`, `12 rollers ⌀6 × 6`, `14 needles ⌀2 × 7.8`. The values
in these examples are made up; the real ones come from the table.

### Decision B11: the forms

All forms below are built about local +Z, base at z = 0, like B3. Contact angle is 0 for every one.

**Cylindrical roller (`rolling: "roller"`).** Plain cylinders of diameter `Dw` and length `Lw`, axes parallel to the
bearing axis, on the pitch circle. The inner raceway diameter is `F = Dm − Dw` and the outer is `E = Dm + Dw`. A row
with a printed raceway sets `Dm` from it (`Dm = E − Dw` or `F + Dw`, §12); a custom or typed-over size (bore, outer
diameter or `elementDiameter` typed) keeps `Dm = (d + D)/2`. The kinematics and the row text use the same `Dm`. The
rollers **touch** both raceways, as in B3. Roller ends get a corner radius of about `0.1·Dw`. Ribs are the lips that
guide the roller ends:

| Form | Outer ring | Inner ring | What the shaft does |
|---|---|---|---|
| `nu` | two ribs | none: plain cylinder | floats both ways along the axis |
| `nj` | two ribs | one rib | located one way |
| `nup` | two ribs | one rib plus a loose rib washer (its own solid) | located both ways |
| `n` | none | two ribs | floats both ways |

- Rib height about `0.25·Dw`, measured from the raceway.
- `Lw` fits between the ribs with about 0.05 mm of end play each side.

**Needle (`rolling: "needle"`).** Needles are rollers with `Lw ≥ 2.5·Dw`.

| Form | What it is |
|---|---|
| `hk` | A drawn cup: a thin outer shell, of thickness `t` from the row, with a lip at both ends. There is no inner ring, so the needles run on the shaft. `bore` is the needle set's inner diameter `Fw`, which is the shaft's diameter. |
| `rna` | A machined outer ring with two ribs, and no inner ring. `bore` is `Fw`. |
| `na` | The `rna` ring plus a plain inner ring. `bore` is that ring's bore. |

**Cage, all forms.** A window cage, one solid:
- a tube on the pitch circle, of radial thickness about `0.3·Dw`;
- its windows are cut with one boolean against a compound of the elements, each grown by the cage clearance (the crown
  cage's trick from M1);
- the tube runs past the element ends so its two side rings join the bars, passing under or over the ribs. That needs
  rib height plus half the tube thickness below `Dw/2`. The numbers above give `0.25 + 0.15 = 0.4·Dw`, which passes.

`hk` has a cage too (`cage: false` gives a full complement, the needles packed edge to edge).

**Refusals.** These add to B3's:
- at least 3 elements;
- at most `floor(π·Dm·0.9 / Dw)` elements with a cage, or `floor(π·Dm / (Dw + 0.02))` without;
- `Lw` at most the width less the ribs and end play;
- a needle at least 2.5·Dw long, and a roller at most 2.5·Dw long ("A roller longer than 2.5 × its diameter is a
  needle: use rolling: needle.");
- the ring walls as in B3 (0.2 mm reference, 0.35 mm print);
- the `hk` cup at least 0.3 mm thick.

**Parts.** Each part is its own solid in one compound, as in B3:
- the rings, the cup and the washer;
- each element;
- the cage.

An `hk`, `rna` or `nu` inner side is open, so a shaft can enter it. Ghost and kernel stay checked against the shared
fixture file, as M1 does.

### Decision B12: the table

`bearings.json` gains these columns:
- `rolling` and `form`. A row lists the forms it is made in.
- `elementLength`.
- `cupWall`, for `hk` only.
- `raceway`: `F` or `E` as the catalogue prints it.

`balls` and `ballDiameter` become `elementCount` and `elementDiameter`.

**Naming.** A roller row covers one size, such as `204`. `NU204`, `NJ204`, `NUP204` and `N204` all resolve to it,
with their form. `NA4900` and `RNA4900` resolve to one needle row.

| Series | Rows | Boundary dimensions |
|---|---|---|
| Cylindrical | 202, 203, 204, each as NU, NJ, NUP and N. 15×35×11, 17×40×12 and 20×47×14, the same envelopes as 6202–6204. | ISO 15 |
| Drawn cup needle | HK0408, HK0509, HK0608, HK0810, HK1010, HK1210, HK1512, HK2010 | ISO 3245 |
| Machined needle | NA4900, NA4901 (and their RNA forms) | ISO 1206 |

Sizes stop at a 50 mm outer diameter because the seat's fit table (M2) stops there. Larger rows wait for the
50–80 mm ISO 286 row.

**Sources, as B2.** Element counts and sizes are maker data. For needle rows where Bearinx factors exist, count is BPFFO + BPFFI and Dw = Fw·γ/(1−γ), γ = 1 − 2 FTFF_i. Round to 0.01 mm; snap to a preferred ISO 3096 size only if FTF, BPFO and BPFI all still match within 0.002. Otherwise keep the implied value. Source notes say "Dw from Bearinx factors (implied, not printed)". ISO-size round-down in the derivation below applies only to rows and custom sizes without maker data. Each row names the catalogue and the page in `source`, and
section 12 gains the rows before R1 or R2 merges. Fetch each cited page yourself. The M1 review found pattern-built
URLs that were all 404. Makers often do not publish needle and roller counts. A row without a source is derived, and
its row text says "derived". The derivations:

| Kind | Element diameter | Length | Count |
|---|---|---|---|
| Cylindrical | `Dw = 0.25·(D − d)` | `Lw = Dw` | `floor(π·Dm·0.8 / Dw)` |
| `hk` | `Dw = (D − Fw)/2 − t`, rounded down to an ISO 3096 needle size | `Lw = C − 2.4·t`, rounded down to 0.2 mm | `floor(π·Dm·0.64 / Dw)` |

Record the error against every sourced row in the test, as B3 does for balls.

### Decision B13: kinematics, seats and turning

**Kinematics.** B4's formulas, with `Dw` as the element diameter and α = 0. For `hk` and `rna`, `Dm = Fw + Dw`:
the shaft is the inner race. BSF reads as roller spin. The readouts, the Pose hertz line and the debug data are the
same for every form.

**Seat (B8).** The pocket is `D` plus the fit, plus the allowance, as M2 does. The default fit is the form's:
- `hk` defaults to `press`. A drawn cup is pressed in and takes its roundness from the housing.
- Every other form defaults to `sliding`.

The through bore is still `min(inner land Ø + 1, D − 1)`. For `hk` and `rna` the inner land is `Fw`. The row text adds
"runs on a ⌀8 shaft", meaning a hard, ground shaft: a printed shaft wears in a needle bearing within minutes.

**Axial float in Pose.** No new joint. The seat's line in the panel and the `model_place` reply name what the bearing
locates:

| Forms | Line |
|---|---|
| `nu`, `n`, `hk`, `rna`, `na` | "Floats along the shaft: locate the shaft with a ball bearing or a shoulder." |
| `nj` | "Locates the shaft one way." |
| `nup` | "Locates the shaft both ways." |

The line is information only. Pose does not move the shaft along its axis.

**Turning (M4).** The rig is one `InstancedMesh` per element geometry. A sphere, a roller (`Dw`, `Lw`) and a needle
are three geometries. The instance matrix is the orbit rotation about the bearing axis, placed by `part.matrix`, as in
B6. A roller's spin about its own axis is invisible, as a ball's is. M4 builds the rig on `rolling` from the start, so
rollers need only their geometry once R1 lands.

**Friction (M5).** `μb` comes from `rolling` and `form`, applied on `d/2` (`Fw/2` for needle bearings). The formula
`M = 0.5 μ P d` (`M = 0.5 μ P Fw` for needle bearings) is from *SKF Needle roller bearings*, PUB PSD/P1 06003/3 EN,
September 2015, p. 34. The values below are from SKF's general *Rolling bearings* catalogue, in its table of constant coefficients of friction under "Estimating the frictional moment".
The needle catalogue's own Table 1 on p. 34 gives 0.0022 for needle roller bearings with a cage; the default keeps
the general catalogue's 0.0025. These defaults are the constant-coefficient estimates that bearing makers publish:

| Bearing | `μb` |
|---|---|
| deep-groove ball | 0.0015 |
| cylindrical with a cage | 0.0011 |
| cylindrical without a cage | 0.0020 |
| needle | 0.0025 |

Cite the catalogue in M5's PR. `frictionMu` still overrides them per seat.

### Decision B14: printing rollers (with M6)

`variant: "print"` for `rolling: "roller"`, `form: "nu"` only, with a minimum `Dw` of 3 mm. Each roller is a cylinder
with a 45° cone at both ends, and it runs in a matching 45° V-groove in both rings. The grooves hold the rollers along
the axis, and the rollers hold the rings together. Every surface is at 45° or steeper, so it prints flat on a face with
no support inside. The clearance per side comes from the coupon.

Needles are not printed. "A printed needle is too thin to turn: use rolling: roller with variant: print."

**The coupon.** M6's coupon gains a 608-envelope roller bearing at the same three clearances, so one print answers
both questions: which clearance, and which element turns better. Record the result in section 12, as M6 does for balls.

### Where it lands

| Stage | Change |
|---|---|
| Model | The same card. A **Type** select (Ball, Cylindrical roller, Needle) sits above Size and filters its rows. A **Form** select (NU/NJ/NUP/N, or HK/NA/RNA) appears for rollers and needles. **Length** appears for rollers and needles. |
| Pose | The same "Seat a bearing" section and `pose-seat-bearing`. No new command. |
| Command | `model-new`'s keywords gain "roller needle NU HK". |
| Words | **bearing** stays the word. The labels are "Ball bearing", "Cylindrical roller bearing" and "Needle bearing". The fields are `rolling` and `form`, and the guide's part row names all three. |
| Undo | Unchanged from section 6. |

### Milestones

| # | What | Proof | Size |
|---|---|---|---|
| R0 | **The rename**, before M4 starts. `balls` → `elementCount`, `ballDiameter` → `elementDiameter` across: the table, the kernel, `lime-recipe`, the TypeScript, the schema, the guide, the fixtures, the tests and the e2e. Add `rolling` with only `"ball"` accepted. Refuse the old names with the sentence above. No behaviour change. | Every existing bearing test passes unchanged except for names. `validateTool` refuses `balls` with the new sentence. `tsc -p mcp` and clippy are clean. | small |
| R1 | **The cylindrical solid.** NU, NJ, NUP and N in the kernel; the 202–204 rows with sources; the window cage; the schema and refusals; the TypeScript ghost; the readouts. | As M1, for each form: box exactly `D × D × W`; volume within 0.5%; rollers touching both raceways within 0.01 mm; ribs clear of the cage; `nu`'s inner ring has no rib (it slides out); build times for 204 with a cage. Mesher against kernel on the shared fixture. | large |
| R2 | **The needle solid.** `hk` (cup and lips), `rna` and `na`; the HK and NA49 rows. | As R1. For `hk`: the needle set's inner diameter is `Fw` within 0.01 mm, and the cup wall equals `t`. | medium |
| R3 | **In the Model window.** Type, Form and Length on the card. The row text and ghost per form. Seat defaults (`hk` press). | e2e in `test:smoke`: make an NU204, switch to NJ, undo; make an HK0810 and cut its seat; check the pocket and the bore. Screenshot in the owner's dark 1440×1000 view. | medium |
| R4 | **Rollers in Pose** (only if M4 merged before R1). The roller and needle instance geometries; the axial line in the panel and in `model_place`. | e2e: seat an NU204, Turn drag, cage angle = (1−γ)/2 × shaft within 0.1°. The floats line shows. | small |

**Order.** R0 goes first, right after M3 merges. M4's card is written with the new names. R1 and R2 touch the kernel
and the table, and M4 touches Pose, so R1–R2 can run beside M4. R3 follows M2's card code. M5–M7 take their
roller lines (B13, B14, and `ops::bearing("NU204")` in recipes) inside their own milestones. Don't release any version
that has bearings until R0 is on main.

### Questions for the owner

| # | Question | Recommended |
|---|---|---|
| D7 | One kind with `rolling` and `form`, or new part kinds? | One kind (B10). |
| D8 | Rename to `elementCount` / `elementDiameter` now (R0), with no aliases? | Yes, before M4. |
| D9 | The rows: cylindrical 202–204 in four forms, HK0408–HK2010, NA/RNA4900–4901? | Yes. Larger sizes wait for the 50–80 mm fit row. |
| D10 | Axial float as a line only, with no sliding joint? | Yes (B13). |
| D11 | A printed roller bearing (NU, 45° V-grooves) in M6's coupon, with needles never printed? | Yes (B14). |
