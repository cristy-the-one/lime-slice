# Plan: move edges and faces by hand in Model

Status: approved by the owner on 2026-12-23, with every recommendation (D1 yes, D2 A, D3 A, D4 A, D5 A, D6 edges first). Written 2026-12-23 against `main` at `dab3dc08` (8.6.0 plus #1094). Nothing here is built. The measurements come from the installed 8.6.0 modeling engine.

The owner on 2026-12-23: "now i can only move faces by push/pull - and sometimes the push/pull requires me to press alt, for some reason. and for the edges i can only fillet and chamfer. i would like more options. for example for edges I would like to be able to move, arbitrarily the edge (making sure that the solid is still intact, otherwise, when the mouse is released, the edge should be "settled" to the closest position that satisfies the constraints of correct step object. same for the faces: only push/pull - that is quite limiting - add something else, that is normal in other 3d CAD software."

In short:

1. **First, repair push/pull.** Beside a rounded edge it changes parts of the solid nobody touched (section 1), and it asks for Alt when it could do the right thing itself.
2. **Move an edge**, in any direction, with its two faces following. It settles at the nearest place that is still a valid solid.
3. **Move and turn a face**, and move whole holes, pockets and bosses.
4. **Delete a face**, so the faces around it close the gap.

Section 7 has the decisions, as they were put to the owner.

## 1. What happens today

### Why push/pull asks for Alt

A plain drag moves the face, and its neighbours grow or shrink to follow (`moveFaces`). Two things stop that, and both messages end in "hold Alt":

| When | Example | What Alt does |
|---|---|---|
| The neighbours end before the face gets there | An L-shaped part: pull the low step up past the top of the upright | Adds straight material above that face |
| The push is deeper than the part | Push the top of a 20 mm box down 25 mm | Cuts straight through |

So Alt is a second tool (`faceExtrude`: straight material, or a straight cut, on that one face) hidden behind a key. The app already knows when the first tool cannot work. It should then do the second by itself.

### A fault: a pull beside a round changes other faces

When the pulled face runs smoothly into a rounded edge, Open CASCADE carries the distance over to the round, and from there to every face that runs smoothly into it. The step succeeds with no message.

| Part, and the pull | Should be | Is |
|---|---|---|
| 40 × 30 × 20 box, two upright edges rounded 3 mm; the side between them pulled out 5 mm | 45 × 30 × 20, rounds 3 mm | **45 × 40 × 20, rounds 8 mm** |
| The same box, one top edge rounded 3 mm; the top pulled up 5 mm | 25 high | 25 high, **one side 5 mm further out, round 8 mm** |
| The same box rounded 2 mm all over; the top pulled up 5 mm | 25 high | **50 × 40 × 30, rounds 7 mm** |

`docs/step-modeler.md` says "every other face is offset 0", so this is not intended. Chamfers, holes and sharp edges are right: they were measured too.

### Edges

Hovering an edge lights it and puts a knob on its middle. The knob rounds the edge, or chamfers it with Alt. A drag that starts on the edge beside the knob pushes the face under the pointer.

## 2. How other tools do it

| Tool | Faces | Edges | Neighbours |
|---|---|---|---|
| [Onshape](https://cad.onshape.com/help/Content/PartStudio/move_face.htm) | Move face: translate, rotate, offset. [Delete face](https://cad.onshape.com/help/Content/PartStudio/delete_face.htm): heal, cap or leave open | none found | extend until they meet |
| [Fusion](https://www.autodesk.com/products/fusion-360/blog/?p=1484) | move and turn with a triad, delete | none found | extend |
| [Siemens NX](https://www.iim.maschinenbau.tu-darmstadt.de/CAD-Tutorial/8_synchronous_modeling/1_feature_explanation/7_edge/index.en.html) | Move Face, Offset Region, Delete, Replace | **Move Edge, Offset Edge** | adapt to the edge |
| [Rhino](https://docs.mcneel.com/rhino/7/help/en-us/commands/moveedge.htm) | MoveFace, turn about an axis | **MoveEdge** | must be flat or easy to stretch |
| Shapr3D | [move, turn, offset](https://www.shapr3d.com/blog/how-does-direct-modeling-actually-work) | [**move an edge**](https://discourse.shapr3d.com/t/transform-by-moving-edge/283) | extend or shrink |

This comes from their help pages, a university course on NX and the makers' own posts, not from trying each tool. "None found" means these pages show none.

The common set is: **move, turn, offset and delete a face; move an edge.** Offset is today's push/pull. Moving single corner points is rare on solids, and is left out.

## 3. What to build

### DE1. Push/pull that does what it says

- **Rounds stay the size they are and travel with the face.** Nothing else moves.
- **No Alt needed.** If the neighbours cannot follow, or the push goes through the part, the same drag adds or cuts straight material instead. The readout says which: "Added 15 mm on this face: its neighbours end below it". The preview shows it before release.
- **Alt stays** for choosing straight material on purpose, and the readout still offers it.

How: a face beside rounds is moved in one of two ways.

1. *Stretch.* When the walls below the rounds run along the pull, the part is cut across just past the rounds, that piece is moved, and the gap is filled with the cut's own outline. A push takes a slice out instead. This gives an exact result, and it covers every row of the table above.
2. *Take the round off, move, put it back.* Otherwise the rounds touching the face are removed (`BRepAlgoAPI_Defeaturing` is in our Open CASCADE 8.0.2), the face moves, and the new edges are rounded with the same radius.

If neither works, the step is refused with a reason. **A check after every move compares the faces that should not have moved.** If one did, the step is refused, never applied.

### DE2. Move an edge

- **Gesture.** With Edge and Move chosen, drag the edge itself, anywhere on it (D2, as changed after 8.8.0).
- **Only an edge you can see.** Found while building DE1b: today the hover takes the edge nearest the pointer even when a face covers it, so a drag that starts on that face rounds the hidden edge behind it instead of pushing the face. DE2 lights and grabs only edges in view.
- **Any direction.** The edge stays parallel to itself and follows the pointer in the plane square to it. Sliding an edge along its own length changes nothing on flat faces, so those two directions are all there are. Seen almost end-on or flat to that plane, it follows whichever of its two faces is seen better.
- **What follows.** Each of the edge's two faces tilts about its far side, so the rest of the face's outline stays (D3).
- **Snaps.** Along one face, so only the other tilts; level with other edges and corners; whole millimetres with Shift. The box at the pointer takes two typed numbers, one along each face.
- **It settles.** While you drag, a limit is drawn where the solid would break, and the edge stops there. If the release is still on a place the kernel refuses, the edge goes to the nearest place it accepts, and the readout says so: "Settled 3.2 mm short: the side would pass the far wall".
- **One undo step.** Tab reopens the numbers, as after a pull.

Which edges:

| Edge | First version |
|---|---|
| Straight, between two flat faces | Yes |
| A round rim between a flat face and a cylinder | Yes: out or in makes the wall a cone, up or down moves the flat face |
| Ending in rounds or chamfers | Rounds are taken off and put back, as in DE1; chamfers follow by themselves |
| Between freeform faces, or a round's own edge | No: the pointer and the hint say why |

**This works on the real kernel.** Moving an edge is two tilts, and `BRepOffsetAPI_DraftAngle` (behind today's Draft) does one:

| Test | Result |
|---|---|
| Box edge moved to 10 possible places | 10 of 10 match the exact volume, valid solids with 6 faces |
| Moved past the far wall, or below the floor | Refused both times, part unchanged |
| L-shaped part, inner edge | Exact |
| Hole through the tilting face | Exact |
| Edge ending in 3 mm rounds | **Refused**: the rounds have to come off first |
| Time per try, box | 6 to 8 ms |
| Time per try, plate with 100 holes | about 250 ms |

How it settles: when the release is refused, halve the way back towards the start until the last good place is within 0.05 mm, then slide along the limit towards the pointer while the place stays good. "Nearest" is the distance from where you let go, in the plane square to the edge. On small parts that is 20 to 40 tries, under 0.4 s. On a heavy part it stops after 1 second and keeps the best place found, which is always a valid one.

A place is **good** when the result is one closed solid, passes Open CASCADE's validity check, does not cross itself, has the same faces as before, and leaves every other face where it was. The tests also write it to STEP and read it back.

### DE3. Move and turn a face

The first draft had one tool with arrows and rings on the picked face. The owner decided otherwise after 8.8.0, for edges: "if i pull on an edge it should do 1 thing, predictably", because something was activated that says so. Faces follow the same rule. Beside **Face** are **Pull**, **Turn** and **Move**, and the lit one is what a drag of any face does:

- **Pull:** push/pull, as before.
- **Turn:** the face turns about one of its own sides, the one across from the pointer, which is marked before the press. The neighbours follow. This is Draft without a pull direction to set up.
- **Move:** the whole **hole, pocket or boss** under the pointer lights, and goes over the part. A face that is part of none says so at the pointer.

How: tilts use the draft algorithm. A hole, pocket or boss is taken off the part (`BRepAlgoAPI_Defeaturing`), and the piece that leaves is moved and put back. DE1's round handling applies to both.

### DE4. Delete a face

**Delete** on a picked face removes it, and the faces around it close the gap: a round, a chamfer, a hole, a pocket, a boss, or lettering on an imported STEP. If they cannot meet, it is refused with the reason. It is the quickest way to clean up an imported part.

### Left out

- Dragging single corner points.
- Moving freeform (NURBS) edges and faces: that is Sculpt's job.
- Replace face in the app. It stays in MCP and recipes.

## 4. The six questions (`CLAUDE.md`)

1. **Stage.** Model: it shapes one part.
2. **Home.** Push/Pull's rail tool stays. Pull, Turn and Move are beside Face, as Move, Tilt, Fillet and Chamfer are beside Edge. Moving an edge is a gesture on the edge, with its numbers in the same box as a fillet's. Delete is on the selection bar and the Delete key.
3. **Commands.** `model-face-pull`, `model-face-turn`, `model-face-move` "Face drag: Pull / Turn / Move", `model-move-edge` "Move edge" (opens the numbers for the picked edge), `model-delete-face` "Delete face", group Model. No letter key for them at first: M is Pose's Move (R4).
4. **When it cannot run.** Shown disabled with the reason: nothing picked, more than one body, an open sheet, a freeform edge.
5. **Words.** "Turn face", "Move hole" (or pocket, or boss), "Move edge", "Delete face" in the window, the MCP and the guide.
6. **Undo.** Ctrl+Z in Model, one step each.

## 5. The operations underneath

| Op | Fields | Note |
|---|---|---|
| `moveFaces` | as today | DE1: rounds travel, other faces checked |
| `moveEdges` | `edges`, `offset: [x, y, z]` | Stores the settled offset, so a rebuild gives the same solid. MCP may pass `settle: true`; without it a bad offset is refused with the nearest good one named |
| `turnFace` | `face`, `point`, `axis`, `deg`, `settle` | DE3. The line lies in the face; stored with the angle it settled at |
| `moveFeature` | `face`, `offset`, `settle` | DE3. The whole hole, pocket or boss that any one of its faces names |
| `deleteFaces` | `faces` | DE4 |

Each needs the kernel function, the tree replay with face and edge names kept, the project file, the MCP schema and guide, `lime_recipe` (which also has to build under lust's smaller standard library), and History's edit panel.

## 6. Steps

One PR each, in this order. Each is useful alone.

| Step | What | Proof |
|---|---|---|
| **DE1a** | The check on faces that should not move; the three rows of section 1 as tests that fail today; the stretch | Volumes and radii exact, pull and push, 1 to 20 mm |
| **DE1b** | Straight material without Alt, and the readout | Browser tests for both rows of the Alt table; Alt still works |
| **DE2a** | `moveEdges` in the kernel, flat faces and round rims, and the settle search | 200 random moves on 10 parts: every result valid, matches the exact volume where one can be worked out, survives a STEP round trip; the settle time |
| **DE2b** | The gesture, ghost, limit, snaps and typed numbers | Browser tests; drag past the limit and settle; screenshots |
| **DE2c** | Taking rounds off and putting them back, for edges and for DE1 where the stretch does not fit | The refused row of section 3 passes. 25 rounded parts, made here and read back from STEP: every edge moved and tilted and every flat face pulled, each result against the sharp part changed first and then rounded |
| **DE2d** | Tilt an edge: one end goes and the other stays, by its own button beside Move. Asked for by the owner after 8.8.0, and decided by them: the faces beside it stay flat, so each turns about its side at the end that stays and its far side goes along | One end 3 mm up on a box, against the volume worked out by hand; 200 random tilts of the ten parts of DE2a, 142 exact and 58 impossible ones settled |
| **DE3** | Turn a face; move a hole, pocket or boss | A turned side matches Draft, and every volume the one worked out by hand, rounds included; a moved hole, counterbore, pocket, boss and cross hole keeps its volume, faces and edges. Each also read back from STEP |
| **DE4** | Delete a face. Built before DE3, which takes a hole off with it | Rounds, chamfers, holes, counterbores, pockets, bosses, slots, steps and raised marks, made here and read back from STEP: every volume as worked out by hand |

DE1a should come at once: it repairs a wrong result that a person can print without noticing. DE2c and DE3 depend on how well Open CASCADE removes faces on real parts. DE2c measured it: `BRepAlgoAPI_Defeaturing` takes the rounds off exactly in 25 of 26 parts, in 7 to 80 ms, and as well after STEP. It can report success with other faces gone, so every face is looked at.

## 7. Decisions

The owner took every recommendation on 2026-12-23: "Approve all".

| | Question | Recommendation |
|---|---|---|
| **D1** | When the neighbours cannot follow, should push/pull add or cut straight material by itself? | **Yes**, and say so in the readout. Alt stays for doing it on purpose |
| **D2** | How does an edge drag start? A: drag the edge, and the knob keeps the round. B: a separate Move edge tool | **A.** It is what you asked for. The cost: today a drag there pushes the face under it, so the lit edge has to be easy to tell from the face |
| **D2, changed** | The owner after trying 8.8.0: "if i pull on an edge it should do 1 thing, predictably, because … i activated something" | Face chosen: a drag pushes or pulls a face, and edges do nothing. Edge chosen: **Move**, **Tilt**, **Fillet** or **Chamfer** beside it is lit, and a drag anywhere on any edge does that. No knob, no Alt |
| **D3** | What stays still when an edge moves? A: the far side of each face, so both faces tilt. B: nothing, both faces shift in parallel | **A.** B is push/pull on two faces, which exists |
| **D4** | A release at an impossible place? A: settle at the nearest good place. B: put it back | **A**, as you described |
| **D5** | Saved parts whose history has a pull beside a round. A: they rebuild with the repaired rule, and the step says its result changed. B: old steps keep the old result | **A.** It keeps one rule. The part can change shape when it is rebuilt, so the note on the step matters |
| **D6** | Order after DE1: edges first (DE2) or faces first (DE3)? | **Edges first.** The kernel part is already shown to work, and it is what you named first |
| **D7** | With one end of an edge pulled, the four corners of a face beside it are no longer in one plane. A: the face turns as a whole and stays flat, so its far side goes too. B: only that corner goes, and the face is twisted | **A**, decided by the owner on 2026-12-24. A twisted face cannot be pushed, sketched on or tilted again |
