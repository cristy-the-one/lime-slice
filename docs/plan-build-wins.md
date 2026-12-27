# Plan: rebuild only what changed, and "Can it go together?"

Status: approved by the owner on 2026-12-24, with fast rebuilds first (D1: W1, then W2, W3, W4, W5) and D2 to D5 as recommended. W1 shipped in 8.12.0 (#1124, #1126); W2 is #1127; W3 is #1129; W4 is #1131 (section 4), in 9.1.0; W5 is built (section 5). Written 2026-12-24 against `main` at `37e958d5` (8.11.0 plus #1117 and #1118). Docs only.

The owner compared Lime Slice with 3D Builds after building the same kind of machine, a 97-part crane driven by a handle, and asked for the biggest wins only, done our own way. This plan takes five. Section 7 lists what it leaves out, and why.

| | Win | What it gives the owner | Size |
|---|---|---|---|
| W1 | Rebuild only what changed | An edit to a big model takes seconds, not a minute | large |
| W2 | Can it go together? | Names the parts that cannot be fitted before anything is printed | medium |
| W3 | A material on each part | True weights, so balance and motion are right for steel parts | small |
| W4 | Fits kept in the project | A pressed or glued pair is said once and stops warning | small |
| W5 | Build steps and parts list | A page to build from, and the steps played in Pose | medium, needs W2 and W3 |

W1 is built first, as the owner chose, then W2. They do not depend on each other. W4 goes before W5.

## 1. What was measured (2026-12-24, on copies of the owner's files)

**Rebuilding.** `recipe_run` of the crane, 97 parts, on 8.11.0:

| Run | Time | Kernel |
|---|---|---|
| Fresh | 67.8 s | 63.2 s |
| Again in place, nothing changed | 65.5 s | 61.8 s |

The recipe's own code takes under a second. Nearly all the time goes to making solids that the project already holds. `model_build` can already go on from an earlier build (`resumed.reusedOps`, `mcp/session/apply.ts`); a recipe cannot.

**Taking apart.** A trial script, not app code, drew each part as columns of solid along a direction and noted which part stands in another's way. It then took away whatever nothing blocks, and repeated.

| Project | Parts | Result | Time |
|---|---|---|---|
| Crane, along X, Y and Z only | 97 | all but the body and its two legs, whose holes are slanted | 1.2 s |
| Crane, with four slanted directions added by hand | 97 | everything; four groups, each a wheel or web with its own grub screw | 2.1 s |
| Humpback | 94 | everything but one rod on the whale's tail | 2.8 s |
| Ninety-part clock | 90 | everything | 7.2 s |
| Claude clock | 12 | four parts left: a bridge and three wheels | 1.2 s |
| Cyber jumper | 181 | sixteen parts left, in the head | 3.2 s |

The crane gave the same answer at two pixel sizes and two tolerances. **Not checked:** whether the parts left over in the last three projects are truly locked, or fit by a press or a snap that the trial does not know about. That is W2's first job.

For comparison, the crane's builder wrote its order by hand, as a table of parts, directions and distances. Doing so uncovered three parts that could not be fitted, in a model whose motion check was clean.

**Weight.** Every part is weighed at the selected filament's density (`src/app/pose.ts`, `mcp/session/mass.ts`, `mcp/session/motion.ts`). A call can give one density, for all parts at once. The crane's 3 mm lift rod is steel, about 4.7 g, and counts as 0.74 g.

## 2. W1: rebuild only what changed

A recipe makes the same calls in the same order until the change. Each part's history already holds those calls. So a rerun follows the history instead of repeating it:

1. Each call gets a key: the part's state before it, the call itself, and the kernel's version.
2. A call whose key is already known is answered from what was stored: its reply, and the state it led to. Nothing is built.
3. At the first call that differs, the nearest kept solid is loaded and building goes on from there.
4. A part whose last key is unchanged keeps its solid, its mesh and its history as they are.
5. Two parts made by the same calls are built once. The crane's seventeen like screws become one build and sixteen copies.

What this must hold to:

- **The same result, or no reuse.** A reused part equals a fresh build: volume, faces, edges and boxes. A `verify` run builds everything and compares.
- **A stored reply is the real reply.** A recipe that reads faces halfway gets the answer it would have got.
- **Steps made by hand stay safe.** Today a rerun refuses to drop them without `replaceHandEdits`. That stays, but a part the change does not touch keeps them with no question asked.
- **Anything that depends on more than its part** (another part, a measured fit, a font, an ingredient's version) puts that in its key.

Steps:

- **W1a, measure.** Work out the keys for a rerun and report what *would* have been reused, while still building everything. Done when a one-line change to the crane's cap reports its share, and `verify` finds no part that differs.
- **W1b, reuse whole parts.** Items 4 and 5.
- **W1c, go on from the middle of a part.** Items 2 and 3.

Target: a rerun of the crane with nothing changed in under 5 s, and one changed cap in under 10 s. W1a says whether that is within reach. If it is not, the plan comes back to the owner with the numbers.

**As built (2026-12-24).** The kernel's store turned out to be the one narrow place every solid passes, for the window and over MCP alike, so the reuse sits there and the recipe runs in full, getting the answers it got before ("Steps built before" in `docs/step-modeler.md`). W1a's report became a mode of it: `LIME_KEPT_STEPS=verify` builds every step again and compares.

| The crane, 97 parts, 359 steps | Before | Now |
|---|---|---|
| Again, nothing changed | 68 s | 2.6 to 4.5 s |
| One cap changed | 77 s | 2.5 to 4.3 s |

What is kept lives with the open project, in memory: the first run after opening a project builds everything, as before. Until 9.2.0 it held 384 MB and let go of the least recently used, which for a project a little larger meant that nothing was handed back; it now holds an eighth of the machine's memory, up to 2 GB, and keeps what is dear to build. A rebuild of a plugin step on a part made by hand is not covered either.

## 3. W2: Can it go together?

One command in Pose. It takes the assembly apart on its own, and the reverse is the order to build it in.

- **Directions it tries:** X, Y and Z, each joint's axis, and the axis of every hole and pin the part touches. The engine knows those axes. The slanted legs of the crane show why they are needed.
- **Groups:** when no single part is free, it looks for the smallest group that is. A wheel with its grub screw leaves as one, as a person would do it.
- **The answer, in one sentence:** "All 97 parts can be fitted, in 93 steps", or "2 parts are locked: Rod 16 is held by Whale tail". The named parts light up, as in the crossings list.
- **Pairs meant to be tight** (W4) may slide through each other, along the direction they are pressed.
- **It proves its own answer.** Each step found on the quick columns is run once more through the crossing check that animations use.

Where it can be wrong, and says so: it moves parts in straight lines only. A part that must be tilted or turned in counts as locked, so the word is "no straight way out was found". Parts that bend, such as a snap hook, need a fit from W4.

Over MCP it is a mode of `model_check`, `{assembly: true}`, with the same sentence and the steps as rows.

**As built (2026-12-24).** `src/take-apart.ts`, in a worker in the window and in slices on the server.

- The slanted ways come from the faces where a part touches the others, not from the kernel's hole axes, so they are found on STL parts too, and for slots and dovetails as well as holes.
- A group that leaves as one is taken apart itself. The trial did not do that, and so missed the humpback's crank and handle, which hold each other.
- The answer names the pairs that hold each other, how much play they have and where they catch.
- The first part of the assembly stays put as long as anything else can leave.

**What it called locked and was not (2026-12-27, a dragon of 336 parts: 149 locked, 60 of them truly).**

- Two ways within a degree of each other were one. Over a long pin that is more than the room in its hole. Now a way is used again only when the part could not tell over its own length.
- A wall close by ruled a way out when it leaned into it by two degrees, also where the part has room to pass, and "close by" was measured from one corner of a triangle, which on a long pin can be the far end. Distances are true now, each part is tried along the axes of its own shape, and before parts are said to be locked they are tried along the ways a wall only leans into and along lines all round.
- Flush walls sliding along each other counted as crossing, however little of one is in the other. The check of a pull now asks how deep.

| Project | Parts | Time | Answer |
|---|---|---|---|
| Crane | 97 | 3 to 4 s | goes together, in 96 steps |
| Humpback | 94 | 9 s | locked: Rod 16 with the whale's tail, the crank with its handle |
| Claude clock | 12 | 0.7 s | locked: the front bridge with the centre wheel, the back plate with the anchor |
| Cyber jumper | 181 | 28 s | locked: 21 sets, most of them sleeves closed round a leg |

The clock's two were checked by hand against the crossing check: each shaft has a shoulder on both sides of its plate.

## 4. W3 and W4: material and fits

**W3.** A part gets a **Material**: the selected filament (as today), steel, stainless steel, brass, aluminium, glass, wood, rubber, or a density typed in. It feeds the weight, balance, `motion_run` and the parts list. Slicing never reads it. Recipes and `object_place` take the same word.

As built: the weight button under Don't print opens the list (`src/app/part-material-menu.ts`), and the row names a material that is not the filament. The words and densities are in `src/part-material.ts`. `s.material` is recipe API 1.29. A density given to `model_mass` or `motion_run` still weighs every part at it. A rerun keeps the recipe's material, and the person's where the recipe sets none, as it does a colour.

**W4.** A pair of parts gets a **Fit**: pressed, glued, threaded or snapped. The crossings list offers it on the row that complains: "Meant to be tight". It is saved in the project, follows a rename, and survives a rerun of the recipe. The crossing check leaves the pair out and says how many it left out. Today only an animation's own check can leave pairs out, one call at a time (`ignore` in `src/pose-anim-sample.ts`).

As built: each row of **Collisions → Review** has a choice, **Meant to be tight**: Pressed, Glued, Threaded or Snapped. A marked pair moves to a list of its own below the collisions, where it can be changed or taken back, and the selected part's panel names its fits.

- Kept as `fits` on the assembly (`src/assembly.ts`, words in `src/fits.ts`), by the parts' ids, so a rename changes nothing. An older app ignores the field.
- The crossing check, joint sweeps, animations and **Can it go together?** leave the pair out, and each says how many it left out.
- In **Can it go together?** a marked pair does come apart, whatever has to bend or be squeezed, but only along its easiest way: the one with the narrowest band in the way. A pin is not pulled sideways through its wall. A pair that is only glued does not (since 2026-12-27): it has to get there like any other part, and where the two stand in each other by more than their meshes the answer says so and by how much.
- A rerun keeps the fits the recipe sets and the ones a person set; where both name a pair, the recipe's kind stands. `s.fit` is recipe API 1.30, `model_place {fit}` the tool.
- A marked pair is not looked at again, so one that later crosses by too much is not reported. The list shows what is marked.

## 5. W5: build steps and parts list

Made from W2's order; nobody writes it.

- **Steps:** each part slides home in turn, as an animation in Pose, so it can be scrubbed, recorded as a GIF, and corrected by hand like any other.
- **Parts list:** name, count (like parts are one row), material, weight, and printed or bought (`dontPrint` already says which).
- **One page to print:** the list, then a picture and a sentence per step.

As built: **Build steps**, below **Can it go together?**, uses its answer and plays it. The sentence is over the transport, with a way to the step before and after; one step plays and stops.

- **The order** (`src/build-steps.ts`). W2's order read badly turned round: it put screws in the air and pushed the deck up to them. The solver now takes off a group rather than leave parts hanging, stands a group on the part with the largest footprint, lets like parts follow each other and prefers a pull upwards. The crane's order became its owner's own: sun and disc, the bird with its legs, the mast through the deck, then those together. It costs next to no time (crane 5 s, 260 parts 13 s).
- **Steps.** Like parts that go in the same way are one step, also when each goes on one of a kind ("Slide 6 × Tree star, each onto its Tree shaft"). A fit gives the verb: press, glue, screw, snap. A part that only touches is put on or against the other. 260 parts are some 125 steps. Parts that do not come apart are one piece, so a locked pair does not stop the rest; only an assembly from which nothing comes off has no steps.
- **Animation.** A key can now move a member away from where its joints put it (`apart`) and take it out of the picture (`hide`, `show`): recipe API 1.31. The window plays the build at once; **Keep in library…** and `pose_animate {buildSteps}` write it as a script with a row a step.
- **The page** (`src/build-page.ts`, `src/build-pictures.ts`), in Export as **Build steps**: one HTML file, no script and nothing to fetch. The pictures are drawn without a graphics card, so window and server make the same page: what is there is pale, what comes in is in colour with an arrow from its leading end, seen from the side it comes from. The crane, 97 parts, takes 12 s and 7 MB.

Not done: the order follows the shapes alone. It does not know that a glued part has to dry, or that a hand needs room.

## 6. The six questions

| | W1 | W2 | W3 | W4 | W5 |
|---|---|---|---|---|---|
| Stage | app level | Pose | see D3 | Pose | Pose |
| Home | the rerun itself, no new control | the checks beside Crossings | the part's row | the crossing's row | its row below "Can it go together?"; Export for the page |
| Command | none | `pose-can-assemble`, "Can it go together?" | `part-material`, "Material" | `pose-fit`, "Meant to be tight" | `pose-build-steps`, "Build steps" |
| Cannot run when | nothing kept: it builds as today | fewer than two parts | no part selected | no pair selected | nothing comes off, or another animation plays |
| Word | "reused" in the run's report | go together, locked | material | fit | build steps |
| Undo | the rerun's one step | changes nothing | one step | one step | changes nothing |

## 7. Left out, and why

| Idea from the comparison | Why not |
|---|---|
| Sculpting, cloth, liquids, lattices | Another kind of program. Ours makes exact solids that print. |
| Sheet metal, tolerances in STEP | For shops, not for a printer on a desk. |
| A web page to share | Projects, STEP, glTF and GIFs already leave the app. |
| Inches | Nobody has asked. |
| Smallest gap over a whole motion; a pin in a slot | Good and close behind. Each deserves its own small plan after these. |

## 8. Decisions (all answered 2026-12-24)

- **D1. Order.** Decided: W1 first, then W2, W3, W4 and W5. Recommended had been W2 first, since the trial shows it works and it guards against wasted prints.
- **D2. When W2 runs.** Recommended: only when asked. It takes seconds, and half-built models are always "locked".
- **D3. Where Material lives.** Recommended: in the part's row in Prepare, next to Don't print, since both say how a part comes to be. The other choice is Pose, where the weight is used.
- **D4. How far W1 may trust what it kept.** Recommended: a project's own kept results only, never shared between projects, and dropped when the kernel's version changes.
- **D5. Locked parts and printing.** Recommended: a note, never a stop. Print-in-place joints are locked on purpose.

## 9. Proofs

Each is a test before its step is called done:

- W1: the crane-sized fixture rebuilt with no change, one part changed, one parameter changed for all, and a hand-made branch kept. Each compared with a fresh build.
- W2: a pin in a hole comes out along the hole only; a ring closed round a dumbbell is locked and named; two like plates with a shaft between them come apart in the right order; a slanted peg leaves along its own axis; a wheel and its grub screw leave as a group.
- W3: a steel rod's weight against volume times density, and a pendulum's period with a steel bob.
- W4: a pressed pair no longer listed, still so after save, open, rename and rerun.
- W5: the steps of the W2 fixtures, played with the crossing check on, touch nothing. As a script they play the same, frame for frame.

Fixtures are made for the tests. The owner's projects stay on the owner's machine.
