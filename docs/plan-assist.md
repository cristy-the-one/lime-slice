# Plan: the app offers what the engine knows

Status: plan, for review. Written 2026-11-29 against `main` at `f4b09188` (v7.7.1, "Merge pull request #932 from cristy-the-one/claude/plant-p2"). Docs only: this PR adds this file and changes nothing else.

Other work is in flight and is not in this tree: #934 (MCP fixes), #935 (rig R1), #927 (OCCT), #930 (loop dynamics). A milestone that follows this plan reads `main` as it is here, and rebases onto those only when they have merged.

The owner's principle: when the engine or the solver already has the answer as data, the app offers it as one simple option. The person does not have to see it by eye.

Three places already do that, and they are the pattern for every milestone below.

- **Align.** `alignDelta` (`src/place-snap.ts:444-472`) turns a named relation into an exact move. The Place panel offers those relations as options and one Align button (`src/app/align-ui.ts:62-65`). Pose's Move uses the same snap (`src/app/pose-move.ts:174`).
- **A joint on a cylinder.** A click on a cylindrical face reads the engine's radius and says what it is: `loopPickStatus` returns `Hole Ø12 on Name` (`src/pose-loop-pick.ts:53-56`), and `pickLoopFace` takes the diameter from `radiusMm * 2` (`src/pose-loop-pick.ts:274-277`). `coaxialPinAt` then seats the pin where two coaxial axes already agree (`src/pose-loop-pick.ts:40-50`).
- **The plate between two faces.** `midThickness` already finds the nearest opposite parallel plane and the gap to it, and uses that gap only to seat a pin (`src/pose-loop-pick.ts:252-263`). The gap is the answer. The app does not say it.

## 1. Goal

A person can:

1. Click a face with Measure and read what it is: a hole's diameter and the length of its cylindrical face, the thickness to the opposite parallel face, or a flat face's area.
2. Click a second face and read the angle or the distance. Click a second part and read the nearest gap.
3. With a part selected, see its holes' diameter and its thinnest wall as callouts beside the box dimensions, without a click, and see them stay quiet.
4. In Prepare, open a ranked list of print turns (time, grams, overhang) and apply one. Undo puts the turn back.
5. In Prepare, read Check's findings as a short list. Each bad row opens the tool that deals with it, already aimed.
6. In Pose, on a hinge or a slide, take minimum and maximum from the first contact each way, without a stepped sweep.
7. On that joint, read one sentence when the rest gap is under the line the selected nozzle lays.

Done, for the milestones in section 6, means the sentence or the option comes from data the code already computes, and a click that changes the plate or a joint is one Ctrl+Z in that stage.

### Non-goals

- No new kernel op and no new solver. Diameter, area, contact and the orient score are reads of what is already there.
- No second Measure, Check, Rotate, Scale, or Joint. A new button opens the home that exists, already filled in (`docs/plan-interaction-model.md` R2).
- No edit of a dimension by dragging it. That is listed under Later.
- No change to the slicer, the G-code, the slice cache, or the project version. A readout is not a file field.
- No profile path in a test, a fixture, or a sentence.

## 2. Current state

From `main` at `f4b09188`. Several "today" claims in the card are wrong. Each correction is the code that was opened.

### Measure snaps to a centre and reports a point distance

`featuresOf` builds corners, edge midpoints, face centres, box corners and the box centre (`src/measure-snap.ts:1-4`). For the open solid it also fits circles from B-rep edge polylines (`src/measure-snap.ts:6-8`, `src/measure-snap.ts:66-112`). A fitted circle keeps `centre`, `radius` and `normal` (`src/measure-snap.ts:36-40`). The snap throws the radius away: `nearestFeature` offers `circle.centre` (`src/measure-snap.ts:277-285`). The label is "Circle centre" (`src/measure-snap.ts:18`).

`measure-feature.ts` is the shared lookup for Model and Prepare. It returns the snap point and the kind (`src/measure-feature.ts:32-64`). It does not return a diameter, a depth, a thickness, or an area. The card's "through measure-feature.ts" is the right file for the new read. The file does not do that read today.

A Measure result is the distance between two points. Model's note is `Distance N mm. ΔX, ΔY, ΔZ` (`src/model-drag.ts:959-963`, shown at `src/ui/model-chrome.ts:2489-2490`). Prepare's point readout is the same sentence plus what each end snapped to (`src/measure-points.ts:37-64`). Neither sentence is an angle, a face distance, or a gap between parts.

MCP `measure` is "Distance in millimetres between two points or two faces" (`mcp/schema.ts:2451-2452`). Two faces go to the kernel as `call: "distance"` (`mcp/session/history.ts:723-726`). The reply is `distanceMm` (`src/modeling/part-reads.ts:100-103`). There is no angle in that reply.

### What a plate mesh can and cannot offer, today

