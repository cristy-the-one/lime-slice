# Plan: the beta, a calmer interface on less code

Status: written 2026-12-29 against `main` at `4da9873f` (9.10.0). Work goes on `feature/beta`. S0 to S7 are built (section 9) and shipped as 10.0.0; S8 is built and ships as 10.1.0. Section 7 has the decisions that are the owner's.

The owner on 2026-12-29: "do a review of how the interface is arranged. see how you can make it more efficient. Think: 'show, don't tell', 'compactable elements, organized hierarchically', 'colour/shades coded elements', 'less intrusive messages', 'coherent interface', 'what can be offered simply by the app should not require finicky messing with controls that are hard to use'... don't forget 'eye candy' ... less is more, so aim to simplify, target is to remove at least 25% of the codebase, without loosing features. this shall be a 'beta' of the main app. don't neglect the CI."

In short:

1. **The stages stay; what fills them changes.** `docs/plan-interaction-model.md` gave every action one home. This plan makes each home small.
2. **The app does the preparing.** A tool that needs an edge switches to edges itself. It does not ask.
3. **The view carries the message.** Trouble is drawn on the part and counted in one pill. The full-width bar goes.
4. **25 % less code is reachable, but not by sweeping.** There is almost no dead code to sweep (section 5). It has to come from replacing hand-written forms with tables, and from tests that check one thing several times.

## 1. What the review found

Every stage was opened at 1440 × 1000 in the dark theme, on the release engine, with a 17-part jointed model. "Controls" counts the buttons, fields and lists visible at once.

| Stage | Controls in view | Words in view | Height of the left panel |
|---|---:|---:|---|
| Prepare | 87 | 122 | 3036 px, three screens |
| Preview | 88 | 148 | 3036 px |
| G-code | 76 | 142 | 3036 px |
| Pose | 63 | 141 | fits |
| Model | 49 | 91 | fits |

### The app asks for what it could do

| Where | Today | Should be |
|---|---|---|
| Model, Fillet or Chamfer with no edge picked | The button is dashed. A click says "Pick an edge to fillet. Switch to Edge, then click the edges." The message covers the Face/Edge switch it names. | The click opens the tool and switches to Edge. The next click on an edge is the pick. |
| Prepare, parts that overlap | A line of text below the last part of the list, off screen, with an Arrange button | The two parts are marked in the view and the list, and the pill offers Arrange |
| Preview, no supports | "2 islands and 44 overhangs would print in the air", across the whole window, in all five stages | The pill, in every stage. The places are drawn in Preview |

### The same thing, several times

| Thing | Times it is on screen | Where |
|---|---:|---|
| Printer choice | 2 | the Printers menu and the printer chip open the same panel |
| Raytrace | 2 | File menu and top bar, in all five stages |
| Export | 3 | Pose: Export… on the assembly, Export… below it, Save pose as STEP. The File menu has it too |
| Part actions (Link, Check, Frame, Remove, print, hide, material) | 7 per part, 119 for 17 parts | Prepare's list. One part is acted on at a time |
| The list of parts | 2 different designs | cards of 91 px in Prepare, rows of 24 px in Pose |
| The part list where it has no job | 2 | Preview and G-code show Prepare's whole list, before any setting |

### Space spent on frames

- The settings panel spends three rows (profile, search, level) before the first setting, then five rows on the strategy.
- The project name is cut to "mechanic…" while two printer buttons stand next to it.
- Model's Features menu is one flat list of 15 names. Small shapes (Boss, Rib, Text) and whole workflows (Stress, Split to print, Plugins) look alike, and none has a picture.
- Sketch's first step is five full-width buttons for planes that are already drawn in the view.

### Colour says little

Colour is used well for the settings groups, and hardly elsewhere. All parts are one lime in Prepare, one grey in Pose, one beige in Model. A step that adds material looks like a step that cuts it. The active stage, the active tool and a switched-on option are all the same lime.

### What is good and stays

One command list feeds the palette, the keys and the tips. The settings come from one table. Undo is one key per stage. The dark theme's tokens are sound. The design keeps all of these, so keys, commands and MCP tools do not change.

## 2. The rules

These add to R1–R8 in `docs/plan-interaction-model.md`.

