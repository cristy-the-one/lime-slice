# Plan: helper needles under floating features

Status: plan, for review. Written 2026-12-01 against `main` at `3ca977f1` (the merge of #964, the spring plan). Docs
only: no code, no tests and no version bump with this plan.

## Why

The owner: "consider using helper pins/needles as standard".

A session that designed a print-in-place fidget toy had two flat spiral springs that start about 2 mm above an open
hole, with nothing under them. It held them by hand, in the model, and the print worked:

- 52 thin tapered cones stood on the bed, radius 0.35 mm at the bed and 0.18 mm at the tip.
- They were spaced about 1.2 mm apart along both spirals (spiral radius 3.2 to 8.0 mm).
- Each tip went 0.05 mm into the spring, so the cones were part of the solid.
- They were added in one combined fuse, and every cone joined.
- After printing they were snapped off.

These are **needles**: thin cones from the bed (or from a part below) up to the underside of a floating feature. Each
touches the feature by a hair and is snapped off afterwards. Unlike generated supports, a person places them where they
know the part needs holding, and they touch the part with no gap.

Two more facts from the same sessions:

- **The slice's "unheld" total did not change after the needles were added.** A separate investigation is looking at
  that measure. This plan does not investigate it; section 6 says what it needs from it.
- **On the owner's 45° belt printer, generated supports did not hold long spans.** The lesson from that print was
  "design belt overhangs out ... do not rely on supports". The project's top support problem is the same family: belt
  tree supports that float, and too few tips reaching the part.

Needles are a small, sure tool for one job: a narrow feature (a wire, a strip, a lip, a thin arm) that floats a few
millimetres above the bed or above another part. They are not a replacement for supports under wide faces.

This plan says what a needle is and where it lives, how it is placed (on a flat bed and on the belt), its shape and
print settings, how the checks see it, and what "as standard" should mean. It answers the six questions in `CLAUDE.md`
("Where a feature goes").

## 1. What exists today (read on `3ca977f1`)

| Area | What the code does | Where |
|---|---|---|
| Generated supports | Two styles, grid and tree (tree is the default style; supports are off by default). Demand is the part of a layer that sticks out past the layer below at the support angle (45°), plus islands. A Z gap (the layer height, at least 0.12 mm) and an XY gap (0.55 mm) keep supports off the part, and 3 interface layers sit under it. Tips are 0.8 mm across. | `crates/lime-slice-core/src/support.rs` (`Supports::build_with`, `overhang_at`, `unsupported_islands`), `slice/supports.rs` (`plan_supports`), `slice/assemble.rs` (`support_z_gap`), `slice/settings.rs` (`SliceSettings::default`), `src/presets.ts` (`DEFAULT_PRESET`) |
| Supports on the belt | The overhang test runs in the tilted slice frame. Trunks fall plumb to the belt (`FloorPlane::fall`: "gravity is normal to the belt"), and their feet are filled on the belt. With floor supports off, the belt forces supports off. | `support.rs` (`FloorPlane`), `support/tree.rs` (`belt_feet`), `slice/belt.rs`, `src/belt.ts` (`beltSliceField`) |
| Painted supports | Enforce and block disks, stored on the plate object in the part's own frame (`supportPaint`), sent to the engine as `support_paint`. Up to 20,000 disks. | `src/support-paint.ts`, `src/plate.ts` (`PlateObject`), `support/paint.rs` |
| Sliced support trees | Read, prune, regrow and grow branches after slicing. MCP `support_trees`, `support_edit`, `paint_supports`, `paint_list`, `paint_clear`. | `support/edit.rs`, `mcp/session/paint.ts`, `mcp/schema.ts` |
| How supports print | `PathKind::Support` and `SupportInterface`. Speed is the printer's support speed, or 0.62 × print speed (18 to 80 mm/s). "Print supports gently" (off) caps them at 40 mm/s and retracts when leaving a support. The support fan is its own setting. In each layer, supports print before the part. | `toolpath.rs`, `strategy.rs` (`support_speed`), `slice/supports.rs`, `gcode.rs`, `slice/assemble.rs` (`assemble`) |
| Model check | Read from the part's faces, not from a slice: overhang area and regions, ceilings (flat faces pointing down), islands (shells that float, with `floatsMm`), thin walls and fit. On a belt, the build direction is `(0, −sin α, cos α)`. | `src/modeling/inspect.ts` (`printCheck`), `src/model-check.ts` (`assembleCheck`), `src/model-check-worker.ts` |
| Check in Prepare (#947) | The same rows in Prepare, with one fix button on each bad row: overhang and ceiling → Paint supports, island → Rotate, fit → Scale, thin → Split to print. Command `model-check`, "Check", Shift+K. | `src/ui/model-check-panel.ts` (`FIX`, `openFix`), `src/ui/commands.ts` |
| The slice's hold measure | The part-hold audit samples each part bead every 0.2 mm and asks whether anything is under it: a bead of the part, a support or the belt. `unheldMm` sums the samples with nothing under them. `longestSpanMm` is the longest unheld run along one path, broken at a held sample or a turn over 30°. MCP shows it as `standsOnNothing`. | `crates/lime-slice-core/src/audit.rs` (`PartHold`, `part_hold`), `mcp/session/shared.ts` (`standsOnNothing`), `src/hold-patches.ts` |
| Slender limit | A support may be at most 10 times as tall as it is wide before the stability audit flags it. | `audit/stability.rs` (`SLENDER_LIMIT`) |
| Thin features in a slice | A neck narrower than one bead is still printed, as a thin-wall bead; the narrowest bead is 0.2 mm. | `slice/tests.rs` (`a_pinch_too_narrow_for_walls_is_filled_as_thin_wall`) |
| Modifiers and overrides | Height ranges and box, cylinder or sphere volumes that change infill, walls or speed inside them. There is no mesh "part type" (no support-enforcer mesh, no negative volume). | `crates/lime-slice-core/src/modifiers.rs`, `src/overrides.ts`, `src/plate.ts` (`PlateObjectSettings`) |
| Many small solids in one step | `model_apply_batch {combine: "fuse"}` and the recipe's `apply_many` build every tool alone, then run one boolean with all of them as tools: one History step. If the result has an extra body, the whole batch is refused ("This would add a separate body"). Composite ops expand to at most 400 pieces. | `mcp/session/apply.ts` (`applyCombined`), `crates/lime-model-occt/src/tree/group.rs` (`build_combined`), `cpp/kernel.cpp` (`boolean_list`, `combine_profile_tools`), `src/modeling/compose.ts` (`MAX_PIECES`, `expand`), `crates/lime-recipe/src/lib.rs` (`apply_many`, `apply_later`) |
| Cones | `Primitive::Cone` with `radius`, `height`, `topRadius`. Wide at the bed and narrow at the top is its natural direction. | `crates/lime-model-occt/src/tree/ops.rs`, `cpp/kernel.cpp`, `mcp/guides.ts` |
| Measured fuse times | 27 tools: 11.4 to 13.2 s one by one, 2.1 to 2.3 s as two `apply_many` calls. A 115-cell honeycomb: 38 to 40 s one by one, about 3 s combined. | `docs/plan-native-recipes.md` sections 2.2 and 2.3, `docs/mcp-server.md` |
| Placing copies along a curve | `pattern {path}` spaces copies evenly along a smooth curve, at most 200. Copies are rigid, so all have the same height. There is no helix or spiral op anywhere. | `src/modeling/compose.ts` (`pathMotions`), `src/modeling/sweep.ts` (`pathSamples`) |
| Tied objects on the plate | A bed chain makes a child follow its parent's move, turn and scale in the print layout, and moves and deletes with it as one undo step. MCP has no tool for it. | `src/plate.ts` (`chain`), `src/chain.ts`, `docs/pivots-and-chains.md` |
| Undo | Model: a history tree per part (`model_undo`). Prepare and the plate: a snapshot stack, MCP `plate_undo`. | `src/model-tree.ts`, `src/ui/edit-history.ts`, `src/app/history.ts`, `mcp/session/plate.ts` |
| Belt printer | Ideaformer IR3 V2: 250 mm wide, belt at 45°, Klipper. Belt defaults: angle 45°, gap 5 mm, no raft. | `src/ui/machine-library.ts`, `src/belt.ts` (`defaultBelt`) |

The supports rework plan (`docs/plan-supports-rework.md`) records why generated supports struggle on the belt. Its
section 3: the first edge of a ledge that starts in the air is left almost unheld (a 23.4 mm span on a 25 mm cantilever
with supports on), and thin belt trees stand alone ahead of the part and get knocked over. It also states the rule this
plan reuses: a support bead must overlap what is under it by at least half a bead.

## 2. What a needle is, and in which stage

### Decision N1: where needles live

Options:

- **A. A Model operation** that fuses cones into the part. This is what the session did. The needles are geometry: they
  survive every export, STEP included, and any slicer prints them. But they change the part.
- **B. A Prepare item on the plate object.** The person (or a Check fix, or the MCP) places marks under the part, stored
  in the part's own frame like painted supports. The slicer builds each needle at slice time, from the mark down to
  whatever is below it in the print layout. Needles are not in the part, have their own print settings, can be turned
  off, and are never in a STEP of the part.
- **C. Separate helper objects on the plate**, one mesh object of cones chained to the part (`chain`), with per-object
  settings.

What each does well and badly:

| Job | A. Model op | B. Prepare marks | C. Helper objects |
|---|---|---|---|
| Print-in-place assemblies (needle on the part below) | Good: the fuse joins all three bodies, but the whole batch fails if one cone misses (the "separate body" refusal), and a needle between two parts welds them into one solid in Model, Pose and every check. | Good: the slicer finds the part below at slice time. The parts stay separate everywhere else. | Fair: the needle object must touch both parts. Whether overlapping objects are unioned per layer is not verified. |
| Belt printing | Fair: right only while the part keeps the orientation it was modelled for (section 3). | Good: the needle is aimed in the print layout at slice time, so it follows Lay flat, Rotate and the belt. | Fair: the chain follows moves, but the cones do not re-aim when the part is turned. |
| Export | STEP, STL and 3MF all carry them. Good for another slicer; bad for a STEP sent to a customer or used as a reference. | Never in a STEP of the part. The print-layout exports (3MF, STL of the layout) include them as a separate body (section 9). | In print-layout exports as their own object; not in the part's STEP. |
| Undo | One Model History step. | One Prepare step per action (Ctrl+Z in Prepare). | One plate step. |
| Editing the part afterwards | The needles sit in the history. An edit before them replays them, and a cone that no longer reaches the feature fails the replay. | A mark whose point is no longer on the part's underside is shown as stale and skipped, with a line. The rest re-aim. | The cones stay where they were and silently stop touching. |
| One part, two printers | One geometry for both. Plumb needles happen to suit both (section 3), but the bed and belt want different heights and bases (section 4). | Built per printer: belt rules on the belt, flat-bed rules on the bed. | One geometry for both. |
| Checks | The checks see a part with tiny bumps underneath. They cannot tell a needle from the part (section 6). | The checks know exactly where each needle touches. | They see another object. |
| Clutter | None in the object list; History gets one row. | None: a count on the object row. | 1 to 52 objects in the list. |
| Cost to build | Small: cones and a combined fuse exist today. | Medium: a new kind of print volume in the engine, and a Prepare tool. | Small to medium, and it inherits C's problems. |

**Recommended: B.** Needles serve printing, not the part's shape. They must follow the print layout, they must not
weld print-in-place parts in Pose or in the STEP, and the checks must know where they touch. By the interaction model,
that is Prepare's job (`docs/plan-interaction-model.md`, section 1: Prepare owns "paint (supports, seam, reinforce),
print settings per part").

**A second form later: "Bake needles"**, a Model operation in the "For printing" group (rule R8 of the interaction
model). It turns an object's marks into fused cones in the part's history. It is useful for one job: a mesh that
another slicer will print, or a recipe that must ship a finished printable part. Milestone 5 builds it from the same
marks, so needles are placed in one way only. Option C is not recommended.

## 3. Where needles go

### Decision N2: how they are placed

Four ways in, one tool (section 8):

1. **By hand.** Click points on the part's underside in Prepare. Each click casts down from the pointer to the first
   face whose normal points down (more than 30° below level) and puts a mark there.
2. **Along a path at a pitch.** Pick an edge of the part, or click a few points under a feature. The tool follows the
   path along the underside and spaces marks at the pitch (section 4). It always puts a mark within half a pitch of
   each end of the span. This is the 52-needle case: pick the lower edge of each spiral, pitch 1.2 mm, done.
3. **From a Check finding.** On a bad overhang, ceiling or island row whose feature is narrow (section 4), Check offers
   "Add needles" beside "Paint supports". It opens the Needles tool with marks already proposed along that region's
   lowest edge. The person sees them as ghost cones and presses Add. Nothing is added until then.
4. **From MCP and recipes,** by points or by a path and a pitch (section 9).

Marks are stored on the plate object in the part's own frame (as `supportPaint` is). A path row keeps its path and
pitch, so changing the pitch spaces it again.

```ts
interface NeedleRow {
  id: string;
  /** Contact points on the part's underside, in the part's own frame. */
  at: Vec3[];
  /** Present for a row made along a path: re-spaced when the pitch changes. */
  along?: { path: Vec3[]; pitchMm: number };
}
interface PlateObject { /* as now */ needles?: NeedleRow[] }
```

The project version stays the same. An older app ignores the field and prints the part without needles.

### What a needle stands on

At slice time, each mark is placed in the print layout. A ray goes straight down from it, along the plate's −Z, to the
first thing below:

- **The bed or the belt.** The needle stands on it. This is the open-hole case.
- **Another part, or a lower face of the same part** (print-in-place: a spring over the frame's floor). The needle
  stands on that face. Its foot fuses to it, and after the print a small stub is left there (section 7).
- **A point too close below** (under 1 mm; section 4). This is refused: "Needle 12 is 0.3 mm above Frame: a needle there
  would weld the parts. Widen the gap or leave this point to the clearance." Print-in-place clearances are 0.15 to
  0.3 mm (`src/modeling/partition.ts`, `CLEARANCE_TABLE`), so a needle can never bridge one.
- **Taller than the height limit.** It is refused with the limit (section 4).

### On the belt (Ideaformer IR3 V2, 45°)

On this printer the belt is level. The nozzle lays layers on planes tilted 45° to it, and gravity points straight down
onto the belt. In the plate frame, gravity is −Z on the belt as on a flat bed. Only the layers change: their normal is
`(0, −sin 45°, cos 45°)` (`src/modeling/inspect.ts`).

**Decision N3: a belt needle is plumb (straight down onto the belt), like tree trunks.**

Options:

- **A. Plumb**, along the plate's −Z. Gravity loads it along its axis, as `FloorPlane::fall` does for trunks. In the
  slice frame it crosses the 45° layers, so each layer cuts it as an ellipse about 1.41 times longer than it is wide.
  Each layer's ellipse moves along the belt by one layer height (0.2 mm at 0.2 mm layers) from the one below.
- **B. Along the build direction**, perpendicular to the layers. Every layer prints exactly over the last. But it leans
  45° in the room, so gravity bends a thin rod sideways. Its foot meets the belt at 45°, and its tip pushes on the
  feature from the side.
- **C. Leaning by a chosen angle.** It is A or B with an extra setting, and no case has asked for it.

**Recommended: A.** Is the per-layer step a problem? For a tip one bead wide (0.42 mm, section 4), the ellipse is about
0.59 mm long. A 0.2 mm step leaves about 66 % overlap, above the supports rework's half-a-bead rule. At the base it is
more. It is not a problem.

Belt-only rules, because the belt is where spans fail:

- **First-printed end first.** On the belt a floating feature is printed from one end to the other as the layers
  advance. The first-printed end of every span is where generated supports leave edges unheld (the supports rework
  plan, section 3.2). The path tool always puts a needle at that end, and spaces the rest from there.
- **A foot pad.** A needle standing on the belt gets a filled foot 2 mm across for its first layers, built the way tree
  trunk feet are (`support/tree.rs`, `belt_feet`). Belt adhesion is a known weak point (the IR3 V2 start strip, #826).
- **Lower height limit and wider base** (section 4). Thin belt trees stand alone ahead of the part and get knocked over
  (supports rework, section 3.3). A belt needle is the same kind of thing and gets the stricter limits.
- **Same geometry on both printers.** A plumb needle is the same line in the part's frame on a bed and on the belt, as
  long as the part lies the same way. Only the base, foot and limits change with the printer. A part used on two
  printers keeps one set of marks.

## 4. Shape and defaults

Start from the session's numbers, then sort out what was a rule and what was luck. All numbers are for a 0.4 mm nozzle
and 0.2 mm layers. They scale with the line width and the layer height.

| Quantity | Session | Proposed default | Rule or luck |
|---|---|---|---|
| Tip | 0.36 mm across (r 0.18) | **one bead wide** (the line width, 0.42 mm) | Luck. A 0.4 mm nozzle lays a bead about 0.4 to 0.45 mm wide however thin the model is. The slicer prints a sub-bead neck as a thin-wall bead (`slice/tests.rs`), so the session's tip printed as roughly one bead anyway (not verified on its G-code). A thinner tip in the model does not make a thinner tip in plastic. |
| Contact | tip 0.05 mm into the spring | **no gap**: the needle's top bead is printed directly under the feature's first bead | Rule. What held the spring is the zero gap: generated supports keep a Z gap and an XY gap, and needles must not. The 0.05 mm overlap was there so the kernel fuse would join (a fuse of touching solids can leave a separate body). In form B there is no fuse. "Bake needles" keeps 0.05 mm. |
| Base | 0.70 mm across (r 0.35) | **the larger of 2 beads (0.9 mm) and height ÷ 10** on a flat bed; **the larger of 2 beads and height ÷ 6**, plus the 2 mm foot pad, on the belt | Rule from the slender limit (`SLENDER_LIMIT` 10). The belt's ÷ 6 is a guess, stricter because belt columns get knocked over. The session's base gave a ratio of about 3 for a needle about 2 mm tall, well inside either rule. |
| Taper | straight cone | **straight cone from base to tip**, so the thinnest section is the contact | Rule. The part must break at the contact, not halfway up and not inside the feature. |
| Height | about 2 mm (not stated exactly) | **1 mm to 20 mm** on a flat bed; **1 mm to 10 mm** on the belt | Below 1 mm a needle is a blob that welds what it stands on. The upper limits are a guess: above them, use tree supports or reshape the part. Bracing tall needles is out of scope (the supports rework's "ties", step 6). |
| Pitch | about 1.2 mm | **the smaller of 3 mm (2 mm on the belt) and the curve limit `√(8 R × w/2)`** | Partly luck. Between two needles the feature bridges a chord. On a curve of radius `R` the chord bows out from the feature by `c² / 8R`; keeping that under half a bead `w/2` gives the limit. At the spirals' radii: 2.3 mm at R 3.2 and 3.6 mm at R 8.0. The session's 1.2 mm was about twice as dense as it needed to be: safe, not required. The 3 mm and 2 mm caps are a guess until the coupon. |
| Feature width | a spring wire | **up to 4 mm wide: one row** under the middle. **4 to 8 mm: two rows**, one bead in from each edge. **Wider:** Check offers supports, not needles | A guess. Needles hold narrow things. A wide face between needle rows is a bridge, and generated supports or a reshaped part serve it better. |
| Count | 52 | at most **400 per object** (the composite cap, `MAX_PIECES`) | Rule, so a mistaken pitch cannot make thousands. |

**Thinnest tip that prints with a 0.4 mm nozzle:** one bead, about 0.4 to 0.45 mm. In each layer the needle prints as
one short bead: a dot, or a stroke along the ellipse's long axis on the belt. It does not print as a loop: a loop needs
about two bead widths (0.9 mm), which is the base.

**Not verified by a print:** every number above except "52 needles of the session's shape held two spirals about 2 mm
over a hole and snapped off". The proposed test print is **`samples/needle_coupon.stl`**, a generic part made by a
script in milestone 0. It is a 60 × 40 mm frame, 3 mm thick, with four 1.2 mm wide, 1.6 mm thick features about 2 mm
above an open hole:

- a two-turn flat spiral (radius 3 to 8 mm), needled at 1.2 mm;
- the same spiral needled at the curve limit;
- a straight 20 mm strip needled at 3 mm;
- one strip with no needles, as the control.

Print it once flat and once on the IR3 V2, in PETG (the owner's usual filament). Record for each feature:

- whether it held;
- the sag between needles (calipers);
- whether every needle printed and touched;
- how the needles came off: by finger, or needing a cutter;
- the height of the marks left.

About 30 minutes a print (estimated). The numbers in the table move to what the coupon shows before milestone 3 makes
any of them a default.

## 5. Print settings and cost

Needles are a print kind of their own (`PathKind::Needle`). They are not supports, so the support settings never touch
them, and the preview colours them apart.

| Setting | Proposed | Why |
|---|---|---|
| Speed | 20 mm/s, acceleration 2000 mm/s² | A dot of plastic on a thin rod. "Print supports gently" uses 40 mm/s for tips; a needle tip is thinner. |
| Flow | 100 % | An under-extruded tip does not bond. |
| Cooling | the support fan %, at least 50 % | Each needle layer is tiny and must set before the next. |
| Walls and infill | none: one bead per layer, a dot or a short stroke; a loop only where the section is two beads or wider (the base and the foot) | There is room for nothing else. |
| Seam | none; a dot has no seam | |
| Retraction | retract when leaving a needle; no Z-hop (it is off on belts already) | Strings between 52 rods would tie them together. This is the same rule as gentle supports. |
| Order in a layer | needles first, then supports, then the part | A needle's top bead must be in place before the feature's first bead lands on it. Supports already print before the part (`slice/assemble.rs`). |
| Top bead | printed at the feature's first layer minus one, no gap | Section 4, contact. |

**Cost of the 52-needle case (estimated, not measured):**

- Plastic: each cone about 0.46 mm³ (2 mm tall, the session's radii). 52 of them make about 24 mm³, about 0.03 g of
  PETG. The proposed one-bead tips add a little; it stays under 0.1 g.
- Time: per needle per layer, about 0.2 s, almost all retraction and travel, with about 0.05 s of printing. 52 needles
  over about 10 layers is about 100 s, so **about 2 minutes**. On the belt the same needle crosses about 7 layers, but
  only part of each: about the same total. Against a print of 30 to 60 minutes, that is 3 % to 6 %.

The kernel cost belongs only to "Bake needles" (milestone 5). Measured fuses scale from 27 tools in about 2.2 s to 115
tools in about 3 s, so 52 cones in one combined fuse should take about 2 to 3 s (estimated). Each cone meshes at the
default 0.05 mm chord and 0.5 rad angle into about 13 segments around, about 40 triangles: about 2,000 triangles for all
52 (estimated). Form B has no kernel cost: the engine cuts each cone by each layer directly (a circle on a flat bed, an
ellipse on the belt), with no mesh.

## 6. How the slicer and the checks see them

The rule, one constant for every place: **a stretch of a feature's underside is held by needles when every point of it
is within half the pitch limit (section 4) of a needle's contact, along the feature.** Each place uses it as follows:

- **`model_check` and Check in Prepare** (read from faces). They read the object's needle marks. A region (overhang,
  ceiling, island) whose lowest edge is held by needles by the rule becomes a good row: "Underside of Spring: held by
  26 needles." A region only partly held stays bad, and names the longest stretch left: "Spring: 4.1 mm at the outer
  end not held." An island held by needles is not "would print in the air". `model_check` over MCP gives the same rows
  with `needles: {count, heldMm, longestGapMm}`.
- **The slice.** Needle beads are beads, so the part-hold audit already counts a part bead over a needle tip as held.
  Between two needles, the feature's beads are a short bridge with nothing under them.

**What this plan needs from the unheld-measure investigation.** It does not investigate; these are the answers it
waits for:

1. **Why the total did not move.** One of two likely causes, or both:
   - (a) the needle tips were not printed, or not under the feature's first bead;
   - (b) the measure counts every sample between two needles as unheld, so `unheldMm` cannot fall much, while
     `longestSpanMm` should.

   `longestSpanMm` was added in #500 because `unheldMm` counts bridged rows (they have no bead under them). That
   points to (b), but it is not verified for this case.
2. **A measure that falls when a span is held at points.** For example: unheld runs no longer than the pitch limit,
   with a held sample at both ends, reported apart as "bridged", not as "unheld". Needles are only checkable if
   holding a feature at points moves a number.
3. **Needle beads named in the audit,** so a patch can say "held by 26 needles" and a missing tip shows as a needle
   that touched nothing.
4. **One gap rule shared** by the audit, `model_check` and Check, so a span is never held in one and unheld in another.

Milestone 3 waits for 1 and 2. Milestones 1 and 2 do not.

## 7. Removal and scars

- **How they come off.** Each needle touches the feature with one bead, its thinnest section. Bent sideways, it breaks
  there. On a spiral or a strip, a fingernail or a flat blade run along under the feature takes a row at once. PETG
  bonds harder than PLA; flush cutters may be needed (to be seen on the coupon).
- **Marks on the feature.** A nub or a small pit about one bead across and up to one layer (0.2 mm) high, on the face
  the needle touched.
- **Stubs on what they stood on.** A needle on the bed leaves nothing on the part. A needle on another part (print in
  place) leaves its foot fused to that part's face, a stub up to the base width across. It is cut off, or left where it
  does not matter.
- **How the person is told:**
  - Prepare draws each contact as a small orange dot on the part, and each foot on another part the same way.
  - The tool lists the faces: "Marks under Spring (52), stubs on none."
  - The slice summary says "52 needles: snap off after printing; marks under Spring".
  - The MCP reply carries `marks` and `stubs` (section 9).
  - On a face a person paints with Paint seam or marks as visible, nothing changes. Needles do not avoid faces; the
    person places them.

## 8. The six questions

| # | Question | Answer |
|---|---|---|
| 1 | Which stage? | **Prepare.** Needles hold a part in its print layout; they change neither the solid nor design space. The later "Bake needles" is Model, in "For printing" (R8), because it changes the solid. |
| 2 | Its one home? | A **Needles** rail tool in Prepare, beside Paint supports. Its panel: Add points, Along a path (with pitch), the list of rows with counts and stale marks, Remove, Clear, and the needle settings (tip, pitch, print speed). Check's "Add needles" button and the slice summary's suggestion open this tool, filled in. |
| 3 | Its command? | `tool-needles`, label **"Needles"**, group Tools, when `prepare`, target `#toolRail [data-tool="needles"]`, keywords "needle helper pin prop stilt snap off break away floating hold spring". **No key**: it is not used often, and the palette finds it. (Later "Bake needles": `model-bake-needles`, "Bake needles", group "For printing", no key.) |
| 4 | When can it not run? | Shown disabled with the reason in its tip when: nothing is selected ("Select a part to hold."); the selected object is an open sheet ("Needles hold solids; thicken or sew this sheet first."); the part has no face pointing down ("Nothing on this part faces down in this layout."). A point that cannot hold a needle (too short, too tall, nothing below within the limit) is refused in the status line with its numbers, as in section 3. With supports off, needles still work; they are not supports. |
| 5 | Its word? | **needle** (section 8.1). Label "Needles", command `tool-needles`, MCP `needles`, recipe `needles_at` / `needles_along`, guide section "Needles", data field `needles`. |
| 6 | How is it undone? | Each Add, Remove, Clear or pitch change is one Prepare step: Ctrl+Z in Prepare, `plate_undo` over MCP. "Bake needles" is one Model History step. |

### 8.1 The word

Candidates, checked against the code on `3ca977f1`:

| Word | Clashes | Verdict |
|---|---|---|
| **pin** | Real app meanings: the dowel pin object of a split joint (`mcp/schema.ts`), "pin bridges" in the toolpaths (`toolpath/bridges.rs`), a pin closure in Pose loops (`docs/plan-pose-loops.md`). | No. It would mean four things. |
| **needle** | No tool, command or field uses it. One tooltip says "curvature needles" (`src/app/sketch/rows.ts`) for the NURBS comb, and dial pointers in people's clock models are called needles (part names, not app words). | **Yes.** It is the owner's word and the session's. It says "thin, pointed, touches by a point". Milestone 2 renames the comb tooltip to "curvature comb", so the app has one meaning. |
| **stilt** | None. | A good second choice: clear and unused, but less plain than needle, and not the owner's word. |
| **prop** | None in the UI, but `props` is common in code. | No: it sounds like any support. |
| **support / tip** | Taken by generated supports. | No. |

## 9. MCP and recipes

### The tool

One tool, `needles`, in the `supports` group (`mcp/groups.ts`).

```json
{ "tool": "needles", "args": {
    "object": "Fidget",
    "action": "add",
    "along": { "points": [[3.2,0,2.0],[0,4.1,2.0],[-5.0,0,2.0],[0,-6.4,2.0],[8.0,0,2.0]], "pitchMm": 1.2 },
    "dryRun": false } }
```

Fields:

- `object`: the plate object.
- `action`: `add`, `list`, `remove` or `clear`.
- One of:
  - `at`: points, given at the feature's underside or anywhere above it; each snaps down to the first face that points
    down;
  - `along {points | edge, pitchMm}`: a path, given as points or as an edge of the part's solid (the edge reference the Model tools take); `pitchMm` is
    optional, and the default is the pitch limit (section 4);
  - `fromCheck`: the index of a Check row.
- `frame`: `part` (default) or `plate`.
- `ids`: for `remove`.
- `dryRun`.

Reply:

```json
{ "ok": true, "object": "Fidget", "row": "ndl_1", "added": 26,
  "needles": { "count": 26, "standsOn": { "bed": 26 }, "heightMm": [1.98, 2.04],
               "tipMm": 0.42, "baseMm": 0.9, "pitchMm": 1.2, "pitchLimitMm": 2.26 },
  "held": { "heldMm": 31.2, "longestGapMm": 1.2 },
  "marks": [ { "on": "Fidget", "count": 26, "where": "underside of the spiral" } ],
  "stubs": [],
  "skipped": [],
  "estimate": { "seconds": 50, "grams": 0.02 },
  "note": "26 needles under Fidget, 1.2 mm apart, about 2 mm tall on the bed. They print first in each layer and snap off after printing, leaving marks under the spiral. About 50 s and 0.02 g." }
```

A second call with the other spiral's path gives the other 26. `list` returns every row. A point that cannot take a
needle goes in `skipped` with its sentence, and the rest are added: a partial add, never a silent one.

Refusals (the whole call changes nothing):

| Case | Code | Sentence |
|---|---|---|
| No such object | `no-object` | (as today) |
| An open sheet | `open-sheet` | (as today) |
| Every point skipped | `needle-no-hold` (new) | "No point can take a needle: point 1 is 0.3 mm above Frame (at least 1 mm), point 2 has nothing below within 20 mm." |
| More than 400 on the object | `out-of-range` | "Fidget would have 452 needles; 400 is the most. Raise the pitch." |
| `at`, `along` and `fromCheck` together | `conflicting-arguments` | (as today) |
| A pitch below one base width | `out-of-range` | "A pitch of 0.5 mm puts the needles' bases on top of each other; at least 0.9 mm." |

`needle-no-hold` goes in `mcp/refusals.ts` and `docs/mcp-server.md` (a test keeps them in step).

Other replies gain needles where they matter:

- `model_check` rows: `needles {count, heldMm, longestGapMm}`, as in section 6.
- `slice` and `slice_wait`: `needles {count, skipped, seconds, grams}`, and the needle-aware hold numbers once
  section 6 lands.
- `render` with `highlight: "needles"`: draws them.

### Guide text

`guide {topic: "supports"}` gains a section, and `guide {query: "needle"}` finds it:

> **Needles.** A needle is a thin cone the slicer builds from the bed, the belt or the part below up to a mark on a
> floating feature's underside. It touches with no gap, prints first in each layer, and snaps off after printing.
> Needles hold narrow things (a wire, a strip, a lip, under 4 mm wide) a few millimetres up. Wide faces want supports.
> `needles {object, action: "add", along: {points, pitchMm}}` places a row along a path. Leave out `pitchMm` for the
> pitch limit. They are not part of the solid and are never in its STEP. On the belt they stand plumb like tree
> trunks, and the first-printed end of each span always gets one. `model_check` counts a feature held by needles as
> held.

`docs/mcp-server.md` and the `/lime-slice` skill get the same sentences.

### Recipes (the next recipe API version)

```rust
// fidget: the part the recipe made, an object on the plate
s.needles_along(&fidget, &spiral_a, None)?;          // pitch limit
s.needles_along(&fidget, &spiral_b, Some(1.2))?;     // or a typed pitch
s.needles_at(&fidget, &[[0.0, 0.0, 2.0]])?;          // single points
```

Each sends one `needles` call. A recipe that makes a spiral also has its points, so the 52-needle case is two lines. A
small helper, `geom2d::spiral(r0, r1, turns, z, step)`, returns those points for a flat spiral. There is no spiral op
today, and the session drew its own. `mcp/recipe-api.test.ts` fails if a helper is missing from the guide's `api`
section.

## 10. "As standard"

What becomes default behaviour, and what stays a choice:

- **Never added silently.** No needle appears unless a person or an agent asks for it. This keeps the project rule:
  anything that adds print time ships off by default. Needles add time only where someone places them, so no default
  is bent and the +10 % stability budget is not drawn on.
- **Offered whenever a check finds a narrow floating feature.** Check shows "Add needles" on every bad overhang,
  ceiling or island row whose feature is under 8 mm wide and floats at least 1 mm. On belt printers it is the first
  button, before "Paint supports": on the belt, generated supports are the weak case for exactly these features. On a
  flat bed it is the second button.
- **Suggested after a slice.** When the hold audit finds a span over the pitch limit on a feature under 8 mm wide, the
  slice summary says "Spring hangs 14 mm with nothing under it. Add needles?", and the link opens the tool filled in.
- **On by default once placed.** A needle row prints until it is removed. A per-object "Print needles" switch (on)
  turns them all off for one slice without losing them. Turning supports off does not turn needles off.
- **Belt profiles:** the same offers, with the belt rules of section 3. No automatic placement, even on the belt.
- **Later, after the coupon, if the owner wants it:** a setting "Needles under narrow floating features",
  off by default, that places them at slice time from the check. It would ship with its measured cost on the test
  parts, under the no-costly-defaults rule (question 4).

## 11. Milestones

Each is its own PR into `main`, with this plan as its spec.

| # | What | Proof | Size |
|---|---|---|---|
| 0 | **The coupon.** A script that writes `samples/needle_coupon.stl` (section 4) and a `.lime` with the four needle rows as hand-made geometry (form A, through `model_apply_batch`), so it can be printed before anything else lands. | The file builds in one combined fuse with no part left out. The owner prints it flat and on the belt and records the numbers in section 4. | small |
| 1 | **Needles in the engine.** `needles` per object in `SliceSettings`. Each needle is cut per layer as a circle or an ellipse, joined to the part's region at the contact, and printed as `PathKind::Needle` with the settings of section 5. Plumb on the belt with the foot pad. Order in the layer. Skips with reasons. | Engine tests: one needle on a flat bed and on the belt, with its top bead directly under the feature's first bead and no gap; a needle on a lower part; the 0.3 mm refusal. Golden A/B: every stored row is identical, because no needles means no change. The coupon's G-code read back: every needle present, every tip under a feature bead. | medium |
| 2 | **The Needles tool in Prepare.** The rail tool, the command, points and along-a-path with pitch, ghost cones, the list, stale marks after a Model edit, orange contact dots, the "Print needles" switch, save and load, undo. The comb tooltip renamed. | e2e in `test:smoke`: add a row along an edge, change the pitch, undo, save and reopen. Screenshot in the owner's dark 1440×1000 view. | medium |
| 3 | **Checks know needles.** `model_check`, Check's held rows, the "Add needles" fix (first on the belt), the slice summary's suggestion, and the hold measure from section 6. Waits for the unheld-measure investigation's answers 1 and 2. | Unit tests for the held rule. On the coupon: the needled spirals' rows turn good, the control strip stays bad, and the slice's bridged and unheld numbers fall on the needled features only. | medium |
| 4 | **MCP and recipes.** The `needles` tool, its refusals and the new code, replies in `model_check` and `slice`, the guide section, the recipe helpers and `geom2d::spiral`. | `mcp/needles.test.ts` with the fake engine: add, list, remove, partial skip, refusals, `plate_undo`. A recipe fixture builds the coupon's spirals and needles them in two calls. | small to medium |
| 5 | **Bake needles, and exports.** The Model operation that fuses an object's marks as cones (each tip 0.05 mm in). It probes every tip first and drops misses with a line, so one miss never sinks the combined fuse. Print-layout 3MF and STL include needles as their own body; part STEP never does. | Kernel test: 52 cones on the coupon in one combined fuse, its time recorded. `mcp` export tests: needles in the layout 3MF, not in the part STEP. | small to medium |

Out of scope:

- automatic placement without a click (question 4);
- bracing or ties between tall needles (the supports rework's step 6);
- needles leaning at an angle;
- needles inside closed cavities (a needle cannot be snapped off there; the tool refuses a mark whose straight-down
  line ends inside a closed void, not verified how cheaply that is found);
- any change to generated supports.

## 12. Questions for the owner

**Decided 2026-12-01:** the owner agreed with the recommended answer to all six: (a) for each of 1 to 6, with "Bake
needles" (1b) as the last milestone and the automatic setting (4b) asked again once the coupon is printed.

1. **Where needles live.**
   - (a) A Prepare item: marks on the part, built by the slicer.
   - (b) A Model operation that fuses cones into the part.
   - (c) Separate helper objects on the plate.

   **Recommended: (a)**, with (b) as "Bake needles" later. Needles follow the print layout and the belt, never weld
   print-in-place parts, never land in a customer STEP, and the checks know where they touch.
2. **The word.**
   - (a) needle.
   - (b) stilt.
   - (c) pin.

   **Recommended: (a)**: your word, and free in the app once the comb tooltip is renamed. "Pin" already means dowel
   pins, pin bridges and loop pins.
3. **Needles on the belt.**
   - (a) Plumb onto the belt, like tree trunks.
   - (b) Along the build direction, perpendicular to the layers.

   **Recommended: (a)**: gravity loads it along its axis, and the per-layer step keeps about two thirds of the tip's
   overlap.
4. **What "as standard" means.**
   - (a) Offered as a fix in Check and after a slice, first on belt printers, never added without a click.
   - (b) (a), plus an "automatic needles" setting, off by default, built after the coupon.
   - (c) Automatic on belt profiles by default.

   **Recommended: (a) now, (b) as a later question once the coupon is printed.** (c) would add print time by default,
   with no measured cost yet.
5. **Bake needles.**
   - (a) Build it (milestone 5), for meshes printed by other slicers and recipes that ship a finished part.
   - (b) Skip it.

   **Recommended: (a)**, last.
6. **Test print first.**
   - (a) Print the coupon (milestone 0) before milestone 3 sets any default number.
   - (b) Build everything on the session's numbers.

   **Recommended: (a)**: about an hour of printing, flat and belt, turns the guesses in section 4 into rules.

## 13. Not verified

- Whether the session's needle tips (0.36 mm across) printed as a bead in its G-code, and whether each tip's top bead
  sat directly under a spring bead.
- Why the slice's unheld total did not change (section 6; the investigation's job).
- Every default in section 4 except the session's one result: the tip as one bead, the bases, the height limits, the
  pitch caps, the curve limit and the width bands.
- Whether a 2 mm foot pad is enough on the belt.
- Whether 20 mm/s and the support fan are right for PETG needles.
- The time and plastic estimates in section 5. The kernel time for 52 cones and the triangle count are scaled from other
  measured fuses, not measured.
- Whether overlapping plate objects are joined per layer in a slice (it matters only for option C).
- How a stale mark is detected cheaply after a Model edit, and how cheaply a straight-down line ending in a closed void
  is found.
- How easily needles snap off in PETG compared with PLA, and the size of the marks.

## 14. Coupon results on the IR3 V2 (2026-12-03)

Three hand-made coupons, PETG, 0.4 mm nozzle, 0.2 mm layers, printed by the owner on 7.10.2. The project is
`belt-support-coupon/belt-support-coupon.lime` in the owner's workspace (not in the repo): a 32 mm "table" with a flat
top, a flat shelf and two ledges tilted ±20°. The helpers were separate plate objects built from Model solids.

Note: the belt prints the **high-Y end first** (`s = −y·sin α + z·cos α`, `src/belt.ts`), so "first-printed edge" below
is the +Y edge.

| What was printed | Result |
|---|---|
| Flat undersides parallel to the belt, held only at their first-printed edge | Printed well. They need holding **only where they begin**. |
| Descending ledge (+20°, its underside about 25° from facing straight down), 3 blades running across the belt (parallel to the layer lines) | Underside "wiggly", beads not stuck to each other. Each layer line lands either on a blade or wholly between two. |
| Same ledge, 7 blades running **along** the belt, 1.2 to 2.5 mm apart, plus one at its first-printed edge | Not perfectly smooth, but OK. |
| Blades with 0.8 × 0.8 mm teeth every 1.6 mm, no gap | Held, but hard to remove. |
| Blade tops narrowed to one bead (0.4 mm), 0.4 mm contacts every 2 mm, **no gap** | "Perfect"; comes off with a little effort. |
| The same with a **0.1 mm gap** | Worse: the descending ledge much uglier, and a line across the belt in the flat top above it (not diagnosed). |

What this changes in the plan:

- **Contact:** no gap, one bead wide, short contacts at about 2 mm. This confirms section 4's "no gap" rule and narrows
  the contact.
- **Placement on the belt:** flat faces get one row, flush with the first-printed edge, never inset (an inset of half a
  bead left that edge's first bead in the air). Descending slopes get rows that **cross the layer lines**, along the
  belt, about 2 mm apart. Rows parallel to the layer lines do not hold a slope.
- **Shape:** a thin wall ("blade") printed as one bead per layer was faster than a row of cones (4.9 against 7.9 min on
  the coupon) and did not fall over. Section 2's options should add blades beside needles.
- The slice's unheld measure is unreliable with several objects on the plate (one plate read 600 mm against 264 mm for
  the coupon alone); section 6 needs that fixed before Check can judge helper objects.