A plate mesh has no B-rep edges. The comment in `measure-snap.ts` says a tessellated hole there is only a ring of corners (`src/measure-snap.ts:8`). Prepare's point Measure calls `featureAtHit` with no curves (`src/prepare-measure.ts:89`), so a STEP part on the plate does not offer circle centres either. Model passes curves only for the open solid (`src/model-view/picking.ts:240-242`). Grey neighbours are warmed with no curves (`src/model-view/snap.ts:57`).

A mesh can offer corners, edge midpoints, the middle of a flat region of coplanar triangles (`faceCentre`, `src/measure-snap.ts:323-362`), and the box. `faceCentre` sums the region's area (`src/measure-snap.ts:341-342`) and returns only the centre (`src/measure-snap.ts:360`).

A mesh cannot offer `FaceRow.radiusMm`, a cylinder axis, or the kernel's face distance. Those live on a solid (`src/model-reply.ts:29-36`).

Model's Measure button is removed when no solid is open (`data-solid-only` at `src/app/model/markup.ts:83`, hidden by `src/ui/model-dock.css:21-22`). It is not left on screen, disabled, with a reason. Check is the opposite: the comment says it stays for a mesh (`src/app/model/markup.ts:84`).

### The numbers that already exist, and are not offered

| Answer | Where it already is | What the app does with it |
|---|---|---|
| Hole or pin diameter | `FaceRow.radiusMm` (`src/model-reply.ts:33`). Close loop shows it (`src/pose-loop-pick.ts:277`). | Measure shows the centre. |
| Length of a cylindrical face | `cylinderJoint` walks the face's triangles and keeps only the midpoint of `lo`..`hi` (`src/pose-cylinder.ts:11-21`). | The length is dropped. |
| Gap to the opposite parallel plane | `midThickness` (`src/pose-loop-pick.ts:252-263`). | Used to seat a pin. |
| Flat face area | `FaceRow.areaMm2` (`src/model-reply.ts:30`). A plugin waiting for a face says the area (`src/app/model/pick.ts:93`). | Measure does not. |
| Local wall thickness | `thinWalls`, up to 6000 rays, facing within 45° (`src/modeling/thin.ts:236-244`). Check and `model_check` use it. | No callout. |
| Nearest gap between two meshes | `meshDistance` (`src/contact.ts:216`), `pairClearance` (`src/contact.ts:699-705`). | The Pose clash list reports a crossing, not a gap (`src/app/assemblies.ts:201-203`). |
| Print turns | `scoreTurn` and `better` (`src/orient-score.ts:63-68`, `src/orient-score.ts:75-137`). MCP `orient_compare` (`mcp/schema.ts:1590-1591`). | No window control. |
| First contact | `firstContact` (`src/contact.ts:1-10`, `src/contact.ts:386`). | "Until contact" moves the joint. It does not fill min and max. |

### Box callouts

`measure.ts` picks the box edges and formats each extent to one decimal (`src/measure.ts:40-43`, `src/measure.ts:76-97`). The overlay draws them while the Measure toggle is on (`src/measure-overlay.ts:223-234`). `keepLonger` drops a shorter label that meets a longer one or its leader (`src/measure.ts:142-152`).

Which box:

- Prepare: the selected objects, or the one placed part. Nothing selected measures nothing (`src/prepare-view.ts:617-621`).
- Model: the open solid's box (`src/model-view/chrome.ts:15-18`).
- Preview and G-code: the sliced result's box, supports and skirt left out (`src/app/viewer.ts:982-994`). That mesh has no B-rep holes.

Shift+M in Prepare, Preview and G-code is this toggle (`src/ui/commands.ts:114`, button tip at `src/ui/chrome.ts:141-142`). It is not the two-point tool. "Measure between points" is a second command, `measure-points`, Prepare only, no key (`src/ui/commands.ts:115`, `src/ui/chrome.ts:144`).

### Orient is an MCP tool and a shared scorer

`orient_compare` scores turns and marks the best. It moves nothing. A belt tries yaw 0, 90, 180 and −90. A flat bed tries the six faces down. Each row has unheld length and area, overhang area, and estimated seconds and grams. `slice: true` slices the two best; `"all"` slices every turn (`mcp/schema.ts:1591`, `src/orient-score.ts:36-52`).

The sort is unheld length, then overhang, then time, then grams (`src/orient-score.ts:63-67`). The card's "time, grams, overhang" leaves out the first key.

Time and grams on an estimate are not a slice. Seconds are volume over the printer's flow, plus 0.4 s a layer. Grams are volume times density (`src/orient-score.ts:124-136`). The line width inside the unheld length is the nozzle times 1.125, clamped from 0.2 to 1.2, and a missing nozzle is 0.4 (`src/orient-score.ts:122-123`).

