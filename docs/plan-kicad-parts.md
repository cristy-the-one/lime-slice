# Plan: KiCad parts (colours, frames, and proof of what was exported)

Status: plan, for review. Written 2026-12-10 against `main` at `e2e2cfd0` (app 7.13.0). Docs only: no code changes with
this plan. It is the spec the milestones follow, and it answers the six questions in `CLAUDE.md` ("Where a feature goes").

## Why

On 2026-12-10 an agent used Lime Slice (server 7.12.0) to make the KiCad 3D model of a catalogue SMD tactile switch: model
it from a photo, fit it to the datasheet, and deliver a STEP that drops onto its KiCad footprint with no turn, the right
origin and real colours. It took three versions. The geometry was right in version 2; everything that was still wrong
was the frame, the colours, or the lack of a way to prove either. The agent fixed the file outside Lime with its own
script, so Lime's project stayed in the wrong frame with the wrong colours.

The owner's gap note (outside the repo, never commit it) lists 25 items in six areas, graded A (a wrong deliverable),
B (a rebuild or a guess) and C (friction). Nothing between 7.12.0 and 7.13.0 touched these areas (the 7.13.0 commits are
SketchUp import and CI), so every verdict below holds for both.

This plan checks each item against the code, says which are already there, and groups the rest by value: the A items
first. It also folds in milestone 4 of `docs/plan-skp-import.md` (a display colour per part), so Lime gets one colour
model, not two.

## 1. What each item says, and what the code does

Verdicts: **true** (the gap is real), **partly** (some of it exists, or the item mixes a real gap with a wrong
reading), **covered** (it exists; the agent did not find it), **wrong** (the item misreads the code).

### Frames, origins and orientation

| # | Item | Verdict | What the code does |
|---|---|---|---|
| 1.1a | No transform or turn op on a part | **true** | The Model op kinds have no move or turn of the whole solid: `mcp/schema.ts:1316` (`OP_SUMMARY`), `crates/lime-model-occt/src/tree/ops.rs:725`. `scale` is the only whole-solid change. |
| 1.1b | The assembly root cannot be turned | **wrong** | `model_place {object:<root>, turnX/Y/Z, x/y/z}` sets the root's pose and every member follows: `src/assembly-edit.ts:1063` (`placeFreeMember`, "The assembly moves with its root"), `src/modeling/placing.ts:80` (reads `turnX`…`turnZ`). The STEP writer writes each member at its world pose (`mcp/session/history.ts:736`), so a turned root comes out turned. Tested for a move at `mcp/assembly.test.ts:94`; no test turns it. Not said in the guide. |
| 1.1c | `export` has no turn, move or frame option | **true** | `mcp/schema.ts:1951`. Note: `export.frame` already exists and means "sample a kept animation at time t" (`mcp/schema.ts:1966`), and `model_place.frame` means `part`/`model`. A third meaning of "frame" would collide. |
| 1.2 | Primitive placement rules differ and are not written down | **partly** | The rules are real and differ by kind. `origin` is the min corner of a box and a wedge (`crates/lime-model-occt/cpp/kernel.cpp:2106`, `:2191`), the base centre of a cylinder, cone, tube, polygon, gear and part (`:2114`, `:2162`), and the **centre** of a sphere, ellipsoid and torus (`:2122`, `:2131`, `:2178`). `centre` is the turn point, the middle of the box or halfway up the axis, for every kind (`src/model-solid-op.ts:188`, `src/modeling/compose.ts:118`). `solid_new` has a third rule: centred in X and Y, standing on z = 0. The schema says only "Box min corner, or round base centre" (`mcp/schema.ts:166`), which is **wrong for sphere, ellipsoid and torus**. The ops guide gives box, the round kinds and ellipsoid, not sphere, torus or wedge (`mcp/guides.ts:122`). No reply echoes a placed tool's world box; a turned round tool echoes `axis {base, top}` and a `turnNote` (`src/modeling/model-calls.ts:96`). |
| 1.2 cite | LED-cover gap list item 9 "still open" | **wrong** | Item 9 of that list (outside the repo) was that a boolean `turn` pivots about the primitive's centre while `origin` is the min corner before the turn. It landed in 4.0.0 as a guide line (`mcp/guides.ts:128`), a lesson (`mcp/nuggets.ts:146`) and its test (`mcp/gaps-quick.test.ts:81`), and the turn echo above. The confusion the note describes is a different one: three placement rules for `origin`. |
| 1.3 | Workplane axes are learned from lessons, not the schema | **partly** | The schema says only "Plane turn, degrees X, Y, Z." (`mcp/schema.ts:486`), and the U = X, V = Z, depth along −Y fact for `turn:[90,0,0]` lives in a lesson (`mcp/nuggets.ts:180`). But every extrude, revolve, loft and sweep reply **already echoes `u` and `v`** for its plane (`src/modeling/model-calls.ts:128`, applied at `:260` for a probe and `:339` for an apply, and `mcp/session/model.ts:1494` for `solid_new {feature}`). W (the depth direction) is not echoed. There are no named planes; `mirror` has `plane: x|y|z`, meaning the normal axis (`mcp/schema.ts:311`). |
| 1.4 | No way to record or check a drawing's axes or a KiCad frame | **true** | No header, field or check knows a target frame. Recipe header keys today: `plugin`, `title`, `version`, `api`, `params`, `target` (already taken: `new`, `either`), `description`, `author`, `budget` (`src/plugins/library.ts:176`, `docs/plan-recipe-plugins.md:218`). |
| 1.5 | The STEP tree nests everything under the first part, which appears twice | **true** | A member with children is written as a sub-assembly named after it, holding an instance of itself and its children (`crates/lime-model-occt/cpp/kernel.cpp:4248`). The root member always has children, so the file is `assembly > Base (sub-assembly) > [Base, Lead 1, …]`. The neutral assembly product exists (`:4230`); the root is simply written one level too deep. The note's "this is why the root can't be turned" is wrong (1.1b). |

### Colours

| # | Item | Verdict | What the code does |
|---|---|---|---|
| 2.1 | STEP gets palette colours, not the part's | **true** | The MCP fills each member's colour from an eight-colour palette (`mcp/session/history.ts:758`, `:764`; `src/pose-export.ts:64`, `defaultMemberColor`), unless an animation frame is exported, whose key colours win (`mcp/session/pose-export.ts:258`). The agent's 0.41/0.72/0.78 is palette entry `#68b8c8`. The renders used a **different** palette (`mcp/render.ts:143`, `PART_PALETTE`), so render and file disagree even when nobody sets a colour. The writer itself is fine: it writes per-part sRGB `COLOUR_RGB` through XCAF (`kernel.cpp:4166`), glb a material per colour (`src/pose-export.ts:603`) and 3MF `basematerials` (`src/pose-export.ts:805`). Only the source of the colour is missing. |
| 2.2 | A part's colour cannot be stored | **true** | `PlateObject` has no colour field (`src/plate.ts:149`; `glass` at `:193` is the nearest precedent). Colours exist only per call (`render_view {colours, partColours}`, `mcp/session/layers.ts:107`; `pose_animate`, `motion_run`, `mcp/session/animation.ts:264`) and per kept animation (recipe `Animation::colour` and `Pose::colour`, `crates/lime-recipe/src/lib.rs:8522`, `:8565`; the window's "Use member colours" swatches, `src/app/pose-animation-save.ts:41`). The window's Export dialog uses the animation swatch when a frame is exported, else the palette (`src/app/export-dialog.ts:510`). |
| 2.2b | `partColours` refuses patterns like `"Lead *"` | **true** | Exact handle or unique name only (`mcp/session/animation.ts:283`, `mcp/session/layers.ts:109`). Recipe groups take patterns (`crates/lime-recipe/src/lib.rs:8501`). |

### Verifying an export

| # | Item | Verdict | What the code does |
|---|---|---|---|
| 3.1 | The export reply does not describe what it wrote | **partly** | `export {scope:"assembly", format:"step"}` replies with path, bytes, assembly, configuration, member and part counts, springs, bearings and a note (`mcp/session/pose-export.ts:292`). The older `model_export_step {assembly:true}` also gives each part's `assembledMm`, its box in model space (`mcp/session/history.ts:782`), which **is** its box in the file, since the file is written in model space (`docs/plan-pose-export.md` D2). `export` drops it. No reply gives the whole file's box, the tree, colours or solids per part. |
| 3.2 | Re-importing a STEP loses its origin; no read-only reader | **partly** | `mesh_import` lays the part out on the bed (print layout), so its bed box says nothing about the file. But the engine **already reads** a STEP's tree, placements, names and colours (`stepAssembly`: `crates/lime-model-occt/src/tree/handle.rs:167`, `kernel.cpp:4287`) and its named solids with volumes and posed boxes (`stepSolids`), used only by Rust tests (`crates/lime-model-occt/tests/assembly_export.rs:247`). No MCP tool calls them. Whether an imported STEP keeps the file's coordinates in design space was not verified (section 12). |
| 3.3 | Every member is tagged "These parts overlap. Move one before slicing." | **partly** | The note is about the print layout (`mcp/session/shared.ts:37`, `mcp/session/plate.ts:284`), and a part set to Don't print never gets it (`mcp/session/plate.ts:376`). The wanted check exists: `model_check {interference:true, exact:true}` separates touch from crossing and measures the common volume (`mcp/schema.ts:2281`). What is missing is a note that points at it. |

### Datasheet to model

| # | Item | Verdict | What the code does |
|---|---|---|---|
| 4.1 | No place for a dimension's source, tolerance or "estimated" | **true** | Recipe number params take `range`, `step`, `unit`, `label`, `help` (`crates/lime-recipe/src/lib.rs:664`). `help` is free text; nothing is structured. |
| 4.2 | No orthographic view with dimensions | **partly** | `render_view` is already orthographic (`mcp/render.ts:73`), with named cameras. It draws no dimensions (`mcp/schema.ts:2702`). |
| 4.3 | No standoff or seating-plane check | **true** | `model_check` reads one solid against the bed; nothing reads a set of parts against a seating plane. |

### Modelling friction

| # | Item | Verdict | What the code does |
|---|---|---|---|
| 5.1 | A fillet refusal gives the largest size but not which edge limits it | **partly** | The reply carries `maxMm` only (`crates/lime-model-occt/src/tree/store_apply.rs:601`, `src/model-feasibility.ts:173`). Edge selectors take `direction`, `onFace`, `lengthMinMm` and `convex` (`src/modeling/selectors.ts:222`, `edges_find` at `mcp/schema.ts:2059`). An exclude list is already possible: `edges_find`, then pass the indexes. `convex` cannot separate a lead's bend edges from its foot-tip edges: both are convex. |
| 5.2 | `ellipsoid` sizes: radii or diameters? | **partly** | `dx`, `dy`, `dz` are full widths, centred (`kernel.cpp:2125`), and the ops guide says so (`mcp/guides.ts:123`). The schema says "Box X." (`mcp/schema.ts:115`). `radii` is refused with the generic field list. |
| 5.3 | A rerun without `object` left the previous parts as duplicates | **partly** | The reply already says so and how to replace them: "… from an earlier run of … are still on the plate. To replace them instead, pass object …" (`mcp/session/recipe.ts:1028`). It sits in the reply body, not in `warnings`, so a client can miss it. |
| 5.4 | Sliver faces are reported without the step that made them | **true** | `render_view` reports faces under 0.1 mm² with their place and a hint (`mcp/session/layers.ts:148`), not their step. |
| 5.5 | `queueHints` on every ~1 s build | **true** | A hint fires at two or more flushes, whatever the time (`src/recipe/queue.ts:223`). |
| 5.6 | `plan_run` takes `steps`; the skill said `calls` | **true** | `mcp/schema.ts:2951`. The server's instructions say "runs several calls in one" without the field (`mcp/protocol.ts:89`), and the skill says "up to 250 calls" (`mcp/skills/lime-slice/SKILL.md:9`). |
| 5.7 | Profile points cannot carry a corner radius | **partly** | MCP profiles are `[u, v]` points (`mcp/schema.ts:488`) with `smooth` and `corners` (`:602`); arcs need `loops`. Recipes already round corners (`Poly::round_corners`, `crates/lime-recipe/src/lib.rs:2582`), every corner at one radius. |

### A "KiCad part" path (section 6 of the note)

| # | Item | Verdict | Where it goes |
|---|---|---|---|
| 6.1 | `//! frame: kicad` header | **true** | M7, as `//! kicad:` (the word "frame" is taken twice, section 8). Nothing is moved by it. |
| 6.2 | A pads list, or `.kicad_mod` import, checked against the lead feet | **true** | M7: the check reads the footprint's pads, anchor and courtyard from its `.kicad_mod` (read only, nothing is imported to the plate), with a typed pads list as the fallback. |
| 6.3 | Part colours stored and written to STEP | **true** | M1. |
| 6.4 | `export {profile:"kicad"}` | **true** as a gap, **not recommended** as a feature | M2 fixes the tree and the reply for every export; a profile would only bundle options that already exist (section 10). |
| 6.5 | `step_inspect` | **partly** | M6, on the engine readers that exist. |
| 6.6 | Provenance on params, carried into the export | **true** | M9, without the file form for now. |

## 2. Goal

A person or an agent can:

1. Give a part a colour once, see it in Pose, in every render and every animation, and find it in every STEP, glb, 3MF
   and OBJ the app writes.
