# Lime Slice

**Version 10.6.0** · [Download an installer](https://github.com/cristy-the-one/lime-slice/releases) · [Try a sample](#samples) · [Run from source](#run-from-source)

Lime Slice brings solid modelling, mechanical assemblies and filament slicing into one window. Sketch a part or open an STL, 3MF or STEP file. Check how it moves in **Pose**, arrange the print in **Prepare**, then inspect the toolpaths in **Preview** before exporting G-code for a flat bed or a 45° belt.

![A sliced ledge with dark model edges, a cyan support interface and an organic tree rising from the bed.](docs/screenshots/preview-3d.png)

**Try the new support tools.** Open **File → Samples → Overhang** (File is the menu under the project's name, top left), turn on supports and switch to **Preview**. Drag the layer slider down to where the shelf begins. Follow the cyan interface down the branches to the bed. Open **Features shown** and toggle **Model edges** to compare the original outline with the deposited plastic. Press **B** to [edit the contacts](#supports).

For electronics, [check a model against its KiCad footprint](#check-a-kicad-model). For moving parts, [couple three gears](#assemble-animate-and-run) or run a spring through its travel. The desktop app uses Open CASCADE for solid modelling and a Rust planner for toolpaths. You can also drive it [over MCP](#drive-it-from-an-ai-agent-mcp).

**Contents:** [Model a part](#model-a-part) · [KiCad](#check-a-kicad-model) · [Assemble, animate and run](#assemble-animate-and-run) · [Plugins and recipes](#plugins-and-recipes) · [Slice](#slice) · [Supports](#supports) · [Belt printers](#belt-printers) · [Stress](#stress) · [Drive it from an AI agent](#drive-it-from-an-ai-agent-mcp) · [Phone layout](#phone-layout) · [Install](#install) · [Run from source](#run-from-source) · [Build](#build) · [Releases](#releases) · [Samples](#samples) · [Layout](#layout) · [Tests](#tests) · [More documents](#more-documents)

The desktop captures use the dark theme at 1440×1000. Phone captures use 390×844. [docs/readme-media.md](docs/readme-media.md) says how to make them again.

## What you can do

### Model a part

Model edits a STEP solid, or starts one from a primitive, a gear, a part, or a sketch on the bed or on a flat face. The sketcher has its own constraint solver: it keeps lines horizontal, vertical, square or equal as you draw, and a size can be a number or an expression that names a parameter. From a sketch you extrude, revolve, loft, sweep, or drill holes. On the solid you push and pull faces, fillet and chamfer edges, draft walls, shell, split, pattern, mirror and join, and add text. In Fillet or Chamfer, pick a straight edge and choose **Add matching parallels** to include equal-length parallel edges on the same solid. Shift-click to remove individual edges before applying. Every step goes into History, where you can reopen it with new numbers and the steps after it are built again. Ctrl+Z undoes the last step of the part you have open (the rail's Undo and Redo are the same history). Inside a sketch, Ctrl+Z undoes the sketch. The command palette names that step when History has a name for it. Model updates faster on the desktop, because only the faces an edit changed are meshed again (7.4.0).

![Sketching a 40 × 24 mm rectangle on the bed, extruding it 16 mm, cutting a 10 mm hole up through it, then editing the first extrude down to 12 mm from History.](docs/screenshots/clip-model.gif)

- **Text** in Inter, IBM Plex Mono and Serif, Allerta Stencil, two pen fonts and five Hershey fonts, or a font file of your own. Letters go on flat faces and wrap round cylinders, cones, spheres, tori and freeform faces at their true size, raised or engraved.
- **Gears.** New solid makes an involute spur gear, a ring (internal) gear or a rack. The gear card says whether it meshes with the gear it reaches, or how far off it is.
- **Parts.** New solid's Part has six groups. Fasteners: a hex nut (ISO 4032), a socket-head cap screw (ISO 4762), a hex-head screw (ISO 4017) or a washer (ISO 7089), from the standard's row. The shank is plain. A modelled thread is not available yet. Fittings: a spacer, a shaft printed at an ISO 286 fit (running, sliding or press), a collar with a set screw, and a heat-set boss for a Ruthex RX insert. Brackets: a plate and an L-bracket, with holes sized by screw from the ISO 273 medium clearance, plus an allowance, or a free diameter. Pulleys: a GT2 pulley, 12 to 60 teeth, with an approximate GT2 groove. The V pulley is listed and waits on the ISO 4183 table. Springs: a compression spring with open, closed or ground ends. A printed spring is a model, not a working one. Bearings: a ball, cylindrical roller or needle bearing in 38 catalogue sizes or your own. The card shows its pitch diameter, cage speed and ball-pass frequencies. As a boolean cut, **Seat** makes the pocket and the shaft's bore at a running, sliding or press fit. Bearings are models of bought ones. Print-in-place is not available yet. Each part is one History step you reopen with new sizes, and it works as a boolean tool.

<img alt="New solid's Part card, kind list open on Fasteners, Fittings, Brackets, Pulleys, Springs and Bearings. On the bed: a Nut M6 (ISO 4032, across flats 10 mm, thick 5.2 mm, tap drill 5 mm), a GT2 pulley of 20 teeth, and an L-bracket 40 × 30 × 3, M4." src="docs/screenshots/model-parts.png" width="720">

- **Split to print** cuts a part that is too large for the printer into pieces that fit, with straight or shaped cuts (lap, zig-zag, tongue, dovetail, or a sketched line) and dowels, plugs, keys or hardware holes to join them. The pieces become plate objects, each with its number on a cut face. It can also cut for the Formlabs Form 4 and export STEP, 3MF or STL.
- **NURBS surfaces (7.2.0).** New NURBS surface in the Model tool's NURBS panel makes an 8 × 8 surface you shape by dragging poles, rows or columns, with soft falloff, symmetry about the part's X = 0 plane, and an Exact NURBS drawer for weights, degrees, knots and creases. Thicken or Cap & Sew makes it a solid. Over MCP, `solid_new {feature}` starts a part from a NURBS surface or a sheet.
- **Draft** tilts walls that are already there, a STEP part's included, so a moulded or cast part releases: pick the walls, then Draft in the face menu, an angle and the pull direction. A positive angle opens them toward the pull.
- **Smooth surfaces (7.2.0).** The Look menu shades a part with Zebra stripes or a curvature map and can draw its surface grid, so a G1 seam and a G2 seam look different. Sketch splines are exact NURBS: control-point (the default) or through-point, with a curvature comb, weights, sharp creases and inserted knots. Fillets can be circular (G1), smooth (G2) or conic, and vary their radius along the edge. An open sheet shows Thicken and Cap & Sew to make it a printable solid, and Patch (G0 or G1) and Blend (G1 or G2) to fill or bridge its open edges; it is not sliced or exported while it is open. Sheets themselves, the kernel sweep along a 3D curve, guided lofts, trim, replace-face and split-face are made over MCP and in recipes, not yet from the window; see [docs/plan-organic-surfaces.md](docs/plan-organic-surfaces.md).
- **Print transition** adds a flat wedge in a concave corner, or a gusset under a lip, so each row stands on the row before.
- **STEP in and out.** A STEP file with several solids can open as one object per solid. File → Export… writes a part, an assembly, or the plate. The Model rail's STEP button opens that dialog on the solid on screen, as STEP.
- **Measure, Check, Section view**, and a part you hide to reach the one behind it.

<img alt="Raised Inter Bold letters wrapped round a 44 mm cylinder, with History showing the cylinder and the text step." src="docs/screenshots/model-text.png" width="720">

<img alt="Split to print on a 320 mm bar: the card says the Lime 220 bed fits 210 mm and proposes one cut; the two pieces are coloured on either side of the plane, which has its arrow and two tilt rings (A and B)." src="docs/screenshots/model-split.png" width="720">

The desktop release includes the Open CASCADE libraries. A build without them still slices an unedited STEP file, and Model stays off. Every tool, with its keys and limits, is in [docs/modeler-guide.md](docs/modeler-guide.md). Step-by-step revolves, lofts and sweeps are in [docs/tutorials](docs/tutorials/README.md).

### Check a KiCad model

A switch can sit flat on the board and still miss three pads. The two checks below use the same four-lead switch and [footprint](mcp/fixtures/kicad/SW_Lime_4Lead.kicad_mod). The second model has been turned 90°. The check identifies the missed pads and suggests a correction. It leaves the part where you put it.

| Aligned with the footprint | Turned 90° |
| --- | --- |
| ![All four feet meet their pads and the body clears the courtyard.](docs/screenshots/kicad-right.png) | ![Only one foot meets a pad. The check reports the rotation and courtyard errors.](docs/screenshots/kicad-turned.png) |

1. Select the part in **Prepare** and open **Check → KiCad model**.
2. Load a `.kicad_mod` footprint or type pad coordinates. A footprint also supplies the anchor and courtyard. Save the project to keep the footprint with the part.
3. Check seating height, lead contact, orientation and clearance before exporting STEP. Named leads are checked against their own pads. A thermal via sharing a surface pad's number does not count as another foot.

**Building a diode?** The desktop `kicad-diode-smd` plugin offers SOD-523, SOD-323, SOD-123, SOD-123F, SMA, SMB, SMC and a custom outline. Check the polarity or choose a bidirectional TVS. Named outlines start from estimated drawing midpoints. Compare them with your supplier's drawing and enter any overrides. The dimension report distinguishes typed values from the catalogue defaults. You can check the fit during Preview and Apply.

### Assemble, animate and run

In **Pose**, the selected part keeps a cyan outline when the pointer leaves it. The yellow outline tracks the part under the pointer. A part that is added, or moved by its numbers, is always seen whole: here, in Model and in Prepare the camera backs away or slides over when it has to, and never turns. In this example the small pinion is selected and the pointer is over the middle wheel.

![A cyan outline marks the selected pinion. Yellow marks the wheel under the pointer.](docs/screenshots/pose-selection.png)

Choose **Couple gears**, then change the pinion's **Angle**. The centre wheel reverses direction and the idler turns the same way as the pinion. The tooth counts determine how far each wheel turns.


Link two parts in **Pose** to make an assembly, then give them joints: fixed, hinge, slide, ball, or held. **Move** (M) puts handles on the part: arrows along X, Y and Z, squares for two of them at once, and three rings round them that turn it. Drag one, or hold it and type the millimetres or degrees. Hatched shadows show what is in the way along that axis and how far off it is, and what the part stands in is outlined. It snaps to the other parts. A part that a joint holds is pushed instead: push a crank and its shaft turns. **Pose** is the assembled view: Prepare shows only the print layout, and Edit in Pose or the Pose tab opens the assembly. Turn a part by its ring, with the angle shown at the grip and Shift snapping to 15°, or type an angle, and **Until contact** turns or slides it until it meets another part and stops there. **From contact**, beside Minimum and Maximum, sets those two limits from the first meeting each way and leaves the angle or travel where it is. Ctrl+Z in Pose undoes the last design-space step (a Move, a Link, a joint). In Prepare, Preview and G-code the same key undoes the last plate step.

![Move on a walnut block among nine other parts: arrows, squares and rings on the block, hatched shadows on the gold ball and the marble one beside it, 7 mm away each, and on the bed below.](docs/screenshots/pose-move.png)

- **Couplings.** **Couple gears** finds every pair of gears that mesh, gives each a hinge about its own axis, and couples them, so turning one turns the whole train at the tooth ratios. Ring gears, planetary stages and rack and pinion couple the same way. The Couplings form couples any two parts by a ratio, a winch (a drum that winds a cord), a ratchet with its click, or a friction clutch.
- **Springs and bearings.** The Joint tool seats a spring between two parts, where it follows the mechanism and stops it when the coils close. It also seats a bearing on a shaft, where the balls and cage turn at their true speed. **Spin** turns a shaft at the RPM you type, with the gears coupled to it. New springs and reference bearings start as Don't print, since they are usually bought.
- **The list of parts** folds like folders: − hides what is linked to a part, + shows it again. **Find a part** (`/` or Ctrl+F) goes to it by name, and a click on a part in the view goes to its row.
- **Glass** is one of the materials below, and draws a part see-through: a pond shows its fish. Renders, animation frames and the pictures of the build steps show it the same way. The print is not changed.
- **Animations** are plugins that set joint angles over time. Colours and the background can change at a moment or fade, so a day can turn to night in one film. Pose prepares the frames in the background and plays them. You can keep a frame, save a looping GIF or lossless animated PNG, export individual PNG frames, or keep it in the plugin library to play on another assembly.
- **Mass and Run.** Pose shows the selected part's mass from its filament's density, its centre of gravity, its inertia about its hinge, and its period for small swings. **Run** runs the assembly in time: gravity, a torque or a falling weight as the drive, friction at the pins or the seated bearings, and a Graham escapement. The answer is in sentences: whether it starts, the swing and period, where each beat's energy goes, and where it stalls.
- **Clock parts** ship as built-in plugins: Ratchet wheel, Ratchet click, Escape wheel, Graham anchor, and Clock wheel and pinion, each made in its working position.

![Three gears at mesh in Pose. Couple gears gives each a hinge and couples the train; the pinion is then turned through a full turn by its Angle field, and the wheel and the idler follow.](docs/screenshots/clip-gear-train.gif)

<img alt="A Graham escapement run in time: the pendulum swings, the anchor rocks and the escape wheel steps a tooth each beat. Drawn by the MCP server's motion_run." src="docs/screenshots/clip-escapement.gif" width="300">

The escapement was built and run over MCP with `motion_run`. Starting from rest, it stalls. A 3.5° push keeps it stepping through the recorded interval, but the swing is still shrinking by about 0.025° per period. A longer run is needed to tell whether it settles.

**Watch the spring length.** In this valve assembly the sliding retainer compresses the spring from 24 mm to 13 mm. That leaves clearance above its 9.54 mm minimum length.

![Animated valve assembly with a spring following the sliding retainer.](docs/screenshots/clip-valve-spring.gif)

In **Pose**, choose **Collisions → Check** to find overlapping parts. **Review** lists the pairs. Select a pair to outline it in amber while keeping the part colours, or choose **Measure** to check shared volumes. **Auto** repeats the check after edits. It starts off and is remembered on this device. MCP can check interference either way.

Some parts are meant to overlap a little: a pressed pin, a glued inlay, a thread, a snap. Say so once with **Meant to be tight** on the pair's row (Pressed, Glued, Threaded or Snapped), and the pair is left out from then on: here, in animations and in **Can it go together?**. The review lists these pairs under the collisions, and a part that has one names it in its panel; both can take it back. An agent says the same with `model_place {fit}`, a recipe with `s.fit`.

**Can it go together?**, below Collisions, tells you before you print whether an assembly can be put together. It takes the parts apart one straight pull at a time and answers in one line: every part can be fitted, or how many are locked. **Review** then names the parts that hold each other and how much play they have; select a row to outline them. Nothing moves. Parts that are printed together, or turned or bent into place, count as locked, which is fine if you meant it. An agent asks the same with `model_check {assembly: true}` and also gets an order to build in.

**Material**, among the selected part's fields in Pose, says what it is made of: copper, gold, walnut, marble, porcelain, frosted glass, over forty in all, or a density you type. Pose shows it, renders and the glb carry it, and the part weighs as that, so its balance, a pendulum's period and a run are right. The slice does not change. **Material designer…** builds one of your own from nodes. Point at a plug and it shows what fits there, as balls of your material with it, one click away. **Effects** lays rust, veins, cracks, bricks and more over what is there, one over another. **Hints** switches the help off, and stays off. **Look from this lamp**, on a part that glows, shows what it lights.

![Ten parts of ten materials in Pose: copper, gold, walnut, marble, frosted glass, porcelain, oak, granite, chrome and leather. The Material card is open on the walnut block.](docs/screenshots/pose-materials.png)

![The Material designer with walnut open, and Cracks and Gold veins laid over it from the Effects card. The nodes each one added are on the board, with a live ball beside them.](docs/screenshots/material-designer.png)

**Build steps**, right below, puts the assembly together in front of you: one part at a time, in an order where every part goes in with one straight push. Groups that belong together are built on the side first, and like parts go in together. Each step says what it does ("Press Pin into Plate, from above"), and the arrows play one step at a time. **Save as a page…** writes it all as one file to print or send: the parts list with counts, materials and weights, then a picture and a sentence for every step. **Save animation…** records the build, and **Keep in library…** keeps it as a script with a row a step, so you can correct the order by hand. An agent does the same with `export {format: "steps"}` and `pose_animate {buildSteps: true}`.

**File → Export** writes an assembly as STEP, glTF, 3MF, STL, OBJ, a pose sheet, or its build steps.

### Plugins and recipes

A recipe is a short Rust program that builds a part or a whole assembly. The desktop app compiles it with lust 0.4.2. Checks and rebuilds are faster. A recipe kept as a plugin goes into your plugin library, and **Features → Plugins…** (Ctrl+Alt+L) runs it on the open part or as a new one, with a form for its values, a face or an outline you pick, and saved presets. A plugin's step stays live in History: change a value and it is built again. The same panel lists ingredients (shared code), presets, and lessons, the notes an agent left about each kind of step, and `guide {kind}` shows the built-in lessons for that kind after a person's own (25 technique lessons ship). From 7.4.0, a queued step the kernel refuses, and that the recipe never reads, fails the run and nothing is kept, both over MCP and in the Plugins panel. `//! strict: false` was removed after 7.5.1: a recipe that carries it runs strict and gets one note. `guide {topic:"recipes", section:"api"}` lists every public type and function of `lime_recipe`, generated from the crate. Plugins export as one file you can share, and an imported plugin shows its code before its first run. Recipes run in the desktop app and over MCP, not in a plain browser.

### Slice

**Prepare** puts parts on the plate. Move, turn and scale them, lay a face flat, snap one part against another, and choose a strategy: speed, efficiency, toughness, or a blend of them by weight, by layer, or by region. Each strategy is a real set of walls, infill, speeds, acceleration, seam and retraction. **Preview** draws the toolpaths in 2D, 3D, or both, with the time and filament by feature, and the G-code tab shows the file. The stage tabs follow the work: Model is 1, Pose is 2, then Prepare is 3, Preview is 4 and G-code is 5.

<img alt="Prepare. The overhang sample on the Lime 220, turned by its three rings (X, Y and Z) with the Move arrows on the part, beside the strategy tiles and the Objects card in the settings dock." src="docs/screenshots/prepare.png" width="720">

![Scrubbing the sliced overhang from the first layer to the top. The tree supports grow from filled feet on the bed.](docs/screenshots/clip-slice.gif)

<img alt="Layer 63 at Z 12.60 mm, where the shelf starts, with the time and filament by feature in the Results dock." src="docs/screenshots/layer-estimate.png" width="720">

Also in the window:

- **Issues.** Anything that would spoil the print, such as overhangs with no support or a part off the bed, is counted in a small pill in the top bar. Open it for the list, with a fix beside each one that has one.
- **One colour per part**, the same in every list and view, until you choose your own.
- **Settings search** filters every setting (`/` or Ctrl+F).
- **Painting**: seams, supports (enforce, block or erase) and Reinforce, which prints a painted patch, a box or a cylinder with denser infill, up to solid.
- **Per-object settings, height ranges and modifier volumes**, and a print order of all at once or one object at a time.
- **Ironing, fuzzy skin, scarf seams, adaptive layers, arc fitting**, Klipper or Marlin pressure advance, and fan control by feature.
- **Don't print**, the printer button in a part's row, leaves that part out of the slice and the print layout. It stays in Model and in its assembly. Use it for a bought bearing, a steel pin, or a phone that a stand is built around.
- **Calibrate** on Prepare's rail: pressure advance, flow, temperature and retraction towers. It adds the test parts to the plate. Off Prepare the command stays in the palette, disabled.
- **Layer pause** or filament change at a marked layer.
- **The printer**, the green chip beside the project's name: the current printer, filament and nozzle, the printer and filament library, and the machine's settings. The library has the Lime 220, a generic 45° belt and the Ideaformer IR3 V2, plus New printer… from any of them.
- **Foreign 3MF**: a PrusaSlicer, OrcaSlicer, Bambu Studio or Cura project opens as a mesh, and you can copy its layer height, walls, infill and supports.
- **Send** uploads the G-code to a Prusa Link, Moonraker or OctoPrint host and can start the job.
- **Projects** (`.lime`) keep the plate, settings, painting, Model history and assemblies. The installer registers `.lime`. Hover the lime icon at the top left to see the installed version.

<img alt="Settings search for bridge: the bridge flow, speed and fan, Overhang fan %, and the Free bridges mm support setting." src="docs/screenshots/settings-search.png" width="720">

The settings, the command line and the planner's details are in [docs/slicing-guide.md](docs/slicing-guide.md). Measured timings and the notes on scarf seams, 3D gyroid, Z-hop and pressure advance are in [docs/slicer-measurements.md](docs/slicer-measurements.md).

### Supports

**Paint directly on the sliced model.** Press **B** in Prepare or Preview to open the brush in 3D Preview. **Block** keeps support away from a surface. **Enforce** requests a contact. **Erase** removes marks under the brush and leaves the rest in place. Use **Ctrl+Z** to undo a stroke. **Clear all** removes every mark on the part.

![Block and enforce two patches, erase one, then undo the erasure in Preview.](docs/screenshots/clip-support-paint.gif)

Inspect a difficult overhang from the side. Hide the outer walls under **Features shown** to isolate the support paths. In tree mode, look for branches backing the full width of the interface. In grid mode, follow the straight columns down to their footing.

Supports are automatic, painted only, or off. The default style is organic tree; grid columns are the other. With supports on, the window shows Auto in the gap and interface boxes until you type a value.

- **Tree feet are filled** on a flat bed, and the trunk narrows from the foot over a few layers, so every loop rests on the one below it.
- **Tall supports keep a sturdy base.** A free-standing tree or grid column taller than 15 mm stands at most 10 times taller than its base is wide, measured along real gravity.
- **Free bridges mm** (Advanced, off at 0): an overhang held at both ends and no longer than this across gets no support, and its first rows run post to post.
- **Gentle supports and a tree brim** slow the head and widen the foot so trees are not knocked over.
- **Support editing** in Preview: delete a tree or a branch, regrow a range of layers, or grow more branches on a tree.

The filled feet, the height-against-width limit and the two settings above were measured on sliced output, not yet on printed parts.

### Belt printers

**Follow the shelf down to the belt.** On a 45° machine, a contact can appear in the right place while the layers beneath it miss the belt. The support planner now checks the path down to the belt for both grid and tree supports. Wide contact strips get more tree tips along their length. Scrub the layers in the clip below to see where the support starts.

**Belt needle contacts** is experimental. In Advanced settings, choose a 45° printer, enable supports, set the Z gap to zero and use at least two interface layers. The planner breaks backed contact lines into short tips for easier removal. Other interfaces stay continuous and can fuse at zero gap. Try a small test piece first.

On a 45° belt printer the part rides along the belt, and the layer readout's Z is the position along the belt. The library has the Ideaformer IR3 V2 (Klipper) and a generic 45° belt. Belt supports stand on the belt and are tied to it with anchor lines across it. **Support thin belt edges** (Advanced, belt printers only, off by default) supports a flat-bottomed ledge under its first bead and prints belt grid supports under a thin strip as a continuous column. The IR3 V2's start G-code lays a line across the belt that the first layer prints into.

<img alt="The overhang sample sliced on the Ideaformer IR3 V2 belt with supports: 6 min 39 s, 127 layers along the belt." src="docs/screenshots/belt-preview.png" width="720">

![Scrubbing the belt slice from the first layer to the last, along the belt.](docs/screenshots/clip-belt.gif)

### Stress

Model → Stress… estimates how a part takes a load, solved as it will be printed rather than as a solid block. Pick held faces or the bed, add a force or a pressure, and choose a material card and targets such as a minimum safety factor or a maximum deflection. Run slices the part and solves its real beads, so walls, infill, bead direction and the bond between layers all count. The result is painted on the part, with one row per target giving the margin and the failure mode that governs it. The four material cards (PLA, PETG, ABS, TPU) are placeholders, not measured data, so every result is marked `rough` for now.

<img alt="A 100 × 10 × 10 mm PLA cantilever, held at one end and loaded with 20 N at the other, painted by von Mises stress; the legend's peak reads 11.5 MPa against 12.0 MPa from beam theory." src="docs/screenshots/stress-cantilever.png" width="720">

The worked example and the trust levels are in [docs/modeler-guide.md](docs/modeler-guide.md#stress-estimate).

**Auto ribs** (Features → Auto ribs, next to Stress) plans ribs on a wall so it bends less for the least added material: click the wall, Run, and Apply puts the ribs in History as one step. The plan says how much stiffer the wall gets and compares the ribs with a thicker wall and an even grid of the same stiffness. Planning is faster; the ribs are the same.

- **Load cases.** Add a load case gives up to eight named cases with a weight each; the ribs serve all of them, and the result gives each case's stiffness, with Check with Stress run once per case.
- **Resist buckling.** Beside Stiffer and Higher frequency. The slider asks the wall to hold 1.5×, 2×, 3×, 4× or 5× the load before it buckles; the middle, 3×, is the default. The result says the factor before and after, and that the number is the ideal buckling load. With several load cases the card says Against case and names the one it solved.
- **Side walls.** Include side walls (folded) takes a cover's side walls into the same wall across its sharp edges, so ribs can run over a crease. It is off unless checked.
- **Moulding checks.** With the moulded process, the result lists each moulding rule a rib breaks: base thickness, root radius, height, draft, the junction where ribs meet, and the gap between ribs. It is a report and changes nothing.

<img alt="Auto ribs, Resist buckling, on the inner floor of a 160 × 100 × 20 mm box shelled to a 1 mm wall with the top open. The floor is 15,484 mm². A 750 N force along the floor goes through the 100 mm × 1 mm section, 7.5 MPa. The card says Buckles at 3.2× the load (was 1.3×), that this is the ideal buckling load, that loose ends are not extended or closed and ribs stay at full height, that 2 rib ends stop short of a wall, and that a thicker wall and an even grid are compared only on a Stiffer plan." src="docs/screenshots/ribs-buckling.png" width="720">

The stiffness numbers are relative, since the material cards are placeholders. Over MCP the same planner is `ribs_plan` and `ribs_apply`.

### Drive it from an AI agent (MCP)

An LLM client such as Claude can drive Lime Slice over MCP: import or build a part, edit it in Model, place it, assemble and pose it, change settings, slice, and write G-code, with pictures of the solid or of a layer to check its work. There is no send-to-printer tool.

- **Four tools to start.** The server lists `guide`, `call`, `plan_run` and `session_info`. `guide {query: "couple gears"}` finds the tools for a task, `guide {tool: "model_place"}` reads one in full with an example, and `call {tool, args}` runs any of its tools. `plan_run` runs up to 25 calls in one request, each step able to use an earlier step's result.
- **Organic surfaces (7.2.0).** Exact NURBS curves in profiles and in 3D, the kernel sweep along a 3D spine, lofts with apex points, guide rails and end conditions, G2, conic and variable fillets (G2 and conic on a straight edge between two flat faces), open sheets with sew, thicken, trim, replace-face and split-face, and patch (G0, G1) and blend (G1, G2) fills, with `model_check {surfaces: true}` counting G0, G1 and G2 seams. Recipe API 1.18 has the same steps.
- **MCP 2026-07-28 (7.4.0).** The server speaks the stateless revision (`server/discover`, per-request `_meta`), and clients on the older revisions keep working unchanged.
- **Long calls become jobs.** A slice, an animation export or a `motion_run` answers with a job, and `slice_wait` returns the result. **Tasks (7.4.0).** A client that supports tasks gets that work as a native task with progress. Other clients still get the job and `slice_wait`.
- **orient_compare (7.4.0).** It ranks candidate orientations of a part for the belt printer before slicing, at every 90° of yaw. On a flat bed it tries the six faces down. It moves nothing.
- **Exact volumes (7.4.0).** `model_describe`, `model_mass`, `model_check` and the Part card measure volume exactly. Lofted parts used to read about 0.6% low.
- **The same builders as the window**, so an agent's part and G-code match what you would make by hand. Recipes, plugins and clock parts run over MCP too.
- **Autosaves** are kept per project in the workspace, so a restarted client can carry on.
- **Tandem.** With the live bridge on (the Tandem light in the top bar), an agent's changes appear in your window as they happen, each one undoable.

Setup for Claude Desktop and Claude Code on Windows, macOS and Linux is in [docs/mcp-setup.md](docs/mcp-setup.md). [docs/mcp-server.md](docs/mcp-server.md) lists every tool.

### Phone layout

The same web UI draws a phone-sized shell with `?layout=compact`, or Interface layout set to Compact. Auto uses it when the window is 600 px wide or less. It is not an iOS app. Running the engine on one computer and the window on a phone or tablet is described in [docs/devices.md](docs/devices.md).

<img alt="Prepare on a phone: the overhang with the tool strip on the left and the bottom bar." src="docs/screenshots/prepare-phone.png" width="240"> <img alt="Preview on a phone: the sliced overhang with its tree supports and the layer slider." src="docs/screenshots/preview-phone.png" width="240"> <img alt="Model on a phone: a new 10 mm box, with the Model tools in a strip along the top." src="docs/screenshots/model-phone.png" width="240">

## Install

Installers are attached to each GitHub Release: an NSIS installer for Windows, a `.deb` and an `.AppImage` for Linux, and a `.dmg` each for Apple silicon and Intel Macs. They are unsigned, so Windows SmartScreen and macOS Gatekeeper warn on first start. The desktop app carries the engine, Open CASCADE, the MCP server and the lust compiler that recipes need, on Windows, Linux, Apple silicon and Intel Macs.

## Run from source

Two processes. The slicer is the Rust binary; the window is either the browser dev server or Tauri.

```bash
cargo run -p lime-slice --release -- serve
npm install
npm run dev
```

Open [http://127.0.0.1:43117](http://127.0.0.1:43117). Load a sample from File → Samples, pick a strategy, slice, scrub the layers, export G-code.

Desktop shell:

```bash
npm run tauri dev
```

The API listens on `127.0.0.1:43118`. Inside Tauri the UI calls `slice_model` instead of HTTP. Each request runs on its own thread. A new slice supersedes the one in flight, and `POST /api/cancel` stops it at the planner's next check. If Model stays off in the browser, start the engine with `LIME_OCCT_BRIDGE` set to the Open CASCADE bridge library (`lime_model_occt`). `serve --host` and `--token` open the engine to other devices; see [docs/devices.md](docs/devices.md).

## Build

`rust-toolchain.toml` pins stable Rust **1.88.0**, and the workspace `rust-version` matches. 1.83 cannot build this lockfile: `serde_spanned` 1.1 and `clap_lex` 1.1 need edition 2024 (Rust 1.85), and the resolved `time`, `icu_*`, `darling`, and `plist` crates require 1.88. `cargo +1.87.0 check` stops on those `rust-version` fields.

Clipper2's C++ binding needs `g++` and libstdc++. `.cargo/config.toml` points the Linux linker at GCC 13 (`/usr/lib/gcc/x86_64-linux-gnu/13`), which is the default on Ubuntu 24.04.

**Linux** (GTK 3 and WebKitGTK 4.1, the Tauri 2 webview):

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential \
  pkg-config \
  libssl-dev \
  patchelf \
  libgtk-3-dev \
  libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  libsoup-3.0-dev
cargo build -p lime-slice-desktop
```

`libwebkit2gtk-4.1-dev` pulls in JavaScriptCore and libsoup 3. `libgtk-3-dev` is the window toolkit. `libayatana-appindicator3-dev` is the tray icon, `librsvg2-dev` rasterizes the bundle icons, and `patchelf` is used when packaging a deb.

**Windows:** Visual Studio Build Tools with the "Desktop development with C++" workload, and the WebView2 runtime (already present on current Windows 10 and 11). The NSIS installer target in `src-tauri/tauri.windows.conf.json` needs [NSIS](https://nsis.sourceforge.io/) on `PATH` when bundling. The Windows icon (`icons/icon.ico`) stays in `src-tauri/tauri.conf.json`. `src-tauri/build.rs` calls `tauri_build::build()`, which embeds that `.ico` as the application icon resource in `target/release/lime-slice-desktop.exe` itself, so Explorer and the NSIS installer use the same file.

**macOS:** Xcode Command Line Tools (`xcode-select --install`). The shell uses the system WebKit; no extra GTK packages. `src-tauri/tauri.macos.conf.json` bundles a `.dmg`. A local `tauri build` on Linux still follows `src-tauri/tauri.conf.json` and produces a `.deb` only.

Clipper2 (`clipper2c-sys`) compiles its C++ sources with the Rust `cc` crate. The build does not need CMake. Linux needs `g++` and libstdc++ (GCC 13 on Ubuntu 24.04, as in `.cargo/config.toml`). Windows needs the MSVC C++ toolset (`cl.exe`). macOS needs Apple `clang` and `libc++`, including when an Apple silicon machine cross-compiles the Intel target.

## Releases

`.github/workflows/release.yml` builds unsigned installers when a tag named `v*` is pushed, and when someone runs the workflow by hand. The artifacts are attached to a **draft** GitHub Release. Linux is a `.deb` plus an `.AppImage` (Ubuntu 24.04). macOS is two `.dmg` files, Apple silicon and Intel, rather than one universal binary. Both carry lust 0.4.2, which recipes need: the Apple silicon dmg has the arm64 package and the Intel dmg has the x86_64 package. Windows is an NSIS installer. The existing CI jobs are unchanged.

These builds are unsigned. macOS Gatekeeper and Windows SmartScreen will warn, and the AppImage is not signed either. Code signing, notarization, and the Tauri updater plugin are not part of this workflow. A later signing setup would fill these secrets; none of them are read today:

| Secret | Would be used for |
| --- | --- |
| `APPLE_CERTIFICATE` | Apple Developer ID application certificate (base64 `.p12`) |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that `.p12` |
| `APPLE_SIGNING_IDENTITY` | Developer ID Application identity |
| `APPLE_ID` | Apple ID for notarization |
| `APPLE_PASSWORD` | App-specific password for notarization |
| `APPLE_TEAM_ID` | Apple team id |
| `TAURI_SIGNING_PRIVATE_KEY` | Updater minisign private key |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for that updater key |

A Windows Authenticode certificate is not configured either. A manual run creates or updates the draft release `v<app version>` from `src-tauri/tauri.conf.json` (10.6.0). Publishing that draft is a separate step.

## Samples

| File | What it is |
| --- | --- |
| `samples/calibration_cube_20mm.stl` | 20 mm cube, 12 triangles |
| `samples/calibration_cube_20mm.3mf` | The same cube as 3MF |
| `samples/step_cube.step` | 10 mm cube as STEP AP214, tessellated on load |
| `samples/lime_hull.stl` | Original 60 × 24 × 28 mm superellipse prism, 4800 triangles |
| `samples/overhang_ledge.stl` | 24 mm base plus a 24 mm shelf at Z = 12, 24 triangles |
| `samples/slope_ramp.stl` | Vertical block with a roof rising from Z = 8 to Z = 20, 12 triangles |
| `samples/thin_fin.stl` | 18 mm pad with a 0.7 mm fin, 24 triangles |
| `samples/bridge_span.stl` | Two towers and a 14 mm deck, 36 triangles |
| `samples/belt_bridge.stl` | A deck on two walls, for belt support tests |
| `samples/arc_post.stl` | 64-gon cylinder, 12 mm radius, 256 triangles |
| `samples/dragon_2_5.stl` | Dragon 2.5. Checked in. The default sample sweep skips it. |
| `samples/recipes/` | Two sample recipes: label a face, and a text plate |

Regenerate the checked-in meshes with `python3 tools/gen_samples.py`. Dragon 2.5 is not generated here.

## Layout

- `crates/lime-slice-core` — mesh load, contour slice, strategy blend, toolpaths, G-code
- `crates/lime-slice` — `slice`, `bench`, `serve`, `calibrate pa`
- `crates/lime-model`, `crates/lime-model-occt`, `crates/lime-model-load` — Model mode's Open CASCADE bridge and the loader that finds it at run time
- `crates/lime-mcp-engine` — the slicer loaded in-process by the MCP server
- `crates/lime-sim`, `crates/lime-sim-bridge` — the stress solver and its link to the slicer
- `crates/lime-alloc` — the memory allocator of every program that slices
- `src-tauri` — Tauri 2 shell over the same core, including the live-bridge listener
- `src` — TypeScript UI (2D layer canvas, Three.js views, Model, Pose)
- `mcp` — the MCP server (`mcp/server.ts`) and its tests
- `samples` — checked-in meshes and sample recipes
- `docs/mcp-server.md` — the MCP server's design, its tools, and what is deferred

## Tests

```bash
cargo test -p lime-slice-core
cargo run -p lime-slice --release -- bench samples/calibration_cube_20mm.stl
npx tsc --noEmit
npx tsc --noEmit -p mcp
npm run test:unit
```

`npm run test:unit` runs the files listed in `tools/unit-tests.txt`: the TypeScript unit tests and the MCP server tests. It runs several at once (the smaller of the machine's cores and 8, or `LIME_UNIT_JOBS`; `1` is one at a time). A file whose line ends in `# serial` runs alone afterwards. Every file runs; failures are listed at the end with their exit codes. The native-load test needs `cargo build -p lime-mcp-engine --release` first. The Model edits against real Open CASCADE are a separate run, `node --experimental-strip-types mcp/occt.test.ts`, with `LIME_OCCT_BRIDGE` pointing at the bridge; it skips without it.

The browser specs need `npx vite build` first. `npm run test:smoke` runs the per-pull-request set, and CI splits it into four shards of equal time (`npm run test:smoke:1` to `test:smoke:4`; `tools/ci/smoke-shards.mjs` reads the spec times in `e2e/durations.json`, and a new spec goes into `test:smoke` as before). `npm run test:engine` runs the specs that need a real engine. The frame-timing specs, tagged `@perf` in `e2e/model-speed.spec.ts`, are left out of smoke. `npm run test:perf` runs them, and `.github/workflows/perf.yml` runs them nightly, by hand, and on a pull request that carries the `ci:perf` label. CI starts with a `what changed` job (`.github/workflows/ci.yml`) that decides what runs. A change to `docs/` or Markdown alone skips every other job. A version bump alone takes a fast lane: `tools/ci/bump-only.mjs` answers true only when every changed file is a version file (`package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, `README.md`, plus docs), every changed line is an app-version line, old and new are one version pair across all files, and every version at the new commit agrees. Then only `what changed` and `version check` run (the second runs `bump-only.mjs --check` and `cargo metadata --locked`); the heavy jobs and macOS are skipped. A dependency version, a non-workspace crate in `Cargo.lock`, or any other edit makes it false and the full CI runs. The same rule applies to the merge commit on `main`. The script's test is `tools/ci/bump-only.test.mjs`. The `typecheck and frontend build` job also runs `node tools/ci/bundle-budget.mjs` after `vite build`: it fails when the first chunk (the script `dist/index.html` loads, plus any modulepreload) is more than 5 % over the figure in `tools/ci/bundle-budget.json` (test: `tools/ci/bundle-budget.test.mjs`). To change the budget on purpose, build and run `npx vite build && node tools/ci/bundle-budget.mjs --update`, and commit the JSON. `npm run build:analyze` builds with a per-chunk, per-module size report (also in `dist-analysis.json`).

The slicer's own tests build at opt-level 2 (`[profile.test.package.lime-slice-core]` in `Cargo.toml`), so `cargo test -p lime-slice-core` stays fast.

The README's pictures and clips are made by `tools/readme-media`; [docs/readme-media.md](docs/readme-media.md) says how to run it.

## More documents

- [docs/modeler-guide.md](docs/modeler-guide.md) — every Model tool: the sketcher and its solver, extrude to holes, push/pull, parameters, section view, split to print, STEP, and the stress estimate with its worked example
- [docs/slicing-guide.md](docs/slicing-guide.md) — placing and measuring, Preview, supports, bridges and cooling, the command line (`slice`, `bench`), and the strategies
- [docs/slicer-measurements.md](docs/slicer-measurements.md) — measured timings, comparing G-code between slicers, scarf seams, true 3D gyroid, Z-hop, pressure-advance calibration
- [docs/mcp-setup.md](docs/mcp-setup.md) — connecting an AI client, what the server does, running it from a checkout, and the live desktop bridge
- [docs/mcp-server.md](docs/mcp-server.md) — the MCP server's tools and design
- [docs/devices.md](docs/devices.md) — another device over the LAN or Tailscale, the phone layout, and the iOS port notes
- [docs/tutorials](docs/tutorials/README.md) — revolve, loft and sweep, step by step
- [docs/step-modeler.md](docs/step-modeler.md) — the modeler's contract and the `.lime` format
