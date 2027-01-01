---
name: lime-slice
description: How to model, assemble, animate, export STEP and slice with the lime-slice MCP (Lime Slice — Open CASCADE solid modeler + filament slicer). Use whenever the user mentions lime-slice, Lime Slice, a .lime project, lust / lust-lang recipes, lime plugins or nuggets, NURBS sheets, STEP export from lime, or printing on their Ideaformer IR3 V2 belt printer.
---

# lime-slice

Lime Slice is a filament slicer **and** an Open CASCADE solid modeler behind one MCP server. You drive it with four
tools: `guide` (find/read docs), `call` (run any tool by name), `plan_run {steps:[{tool, args}]}` (up to 250 steps in
one round trip), `session_info`. Everything else (≈100 tools) is reached through `call`.

**Parallel modeling on a shared connection.** Open one private plate per agent with `call {tool:"session_open"}`.
Keep its `session` and `workspace`. Use `call {session:"<id>", tool:"recipe_run", args:{path:"part.rs"}}` and the
same outer `session` for every tool, including `plan_run`, `session_info`, `slice_wait` and `slice_cancel`. Write
sources in that workspace or read distinct paths from the common workspace. Save or export there, then
`call {tool:"session_close", args:{session:"<id>"}}`. Report the absolute output paths from the export or the
close reply's `files`. Relative names stay under the private workspace. Private plates stay off the desktop.

The user's standing preferences (also in project memory) — follow them unless told otherwise:
- Build models as **lust recipes** (`.rs`, a Rust subset) run with `recipe_run`, never Python.
- Detail must look **real, period-correct, crafted**. Blocky toy shapes get rejected.
- Print target: **Ideaformer IR3 V2** belt (`ideaformer-ir3-v2`, filament `lime-pla`); orient for 45° belt layers.
- Track the project folder with **git** (`*.lime binary` in `.gitattributes` first!) and keep a `notes/LESSONS.md`.
- Use the guide with **progressive disclosure**; never dump whole topics.

## 1. Orient (cheap, every session)

```
session_info                              → workspace path (it moves! read it), engine, OCCT, tandem bridge, plugin count
guide {}                                  → map of areas + topics
guide {query:"few words"}                 → tools, op kinds, sections that match
guide {tool:"x"} | {kind:"fillet"} | {topic:"recipes", section:"api,params"}
nugget {action:"find", query:"…"}         → kept plugins / ingredients / presets / lessons BEFORE writing code
```
With `session_info.tandem.bridge: "connected"` the open window mirrors the session as each call returns: a part made
or edited in Model as its current step's shape and history (no commit needed), assembly edits (`model_place` in every
form, links, joints, seated springs) and plate moves. Each such reply has `tandemReceipt`: `applied` means the window
shows it; `partial` names the parts that did not arrive (too large for one message, or no shape yet); `older-app` means
the app predates this and shows Model and assembly changes only after the next plate change or `app_open`. Paint,
support edits and slices are not mirrored. A mirrored change never moves the person's stage, selection or view; a new
part you drop on the person's parts on the plate goes to free plate space there (`tandemReceipt.parked`), and your
plate takes that place.
A refused call changes nothing and **lists the real field names** — read it instead of guessing. `guide {kind}`
ends with `seenInPractice`: your own lessons first, then the shipped technique lessons for that op (from 7.4.0).

Exact signatures: `guide {topic:"recipes", section:"api"}` lists every public item of lime_recipe (from 7.4.0,
generated from the crate). Before that, grep the cached source
`%LOCALAPPDATA%\Lime Slice\cache\recipes\<hash>\lime-recipe\src\lib.rs` for `pub fn`.

## 2. Project + git

```
mkdir <workspace>/<proj>/{recipes,renders,notes,export,plugins}; git init -b main
.gitattributes: *.lime binary, *.step binary, *.3mf binary, *.png binary, *.gif binary, *.rs text eol=lf
call project_create {}            … work …          call project_save {name:"<proj>/<proj>"}
```
Commit after every milestone (recipe works, assembly built, export done). Snapshot kept plugins from
`%APPDATA%\com.limeslice.slicer\plugins\*.rs` into `plugins/` so the repo shows how the repertoire evolved.