2. Know the frame of an exported file before writing it: it is design space, and the assembly or the part can be put
   where the target wants it inside Lime, so the project and the file agree.
3. Place every boolean tool by one rule they can read in the schema, and see where it landed in the reply.
4. Predict U, V and W of a sketch plane from the schema, or name the plane outright.
5. Prove what a file holds (tree, placements, colours, solids, box in file coordinates) without changing the plate.
6. Check a model against KiCad's frame and its footprint's pads, and read the standoff.
7. Say where each dimension came from, its tolerance, and which ones were guessed.

### Non-goals

- No change to the slicer, the print layout or any slice cache key. A colour is never read by the slicer: a slice request
  is byte-identical with and without one.
- No change to the geometry of any stored step, kept plugin or saved project. Section 5 says how old `origin` calls keep
  their meaning.
- No new stage, no new rail tool. Every feature lands in a home that exists.
- No KiCad file writing, and no KiCad reading beyond a footprint's pads, anchor and courtyard, for a check that changes
  nothing. Lime does not become an ECAD tool.
- No project version change. Every new field is optional, and an older app ignores it, as `glass` and `dontPrint` do.

## 3. Part colour (A: items 2.1, 2.2; `docs/plan-skp-import.md` milestone 4)

### Decision D1: what a colour is

- **A. Per call only**, as today.
- **B. One display colour per part**, stored on the plate object, saved in `.lime`, read by every view and every export.
  Parts without one take the palette, as today.
- **C. A material library**: named materials (colour, later finish) that parts point to.

**Recommended: B.** It is what both plans need: the KiCad file needs one colour per part, and the SketchUp plan's
milestone 4 needs a place to put "the material with the most area". C is a bigger product (a library, its window, its
undo) for a need nobody has yet; B leaves room for it, since a material would only fill the same field.

How the two plans merge: this plan's milestone 1 builds the field, the drawing, saving, undo, the MCP and recipe
words, and every export. The SketchUp plan's milestone 4 shrinks to one rule in the SketchUp read: fill the field from
the material with the most area (its proofs stay: the area rule's unit test, save and reopen, the byte-identical slice).
STEP import fills it the same way from the file's colours (milestone 6), and later 3MF import from its base materials.
Every import writes the same field; nothing else reads a material.

### Decision D2: the stored key and the word

The SketchUp plan wrote `PlateObject.color`. The code says `color` in its data (`row.color`, `frame.colors`,
`StepAssemblyExport.colors`) and **colour** in every word a person or an agent reads (`render_view {colours}`,
`partColours`, `Animation::colour`, the guide).

- **A.** `color` in TypeScript and in the `.lime` file; **colour** in the label, the MCP field, the recipe call and the guide.
- **B.** `colour` everywhere, file included.

**Recommended: A.** It matches the code around it and the SketchUp plan; rule R7 is about the words people and agents
read, and those all say colour. The value is `"#rrggbb"`, sRGB, as every colour field takes today.

### Decision D3: which colour wins

From strongest to weakest:

1. a call's own `partColours` or `colours` (a render, an animation's frames);
2. a kept animation's colour at the frame shown or exported (its key colours, then its swatches);
3. **the part's colour**;
4. the palette.

**Recommended: this order.** A per-call or per-animation colour is a deliberate override for that picture or that
moment; the part's colour is the default everywhere else. Today's rule is the same with step 3 missing.

One palette: `mcp/render.ts:143`, `src/pose-export.ts:64` and the copy at `mcp/session/history.ts:758` become one list in
`src/`, so an uncoloured part has the same colour in a render, in Pose and in the file.

### Decision D4: where the colour is drawn

- **A.** Pose (the design-space view), `render_view` in both views, `pose_animate` and `motion_run` frames, and every
  export. Prepare and Model keep their look.
- **B.** Also Prepare.
- **C.** Also Model.

**Recommended: A.** Pose is where parts are seen as the thing being designed, and it already draws `glass` the same way.
Prepare's job is the print, and the print is the filament's colour, not the part's. Model shows one part and has its
own looks (zebra, curvature, sections) that a tint would fight. The SketchUp plan said "drawn in Prepare and Pose"; if
the owner wants Prepare too, it is a small addition, and it changes nothing else here.

### What it does

- **Stored.** `PlateObject.color?: string`, omitted when absent, in the undo snap and the `.lime` file beside `glass`.
  Duplicate copies it; Split shells and Separate copy it to each piece.
- **Set by a person.** Pose's part panel gets a **Colour** swatch beside **Glass**, with a Clear button. It acts on the
  selected parts.
- **Set over MCP.** `model_place {object, colour:"#1c1c1e"}` (`null` clears), where `glass` already is; and
  `solid_new {colour}` at birth. `plate_list` shows each part's `colour`. Anything that is not `#rrggbb` is refused:
  "colour is a hex colour like \"#1c1c1e\"."
- **Set by a recipe.** `s.colour(&part, "#1c1c1e")` (recipe API bump). A rerun that replaces a part keeps the colour
  the recipe sets; a colour set by hand on a part the recipe does not colour survives the rerun. One the run before had
  set, and this one does not, goes (since 10.2.0; its glow, material and fits too).
- **Patterns in `partColours`.** `"Lead *"` matches as `rig.group("Lead *")` does, using the same matcher; a pattern
  that matches nothing is a warning, not a refusal.
- **Exports.** STEP tree and flat, glb, 3MF assembly and OBJ take the colour by the order of D3.
- **How STEP carries it: on each solid.** KiCad reads a colour per solid (and per face, when a file has one) from a
  `STYLED_ITEM` whose style chain ends in a `COLOUR_RGB`, not from product names (WebKiCad's port of the 3D viewer,
  section 12). The writer today does that only in one case. It colours a part's own shape label when every member of
  that part has the same colour (`crates/lime-model-occt/cpp/kernel.cpp:4185`), which Open CASCADE writes as a
  `STYLED_ITEM` on the solid. Otherwise it colours each instance (`kernel.cpp:4233`), which becomes an over-riding
  style tied to an assembly path, a form a reader that looks at solids can miss. The flat form writes no colour at all
  (`write_step_named`, `kernel.cpp:3998`, has no colour mode). Milestone 1 changes both:
  - every colour goes on a shape label, never on an instance: two members of one part in two colours become two
    products, as a scaled member already does (`kernel.cpp:4214`);
  - the flat form turns colour mode on and colours each named solid;
  - colours are written as surface colours (`XCAFDoc_ColorSurf`, as today) in sRGB, so each `MANIFOLD_SOLID_BREP` is
    the item of exactly one `STYLED_ITEM` → `PRESENTATION_STYLE_ASSIGNMENT` → `SURFACE_STYLE_USAGE` → … → `COLOUR_RGB`;
  - the file is in millimetres (it already is, `kernel.cpp:4274`).
  The proof reads the STEP text itself, not only Lime's own reader (milestone 1 in section 13).
- **The reply.** Every assembly or plate-assembled export lists each part's colour and where it came from: `part`,
  `animation`, `call` or `palette`. A part on the palette is named in a warning when the scope is assembly: "3 parts
  have no colour and were written in palette colours: Lead 1, Lead 2, Lead 3."

## 4. A frame for the export (A: items 1.1, 1.5; B: 3.1)

### Decision D5: what frame a file is written in

- **A. A transform on export**: `export {turn, move}` applied only to the file.
- **B. Design space is the file's frame**, as `docs/plan-pose-export.md` D2 already says for every assembly format. To put
  an assembly where the target wants it, place its root in Pose (this already works, 1.1b). To put a single part's own
  frame where the target wants it, a Model step sets its origin (D7).
- **C. Both.**

**Recommended: B.** A turn that lives only in the export is exactly the gap the note complains about: the project and the
file disagree, the next export needs the same numbers again, and no check inside Lime can see the file's frame. With B
the frame is a fact of the project: `plate_list`, `model_check`, renders and the KiCad check (M7) all read the same
numbers the file will have. B needs one sentence in the guide's assembly section, which today does not say a root can
be turned, and a test that turns one.

### Decision D6: the shape of the STEP tree

Today the root member is written as a sub-assembly that holds itself and every other part (1.5).

- **A. As today.**
- **B. The root goes up one level.** The assembly product (named after the assembly) holds the root part and the root's
  children as direct children, each at its world placement. Deeper joint chains still nest, as the pose-export plan
  chose, and a member that has children is written as a sub-assembly product named `<member> group`, so no product
  name appears twice.
- **C. Always one level.** Every member a direct child of the assembly product; no nesting.

**Recommended: B.** It is what KiCad and the note want for the common case (every part sits on one base), and it keeps
the nesting that MCAD tools use to move a hinged sub-assembly. Nothing is lost: the root has no joint, so its children's
placements relative to it are the same numbers relative to the assembly. C throws away the joint tree that
`docs/plan-pose-export.md` decided to keep. glb keeps its node tree as it is; its root node already carries the
Y-up turn.

### The export reply (3.1)

Every `export` of scope assembly or plate-assembled, and `scope:"part"`, replies with what it wrote:

- `units: "mm"` (glb: `"m"`, as written);
- `bboxMm {min, max}` of the whole file, in the file's own coordinates;
- `parts: [{name, object, colour, colourFrom, solids, bboxMm}]`: each distinct part's box in file coordinates, its
  colour and the number of solids written for it (a part with two solids is named in a warning);
- `tree`: the products as written, nested as in the file (`{name, children}`), for STEP and glb;
- the seating plane: `minZMm` of the whole file, and the parts whose lowest point lies on it within 0.01 mm;
- for STEP, `colours: "per solid"` when every solid carries its own `STYLED_ITEM` colour (milestone 1 makes that
  always true), and the solids written uncoloured, if any (KiCad draws those grey).

Milestone 2 also checks the tree change keeps milestone 1's rule: lifting the root's children must not move any colour
from a shape onto an instance.

The numbers come from the poses and boxes the export already holds (`assembledBox`), not from reading the file back;
M6 proves they match a read-back in its tests. The window's Export dialog shows the same facts in its done line: "Wrote
tact_switch.step: 8 parts, 7 colours, box −3.0 … 3.0 × −3.05 … 3.05 × 0 … 3.5 mm."

### Decision D7: Set origin, a Model step for one part's own frame