Applying a turn is `object_place` with `rotX`, `rotY`, `rotZ` (`src/modeling/placing.ts:151-154`). The session records one "Place" undo first (`mcp/session/plate.ts:451`). In the window, a 90° button does `noteEdit` and then writes `state.orient` (`src/app/wire.ts:374-376`). There is no Orient command in `COMMANDS`.

### Check lists findings and frames them

`model_check` reports overhangs, down faces (ceilings), floating pieces, bed contact, size against the build volume, thin walls, and mesh edges (`mcp/schema.ts:2194`). The panel's rows are overhangs, ceilings, islands, thin walls, and fit (`src/model-check.ts:203-211`).

The card's four names map like this:

- overhang: an overhang row (`src/model-check.ts:132`);
- too big: the fit row, "Larger than the build volume along …" (`src/model-check.ts:194`), or the belt's width and height (`src/model-check.ts:189`);
- floating: an island, "N mm above the bed" (`src/model-check.ts:162`). There is no row named floating;
- thin walls: a thin-wall row (`src/model-check.ts:172-176`).

Ceilings are a fifth bad row the card does not name (`src/model-check.ts:148`). A part that fits is a row too, and it is not bad (`src/model-check.ts:58`, `src/model-check.ts:191`).

A click on a row frames that box (`src/ui/model-check-panel.ts:81-92`). It does not open another tool. Check is the Model rail, Shift+K, command `model-check`, label "Check the solid", group Model (`src/ui/commands.ts:141`). The rail group is labelled Inspect and captioned Check (`src/app/model/markup.ts:79-85`). There is no Check list in Prepare.

There is no command whose label is "scale to fit". Prepare's Scale is `tool-scale`, key S (`src/ui/commands.ts:223`). Rotate is `tool-rotate`, key R (`src/ui/commands.ts:222`). Paint supports is `paint-supports`, key B, Prepare (`src/ui/commands.ts:244`). Lay flat is `tool-layflat`, key F (`src/ui/commands.ts:225`). Split to print is `model-split-print`, group Model, no key, the Features menu (`src/ui/commands.ts:158`, `src/app/model/markup.ts:72`).

The thin-wall threshold starts at twice the nozzle, and a missing nozzle is 0.4 (`src/model-check.ts:47-50`). The worker copies the mesh (`src/ui/model-check-panel.ts:161`).

### Contact is not the resting clash check

The card says the sweep should use the clash check Pose already runs. That check is one pose. `assemblyClashes` runs the mesh pass on every pair in an assembly where they stand (`src/app/assemblies.ts:167-171`), tints the parts (`src/app/pose.ts:858-859`), and writes a warning line (`src/app/pose.ts:1051-1056`). It does not move a joint and it does not return a limit.

The sweep that finds first contact is `firstContact`. It drives one hinge or one slide until a part it moves first touches another, by conservative advancement (`src/contact.ts:1-10`). There is no step to choose. The least travel of one search step is `FLOOR_MM` (0.05 mm, `src/contact.ts:25`). A search past `MAX_EVALUATIONS` (5000, `src/contact.ts:27`) is refused. The default tolerance is 0.01 mm of travel (`src/contact.ts:20`).

Pose already has this, as two buttons, "◀ Until contact" and "Until contact ▶" (`src/app/pose.ts:1518-1529`). Each press moves the joint that way and is one undo. It does not write Minimum or Maximum. Those fields are typed, and empty means Free (`src/app/pose.ts:1154-1162`, `src/app/pose.ts:2238-2256`). A ball has a cone, not min and max (`src/app/pose.ts:1163`).

`model_check {sweep}` is a different tool. It finds the first hinge angle that crosses, in degrees, default step 5, at most 1000 angles, then bisection. Limits are left out (`mcp/schema.ts:2207`). It is not a slide, and it is not what the Joint panel runs.

### The rest gap and the line the nozzle lays

`pairClearance` answers, for two members at the assembly's present pose, whether they cross and their least distance (`src/contact.ts:699-705`). Rest in Pose is the joint back at zero (`src/app/pose.ts:2109-2112`), not whichever pose is on screen. Make rest moves the hinge's zero to where it stands and shifts its limits with it (`src/app/pose.ts:2116-2124`).

`lineWidth` is the nozzle diameter times 1.125, clamped from 0.2 to 1.2 (`src/app/slice-run.ts:249-250`). The same formula is in the orient score (`src/orient-score.ts:122-123`). The profile also has XY hole compensation, default 0, which widens vertical holes (`src/ui/settings-schema.ts:338-345`, `src/app/state.ts:204`). That offset is not a hinge gap. Nothing in the Joint panel compares a rest gap to the line width.

### Pointer-move cost, measured

The build of the snap points is off the pointer. `warmSnap` runs it 700 ms after the objects change, one object to a task, because the comment says a part of 170 000 triangles is a few hundred milliseconds for the outlines and the features together (`src/model-view/snap.ts:40-43`, `src/model-view/snap.ts:47`). A pointer move then binary-searches (`src/measure-snap.ts:2-3`). The first hit on a flat face walks that face once; the next hit on it reads the memo (`src/measure-feature.ts:50-52`).