- **B1. The tool prepares itself.** If the app knows what a tool needs next, it sets that up: pick mode, view, field focus. A tool is only disabled when nothing the user does in this stage can make it run.
- **B2. Mark it, count it, then say it.** Trouble is drawn on the part first. Then it is counted in one pill in the top bar, which lists it with the button that fixes it. A toast is only for something that finished out of sight, or that can be undone. Nothing pushes the layout.
- **B3. One row, one line.** A list row is 28 px: colour, name, one fact. Its actions show on the row under the pointer or the selected row. Details of the selected thing are below the list, once.
- **B4. One design per idea.** Parts are one tree in Prepare and Pose. A tool's fields are one card in Model, Sketch and Pose. Lists of numbers are one field type.
- **B5. Folded means summarised.** A folded card says its value in its head, and nothing else.
- **B6. Colour has one meaning each.** The table below. Lime is only "this runs next" and "this is on".
- **B7. The view is the reward.** Light, shadow and motion go into the parts. Panels stay quiet. Motion is at most 200 ms and off with the system's reduced-motion setting.

| Colour | Means |
|---|---|
| Lime | the next thing to press, and what is switched on |
| One hue per stage | which stage you are in: its tab, its panel's edge |
| One hue per part | the same part in the list and in the view, in Prepare, Pose and Model |
| Green, red, blue, violet | a history step that adds, cuts, rounds, or repeats |
| Amber, red | look at this; this stops the print |

## 3. The window

| Place | Today | Beta |
|---|---|---|
| Top bar, left | mark, project name, File, Printers, printer chip | mark, **project name ▾** (the File menu), **printer chip ▾** (the Printers menu) |
| Top bar, middle | five stages | five stages, each with its hue |
| Top bar, right | time, Live RT, Raytrace, Slice, G-code, gear | **issues pill**, time, Slice, G-code, gear |
| Below the bar | a full-width message bar | nothing |
| Left panel, Prepare | profile, search, level, strategy, cards, settings | profile and search in one row, strategy as one bar, the part tree, the selected part, settings |
| Left panel, Preview and G-code | the same as Prepare | the settings without the part list |
| Left panel, Pose | tree, then every check and export | the same tree, the selected part, one row of checks |
| Left panel, Model | history, parameters | history with coloured steps, parameters when there are any |
| Raytracing | top bar, everywhere | File → Raytrace… and its key; Live RT is a view button in Pose, where it works |
| Toasts | top of the view, over the pick switch | bottom of the view, one at a time |

Nothing is removed. Each command, key, MCP tool and setting is still there, and a test compares the list with 9.10.0's (section 6).

## 4. Steps

Each step is one PR into `feature/beta`, with before and after pictures, the counts of section 1, and the size table of section 5.

| Id | What changes for the user | Main files |
|---|---|---|
| **S0** | Nothing yet. The size ledger, the feature list test, and CI on `feature/beta` | `tools/ci/`, `ci.yml` |
| **S1** | The top bar of section 3, the issues pill, quiet toasts | `app/markup.ts`, `app/settings.ts`, `ui/toasts.ts`, `ui/topbar.css` |
| **S2** | One part tree in Prepare and Pose, actions on the selected row, a hue per part | `app/settings.ts`, `app/pose.ts`, `styles.css` |
| **S3** | A shorter settings panel; Preview and G-code without the part list | `app/settings.ts`, `ui/groups.css`, `ui/settings-schema.ts` |
| **S4** | Tools that prepare themselves (B1); the Features menu in groups with pictures | `ui/model-chrome.ts`, `app/model/bind-chrome.ts`, `app/pose.ts` |
| **S5** | Model's tool cards built from one table of fields, as the settings are. The card looks the same everywhere | `app/model/markup.ts`, `ui/model-chrome.ts`, `ui/model-dock.css` |
| **S6** | Light, contact shadow, stage backdrop, motion | `prepare-view.ts`, `pose-view.ts`, `model-view/` |
| **S7** | Nothing. Tests sorted by what only they catch (section 6), and CI made of what is left | `e2e/`, `mcp/*.test.ts`, `crates/*/tests`, `ci.yml` |
| **S8** | Nothing. Engine, MCP and modelling code that has two ways to do one thing gets one | from an audit at the start of S8 |

S1 to S4 are independent of S5. S7 follows S1–S5, because their tests move with them.

## 5. The 25 %

Counted by `tools/ci/size.mjs`: lines that are neither blank nor only a comment. Cutting comments therefore wins nothing.