## 3. Recipes (lust)

Write the `.rs` into the workspace, run by path: `recipe_run {path:"proj/recipes/x.rs", name:"x", mode:"check"|"dry"}`
then without mode to apply. Same `name` = warm rebuild (~30 ms). `query:"type L:C"` / `"def L:C"` asks lust.

```rust
//! title: …            //! description: …            //! api: 1.16
use lime_recipe::{Json, Session};
use lime_recipe::geom2d::Region;
fn main() {
    let mut s = Session::start();
    let h = s.number("height", 150.0).range(60.0, 300.0).unit("mm").label("Height").get(); // params BEFORE calls
    let part = s.solid_new(Json::obj().set("primitive","cylinder").set("radius",10.0).set("height",h)).unwrap();
    s.apply(&part, Json::obj().set("kind","fillet") /*…*/).unwrap();
    s.done_with(&part, Json::obj().set("metric", 1));
}
```
API facts that bite:
- A recipe's `//! budget: 240s` line sets its time limit (default **30 s**, at most 600); `timeoutS` overrides it.
  Pass `meshAtEnd:true` on long runs. A rerun with `object` keeps the last params. A debug `stage` param + early
  `s.done(&p); return;` lets you render a half-built part.
- solid_new primitives stand on z=0, centred in X/Y; `centre:[x,y,z]` puts the bounding-box centre there instead.
  `centre` is the one spelling everywhere (aliases are refused with the canonical name).
- A part can **start from a feature**: `solid_new {feature:{kind:"extrude"|"revolve"|"loft"|"sweep", …}}` (also
  `nurbsSurface` / `sheet`). No more burying a primitive or `common` with a huge box. Loft plane `turn:[0,90,0]` → U=−Z,
  V=+Y; workplane and section replies echo the plane's `u`/`v` axes. Uneven section spacing: keep the default
  chord-length loft (`maxDegree:5` was measured worse; `maxDegree:3` with `smoothing` is refused). A gear can start one
  too, as `ops::gear` writes it (10.6.0).
- **Two legs, one part** (10.6.0): `.set("separate", true)` on any step that adds (`op:"fuse"`) lets its shape stand apart
  from the part, a body of its own in the same solid. Trousers, a pair of hands, ragged patches of snow. Inside a
  `mirror` it makes the other one.
- Keep neighbouring skins ≥0.75 mm apart (near-coincident skins → 90 s boolean timeouts). Since 7.3.0 a fuse the quick
  volume measure calls "lost" is measured again exactly, so a fuse that really adds material is kept; a real
  "would be lost" refusal still means move the piece. Thin sweeps running *along* a spline skin can still meet it along
  a line ("only touches"): inset them so they overlap.
- Nothing is dropped silently: a step skipped inside `apply_later`, an ignored field, a reused param or a colour that
  can't apply comes back as a **warning**. Read `warnings`. From 7.4.0 runs are **strict**: a refused `apply_later` step
  the recipe never reads fails and rolls back the run (handle `s.flush` / each result). `//! strict: false` was removed
  after 7.5.1 (a run that carries it is strict and gets one note); before 7.4.0, `//! strict: true` opts in.
  Strict covers queued steps only: `let _ = s.apply(..)` of a fuse that stands apart is refused in its place, the run
  goes on without the piece, and the reply lists it in `refused` (with its gap). From 7.9.1 a commit that then fails
  (open edges) lists such refused fuses first, as a possible cause: move the piece in by its gap plus a little overlap.
- A bending path with a `profile` is always a **pipe-shell** sweep, and takes `caps`/`capStart`/`capEnd` `round` or
  `point` (+ `capLength` mm); round caps meet the pipe G1. Arcs: `sections` + `spine:{kind:"segments"}` with tangent
  arcs (reverse-curve radius > profile reach). `radius` = one number, a one-element list, or one per path point.
- From 7.9.1 `s.bounds(&p)` answers a mesh part (an STL given as `object`) with its box in model space; faces,
  edges and edits still need a solid. A recipe reads and changes only its `object` and the parts it made (O8).