A single part exported with `scope:"part"` is written in its own frame. When it was built in the wrong axes (the
tactile switch's base was built with X along the long side), today the only fix is a rebuild.

- **A. No new step**: rebuild in the right axes.
- **B. Set origin**, a Model history step that moves and turns the solid inside its own frame: `{kind:"setOrigin",
  point:[x,y,z], turn:[x,y,z]}`. `point` becomes the new 0, 0, 0; then the solid turns by `turn` (degrees about X, then
  Y, then Z, as every `turn`). Face and edge numbers do not change, since the shape does not.
- **C. Set origin with pose compensation**: B, and a part in an assembly keeps its place in design space because its pose
  takes the opposite move.

**Recommended: B, on a part outside any assembly.** On an assembly member it is disabled with the reason ("Set origin
moves a part's own frame; in an assembly, turn the assembly in Pose instead."), because C would make one Model step
also change Pose's data, with two undo stacks for one act. A recipe calls `ops::set_origin(point, turn)` before it
attaches the part. Its word is **origin**, which the Workplane tool also uses for its own local frame; the guide line
for both says the difference in one sentence: "Workplane sets where you type numbers; Set origin moves the solid."

## 5. One placement rule for primitives (A: item 1.2)

### Decision D8: the rule, and the old `origin`

Today `origin` means three different points (section 1, item 1.2), and `centre` already means the same point for every
kind: the middle of its box, which is halfway up the axis for a round kind and the centre of a sphere.

- **A. Write it down only**: a per-kind table in the schema and the guide, and the world box in every reply.
- **B. Change `origin` to the base centre for every kind**, as the note proposes.
- **C. Two new words beside `centre`, and `origin` retired for new calls.** `corner: [x, y, z]` is the min corner of the
  tool's own box before the turn, for every kind. `centre` stays as it is. `origin` keeps today's meaning wherever it is
  stored, and is refused where a caller types it new.

**Recommended: C, with A's table and echo.** B would silently move every box and wedge in every kept plugin and saved
`model_build` recipe that uses `origin`; the plugin corpus (`mcp/fixtures/plugins/api-1.*.rs`) calls `ops::boolean(op,
primitive, origin)` in eight files. The owner prefers a clean API over compatibility, but a plugin in use must never
change shape without a word. C gives the clean API and keeps every stored meaning:

- **Where `origin` keeps its meaning, forever:** history steps, saved `model_build` recipes, kept plugins and any recipe
  whose `//! api:` is below the bump, and `ops::boolean` (which stays, documented as the old form).
- **Where it is refused, with a sentence:** `model_apply`, `model_probe`, `model_apply_batch`, `plan_run` steps and a new
  `model_build` call, and a recipe that declares the new API or none. The refusal changes nothing and says how to say
  it: "origin means a box's corner but a sphere's centre, so it is no longer taken here. Give centre (the middle of the
  tool's box) or corner (the min corner of its box before the turn)."
- **New recipe builders:** `ops::boolean_centre(op, primitive, centre)` and `ops::boolean_corner(op, primitive, corner)`.
- **The window's Boolean card** shows Centre and Corner; its stored op is unchanged.

Why not `base` as a third word: a base centre is `centre` minus half the height along the axis, and a turned round tool
already echoes its axis's two ends. One more word would be one more rule to learn.

### The echo

Every reply of a boolean, probe or apply, gets `toolMm {min, max}`: the placed tool's world box, after the turn, in the
same frame as the reply's other numbers. It is computed in TypeScript from the kind, sizes, place and turn (exact for
every kind but `part` and `gear`, which read the engine's existing `toolBox` call, `crates/lime-model-occt/src/tree/handle.rs:259`).
No engine round trip for the common kinds, so no cost. When the tool's box misses the part's box, the reply says so
before the kernel does: "The tool's box (…) does not reach the part (…)."

### The table

The schema's `origin`, `centre` and `corner` descriptions, the ops guide and `docs/mcp-server.md` carry one table: each
kind, what `centre` is, what `corner` is, and what a stored `origin` meant. The same table fixes today's wrong schema
line for sphere, ellipsoid and torus.

### As built (milestone 4)

Where the build differs from the text above, or says what the text left open:

- **`centre` is the turn point, not always the middle of the box.** For a box, a wedge and every round kind but a gear
  and a part the two are the same. A gear's centre is halfway up its thickness, a hub not counted; a part's is the
  point it turns about on its axis (`partCentreZ`). The table says so per kind.
- **The gear op keeps `origin`.** `{kind: "gear"}` and `ops::gear(op, gear, thickness, origin)` place a gear by its base
  centre, its one meaning, and take `centre` and `corner` too. Only `{kind: "boolean"}` refuses a new `origin`;
  refusing the gear op would have broken every new recipe that uses `ops::gear`, with no builder in its place.
- **The refusal also covers** `model_define` ops, `model_edit {op}` and `render_view {op}`: each is an op typed new.
  `model_edit {patch}` and a `model_build {object, params}` rerun change stored ops and keep `origin`.
- **Recipe API 1.24.** Part colour (milestone 1) merged first and took 1.23, so this milestone is 1.24 and
  `docs/plan-rig.md` moves to 1.25. A recipe of 1.23 or earlier keeps `origin`. A rerun of a saved run's source keeps
  `origin` unless its text declares `//! api: 1.24` or later;
  a stamped run keeps the API its stamp records.
- **The miss sentence** is the reply's `note`, beside the `reason` the probe already gave ("The tool does not touch the
  part."), with both boxes in the frame the op was typed in.
- **`toolMm` of a box with rounded corners** is its unrounded box turned, a little larger than the tool when turned off
  the axes; a gear's and a part's come from the engine's `toolBox` as planned.
- **The Boolean card** shows Corner (the default) and Centre. A stored step opens in the place that reads its origin
  unchanged (a box by Corner, a sphere by Centre, a round kind by Centre, or by Corner when only its Z holds an
  expression), so a linked number stays linked.

## 6. Workplane axes in the schema, and named planes (B: item 1.3)

The reply already echoes `u` and `v` (section 1). What is missing is W, the schema's words, and a way to name a plane.

### Decision D9: named planes

- **A. Write the axes in the schema only.**
- **B. Also `plane: "XY" | "XZ" | "YZ"`** on extrude, revolve and a loft section, in place of `turn`, with `flip: true`
  to look from the other side.

**Recommended: B.** The axes of each named plane, from the plane turn convention the code already uses:

| plane | U | V | W (depth) | the same as |
|---|---|---|---|---|
| `XY` | +X | +Y | +Z | `turn:[0,0,0]` |
| `XZ` | +X | +Z | −Y | `turn:[90,0,0]` (the lesson at `mcp/nuggets.ts:180`) |
| `YZ` | +Y | +Z | +X | `turn:[90,0,90]` (found and pinned by milestone 5, `src/named-planes.test.ts`) |

`flip: true` turns the plane half round its V axis: W and U reverse, V stays up, so a drawing seen from the other side
still reads upright. `plane` with `turn` is refused ("Give plane or turn, not both."). The word `plane` is also
`mirror`'s field, where `"x"` names the normal; the two spellings cannot be confused (one letter against two) and the
guide line for each says which it is.

Everything else here is text and one field:

- The schema's `turn` says: "Plane turn, degrees about X, then Y, then Z. Unturned: U = +X, V = +Y, W = +Z. The reply's
  u, v and w give the axes it made."
- Replies echo `w` beside `u` and `v`.
- `workplane_set` takes `plane` too.

## 7. Proving what a file holds (B: items 3.2, 3.1)

### Decision D10: how to read a file without adding it

- **A. `mesh_import {keepOrigin:true}`**: import it where the file put it.
- **B. `mesh_import {inspect:true}`**: the same tool, nothing added.
- **C. A new read-only tool, `file_inspect {path}`.**

**Recommended: C.** Reading a file and adding it to the plate are two ideas: one changes the project and is undone, the
other changes nothing. A is a second way to import with a different frame, and it still changes the plate. C is small,
because the engine readers exist (`stepAssembly`, `stepSolids`). For a STEP it answers: units, products and the tree,
each instance's placement (a 4 × 4 matrix and, readably, its turn and move), each product's colour, solids per product,
each solid's volume and box, and the whole file's box, all in the file's own coordinates. Other formats come later
(3MF and glb have names, colours and transforms too); the first version refuses them with a sentence. It is listed in
`CHANGES_NOTHING` (`mcp/session/shared.ts:192`).

In the same milestone, `mesh_import` of a STEP that has colours fills each part's colour (D1), as the SketchUp read
does from its materials.

The note also asks to rename `mesh_import`, since it reads B-rep STEP. Not recommended: the tool's description already
lists STEP and SketchUp, and a rename breaks every client and plan file for a word.

## 8. The KiCad model (B: items 1.4, 4.3; note section 6)

### The rules a KiCad model must meet

Three sources, marked on each rule:

- **[KiCad]**: KiCad 10's 3D viewer, read from WebKiCad's line-by-line port of it (`component3d.ts`, `modelMatrix`), some
  of it seen on a real board. Desktop KiCad reads STEP through Open CASCADE's `STEPCAFControl`; that C++ was not read.
- **[KLC]**: KiCad's library conventions, read from their source on 2026-12-10 (the `klc` repository, commit `6e8cbad9`
  of 2026-10-04; the klc.kicad.org pages refused an automated read). Rule numbers are KLC's.
- **[unverified]**: from memory, not found in the sections read.

| # | Rule | Source |
|---|---|---|
| R1 | The model's origin lands on the **footprint anchor**. KiCad then applies the footprint's own 3D offset, rotation and scale; it has no other convention. | [KiCad] |
| R2 | That offset is 0, the rotation 0 and the scale 1:1:1: "The model must be aligned correctly to the footprint within the 3d modeling software." So the model's own 0, 0, 0 **is** the anchor. | [KLC] F9.3 |
| R3 | The anchor is the footprint's 0, 0: "the footprint anchor is _always located at the origin_ (0, 0)", so every pad in a `.kicad_mod` is already given relative to it. | [KLC] F6.2 |
| R4 | Surface-mount: the anchor "should generally be located on the centroid of the component body", with exceptions taken from the datasheet (non-symmetrical parts, some connectors). | [KLC] F6.2 |
| R5 | Through-hole: "the footprint anchor should be placed at the location of pin 1", so a THT model's origin is the centre of pin 1's hole. | [KLC] F7.2 |
| R6 | Because of R4's exceptions, a check must take the anchor from the footprint, never assume it. | follows from R3–R5 |
| R7 | z = 0 is the top of the board's copper. A surface-mount part's lowest points (its lead feet) are at z = 0. A through-hole part's leads go below 0 (about −3 mm on a 1.6 mm board). | [KiCad] |
| R8 | **Y is negated, nothing is mirrored.** A pad at footprint (x, y) sits under model point (x, −y, 0). The model is right-handed with Z up. Scale the model along its local axes, then apply rotZ(−rz) · rotY(−ry) · rotX(−rx), then add the model offset in mm without flipping its Y. | [KiCad] |
| R9 | Pin 1 at the top left (IPC-7351), or in the top-left quadrant when it cannot be the top-left pin; two-terminal and in-line footprints with pin 1 on the left; pin 1 in the middle of a side goes to the top. "Top" in the footprint is −y there, so +Y in the model (R8). | [KLC] F4.2 |
| R10 | Units: KiCad converts a STEP's units to mm, but write mm. Placements inside a STEP assembly are applied. | [KiCad], seen |
| R11 | Colour is read per solid, and per face when the file has one, from `STYLED_ITEM` → … → `COLOUR_RGB`, never from product names. A solid with no colour is drawn grey. Transparency was not checked. | [KiCad], seen |
| R12 | The file is `.step`, named as the footprint (`SOIC-8.kicad_mod` → `SOIC-8.step`), in a folder named as the footprint library with `.3dshapes` (`Capacitor_SMD.pretty` → `Capacitor_SMD.3dshapes`), referenced through `${KICAD9_3DMODEL_DIR}/`. | [KLC] F9.3 |
| R13 | Colours by material (black plastic, tin leads). One solid against an assembly: no rule known. | [unverified] |

What R8 means in practice: a footprint's pad list read as it is, without negating y, puts every pad of an asymmetric
part on the wrong side, and a part built with its long side along the wrong axis matches no pad at all. That second
case is exactly the tactile switch's version 2: the geometry was right and turned 90°.

### Decision D11: enforce or check

- **A. Enforce**: a recipe header makes Lime move the model so the rules hold.
- **B. Check and report**, nothing moves by itself.

**Recommended: B.** A model that Lime moves silently is a model whose numbers nobody typed; the agent needs to know its
frame was wrong, not to have it fixed behind its back. With D5 and D7 the fix is one call the agent makes, and the check
says which call (below).

### Decision D14: where the pads come from

- **A. A typed pads list** only.
- **B. The footprint file**: `model_check {kicad:{footprint:"path.kicad_mod"}}` reads its pads, its anchor, its courtyard
  and its 3D model entry; a typed pads list stays as the fallback when there is no file.
- **C. A footprint import**: the footprint drawn on the plate as a part.

**Recommended: B.** The first draft of this plan dropped `.kicad_mod` import as ECAD work; that was too broad. Reading
only what the check needs is small: a `.kicad_mod` is an s-expression, and the check needs a handful of its forms. It is
what makes checks (c), (d) and (f) below possible without retyping pads by hand, which is itself a place to get R8 wrong.
C is ECAD work and stays out (section 10).

What the reader takes, and nothing else:

- `(attr smd)` or `(attr through_hole)`: the part's kind (KLC F6.1 and F7.1 require it set). A typed `kind` wins.
- every `(pad "<number>" smd|thru_hole|np_thru_hole <shape> (at x y [angle]) (size w h) [(drill …)] (layers …))` on a
  front copper layer: number, centre, size, angle, shape (`rect`, `roundrect`, `circle`, `oval`; `custom` is taken as
  its `size` box and named in a warning), and the drill for a hole;
- the courtyard: `fp_line`, `fp_rect`, `fp_poly`, `fp_circle` and `fp_arc` on `F.CrtYd`, joined into one outline;
- the `(model …)` entry: its path, and its `offset`, `scale` and `rotate`, which R2 wants at 0, 1 and 0.

The anchor is the file's 0, 0 (R3), so nothing is read for it. A pad only on the back, a footprint with no front pads,
a file over 2 MiB (the milestone's proof says 2; this line first said 1), or one outside the paths the server reads is refused with a sentence. The reader is a few hundred
lines of TypeScript (`src/kicad-footprint.ts`), no dependency. Its test fixtures are written by hand for this plan, not
copied from KiCad's libraries.

### What the check does

`model_check {object, kicad:{footprint?: "path.kicad_mod", kind?: "smd"|"tht", pads?: [{number?, x, y, w, h, angle?,
drill?}]}}`, on a part or an assembly (all its members at their assembled poses, as `interference` reads them). Typed
pads are in the footprint's own numbers, as KiCad shows them, exactly as a footprint file holds them; the check does R8
itself. Every footprint point (x, y) is compared at model point (x, −y). A pad's outline is turned by its angle in the
footprint's numbers first and its corners are then mapped through (x, y) → (x, −y), so no separate rule for the sign of
the angle is needed in the model's frame.

| Check | What it reads | Needs the footprint |
|---|---|---|
| (a) **units are mm** | Lime's model is always mm; for a written file, the export reply and `file_inspect` give the file's units. | no |
| (b) **the seating plane** | SMD: the lowest point of the lead solids is z = 0 (within 0.01 mm). THT: the leads go below 0, and nothing but leads does. The lead solids are the parts named after a pad (`Pin N`, `Lead N`, `Pad N`) when those names cover every numbered lead pad; otherwise, with a footprint, the ones over a pad, and without one, the whole model's lowest point. A part that is no lead may touch z = 0 (a body flush with its terminals) but never go below it. | no |
| (c) **a lead on every pad** | SMD: every pad at (x, y) has a lead foot overlapping (x, −y) at z = 0 (the section 0.01 mm above the plane), with its overhang past the pad in mm. THT: a lead crosses z = 0 inside each plated hole's circle. Also listed: feet on no pad, pads with no foot. This is the check that catches a 90° turn. | yes, or typed pads |
| (d) **the origin is the anchor** | Follows from (c), since pads are given relative to the anchor. When (c) fails, the check tries the model moved by the mean offset of feet to pads, and turned by 90°, 180° and 270° about Z; when one of those matches, it says which call fixes it: "The model matches the pads turned 90° about Z: model_place {object:\"Base\", turnZ:-90} on the assembly's root." Without a footprint, SMD reports the X/Y box centre against 0, 0 as a hint only (R4 allows exceptions). | yes, for a verdict |
| (e) **every solid has a real colour** | In Lime: every part has a stored colour, not the palette (D3). For a written file: every solid has its own `STYLED_ITEM` colour (R11). | no |
| (f) **the body fits the courtyard** | The model's outline seen from above (its X/Y box, then its section at each part's widest level), with y negated, inside the `F.CrtYd` outline; how far out, and where. | yes |
| (g) **the model entry** | The footprint's `(model …)`: offset 0, rotation 0, scale 1 (R2), and a file name that matches the footprint's (R12). Warnings, not failures. | yes |
| standoff | The gap between z = 0 and the lowest point of every part that is not a lead, so a body flush with its leads reads `standoffMm: 0`. Reported, never judged: a datasheet decides it. | no |
| pin 1 | When a part is named after a pad (`Pin 1`, `Lead 1`), it is checked to lie over that pad. Otherwise pin 1 is the footprint's business (R9), not the model's. | yes |

Without a footprint and without typed pads, only (a), (b), (e) and the standoff are checked, and the reply says so.

2026-12-11, **leads by name**: when the parts named after pads (`Pin N`, `Lead N`, `Pad N`, the rule the pin rows use)
cover every numbered SMD or plated pad of the footprint or typed pads, the exposed pad included, those parts are the leads and no other part is, even one on the seating plane; the feet of (c) are cut from them
only. A leadless package (QFN, DFN) whose body is flush with its terminals (A1 = 0) then passes, with standoff 0 mm.
Otherwise (no part so named, only some pads named, or no pads at all) the leads are found by height as before, so a
model that names only `Pin 1` is judged as it was. The verdict ends with which way: "leads by name: 17 parts named
after pads", "leads by height", or "leads by height (1 of 17 pads has a part named after it)"; `seating.leadsFrom` is
`name` or `height`, and `seating.leadsFromWhy` gives that reason.

The reply ends in a verdict line: "KiCad model (SMD, footprint SW_Tactile.kicad_mod): seating plane at z = 0; 4 feet on
4 pads, largest overhang 0.15 mm (Lead 3); origin at the anchor; every part coloured; inside the courtyard by 0.21 mm;
standoff 0 mm."

### The header and the export

- **The header:** `//! kicad: smd` (or `tht`) in a recipe makes `recipe_run` end with this check on what it built and
  put the result in its reply as `kicad`. `//! footprint: <workspace path>` names the footprint; without it, pads come
  from a recipe param named `pads`, when there is one. The header changes no geometry. The word is `kicad`: `frame` is
  taken twice and `target` is already a plugin header key. Since recipe API 1.27 the recipe can read its footprint too
  (`s.footprint()`, section 20), and the check then checks the file the run read.
- **The export:** nothing KiCad-specific. M1 and M2 make every STEP right for it: millimetres (R10), one `STYLED_ITEM`
  colour per solid (R11), the tree, and a reply that says the box and the seating plane. The file name and folder of
  R12 are the agent's choice of `name`; the guide's KiCad section says them.

## 9. The rest

### Datasheet provenance on params (B: item 4.1)

#### Decision D12: where provenance is kept

- **A.** In the recipe's params only, shown and echoed; no file form yet.
- **B.** Also written to the STEP as product properties.
- **C.** Also a sidecar JSON next to every export.

**Recommended: A now.** The note's reader is a KiCad library reviewer. KiCad does not show STEP properties, and a
sidecar is a second file to keep in step with the first. Until a reviewer asks for a file, the facts live where the
agent and the person read them:

- Recipe number params get `.source("catalogue p2")`, `.tolerance(-0.6, 0.0)` (below and above the value, mm) and
  `.estimated()`. A param cannot be both sourced and estimated (refused at run).
- The plugin panel's field shows a small mark for estimated, and the source and tolerance in its tip.
- `recipe_run` and `nugget get` list each param with them; `recipe_run`'s reply adds a count: "6 of 14 values are
  estimated: baseH, standoff, …".
- Project variables (`model_params`) take the same three fields, so a value typed by hand can say where it came from.

### Ortho render with dimensions (B: item 4.2)

#### Decision D13: dimensions on `render_view`

- **A.** `dims: true` draws the overall box extents seen from that camera, with numbers, and a scale bar.
- **B.** A, and `dims: [{from:[x,y,z], to:[x,y,z], label?}]`: any measured distance drawn as a dimension line.
- **C.** Not now.

**Recommended: B.** The renderer is already orthographic; a dimension is a line, two ticks and a number in the camera's
plane. The numbers are the model's, to 0.01 mm, so comparing with the drawing becomes reading numbers. A point pair
from `measure` gives pitch and lead span. Nothing is drawn in the window; its Measure tool already does this live.

### Small fixes (C items, and the cheap B ones)

Each is checked against the code in section 1.

| Item | Fix | Not |
|---|---|---|
| 5.1 fillet limit | On a refused fillet or chamfer with `maxMm`, name the edges that limit it: probe each edge of the set alone at the asked size, at most 32 edges, only after a refusal, and list those that fail with their `maxMm`. | No new `convex` rule (both edge sets are convex) and no `exclude` (indexes from `edges_find` already do it). |
| 5.2 ellipsoid | Schema: "Ellipsoid: dx, dy, dz are full widths (diameters), placed by centre." A call with `radii` gets: "An ellipsoid takes dx, dy and dz, its full widths." | No `radii` alias: two words for one idea (R7). |
| 5.3 rerun | The "earlier run is still on the plate" sentence moves to `warnings`, first. | No replace-by-default: a person may run a recipe twice on purpose. |
| 5.4 slivers | If the kernel's history can say which step made a face, the sliver note names the step. If it cannot, drop this item. | No guessed attribution. |
| 5.5 queue hints | Only when the run took more than 2 s. | |
| 5.6 plan_run | The server instructions say `plan_run {steps:[{tool, args}]}`; the skill says steps. | No `calls` alias (R7). |
| 5.7 corner radius | A profile point may be `[u, v, r]`: r rounds that corner. The host turns it into a loop with arcs, as the recipe's `round_corners` does, and the echo shows the loop. | |
| 3.3 overlap note | "These parts overlap on the bed. Arrange separates them for printing; model_check {interference:true} checks the assembly. A part that is a model only can be set to Don't print." | No new `assembly_check` tool: `model_check {interference, exact}` is it. |

## 10. Not recommended

| Item | Why not |
|---|---|
| `export {frame:{turn, origin}}` or `{turn, move}` (1.1) | The file and the project would disagree, and no check in Lime could read the file's frame (D5). `frame` already means an animation sample on `export`. |
| `export {profile:"kicad"}` (6.4) | A bundle of options that M1 and M2 make right for every export; the KiCad check (M7) is where the rules live. |
| Lime moving a model to satisfy a frame header (6.1) | Silent moves (D11). |
| Changing what `origin` means (1.2) | Kept plugins and saved recipes would change shape without a word (D8). |
| `mesh_import {keepOrigin}` (3.2) | A second import mode; `file_inspect` reads without importing (D10). |
| Renaming `mesh_import` (3.2) | Breaks clients and plan files for a word. |
| A footprint import (6.2) | Drawing a footprint on the plate as a part is ECAD work. Reading its pads, courtyard and model entry for the check is recommended (D14). |
| STEP properties or a sidecar for provenance (4.1) | No reader yet (D12). |
| `radii` and `calls` aliases (5.2, 5.6) | Two words for one idea; a clearer refusal does the job. |
| A `convex` filter that separates bend edges from tip edges (5.1) | Both are convex; naming the limiting edges is the real fix. |
| `assembly_check {interference}` (3.3) | `model_check {interference, exact}` exists. |

## 11. The six questions

| Feature | 1. Stage | 2. One home | 3. Command | 4. When it cannot run | 5. Word | 6. Undo |
|---|---|---|---|---|---|---|
| Part colour | **Pose** (how a part looks in design space, as Glass) | Pose part panel, **Colour** swatch beside Glass | `pose-colour`, "Colour", group Pose, no key | Disabled with "Select a part." when nothing is selected | **colour** (label, `model_place {colour}`, `solid_new {colour}`, `s.colour`, guide) | One Pose step: Ctrl+Z in Pose, `plate_undo` |
| Export reply and tree | **App level** (export) | File → Export… (the dialog's done line) | `export-model` (exists) | As today | **export** | Changes nothing |
| Turning an assembly | **Pose** | Pose's Move on the root (exists) | `pose-move`, M (exists) | As today | **turn** (`turnX/Y/Z`) | One Pose step (exists) |
| Set origin | **Model** (it changes the solid's coordinates) | Model rail, beside Workplane and Scale solid | `model-set-origin`, "Set origin", group Model, no key | Disabled with "Set origin moves a part's own frame; in an assembly, turn the assembly in Pose instead." on a member, and "Open a solid first." with none | **origin** (`setOrigin`, `ops::set_origin`) | One Model history step: Ctrl+Z in Model |
| Corner and centre | **Model** | Boolean card (exists) | `model-boolean`, G (exists) | As today; `origin` typed new is refused with its sentence | **centre**, **corner** | One Model step (exists) |
| Named planes | **Model** | Sketch and Workplane cards (exist): a plane picker XY / XZ / YZ and Flip | `model-sketch` S, `model-workplane` Shift+U (exist) | As today | **plane**, **flip** | As the op (exists) |
| File inspect | **App level** | MCP only; in the window, Add to plate and Pose show a file where it put it | none (MCP only) | A file that is not STEP: "file_inspect reads STEP files for now." | **inspect** (`file_inspect`) | Changes nothing |
| KiCad check | **Model** (Check) | Model → Check, a **KiCad model** section (in the Check list, which Model's Check opens in Prepare; section 18): a Footprint… file picker, SMD/THT (filled from the file), and a pads table when there is no file | `model-check`, Shift+K (exists) | The section is disabled with "Select a part or an assembly."; a footprint that cannot be read is refused with its sentence | **KiCad model** (`model_check {kicad}`, `//! kicad:`) | Changes nothing |
| Provenance | **Model** | Plugins panel fields; Parameters panel for project variables | `model-plugins`, `model-parameters` (exist) | As today | **source**, **tolerance**, **estimated** | As editing a param (exists) |
| Render dimensions | MCP only (renders) | `render_view {dims}`; the window's Measure (exists) | none | `dims` in a turntable is refused: "dims needs one view." | **dims** | Changes nothing |

## 12. Not verified

- **Whether an imported STEP keeps the file's coordinates in design space.** A new part's `modelPose` is the identity,
  "where its file put it" (`src/plate.ts:172`), but the engine lowers a mesh onto z = 0 on reading and records it as
  `seatMm` (`mcp/session/plate.ts:93`). If design space keeps the file's coordinates, `plate_list.assembledMm` after
  `mesh_import` is already a read-back of the origin. M6 checks this first and records it here.
- **KiCad's 3D placement rules R1, R7, R8, R10 and R11** (section 8) come from WebKiCad's port of KiCad 10's 3D viewer,
  some seen on a real board; this plan did not read KiCad's code. Desktop KiCad reads STEP through Open CASCADE's
  `STEPCAFControl`, which was not read either: whether it takes a colour from an over-riding style on an instance is
  unknown, which is why milestone 1 puts every colour on a solid. Transparency was not checked. Before M7 merges, one
  model exported by Lime is opened on a real footprint in desktop KiCad and a screenshot goes in the PR: the feet on the
  pads, the colours, nothing turned. **Done in milestone 7 (section 18)** with KiCad 10.0: R1, R7, R8 and R11 hold for a
  Lime STEP, rendered by `kicad-cli pcb render` and read back from KiCad's own board STEP.
- **The KLC rules R2 to R5, R9 and R12 were read** from the conventions' source (commit `6e8cbad9`, F4.2, F6.2, F7.2,
  F9.3); klc.kicad.org itself refused an automated read. Two points first given from memory are **not** what the text
  says: the SMD anchor is the centroid of the body (F6.2), not the centre of the pad pattern, though the two are usually
  the same; and F9.3 says nothing on colours by material or on one body against an assembly (R13, unverified). Diode
  cathode placement was not found in F4.2.
- **The sign of a pad's angle** in a `.kicad_mod` against the screen (**pinned in milestone 7**: counter-clockwise on
  KiCad's screen, by `kicad-cli fp export svg`; section 18). It does not matter for pads at 0°, 90°, 180° or
  270° (a turned rectangle is the same rectangle), which covers nearly every part; M7 pins any other angle with one
  hand-made footprint compared in KiCad.
- **THT lead depth**: "about −3 mm on a 1.6 mm board" is WebKiCad's figure; the check only asks for below 0.
- ~~**The turn for the `YZ` plane**, and that `flip` keeps the plane right-handed.~~ Answered by milestone 5: `YZ` is `turn:[90,0,90]`, and every flipped plane is right-handed (U × V = W), pinned in `src/named-planes.test.ts` and against the kernel in `mcp/set-origin-occt.test.ts` (section 17).
- ~~**Whether the kernel can name the step that made a face** (5.4).~~ It can: every tree reply carries `stepFaces`, the
  node that made each face (A10, the window's colour by step). Milestone 8 names the step (section 19).
- ~~**The cost of naming the limiting fillet edges** (5.1) on a large set; capped at 32 probes, measured in M8.~~ About
  26 ms a probe on the test part (two edges named in 53 ms, `mcp/kicad-fixes-occt.test.ts`), so the cap of 32 costs
  under a second, and only after a refusal (section 19).
- **The window's Pose default colours**: not read. M1 lists every palette in `src/` and `mcp/` and keeps one.
- The memory note on clean API over compatibility, which the brief named, does not exist on this machine; D8 follows
  the owner's preference as the brief stated it.

## 13. Milestones

Each is its own PR into `main`, with this plan as its spec. Each PR's body lists the proofs it ran, with their output.

| # | What | Proof | Size |
|---|---|---|---|
| 1 | **Part colour** (D1–D4). `PlateObject.color`, the undo snap, `.lime` save and read, Duplicate and Split carry it. Pose draws it; the Colour swatch and `pose-colour`. `model_place {colour}`, `solid_new {colour}`, `plate_list`, `s.colour` (recipe API bump). One palette. D3's order in render, animation frames and every export (STEP, glb, 3MF, OBJ), app and MCP. `partColours` patterns. The export reply's `colour` and `colourFrom` per part, and the palette warning. In the STEP writer, every colour on a shape label, never an instance (a member in another colour becomes its own product), and colours in the flat form (section 3). | Unit: save and reopen keeps it; an older file reads without it; a slice request is byte-identical with and without a colour. MCP test: colour two parts, one of them with two members in two colours, export STEP tree and flat, read them back with `stepAssembly`: each part's colour is its own. A text test on the same files: every `MANIFOLD_SOLID_BREP` is the item of exactly one `STYLED_ITEM` whose chain ends in a `COLOUR_RGB` with the part's values (to 1/255), and the file has no `OVER_RIDING_STYLED_ITEM`; a third part has the palette colour of a render; `partColours {"Lead *"}` paints four parts. e2e: set a colour in Pose, undo, redo; screenshot in the owner's dark 1440 × 1000 view. | medium |
| 2 | **The frame of an export** (D5, D6). The STEP tree with the root one level up and `<member> group` sub-assemblies. The export reply: units, `bboxMm` whole and per part, solids per part, the tree, `minZMm` and the parts on it. The dialog's done line. The guide's sentence on turning an assembly by its root. | Rust test (`crates/lime-model-occt/tests/assembly_export.rs`): a root with three children reads back as one product with four direct children, no name twice; a hinge chain still nests; every solid still carries its own `STYLED_ITEM` colour and there is no over-riding style. MCP test: turn a root 90° about Z, export, read back: the boxes in the reply equal the read-back within 0.01 mm. | small |
| 3 | **Set origin** (D7). The `setOrigin` op in the kernel and the tree, its card, the command, `ops::set_origin`. | Rust test: volume and face count unchanged, box moved and turned as asked. MCP test: refused on an assembly member with its sentence; Ctrl+Z restores. | small |
| 4 | **One placement rule** (D8). `corner` on every kind; `origin` refused on new calls with its sentence, kept for stored steps, saved recipes, old-API plugins and `ops::boolean`; `ops::boolean_centre`, `ops::boolean_corner`; `toolMm` on every boolean reply; the table in the schema, the guide and `docs/mcp-server.md`; the Boolean card's Centre and Corner. | `mcp/plugin-corpus.test.ts` passes unchanged (every old plugin builds the same volumes). New test: for each primitive kind, `corner` and `centre` land where the table says, and `toolMm` equals the kernel's box of the tool. A saved project with `origin` steps reopens and rebuilds byte-identical. | medium |
| 5 | **Workplane axes** (D9). Schema text, `w` in the echo, `plane` and `flip` on extrude, revolve, loft sections and `workplane_set`. | Unit: each named plane, flipped and not, gives the table's U, V, W, right-handed. MCP test: an extrude on `XZ` and on `turn:[90,0,0]` give the same solid. | small |
| 6 | **File inspect** (D10). `file_inspect {path}` on the engine readers, STEP only, including which solids carry their own colour and which none (R11). `mesh_import` fills part colours from a STEP. Section 12's first question answered here. | MCP test: inspect an exported assembly: tree, placements, colours and box equal M2's reply. Import a coloured STEP: each part has its colour. | small |
| 7 | **The KiCad model** (D11, D14). The `.kicad_mod` reader (`src/kicad-footprint.ts`: attr, front pads, `F.CrtYd`, the model entry). `model_check {kicad:{footprint | pads, kind}}` with checks (a) to (g), the standoff and pin 1 by name, R8's y negation done once in the reader's output, and the turn-and-move suggestion of (d). The Check panel's section with its file picker. `//! kicad:` and `//! footprint:` in recipes. The guide's KiCad section (R1 to R12, the file name and folder of R12). | Unit, on hand-made footprints: an SMD four-pad footprint and a THT two-pin one parse to the right pads, holes, kind, courtyard and model entry; a back-only footprint and a 2 MiB file are refused. MCP test on a synthetic four-lead SMD part whose pads are asymmetric in y: right as built, every check passes; with y not negated (the reader bypassed) (c) fails, which proves the negation is done; moved 0.3 mm, (c) and (d) say 0.3 mm and the call that fixes it; turned 90° about Z, (c) fails and (d) says "turned 90°" with `turnZ:-90`; lifted 0.1 mm, (b) says so; a part left on the palette fails (e); a body 0.5 mm past the courtyard fails (f) with where. Without a footprint, the reply lists only (a), (b), (e) and the standoff. Section 12's KiCad check: one Lime STEP on a real footprint in desktop KiCad, screenshot in the PR. e2e: the Check section on the same part; screenshot. | medium |
| 8 | **Small fixes** (section 9's table). | One check per row in the PR body: each refusal or note quoted from a real call. | medium |
| 9 | **Provenance** (D12). `.source`, `.tolerance`, `.estimated` (recipe API bump), the panel marks, `recipe_run` and `nugget get`, `model_params` fields. | Recipe test: the three fields round-trip; both sourced and estimated is refused. e2e: the mark and its tip. | small |
| 10 | **Render dimensions** (D13). `render_view {dims}`. | Render test: a 20 × 10 × 5 box seen from the top shows 20.00 and 10.00; a point-pair dimension reads its distance. | small |

Order: A items first (1, 2, 3, 4), then the B items that cause the A ones (5), then proof (6, 7), then the rest. 1, 2 and
4 do not depend on each other and may run in parallel; 6 reads what 1 and 2 write; 7 uses 2's seating-plane numbers.

## 14. Questions for the owner

**Approved 2026-12-10: all fourteen as recommended** (D1 b, D2 a, D3 the order given, D4 a, D5 b, D6 b, D7 b, D8 c, D9 b, D10 c, D11 b, D12 a, D13 b, D14 b), after the KiCad conventions from the WebKiCad session were folded in.

1. **Colour (D1).** (a) per call only; (b) one stored colour per part; (c) a material library.
   **Recommended: (b)**, and the SketchUp plan's milestone 4 becomes "fill it from the material with the most area".
2. **Spelling (D2).** (a) `color` in code and file, **colour** in every word read; (b) `colour` everywhere.
   **Recommended: (a).**
3. **Which colour wins (D3).** Call, then animation, then part, then palette. **Recommended: this order.**
4. **Where it is drawn (D4).** (a) Pose, renders, frames and exports; (b) also Prepare; (c) also Model.
   **Recommended: (a).**
5. **Export frame (D5).** (a) a transform on export; (b) design space is the file's frame, turn the root in Pose;
   (c) both. **Recommended: (b).**
6. **STEP tree (D6).** (a) as today; (b) the root one level up, deeper chains nest; (c) always one level.
   **Recommended: (b).**
7. **Set origin (D7).** (a) none; (b) on free parts; (c) with pose compensation. **Recommended: (b).**
8. **Placement (D8).** (a) document only; (b) change `origin`; (c) `corner` and `centre`, `origin` refused for new
   calls and kept where stored. **Recommended: (c)**, with the table and `toolMm`.
9. **Named planes (D9).** (a) schema text only; (b) also `plane` and `flip`. **Recommended: (b).**
10. **Reading a file (D10).** (a) `mesh_import {keepOrigin}`; (b) `mesh_import {inspect}`; (c) `file_inspect`.
    **Recommended: (c).**
11. **KiCad (D11).** (a) enforce; (b) check and report. **Recommended: (b).**
12. **Provenance (D12).** (a) in params and replies; (b) also STEP properties; (c) also a sidecar file.
    **Recommended: (a) now.**
13. **Render dimensions (D13).** (a) the box; (b) the box and point pairs; (c) not now. **Recommended: (b).**
14. **Footprint pads (D14).** (a) typed pads only; (b) read pads, courtyard and the model entry from the `.kicad_mod`, typed pads as
    the fallback; (c) import the footprint as a part. **Recommended: (b).**

## 15. Milestone 1 as built (2026-12-10)

Milestone 1 met the code and kept to sections 3 and 13, with these departures and findings. Each says why.

### What section 12 left open

- **Palettes.** There were three: `mcp/render.ts` `PART_PALETTE` (ten hues chosen to survive a GIF's palette, used by
  `pose_animate` and `motion_run` frames), `src/pose-export.ts` `defaultMemberColor` (eight, used by every export in the
  window and over MCP) and an inline copy of those eight in `mcp/session/history.ts`. Pose itself draws every part in
  one theme colour (`colors.context`) and has no palette. The ten hues are the one palette now, in `src/part-colour.ts`;
  the other two are gone. An uncoloured part in an exported file therefore changes from the old eight-colour palette to
  the ten-colour one, so it matches a frame.
- **Where KiCad looks.** Verified on the files Lime writes: with every colour on a product's shape label, Open CASCADE
  8.0.2 writes one `STYLED_ITEM('color', (…), #solid)` per `MANIFOLD_SOLID_BREP`, its chain
  `PRESENTATION_STYLE_ASSIGNMENT` → `SURFACE_STYLE_USAGE` → `SURFACE_SIDE_STYLE` → `SURFACE_STYLE_FILL_AREA` →
  `FILL_AREA_STYLE` → `FILL_AREA_STYLE_COLOUR` → `COLOUR_RGB` with the sRGB values (28/255 is written 0.1098), and no
  `OVER_RIDING_STYLED_ITEM`, in the tree and the flat form alike (`mcp/part-colour-occt.test.ts`).

### Departures

1. **The reply's field is `colours`, not rows of `parts`.** Section 3 and section 4 put each part's colour in `parts`
   rows, but `parts` is a count in every export reply today and tests and clients read it as one. Milestone 1 adds
   `colours: [{object, name, colour, colourFrom}]` beside it, one row a member. Milestone 2, which turns `parts` into
   rows, should fold these in and free the name `colours` for its `"per solid"` verdict.
2. **Which replies carry it.** STEP (tree and flat), glb, 3MF and OBJ replies of scope assembly and plate-assembled
   carry `colours` and the palette warning; scope part carries `colours` without the warning (one part, no assembly).
   STL and the pose sheet hold no colour, so their replies say none. `export {scope: "part", format: "step"}` and
   `model_export_step` of a part with a colour write it on the part's solid and answer `colour` and `colourFrom`; a part
   with none is written exactly as before (no palette colour), so its file stays byte-identical.
3. **A member in a second colour.** Section 3 said it becomes its own product "as a scaled member already does". It is
   named after the member, and its shape is a copy of the part's (`BRepBuilderAPI_Copy`), so the file holds it as a
   solid of its own; the first colour keeps the part's name and shape.
4. **The flat file's colours** follow the same order (D3) as the tree's, one a solid, through a new `colors` field of
   the engine's `export` request and a colour argument of `lime_tree_write_step_many` / `write_step_named`
   (`StepColor`). A flat file with no colour (Split to print's pieces, a fit coupon) is written as before.
5. **render_view and the palette.** D3's last step is the palette. In `render_view` an uncoloured part keeps the render's
   own look, as today, so every existing render is unchanged; a coloured part is drawn in its colour in both views, and
   that colour yields to a step label's `colours` or a `highlight` on its faces (a call's `partColours` does not). The
   palette applies in animation frames and exports, as before. The milestone's proof "a third part has the palette
   colour of a render" is therefore checked against a `pose_animate` frame's palette colour.
6. **The window's animation swatches.** D3 says "its key colours, then its swatches". The window already put the Save
   dialog's "Use member colours" swatches first, because they are the person's choice over the script's keys; that
   order is kept, and both stand above the part's colour.
7. **Pose's looks.** A coloured part keeps its colour when selected or in the chain, tinted toward that look (30 % and
   18 %), so the selection still reads; a clash is drawn as a clash. The canvas says which parts are drawn in their own
   colour in `data-part-colors`.
8. **The Colour field** is always in Pose's part panel, disabled with "Select a part." in its tip when nothing is
   selected (rule 4 of "Where a feature goes"). Glass, beside it, is still hidden then; that predates this plan.
9. **`render_view {partColours}` patterns** say what they matched: the reply's `patterns: [{pattern, parts}]`. A
   pattern that matches nothing is a warning in `render_view`, `pose_animate` and `motion_run`. Patterns are applied
   before names, so a part named on its own keeps its own colour.
10. **Tandem.** A colour set over MCP reaches the window as glass does (`BridgePlateRow.color`, `""` for none) and every
    kept undo step takes it. A colour set in the window does not travel to MCP by `tandem_pull`, as glass does not.
11. **Recipes.** `s.colour(&part, hex)` is recipe API 1.23. Milestone 4 adds recipe builders too; whichever of the two
    merges second takes 1.24 (`docs/plan-rig.md` moved to 1.24 here). Milestone 4 merged second and took 1.24;
    `docs/plan-rig.md` moved again, to 1.25. `solid_new {colour}` of a fit coupon is refused:
    a coupon is two parts.
12. **Where the test runs.** The real-OCCT proof (`mcp/part-colour-occt.test.ts`) runs in CI's "MCP server against real
    Open CASCADE" step with the other kernel tests, not in `tools/unit-tests.txt`, whose chain has no kernel.

## 16. Milestones 2 and 6 as built (2026-12-10)

Milestones 2 (the frame of an export) and 6 (file inspect) landed as one PR, as the owner asked for small milestones to
be merged. They keep to sections 4, 7 and 13, with these departures and findings. Each says why.

### What section 12 left open

- **An imported STEP keeps the file's coordinates in design space.** Verified in `mcp/step-frame-occt.test.ts`: the
  pieces of `mesh_import {pieces: true}` stand at `assembledMm` equal to the file's boxes, and a file whose lowest point
  is at z = 5 imports on the bed (its print layout) with `assembledMm` at z = 5. So `plate_list.assembledMm` after an
  import is already a read-back of where the file put the part; `file_inspect` reads it without adding anything.

### Departures

1. **`parts` is one row a member, not a row a distinct part.** Section 4 says "each distinct part's box", but two
   members of one part stand in two places, so each has its own box and may have its own colour. A row is
   `{object, name, colour, colourFrom, solids, bboxMm}` per member, as milestone 1's `colours` rows were. The old count of
   distinct parts moves to `distinctParts` in every `export` and `pose_export` reply; the five test lines that read the
   count read it there now, with the same numbers. `model_export_step {assembly}` already had `parts` rows: they keep
   `assembledMm` (the part at its own model pose) and gain `bboxMm` (at the pose written), `solids` and the colour.
2. **`colours` is the per-solid verdict:** `"per solid"`, `"some solids"` or `"none"`, with `uncolouredSolids` (a count)
   and `overridingStyles` when there are any. It is the one fact read from the file itself: the written STEP's text, by
   the same rule as milestone 1's proof (`src/step-text.ts`), so the verdict is the file's, not a promise. Everything else
   comes from the poses and boxes the export holds, as section 4 says.
3. **The seating plane** is `minZMm` and `onMinZ` (the names of the parts whose lowest point is within 0.01 mm of it).
4. **Several roots.** D6 lifts the one root of an assembly. A plate written assembled has one root per assembly and per
   free part; lifting them all would merge every assembly's first level into one. There, each root with children stays a
   `<root> group`. The group's instance is named `<member> group` as well as its product, so no name appears twice in
   the tree either.
5. **The reader says the file's structure.** `stepAssembly` now gives `tree` (instances as nested), each product's
   `solids`, `colouredSolids` and `color`, and each instance's `colorOn` (`solid`, or `instance` for an over-riding
   style). An instance's `parent` is now the node that holds it in the file (the assembly or a group), not its joint
   parent: the file has no joints, and with D6 the two differ.
6. **Boxes are the kernel mesh's**, the same mesh `plate_list.assembledMm` reads, so a curved part's box can sit inside
   the exact one by up to its chord (0.05 mm by default). The proofs compare boxes and a cylinder, which agree to
   0.01 mm with the read-back; a part whose extreme falls between mesh vertices may not.
7. **Formats.** STEP (tree, flat and part) and glb, 3MF, OBJ and STL carry `units`, `bboxMm`, `parts`, `minZMm` and
   `onMinZ`. STEP and glb add `tree` (a glb's is its node tree, the joints as written); a part export has no tree. A glb
   says `units: "m"` as written, but its boxes are millimetres with Z up, and its `axes` sentence says the root node
   scales and turns them. STL rows have no colour, and the pose sheet gives `distinctParts` only.
8. **A part written as more than one solid** is named in `warnings`; `solids` comes from the engine's export reply
   (`pieceSolids`), counted on the shapes written.
9. **The window's done line.** The STEP toast keeps its first sentence, which an e2e spec reads ("Saved body.step:
   2 members (2 parts) as a STEP AP242 assembly."), and adds "Box 0 … 10.0 × 0 … 10.0 × 0 … 10.5 mm, 2 colours." A
   seated spring is left out of that box: the window holds its print-length mesh, not the length written. A part's own
   STEP says "Saved base.step: 1 part, 1 colour, box … mm."
10. **`file_inspect`** answers `units` (the file's own; every number is millimetres, as Open CASCADE converts them),
    `assembly`, `tree`, `products`, `instances` (`matrix` 4 × 4, `turnDeg` read as `model_place` reads a turn,
    `moveMm`, `colour`, `colourOn`), `solids` (name, volume, box, colour), `bboxMm`, `minZMm`, `onMinZ`, `colours`,
    `uncoloured` (the solids with none) and a note. It may run as a background job like `mesh_import`. A file that is not
    STEP is refused with code `bad-argument` and the plan's sentence.
11. **STEP colours on import.** `mesh_import {pieces: true}` gives each piece its solid's colour (`stepSolids` now
    returns `colour` per solid: on its instance, its product or the solid). One object takes the file's only colour,
    or, when its solids carry several, the colour on the most volume, as the SketchUp read takes the material with the
    most area; the reply says `colour` and `colourFrom: "file"`. A file with no `COLOUR_RGB` costs no extra read.
    Separate keeps the part's own colour (milestone 1), not the file's. ~~The window's Add to plate does not fill colours
    yet.~~ Built with milestones 8 to 10 (section 19): Add to plate and the import's "open as pieces" offer take the
    file's colours by the same rule, from `src/step-text.ts`.

## 17. Milestones 3 and 5 as built (2026-12-10)

The owner asked for the two small milestones as one PR: Set origin (D7) and workplane axes (D9). They kept to sections 4,
6, 11 and 13, with these findings and departures. Each says why.

### What section 12 left open

- **The `YZ` plane is `turn:[90,0,90]`.** Under the turn every profile takes (about X, then Y, then Z; `eulerOrient` in the
  app, `frame_of` in the kernel), it gives U = +Y, V = +Z, W = +X. Flip is a half turn round V, so the flipped turns are
  `XY` `[0,180,0]`, `XZ` `[90,0,180]` and `YZ` `[90,0,-90]`, and every one of the six is right-handed (U × V = W).
  `src/named-planes.test.ts` holds the table, flip and right-handedness; `mcp/set-origin-occt.test.ts` extrudes a
  10 × 4 profile 2 mm on each of the six and reads the kernel's own box along the table's U, V and W. Section 6's table
  now names the turn.

### Departures

1. **Set origin's numbers are always the part's own frame.** Section 4 says the point becomes "the new 0, 0, 0" without
   saying in which frame it is typed. A part with a design pose would read a model-space point differently from its
   file, and the step exists for the file's frame, so `point` and `turn` are in the part's own frame over MCP, in a
   recipe and on the card, and `toSolidOp` leaves the op as it is.
2. **The print layout does not move.** Section 4 is silent on Prepare. The plate mesh is the solid in its own frame, so a
   set origin with a turn would have turned the part on the bed (a turn about X stands it on another face). When the
   plate takes a solid that Set origin steps turned, its orient takes the turn back (`originTurnBetween`,
   `orientAfterOrigin` in `src/model-set-origin.ts`; app commit and `model_commit` alike, and back again when a commit
   goes up past the step). The part lies on the bed as before; Prepare's turn fields show the turn taken back. The
   design-space place of a free part does move with its frame, as D7 B decided.
3. **Refused on the root too.** Section 4 says "on an assembly member"; the root is a member, and turning it in Pose is
   the sentence's own advice, so it is refused with the same sentence.
4. **Checked from numbers, as Scale is.** The step cannot fail to fit: its probe answers "This origin fits: the part
   moves and turns in its own frame, and its shape stays." without the kernel, and `model_probe` gives the new box in its
   metrics. A step that changes nothing (0, 0, 0 with no turn) is refused in the app, over MCP and in the kernel.
5. **Faces keep their step.** The kernel moves the shape with `BRepBuilderAPI_Transform` and records each face as modified
   into its moved copy, so face and edge numbers and each face's step (colour by step) stay; the Rust test checks the
   numbers, the areas in order and `stepFaces`.
6. **The card.** Set origin is the Frame group's second tool, after Workplane, not beside Scale solid: Workplane and Set
   origin are the two frame tools, and the tip and the card's note carry the sentence that tells them apart. Its six
   numbers drag like every Model number: a dot that drops the new origin on the solid, and three docked turn rings.
   "Open a solid first." is not needed as a tip: the Frame group is not shown without a solid, as for Workplane.
7. **Named planes in the window.** The Sketch chooser already offers XY, XZ and YZ with exactly these axes
   (`originFrame`, held to the table by the unit test). Flip is not added there, because a sketch stores its plane by
   name (`{kind: "plane", name}`) and a flipped one would need a new stored form; the Workplane card gets XY, XZ, YZ and
   Flip, and a sketch on a flipped plane is Sketch on Workplane after it. A named plane in the card keeps the frame's
   origin.
8. **The field rules.** `plane` without `origin` is through 0, 0, 0; `plane` with `turn`, `plane` with a face and `flip`
   without `plane` are each refused with a sentence. The stored op keeps the turn the name stands for, so no file and no
   kernel call changes. `w` is echoed wherever `u` and `v` were, sweeps included, and the sweep section's `turn` has the
   same words.
9. **Recipes.** `ops::set_origin(point, turn)` is recipe API 1.25 (`docs/plan-rig.md` moves to 1.26); named planes need
   no builder, so a recipe of any level sends `plane` and `flip` with `.set`. The corpus plugin is
   `mcp/fixtures/plugins/api-1.25-set-origin.rs`; re-recording the corpus changed none of the 1.0 to 1.24 records.
10. ~~**Left for later.** A part's stored workplane is in its own frame and does not follow a Set origin step.~~ Built with
    milestones 8 to 10 (section 19): the workplane follows the solid through the step, and Undo takes it back.

## 18. Milestone 7 as built (2026-12-10)

Milestone 7 (the KiCad model check) kept to section 8, D11 and D14: the check reports and never moves anything, the
footprint is read and nothing is imported, and R8's y negation is made once, in the reader's output
(`toModelFrame` in `src/kicad-footprint.ts`), for a footprint file and a typed pads list alike. The checks are
`src/kicad-check.ts`, shared by `model_check {kicad}` (`mcp/session/kicad.ts`) and the window's section
(`src/ui/kicad-section.ts`). The seating plane and the boxes are the export reply's own numbers (`exportFacts`, and
`assembledBox` over MCP), so `minZMm` and `onMinZ` in a check and in the next export are the same.

### What section 12 left open

- **Desktop KiCad.** KiCad 10.0 is installed on the build machine. The four-lead switch of the MCP test, exported by
  Lime as `SW_Lime_4Lead.step`, was placed on the hand-made footprint twice on one board, once as built and once with its
  leads turned 90°, each model entry at offset 0, rotation 0 and scale 1, and rendered with `kicad-cli pcb render`
  (`docs/screenshots/kicad-check/kicad-desktop-top.png`, `kicad-desktop-iso.png`): the model as built has its feet on
  the pads, Lead 1 (gold) on pad 1 at the top left, every solid in its own colour; the turned one stands off its pads.
  KiCad's own board STEP (`kicad-cli pcb export step`), read back with `file_inspect`, puts Lead 1 of the footprint at
  (100, 80) at x 96.4 … 97.6, y −78.4 … −77.6, z 1.6 … 1.9: pad 1 at footprint (−3, −2) is under model (−3, 2) (R8), the
  model's z = 0 is the board's top (R7, a 1.6 mm board), and every solid kept its colour (`colours: "per solid"`, R11).
- **The sign of a pad's angle.** `kicad-cli fp export svg` of a 4 × 1 mm pad at `(at 0 0 30)` plots its long side
  rising to the right: an angle turns a pad counter-clockwise on KiCad's screen, in the footprint's numbers. The reader
  turns it that way before it negates y, and a unit test pins KiCad's plotted corners.

### Departures

1. **Where the section is.** The Check list has lived in Prepare since A4; Model's Check button and Shift+K open it
   there. The KiCad model section is the last section of that list. It reads design space (each part at its model pose),
   not the print layout, whatever stage shows the list.
2. **The pads table** is a text field, one pad a line (`number x y w h [drill]`, the footprint's numbers). It is the
   fallback when there is no file, as the plan says; a table with rows to add and remove was more UI than the fallback
   needs.
3. **Files over 2 MiB** are refused, as the milestone's proof says; section 8 said 1 MiB and now says 2.
4. **Which parts are leads.** With pads, an SMD lead is a part whose lowest outline stands on a pad and that is as low as
   the lowest such part, so a body that stands off the board over a pad is not a lead. A model turned off its pads has
   no part on a pad; then the parts on the seating plane stand in, so (b) and (d) still read its feet. Without pads, the
   parts on the seating plane (SMD) or below z = 0 (THT) are the leads.
5. **(c) also fails on a shared shift.** A model moved 0.3 mm still has every foot over its pad, so "a lead on every pad"
   alone would pass it. (c) fails when every foot sits off its pad the same way by more than 0.05 mm (`shiftMm`), and
   says so; (d) then names the move. The shift is read from pads with one foot each, so an asymmetric pattern counts.
   A foot on no pad is listed (`offPad`) and named in a warning, not a failure: a body resting on the board looks the
   same from below.
6. **(b) cuts at the leads' own lowest point.** (c)'s section is 0.01 mm above the leads' lowest point, not above z = 0,
   so a lifted model fails (b) alone, with the call that sets it down (`model_place {object, z}`), and its feet are still
   judged against the pads.
7. **The call (d) names is absolute.** model_place's turns and places are absolute, so the call composes the fix (a
   turn of 90°, 180° or 270° about Z through 0, 0, then a move) with the root's pose now: a model whose geometry is
   turned 90° gets `turnZ:-90`, and the same model turned by its root gets `turnZ:0`. The reply gives `turnedDeg` (how
   the model stands), `fixTurnZDeg` and `fixMoveMm` (the change), `fix` (the call's fields) and `call` (its text).
8. **A free part** is checked at its model pose, where `export {scope: "assembly" | "plate-assembled"}` writes it; when
   that pose is not the identity the note says that `scope: "part"` writes the part in its own frame instead. Set
   origin (milestone 3, section 17) is the fix there, and the note names it.
9. **The standoff** is null, with a sentence, when the body and its leads are one part: it cannot be told from them.
   Separate parts read their real gap (a body flush on the board reads 0).
10. **(f) reads every vertex seen from above** against the courtyard, instead of the box and then a section per part:
    as cheap for these sizes, and exact for the mesh. The reply gives how far inside (`insideByMm`), or how far out
    (`outMm`), where (model and footprint numbers) and which part.
11. **(g)** also warns when the model file is not a `.step` (KiCad's own libraries ship `.wrl` beside it; Lime writes
    STEP).
12. **Pins by name** take `Pin N`, `Lead N` and `Pad N`; a part named after a pad the footprint lacks is said.
13. **What the reader skips:** paste-only pads (no copper, as an exposed pad's paste windows), back-only pads (counted
    in a warning), and NPTH holes for (c); a `custom` pad is its size box with a warning; an oval hole is its smaller
    width. KiCad 5 files (`(module …)`, an arc by centre and angle, a model offset `(at …)` in inches) are read too.
14. **The recipe headers need no API bump.** `//! kicad:` and `//! footprint:` are read by the host from the source, as
    `//! budget:` is; the recipe language does not change. A bad `//! kicad:` word is said in the reply's `kicad`, and
    the run stands. Pads from a param named `pads` take a list or its JSON text.

## 19. Milestones 8, 9 and 10 as built (2026-12-10)

The last PR of the round: the small fixes (section 9), provenance (D12) and render dimensions (D13), with the two
leftovers of sections 16 and 17. They keep to sections 9, 11 and 13, with these findings and departures. Each says why.

### What the code held

Every row of section 9's table was checked against `main` after #1023 to #1026 first; none had been fixed by them
(the ellipsoid's fields still said "Box X.", the earlier-run sentence was still `earlier` in the reply body, queue hints
fired at any run time, the instructions still said only "runs several calls in one", the overlap note was the old one,
a fillet refusal carried `maxMm` only, a sliver note named no step and a profile point took two numbers).

### Small fixes (milestone 8)

1. **5.1, the edge that limits a fillet.** On a refused fillet or chamfer of two or more edges with `maxMm`, the host
   probes each edge alone at the asked size (at most 32, only after a refusal) and answers `limitedBy: [{edge, maxMm}]`
   and a sentence: "The fillet did not fit these edges. The largest that fits is 1.97 mm. Alone, this edge does not
   fit: edge 16 (1.97 mm); the others do. Leave it out, or fillet it smaller in a step of its own." When every edge fits
   alone the sentence says they limit each other where they meet. A set picked by a `fromNode` filter (which the kernel
   expands) is not split. MCP only: the window's fillet card keeps its own refusal.
2. **5.2, the ellipsoid.** The schema's `primitive` says "Ellipsoid: dx, dy, dz are full widths (diameters), placed by
   centre." (`dx`, `dy`, `dz` keep "Box X." and the like, which `mcp/back-cover.test.ts` pins). `radii` is refused with "An ellipsoid takes dx, dy and
   dz, its full widths." on a boolean and on `solid_new` alike (a tool's own field gets that hint too, not the field list).
3. **5.3, the rerun.** The "still on the plate" sentence leads `warnings`; the reply's `earlier` field is gone (one
   test read it, and now reads `warnings[0]`).
4. **5.4, slivers.** Section 12 asked whether the kernel can name the step that made a face: it can (`stepFaces`), so the
   item is built, not dropped. The MCP keeps `stepFaces` on its solid, and the note says "5 made by \"speck\"", with
   `slivers.steps: [{step, node, faces}]`, a step's own name first, then its label.
5. **5.5, queue hints** come only when the run took more than 2 s (`QUEUE_HINT_MS`); the `queued` count stays.
   `mcp/recipe-queue.test.ts` keeps its hint check on a run slowed past 2 s and adds a fast run that gets none.
6. **5.6, plan_run.** The instructions say `plan_run {steps:[{tool, args}]}`; the skill says steps.
7. **5.7, corner radii.** A profile point `[u, v, r]` rounds that corner on extrude, revolve, loft and sweep sections
   (`src/modeling/profile-corners.ts`, the MCP's calls and the window's recipe calls alike). The host sends the op as
   one loop of lines and arcs; the stored op holds the loop, so no file and no kernel call changes, and the reply's
   `roundedProfile` echoes it. A radius that does not fit its sides is refused with how much fits: "profile[0]: the
   corner radius does not fit the side from point 0 to point 1 (8 mm). At most 3 mm fits there, with the corner at its
   other end as it is." A radius with `smooth`, on a straight run, or below 0 is refused. A sweep's own `profile` takes
   no loops, so it keeps `[u, v]` points; its sections take radii.
8. **3.3, the overlap note** names the tools as well as the words: "These parts overlap on the bed. Arrange
   (plate_arrange) separates them for printing; model_check {interference:true} checks the assembly. A part that is a
   model only can be set to Don't print (object_place {dontPrint:true})."

### Provenance (milestone 9, recipe API 1.26)

9. **The crate.** `Number::source`, `Number::tolerance(below, above)` and `Number::estimated()`; the tolerance is in the
   param's unit, not always mm. `get()` refuses a param with a source that is also estimated, and a tolerance whose
   first number is above its second, in describe mode too, so such a plugin is never kept. A run tells the host each
   number param it reads (`{"param": …}`, a line that takes no reply), so the calls a recipe sends do not change: the
   corpus plugin `mcp/fixtures/plugins/api-1.26-provenance.rs` records the values alone, and re-recording the corpus
   changed none of the 1.0 to 1.25 records. `docs/plan-rig.md` moves to 1.27.
10. **recipe_run** lists every number param the run read in `params: [{name, value, unit, source, tolerance,
    estimated}]` only when one of them has any provenance, so other replies are unchanged, and the count goes in
    `notes`: "2 of 4 values are estimated: standoff, leadT."
11. **nugget get** lists them in the header's `params`, as describe mode writes them; a find row says "estimated" or
    `from "<source>"` after a param.
12. **Project variables.** `model_params {about: {name: {source, tolerance, estimated}}}`; `{}` forgets one, a name not
    set is refused, the reply's `about` lists them and its `note` counts the estimated. Saved as the project's
    top-level `parameterProvenance`, beside `parameters`, so an older app ignores it. The window's Parameters panel shows
    them (an estimated row is marked, the tip gives source and tolerance) but does not edit them: they are set over MCP
    or by a file, and a row renamed in the panel leaves its provenance behind on save.
13. **The marks.** The Plugins panel marks an estimated field "est." in the warning colour, and every field's tip gives
    its source and tolerance after its help.

### Render dimensions (milestone 10)

14. **`render_view {dims}`.** `true` draws the box extents seen from that camera, an axis seen end on left out, each a
    dimension line outside the drawing with its number to 0.01 mm, and a scale bar of a round length; a list of `{from,
    to, label}` draws the box and each point pair. Points are typed in the frame ops are typed in (model space in
    `view: "assembly"`) and refused on a mesh part and in the print view, which have no part frame. The picture keeps
    twice the margin for the lines. The reply's `dims` lists what was drawn and `dimsFrame` the box's frame. A small
    5 × 7 font draws the numbers and labels (capitals, digits, `.`, `-`, `:`; anything else a space). Nothing is drawn
    in the window, as D13 says.

### The leftovers of sections 16 and 17

15. **Set origin and the stored workplane.** A workplane set before a Set origin step now follows the solid through it:
    the frame moves by the step's own move and turn (`workplaneThroughOrigin` in `src/model-set-origin.ts`, over every
    Set origin step between the two steps, undone up the tree and done down it), so a frame set on a face stays on that
    face, and Undo, Redo, a jump or an edit of the step moves it back or by the difference. Over MCP the session checks
    each part's step before and after every call; in the window the tree store tells its listeners when a tree moves to
    another step, and the open part's workplane steps move with it. The global frame never moves. A workplane typed
    with expressions keeps its numbers and drops its links, since the text was typed in the old frame.
16. **Window import colours.** Add to plate gives a STEP file's part its colour as `mesh_import` does (its only colour,
    or the colour on the most volume, `stepImportColour` in `src/step-text.ts`, which both now call), read before the
    edit so part and colour are one undo step. The import's offer to open the file's solids as pieces gives each piece
    its solid's colour, as `mesh_import {pieces}` does. Found on the way: the window's Separate of a STEP file's solids
    dropped the part's colour (milestone 1 said it carries it); it keeps it now.

## 20. A recipe reads its footprint (recipe API 1.27, 2026-12-11)

The host change of the KiCad building blocks plan (Phase 1, section 4 of its spec, as the coordinator's review
approved it). A recipe asks for the footprint it is built for instead of taking pads as numbers.

1. **The calls.** `s.footprint()` and `s.footprint_file(path)` send the recipe call `footprint {}` or
   `footprint {path}`. The host reads the file with the reader `model_check {kicad}` uses (`footprintFile` in
   `mcp/session/kicad.ts`, `readFootprint` in `src/kicad-footprint.ts`): R8 applied once, the 2 MiB cap and the same
   refusal sentences. The reply is the reader's JSON with `file`, `sha256` and `bytes`; the crate reads it as
   `lime_recipe::kicad::Footprint` (`Pad`, `PadType`, `ModelEntry`, `Kind`, `XY`; `pad`, `smd_pads`,
   `box_of_pads`). It is not an MCP tool, so the schema budgets are unchanged.
2. **Which footprint.** The first of: the path `footprint_file` gives, a non-empty text param `footprint`, the
   `//! footprint:` line, a `pads` param (typed pads: no file, no courtyard, the kind from `//! kicad:`). With none,
   the call is refused: "This recipe names no footprint: add //! footprint: <path>, a text param footprint, or a pads
   param [{number, x, y, w, h}] in the footprint's own numbers." The order is `footprintSource` in
   `src/recipe/footprint.ts`, shared by both hosts.
3. **The check.** The `//! kicad:` check at the end of the run checks the first footprint the run read, as read (not
   read again). A run that read none follows the same order, so a `footprint` param counts there too.
4. **Reproducibility.** The run's reply lists the files read as `footprints: {path: {sha256, bytes}}`. They are kept
   with the run (its row in the project's `rustRecipes`) and in the plugin stamp on its parts, which `recipe_run {keep}`
   promotes to the kept plugin; the plugin file itself carries no footprint, since the file is read again each run. A rerun or a rebuild that reads a changed file stands, with a warning that names both hashes.
5. **The Plugins panel.** Each of the five built-in families accepts a local `.kicad_mod`. Its text is kept
   in the run's footprint parameter, so a saved part rebuilds offline. The snapshot stays fixed when the
   original file changes. Explicit workspace paths still require MCP. Recipes declaring typed pads retain
   that option.

## 21. Check the footprint kept with a part

Model → Plugins (`model-plugins`) checks the posed parts on Preview and Apply. A failed check gives the first
issue and leaves the decision to the user. Apply keeps its usual undo step. The check changes no geometry.

Prepare → Check (`model-check`, Shift+K) reads the most recent footprint on the assembly root's active History
path. Selecting a child checks the whole assembly. A picked file overrides the saved copy for comparison.
**Clear file** enables typed pads. **Use saved** restores the snapshot. Neither action edits the project.
The controls explain when no part or file is available. Changing to a different part clears the temporary
comparison. An unreadable footprint clears the previous verdict.

## 22. Tier 2 proposal — six more KiCad families

Start with diodes. A reversed diode can have perfect pad coverage. The first acceptance test swaps only
the pad names and must catch the reversal. Ship one family per PR after plan review, in the order below.

### Where each family lives

These six answers apply to **every** row below. The family heading supplies its word and recipe id,
and each refusal supplies a disabled reason.

1. **Stage.** Model builds the part. Prepare checks the placed assembly.
2. **Home.** Model → Plugins, in the existing KiCad library. Use the existing footprint picker and snapshot.
3. **Command.** `model-plugins`, Plugins, Model, Ctrl+Alt+L. Recheck with `model-check`, Check, Tools,
   Shift+K in Prepare. No per-package shortcuts.
4. **Unavailable.** Keep Preview and Apply visible with a reason when the runner is unavailable, the
   size is unknown, or inputs fail the family rules. A check finding after a valid build stays advisory.
   MCP returns the same one-sentence refusal. A named part can run without a footprint except in family 6.
5. **Word.** Use the heading label in Plugins, the recipe description, MCP and the guide. Keep the
   stable id for saved runs. Use the existing Plugins command to open the family.
6. **Undo.** Preview and Check make no edit. Apply adds the whole assembly in one Model undo step.
   Ctrl+Z removes it, redo restores its snapshot even when the file has changed.

### Named rows and limits

Use millimetres. Keep each cited nominal, limit and tolerance with its drawing symbol, revision and page.
A maximum stays a maximum. Mark an uncited rendering choice `estimated`, including a midpoint chosen
when no nominal is given. A user override is `typed`. Keep footprint-derived values separate from both.
Each quoted refusal illustrates the message for that case. Give a specific remedy for each other case.

#### 1. Moulded diode — `kicad-diode-smd`

- SOD-523, SOD-323, SOD-123 and SOD-123F use Nexperia package information, figure 1, p. 2 each.
  [SOD523](https://assets.nexperia.com/documents/package-information/SOD523.pdf) is dated 1 Sep 2026.
  [SOD323](https://assets.nexperia.com/documents/package-information/SOD323.pdf),
  [SOD123](https://assets.nexperia.com/documents/package-information/SOD123.pdf) and
  [SOD123F](https://assets.nexperia.com/documents/package-information/SOD123F.pdf) are dated 27 May 2022.
- SMA (DO-214AC) uses Vishay [95400](https://www.vishay.com/docs/94118/vs-10mq060ntrpbf.pdf#page=5),
  9 Jul 2010, PDF p. 5. SMB (DO-214AA) uses [88385](https://www.vishay.com/docs/88385/sm6t.pdf#page=4),
  9 Jan 2024, p. 4. SMC (DO-214AB) uses [88303](https://www.vishay.com/docs/88303/15smc.pdf#page=5),
  9 Mar 2026, p. 5.
- Cite body length, width, height, span, terminal width, thickness and foot length where dimensioned.
  Follow each drawn bend or flat foot. Estimate unspecified bend radii, mould draft and flush cathode
  stripe width and inset. The stripe cannot raise the package height.
- In the canonical top view the stripe is at −X. Accept 1/2, K/A or C/A with 1, K or C as cathode. Use
  `Pin K` or `Pin C` / `Pin A`, or `Pin 1` / `Pin 2` so `padNamed` recognises them. Keep roles in the description.
  Refuse mixed, duplicate, missing or extra terminals and reversed polarity. “Pad K is on the anode side, so orient the footprint with K
  at −X before using Moulded diode.” Never infer polarity by sorting the two centres.
- Refuse a polarised row if the cathode cannot be identified. An explicitly bidirectional TVS has
  no polarity and gets no stripe or cathode role. Keep its two pad ids even if their order is reversed.
  Never infer a bidirectional device from missing labels.

#### 2. Power SON — `kicad-power-son`

| Row | Mechanical source |
| --- | --- |
| SO-8FL | onsemi [488AA](https://www.onsemi.com/download/data-sheet/pdf/ntmfs1d3n04xm-d.pdf#page=6), issue N, 25 Jun 2018, PDF p. 6 |
| PG-TDSON-8 | Infineon [BSC093N04LS G](https://www.infineon.com/assets/row/public/documents/24/49/infineon-bsc093n04lsg-ds-en.pdf#page=8), rev. 2.1, p. 8 |
| PowerPAK SO-8 single | Vishay [71655](https://www.vishay.com/docs/64827/sir164dp-new.pdf#page=7), rev. L, drawing p. 1, PDF p. 7 |
| LFPAK56 | Nexperia [SOT669](https://assets.nexperia.com/documents/package-information/SOT669.pdf), 20 Mar 2025, p. 2 |

Cite envelope, pitch, individual feet, tab outline and offsets per drawing. Estimate unspecified edge
radii and pin-one mark. Model the four small contacts and the continuous drain as physical terminals.
Keep a per-row map from drain aliases to one solid, including LFPAK56's distinct lead profile. Require
explicit evidence for a shared drain. Never short four independent lands by proximity or assume that a
missing pad 5 proves a tab. Refuse dual drains, ambiguous mappings and split independent pins.
“Eight separate gull-wing leads need SOIC / TSOP instead of Power SON.” LFPAK56 is last. Use the shared helper only if it can represent its gull-wing-like leads and
distinct tab. Otherwise defer that row so SO-8FL and TDSON can ship first. F3 follows the thermal-via
work, with a specific SOIC redirect only for a recognised power layout.

#### 3. Wide-terminal resistor — `kicad-chip-wide`

Use a sibling recipe sharing the chip geometry helper. This preserves the existing W > L guard and
keeps ordinary capacitor presets out of a resistor-only table. [KOA WK73R](https://www.koaspeer.com/pdfs/WK73R.pdf),
31 Oct 2026, PDF p. 1, defines 0306 (1J), 0508 (2A), 0612 (2B) and 1225 (3A).
Cite L, W, t and the separate top and bottom wrap lengths c and d. Estimate plating and coating
thickness inside that envelope. Contacts run along the long edges and face across the short axis.
Refuse overlapping wraps, more than two lands and ordinary end termination.
“Terminals on the short edges need the standard chip recipe kicad-chip-rc.”

#### 4. SMD inductor — `kicad-inductor-smd`

- Vishay [IHLP-2525CZ-1A](https://www.vishay.com/docs/34242/ihlp-2525cz-1a.pdf), 34242, 1 Oct 2026, p. 1.
- Vishay [IHLE-4040DDEW-5A](https://www.vishay.com/docs/34587/ihle-4040ddew-5a.pdf#page=3), 34587, 13 Oct 2025, p. 3.
- Murata [LQH44PN J0 product specifications](https://pim.murata.com/en-global/pim/details/?partNum=LQH44PN220MJ0L),
  reference specification JELF243A-0075H-01, §5, p. 1. Confirm the current drawing revision in Murata's
  product record before recording dimensions. Defer the row if the drawing is unavailable.

Cite case L/W/H, terminal widths, spans, folds and shield contacts where drawn. Estimate mould fillets
and sheet thickness where absent. Use the selected row's body profile. Enable a shield only for a
documented shielded row and retain its ground contacts. Refuse unrecognised extra pads or a missing
shield connection. “This IHLE footprint lacks its shield contact, so select a matching IHLE footprint
or choose IHLP for the two-terminal part.”

#### 5. SMD aluminium electrolytic — `kicad-elco-smd`

Panasonic's [FK series sheet ABA0000C776](https://industrial.panasonic.com/cdbs/www-data/pdf/RDE0000/ABA0000C776.pdf),
10 Feb 2026, p. 1, retains all five proposed standard cases D, D8, E, F and G. Keep the
vibration-resistant variants on p. 2 separate. Cite D, L, A, B, H, I, W and P per case.
Keep the can, base chamfers, minus mark and J-feet consistent with one polarity map. Estimate any
undimensioned bead, bend, chamfer and ink geometry. Refuse radial holes, ambiguous pad roles and
reversed polarity. “Pad 1 must be positive for this FK preset, so correct the footprint polarity
before using SMD aluminium electrolytic.”

#### 6. Footprint-driven no-lead — `kicad-nolead-footprint`

Start with WQFN-20, TI [RZT0020A](https://www.ti.com/lit/ml/mpqf684b/mpqf684b.pdf), drawing
4228518/C, Jun 2022, p. 1. Use D, E, A and A1 from the outline where specified. Estimate missing
standoff or metal thickness explicitly. Read each contact's id, centre, dimensions, shape and rotation
from the snapshot, including round contacts, mixed pitch and an offset thermal pad. Preserve the anchor.
Reject lossy reader fallbacks before generating geometry. A bounding box cannot recover a custom
pad or a missing roundrect radius. Start with rectangles, circles and ovals. Refuse missing
snapshots, unsupported shapes, overlapping independent contacts and ambiguous pad groups.
“Custom copper cannot define this terminal, so use a dimensioned QFN / DFN preset where applicable.”

Label this a **footprint-derived approximation**. Copper may include solder allowance. Check can establish
geometric coverage, but cannot independently confirm terminal dimensions copied from
the same input. Compare the output against a separately transcribed drawing for pin order, count, exposed
pad location and body limits. Test with a second footprint whose one pad moved after the build.

**Numbered thermal vias.** In family 6 and Check (`requiredLands`), use the same containment
test in model space. If the full plated drill lies in one SMD pad's copper, count it as a via of
that land regardless of its number. Use the drill offset and actual rotated pad boundary. Exclude
it from required terminals and name both ids in a warning. Keep outside, partially covered, ambiguous
or unsupported cases as holes for normal checks. Do not infer net equivalence or suppress shorts.
The synthetic `WQFN_Lime_20` fixture has exposed pad 21 and six plated vias 22–27. Expect six named
warnings, one exposed terminal and no extra feet. Move one drill across the boundary and verify
both paths stop exempting it. Cover offset drills and a hole outside round copper but inside its box.

### Mandatory acceptance for every family

**Test the check independently.** For each passing fixture generate a wrong example by changing
just one input after building. Swap K/A, split a drain, rotate a wide chip, omit a shield land,
reverse the FK marking or move a WQFN contact. Assert the specific failure and pad id. Inspect
stripe and chamfer geometry separately, since copper coverage cannot verify a marking.

### Beyond the presets — three separate read-only PRs after diode and Power SON

1. **Find a matching size before building.** In Plugins, compare pad roles, count, pitch, span and
   orientation against the small table of named rows before invoking Lust or OCCT. Exclude only
   impossible mappings. Rank plausible rows by worst foot margin and show the limiting pad.
   Never auto-select on a tie. A footprint cannot distinguish FK D from D8 by height alone.
   Test that ambiguity explicitly. Measure cold and warm Preview time, candidate count and native
   builds on the same fixtures before and after. Browsing candidates should cause zero native builds.
2. **Show what changed.** In Prepare → Check, compare a picked file with the saved snapshot in the
   same anchor frame. Pair by pad id, keeping repeated lands distinct. Report added, removed, moved
   and resized pads in mm. Highlight the worst mismatched pair on the model. Distinguish an entire
   footprint translation from a single moved pin. Reordering source lines must produce no geometric
   change. Never replace the saved file, move the model or apply a 3D offset.
3. **Report tolerance risk separately from nominal fit.** For the diode pilot, check the outer toe
   and inner heel against the pad at each published limit of span and foot length. Keep shared
   dimensions coupled. Show the worst signed margin and the pad it belongs to. Label missing bounds
   as unknown. A nominal pass can have a negative margin at a limit. Test that case and keep it an
   advisory, with no automatic resizing or claim about solder-joint reliability.
These use the existing commands and disabled states above. Matching requires readable pads, comparison
requires two inputs and the margin report needs dimension limits. All three are read-only. Keep these changes separate from the six geometry PRs.

### Check work and release evidence

- **F2.** On an explicitly identified exposed terminal, warn only when the unrounded overhang exceeds
  0.1 mm. Report the pad and distance. Test 0.099, 0.100 and 0.101 mm, including a separate short that
  must still fail. Never classify an exposed pad by size alone.
- **F4 (owner decision, 12 Dec 2026).** A footprint's transform belongs to the file named in its
  model entry. Apply it when a visible entry matches the imported or exported STEP filename, or when
  explicitly requested with `kicad.placement: "entry"`. Prefer a matching entry among several visible
  entries. With no match, an explicit request uses the first visible entry. `kicad.stepName` can
  supply the filename for comparison without opening a file. Show the stored verdict as `asStored`
  when checking placement. For a new recipe or a different file, judge the model as stored, warn
  about any nonidentity transform and show its effect as `asPlaced`. The check is read-only.
  `model_place` corrections always target the stored geometry. Warn on non-unit scale.
  Verified with KiCad CLI 10.0.8 using its stock SOT-23 footprint and asymmetric STEP on the front
  at (0, 0), board angle zero. Compare `pcb export glb --no-board-body` at identity and at scale
  (1.2, 0.8, 1.6), rotation (25, 40, 65) degrees and offset (2, -3, 4) mm. Read the scaled vertex
  buffers and node quaternion, subtract the identity placement and map glTF (x, y, z) metres to
  (x, -z, y) mm with a factor of 1000. The point (0.605, 1.5, 0.575) moves to
  (3.48435271, -2.68979622, 4.71690083) mm. The synthetic switch regression uses these readings.
  No external model or footprint is required by the test.
- Defer QFN/DFN, SOIC/TSOP and QFP matching changes until the thermal-via work lands. Connectors are
  out of scope.
- For each row, use public drawing numbers and synthetic `*_Lime_*` fixtures only. Keep private
  footprints, private identifiers and vendor STEP files out of the repository. Seat each contact at
  z = 0, with one coloured solid per physical terminal named for its pad. Verify solid count and
  bounds, byte-identical Lust/rustc output, plugin hashes with `LIME_KICAD_RECORD=1`, and OCCT
  `model_check` on the matching fixture. Reopen offline and confirm one-step undo and redo.