| Area | 9.10.0 | Target | |
|---|---:|---:|---|
| Interface (`src/app`, `src/ui`, CSS) | 66 538 | 46 000 | S1–S5 |
| Modelling and plate logic (the rest of `src`) | 107 675 | 95 000 | S8 |
| MCP server | 31 189 | 26 000 | S8 |
| Engine (Rust and C++) | 117 954 | 108 000 | S8 |
| Browser tests | 55 763 | 33 000 | S7 |
| TypeScript tests | 87 081 | 56 000 | S7 |
| Rust tests | 101 766 | 62 000 | S7 |
| Tools and CI | 6 538 | 5 000 | S7 |
| **Total** | **574 504** | **431 000** | **−25 %** |

What was measured first, because it decides how this can be done:

- **There is no dead weight to sweep.** `knip` finds six unused files (all benchmarks) and about 50 exports nobody uses. `jscpd` finds 0.8 % repeated code in `src` and `mcp`.
- **The interface is 12 % of the code.** Removing all of it would not reach the target. A calmer interface and a 25 % smaller repo are two jobs, and this plan does not pretend that the first does the second.
- **Tests are 43 % of the code.** 1182 browser tests take 102 minutes of machine time per run, and 65 of those minutes are Model.

The interface and browser-test rows rest on code that was read for this review. **The other rows are targets, not findings**: S7 and S8 each start with an audit, and the audit may say that a row cannot be reached without losing something. If so, this table changes and the owner decides, rather than a feature or a useful test going quietly.

The ledger holds a budget per area. CI fails when an area grows past it. After each step the budget is lowered to the new number, so it can only go down.

## 6. Proof and CI

**No feature is lost.** `src/ui/feature-inventory.test.ts` compares the commands, keys, settings and stage tools with a list frozen from 9.10.0. A line can leave the list only in a PR that says where the feature went.

**Tests are kept for what only they catch.** For S7, each browser spec runs alone with coverage on. A spec is a candidate to go when both hold:

- every line it reaches is reached by another spec or a unit test;
- every behaviour it asserts is asserted elsewhere, or belongs in a unit test that takes milliseconds.

The PR has the table of specs with their verdicts. A test that once caught a real fault stays. No assertion is loosened to make a test pass.

**CI on the beta branch.**

| Change | Why |
|---|---|
| Pull requests into `feature/**` run the same checks as pull requests into `main` | today they run nothing |
| The size check runs in "typecheck and frontend build" | seconds |
| The list of smoke specs is found, not typed | `package.json` holds 272 file names in one line, and `tools/ci/e2e-coverage.test.mjs` exists to check that line. With the exceptions it already lists as the only list, the line goes, and so do its merge conflicts |

**Each step is shown**, in the owner's view: dark, 1440 × 1000, before and after, with the counts of section 1. The aim for the end of S5:

| Stage | Controls now | Aim |
|---|---:|---:|
| Prepare | 87 | 45 |
| Preview | 88 | 45 |
| Pose | 63 | 40 |
| Model | 49 | 40 |

## 7. Decisions

The work goes ahead with the first choice of each. All can be turned round later without redoing the rest.

1. **The beta's identity.** The repo can already build a beta that installs beside the release, with its own data and port (`src-tauri/tauri.tandem-beta.json`, tags `-tandem-beta.N`). *Use it as it is*, or make a second one with a new name? **Decided 2026-12-29: neither.** The owner likes it as it stands and it ships as a normal release: `feature/beta` goes into `main` and takes the next version number. No separate beta build is made. Merging and tagging wait for the owner's word.
2. **Preview's left panel.** *Settings without the part list*, or the results there and the settings one key away?
3. **Raytrace in the top bar.** *Move it to File and Pose*, or keep it in the bar?
4. **Colours of parts.** *A hue per part by default, a colour the user set always wins*, or grey until set, as today?
5. **How far S7 goes.** *Only tests that meet both conditions of section 6*, even if the total then misses 25 %, or the number first?

## 8. The feature checklist

`CLAUDE.md` asks six questions of every feature. Two things here are new:

| | Issues pill | Part tree |
|---|---|---|
| Stage | app level | Prepare and Pose |
| Home | top bar | left panel |
| Command | `issues`, "Show issues", Window | the existing select, hide, link and rename commands |
| When it cannot run | no issues: the pill is not there, and the command says so | an empty plate has no tree |
| Word | "Issues" in the label, the command and the guide | "Parts", as Pose says |
| Undo | nothing to undo; its fixes undo as they do today | as today |

## 9. Where it stands

### 2026-12-29: S0 to S7