- `Part` is `{ object: String }` → `part.object.as_str()` for a tool's `object` arg.
- `Json::at("a.0.b")` → `Option<&Json>`; chain `.and_then(|j| j.as_f64())`, `.as_f64s()`, `.as_str()`. `s.log(&format!("{:?}", j))` to see a reply's shape.
- Booleans are `fuse | cut | common` everywhere. `mirror` and `pattern` repeat a sweep whole.
- Organic figures (guide {topic:"organic"}): start every sweep base ~2 mm inside the body or commit fails on open edges.
- `faces_find` rows: `{index, areaMm2, normal, centre, bbox{min,max}, kind}` (no radius).
- `surface_at {point, direction}` (or `rays:[…]`) hits the **exact B-rep** of a solid (`exact:true`), not its mesh,
  and no longer meshes first inside a recipe. It answers in the frame the reply names (`frame`, the part frame on an
  assembly member); a miss is `{hit:false}`. `measure` and `section` replies name their frame too.
- `s.section(&part, origin, normal)` → `Section{area, region, loops, frame}`; `sec.extrude("fuse", depth, loops)` builds in that plane.
- A fused body that only *touches* (coincident skins) is refused — inset it so it overlaps.
- `s.run_plugin(id, params)?.part` runs a kept plugin nested; `s.attach(&child,&parent,[x,y,z],[rx,ry,rz])` (parent frame), `s.joint(&p, {kind:"hinge", pivot, axis, min, max})`. Don't `hold` the root.
  A part's name works wherever its object does: `s.call("model_place", {object:"Lid", to:"Base"})`, `Part { object: "Lid".to_string() }`.
  `s.attach_with(&child, &parent, at, turn, Json::obj().set("joint", …).set("material", "walnut"))` (API 1.34) is all of it
  in one call; placing and jointing no longer count against the 2000 calls.

## 4. NURBS (the showcase feature)

- **Sheet:** op `nurbsSurface {poles:[[[x,y,z]…]…] (rows = U), weights, degreeU, degreeV, periodicU/V, knots…}`,
  ≤64×64 poles. Then `thicken {thickness, direction:"reverse"}`, `sew {capPlanar}`, `trimSplit`, `blendSurface (G1/G2)`, `patch`.
- **Closed vessel:** `periodicV:true` around, clamped up U. Add a pole row 4 mm below z=0, thicken, section at floor
  height → largest loop → `offset_miter(-wall/2)` → extrude `fuse` down through the skirt → `boolean cut` box under z=0.
- **Rational weights** >1 on every Nth pole sharpen crests (lobes, a petal midrib) without adding poles.
- **Exact NURBS in sketches:** revolve/extrude loops take `{kind:"nurbs", to, poles, weights(incl. both ends), degree}`.
- **Text on freeform faces:** `text {faceIndex (kind other), point (from surface_at), font:"hershey-script", along:"v"}`; default `along` is the face's U.
- `model_check {surfaces:true}` → G0/G1/G2 counts, gaps, surface health, sharp vertices. Add `detail:true` for every
  sampled seam edge (worst first, up to 256), e.g. to read a cap's seam angle.

## 5. Plugins, presets, lessons, ingredients — how lime-slice evolves

- Keep a recipe as a plugin: `recipe_run {path, name:"<id>", keep:{title, description}}` on a **real apply**
  (keep refuses check/dry). Same id again → next version. `nugget save from:<name>` keeps the code that last ran.
- Write plugins people can drive: params with range/unit/label/help, common first, a `name` text param when an
  assembly needs distinct member names, measure from picked faces, `s.refuse("…")` when the part doesn't fit.
- Presets: `nugget save {kind:"preset", id:"<plugin>/<name>", params}` → `recipe_run {plugin, preset}`.
- Ingredients: accept the run's offer, or `nugget save {kind:"ingredient", from, items:["fn"]}` → `use ingredients::<id>::*;`.
- Lessons: `nugget save {kind:"lesson", id:"<op kind>", text}`: one sentence, **≤ 200 chars** (longer is refused
  with "at most 200 characters, got N"). They surface in `guide {kind}`.
