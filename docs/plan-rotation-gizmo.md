# Plan: one rotation gizmo

Status: approved by the owner on 2026-12-15, with the recommended pick for all seven decisions in section 8. Built in the seven steps of section 10: R0 #1077, R1 #1078, R2 #1079, R3 #1080, R4 #1081, R5 #1082, and R6, the PR that records this line. Section 1 is the app before them, at `5f5bafc8`; each finding in section 1.5 is answered by the step section 10 names for it.

The owner sees every place that turns a part draw its own gizmo, name it its own way and behave its own way. The newest one, Pose's rings (`67b110a7`, "Give Pose rings depth, local axis grips, a target caption and edge-on dragging"), is the promising direction, but it does not yet agree with the rest.

The owner's principles for this work:

- The person knows what a control will do **before** touching it. Nobody has to try and see.
- Prose in the window does not help. Visual hints, consistent and predictable elements, and fast response do. Messages that pester go.
- Prose belongs in MCP replies, where the LLM needs it.

This plan audits every rotation control on `main` at `5f5bafc8` (8.2.0). It compares them, starting from Pose's rings. It sets out what must be the same everywhere and what may differ, then maps each use to one shared gizmo. It ends with the decisions, the six questions from `CLAUDE.md` and a migration order.

The screenshots are in `docs/screenshots/rotation-gizmo/`. They come from a throwaway Playwright probe (headless Chromium, dark theme, 1440×1000, mocked engine) that is not committed.

## 1. What there is today

### 1.1 Every rotation control

| # | Control | Stage | How it is reached | What it turns |
|---|---|---|---|---|
| P1 | Rotate rings | Prepare | rail Rotate, key R | the part's print layout |
| P2 | The default widget: rings and move arrows together | Prepare | the default tool, with no tool chosen | the same |
| P3 | Ctrl+right-drag | Prepare | on any part, no tool | the same |
| P4 | Rx, Ry, Rz fields, their scrub labels, the 90° buttons, the 1° nudge row, scrolling on a ring, Lay flat (F), Orient | Prepare | the Objects card and the rail | the same |
| O1 | Turn, ball joint: three rings | Pose | rail Turn, key R | a joint, in design space |
| O2 | Turn, hinge: one ring | Pose | rail Turn, key R | a joint, in design space |
| O3 | Move's right-drag, and its Turn X, Y, Z fields | Pose | rail Move, key M | a part, in design space |
| O4 | The joint fields: Angle °, Minimum °, Maximum °, Cone °; Rest, Make rest, Until contact, Spin | Pose | the joint panel | a joint |
| M1 | Workplane rings | Model | rail W.plane, Shift+U | the typing frame |
| M2 | Set origin rings | Model | rail Origin | the part's own frame |
| M3 | Boolean primitive rings | Model | rail Boolean, G | the tool body |
| M4 | Split tilt rings (Tilt A, Tilt B), and the same on Split to print | Model | rail Split, D; the Split to print card | the cut plane |
| M5 | Revolve ring | Model sketch | V in a sketch | the revolve angle |
| V1 | Section aim rings | Preview | rail Section, key C | the clip plane, a view setting |

The audit also found some code that no person can reach. Model's Place tool moved to Pose's Move in `f5fe8a99`, but its handles, its Part frame and Model frame switch, its Settle switch and its Ctrl+right-drag are still in Model's code (`src/model-drag.ts:501`, `src/app/model/markup.ts:175,480`, `src/ui/model-chrome.ts:810`).

Angle knobs that are not a body turning are out of scope. These are Pattern's total angle, Array, Ribs and Text angles, Draft, Chamfer and gear phase.

### 1.2 What they look like