| Id | Built | Left |
|---|---|---|
| S0 | The size ledger, the feature inventory, CI on `feature/**` | |
| S1 | One File menu under the project's name, one printer menu, the issues pill, toasts at the foot of the view, a hue per stage. Escape closes a top bar menu, which nothing did before | Draw the overhangs and islands where they are, in Preview |
| S2 | Rows of 28 px in Prepare and Model's Inspect, actions under the selected part, assemblies that fold, one colour per part in every list and view. Pose's tree keeps its own code, with the same dot. A selected part lights up in its own colour | One tree for Prepare and Pose |
| S3 | A two-row head, the strategy as five tiles, detail groups folded to their summaries, no part list in Preview and G-code | |
| S4 | Fillet and Chamfer open without an edge and pick edges. The tools menu in groups with pictures. History steps coloured by what they do. The sketch planes in one row. Pose's checks keep their names and answer with a mark and a word; its Undo and Redo are icons in their row | |
| S5 | Every field of a tool card is a row of `src/ui/model-cards.ts`; `src/model-fields.ts` says which field holds which number of a primitive, a gear or a part, for opening, reading and editing alike. `src/ui/dom.ts` has the small helpers all panels use | The card sheets of Split to print, Auto ribs and Stress still write their own markup, through those helpers |
| S6 | A cool light from behind, a pool of light under each part in its colour, darker corners | Motion between stages |
| S7 | One test harness for 420 files, shared helpers, the smoke list found by rule, and `e2e/` type-checked for the first time. The audit, below | |
| S8 | One way for each thing in the engine, the server and the modelling code; below | What was left on purpose is named below |

Pose's Turn stays shut on a part with no joint, as `docs/plan-rotation-gizmo.md` R6 decided; an earlier draft of section 1 said otherwise.

The counts of section 1 again, the same project on the same screen:

| Stage | Controls before | Now | Aim | Height of the left panel |
|---|---:|---:|---:|---|
| Prepare | 87 | 74 | 45 | 3036 px, now 1703 px |
| Preview | 88 | 59 | 45 | 3036 px, now 900 px: it fits |
| G-code | 76 | 47 | | 3036 px, now 900 px: it fits |
| Pose | 63 | 68 | 40 | fits |
| Model | 49 | 46 | 40 | fits |

A row counts as a control. Prepare showed 4 of its 17 parts before and shows 15 now, and Pose shows more of its tree, so those two numbers hold more of the project than they did. The aims stand for S5.

### What the 25 % looks like from here

| Area | 9.10.0 | 10.0.0 | 10.1.0 | Change |
|---|---:|---:|---:|---:|
| tools and CI | 6538 | 6635 | 6635 | +1.5 % |
| engine | 117954 | 117954 | 113871 | -3.5 % |
| tests: Rust | 101766 | 101766 | 101563 | -0.2 % |
| tests: browser | 55763 | 52896 | 52903 | -5.1 % |
| tests: TypeScript | 87081 | 82279 | 82348 | -5.4 % |
| MCP server | 31189 | 31185 | 30422 | -2.5 % |
| modelling and plate logic | 107675 | 107595 | 105861 | -1.7 % |
| interface | 66538 | 64691 | 64597 | -2.9 % |
| **total** | 574504 | 565001 | 558200 | -2.8 % |

### S5: how it was proven

127 cards (every tool, primitive, gear and part kind, with its choices) were recorded on the build before and the build after: every control with its words, limits, value and whether it shows; the same after each number was moved; what Apply sent to the modeler; and the card as History opens it again. The view's 65 readings of the ghost and its handles were compared as well. The one difference is an id on the Fuse, Cut, Common group.

### S7: what the audit found

A test runs code; that does not make it a repeat of another that runs the same code. So the audit had three steps, on the 1 177 browser tests:

1. **What each test runs**, byte by byte, by V8's own count. 472 of 1 154 recorded tests run nothing that no other test runs; for 272 one single other test runs all but 1 % of it. Those 272 were the suspects.
2. **What each suspect catches.** Fourteen faults were planted in the code each one runs (a turned condition, a number off by one, a call left out), one at a time, and each fault it caught was put to its nearest neighbours. 47 caught something their neighbours did not. 168 caught fewer than three faults, which proves nothing, so they stay. 54 were matched.
3. **Reading the 54** beside their neighbours. Nearly all check something of their own after all: a move against a tilt, another axis, a switch that must be off by default. Random faults do not find that out; reading does.