- Rerunning an assembly recipe pins the plugin versions it ran; remove parts and run fresh to take new versions.

## 6. History (git-like)

`model_history {object}` → nodes with parent ids (a tree). `model_goto {node}` moves HEAD; applying from an older node
**forks**. `model_edit {node, op, probe:true}` on a plain step replaces it and replays the children on a new branch
(old branch kept; labels are kept). Composite steps (text, pattern) can't be edited:
goto parent + apply. `model_commit` puts the current node on the plate. **A multi-part recipe rerun wipes hand-made
branches** — finish the generating recipe first, then hand-edit.

## 7. Assemblies + animation

`assembly_link {child, parent}` links two parts where they stand (a free parent starts an assembly named after it),
the same as **Link** in the app's Pose tab, which is where assemblies are made, ungrouped and exported. Pose owns
design space: its **Move** (M) moves a free part or a member in model space, the same move `model_place` makes over MCP
(Model no longer has Place / Shift+P). Prepare only lays parts out for print (no assembly view; "Edit in Pose" opens it).
In the app, Model's Scale solid is Shift+S, and the stage keys follow the tabs: Model 1, Pose 2 | Prepare 3,
Preview 4, G-code 5. Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) are one command each, routed by stage: Model undoes the open part
(the rail buttons are that history; an open sketch keeps its own undo); Pose, Prepare, Preview and G-code undo the
plate; the palette names the step ("Undo Move"). An MCP move, link or joint is not on the window's Ctrl+Z: use
`model_undo` / `plate_undo`. A seated spring takes no joint and no part linked onto it: both are refused (remove its
seats first), in the window and over MCP.

Animation = a lust script `//! kind: animation`, `//! api: 1.17`: `let rig = s.rig().unwrap(); rig.group("Petal *")`,
`Animation::new(fps)`, `a.key(t, Pose::new().set(name, deg).colour(name,"#hex")).ease(Ease::InOut)`, `.hold(s)`,
`a.camera(Camera::looking(x,y,z))`, `a.background("#…")`, `s.animate(&a)`. A key's colour is a cut; with `//! api: 1.32`
`Pose::new().colour(name,"#hex").background("#hex").fade()` runs both there from the last key's (a sunset is two keys).
With `//! api: 1.34` the camera moves: `Pose::new().camera(Camera::round(turn, height).zoom(2.0).at([x,y,z]))`, and
`pose_animate {aspect:"16:9", longEdge:1920}` makes it wide (3840 raytraced).
- `pose_animate {object, path}` **without `out`** = free collision check of every frame (warnings: pair, frames). Give it a `name` and it is kept with the project and listed in Pose; without one nothing is kept.
  Iterate params until warnings are empty, then export `out:{gif, frames}`, `fit:{min,max}`, `longEdge`.