This plan timed those three calls. The script is not in the PR.

- Command: `node --experimental-strip-types /tmp/measure-budget.mjs`
- Node: v22.23.4
- Machine: the `model name` line is `Intel(R) Xeon(R) Processor` (cpu family 6, model 207, stepping 2), KVM, 4 cores. That is the string `/proc/cpuinfo` reports.
- Protocol: 20 warm-up calls, then 100. The median is the sorted sample at index 50. Min and max are that sample's ends.

The mesh is a synthetic box, 40 mm on a side, 119 by 119 quads on each face: 169932 triangles, plus one 32-point circle of radius 2. A second box, 10 by 10 quads a face, is 1200 triangles, 200 on the face that was walked.

| Call | Min | Median | Max |
|---|---|---|---|
| `featuresOf` on the 169932-triangle box | 34.74 ms | 40.80 ms | 55.12 ms |
| `nearestFeature` after that build | 0.000957 ms | 0.001216 ms | 0.005435 ms |
| `faceCentre` on one 200-triangle face, memo empty | 0.0352 ms | 0.0363 ms | 0.924 ms |
| `faceCentre` on one face of the big box (119 by 119 quads) | 15.92 ms | 16.98 ms | 54.86 ms |
| reading the memo for a face already walked | 0.000132 ms | 0.000136 ms | 0.000382 ms |
| `thinWalls` at the default 6000 samples, big box | 27.19 ms | 30.70 ms | 64.83 ms |

`featuresOf` alone on this box is about 41 ms median, under the comment's "few hundred milliseconds", which also builds outlines. The pointer-move search, once the features are held, is the `nearestFeature` row. The first hover of a very large flat face is the big `faceCentre` row; a later hover is the memo read. `thinWalls` is a selection cost, not a pointer cost. This plan did not time the kernel's face distance.

## 3. Approach

Each milestone reads an answer that section 2 already names, and offers it the way Align offers a relation: one control, one sentence, one undo when it changes something.

The shared face read goes in `measure-feature.ts`, beside `featureAtHit`. Model's Measure and Prepare's point Measure both call it. A plate mesh and a solid go through that one function. The function says which fields it could fill.

On a solid, a hit whose triangle belongs to a cylindrical face (`solid.triangles`, `src/model-reply.ts:12`) reads `radiusMm` and the axial span `cylinderJoint` already walks. A hit on a flat face reads `areaMm2`. Two planar faces with normals use the kernel distance `measure` already calls when both are on one solid, and the angle is the normals' dot. Two parts use `meshDistance` at the poses of the stage you are in: model pose in Model, the print layout in Prepare.

On a plate mesh, the read stops at what the triangles can say: the coplanar area `faceCentre` already sums, a ray thickness in the manner of `thinWalls` (one ray along the inward normal, not 6000), and `meshDistance` between two meshes. It does not invent a diameter. A ring of corners stays a ring of corners (`src/measure-snap.ts:8`).

Nothing new runs on pointer move. The pointer keeps today's snap. The sentence is the click. The radius and the area, when they are already on the feature or the face, are a field read inside that click.

## 4. Where each piece goes

The six questions are `CLAUDE.md` and `docs/plan-interaction-model.md` R1–R7. Every decision in the recommendation column is open. The table in section 7 is the same list, with the reason.

### A1. Measure reads the feature

| Question | Answer |
|---|---|
| 1. Stage | Model and Prepare. Measure already lives in both, and the read does not change a solid or the print layout. Preview and G-code keep the sliced box (`src/app/viewer.ts:986-994`). |
| 2. Home | Model: the Measure tool (`#modelToolMeasure`). Prepare: "Measure between points" (`#measurePoints`). The shared read is `measure-feature.ts`. A new rail button would be a third Measure. |
| 3. Command | No new command. Model stays `model-measure`, label "Measure", group View, key Shift+M (`src/ui/commands.ts:113`). Prepare's point tool stays `measure-points`, label "Measure between points", group View, no key (`src/ui/commands.ts:115`). Shift+M in Prepare stays the callout toggle (`src/ui/commands.ts:114`). |
| 4. When it cannot run | The tool stays on screen, disabled, with the reason. Not in that stage: "Measure is in Model." or "Measure between points is in Prepare." (`src/app/command-reasons.ts:128-129` is the Prepare sentence today). No part under the pointer: the readout stays empty. A plate mesh, or a Model neighbour with no curves: the click still lands, and the sentence says what that mesh cannot answer (no diameter, no kernel distance). Model's button is hidden today when no solid is open (`src/ui/model-dock.css:21-22`). D1 says to stop hiding it. |
| 5. Word | **Measure.** The sentence uses the words the data already uses: Ø as Close loop does (`src/pose-loop-pick.ts:56`), area in mm², distance in mm. "Depth" is not used for the cylindrical face's length until D3 picks it. |
| 6. Undo | A readout changes nothing. Ctrl+Z is unchanged. |