| Result | Tests | |
|---|---:|---|
| Went, every line checked by a longer neighbour | 2 | `model-placement`, `pose-loops` |
| Became one | 17 to 1 | the phone tests that each measured the canvas with one more setting open: `e2e/compact-canvas.spec.ts` visits them all. It catches 50 of the 54 faults the seventeen caught; the other four were not caught again on a quiet machine, by the old tests either |
| Unit tests | 0 | 428 of 455 files run code no other file runs; the rest check recipes, footprints, skill texts and golden files |
| Rust tests | 0 | no two of about 1 800 are over 85 % alike in their text. They were not put through the faults |

### S8: what had two ways, and has one

The audit looked for the same run of code in two places with names and numbers left out, over all of `crates/`, `mcp/` and `src/`, and each find was read before it was touched.

| Where | What is one now |
|---|---|
| Everywhere | Points, vectors, rounding and clamping: 366 small helpers in 157 files are `src/vec.ts` and `src/values.ts` |
| Modelling | One box tree and one closest point of a triangle (`src/modeling/box-tree.ts`) for ribs, frames, selectors and picks; one solver frame for loops and planted points; the evaluation of NURBS curves; the train sums of a run in time with and without a loop |
| A part's own fields | `src/part-marks.ts`: what a part says of itself is listed once, and duplicate, split, undo, the project file and the server all copy by that list |
| Recipes | Building a list of steps one by one, as one, or queued (`src/modeling/run-steps.ts`) is the same code in the app and the server; a plugin's fresh run and its rebuild are one run (`src/recipe/run-once.ts`); one reader and writer of the plugin file |
| Engine, modeler | Each feature as a solid of its own or on a part was two builders and is one; the refusals of the mechanical parts are one list; fields, outlines and errors cross to C++ one way |
| Engine, simulation | The buckling and the frequency planners share `modal.rs` |
| Engine, slicer | One print tower for every calibration, one place where G-code moves are written, one reader of a G-code file's numbers |
| Pictures | One printer drawing for Prepare and Preview, one scene for painted volumes, one PNG writer |

**Left as it is, on purpose:** the lists of session methods and of operation fields, which are long but say each thing once; the second contact search, which is there for its speed; `crates/lime-recipe`, which lust compiles too; the panels of the interface, which S5 went through.

**What a user can notice:** Undo over MCP gives back a part's open-sheet mark, pivot, parent link and joint limits, which it used to lose. A recipe that fails in the app says the same code the server says. A calibration request that is not valid names the line, and an unknown one is refused with 400.

**Found on 10.0.0 by the owner, with a clock of 217 parts:** Prepare wrote a sentence for every overlapping pair, so the assembled clock gave 21 321 of them. It is one line now, however many there are ("207 parts overlap", "Base overlaps 4 parts"), beside Arrange; the rings in the list and the boxes in the view say which, and the selected part names a few. Laid out, the clock is over 5 m long, and the view framed it from beyond what its camera could see and went black. The camera now sees as far as it stands back, in every view (`src/orbit-glide.ts`). Sliced for the belt, its paths reached Preview after 40 seconds, with nothing on screen to say so: every part had a chunk for every 32 layers, 76 590 of them, and handing over their 617 505 buffers took 32 of those seconds. The 75 000 empty ones share their arrays now and are not drawn, and the paths are there at once. Pose listed its 34 couplings as a sentence each, with a Remove button; couplings and gears fold under a count and take one line each, the sentence in the tip.

**How it was proven:** the released engine and the new one were put side by side.

- **Slices.** The samples under every golden setting (54) and 1 560 slices with random settings, turned parts, the belt and Klipper: every G-code file is the same, byte for byte. So are 132 calibration prints.
- **The modeler and the simulation.** The kernel suites' 9 866 requests were recorded and played to both engines, with 408 more from the stress, buckling, frequency and rib suites. The replies differ only where the released engine also differs from itself: dates, timings, the order in a file, and the last digits of a sum.
- **Modelling and server code.** 286 351 calls of 1 676 functions with the same input on both sides: no answer differs, once dates, timings and temporary folders are left out. 57 600 evaluations of NURBS curves and 402 457 damaged G-code files read the same.
- **The tests.** Two new ones: the box tree against looking at every triangle, and undo over MCP giving back all a part says of itself, which fails on 10.0.0.

### What became of the 25 %

It was not reached, and the reason is measured rather than guessed: there is very little that repeats. S0 to S7 took 1.7 % away and S8, which merged every repeat it found worth merging, 1.2 % more. A larger cut would have to come from tests that do catch something, or from features.