- Keep with `keep:{title, description}`. Member names written literally become required members — take them as text params.
- From 7.7.0 a slide can be keyed (mm), dragged and reached. From 7.9.1 a slide that drives a coupling (a tappet coupled to its valve) is keyed too and carries its train; only a slide a coupling drives (a rack, a winch's load, a ratio's driven end) is refused, with the part to key instead.
- From 7.7.0 a loop is `model_place {loop}` (or `close_loop`): a pin, or a line with `along`. Turning one joint moves the others.
- `motion_run` drives a loop: one joint is integrated and the others follow. The pins are frictionless and the links are rigid.
- Springs (7.10.0, compression only). Make: `solid_new {primitive:"part", partKind:"spring", wire, diameter, coils, ends, freeLength}`; it starts as Don't print (`object_place {object, dontPrint: false}` prints it, at its print length: its free length unless typed), and a printed spring is a model of the spring, not a working one. Seat: `model_place {object: spring, spring:{from, fromAt, to, toAt}}` (points in each part's frame, both parts in one assembly); its length follows its seats, it stops a move at its stop (its solid height, or where its tilted coils touch when that is longer; replies give `stopMm`), it warns under its minimum working length, and it is never keyed (key what moves its seats). Check: crossing checks, sweeps, `until`, renders and `pose_animate` frames read it at that length; an animation that keys past the stop is held there and says so (`clamped`, a warning with the frame and line, `springs` with the shortest length). Export: assembly exports (`pose_export`, `export {scope: "assembly"}`) write it at that length, now or at a frame, built from its spring numbers (Model steps after the spring, such as a cut, are left out there and the reply says so; a blocked spring is written at its stop with a line); a part export and the print layout keep its print length and its steps; an animated glb holds its now length in every frame. Forces are reported from the rate (steel unless typed), never simulated: `motion_run` carries no spring force. Script (recipe API 1.21): size with `lime_recipe::mech`, make with `ops::spring`, seat on parts the run made with `s.spring_seat`; `samples/recipes/valve_spring.rs` is a whole valve train:
  ```rust
  let lmin = mech::spring_min_installed(1.8, 5.0, "closed-ground", 7.0); // 16.54 mm for a 7 mm lift
  let spring = s.solid_new(ops::spring(1.8, 15.0, 5.0, "closed-ground", 24.0).set("name", "Valve spring")).unwrap();
  let seated = s.spring_seat(&spring, &block, [0.0, 0.0, 12.0], &retainer, [0.0, 0.0, 33.0]).unwrap(); // 21 mm
  ```
  Only compression springs of one diameter are parts; extension, torsion and conical springs are not.
- Bearings (7.11.0): a recipe (API 1.22) makes one with `ops::bearing(nominal)`, seats it with `s.bearing_seat(&bearing, &inner)`, and reads sizes from `horology::bearing`; `samples/recipes/spool_holder.rs` is a spool holder on two 608s. A new reference bearing starts as Don't print: it stays in its assembly and is left out of the slice. `variant: "print"` prints.
- A reach stops at `from`, or at a joint keyed in that frame; with neither, it climbs to the first fixed part.
- A reach can plant: `model_place {reach:{at, to, plant:[{object, at}]}}` holds each point where it stands, then reaches; leave plant out, or send [], and the reply is unchanged.
- From 7.7.0 `model_place {glass:true}` draws a part see-through in Pose, and from the release with recipe API 1.32 in renders and animation frames too (saved with the project; drawing only).
- For a raytraced light, use `model_place {object, colour:"#ffe9a6", glow:3.5}` or `s.glow(&lamp, 3.5)` in a recipe (API 1.33). Glow multiplies the part’s linear colour by a strength from 0 (off) to 10000: a lamp of a few centimetres wants 3 to 30, a bulb of 1 cm that lights a room thousands. `raytrace:{lighting:"lamps"}` leaves out the studio lights and the sky, so only what glows gives light. Pose saves the strength with the part. A helper made of `"nothing"` stays hidden in raytraced views until its glow is above zero, even when marked as glass.
- To take out the grain, use `render_view {raytrace:{samples:64, denoise:50}}`. The same options work in `pose_animate` with `out`. From 10.3.0 the filter knows the parts, so edges, engraving and shadows stay sharp at 50 (`true`). Less leaves some grain; up to 100 also smooths faint detail that could be grain. Off by default (`false` or 0).
- **Materials** (10.4.0): `object_place {object, material:"copper"}` or `s.material(&part, "walnut")` sets how a part looks in Pose and raytraced, and what it weighs. `guide {topic:"materials"}` lists them and shows how to make one from nodes. From 10.5.0 a pattern also shows in plain renders and in glb, and there are nodes for a distance, an angle, a move and a repeat, sixteen stops in a ramp, and hard edges.
- **A lamp's shadow** (10.4.0): `model_check {object, shadow:{from:"Lamp", onto:{point:[0,80,0], normal:[0,-1,0]}}}` gives the outline it throws on a wall, its size and holes, and with `drawing` how well it fills one.
- Part colour: `model_place {object, colour:"#1c1c1e"}` (or `solid_new {colour}`, or `s.colour(&part, "#1c1c1e")` in a recipe, API 1.23) is the part's colour in Pose, renders, frames and every STEP, glb, 3MF and OBJ. A STEP carries it on each solid, as KiCad reads it. An export's reply lists `colours` with `colourFrom`; parts with none are written in palette colours and named in a warning. `partColours` takes patterns like `"Lead *"`.
- KiCad model: `model_check {object, kicad:{footprint:"X.kicad_mod"}}` checks the part or its assembly against the footprint (seating plane, a foot on every pad, with pad N paired to Pin N when the leads are named, origin on the anchor, colours, courtyard) and names the `model_place` call that fixes a turn or move; nothing moves. guide {topic:"kicad"}.
- MP4: `ffmpeg -framerate 20 -i frames/frame-%03d.png -c:v libx264 -pix_fmt yuv420p out.mp4` (ffmpeg via winget).

