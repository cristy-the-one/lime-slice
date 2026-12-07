# Plan: a spring that compresses

Status: built, for release 7.10.0. Decisions locked (see §11); milestones 1 to 5 merged (#972, #974, #975, #976, #977),
milestone 6 in #978. Originally written 2026-12-01 against `main` at `9ec072c5` (the merge of #963, the 7.9.0 bump), updated
with each milestone's measurements and notes. What this feature does not do is listed under "Not built" in section 10.

## Why

A session that built a side-valve engine through the MCP server needed valve springs that shorten as the valve lifts.
Nothing in the app does that today, so it built each spring from separate parts:

- A rigid helix cannot get shorter. Cutting it into one-turn pieces leaves a step at every seam.
- So it made each coil a closed ring (a torus) tilted to the helix angle, put the middle rings on slides, and coupled
  each slide to the tappet at its share of the lift. One driver drove many couplings.
- It then sized the spring by hand: a tilted ring spans `d/cos t + 2R sin t` in height, so five rings of 1.8 mm wire
  on a 7.5 mm radius needed about 18 mm installed for 7 mm of lift, or the rings crossed at full lift.

That works, but it is N parts on N slides, and it neither prints nor exports as a spring. A person expects one part:
a spring between two seats that changes length as the mechanism moves, and that prints as the spring it is.

This plan says what that part is, how Pose sets its length, how it is drawn, what is printed and exported, and how it
is sized. It answers the six questions in `CLAUDE.md` ("Where a feature goes").

## 1. What exists today (read on `9ec072c5`)

| Area | What the code does | Where |
|---|---|---|
| Joints | A member has one joint: hinge (degrees), ball, or slide (mm). | `src/assembly.ts` (`Joint`, `Member`) |
| Couplings | Found gear meshes and declared ratio, winch, ratchet and clutch rows in one list. A spring is refused as a coupling kind today. | `src/assembly.ts` (`Coupling`), `src/gear-train.ts`, `docs/plan-coupling-kinds.md`; `src/assembly-edit.test.ts` and `mcp/couplings.test.ts` check that `kind: "spring"` is refused |
| Loops | A pin or a line between points on two members, solved after the tree by damped least squares. A move that cannot close is clamped back, with a sentence. | `src/assembly.ts` (`Closure`), `src/pose-loops.ts` (`solveClamped`), `docs/plan-pose-loops.md` |
| Picking points | Close a loop picks a point on each part. A click on a flat face beside a hole snaps to the hole's axis. | `src/pose-loop-pick.ts`, the Joint tool's "Close a loop" section in `src/app/pose.ts` |
| Animation | Keys set joint values. A frame is an assembly and a rigid pose per part (`Map<string, Affine>`). The crossing check reads each part's fixed triangles moved by its pose. | `src/pose-anim.ts` (`AnimationFrame`, `AnimationPart`, `sampleAnimationSteps`) |
| Pose view | One cached geometry per triangle array, placed by a matrix. A part's mesh does not change from frame to frame. | `src/pose-view.ts` (`geometryOf`) |
| Crossing checks | `interference(a, b)` takes triangles and a pose for each part, so it can take a new triangle set at every call. The hinge sweep skips pairs that move together, because rigid parts keep their fit. | `src/interference.ts`, `mcp/session/model.ts` (`model_check {interference, sweep}`) |
| Dynamics | `motion_run` runs hinges and slides under gravity, a drive torque or weight, pivot friction, clutches, an escapement, and one-loop chains. There is no spring force, no stiffness term and no cam contact. The clock-feedback plan proposed a hinge stiffness (its section 3.2); it is not built. | `src/dynamics.ts`, `src/motion.ts`, `mcp/session/motion.ts`, `docs/plan-clock-feedback.md` |
| Mechanical parts | Fasteners, fittings and pulleys are one primitive, `part`, with a `partKind`, built in Rust from tables. The mech-parts plan left springs out because "the kernel has no helix sweep". | `crates/lime-model-occt/src/tree/part.rs`, `ops.rs` (`Primitive::Part`, `Solid`), `src/model-part.ts`, `docs/plan-mech-parts.md` section 2 |
| Helix in the kernel | No helix primitive (`primitive: "helix"` is refused). A helix is built today as a `sweep` of a section along a spline through points; the wall is fitted in tiers of 12 to 192 spans, more for long spines (a twelve-turn helix took 576 spans). No build time for a helix is recorded. OCCT 8.0.2 ships a `TKHelix` toolkit that we do not link. | `crates/lime-model-occt/tests/pipe_wall_error.rs`, `tests/primitives.rs`, `ops.rs` (`Curve3D`, `SweepMode::FixedBinormal`), `docs/plan-occt-8.md` |
| Ghost meshes | The Add dialog draws a primitive's mesh in TypeScript from its numbers alone, without the engine. | `src/model-primitive.ts` (`primitiveMesh`) |
| Exports | Assembly exports (STEP, glTF, 3MF, STL, OBJ, pose sheet) are written at "now" or at an animation frame. Each part is one triangle set in its own frame. | `src/pose-export.ts`, `src/export-scope.ts` |
| Hide | Hiding a part is a view choice only. The object list says "Hidden in the view, still printed". There is no "don't print" option yet. | `src/model-hidden.ts`, `src/app/settings.ts` |
| Recipes | Recipe API 1.20: `attach`, `joint`, `hinge`, `slide`, `turn_joint`, `close_loop`, `couple_gears`, `solid_new`. `lime_recipe::mech` holds the pendulum helpers. | `crates/lime-recipe/src/lib.rs` |

The owner note from 2026-11-06 asks for a way to leave a part out of the print, separate from hiding it in the view,
with a design proposed before it is built. Section 5 connects the spring to it.

## 2. What the spring is

### Decision S1: one part, compression only, in the Model tab

Options:

- **A. A new `partKind: "spring"` on the existing `part` primitive** (the mech-parts pattern). One History step, its
  fields editable later, saved with the project, usable as a boolean tool.
- **B. A recipe or plugin** that sweeps a circle along a spline. No kernel work, but the spring is not one native part
  with fields, and the length cannot be driven without rerunning the recipe.
- **C. Pose-only geometry** (a drawn spring with no solid). It could not be printed or exported to STEP.

**Recommended: A.** The fields:

| Field | Meaning | Default |
|---|---|---|
| `wire` | wire diameter `d`, mm | 1 |
| `diameter` | mean coil diameter `D` (centre of the wire), mm. The reply also gives outside `D + d` and inside `D − d` | 10 |
| `coils` | total coils `n_t`, the coils a person counts (fractional allowed). Active coils `n` follow from the ends | 6 |
| `ends` | `open`, `closed`, or `closed-ground` | `closed-ground` |
| `hand` | `right` or `left` | `right` |
| `freeLength` | length with no load, mm | from a pitch of `max(D/3, 1.25 d)` |
| `printLength` | the length of the solid itself: `free` or a number in mm (section 5) | `free` |
| `rate` | N/mm, optional. When absent the reply gives the rate for spring steel (section 6) | none |

Why `coils` is the total: it is what a person sees and counts. The rate needs active coils, and the reply states them.

What each end type means for the geometry (the wire's centreline, `z` along the spring's axis, from 0 to `L`):

- **open**: every coil is active (`n = n_t`). The centreline rises from `d/2` to `L − d/2` at one pitch. The wire ends
  are cut square to the wire.
- **closed**: one dead coil at each end at pitch `d` (touching the next), so `n = n_t − 2`. The centreline runs from
  `d/2` to `L − d/2`. The change from the dead pitch to the active pitch is a C² smooth blend over a quarter turn
  centred at `u = 1` and `u = n_t − 1` (keeping the section 8 height table exact; the wire tip sits `0.023 (p − d)` above
  the next coil).
- **closed-ground**: as closed, but the centreline runs from 0 to `L`, and the solid is cut flat by the planes `z = 0`
  and `z = L`. Each end is then a flat seat of about half a turn.

Compression changes only the active pitch. The dead coils and their blend keep their shape, so the closed ends never
shear. That is the rule for every length the spring is drawn at.

**First scope: compression springs of constant diameter.** Later, each with its own plan: extension springs (hooks and
an initial tension), torsion springs (legs, a stiffness on a hinge, which fits the clock-feedback plan's hinge
stiffness), conical and barrel springs, and variable pitch along the active coils.

Refused, each with one sentence: `wire` or `diameter` not positive; an inside diameter below half the wire (`D < 1.5 d`:
the coil closes on its own axis); fewer than one active coil; more than 100 coils; a `freeLength` at or below the solid
height (section 8) or where the tilted coils overlap (`g = p − d/cos α ≤ 0`); a `printLength` at or below solid height,
in the tilted-coil overlap band, or longer than `freeLength`; a helix angle above 30 degrees at the free length (the
"coil" is a stretched-out wire). A spring index `D/d` outside 4 to 12 is allowed and noted: outside it, real springs are
hard to wind.

### Decision S2: how the kernel builds it

Options:

- **A. The existing `sweep` along a spline through points.** No new C++. But the spline only passes through the points,
  the wall fit takes several builds on long spines, and no build time for a helix is measured.
- **B. A new kernel path: the centreline as a curve on a cylinder.** The centreline is a 2D curve in (turn angle,
  height) laid on a cylindrical surface of radius `D/2` (exact line segments and exact C² degree-4 Bézier quarter-turn
  blends). It lies exactly on the cylinder, and its pitch law (dead coils, blend, active coils) is exact. The circle of
  the wire is swept along it with `CorrectedFrenet` (`pipe.SetMode(false)`) so the circular section stays strictly
  orthogonal to the tangent across the variable-pitch blend (a circle is invariant to twist about the tangent; a future
  non-round wire would need another frame law since `CorrectedFrenet` turns about `2π sin α` per turn against the radial
  direction). Ground ends are cut flat at `z = 0` and `z = L` via `boolean_op("common", ...)`.
- **C. OCCT 8's `TKHelix` toolkit.** It needs one more toolkit in `build.rs` and `install.py`. Whether it can build a
  variable-pitch centreline is not verified.

**Recommended: B**, with A kept as the reference in tests (both solids within 0.01 mm of each other). The spring is a
`partKind` in `crates/lime-model-occt/src/tree/part.rs`, with the new C++ in `cpp/kernel.cpp`. It is never handed to
`spec_of`, like the other parts.

## 3. How its length is set: seats in Pose

### Decision S3: two seats, on two parts

Options:

- **A. Seats.** The spring stands between a point on one part (its `from` seat) and a point on another (its `to` seat).
  Its length is the distance between them, whatever moves them: a slide, a hinge, a loop, a coupled train.
- **B. A joint-like element coupled to one slide.** The length is the installed length minus the slide's travel times a
  ratio. It is simpler, but it only covers a spring whose seat rides on one slide, and it says nothing about where the
  spring stands.

**Recommended: A.** Seats follow any mechanism, and they also place the spring.

### Data

```ts
interface SpringSeats {
  id: string;
  /** The spring part: a member of this assembly with no joint and no children. */
  spring: string;
  /** Its base (z = 0) sits on this member's point, in that member's part frame. */
  from: { member: string; at: Vec3 };
  /** Its top (z = L) sits on this member's point. */
  to: { member: string; at: Vec3 };
  /** Optional seated axis and X vector in `from`'s part frame so the coils tilt without spinning. */
  basis?: { axis: Vec3; x: Vec3 };
}
interface Assembly { /* as now */ springs?: SpringSeats[] }
```

The spring part is a member whose parent is the `from` member. Its pose is not typed: the solve sets it. Its base is on
the `from` point, and its axis points at the `to` point. Its turn about its own axis is kept from when it was seated:
each solve turns the axis by the smallest rotation from the seated axis, so the coils do not spin as the spring moves.

`springs` is saved on the assembly beside `couplings` and `closures`. The project version stays 4. An older app ignores
the field and keeps the spring as a fixed member where it last stood. `readAssemblies` (`src/assembly.ts`) drops a row
whose spring or seat member is gone, as it drops a loop.

Recorded in milestone 4: a seat picked on a face in Pose also keeps that face's normal, `from.normal` and `to.normal`
(optional, in the member's part frame), so the lean line below is said on the panel for as long as the seat leans, and
after the project is opened again. A seat given by numbers (`model_place {spring}`) has none.

### Solve

After the tree, the couplings and the loops, each spring row is read: `L = |to − from|` in model space. Springs never
move other parts in this version: they carry no force (section 6).

The **stop length** is the larger of the solid height (section 8) and the length where the tilted active coils first
touch (`springMinClearLength`, the overlap limit of section 2). For most springs the two read the same to 0.01 mm (the
valve spring stops at 9.004 mm and is solid at 9.00); on a squat spring of many coils the stop can be up to about 2 mm
above the solid height (over 2 mm for 100 coils at index 1.5).

- **Between the stop length and the free length:** the spring is drawn at `L`.
- **At or below the stop length** (coils touching): this is a stop, like a joint limit. The move that asked for it is
  clamped back by bisection to the last value where `L` is at least the stop length, the way a loop that cannot close
  is clamped (`solveClamped` in `src/pose-loops.ts`). The sentence: "Valve spring is solid at 9.00 mm: Tappet stops at
  12.00 mm.", or, when the stop reads above the solid height, "Spring's coils touch at 100.30 mm, before its solid
  height 98.00 mm: ...". Coils are never drawn crossing.
- **Below the minimum working length** (solid height plus a margin, section 8) but above the stop: drawn, with a warning.
- **Longer than the free length:** a compression spring is not fixed to its seats. It stays at its free length on its
  `from` seat, and the gap to the `to` seat is reported: "Valve spring is free: 1.20 mm off Retainer." It is never
  stretched.
- **Seats that tilt:** the spring is always drawn straight between the two points. If the seats were picked on flat
  faces whose normals are more than 3 degrees off the spring's axis, the line says so ("Valve spring leans 4.2° on
  Retainer: a real spring bows"). Bowing and buckling are not drawn.

Recorded 2026-12-01: the stop length follows from decision S3 (question 11.2, answer a) and the rule that coils are never
drawn crossing; it is how that answer is applied, not another answer, and the owner was told. Between the solid height
and the coil-touch length the spring could only be drawn with its coils crossing or standing taller than its seats, by
more than the mesh tolerance on a squat spring. Replies give both: `solidHeight` (section 8) and `stopMm`. A move that
would carry a seat past the stop and out the other side (a hinge turned far, a slide typed past it, a fast animation
key) is stopped at the stop too: when a seat moves, relative to the other, farther than it stood from the stop, the move
is scanned in steps of about half the stop before the bisection.

Where it runs: everywhere a loop is solved (the Turn drag, the Angle and Travel fields, Reach, `model_place {angle |
travel}`, `sampleAnimationSteps` per frame, and loading), and, in the window, on every other move of a seat: a ball
drag, the Move tool, Until and From contact, Rest, a joint's fields, Close loop and Link (`src/pose-spring-moves.ts`,
the same solver as the MCP server). An edit with no value to bisect (a joint's pivot or axis, Close loop) is refused
with the sentence when it would close a spring past its stop. In an animation a frame past the stop is held there, like
a joint at its limit: the key that asked for it lists the spring in `clamped`, and one warning says from which frame
and line, and where the driver stops ("Valve spring is solid at 9.00 mm from frame 5: Tappet stops at 12.00 mm.").

Rules:

- A spring is never keyed or turned: "Valve spring follows its seats: key Tappet." in an animation, and "…: slide
  Tappet." (or "turn Tappet." for a driver on a hinge) for a turn or travel by hand (`springKeySentence`, contexts `key`
  and `drive`; the second since 2026-12-02).
- The spring member has no joint and no children. Giving it either is refused, and nothing changes: "Valve spring
  follows its seats: remove its seats to give it a joint." and "Valve spring follows its seats: remove its seats before
  you link a part to it." (`springKeySentence`, contexts `joint` and `child`), in the window (Joint select, Link, Attach)
  and over MCP (`model_place {joint}`, `model_place {to: spring}`, `model_place {objects, to: spring}`, `assembly_link`)
  alike. *Decided 2026-12-02 ("Refuse everywhere"): until then MCP dropped the seats with a line, and a link onto a
  seated spring dropped them in both.*
- Seats are still dropped, with a line that says so, where keeping them cannot be right: the spring part is removed or
  taken out of the assembly, it is edited into a part that is no longer a spring ("Dropped spring seats on Valve spring
  because it is no longer a spring."), or it is made the assembly's root (`model_place {root: true}`: "because the root
  cannot be a seated spring"). `spring: {remove: true}` drops them on request.
- A seat on a part that is not in the spring's assembly, or both seats on one part, is refused (section 7).

## 4. How it is drawn per frame

### Decision S4: a mesh made from the spring's numbers at each length

Options:

| Option | What it costs | What it gets wrong |
|---|---|---|
| **A. Rebuild the exact solid every frame** | One kernel sweep per frame. No helix build time is recorded. The wall fit runs up to five or more builds on long spines (`pipe_wall_error.rs`). An estimate of 0.3 to 3 s a spring, not verified, gives minutes for a 90-frame animation. | Nothing, but it is far too slow for dragging. |
| **B. Deform one stored mesh along the axis** (scale the pitch, keep the ends) | Cheap. | A plain scale along the axis squashes the wire's round section and shears the closed ends. Keeping the ends means remapping every vertex by its turn angle, which is option C with extra steps. |
| **C. Mesh the spring again from its numbers at the new length** | A tube along the same centreline formula the kernel uses: about 48 segments a turn and 12 around the wire, so about 11,500 triangles for a ten-coil spring. Measured ~4.1 ms per rebuild for 10 closed-ground coils (52 ms for 100 coils) in Node/V8. Cached by length rounded to 0.01 mm. | It is a mesh, within the chord tolerance of the exact solid. |
| **D. Instanced coils** (the session's tilted rings) | Cheap. | Steps or gaps at each seam. It is not a helix. |

**Recommended: C.** One TypeScript module, the spring mesher, builds the closed triangle mesh of a spring at any length
from its fields: the same centreline as the kernel (dead coils, blend, active pitch), and for ground ends, the tube cut
by the two end planes with flat caps. The Add dialog's ghost uses it too, so there is one formula in TypeScript and one
in the kernel, and a test keeps them together (section 9, milestone 1).

What each place sees:

| Place | What it shows |
|---|---|
| Model tab | The exact kernel solid at its print length (section 5). Model shapes one part; it never shows a seated length. |
| Pose view, dragging and playback | The mesher's mesh at the solved length of each frame. The view keeps one geometry per cached length instead of one per part (`src/pose-view.ts`). |
| Renders and animation GIFs (`render`, `pose_animate`) | The same mesh, at each frame's length (`posedPositions` in `mcp/session/shared.ts` takes the per-frame triangles). |
| Crossing checks (`pose_animate`, `model_check {interference}`, `model_check {sweep}`) | The mesher's mesh at the length of that pose or frame. The sweep's rule that two parts moving together keep their fit does not hold for a spring, so every pair with a spring is checked. Ground ends sitting on flat seats read as touching, not crossing. The spring's own coils are never checked against each other by mesh: the solid-height rule (section 3) keeps them apart. |
| `model_check {interference, exact}` | The kernel's check needs a solid, so the spring is built once at that length and cached for the call. |
| `model_check` printability (overhangs, thin walls) | The solid at its print length, as for any part. |
| Prepare and Preview | The solid at its print length, laid out to print, and its slice. |

`animationStale` (`src/pose-anim.ts`) compares part points to know when an animation is out of date. It keeps comparing
the spring's print-length mesh and its fields, not the per-frame meshes.

Recorded in milestone 4 (how, not what):

- A frame keeps only each spring's length; the mesh is made when the frame is drawn or checked, through a cache capped by
  bytes (the window 24 MB, the view's GPU geometry 48 MB and disposed when evicted, the sampler's check 16 MB, the MCP
  server 32 MB), so a long animation or a 100-coil spring holds no mesh per frame.
- While a drag or a playback is on, the view draws a cheaper mesh (24 segments a turn, 8 round the wire); the full mesh
  comes back when the drag ends. The animation's crossing check works out a spring's box from its numbers (a cylinder of
  its outside diameter and its length) and meshes it, with the cheaper mesh, only when that box meets another part's.
- The mesher's ground-end cap can stall on a degenerate cut: a length that does not mesh is tried 0.01 and 0.02 mm either
  side. If none does, the part's own print-length mesh is drawn, one line says so ("Valve spring is drawn at its print
  length: its mesh at 13.27 mm did not build."), and that spring is left out of every crossing verdict there.
- A spring and a part its seats are on touch by construction: its ground end rests on the seat face, and a seat that tilts
  a little digs it in, which the lean line says. Such a pair is still checked, as the table above says, and counts as a
  crossing only deeper than half the wire plus the mesh tolerance: a seat part pushed through the coils, or a bore wall
  the spring is driven into, is found.
- The exact check's solid at a length stands on z = 0 like the mesher's mesh, built from the spring's numbers with that
  length as its print length (kept just above the stop), in a history of its own; a sweep closes a spring's history when
  its length changes, and every one is closed after the call. Assembly exports at a pose's length (milestone 5) build the
  same way.
- The window checks a project opened from disk at its springs' lengths before Pose is ever opened: the spring solver is a
  chunk of its own that the clash list loads on first need (`src/app/spring-solver.ts`).

![A valve spring seated between a block and a retainer, the valve keyed 8 mm open and shut](screenshots/clip-valve-spring.gif)

Milestone 4's valve cycle, made by `tools/readme-media/mcp-media.ts` (`LIME_MEDIA_ONLY=valve-spring`).

## 5. What prints and exports

### Decision S5: the solid is the print length; assembly exports use the pose's length

The interaction model says Pose never changes a solid's shape. So the solid in Model stays at one length, the print
length, and the length Pose solves is design-space state, like a joint angle.

| Output | Spring length | Why |
|---|---|---|
| Slice, 3MF of the print layout, Prepare, Preview | `printLength`: the free length by default, or a typed number | A spring is wound and printed unloaded. A typed length lets a person print a "model" spring at its installed length to fit a display assembly. |
| Export of the selected part (STEP, STL, 3MF, OBJ, glTF) | `printLength` | It is the part as modelled. |
| Export of an assembly or the plate assembled, at "now" or at a frame (STEP, 3MF, STL, OBJ, glTF, pose sheet) | the solved length at that pose | The export must look like the assembly. STEP needs the exact solid, so each distinct length is built once at export time. The mesh formats use the kernel mesh of that build. |
| glTF animation (kept frames) | the "now" length, held for every frame | glTF moves nodes rigidly. Morph targets could show it compressing; that is later. The export reply says so. |
| Pose sheet | each frame's length and force | It already records each frame's joint values. |

Recorded 2026-12-02 (milestone 5): every length, the print length included, is built the same way, from the spring's
numbers through `springRootAt` (its length rounded down to 0.01 mm, kept just above its stop), so one frame serves every
length, and a mesh that does not build stops the export with a sentence. Two more rules were choices made during
milestone 5, not answers of section 11, and wait for the owner's confirmation; the code does them now:

- A spring whose seats stand closer than its stop (a parameter moved a seat) is written at its stop, as `model_check`
  draws it, running into its seats, with one line in the reply and the pose sheet. The alternative was to refuse the
  export with that sentence.
- A spring part with Model steps after its spring root (a cut, a fillet) is written in an assembly export from its spring
  numbers, without those steps, with a line saying so; a part export and the print layout keep them. The alternative was
  to apply the later steps to the spring at that length.

The Model panel's spring fields include "Print length: Free | Typed" and a button, "Use current length", that copies
the seated length into the typed number once. The print layout never changes by itself when someone drags the tappet.

### Printing it, plainly

A printed coil spring is not a working valve spring. PLA creeps under a steady load and loses its preload in days, and
a printed wire breaks along its layer lines long before steel would. Printed standing on its axis, the wire runs almost
level, so every coil needs support. A printed spring is useful as a model of the spring, to check fits, or, in PETG,
nylon or TPU, as a light return spring, without any force figure from this app. The panel line and the guide say this
in one sentence.

### Decision S6: "Don't print" by default

A spring in an engine model is usually bought, not printed. Options:

- **A. Build the general "Don't print" option first** (the owner's note after 5.9.1): a per-part toggle in Prepare's
  object list, separate from the view-only eye. Slicing and the print-layout exports leave the part out, and the
  project saves the flag. A new spring is created with "Don't print" on and the line "Springs are usually bought: turn
  on Print to slice it."
- **B. A spring-only flag.** Faster, but it is the general option in a narrower form, and it would be built twice.
- **C. Print it like any part**, with a note in Prepare.

**Recommended: A**, as its own short plan, since the owner asked for that design to be proposed before it is built.
Until it lands, the spring ships with C. Section 10 asks this question.

**Built:** A, from `docs/plan-dont-print.md` (P1 the switch on any part, P2 new springs start with it on). The row says
"Usually bought, so it is not printed."

## 6. Force (optional in the first version)

`motion_run` has no stiffness term, and it cannot drive a valve: there is no cam contact in the app, so the tappet's
lift comes from animation keys, not from a cam turning. Valve float cannot be simulated, and this plan does not promise
it.

### Decision S7: report the rate and the force; no force in `motion_run`

- The rate is `k = G d⁴ / (8 D³ n)`, with `G` for spring steel (79.3 GPa) unless `rate` is typed. The reply says which.
- The force at a length is `F = k (freeLength − L)`. The preload is that force at the installed length.
- The Pose line, the `model_place` reply and the pose sheet show both. No force is given for a printed spring: a rate
  for PLA, layered and creeping, would be a confident wrong number.
- `motion_run` on an assembly with a seated spring runs as today, and its note says "Springs carry no force in a run".

Later, its own plan: a spring force between its two seats in `src/dynamics.ts`, one term in the force and one in the
potential on the joints that move the seats. That is the same change as the clock-feedback hinge stiffness, and it
should be built once, with it. A cam contact is a separate plan again.

## 7. The six questions

| # | Question | Answer |
|---|---|---|
| 1 | Which stage? | Two jobs, two stages. **Model** shapes the spring: wire, diameter, coils, ends, free length, print length. **Pose** seats it between two parts and solves its length (design space). |
| 2 | Its one home? | Model: **New solid → Part → Spring** (the Add dialog in `src/app/model/markup.ts`). Pose: a **"Seat a spring"** section in the **Joint** tool, beside "Close a loop", picking the `from` and `to` points the way Close a loop picks them (with its hole snapping, `src/pose-loop-pick.ts`). Selecting a spring in Pose shows its seats and its line in the panel; the panel's Edit button opens the Joint tool with them filled in. |
| 3 | Its command? | Model: none new. It is `model-new` (Shift+N), with "spring" added to its keywords so the palette finds it. Pose: `pose-seat-spring`, label "Seat spring", group Tools, no key (J opens the Joint tool, as for Close loop). |
| 4 | When can it not run? | "Seat spring" is shown disabled, with its reason in the tip, when: no part is selected ("Select a spring part."); the part is not a spring ("Valve is not a spring: make one with New solid → Part → Spring."); it has a joint or children ("Valve spring turns on a hinge: a seated spring has no joint."); it is in no assembly and no seat part is either ("Link the parts first: the seats must be in one assembly."). Picking a second point on the same part as the first is refused in the status line. |
| 5 | Its word? | **spring** for the part (label "Spring", `partKind: "spring"`, the guide's section), and **seat** for each end (the panel's "Seat spring", MCP `model_place {spring: {from, to, ...}}`, recipe `spring_seat`). The code's field is `springs`, the same word. |
| 6 | How is it undone? | Making the spring is one Model History step (Ctrl+Z in Model). Seating it, editing its seats, or removing them is one Pose step (Ctrl+Z in Pose, `plate_undo` over MCP). A drag that compresses it is one step, as now. |

## 8. Sizing

Symbols: `d` wire, `D` mean diameter, `n_t` total coils, `n` active coils, `L` length, `p` active pitch, `L0` free
length.

| Ends | Active coils `n` | Solid height `Hs` | Length at pitch `p` | Pitch at length `L` |
|---|---|---|---|---|
| open | `n_t` | `(n_t + 1) d` | `n p + d` | `(L − d) / n` |
| closed | `n_t − 2` | `(n_t + 1) d` | `n p + 3 d` | `(L − 3d) / n` |
| closed-ground | `n_t − 2` | `n_t d` | `n p + 2 d` | `(L − 2d) / n` |

- **Gap between coils** at a length: `g = p − d / cos α`, where `tan α = p / (π D)` is the helix angle. At the
  solid height the standard formula takes the gap to zero with `cos α = 1`. Under 10 degrees the two differ by under
  1.6 %; the gap line uses the exact form, and the solve stops at the stop length (section 3), the larger of the solid
  height and the length where the exact gap reaches zero.
- **Minimum working length:** `Lmin = Hs + n c`, with a margin `c` per active coil, 0.1 `d` by default. Below it the
  spring is drawn with a warning; at the stop length (`Hs`, or the coil-touch length when that is longer, section 3) it
  stops the mechanism.
- **Minimum installed length for a lift `h`:** `Linstalled ≥ Lmin + h`.
- **Rate and force:** section 6.

The session's valve spring as a true helix: `d` 1.8 mm, `D` 15 mm (the 7.5 mm radius), five coils with closed and
ground ends, so three active.

- `Hs = 5 × 1.8 = 9.00 mm`; `Lmin = 9.00 + 3 × 0.18 = 9.54 mm`.
- For 7 mm of lift: installed at least `16.54 mm`. The tilted-ring rule needed about 18 mm, because each tilted ring
  spans more height than a helix coil.
- With a free length of 24 mm, installed at 21 mm: pitch 5.80 mm, gap 3.99 mm, 3.00 mm compressed. At full lift
  (14 mm): pitch 3.47 mm, gap 1.66 mm, 4.46 mm of travel left before the minimum working length.
- In steel: `k = 79,300 × 1.8⁴ / (8 × 15³ × 3) = 10.28 N/mm`; 30.8 N installed, 102.8 N at full lift.

Where the app reports it:

- **Model panel and the Add dialog:** active coils, solid height, minimum working length, pitch and helix angle at the
  free length, outside and inside diameter, index `D/d`, and the steel rate.
- **Pose panel, on the selected spring:** its length, how far it is compressed, the gap between coils, the travel left
  to the minimum working length, and the force. Amber below the minimum working length.
- **MCP replies:** `solid_new` gives the sizing numbers. `model_place {spring}` and every `model_place {angle | travel}`
  that moves a seated spring give its line. `pose_animate` gives each spring's shortest length over the animation and
  warns below the minimum working length: "Valve spring closes to 9.30 mm at frame 36, under its minimum working length
  9.54 mm."
- **Recipes:** `lime_recipe::mech` gains `spring_solid_height`, `spring_pitch`, `spring_min_length`,
  `spring_min_installed` and `spring_rate`, with the same numbers as the TypeScript (a test compares them, as
  `mcp/recipe-mech.test.ts` does for the pendulum).

## 9. MCP and recipes

### Making the spring

`solid_new` takes the new kind on the `part` primitive. No new tool.

```json
{ "tool": "solid_new", "args": { "primitive": "part", "partKind": "spring", "name": "Valve spring",
  "wire": 1.8, "diameter": 15, "coils": 5, "ends": "closed-ground", "freeLength": 24 } }
```

Reply (shortened):

```json
{ "object": "obj_12", "name": "Valve spring",
  "spring": { "active": 3, "solidHeight": 9.0, "minLength": 9.54, "pitch": 6.8, "helixDeg": 8.2,
              "outside": 16.8, "inside": 13.2, "index": 8.33, "rate": 10.28, "rateFrom": "steel",
              "printLength": 24.0 },
  "note": "Valve spring: 5 coils of 1.8 mm wire, 3 active, solid at 9.00 mm. Printed at its free length, 24.00 mm. A printed spring is a model of the spring, not a working one." }
```

### Seating it

A field `spring` on `model_place`, beside `loop` and `couple`. `object` is the spring.

```json
{ "tool": "model_place", "args": { "object": "Valve spring",
  "spring": { "from": "Block", "fromAt": [0, 0, 32], "to": "Retainer", "toAt": [0, 0, 2] } } }
```

Reply:

```json
{ "spring": { "id": "spr_1", "object": "Valve spring", "from": "Block", "to": "Retainer",
              "length": 21.0, "freeLength": 24.0, "solidHeight": 9.0, "minLength": 9.54,
              "pitch": 5.8, "coilGap": 3.99, "travelLeft": 11.46, "force": 30.8, "rateFrom": "steel" },
  "note": "Valve spring sits between Block and Retainer at 21.00 mm, 3.00 mm compressed (30.8 N in steel). It can close 11.46 mm more before its minimum working length; it is solid at 9.00 mm." }
```

`spring: {remove: true}` drops the seats. Moving a part that carries a seat replies `springs`, one line per spring it
moved. A turn clamped by a spring replies `stopped` with the sentence, as a ratchet's stop does today.

Refusals, each a refusal that changes nothing:

| Case | Sentence |
|---|---|
| The part is not a spring | "Valve is not a spring: solid_new {primitive: \"part\", partKind: \"spring\"} makes one." |
| Free length at or below solid height (`solid_new`) | "5 coils of 1.8 mm wire with closed, ground ends are solid at 9.00 mm: give a free length above that." |
| Both seats on one part | "Both seats are on Block: a spring stands between two parts." |
| A seat on the spring itself | "A seat is on another part, not on Valve spring." |
| Seats in no one assembly | "Block and Retainer are in no one assembly: link them first (model_place {to})." |
| Seats closer than the solid height where the parts stand | "Block and Retainer stand 8.20 mm apart here; Valve spring is solid at 9.00 mm." |
| The spring has a joint or children | "Valve spring turns on a hinge: a seated spring has no joint." |
| Giving a seated spring a joint (`model_place {joint}`), decided 2026-12-02 | "Valve spring follows its seats: remove its seats to give it a joint." |
| Linking a part onto a seated spring (`model_place {to}`, `{objects, to}`, `assembly_link`), decided 2026-12-02 | "Valve spring follows its seats: remove its seats before you link a part to it." |
| Keying a seated spring (`pose_animate`) | "Valve spring follows its seats: key Tappet." |
| Turning or sliding a seated spring by hand (`model_place {angle}`, `{travel}`), changed 2026-12-02 | "Valve spring follows its seats: slide Tappet." for a driver on a slide, "…: turn Tappet." for one on a hinge. *Until 2026-12-02 this said "key Tappet.", the animation word, to a person posing by hand (spring follow-ups).* |

Seats farther apart than the free length are not refused: the spring is free, and the reply gives the gap.

### Guide text

`guide {topic: "ops", section: "part"}` gains the spring's fields and the sizing table. `guide {kind: "pose"}` gains a
short section:

> **Springs.** A spring part (`partKind: "spring"`) stands between a seat on one part and a seat on another:
> `model_place {object: spring, spring: {from, fromAt, to, toAt}}`. Its length follows the seats as the mechanism moves.
> It stops a move at its stop and warns below its minimum working length. It is never keyed: key what moves
> its seats. It is printed at its print length (its free length unless typed), and assembly exports show it at the
> pose's length. It carries no force in `motion_run`.

`docs/mcp-server.md` and the `/lime-slice` skill get the same sentences.

### An engine valve spring in a few calls

With a block (fixed root), a valve on a slide, a retainer seated on the valve without a joint, and a tappet on a slide
coupled to the valve at a ratio of 1:

1. `solid_new` the spring (above).
2. `model_place {object: "Valve spring", spring: {...}}`.
3. Key the tappet in `pose_animate`. The valve follows by its coupling, the retainer with the valve, and the spring
   between the block's guide boss and the retainer.

### Recipes (API 1.21)

```rust
let spring = s.solid_new(ops::spring(1.8, 15.0, 5.0, "closed-ground", 24.0))?;
s.spring_seat(&spring, &block, [0.0, 0.0, 32.0], &retainer, [0.0, 0.0, 2.0])?;
let lmin = mech::spring_min_installed(1.8, 5.0, "closed-ground", 7.0); // 16.54
```

`ops::spring` builds the `solid_new` arguments (`coils` an `f64`, as the kernel takes a fractional count),
`Session::spring_seat` sends `model_place {spring}` and answers the tool's reply, and the `mech` functions are section 8's,
with the margin as `SPRING_MARGIN_PER_COIL`; an `ends` other than the three stops the recipe with one sentence.
`mcp/recipe-api.test.ts` fails if any is missing from the guide's `api` section.

## 10. Milestones

Each is its own PR into `main`, with this plan as its spec.

| # | What | Proof | Size |
|---|---|---|---|
| 1 | **Done, #972.** **The spring solid.** `partKind: "spring"` in the kernel (section 2, option B), `solid_new` and its refusals, the sizing numbers in the reply, the guide's part table. The TypeScript spring mesher. Measure and record the kernel's build time for 3, 10 and 30 coils. | Kernel tests: the volume of an open spring against the wire's cross-section times its centreline length; a ground spring's box is exactly `L` tall with flat faces at both ends; the sweep-along-points solid within 0.01 mm. Mesher test: its mesh within the chord tolerance of the kernel solid at five lengths. MCP test with the refusals. | large |
| 2 | **Done, #974.** **Spring in the Model window.** Add dialog entry with fields, the ghost from the mesher, Edit step, the sizing lines, print length with "Use current length". | e2e in `test:smoke`: make a spring, edit its coils, undo. Screenshot in the owner's dark 1440×1000 view. | medium |
| 3 | **Done, #975.** **Seats and the solve.** `Assembly.springs`, read and save, the solve after loops (MCP moves, Reach, contact, parameters), the clamp at solid height, the free gap, `model_place {spring}` and `springs` and `stopped` in replies, keying refused, drop rules, `plate_undo`. | Unit tests in `src/` for the solve and clamp. `mcp/springs.test.ts` with the fake engine: seat, drive the tappet, clamp, remove, undo, save and reopen. | medium |
| 4 | **Done, #976.** **Seats in Pose, drawn per frame.** The Joint tool's "Seat a spring" section and its command, per-length geometry in the Pose view, the sampler's per-frame spring solve and meshes, seat-face tilt warning (> 3°), `pose_animate` shortest-length warning and `model_check` crossings with spring meshes, the Pose panel line. | e2e: seat a spring between two parts, drag the slide (length changes, stop at solid height), play an animation. A GIF of the valve cycle. | medium to large |
| 5 | **Done, #977.** **Exports.** Assembly exports at the pose's length (STEP built per length), print length for part scope and the print layout, the glTF note, the pose sheet's lengths and forces. | `mcp/pose-export.test.ts` cases: STEP at two frames has two different spring heights; the print-layout 3MF has the free length. | medium |
| 6 | **#978.** **Recipes and a sample.** API 1.21 (`ops::spring`, `spring_seat`, the `mech` functions), a generic valve-train fixture (block, valve, retainer, tappet, spring) built by a script in `e2e/fixtures/valve-spring/`, and `samples/recipes/valve_spring.rs`. | The recipe runs under lust and rustc with the same calls; the fixture's animation has no crossing and the spring never goes under its minimum length. | small to medium |

Milestone 1 checks the drawing decision with numbers. If the kernel builds a ten-coil spring in well under 50 ms, the
Pose view could show the exact solid once a drag stops, and this plan is updated before milestone 4.

Out of scope: spring force in `motion_run`; cams and valve float; extension, torsion, conical and barrel springs;
bowing and buckling; stress and fatigue in the wire; a glTF that compresses; a "Don't print" option (its own plan,
section 5).

**Not built** (7.10.0 ships without these; each needs its own plan):

- A spring force in motion runs: `motion_run` carries no spring force, and forces are reported from the rate, never
  simulated (S7). It belongs with the clock-feedback hinge stiffness.
- Extension, torsion, conical and barrel springs, and variable pitch: only compression springs of one diameter are parts.
  The shipped lesson -35 keeps the coil-by-coil coupling for an extension or conical spring.
- "Don't print" was not in 7.10.0. It is built since (`docs/plan-dont-print.md`), and a new spring starts with it on.
- A glTF that compresses: an animated glb holds each spring at its now length.
- Bowing and buckling under tilted seats (only the lean line), and stress or fatigue in the wire.

## 11. Questions for the owner

**Decided 2026-12-01:** the owner agreed with the recommended answer to all six. They are (a) for each of 1 to 6, with
4(c) until the general "Don't print" option lands.

1. **How the spring's length is set.** (a) Seats on two parts, (b) a coupling to one slide. **Recommended: (a)**: it
   follows any mechanism, and it also places the spring.
2. **What happens at the coils' solid height.** (a) The spring stops the mechanism there, like a joint limit, with a
   sentence; warn below the minimum working length. (b) Never stop anything: draw the spring solid and report a
   crossing. **Recommended: (a)**: a real spring does stop the valve, and nothing is ever drawn through itself.
   Recorded 2026-12-01 (follows from this answer and the no-crossing rule; the owner was told): "there" is the stop
   length of section 3, the solid height or, when longer, the length where the tilted coils touch, up to about 2 mm
   above the solid height on a squat spring of many coils.
3. **What length prints.** (a) The free length by default, with a typed length and "Use current length". (b) The
   length at the assembly's current pose. **Recommended: (a)**: the print layout does not change when someone drags a
   part, and Pose never changes a solid.
4. **Don't print by default.** (a) Build the general "Don't print" option first, from its own short plan, and create
   springs with it on. (b) A spring-only flag. (c) Print springs like any part, with a note. **Recommended: (a)**, with
   (c) until it lands.
5. **Forces in the first version.** (a) Report the rate (steel unless typed) and the force at each length, with no
   force in `motion_run`. (b) Geometry only, no numbers. (c) A spring force in `motion_run` now. **Recommended: (a)**:
   the numbers size a real spring; a force in runs belongs with the hinge stiffness plan, and cannot drive a valve
   without a cam.
6. **The margin above solid height.** (a) 0.1 `d` per active coil. (b) 15 % of the spring's working travel. (c) None.
   **Recommended: (a)**: it is easy to state, and it gives 0.54 mm on the valve spring above.

## 12. Verified in Milestone 1 & still not verified

**Verified in Milestone 1 (Windows, OCCT 8.0.2, release build, single-threaded, avg of 3 runs after warmup, including
`0.05 mm` tessellation and `describe`):**

- **Kernel build times** (`d = 1.5 mm`, `D = 12 mm`):
  - `open`: 3 coils **25.6 ms**, 10 coils **55.8 ms**, 30 coils **162.8 ms**.
  - `closed-ground`: 3 coils **60.2 ms**, 10 coils **92.1 ms**, 30 coils **230.9 ms**.
  - Because a 10-coil `closed-ground` spring takes ~92 ms (not well under 50 ms), Decision S4 Option C stands.
- **OCCT 8.0.2 `TKHelix`**: not built/installed in the OCCT 8.0.2 tree; `GeomEval_CircularHelixCurve` is constant-pitch
  only and `Transform` throws `Standard_NotImplemented`. Decision S2 Option B stands.
- **Spring mesher speed**: 10-coil `closed-ground` spring (`48` seg/turn × `12` around wire, 11,572 triangles) measures
  **~4.1 ms/frame** in Node (building into `number[]` then `Float32Array.from`), slower than the initial "< 1 ms" guess
  but well within interactive dragging budgets when cached by length rounded to 0.01 mm.

**Still not verified:**

- The per-length cost of the Pose view's edge lines (`sharpEdges` per new geometry).
- Whether Prepare's lay flat picks a ground end, and how the slicer's supports behave between coils.
- How the `export` tool's assembly STEP shares one part shape across members; a spring at two lengths in one STEP needs
  two shapes. Verified in milestone 5 (2026-12-02, `mcp/pose-export.test.ts` on OCCT 8.0.2): two springs at 21 and
  16 mm are two AP242 products and re-import at those heights, STEP at two animation frames re-imports at two heights,
  and the print-layout 3MF keeps the 24 mm free length while the pose compresses them.

**Verified in milestone 6 (2026-12-02):** `samples/recipes/valve_spring.rs` built by lust and by rustc sends the same 16
calls and metrics through an MCP session, which are the calls of `e2e/fixtures/valve-spring/valve-spring.json`. Replayed
on OCCT 8.0.2, the valve train has no crossing at rest (and the same calls without the block's bore do), and its
animation (the tappet keyed 7 mm open and shut) has no crossing on any frame, with the spring closing to 14.00 mm, above
its 9.54 mm minimum working length (`mcp/valve-spring.test.ts`). Locally with lust 0.3.1; CI's pinned lust is 0.4.1.
