# Plan: "Don't print"

Status: plan, for review. Written 2026-12-07 against `main` at `e11b963b` (7.11.0 plus the bearings' M6a). Docs only.

A project often holds parts that nobody prints: a bought bearing, a steel pin, a spring, a motor, an imported phone that a stand is built around. Today every part on the plate is sliced. The only way to leave one out is to delete it, and deleting it also takes it out of its assembly in Pose.

"Don't print" is a switch on **any** part. The part stays in the project, in Model, and in Pose with its joints, seats and animations. It is left out of the slice and of the print-layout files. Nothing about it is special to bearings or springs; they are only two kinds of part that start with it on (D4).

It is the general option that `docs/plan-spring.md` S6 and `docs/plan-bearings.md` B8 left to a plan of its own.

## 1. What happens today

| Thing | Today | Where |
|---|---|---|
| Parts | Prepare and Pose share one list. Remove in Prepare also drops the part from its assembly. | `src/app/plate-actions.ts:51`, `src/assembly.ts:508` |
| The eye | View only. A hidden part is still sliced and printed, and the list says so. | `src/model-hidden.ts`, `objectListHtml()` in `src/app/settings.ts` |
| The bearing note | Says to delete the bearing from the print layout. That breaks the assembly, so it is wrong advice. | `BEARING_OBJECT_NOTE`, `src/app/settings.ts:873` |
| The slice | Sends every part when the plate has two or more. | `payload()`, `src/app/slice-run.ts:169` |
| MCP slice | `scope: "plate"` sends every part; otherwise the selected part alone. | `sliceBody`, `mcp/session/slice.ts:56` |
| Print-layout 3MF and STL | Write every part. | `printLayoutPositions()` in `src/app/files.ts`; `export3mf` in `mcp/session/slice.ts`; `exportPrintStl`, `mcp/session/export-model.ts:78` |
| A per-part mark to copy | `glass`: absent when off, saved, copied by Duplicate, sent over the bridge, one undo step. | `src/plate.ts:191`, `model_place {glass}` |

## 2. The six questions (`CLAUDE.md`)

1. **Stage.** Prepare. It changes what is printed and nothing in design space.
2. **Home.** A toggle in each part's row in Prepare's object list, beside the eye. It is there with one part on the plate too.
3. **Command.** `plate-dont-print`, label "Don't print", group "Plate". It toggles the selected part. No key for now.
4. **When it cannot run.** With no part selected, it is shown disabled: "Select a part first."
5. **Word.** "Don't print" in the row, the command, the guide and the README. `dontPrint` in the MCP and in the project file.
6. **Undo.** Ctrl+Z in Prepare takes it back in one step, and `plate_undo` does in the MCP.

## 3. Decisions

### D1. What the switch leaves out, and what it keeps

| Left out | Kept |
|---|---|
| The slice, the G-code, the layers, time and filament | Model: editing, history, measuring |
| "Plate, print layout" as 3MF or STL | Pose: assemblies, joints, seats, couplings, Spin, loops |
| Bed checks: off the bed, overlap, one-at-a-time clearance | Animations, GIFs, `motion_run` with the part's mass and friction |
| Arrange and Lay out: the part is not moved, and takes no room | The part, assembly and assembled-plate exports (STEP, glTF, 3MF, STL) |
| The open-sheet stop: a sheet that is not printed does not block Slice | Crossing checks in an assembly, stress studies |

**Recommended: as the table.** One rule covers it: anything about the bed skips the part, and anything about the design keeps it.

### D2. How it looks in Prepare

- **A. Faded where it stands**, and its row says "Not printed". It can still be selected, moved and switched back on.
- **B. Not drawn in Prepare at all**; only its row stays.

**Recommended: A.** With B, a part seems to have vanished, and the eye already hides a part for someone who wants that. Preview shows no toolpaths for it in either case.

### D3. Every part is switched off

Slice and Export G-code are shown disabled, with the tip "Every part is set to Don't print." The print-layout export gives the same reason. The MCP refuses with the same sentence. Auto-slice does not start.

### D4. Which new parts start with it on

- **A. Springs and reference bearings**, with one line in the row: "Usually bought, so it is not printed." A bearing with `variant: "print"` starts printing, because it is made to be printed.
- **B. A, plus nuts, screws, washers and heat-set inserts.**
- **C. Nothing.** The person always switches it on.

**Recommended: A.** It is what S6 and B8 already say. People do print nuts and spacers, so a nut that is silently left out would be a worse surprise than one that is printed.

The start value is set once, when the part is created: in Model, by `solid_new`, and by a recipe. Editing the part later never changes the switch. Cutting a seat with a bearing as the tool creates no part, so nothing is switched.

### D5. Projects saved before this

- **A. They open as they were saved:** everything prints. An old bearing's or spring's row says "Usually bought" and points at the switch beside it.
- **B. Bearings and springs in them are switched off on open.**

**Recommended: A.** Opening a file must not change what it prints.

### D6. The MCP

- `object_place {object, dontPrint: true | false}` sets it. `plate_list` reports `dontPrint: true` on those parts.
- `solid_new` takes `dontPrint` too, and its reply says when a new part starts with it on.
- `slice_start {scope: "plate"}` leaves the parts out, and the reply names them in `notPrinted`.
- `slice_start` on one part that is switched off:
  - **A. Refuse**, with the call that switches it back on.
  - **B. Slice it anyway**, because it was asked for by name.

  **Recommended: A.** Without a scope, the MCP slices whichever part is selected, so B could print a bearing that nobody named.
- `export3mf` for the plate leaves the parts out and says so. With one part named, it writes that part: that is a part export.

## 4. How it is built

- **One flag.** `dontPrint?: true` on `PlateObject`, absent when off, as `glass` is. It goes everywhere `glass` goes: save and open, the test for whether a lone part needs a row in the file, Duplicate, undo, the bridge both ways, and the MCP's own copy and autosave.
- **One filter.** `printedObjects(objects)` in `src/plate.ts`, used by the app and the MCP. Every reader in D1's left column calls it, and no reader tests the flag itself.
- **An older app** opens the file, ignores the flag and prints the part. The release notes say so.

Four traps:

1. **The single-part path.** With one part left to print out of several, the app must slice *that* part, not the selected one. The plate stays "listed" (`plateListed`, `src/plate.ts:489`) and sends `objects` with one row.
2. **A lone part.** A plate with one part, switched off, takes the path with no `objects` at all, so D3's stop has to come before `payload()`.
3. **Index 0.** `selectedObjectIndex()` (`src/app/viewer.ts:1281`) answers 0 when the selected part is not in the result, so the support editor and paint tally would show the first printed part's numbers. For a part that is not printed they must show nothing. `paintedIndex` in `runSlice` falls back to 0 in the same way.
4. **Stale slices.** Switching a part changes the recipe, so the last slice is marked stale. Moving a part that is not printed must *not* mark it stale: `meshFingerprint()` and the payload both use the filter.

The settings that depend on how many parts there are (print order, one at a time) count printed parts only.

## 5. Milestones

| | What lands | Proof |
|---|---|---|
| **P1** | The flag and the filter; the row's toggle, the command and the faded part; slice, checks, Arrange, Lay out, the print-layout exports; the MCP fields and replies; the guide | See below |
| **P2** | Springs and reference bearings start with it on; the bearing note is replaced; the README, the recipe docs, `plan-spring` S6 and `plan-bearings` B8 updated | See below |

P1 proofs:

- **Same print.** Three parts with one switched off give the same G-code, byte for byte, as the same plate with that part deleted. This runs in the app's request test and in the MCP.
- **One left.** Two parts, with the printing one *not* selected: the slice is of the printing one.
- **The assembly is untouched.** A shaft in a seated 608, with the 608 switched off: the joints, the seat, an animation's frames and the STEP and glTF exports are the same as with it on.
- **Every part off.** Slice is disabled with its reason; the MCP refuses with the same words.
- **Round trip.** Save and open, Duplicate, undo and redo, and the bridge in both directions keep the flag. A project with no flag saves the same bytes as before.
- **Bed checks.** A part that is switched off and lies over another, or off the bed, gives no warning. Arrange leaves it where it is.
- **In the window** (Playwright, headless Chromium): toggle it in the row, see the part fade and "Not printed", slice, find no toolpaths for it, and press Ctrl+Z.

P2 proofs:

- A new 608, a new spring and the spool-holder recipe's bearings start switched off, each from Model, `solid_new` and a recipe. A `variant: "print"` bearing and a nut start printing.
- The spool holder slices straight after the recipe, with its printed parts only.
- A 7.11.0 project with a bearing opens with the bearing still printing.

## 6. Not in this plan

- One switch for a whole assembly, or for several selected parts at once.
- A parts list of what to buy.
- A recipe call that sets the switch on any part. A recipe's springs and bearings get it from D4.
- A material or weight for bought parts. `motion_run` still weighs every part at the filament's density.

## 7. Questions for the owner

1. **D1**: is the split right, with bed things leaving the part out and design things keeping it?
2. **D2**: faded in Prepare (A, recommended), or not drawn (B)?
3. **D4**: springs and reference bearings start with it on (A, recommended), also fasteners (B), or nothing (C)?
4. **D5**: old projects keep printing everything (A, recommended), or their bearings and springs are switched off (B)?
5. **D6**: does the MCP refuse to slice one part that is switched off (A, recommended), or slice it anyway (B)?