The click. The first click names the feature under it. A hole on a solid: `Hole ØN, N mm along the axis` when the face is a cylinder, using `radiusMm * 2` and the axial span. A flat face: `Face N mm²`. A wall: `N mm to the opposite face` when an opposite parallel face or a facing ray exists. The second click, on another face of the same solid, adds the angle when both have normals, and the kernel distance when both are faces of that solid. The second click on another part adds the nearest gap from `meshDistance`. The point distance and ΔX ΔY ΔZ stay, so today's two-point readout still leads.

Pointer-move budget. A pointer move stays `nearestFeature` plus, on the first triangle of a face, `faceCentre`. On the measured box that search is the 0.001216 ms median in section 2, and the first walk of a 200-triangle face is the 0.0363 ms median. The 16.98 ms median is the first walk of one face of that box, 119 by 119 quads, 28322 triangles, once. A milestone that computes thickness, a kernel distance, or `thinWalls` on pointer move is outside this budget.

### A2. Key dimensions beside the box

| Question | Answer |
|---|---|
| 1. Stage | Model and Prepare, on the box those stages already measure (section 2). Preview's sliced box has no holes to name. |
| 2. Home | The Measure toggle that draws the box callouts (`src/measure-overlay.ts:223-234`). Not a new tool. |
| 3. Command | No new command. The toggle stays `measure`, label "Measure", group View, key Shift+M (`src/ui/commands.ts:114`). |
| 4. When it cannot run | The toggle stays. Off: no callouts, as today (`measureOn`, `src/measure-pref.ts:17`). Nothing selected in Prepare: no box, so no feature callouts (`src/prepare-view.ts:617-621`). No fitted circle: no Ø callout. `thinWalls` found nothing under the threshold: no thin-wall callout. |
| 5. Word | **Measure.** The Ø callout uses Ø. The wall callout says "thin wall", the words Check already uses (`src/model-check.ts:173`). |
| 6. Undo | Callouts are a view. They are not a history step. |

Quiet. At most two feature callouts, beside the two or three box edges: one Ø, the diameter shared by the most fitted circles (a tie keeps the smaller), and one thin wall, the worst region `thinWalls` already returns. They hide when the toggle is off, when that feature is absent, when the point-measure readout is open, and when `keepLonger` drops them. A feature callout's span is 0, so a box edge wins an overlap (`src/measure.ts:142-143`). `thinWalls` runs when the selected mesh changes, not on pointer move. On the measured 169932-triangle box that pass is the 30.7 ms median in section 2.

### A3. Orient in Prepare

| Question | Answer |
|---|---|
| 1. Stage | Prepare. A turn is the print layout (`docs/plan-interaction-model.md:26`). |
| 2. Home | The Rotate tool. The list is a section of that tool, the way Align is a row of Place (`src/app/align-ui.ts:62-65`). The rail does not gain a button. |
| 3. Command | `orient`, label "Orient", group Tools, no key. Choosing it from the palette opens Rotate with the list. R stays Rotate (`src/ui/commands.ts:222`). |
| 4. When it cannot run | The command stays, disabled, with the reason. Not in Prepare: "Orient is in Prepare." No part selected: "Select a part to orient." A slice already running disables only a control that would slice, with the sentence `orient_compare` already uses for that case (`mcp/session/orient.ts:84-86`). The estimate list still shows. |
| 5. Word | **Orient.** The MCP tool stays `orient_compare`. The guide says the window's word is Orient. |
| 6. Undo | Applying a row is one plate undo, the "Place" step `object_place` records (`mcp/session/plate.ts:451`) and the `noteEdit` a turn button already uses (`src/app/wire.ts:374`). Opening the list is not a step. |

The rows are `defaultTurns` scored by `scoreTurn` (`src/orient-score.ts:36-52`, `src/orient-score.ts:75`). The sort is `better` (`src/orient-score.ts:63-67`): unheld length, overhang, time, grams. Each row shows those four, and says the time and grams are estimates. A click applies `rotX`, `rotY`, `rotZ` the way `placeOnPlate` does (`src/modeling/placing.ts:151-154`). This milestone does not slice. `slice: true` stays the MCP call.

### A4. Check, with a way to the fix