## 8. Render, export, slice

- **SketchUp files.** `mesh_import {path: "x.skp"}` adds each top-level group or component as its own part, where
  SketchUp placed it, in millimetres. Hidden items, items on hidden tags, loose lines, text and images are left out and
  counted; `hiddenTags: true` brings tagged items in. Faces that point inward are turned. Open edges stay open:
  `mesh_close_holes` closes them. A part that encloses nothing is set to Don't print. `pieces: false` gives one object.
  Over 5,368,707 placed triangles the file is refused (`too-many-triangles`). One `plate_undo` takes the file back;
  `guide {topic:"import"}` has the reply and the refusals.

- `render_view {object, views:[{direction, up}], background, longEdge, name:"proj/renders/x.png", fit}`;
  `view:"assembly"` + `partColours` for assemblies; `colours` keys are step labels. A colour that can't apply warns;
  an unknown part name is refused with "did you mean".
- Export: one tool, `export {scope, format, object?, assembly?, frame?, name}`. `scope` is `part`, `assembly`,
  `plate-assembled` or `plate-print`; `format` is `step`, `stl`, `3mf`, `obj`, `glb` or `pose` (the scope limits
  which). For `assembly` and `plate-assembled`, `object` is a member handle read the same way as `assembly`, and
  the file is that member's assembly; if both name different assemblies the call is refused. `plate-assembled`
  with no `object` still writes every object. In the app: **File → Export…** (Ctrl+Shift+E). `model_export_step`
  / `pose_export` still work, same bytes.
- Slice: `machine_list` → `machine_select {printerId:"ideaformer-ir3-v2", filamentId:"lime-pla", nozzleMm:0.4}` →
  `object_select` → `slice_start {wait:true}` → `gcode_summary` (read `standsOnNothing`: `unheldMm` minus `bridgedMm`
  is what hangs; `worstLayers` names the layers and bead kinds it comes from) → `settings_apply {supports:true}`
  if needed → `gcode_export {name}`. Nothing is ever sent to a printer.
- In the app (7.4.0): **Calibrate** is a Prepare rail button (towers for pressure advance, flow, temperature,
  retraction); **Printers** is a top-bar menu beside File (printer, filament, library, machine settings), also opened
  by the printer chip. The `calibrate_*` and `machine_*` tools are unchanged.

## Strengths / weaknesses of working this way

Strong: recipes are transactional (a panic rolls back everything), warm reruns are fast, plugins nest (a recipe can
run plugins and assemble them), every refusal is a precise sentence, history is a real tree, OCCT gives true
NURBS/STEP, collision checking per animation frame is free, and lessons feed back into the guide.
Weak: some replies are still large (plate_list on big assemblies: prefer `plan_run` with selected `results`),
multi-part reruns drop hand edits, and belt-slicing overhang rules must be designed in (from 7.4.0 `orient_compare`
ranks candidate orientations, but the choice is still yours).
Better since 7.3.0: one vocabulary across tools, warnings instead of silent drops, replies name their frame, and
`surface_at` is exact. From 7.4.0: describe, mass, check and the Part card give exact volumes (lofts no longer read
~0.6 % low; apply replies keep the quick figure), the recipe API is a guide section, and technique lessons ship.

Always end a session by appending roadblocks to `notes/LESSONS.md`, saving the useful ones as nuggets, committing,
and updating project memory.
