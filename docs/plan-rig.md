# Plan: rig goals and the Animate view

Status: plan, for review. Written 2026-11-29 against `main` at `57cf1b3f` (v7.7.1, `package.json:4`). Docs only: this PR adds this file and changes nothing else.

`docs/plan-plant-move.md` is the planted drag in Pose. `docs/plan-pose-animation.md` is the script, the sampler and the panel. This plan is the rig those two leave open: several goals in one frame, a foot held for a span of time, a body that can move as one pose, and a view of the keys.

P2 (`claude/plant-p2`, pull request #932) and P3 (`claude/plant-p3`, pull request #931) are open drafts. Either may change `src/pose-plant.ts`. Every line cited here was read on `main` at `57cf1b3f`, the merge of #929. An implementation that starts after those land re-reads `src/pose-plant.ts` and keeps the tolerances below.

## 1. Goal

A person, and an animation script, can:

1. Key a joint in a frame and have that frame's reaches leave it where the key put it. A reach can name the part its chain stops at.
2. Solve one frame's reaches, plants and real loops together, and read each goal's leftover in the key summary.
3. Hold a foot for a span of the animation, the point and the sole, on the world or on a surface point, and read the slip in millimetres.
4. Put one joint of several degrees on any member, including the root, and key that pose as one value.
5. Read a member's pivot, axis and parent frame, a part's world point and world frame at a pose, and a named mark on a part.
6. Open a timeline from the Pose rail and scrub joint keys, plant spans and the leftover at the playhead.

Done, on the fixtures in section 5, means the tolerances the solvers already use:

- a plant and a real closure stay within 1e-4 mm (`CLOSE_MM`, `src/pose-plant.ts:19`, the same bar as `src/pose-loops.ts:11`);
- a reach is within 0.05 mm when the target can be met (`REACHED_MM`, `src/pose-plant.ts:21`, `src/pose.ts:259`);
- a frame that cannot meet a hard goal stays at the last pose whose hard goals were within 0.01 mm (`FAIL_MM`, `src/pose-plant.ts:20`) and the summary names the goal;
- a reach with one target, no plant and no keyed joint above it is the reach that exists today.

### What 7.7.1 did with a standing figure

These are the owner's measurements on 7.7.1, restated here. The numbers are those measurements.

A reach on one lower leg, the body hung from Ground on joints, put the foot within 0.0008 mm. It also pitched the torso 4.7° and moved the body about 4 mm along and about 4 mm up. The chain climbs until it meets the first fixed part.

Four reaches in one animation frame, with the body's joints keyed in that same frame, fought. The probe stopped 2.1 mm short of its target and all four feet went into the ground. On this main the sampler is why: it solves each reach with `solvePose`, one after another, and then solves the loops (`src/pose-anim.ts:437-486`).

A pin from a foot to Ground is refused, because Ground is that foot's parent. A pin holds a point, so a sole could still tilt. A loop cannot turn on for one span and off for the next.

What held the figure was a chain of helper parts: Ground, then a Dolly that slides on X, a Lift that slides on Z, and a Torso on a pitch hinge. Each leg was a 2-link inverse kinematic written in the script, and the angles that came out were the keys.

### Non-goals

- A gait helper, animation layers, and contact-aware collision checks. Each is later, and each is out of the milestones below. The mesh crossing warning stays the one the sampler already writes (`src/pose-anim.ts:518`, the check described at `src/pose-anim.ts:523-529`).
- The slicer, the G-code and the slice cache. A pose frame does not make a slice stale.
- Plants in the Pose view. They stay view state for the life of the Reach tool (`docs/plan-plant-move.md:199`). This plan does not save them. Section 7, D4, is the animation-script exception.
- `motion_run` gaining a planar joint, a free joint or a plant window. It refuses, with a sentence (D9).

## 2. Current state

From `main` at `57cf1b3f`.

### A reach climbs to the first fixed part

`poseChain` (`src/pose.ts:135-148`) walks from the grabbed member toward the root and stops before the first member that has no joint, and before the root. The comment calls that stop the fixed anchor. `solvePose` turns every joint in that set (`src/pose.ts:194-197`, `src/pose.ts:205-248`). A slide steps along its axis, a hinge takes the angle in the plane square to its axis, a ball takes the shortest arc (`src/pose.ts:214-241`). The root is not in the set, so a hinged root is not turned by a reach. A slide on the root is refused (`src/pose.ts:66`). A ball on the root is refused (`src/pose.ts:109`). A root that is not a hinge has no movable joint (`src/pose-anim.ts:72-73`), and a reach on a root is refused with "A root turns on the plate; it has no chain to reach with." (`src/pose-anim.ts:77`).

Nothing in that walk knows that a joint was keyed. The guide states the climb as the rule: "Consecutive joints turn toward the target; the first fixed parent is the anchor." (`mcp/guides.ts:419`). The animation guide lists `Aim::Reach` and the key summary, and it does not mention a stop (`mcp/guides.ts:405`).

### One frame solves each reach, then the loops

`sampleAnimation` (`src/pose-anim.ts:238`) walks the frame times. For each time it applies every angle, travel and ball track (`src/pose-anim.ts:412-436`), collects the reaches, and calls `solvePose` on each of them in turn (`src/pose-anim.ts:437-451`). A joint the key just wrote is still in `poseChain`, so the reach turns it again. After the reaches, if the assembly has closures, `solveLoops` runs with every tracked joint and every reach chain marked driven (`src/pose-anim.ts:453-461`). A step too long to close is walked only when that frame has no reach (`src/pose-anim.ts:464`). A reach is solved as it stands.

The key summary is one record per key: `reached`, `distanceMm`, `clamped` (`src/pose-anim.ts:34`). `reached` is the AND of every reach of that key within 0.05 mm, and `distanceMm` is the worst of them (`src/pose-anim.ts:488-495`). `clamped` names hinges and slides that finished on a limit (`src/pose-anim.ts:496-503`). A plant has nowhere to go in that record. Two reaches become one flag and one distance.

`Aim::Reach` is `{at, to}` (`src/pose-anim.ts:13`, `crates/lime-recipe/src/lib.rs:7872`, `crates/lime-recipe/src/lib.rs:7883`). There is no `from`.

### A plant is one point, for one drag

`solvePlanted` (`src/pose-plant.ts:467`) is the planted drag from #929. With no plant it calls `solvePose` (`src/pose-plant.ts:477`). With plants it skips the descent. The free joints are `poseChain` of the drag, `poseChain` of each plant, and the loop joints of closures that sit on those chains (`src/pose-plant.ts:113-144`). A hinge or a slide is one unknown; a ball is three (`src/pose-plant.ts:146-150`). Plants and real closures are unweighted. The drag is multiplied by `DRAG_WEIGHT` (1e-4) so a plant gap of 0.01 mm outranks a drag miss under 100 mm (`src/pose-plant.ts:25-34`). A kept step holds every plant and every closure within 1e-4 mm (`src/pose-plant.ts:413-419`). A target that cannot be held is bisected back, and the result is the last pose within 0.01 mm (`src/pose-plant.ts:504-527`).

The damped loop itself runs while the drag is farther than 0.05 mm (`src/pose-plant.ts:398`). A drag that is already there does not iterate, even when a plant is open. A frame of several reaches has no single drag distance. The gesture's stop is the wrong stop for that frame.

A plant is a part-frame point and the world position it had when it was planted (`src/pose-plant.ts:36-43`). It is not a `Closure`, and the solve does not write `assembly.closures` (`src/pose-plant.ts:1-6`). It has no normal, no time span and no weight of its own. `docs/plan-plant-move.md:28-29` leaves plants out of animation keys on purpose: a plant was a view gesture, and a hold that must survive a frame was a loop. D2 of that plan says a plant dies with the Reach tool (`docs/plan-plant-move.md:199`).

On this main the view and `model_place` do not plant yet. That is P2 and P3, still in review.

### A pin is not a parent, and it holds a point

`closeLoop` refuses a member and its own parent: "that is a joint, not a loop" (`src/pose-loops.ts:533-539`). A foot whose parent is Ground cannot be pinned to Ground. A closure is a pin or a line between two members (`src/assembly.ts:183-188`). A pin makes two points meet. It does not hold a direction, so a sole can tilt around the point. Closures live on the assembly (`src/assembly.ts:172-176`). The sampler solves them on every frame that has any (`src/pose-anim.ts:453`). There is no field that turns a closure off for a span.

### A joint is one degree, and the root stays put

`Joint` is a hinge (one angle), a ball (a quaternion and a cone) or a slide (one travel) (`src/assembly.ts:24-31`). The Joint panel's kind list is Fixed, Hinge, Ball, Slide and Held, and a root's list is Fixed, Hinge and Held (`src/app/pose.ts:1027`). Choosing a kind builds that joint (`src/app/pose.ts:2087`). A part that is not a linked child is told "Select a linked child to place its joint." (`src/app/pose.ts:476`). Pivot and axis are in the member's own part frame (`src/assembly.ts:23`). A member's `offset` and `turn` are in its parent's part frame (`src/assembly.ts:56-59`). The root's offset and turn are unused unless the root is a hinge, in which case they hold its pose on the plate (`src/assembly.ts:69-74`).

`readJoint` returns undefined for a kind it does not know, and the member is kept without that joint (`src/assembly.ts:674-715`). An older app that opens a file with a new kind drops the joint on the way in. `PROJECT_VERSION` is 5 and a plain project is written as 4 (`src/project-envelope.ts:57-66`). A file newer than the app refuses before it is read: "This project is version N. This app opens up to version M." (`src/project-envelope.ts:499-500`). A new joint kind is not in `projectNeedsLatest` today, so a file that contained one would still be written as 4 or 5 and the joint would be dropped by a reader that does not know it.

`motion_run` builds a system of hinges and slides. A ball is refused: "turns on a ball joint: only hinges and slides are covered." (`src/dynamics.ts:232`). A root with a joint is refused: "The root turns on a hinge of its own: a run needs a fixed frame." (`src/dynamics.ts:218`). A hinge that is not parallel to the first is refused (`src/dynamics.ts:279`). A joint whose parent moves, and that no closure ties back to the frame, is refused (`src/dynamics.ts:241`).

There is no plate-object flag that keeps a part out of the slice. `glass` is drawing only: Pose draws it see-through, and the slice never reads the flag (`src/plate.ts:190-191`), so the mesh still prints. It is saved, and the project version stays (`src/project-envelope.ts:811-812`).

### The rig the script can read

`s.rig()` asks the host for `rig` (`crates/lime-recipe/src/lib.rs:1314-1319`). Both hosts answer with `animationRig` (`src/recipe/animation-run.ts:52`, `mcp/animation-run.ts:36`). That record clones the member's joint, so the pivot and the axis are in the reply (`src/pose-anim.ts:55-61`). The script keeps the name, the parent name, the joint kind, the angle, the limits, the cone and `aligned` (`crates/lime-recipe/src/lib.rs:7898-7921`). The pivot and the axis are dropped. The parent frame (`offset` and `turn`) is not sent as a pose.

A world frame is the affine `solveAssembly` already computes for every member (`src/assembly.ts:213-217`). A world point is that frame applied to a part-frame point, which the sampler does when it measures a reach (`src/pose-anim.ts:491`). Neither is a script call. `rig.angle` returns one number, a hinge angle or a slide travel (`crates/lime-recipe/src/lib.rs:7965-7970`, `src/rig-reads.ts:29-45`). The reads are `rig_contact`, `rig_clearance` and `rig_angle` (`src/rig-reads.ts:11`). Recipe API is `(1, 20)` (`crates/lime-recipe/src/lib.rs:473`).

No part stores a named mark. A script that needs the sole types the point.

### Animation in the window is a list and a slider

The Pose rail is Move, Select, Turn, Reach, Joint and Link (`src/ui/chrome.ts:152-165`). The commands are `pose-move`, `pose-select`, `pose-turn`, `pose-reach`, `pose-joint` and `pose-link`, keys M, V, R, G, J and L (`src/ui/commands.ts:226-232`). Animation is a block in the Pose panel: a plugin list, Play, Stop, Keep this frame, Save animation…, Keep in library…, and one frame slider (`src/app/pose.ts:964-1006`). Those five actions are commands (`src/ui/commands.ts:236-240`). With no plugin the block says "No animation plugins in this project or library." (`src/app/pose.ts:1007`). The animation plan left a timeline editor for later (`docs/plan-pose-animation.md:22`, `docs/plan-pose-animation.md:214`).

Pose's job already includes animations (`docs/plan-interaction-model.md:25`). The model has five stages (`docs/plan-interaction-model.md:20-28`). One job per stage (`docs/plan-interaction-model.md:36`).

The frames are produced by `sampleAnimation`. The window and the MCP server both call it, the window through the worker in `src/pose-anim-sample.ts:1-8`.

## 3. Approach

Six milestones. R1, then R2, then R3, R4 and R5. R6 follows R2; its plant bars follow R3. Each decision in section 7 is open. The text here is the recommendation those decisions name.

### R1. The chain stops

Two stops, both applied before a reach turns anything.

A joint that a frame keys is not free for that frame's reaches. The sampler already writes the key before the reaches (`src/pose-anim.ts:412-436`). The reach's chain then drops those joints. The key's value stays. A reach whose every joint was keyed has an empty chain and is refused with the sentence `solvePose` already uses: "This part has no jointed chain to reach with." (`src/pose.ts:195`).

`Reach { from: name }` stops the chain at that member. The member is the anchor and does not turn, which is the role the first unjointed ancestor has today (`src/pose.ts:142-146`). The joints between the grabbed member and `from` stay free, unless a key in that frame already took them. `from` omitted, and no key above the grab, is today's chain, up to the first fixed part. `from` that is not on that chain is a refusal, and the frame does not move: "Reach stops at a part of this chain."

The same `from` is a field on `model_place`'s `reach`, so a call can stop a chain the way a script can. The Pose drag has no keys. It gains `from` only when the call passes it. The guide sentence at `mcp/guides.ts:419` states both stops, and `mcp/guides.ts:405` states them for a key.

### R2. One solve for the frame

A frame with a single reach, no plant and no closure stays on `solvePose`, including the existing `reachSettle` when the assembly has closures (`src/pose.ts:251-256`). A frame with two or more goals calls `solvePlanted` once. The goals are that frame's reaches, the plant windows active at that time (R3), and the assembly's real closures. The free set is `plantedFreeJoints` (`src/pose-plant.ts:118-144`) minus every joint the frame keys (R1) and minus every joint `from` cut off.

Plants and closures stay unweighted hard rows. Each reach is a row at `DRAG_WEIGHT` (`src/pose-plant.ts:34`). A step is kept only when every hard row is within 1e-4 mm. The loop does not end because one reach is within 0.05 mm while another goal is still open. The condition at `src/pose-plant.ts:398` stays the condition of a one-drag gesture. The frame solve has its own: stop when every hard row is within 1e-4 mm and every reach is within 0.05 mm, or bisect back to the last pose whose hard rows were within 0.01 mm, as `solvePlanted` bisects one drag (`src/pose-plant.ts:504-527`).

The key summary lists each goal: which member, which kind (reach, plant, loop), the leftover in millimetres, and the goal's name when it was not met. `reached` remains true only when every reach of that key is within 0.05 mm. `distanceMm` remains the worst reach. A missed plant is named even when every reach was met.

### R3. A plant for a span

A plant window is a span on a member: a point in that member's frame, a normal in that member's frame, `from`, `until` and `blend`, and a target. `from` and `until` are seconds on the animation clock, the same clock as a key's `t` (`src/pose-anim.ts:14`). `blend` is seconds at each end of the span. During the blend the row's weight goes from 0 to 1. Outside the span the row is absent, so the foot is free.

The point's residual is three numbers, the same shape as a plant today (`src/pose-plant.ts:36-43`). The normal's residual is the angle between the member's normal and the target normal, in degrees, scaled so that one degree weighs what one millimetre weighs. That scale is chosen in R3 by the fixture below and recorded, the way P1 recorded `DRAG_WEIGHT`. A pin does not grow a normal (`src/assembly.ts:183-186`).

The target is `world` or `surface_at`. `world` holds the point and the normal they had when the span opened, or an explicit world point and world direction. `surface_at` names another member and a point and a normal in that member's frame, so a foot can stand on a step that itself moves. The slip reported for the window is the point's leftover at the time being sampled, in millimetres.

A window is data in the animation script. It is solved by R2. It is not pushed onto `assembly.closures`, so a loop that is saved stays on for the whole animation, and a window can be off. This is the animation-script exception to `docs/plan-plant-move.md:28-29`. Pose-view plants stay view state (`docs/plan-plant-move.md:199`).

### R4. A joint with several degrees

A planar joint stores `x` and `z` in millimetres and `pitch` in degrees, in the member's frame, plus the limits of each. It may sit on any member, including the root. One key sets the three numbers, the way a ball key sets one quaternion (`src/pose-anim.ts:80-84`). The sampler does not split it into three tracks.

A free joint is the same shape with a translation and a quaternion. The recommendation is to ship the planar joint in R4 and leave the free joint as the same kind's second form, behind the same project-version rule, so a root that must also roll and yaw does not grow a third design. D7 keeps that choice open.

`dofsOf` gains the three planar unknowns, beside the ball's three (`src/pose-plant.ts:149`). The frame solve and the loop solver turn them. `solvePose` has a branch per kind and no planar step (`src/pose.ts:214-241`). Until it grows one, a chain that contains a planar joint is refused by `solvePose` with "This chain has a planar joint: the reach is solved with the planted goals." A one-target drag with no plant, on a chain that contains a planar joint, takes the frame solve with that one reach as its only goal. The three-hinge tests keep calling `solvePose`.

A file that contains a planar joint or a free joint is written as project version 6. `PROJECT_VERSION` moves from 5 to 6 for that file only, by the same `projectNeedsLatest` split that keeps a plain project at 4 (`src/project-envelope.ts:57-66`). A reader that stops at 5 refuses the file before `readJoint` can drop the kind (`src/assembly.ts:715`, `src/project-envelope.ts:499-500`). A file with no such joint is written as it is written today.

`motion_run` refuses a planar joint and a free joint. The sentence matches the ball's: "<name> moves on a planar joint: only hinges and slides are covered." A planar root uses that sentence. The existing root sentence stays for a hinged root (`src/dynamics.ts:218`).

The other design is a locator: a part, parented like the Dolly, the Lift and the Torso, with today's slide and hinge. It needs no new kind and no version bump, and R1 stops a reach at it when the script keys it or passes `from`. It prints, because no flag keeps a mesh out of the slice (`src/plate.ts:190-191`). It is three joints to key. The recommendation is the planar joint. The locator stays a part a person can build today, and this plan does not add a non-printing flag for it.

### R5. What the script can read

Three reads, host calls beside `rig_angle`, not new MCP tools. Recipe API 1.35 (renumbered 2026-12-01: the spring ships first and takes 1.21; renumbered again 2026-12-06: bearing recipes take 1.22; again 2026-12-10: part colour takes 1.23, the one placement rule 1.24, set origin 1.25 and provenance 1.26; renumbered again 2026-12-11: s.footprint() takes 1.27; renumbered again 2026-12-11: the KiCad geometry layer takes 1.28; renumbered again 2026-12-25: a part's material takes 1.29, a fit between two parts 1.30, parts that come in one by one 1.31 and colours that fade 1.32, see D11). A script that does not call them sends the calls a 1.33 script sends. The budgets in `mcp/schema.test.ts` are untouched, because no tool is added to `tools/list`.

- A member's pivot and axis, in that member's frame, and its pose in its parent's frame (`offset` and `turn`, `src/assembly.ts:56-59`). The host reply already carries the joint (`src/pose-anim.ts:60`). The script starts keeping the pivot and the axis, and the parent pose is added beside the parent name.
- A part's world point and world frame at a pose. The pose is the one `rig_angle` already takes, resolved as a key at time 0 (`src/rig-reads.ts:17-25`). The frame is the affine `solveAssembly` returns (`src/assembly.ts:216-217`). The point is that frame applied to a part-frame point (`src/pose-anim.ts:491`).
- Named marks. Stored on the plate object as an optional `marks` list, each `{name, at, normal?}` in the part's own frame, omitted when empty. The version stays, as it stays for `glass` (`src/project-envelope.ts:811-812`). An older app drops the key on its next save. The rig read returns a member's marks by name. A mark is the part's, so a new parent keeps it. It is not a joint and not a plant.

### R6. Animate, on the Pose rail

A rail tool in Pose. It opens a timeline along the bottom of the Pose view. The timeline has a scrubber, one row of keys for each joint, a bar for each plant window, and the leftover of each goal at the playhead, from R2's summary. Play, Stop, Keep this frame, Save animation… and Keep in library… stay the commands they are. Their buttons move onto the timeline, and the panel block opens the tool instead of holding a second copy.

A sixth stage would put animations in two places. Pose already owns them (`docs/plan-interaction-model.md:25`), and one stage has one job (`docs/plan-interaction-model.md:36`). The timeline is a view of Pose, the way the Joint panel is a view of the Joint tool.

The scrubber and the key rows can land with R2. The bars land with R3. R6 does not sample by a second path: the playhead shows the frame `sampleAnimation` already produced.

### Per-frame budget

The bar is the one P1 locks: the median, sample index 50 of 100 solves after 20 warm-up solves, under 1 ms (`src/pose-plant.test.ts:312-329`). R2's test uses that protocol on four plants and a body key. This plan measured that shape with `solvePlanted` as it is on this main. The throwaway script is not in the PR.

The keyed-body fixture: a fixed ground, a body child with no joint (the keyed pose is the member's offset, and `poseChain` stops before a member with no joint, `src/pose.ts:144`), four legs of three hinges, 10 mm links, axis +Z, limits ±170, start angles 20, −40 and 30, hips at x = −30, −10, 10 and 30. Four ankle plants at `[10, 0, 0]` in the ankle frame. The drag is knee A's point `[10, 0, 0]`, to the knee world point of a second pose of leg A that keeps ankle A's world point. Twelve free joints, four plants. The untimed call reported `reached=true`, `distance=0.025578`, `plantGap=0.000004140761848073319`.

The body-free fixture, same command: ground, a sway slide on X, a lift slide on Y, a hip hinge, four legs of two hinges, feet at (±18, −16) and (±6, −16), the hip dragged to the pose at sway 4 mm. Eleven free joints, four plants. The untimed call reported `reached=true`, `distance=0.003743`, `plantGap=4.373566831371354e-7`. The body joints were free, which is the solve R1 removes.

```
node --experimental-strip-types --no-warnings /tmp/rig-frame-budget.ts
keyed-body timing median 0.868 ms (100 solves; min 0.720, max 1.801)
body-free timing median 0.618 ms (100 solves; min 0.469, max 2.141)
machine: Intel(R) Xeon(R) Processor
```

Node v22.23.4, 4 cores. The median is sample index 50. P1 fails on that median, not on the max (`src/pose-plant.test.ts:324-329`). Both medians are under 1 ms. R2 locks the keyed-body fixture at that same 1 ms median. A run whose median is over 1 ms does not raise the bar. The implementing PR prints the command and the machine again, because this number is this machine's.

`solvePlanted` has no argument that removes a keyed joint. The keyed-body fixture makes the body a member with no joint, which is what "not free" means to `poseChain`. It is a measurement of today's solver on that shape, not a measurement of the frame solve R2 will write.

## 4. Where it goes

The checklist is `CLAUDE.md` and `docs/plan-interaction-model.md:159-166`.

### The chain stop

| Question | Answer |
|---|---|
| 1. Stage | Pose. It chooses which joints a reach turns in design space. |
| 2. Home | Reach. The aim in the script, and `model_place`'s `reach`. The rail does not gain a button. |
| 3. Command | None new. `pose-reach` stays, key G (`src/ui/commands.ts:229`). The field is `from`. |
| 4. When it cannot run | `from` names a part that is not on the chain: the call and the key are refused with "Reach stops at a part of this chain." and nothing moves. A reach whose chain the keys have used up is refused with "This part has no jointed chain to reach with." (`src/pose.ts:195`). The Reach tool stays on screen. |
| 5. Word | **Reach.** `from` is the field, in the aim, the call and the guide. |
| 6. Undo | A `model_place` reach is one Ctrl+Z, as a reach is now. A key is an edit of the script. Playing a frame writes no history step. |

### The key summary

| Question | Answer |
|---|---|
| 1. Stage | Pose, and the animation script. It reports a frame. It changes no pose until Keep this frame, which is already one undo (`src/ui/commands.ts:238`). |
| 2. Home | The key summary the guide already tells the script to read (`mcp/guides.ts:405`), and the leftover at the Animate playhead (R6). |
| 3. Command | None. The animate reply already carries `keys` (`src/recipe/animation-run.ts:75`, `mcp/animation-run.ts:69`). |
| 4. When it cannot run | A key the sampler refuses never produces a summary. The issue is the refusal the sampler already returns (`src/pose-anim.ts:308`). |
| 5. Word | The fields stay `reached` and `distanceMm`. The new list is `goals`. The guide uses those words. |
| 6. Undo | A summary is not a history step. |

### A plant window

| Question | Answer |
|---|---|
| 1. Stage | Pose. It is an animation of design space. It is not the print layout. |
| 2. Home | The animation script, and the bar on the Animate timeline. The Pose Reach tool does not gain a saved plant. A bar is edited in Animate; any other control opens Animate with that bar selected. |
| 3. Command | None new for the script field. The word in the script is `plant`, the field P1 already uses. Dragging a bar is a gesture of Animate, the way a plant click is a gesture of Reach (`docs/plan-plant-move.md:152`). |
| 4. When it cannot run | A window whose member is missing, whose times run backwards, or whose point is not three finite numbers is a key issue and the animation does not sample. The bar stays visible and disabled, with that sentence in its tip. A Pose-view plant is unchanged: it is there only while Reach is the tool. |
| 5. Word | **Plant.** The same word as the Pose gesture, the `plant` field and the guide. A window is a plant with a span. It is not a pin (`src/assembly.ts:187`). |
| 6. Undo | Editing a window in the script is one undo of the script. Dragging a bar is one Ctrl+Z in Pose. Playback is not a history step. |

### A planar joint

| Question | Answer |
|---|---|
| 1. Stage | Pose. It is a joint in design space. |
| 2. Home | The Joint tool (`src/ui/commands.ts:230`). Planar is added to the kind list, including the root's list (`src/app/pose.ts:1027`). A script sets it with `model_place {joint}`, the call that already sets a hinge. |
| 3. Command | `pose-joint` stays, key J. No second command. The kind's label is "Planar". |
| 4. When it cannot run | A part that is not a linked child keeps "Select a linked child to place its joint." (`src/app/pose.ts:476`). `pose-joint` has no stage sentence today (`src/app/command-reasons.ts:166-167` returns null). The recommendation is "Joint is in Pose.", the shape of "Play is in Pose." (`src/app/command-reasons.ts:125`). `motion_run` on a planar joint refuses with "<name> moves on a planar joint: only hinges and slides are covered." |
| 5. Word | **Planar.** The kind, the Joint list, the guide and the refusal. A six-degree joint, if D7 takes it in the same milestone, is **Free**. |
| 6. Undo | Setting the joint, or keying it, is one Ctrl+Z in Pose. `model_place` of a joint is one undo, as a hinge is now. |

### Rig readback

| Question | Answer |
|---|---|
| 1. Stage | Pose, on the animation script. A read changes nothing (`src/rig-reads.ts:1-4`). |
| 2. Home | `s.rig()` and the read calls beside `rig.angle`. No panel. |
| 3. Command | None. The calls are `rig_pivot` (pivot, axis, parent pose), `rig_world` (world frame and a world point) and the marks on the rig reply. Names to be settled in D11; the recommendation is those two, next to `rig_angle`. |
| 4. When it cannot run | An unknown member, a point that is not three finite numbers, or a pose the sampler would refuse: the script gets that sentence and the rig does not move. |
| 5. Word | **Pivot**, **axis**, **world**. The guide uses those words. A mark keeps the name the part stored. |
| 6. Undo | A read is not a history step. Adding a mark is an edit of the part, one Ctrl+Z in Model if Model grows a control for it; R5 stores the field and reads it, and does not add that control. |

### Animate

| Question | Answer |
|---|---|
| 1. Stage | Pose. Animations are Pose's job (`docs/plan-interaction-model.md:25`). A sixth stage would give that job two homes (`docs/plan-interaction-model.md:36`). |
| 2. Home | A Pose rail tool. The panel's Animations block opens it. Play and the other animation commands move their buttons here (`src/ui/commands.ts:236-240`). |
| 3. Command | `pose-animate`, label "Animate", group Tools, no key. G stays Reach, J stays Joint. The existing Play, Stop, Keep this frame, Save animation… and Keep in library… keep their ids. |
| 4. When it cannot run | The tool stays on the rail, disabled, with the reason. Not in Pose: "Animate is in Pose.", the shape of "Play is in Pose." (`src/app/command-reasons.ts:125`). No plugin: "No animation plugins in this project or library." (`src/app/command-reasons.ts:127`, `src/app/pose.ts:1007`). No assembly: "Select an assembly and an animation." (`src/app/command-reasons.ts:128`). |
| 5. Word | **Animate.** The rail label, the command id, the guide. The plugin kind stays `animation`, and the tool stays `pose_animate`, which already uses the word. |
| 6. Undo | Scrubbing and playing write nothing. Dragging a key or a plant bar is one Ctrl+Z in Pose. Keep this frame stays one undo of the pose. |

## 5. Milestones

Each one is its own PR, with this plan as its spec. UI work follows `verify-ui`: build first, headless Chromium, the spec in `test:smoke` three times with `--repeat-each=3`. Mechanisms in the tests are built in the test. No project file is added.

| Id | What | Proof |
|---|---|---|
| R1 | The chain stop. A joint keyed in a frame is left at the key. `Reach { from }` stops at that part. `from` omitted, with nothing keyed above the grab, is today's chain. The guide sentences at `mcp/guides.ts:405` and `mcp/guides.ts:419` state both stops. | `src/pose-anim.test.ts`, beside the reach keys at `src/pose-anim.test.ts:85-90`. A body hung from a fixed ground on a hinge, a two-hinge leg under the body. Key the body's angle and reach the foot: the body's angle is the key, the foot is within 0.05 mm when that target is reachable with the body held. The same reach with no body key still turns the body, which is today's climb. `from` naming the body leaves the body still and reaches with the leg. `from` naming a part off the chain is an issue and the assembly is the one passed in. A one-reach frame with no key above it matches `solvePose` on the three-hinge chain of `src/pose.test.ts:98-99`. |
| R2 | One `solvePlanted` per frame for every goal of that frame. Keyed joints are out of the free set. The summary lists each goal's leftover and names a goal that was not met. The one-drag loop at `src/pose-plant.ts:398` is unchanged for a gesture with one target. | A unit test samples one frame: four foot plants, a body key, one reach on a knee, on the keyed-body fixture of section 3 (built in the test). Each plant within 1e-4 mm, the reach within 0.05 mm, the body joint absent so it cannot move, and `goals` names each plant and the reach. A target the plants cannot hold clamps within 0.01 mm and `goals` names the plant. A frame with one reach and no plant matches `solvePose`. The timing protocol of `src/pose-plant.test.ts:312-329` on that fixture: sample index 50 of 100, after 20 warm-up solves, under 1 ms. The test prints the median, the min, the max, the command and the machine. |
| R3 | Plant windows in the script: `from`, `until`, `blend`, a point, a normal, a target `world` or `surface_at`, and a slip in mm. Pose-view plants are still not saved. | A unit test. A window from 0.25 s to 0.75 s on a foot, point and normal. Inside the span the point stays within 1e-4 mm and the normal within the scale R3 records. Outside the span the foot is moved by a key and the plant row is absent. Through the blend the weight is between 0 and 1 and the slip is the number `goals` reports. `surface_at` on a second member holds the foot to that member's point while the member is keyed. A Pose plant is still absent from the project file. `docs/plan-plant-move.md`'s non-goal is quoted in the guide as applying to the Pose view. |
| R4 | A planar joint on any member, including the root, keyed as one pose. Project version 6 when the file contains one. `solvePose` refuses a chain that contains one, with the sentence in section 3. `motion_run` refuses with its sentence. The frame solve turns the three degrees. | A unit test. A root with a planar joint, one key setting x, z and pitch: the root's pose matches that key and the child keeps its offset. A reach from a leg under that root, with the planar joint keyed, does not change it (R1) and the leg meets the target within 0.05 mm. `solvePose` on a chain that includes the planar joint returns the refusal sentence and does not move the assembly. `buildSystem` (`src/dynamics.ts:215`) returns the planar sentence. A project that contains the joint is written as version 6, and a project that does not is written as it is today (`src/project-version.test.ts` is the pattern). A file at version 6 is refused by the guard at `src/project-envelope.ts:499` when the target is 5. |
| R5 | Rig readback: pivot, axis, parent frame, world point, world frame, named marks. Recipe API 1.35 (renumbered again 2026-12-11: the KiCad geometry layer takes 1.28). No new MCP tool. | A recipe test on the animation host. `rig_pivot` returns the joint's pivot and axis and the member's offset and turn. `rig_world` at a pose returns the affine and a part-frame point transformed by it, matching `solveAssembly` in the test. A mark stored on the plate object comes back on the rig by name, and a project round-trip keeps it without raising the version. A 1.28 script that never calls the new reads still animates. `mcp/schema.test.ts` budgets stay the numbers they are. |
| R6 | The Animate rail tool and the bottom timeline: scrub, a row of keys per joint, plant windows as bars, each goal's leftover at the playhead. | An e2e in `test:smoke`. An assembly with two hinges and one plant window. Open Animate from the rail and from the panel block. Scrub: the frame on screen is the scrubbed frame. A key row shows the keyed joint. The plant window is a bar that can be dragged in time, and Undo puts it back. The playhead names a goal's leftover. Escape leaves the tool and the timeline closes. The existing `e2e/pose-animate.spec.ts` still passes. Screenshots in the owner's dark theme at 1440×1000. |

R1 first. R2 next. R6's scrubber and key rows can follow R2, and the bars follow R3. R3, R4 and R5 can follow R2 in any order. None of them widens the 1 ms bar.

## 6. Risks and open decisions

Risks the milestones have to keep in view:

- P2 and P3 are in flight on `src/pose-plant.ts`. R2 calls `solvePlanted` and must re-read it. The tolerances in section 1 are the contract, not the private step count.
- The one-drag loop stops when the drag is within 0.05 mm (`src/pose-plant.ts:398`). Pointing a frame at that loop would report a met reach and leave a plant open. R2's stop is every hard goal. The gesture keeps the old stop.
- A plant window written onto `assembly.closures` would be solved on every frame (`src/pose-anim.ts:453`) and could not turn off. R3 keeps windows off the assembly.
- `readJoint` drops an unknown kind (`src/assembly.ts:715`). Shipping a planar joint as version 4 or 5 would lose it in an older app. R4's version 6 is what prevents that, and it means a file with a planar joint does not open in 7.7.1.
- The Jacobian is one placement per free degree per iteration (`src/pose-plant.ts:290-300`). Section 3 measures twelve joints and four plants. A spider with a plant on every claw is outside that measurement until someone prints a new one, with the command and the machine.
- R6's bars depend on R3's windows. Landing the bars first would draw a span the sampler does not know.

| # | Question | Recommendation |
|---|---|---|
| D1 | Where a keyed joint and `from` stop the chain | Both. A joint keyed in the frame is not free for that frame's reaches. `from` stops the chain at that part. `from` omitted, with nothing keyed above the grab, is today's climb to the first fixed part (`src/pose.ts:135-148`). |
| D2 | The weights in the one solve | Keyed joints are removed, not weighted. Plants and real closures stay unweighted hard rows. Each reach uses `DRAG_WEIGHT` (`src/pose-plant.ts:34`). One weight per goal instance can wait. The frame solve does not use the one-drag stop at `src/pose-plant.ts:398`. |
| D3 | What the summary lists | One `goals` entry per reach, plant and loop: member, kind, leftover in mm, and the goal's name when it was not met. `reached` and `distanceMm` stay the reach fields they are (`src/pose-anim.ts:494-495`). |
| D4 | Plants in an animation | A plant window is script data and is solved on the frames inside its span. This reverses `docs/plan-plant-move.md:28-29` for animation scripts only. Pose-view plants stay view state (`docs/plan-plant-move.md:199`) and are not written into the file. |
| D5 | What a window holds | A point and a normal. The point is the plant residual. The normal is the angle of the sole, scaled so one degree weighs one millimetre, the scale recorded by R3. A point alone is what a pin already is (`src/assembly.ts:183-186`), and it let the feet tilt. |
| D6 | The window's target | `world` and `surface_at` both land in R3. `world` is the default: the point and the normal where the span opened. `surface_at` is a point and a normal on a named member. |
| D7 | Planar joint or a locator part | A planar joint (x, z, pitch) on any member, including the root, keyed as one pose. A free joint (a translation and a quaternion) is the same kind's second form, same version rule, and can follow in the same milestone or the next. A locator built from today's slides and hinges stays possible and this plan does not add a non-printing flag. `glass` does not keep a mesh out of the slice (`src/plate.ts:190-191`). |
| D8 | The project version | A file that contains a planar or free joint is written as version 6. Any other file is written as it is today (`src/project-envelope.ts:63-66`). Version 6 is refused by a reader whose target is 5 (`src/project-envelope.ts:499-500`), which is what keeps `readJoint` from dropping the kind (`src/assembly.ts:715`). |
| D9 | `motion_run` | Refuse. "<name> moves on a planar joint: only hinges and slides are covered." A free joint uses the same sentence with "free". A hinged root keeps "The root turns on a hinge of its own: a run needs a fixed frame." (`src/dynamics.ts:218`). |
| D10 | `solvePose` and a planar joint | `solvePose` refuses a chain that contains one, with the sentence in section 3, and does not move the assembly. The one-target drag on that chain uses the frame solve. Chains of hinges, slides and balls keep `solvePose`. |
| D11 | The rig calls | `rig_pivot` and `rig_world`, beside `rig_angle`. Marks ride on the existing `rig` reply. Recipe API 1.35. No new MCP tool, so the schema budgets stay. Renumbered 2026-12-01 by the coordinator: this plan named 1.21 when the crate was at 1.20, but the compressible spring (`docs/plan-spring.md`) ships first and takes 1.21. Renumbered again 2026-12-06: bearing recipes (`docs/plan-bearings.md` milestone 7) take 1.22. Renumbered again 2026-12-10: part colour (`docs/plan-kicad-parts.md` milestone 1) takes 1.23. Renumbered again 2026-12-10: the one placement rule (`docs/plan-kicad-parts.md` milestone 4) takes 1.24. Renumbered again 2026-12-10: set origin (`docs/plan-kicad-parts.md` milestone 3) takes 1.25. Renumbered again 2026-12-10: provenance on params (`docs/plan-kicad-parts.md` milestone 9) takes 1.26. Renumbered again 2026-12-11: s.footprint() (`docs/plan-kicad-parts.md` section 20, the KiCad building blocks' host change) takes 1.27. Renumbered again 2026-12-11: the KiCad geometry layer takes 1.28. Renumbered again 2026-12-25: a part's material (1.29), fits (1.30), build steps (1.31) and colours that fade (1.32) shipped first. Renumbered 2026-12-27 for glow (1.33). |
| D12 | Where named marks are stored | On the plate object, `marks: [{name, at, normal?}]` in the part's own frame, omitted when empty. The version stays, as it stays for `glass` (`src/project-envelope.ts:811-812`). A mark is not a member field and not a joint. |
| D13 | Animate or a sixth stage | A Pose rail tool, `pose-animate`, label "Animate", group Tools, no key. The timeline is the bottom of the Pose view. Pose already owns animations (`docs/plan-interaction-model.md:25`). A sixth stage would split that job (`docs/plan-interaction-model.md:36`). |
| D14 | The per-frame bar | 1 ms, the median, the P1 protocol (`src/pose-plant.test.ts:324-329`), on the keyed-body fixture of section 3. This plan measured that median at 0.868 ms (min 0.720, max 1.801) on Intel(R) Xeon(R) Processor. The bar is not raised from one machine. |

## 7. Constraints

- **Licence.** New code is MIT. No new dependency. The frame solve uses the elimination and the joint steps `solvePlanted` already has.
- **Existing reach.** One target, no plant, no keyed joint above the grab, no `from`: the same chain, the same 32 sweeps, the same 0.05 mm (`src/pose.ts:202-259`).
- **Existing plant gesture.** A drag with plants and no animation frame keeps `solvePlanted`, including the stop at `src/pose-plant.ts:398`. P2 and P3, if they have landed, stay the gesture and the `model_place` field they specify.
- **Files.** A plant window lives in the script. A Pose-view plant is not a project field. A planar joint is the version 6 trigger. Marks are an optional list and do not raise the version. Implementation PRs do not add a fixture project and do not write a profile path.
- **MCP.** No new tool in R1 through R6. `model_place`'s `reach` gains `from` in R1. The property description stays one line, as `reach`'s is today (`mcp/schema.ts:2065`: "Reach a point."). The guide sentences go in `guide {kind:"pose"}` and `guide {kind:"animation"}`. The budgets in `mcp/schema.test.ts` stay the numbers they are.
- **Slicer.** No new slice field. A posing session does not make the slice stale.