![Prepare: the parked default widget, Rotate's rings on the part, a drag with its corner readout, and a Ctrl+right-drag](screenshots/rotation-gizmo/prepare.png)

![Pose Turn: the ball's three local rings, hover on Z, the hinge's H ring, and a hinge drag](screenshots/rotation-gizmo/pose.png)

![Pose Move: a right-drag turns the part with nothing drawn; the fields and the hint](screenshots/rotation-gizmo/pose-move.png)

![Model: Workplane, Set origin, Boolean and Split, each with docked or ghost-seated rings](screenshots/rotation-gizmo/model.png)

![Preview Section: rings parked left, and a drag with its corner readout](screenshots/rotation-gizmo/preview.png)

![Every set of rotation fields, side by side](screenshots/rotation-gizmo/fields.png)

![The corner axis triad in Prepare, Pose and Model](screenshots/rotation-gizmo/triads.png)

### 1.3 Comparison: look and labels

| # | Rings and axes | Colour at rest, then on hover | Grip | Size | Where it sits | Angle while dragging |
|---|---|---|---|---|---|---|
| **O1 Pose ball** (the start) | 3 thin lit tubes (`0.018`), part-local X, Y, Z. The near arc is solid; the far arc is at 38 %. | Axis colours. On hover the ring keeps its colour, brightened, and the other rings drop to 32 %. | A 26 px round badge with X, Y or Z on the near arc, away from crossings. Chevrons show the drag direction on hover, and a dashed axis guide runs through the pivot. | Clamped to 96–230 px | on the joint pivot | **none.** A caption reads "Local Z · Rotate *part* relative to *parent* · Shift snaps 5°" |
| O2 Pose hinge | 1 ring about the joint axis | coral `--pose` | badge H | world size, **not clamped** (`resize()` returns unless there are 3 rings) | joint pivot | none; caption "Hinge · …" |
| O3 Pose Move right-drag | **nothing drawn** | — | — | — | — | none; the Turn fields change |
| P1 Prepare Rotate | 3 thick tubes (`0.046`) about print X, Y, Z, thin white axis lines, and large 3D letters X, Y, Z at 1.32 × the radius | axis colours, then **white** | none. The letters float off the rings and read as labels for the move arrows. | half-diagonal × 1.08, up to **46 % of the canvas height** | on the pivot: the bounds centre or the custom pivot | a corner chip, bottom left: "Z +36°" (the drag's total), plus "Contact 400 mm²" |
| P2 Prepare default | the same rings and 3 move arrows | axis, then white | none | 88 px, or 56 px when narrow | **parked at the left edge**, away from the part | the same corner chip |
| P3 Prepare Ctrl+right-drag | nothing lights; the parked widget stays as it was | — | — | — | — | the corner chip |
| M1–M3 Model | 3 tubes (`0.03`) with move arrows. The rings are an Euler gimbal: each ring is one field. | axis, then **white** | none. The matching field gets an outline and a letter badge. | about 64 px, fixed; 28–96 px on a Boolean ghost | **docked at the canvas's right edge**; on the tool's ghost for Boolean | a label "Turn U -17.5°" over a lit arc. The arc is centred on the **solid's** centre, even when the Boolean tool turns elsewhere. |
| M4 Model Split | 2 rings, Tilt A and B, about the plane's in-plane axes | nearest axis colour (the accent when skewed), then white | none | about 64 px | docked | "Tilt B 0°" |
| M5 Revolve | 1 ring, accent | — | none: a drag **anywhere** sets the angle | — | region centroid | HUD field Angle |
| V1 Preview Section | 3 tubes (`0.046`) about print X, Y, Z, **no depth cue**, no letters | axis, then white | none | 88 px | **parked at the left edge** | corner chip "Y +42°" |

### 1.4 Comparison: behaviour

| # | Frame | Pivot | Snap | Typed number | Undo | Esc mid-drag | Prose it shows |
|---|---|---|---|---|---|---|---|
| **O1 Pose ball** | the part's own axes | joint pivot | **Shift, 5°**, of the drag's total | none (Cone ° is a limit) | one step per drag | not found | the caption; the tip "Drag a joint ring. Hold Shift to snap to 5 degrees." The cone clamps silently. |
| O2 Pose hinge | the joint axis | joint pivot | Shift, 5° | Angle °, absolute | one step per drag | not found | the caption. Minimum and Maximum clamp silently. |
| O3 Pose Move | the drag turns about a **world** axis (Z, or X, Y by key). The fields follow a **Part frame / Model frame** switch. | bounds centre | Shift, 15° | Turn X, Y, Z, absolute | one step per drag | yes, no step | the status line "Drag a part in design space. Right-drag turns it. Alt turns snap off. Shift snaps to 1 mm and 15°." |
| P1, P2 Prepare | print (bed) axes; a delta turn | bounds centre or the custom pivot | **Shift, 15°**, of the drag's total | Rx °, Ry °, Rz °: absolute Euler, Z·Y·X | one step per drag | not found | the tip "Drag a ring. Shift snaps 15°." |
| P3 Prepare grab | print axes, Z first; X, Y, Z keys pick | the same | Shift, 15° | — | one step | yes, no step | a first-time status hint: "Drag to move · Right-drag to turn · X, Y, Z pick the turn axis · Esc cancels" |
| M1–M3 Model | model space, or U, V, W in a workplane; gimbal | workplane origin, new origin, or the primitive's turn centre | **Ctrl, 15°, absolute. Shift is fine control (× 0.1).** | Turn X, Y, Z, or Turn U, V, W | Workplane: one step per gesture. Set origin and Boolean: on Apply. | not found | card notes, for example "U, V, W are X, Y, Z. Pick Bed or Face, or type a frame." |
| M4 Model Split | in-plane u, v | the plane's origin | Ctrl, 15°; ±85° rewrites the field silently | Tilt A °, Tilt B ° | on Apply | not found | "From 0.25 to 9.75 mm. The middle is 5." |
| V1 Section | print axes | part centre | Shift, 15° | none: an Axis select and Offset | **none**: it is view state | not found | the chip tip "Section: clip the preview on the arrow side of a free plane. Offset slides the plane, the rings aim it, …" |

### 1.5 What breaks the principles

1. **Four renderers.** Prepare, Model, Preview and Pose each draw their own rings. Pose Move's turn and Prepare's grab draw none.
2. **Hover erases the axis.** Prepare, Model and Preview turn the hovered ring white. The colour that says which axis it is disappears at the moment the person is about to drag. Pose keeps the colour.
3. **Two snap keys, two steps, two meanings.**
   - Shift snaps in Prepare, Pose and Preview. In Model, Shift is fine control and Ctrl snaps.
   - Ctrl is Prepare's grab.
   - The step is 5° in Pose Turn and 15° everywhere else.
   - Prepare and Pose snap the drag's total; Model snaps the absolute value.
   - The shortcut sheet says "Shift + drag: snap … a rotation to 15°" for Prepare, Model and Pose (`src/ui/commands.ts:293`). That is wrong for Model and for Pose Turn.
4. **The angle is shown in four ways, or not at all.**
   - Prepare and Preview show it in a corner chip, away from the pointer.
   - Model shows a label over an arc centred on the wrong point when the Boolean tool turns.
   - Pose Turn and Pose Move show nothing on the canvas.
5. **The frame is not shown.**
   - Prepare never says its rings are the bed's axes.
   - Pose says "Local Z" in prose.
   - Pose Move's frame switch is a panel button, and its right-drag ignores that switch.
   - Model shows the frame only in field labels (X, Y, Z or U, V, W).
6. **The pivot is not shown.** Parked and docked rings (Prepare's default, Model, Preview) sit away from the point the part turns about. Nothing on screen marks that point.
7. **The corner triad is wrong in every stage** (`src/viewport-chrome.ts:264`, `muteViewHelper`).
   - Prepare's scene is Y-up, so the triad labels the up axis **Y**. Prepare's rings, fields and the printer all call it Z.
   - In all three stages, the Y and Z shafts carry each other's colours. The shafts are coloured by their place in the helper's mesh list, not by their axis.
8. **Limits are invisible.**
   - A hinge's Minimum and Maximum and a ball's cone clamp the drag silently.
   - Split's ±85° rewrites the field silently.
9. **A dead ring.** Section's ring about the plane's own normal does nothing while the plane is square to an axis.
10. **Size.** On a small part, Prepare's on-part rings fill half the canvas. The hinge ring keeps its world size. Each stage has its own pixel size.
11. **Silent refusals.**
    - Rotate with nothing selected shows nothing.
    - Turn on a part with no joint shows nothing.
    - On the assembly root, Turn shows nothing.
    - No reason is given in any of these cases. That breaks R5 of `docs/plan-interaction-model.md`.
12. **Five words:** Rotate, Turn, Tilt, Angle, Rx. The MCP uses `rotX`, `turn`, `turnX`, `angle` and `normal`. Its schema already redirects `rotate`, `rotation` and `angle` to "Use turn" (`mcp/schema.ts:1449`).
13. **Prose.**
    - Pose has a caption.
    - Pose Move and Prepare's grab have status lines.
    - Several tips explain the snap.
    - Two of them are wrong: the cheat-sheet row in item 3, and the Turn tip, which promises a 5° snap that a slide joint never does.

## 2. The starting point: Pose's rings

What Pose's rings get right, to keep everywhere:

- **A thin, lit tube with depth.** The near arc is solid and the far arc faint, so a person reads which arc is in front. A thin tube covers little of the part, which is why the rings can sit on the part without hiding it.
- **The colour stays on hover.** The hot ring brightens, and the others mute to a third.
- **A grip with the axis letter**, on the visible near arc and away from crossings, with chevrons for the drag direction on hover.
- **An axis guide on hover.** A dashed line through the pivot shows the axis the ring turns about.
- **Edge-on dragging.** A ring seen edge-on follows the screen tangent, so it never jumps.
- **A constant-pixel hit band.** The tube stays slim at any zoom and is still easy to hit.
- **A clamp to the screen** (96–230 px).

What is not coherent yet:

- The caption is prose.
- No angle is shown while dragging.
- No snap ticks are drawn.
- Limits and cones are not drawn.
- The hinge is never clamped.
- The step is 5° where the app uses 15°.
- The frame is only stated in words.
- The hot badge hard-codes its colours (`src/pose-rings.css:225`) instead of reading the theme.

## 3. What is the same everywhere, and why

Each rule says what it is and why it has to be shared. A person who has learned one gizmo knows them all; a difference has to earn its place.

1. **One look.** Every ring is Pose's ring: the lit tube, the depth fade and the same thickness in pixels.
   - *Why:* the shape is the first thing a person recognises. Four looks make four things to learn, and the thick tubes cover the part.
2. **Colour means the axis.** X is `--axis-x` (#e85d4c), Y is `--axis-y` (#8fce6a) and Z is `--axis-z` (#6aa7ff), in the frame shown. A ring keeps its colour on hover and while dragging. Only an axis that is not X, Y or Z, a hinge's, takes the joint colour `--pose`.
   - *Why:* colour is how a person tells the rings apart before touching. Turning it white on hover takes that away at the worst moment.
   - *The same for the corner triad:* its letters, shafts and up axis must agree with the rings in every stage. Today Prepare's triad calls the up axis Y.
3. **A handle's shape means one act.**
   - A ring with a round letter grip turns.
   - An arrow moves.
   - A square knob sizes.
   - A drag only ever does what the handle under the pointer shows.
   - *Why:* the shape has to say what the drag will do. Revolve's drag-anywhere and Prepare's floating letters break this.
4. **The rings sit on the pivot.** The hub carries a pivot dot (decision D1).
   - *Why:* where the rings are is where the part turns. Docked and parked rings make the person guess the pivot.
5. **One size rule.** The ring radius is clamped to `[min(96, L), L]` px, where `L = min(230, 0.34 × the smaller canvas side)`. That is Pose's rule, applied to every ring count.
   - *Why:* a grip must be reachable and never cover the view. One clamp for all keeps every gizmo the same apparent size.
   - **Arrows and knobs keep one size too.** Their unit is `min(96, L)` px, the rings' smallest radius (`arrowUnitPx` in `src/gizmo-math.ts`). It does not follow the rings or the part. Prepare's default widget, Move and Scale use it, and so do Model's arrows that sit on rings or on a ghost (Boolean, New solid), Pose's slide arrow (the same arrow both ways from its seat, in the joint colour), and the Section arrows of Preview and Model. A ghost smaller than its handles keeps them: the arrows reach past it, and its size knobs step out along their own directions until no two grips are closer than 16 px. On a phone the readout and its chips sit over the view; where one would come within 8 px of a ghost's handle, the handles take the dock at the right, which keeps clear of them. Every arrow and knob has a 2 px outline in the stage colour, drawn behind it (`HANDLE_HALO_PX`, `src/gizmo-handle.ts`). A hot arrow keeps its axis colour, about 20 % lighter, and never turns white (rule 2). Prepare's Move and Scale sit on the part, at the default widget's seat; nothing parks at the canvas edge. The hub's frame glyph and Model's hover label step aside so they never cover an arrow. Handles and rings draw after the selection and hover outlines in Prepare and Pose (`drawOnTop`), so an outline along an edge never hides an arrow lying on it.
   - *Why:* the owner saw arrows grow with a big part and shrink to nothing on a small one, while the rings kept their width. A pale hot arrow with no outline vanished over a light part, the green one most. A widget parked at the left edge was confusing.
   - **The whole ring shows over the part.** The rings clear the depth buffer before they draw, so a part bigger than the rings cannot hide their far half. The clear turns the depth mask on first: a clear with the mask off does nothing, and Prepare's pick meshes, drawn just before, leave it off.
6. **The frame is drawn, not written.** The hub shows the frame's glyph, and the grips use the frame's letters (section 5).
   - The rings turn in the same frame as the fields beside them. Pose Move's right-drag follows its Part frame / Model frame switch.
   - *Why:* "local or world?" is the main thing a person has to know before touching. Glyphs and letters can be read at a glance; a caption has to be read word by word.
7. **One snap.** One modifier and one step (decision D2).
   - While the modifier is held, tick marks appear on the hot ring at the step, so the snap is visible before the drag.
   - The snap rounds the number the readout shows.
   - *Why:* a modifier that snaps in one stage and slows in the next is a trap. Ticks replace every "Shift snaps …" sentence.
8. **One readout.** While dragging, a small label at the grip shows the angle, signed, in the axis colour, for example "Z +30°" (decision D4). A wedge in the axis colour fills the ring from the start of the drag to now.
   - *Why:* the eyes are on the grip. A corner chip is out of sight. The wedge shows both the size and the direction of the turn.
9. **Typed numbers.** The panel field is the one place to type an exact angle.
   - Hovering a ring lights its field, and hovering a field lights its ring. Model already does this.
   - A typed value draws the wedge for a moment, so the change is seen on the part.
   - While dragging, typing digits sets the angle exactly (decision D5).
   - *Why:* a person who sees which field a ring writes knows the result before letting go.
10. **One undo rule.**
    - A drag is one step.
    - A typed commit is one step.
    - Esc during a drag puts it back and leaves no step.
    - Ctrl+Z in the stage takes back the last step.
    - *Why:* R6 of the interaction model. Esc works today only for the grab turns, so a ring drag cannot be abandoned.
11. **No message while turning.**
    - A limit is drawn (section 5).
    - A control that cannot run is shown disabled, with the reason in its tip (R5).
    - Sentences go to MCP replies.
    - *Why:* the owner's principle. Silence is no better: today's limits clamp and today's refusals hide.
12. **One word** for the act, in the label, the command, the MCP and the guide (decision D3).
    - *Why:* R7 of the interaction model.

## 4. What may differ, and why

| What | How it differs | Why |
|---|---|---|
| Which rings | A ball has 3. A hinge has 1. A plane (Split, Section) has 2, about its in-plane axes (D6). Prepare, Model and Pose Move have 3. | A ring is a freedom the thing actually has. A ring that can do nothing must not be drawn. |
| Frame | Prepare and Section: the bed's print axes. Pose ball: the part's own axes. Hinge: the joint axis. Pose Move: the switch. Model: model space, or the workplane's U, V, W. | Each stage edits a different space (`docs/plan-interaction-model.md` section 1). The glyph says which one. |
| Pivot | The bounds centre or the custom pivot (Prepare). The joint pivot (Pose Turn). The bounds centre (Pose Move). The frame origin, the new origin or the tool's turn centre (Model). The part centre (Section). | The pivot is part of what the act is. Only its marker is shared. |
| What a ring means | In Prepare, Pose and Preview, a ring is a fixed axis and the drag turns about it. In Model, a ring is one Euler field (a gimbal), so it tilts with the other angles (D7). | Model's numbers *are* the op; it stores "Turn X, then Y, then Z". There, a ring must change exactly one field. Elsewhere the part is what matters and the numbers are read back from it. |
| What the readout counts | The drag's total for fixed rings ("+30°"). The absolute value where one exists: the hinge angle ("H 25°"), Model's field and Split's tilt. | The readout shows the number that the snap rounds and the field shows. |
| Limits | Only joints (Minimum, Maximum, cone) and Split tilts (±85°). | Only they have stops. |
| When the rings show | The tool's rings show while the tool is on: Prepare Rotate, Pose Turn, Model's cards, Section. So do Pose Move's, round its arrows (since 10.6.0). Prepare's Ctrl+right-drag shows them only during the gesture. | A grab is a shortcut over a part with no tool open. Its rings appear the moment it starts, so the axis and the X, Y, Z keys are seen. |
| Print helpers | Lay flat, Settle, Orient, the 90° buttons and the nudges stay in Prepare and draw no rings. A click flashes the wedge on the rings if they are visible. | They are the print layout's job and have no axis to drag. |
| Undo stack | Prepare and Pose use the plate's history. Model uses the tool's steps until Apply, then one Model step. Section has no undo. | Section aims a view, like the camera. Esc and the Axis select put it back. |

## 5. The gizmo's anatomy

One module, `src/rotation-gizmo.ts`, grown from `src/pose-rings.ts`. Every use passes the same description and gets the same drawing and the same picking:

```
{ pivot, frame: "bed" | "model" | "part" | "workplane" | "joint",
  rings: [{ axis, letter, color, limits?, field? }], snapDeg, readout: "delta" | "absolute",
  cone? }
```

What it draws, layer by layer:

| Layer | At rest | On hover | While dragging |
|---|---|---|---|
| **Hub** | a pivot dot with a white rim, and the frame glyph beside it | — | — |
| **Rings** | lit tubes in their axis colours; the near arc solid, the far arc at 38 % | the hot ring brightens; the others drop to a third | the dragged ring stays hot |
| **Grips** | a 26 px round badge per ring, with the ring's letter, on the near arc | chevrons along the drag direction; the field lights | the badge rides the pointer's angle |
| **Axis guide** | — | a dashed line through the pivot along the ring's axis | stays |
| **Snap ticks** | — | while the snap key is held: ticks every step, longer every 90° | ticks light as the wedge passes them |
| **Limits** | — | the allowed arc bright, the stopped arc hatched, a bar at each stop (hinge). A faint cone (ball). | at a stop the wedge halts, and the bar and the wedge's edge turn amber |
| **Wedge** | — | — | a sector in the axis colour at 25 % from the drag's start to now |
| **Readout** | — | — | a mono label beside the grip, in the axis colour: "Z +30°", "H 25°" |
| **After release** | — | — | the wedge fades over 300 ms and the readout goes |

**The frame glyphs**, drawn small at the hub so the frame is known before a drag:

| Frame | Glyph | Grip letters | Used by |
|---|---|---|---|
| bed (print layout) | a bed plate | X Y Z | Prepare, Section |
| model space | a cube on a grid | X Y Z | Pose Move (Model frame), Model's global frame, Workplane itself (it turns the plane in model space) |
| the part's own | a cube with its own small triad | X Y Z | Pose ball, Pose Move (Part frame), Set origin |
| workplane | a square with W up | U V W | Boolean and Split in a workplane |
| joint | a hinge pin | H | Pose hinge |

A grip's letter is always the letter its field uses. Split's grips read A and B until its fields are renamed, so the ring and the field always say the same thing.

**Fast response.**
- The readout and the wedge update in the same frame as the pointer, with nothing debounced.
- Hover lights the ring on the next frame.
- Picking uses the projected path in screen pixels, as Pose already does. It needs no ray cast through the scene.

## 6. Each use on the shared gizmo

| Use | Rings | Letters | Frame glyph | Pivot | Readout | Limits | Field that lights | Undo |
|---|---|---|---|---|---|---|---|---|
| Prepare Rotate, and the default widget (with arrows) | 3, fixed | X Y Z | bed | bounds centre or custom pivot | delta | — | Rx Ry Rz (all that change) | one step per drag |
| Prepare Ctrl+right-drag | 3, during the gesture; the keyed axis hot | X Y Z | bed | same | delta | — | same | one step per gesture |
| Pose Turn, ball | 3, the part's own axes | X Y Z | part | joint pivot | delta | cone | Cone ° | one step per drag |
| Pose Turn, hinge | 1 | H | joint | joint pivot | absolute angle | Minimum, Maximum | Angle ° | one step per drag |
| Pose Move, a ring or a right-drag | 3, while Move is on, in the switch's frame | X Y Z | model or part | bounds centre | delta | — | Turn X Y Z | one step per gesture |
| Model Workplane, Set origin | 3, gimbal | X Y Z | model (or part for Set origin) | frame origin or new origin | absolute | — | Turn X Y Z | Workplane: a step per gesture; Set origin: on Apply |
| Model Boolean primitive | 3, gimbal, on the tool | X Y Z or U V W | model or workplane | the tool's turn centre | absolute | — | Turn X Y Z or U V W | on Apply |
| Model Split, Split to print | 2, in-plane | A B | model or workplane | the plane's origin | absolute | ±85° | Tilt A, Tilt B | on Apply, or the card's steps |
| Model Revolve | 1, edge-on, so the drag follows the tangent | the angle's own | joint (the axis line) | the axis | absolute | 0–360 | Angle | the sketch's step |
| Preview Section | 2, in-plane (D6) | the plane's in-plane letters | bed | part centre | delta | — | Axis (shows Custom) | none; Esc puts it back |

## 7. Prose to remove, and what replaces it

| Prose today | Where | Replaced by |
|---|---|---|
| "Local Z · Rotate *part* relative to *parent* · Shift snaps 5°" | Pose caption, `src/pose-rings.ts:78`, `src/app/pose.ts:1306` | The part glyph at the hub says local. The parent's outline is drawn faint while Turn is on. Snap ticks show the snap. The sentence stays in `model_place`'s reply. |
| "Drag a joint ring. Hold Shift to snap to 5 degrees." | Turn tip, `src/ui/chrome.ts:156` | The tip is only the name and key: "Turn (R)". |
| "Drag a ring. Shift snaps 15°." | Rotate tip, `src/ui/chrome.ts:121` | "Turn (R)" (D3). |
| "Drag a part in design space. Right-drag turns it. Alt turns snap off. Shift snaps to 1 mm and 15°." | Pose status line, `src/app/pose.ts:765` | The rings appear on a right-drag. The shortcut sheet keeps the gestures. |
| "Drag to move · Right-drag to turn · X, Y, Z pick the turn axis · Esc cancels" | Prepare first-time hint, `src/app/grab-hint.ts:16` | The rings appear on Ctrl+right-drag, with the keyed axis hot. The shortcut sheet keeps it. |
| Corner chips "Z +36°", "RX +12.3°", "Y +42°" | `#gizmoReadout` `src/app/viewer.ts:1589`; `src/app/place-scrub.ts:141`; `#sectionReadout` `src/view3d.ts:859` | The readout at the grip. A field scrub lights its ring and wedge. |
| "Contact 400 mm²" | `src/app/bed-rest.ts:59` | The number sits under the readout, beside the teal contact patch it measures. |
| "Turn U -17.5°" over an arc on the solid's centre | Model aspect label, `src/model-view/aspect.ts` | The readout at the grip, and the wedge on the tool's own pivot. |
| "Time and grams are estimates. Orient does not slice." | `src/app/orient-ui.ts:60` | A "≈" before each estimate. |
| "U, V, W are X, Y, Z. Pick Bed or Face, or type a frame." and the other workplane notes | `src/workplane.ts:153-160` | The U, V, W triad already drawn, and the workplane glyph. |
| "Section: clip the preview on the arrow side … the rings aim it …" | `src/app/markup.ts:144` | "Section (C)". The rings and the arrow show what each drag does. |
| "Shift + drag: Snap a move to 1 mm, a rotation to 15°", listed for Model | `src/ui/commands.ts:293` | It becomes true once D2 is built. |
| A hinge limit or cone reached: nothing | `src/pose.ts:56`, `:115-129` | The stop bar and the amber wedge edge. |
| Turn on a part with no joint, Rotate with nothing selected: nothing | — | The tool is disabled, with the reason in its tip (R5). |
| "Spinning *part* at 60 RPM. Stop restores it." | `src/app/pose.ts:282` | The transport's playing state. The sentence goes to `pose_spin`'s reply. |

Tips that name a tool and its key stay. A tip is read on demand; a caption is always on screen.

## 8. Decisions

All seven were decided on 2026-12-15, approved by the owner, each with the recommended option. The approval is a comment on PR #1076.

**D1. Where the rings sit. Decided: on the pivot, always.**
The rings are thin, as Pose's are, and the hub carries a pivot dot. Prepare's default widget, Model's dock and Section's parked rings all move onto their pivots.

*Why:* it is the only choice that shows the pivot without a second mark. Pose's thin tubes are what make it workable. The 2026-10-14 move off the solid (#289, #290) was an answer to thick rings covering the part, and Prepare's Rotate had already moved back onto the part in #606.

*Rejected:*
- Docked away from the part, with a dashed leader to a pivot dot.
- As today, per stage.

**D2. The snap. Decided: Shift snaps to 15° on every ring.**
Model swaps its two keys on every handle: Shift snaps, and Ctrl gives fine control (a tenth of the speed). Alt stays "keep off the features", as it is today. No other stage gains a fine key; an exact angle is typed.

*Why:* it is one key and one step, and it makes the shortcut sheet true. The cost falls on Model. Its move and size handles swap keys too, so that Model agrees with itself.

*Rejected:*
- Shift, but 5° on joints and 15° elsewhere.
- Keep each stage's key, and only draw the ticks.

**D3. The word. Decided: Turn.**
Prepare's Rotate tool becomes Turn and stays on R. Rx, Ry and Rz become Turn X, Turn Y and Turn Z. `object_place rotX` stays as an alias.

*Why:* the MCP has already standardised on `turn` and redirects `rotate` to it, and most of the window already says Turn. A joint's Angle stays Angle, because it names the joint's state rather than the act.

*Rejected:*
- Rotate, which would change Pose's Turn, the fields in Model and Pose Move, and the MCP's `turn`.

**D4. Where the angle is shown. Decided: at the grip, moving with it.**

*Why:* the eyes are on the grip, and the owner asked for fast response.

*Rejected:*
- One fixed corner chip, as Prepare and Preview have today.
- Both.

**D5. Typing during a drag. Decided: yes, as a late milestone.**
Digits typed while a ring is held set its angle exactly. Enter keeps the angle and Esc puts the drag back.

*Why:* Blender, Fusion and Onshape do this, and it saves a trip to the panel.

*Rejected:*
- No, so the fields are the only place to type.

**D6. Section's rings. Decided: two, about the plane's own in-plane axes, as Split has.**

*Why:* today the ring about the normal does nothing on a square plane, and a ring that does nothing is a "try and see".

*Rejected:*
- Three, about print X, Y and Z, as today.

**D7. What a ring means. Decided: it depends on the use, as today.**
A ring is a fixed axis in Prepare, Pose and Preview, and one Euler field in Model.

*Why:* Model's turn is stored as numbers that a person edits again later, so a Model ring must change exactly one of them. In Prepare and Pose the part is what is being placed. The frame glyph and the lit field make the difference visible.

*Rejected:*
- A fixed axis everywhere.
- A field everywhere.

## 9. The six questions

1. **Which stage's job is it?** App level: the gizmo is a part of the window that every stage draws. Each use stays in its own stage's job. Prepare turns the print layout, Pose turns design space, Model turns a frame or a tool body, and Preview aims a view.
2. **Where is its one home?** There is no new home. Each use keeps its rail tool: Prepare's Rotate (Turn after D3), Pose's Turn and Move, Model's Workplane, Origin, Boolean and Split, and Preview's Section. The gizmo is never a home of its own.
3. **What is its command?** There is no new command. `tool-rotate` and `pose-turn` keep R, and their labels follow D3. While a drag is held:
   - X, Y or Z picks the axis (as the grabs do today, now for rings too);
   - Esc puts the drag back;
   - Shift snaps;
   - digits type the angle (D5).

   The shortcut sheet lists these once, for every stage.
4. **When can it not run?** The tool is shown disabled with the reason in its tip, never silently empty:
   - nothing selected: "Select a part.";
   - Pose Turn on a part without a joint: "Give it a joint: Joint (J).";
   - Pose Turn on a part fixed on one that has a joint, as a crank on its shaft: "Crank is fixed on Shaft: push it with Move (M), or pick Shaft.";
   - the fixed root of an assembly: "The root is fixed. Turn it with Move (M).";
   - Model's Set origin on an assembly member: today's reason.
5. **What is its word?** **Turn** (D3), in the tool labels, the fields, the commands, the MCP (`turn`, `turnX`) and the guide.
6. **How is it undone?** A drag or a typed commit is one step. Ctrl+Z in the stage takes it back:
   - Prepare and Pose: the plate's history;
   - Model: the tool's steps, then the Apply step;
   - Esc during a drag leaves no step;
   - Section is view state, so it has no undo; Esc and the Axis select put it back.

## 10. Migration order

Each step is its own PR into `main`. Each has:

- its e2e specs in `test:smoke`, passing with `--repeat-each=3`;
- screenshots in the dark 1440×1000 view;
- the README, `docs/animation-performance.md`, the MCP guide and the `/lime-slice` skill updated where they name what changed.

| Step | What | Why in this order |
|---|---|---|
| **R0. Fixes** | The corner triad shows Z up in Prepare, and every shaft has its own label's colour. The hinge ring is screen-clamped. The Turn tip stops promising a slide snap. | These are small, independent bugs that a person sees today. |
| **R1. The shared gizmo, in Pose** | `src/rotation-gizmo.ts` from `pose-rings.ts`. It adds the hub with the pivot dot and the frame glyph, the readout at the grip, the wedge, snap ticks, the limit arcs and the cone, Esc to cancel, and digits during a drag (D5). Pose Turn uses it, and the caption goes. A new `e2e/rotation-gizmo.spec.ts` checks, for each use, the letters, the colours by pixel, the readout format, a 15° snap, Esc and one undo. Later steps add rows to it. | It starts where the owner already likes the gizmo, so the result can be judged on a known control. |
| **R2. Grabs show their rings** | Pose Move's right-drag and Prepare's Ctrl+right-drag draw the shared rings during the gesture. Pose Move's rings follow its frame switch. The grab hint and the Move status line go. | Today these turn a part with nothing drawn at all: the worst "try and see". |
| **R3. Prepare** | Rotate's rings and the default widget use the shared gizmo on the pivot (D1). The 3D letters and the corner chips go (D4). "Contact" sits under the readout. Labels change to Turn (D3). | This is the most-used rotation in the app. |
| **R4. Model** | Workplane, Set origin, Boolean, Split and Split to print use the shared gizmo on their pivots, as gimbals (D7). The modifiers follow D2 across all of Model's handles. The aspect label becomes the readout at the grip, on the true pivot. Revolve's ring becomes an edge-on ring. The unreachable Place code goes. | It is the largest change of keys, so it comes after the look is proven. |
| **R5. Preview** | Section uses the shared gizmo with two in-plane rings (D6) and the readout at the grip. | It is a view setting with the fewest users. |
| **R6. Words and prose** | The rest of section 7: tips, the shortcut sheet, the Orient note and the Spin sentence. The MCP guide says "Turn" for Prepare's tool. The `object_place rotX` alias is documented. | It sweeps up once the behaviour is settled. Single words ride along with R1–R5 where they touch them. |

R0 can land at once. R1 comes before R2 to R5, and R2 to R5 can go in parallel once R1 is merged. R6 comes last.

## 11. Not in this plan

- The camera: orbit, the view buttons and the view cube's clicks. Only the triad's labels and colours are fixed here (R0).
- Angle knobs that do not turn a body: Pattern, Array, Ribs, Text, Draft, Chamfer and gear phase. They may adopt the readout later.
- Pose Move's "Settle on the bed". The bed is Prepare's (R1 of the interaction model). It is a separate question.
- What Orient scores, and what Settle does.