| Question | Answer |
|---|---|
| 1. Stage | Prepare for the list, because every number is the print layout (`printFrame`, `src/model-check.ts:26-41`). Model's Check button opens that list. |
| 2. Home | One list. Prepare shows it for the selected part. The Model rail button (`#modelToolCheck`) switches to Prepare and opens the same list. Two lists would be two homes. |
| 3. Command | Keep `model-check`. Label becomes "Check", group Tools, key Shift+K in Prepare as well as Model. K in Prepare stays Paint seam (`src/ui/commands.ts:245`). |
| 4. When it cannot run | Shown disabled, with the reason. Neither Model nor Prepare: "Check is in Prepare." No part selected: "Select a part to check." A mesh shorter than one triangle: "Nothing to check." The panel's current empty sentence is "Open a solid to check it." (`src/ui/model-check-panel.ts:156`), which is the wrong sentence for a mesh, and Check is already allowed on a mesh (`src/app/model/markup.ts:84`). |
| 5. Word | **Check.** The rail caption is already Check (`src/app/model/markup.ts:81`). The command label "Check the solid" loses "the solid", so a mesh is not a special case of the word. |
| 6. Undo | The list changes nothing. A row's button opens another tool. The undo is that tool's own: paint (`src/app/paint-actions.ts:73`), a turn (`src/app/wire.ts:374`), scale, or Split to print's model step. |

The rows stay the rows `assembleCheck` builds (`src/model-check.ts:203-211`), bad ones first. A bad row keeps today's frame click, and gains one button:

| Row | Opens | Already aimed at |
|---|---|---|
| Overhang | Paint supports, `paint-supports`, B (`src/ui/commands.ts:244`) | that row's box |
| Ceiling | Paint supports | that row's box |
| Island | Rotate, `tool-rotate`, R (`src/ui/commands.ts:222`) | the part |
| Fit, when it does not fit | Scale, `tool-scale`, S (`src/ui/commands.ts:223`) | the factor that brings the over axes inside the build volume |
| Thin wall | Split to print, `model-split-print` (`src/ui/commands.ts:158`) | the part |

A fit row that fits has no button. There is no Scale-to-fit command to add. Lay flat (F) is the other home an island could open; D6 keeps Rotate because the card names it, and Lay flat stays one click away inside Place.

### A5. Joint limits from contact

| Question | Answer |
|---|---|
| 1. Stage | Pose. Limits are joint values (`src/assembly.ts:25`, `src/assembly.ts:31`). |
| 2. Home | The Joint panel, beside Minimum and Maximum (`src/app/pose.ts:1157`, `src/app/pose.ts:1162`). |
| 3. Command | `pose-from-contact`, label "From contact", group Tools, no key. The palette opens the Joint tool with that action armed. |
| 4. When it cannot run | The button stays, disabled, with the reason. Not in Pose: "From contact is in Pose." No hinge or slide on the selected body: "From contact is a hinge or a slide." A ball keeps its cone field (`src/app/pose.ts:1163`). A search that refuses (the 5000-pose cap, a part that cannot meet another) leaves the fields and says the solver's sentence. |
| 5. Word | **From contact.** "Until contact" stays the button that moves the joint (`src/app/pose.ts:1525`). The two are different acts, so they do not share a word. |
| 6. Undo | Writing both limits is one Ctrl+Z, the same `replaceMember` a typed limit already uses (`src/app/pose.ts:2256-2260`). The joint's angle or travel is not changed. |

The button runs `firstContact` twice, `dir` 1 and `dir` −1, `against: "any"`, on the contact worker Pose already starts (`src/contact-worker.ts:1-7`). It does not move the joint. Each way that finds a contact offers that value as Minimum or Maximum. A way that finds nothing inside the default range leaves that field Free and says the range it searched, which `firstContact` already reports. There is no step. A milestone that adds a degree step is choosing `model_check {sweep}` instead, and that tool is hinge-only and leaves limits out (`mcp/schema.ts:2207`).

Cost, not a new measurement. Each way is one `firstContact`. The search stops at 5000 poses (`src/contact.ts:27`) and refuses with its sentence. This plan did not time it. It is not a pointer-move.

### A6. The rest gap and the line

| Question | Answer |
|---|---|
| 1. Stage | Pose. The gap is between parts a joint moves, at rest. |
| 2. Home | The Joint panel, one line under the limit fields. |
| 3. Command | None. The line is a sentence, not an act. The palette has nothing to run. |
| 4. When it cannot run | The line says why, in place of a number. One part in the assembly: "Print gap needs another part." A pair with no mesh: `pairClearance`'s sentence (`src/contact.ts:705`). A hinge or slide that is not the selected body: the line is absent, as Until contact is (`src/app/pose.ts:1520-1521`). |
| 5. Word | **Print gap.** "Clearance" is easy to confuse with a fit that is meant to cross, and with XY hole compensation (`src/ui/settings-schema.ts:338-344`). The sentence says "apart" and names the line width. |
| 6. Undo | Nothing is written. |

The gap is the least `pairClearance` between a part the joint moves and a part it does not, with the hinge angle or the slide travel at 0 (Rest, `src/app/pose.ts:2109-2112`). Pairs that already cross at rest are left out, the way `firstContact` leaves a press fit out, and the existing clash line keeps them (`src/app/pose.ts:1051-1056`). The line they are compared with is `lineWidth()` (`src/app/slice-run.ts:249-250`). When the gap is under that width, the sentence names both numbers and says the parts will fuse. XY hole compensation is not added in.

## 5. MCP

No new tool in A1–A6.

- Measure's window sentence and MCP `measure` stay different reads of one kernel distance. A1 does not add an angle field to `measure`. D7 records that.
- `orient_compare` is unchanged. A3 calls `scoreTurn`, which the tool already calls (`mcp/session/orient.ts:88-90`).
- Check's list is the panel's rows, which are already `model_check`'s (`src/model-check.ts:3`).
- From contact calls `firstContact`, which `model_place {until}` already calls. It does not add a sweep step to that call.
- Print gap is not an MCP field.

The schema budgets are untouched because no property is added.

## 6. Milestones

Each one is its own PR, with this plan as its spec. UI work follows `verify-ui`: build first, headless Chromium, the spec in `test:smoke` three times with `--repeat-each=3`.

| Id | What | Proof |
|---|---|---|
| A1 | The feature sentence from `measure-feature.ts`, on Model's Measure and Prepare's point Measure. Pointer move stays the snap. A plate mesh gets area, a ray thickness, and a gap, and does not get a diameter. | A unit test in `tools/unit-tests.txt`. A cylindrical face with `radiusMm` 2 and a known axial span reads Ø4 and that span. A flat face's area matches `areaMm2`. Two opposite planes match `midThickness`'s gap. Two meshes match `meshDistance`. A mesh with no curves has no diameter. An e2e beside `e2e/measure-snap.spec.ts`: a click's readout contains the Ø sentence on a solid, and a plate mesh's readout does not. The existing point-distance sentence still leads. |
| A2 | At most two feature callouts beside the box, hidden as section 4 says. `thinWalls` runs when the mesh changes. | A unit test on `keepLonger`: a feature callout with span 0 yields to a box edge it overlaps, and two feature callouts plus the box edges never draw more than two of the feature kind. The overlay is absent when `measureOn` is false. An e2e in Prepare: one hole shows one Ø, the toggle hides it. |
| A3 | Orient as a section of Rotate. Rows from `scoreTurn`, estimates labelled, one click applies, one undo restores. No slice. | A unit test: the rows match `scoreTurn` and `better` for a box on a flat bed (six) and a belt (four). An e2e: apply the second row, the part's turn matches it, Ctrl+Z restores the first. `orient_compare`'s tests stay as they are. |
| A4 | Check's rows in Prepare, each bad row opening the tool in section 4. Model's button opens that list. | An e2e: an overhang row's button is Paint supports, a fit row's button is Scale, a thin-wall row's button is Split to print. The mesh is unchanged after the button. The framed box still frames. |
| A5 | From contact writes min and max from two `firstContact` calls and leaves the angle. One undo. | The arm-and-stop fixture of `src/contact.test.ts`, both directions. The angle after the button equals the angle before. A ball disables the button with the sentence in section 4. A search that hits 5000 poses leaves the fields and shows the refusal. |
| A6 | The print-gap sentence at joint zero against `lineWidth()`. Crossing pairs stay on the clash line. | `pairClearance` on a hinge whose moving part stands a known distance off a fixed part at angle 0. Under the line width, the sentence names both. A pair that crosses at rest does not produce it. |

A1 is the read A2's Ø callout uses. A2 can follow A1. A3, A4, A5 and A6 are independent of each other. A5 and A6 share the Joint panel and can land in either order.

## 7. Risks and open decisions

Risks the milestones have to keep in view:

- A diameter from `radiusMm` and a diameter from `fitCircle` can disagree by the fit tolerance (`CIRCLE_FIT` 0.01 of the radius, or 0.02 mm, `src/measure-snap.ts:51-52`). A1 uses `radiusMm` when the face has it.
- `faceCentre`'s area is a triangle sum. `areaMm2` is the face's. On a solid, A1 shows `areaMm2`. On a mesh, it shows the sum, and the sentence says it is the flat region.
- A ray thickness on a curved mesh facet leans, which is why `thinWalls` ignores faces past 45° (`src/modeling/thin.ts:230-236`). One ray can still hit a corner. The sentence is withheld when the facing test fails, rather than showing a thickness of nothing.
- `meshDistance` is the facets. A curved face can be out by the chord, 0.05 mm (`MESH_TOLERANCE_MM`, `src/interference.ts:33`). The gap sentence on a solid with a chord says so, in the words Until contact already uses for a curved pair (`src/app/pose.ts:1552-1553`).
- Orient's estimated seconds use a flow of 12 when the printer names none (`src/orient-score.ts:128`). The row shows that estimate. It does not look like a slice.
- From contact and Until contact both call `firstContact`. Until contact applies the pose (`src/app/pose.ts:1574-1577`, `editAssembly` at `src/app/pose.ts:1621`). From contact must not.
- A rest gap at joint zero is not the gap on screen when the joint is posed away from rest. The sentence says "at rest".

| # | Question | Recommendation |
|---|---|---|
| D1 | Model Measure on a mesh | Stop hiding it (`src/ui/model-dock.css:21-22`). Leave it on screen, disabled only when the stage is wrong. A mesh click reads what section 3 allows and says what it cannot. Hiding the tool is the R5 break the interaction plan forbids. |
| D2 | One Measure or two | Keep both homes. Shift+M in Prepare is the callout toggle, and the point tool has no key. Folding them into one button would change a key people have (`docs/plan-interaction-model.md` R4). |
| D3 | The cylindrical length's word | Call it the length along the axis. "Depth" is right for a hole and wrong for a pin, and `cylinderKind` already knows which (`src/pose-loop-pick.ts:64-78`). A hole can say depth once the kind is hole. |
| D4 | Angle and distance on the second face | Show both when both exist: the kernel distance, and the angle from the normals. Parallel faces lead with the distance. The point-distance sentence stays first, so today's readout does not move. |
| D5 | How quiet A2 is | Two feature callouts, span 0, hidden as section 4 says. A part with many diameters shows the most common, not a stack. |
| D6 | Where Check's list lives | Prepare, one list, Model's button opens it. The findings are `printFrame`'s. Leaving the list in Model matches the audit (`docs/plan-interaction-model.md:75`) and makes the fix buttons switch stage anyway. |
| D7 | An angle on MCP `measure` | Not in these milestones. The window can show an angle from normals it already holds. Adding a field spends a guide budget for a sentence the window is about to show. |
| D8 | Orient slices or estimates | Estimates in A3, labelled. Slicing the best two stays `orient_compare {slice:true}`. A slice inside the panel waits on a measurement this plan does not have. |
| D9 | Which row an island opens | Rotate, as the card says. Lay flat (F) is the better single face-down for many islands; it stays the next click, and D9 can move the button to Lay flat without a new command. |
| D10 | The scale factor for a part that does not fit | The factor that brings each over axis inside the build volume, applied uniformly, so Scale's one factor is enough. A per-axis squeeze is a different edit. The field is filled in. The person applies it, and that apply is the undo. |
| D11 | From contact's range | `firstContact`'s defaults: 360° on a hinge, the slide's own limit that way (`docs/plan-contact-poses.md` section 1). A slide with no limit that way is disabled with "This slide has no limit that way." |
| D12 | The print-gap comparison | The least rest gap against `lineWidth()`, crossing pairs left out. One line width is the bead. Two nozzles, or the XY hole offset, are a different number, and the hole offset defaults to 0 (`src/app/state.ts:204`). |
| D13 | How it lands | This plan as a docs-only PR. Then A1 through A6, each its own PR, in the order section 6 gives. |

## 8. Later

One line each. None of these is a milestone of this plan.

- **A7.** Fillet and chamfer already clamp to the kernel's `maxMm` and, once a drag reaches it, say "The largest that fits is …" (`src/interact/edge-drag.ts:301-305`, `src/app/model/edge-tool.ts:39`). Later: a control that sets the size to that max before the drag gets there.
- **A8.** The Hole tool already offers ISO 273 clearance holes, M2 through M8 (`src/model-hole.ts:32-44`). Calibrate is pressure advance, flow, temperature and retraction (`src/ui/commands.ts:82`). Later: a hole size taken from this profile's XY hole compensation and a measured connector fit, beside those ISO sizes.
- **A9.** Pose Move snaps boxes and outlines (`src/app/pose-move.ts:174`). A cylinder and a coaxial pin are chosen at click time, on the Joint tool (`src/pose-cylinder.ts:5`, `src/pose-loop-pick.ts:40`). Later: while Move drags, snap a face to a face and a cylinder onto a coaxial cylinder.
- **A10.** Preview steps one layer, or ten, or to the ends (`src/ui/commands.ts:202-207`). Later: from the slice, jump to the layer where an overhang or an island starts.
- **Handles.** Model Measure already has two dots that move points A and B (`src/model-drag.ts:801-808`). The number between them is a readout (`src/model-drag.ts:959-963`). Later: dragging a dimension changes the feature, the way a sketch size does.

## 9. Constraints

- **Licence.** New code is MIT. No new dependency.
- **This PR.** `docs/plan-assist.md` only. No version bump, no workflow, no `tools/ci/bundle-budget.json`, no fixture project, no profile path.
- **Budgets.** A1's pointer move stays the search in section 2. A click may do one kernel distance or one ray. `thinWalls` stays off the pointer.
- **Words.** Measure, Orient, Check, From contact, Print gap. Each is the label, the command where there is one, and the guide.
