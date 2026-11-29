# Plan: plant and move (Reach with planted points)

Status: plan, for review. Written 2026-11-28 against `main` at `ed1180aa` (v7.7.1). Docs only: this PR adds this file and changes nothing else.

`docs/plan-pose.md` section 9 names the step that makes a figure stand: several pinned or dragged points solved together. `docs/plan-pose-loops.md` section 8 says a Reach with pinned points is a temporary closure to the world, so the loop solver serves it. This plan is that step.

The picture is Pose. A person plants one or more points — a foot on the floor, a hand on a rail, a corner left where it is — and drags another. Every free joint that can move those points turns so the dragged point follows and every planted point stays. It is the same gesture as posing a figure, or a robot arm held at the base and at the tool.

## 1. Goal

A person can:

1. In Pose, with the Reach tool, plant one or more points on members of one assembly, and see each plant.
2. Drag another point. The joints between the drag and the plants move so the dragged point follows the pointer and every plant stays where it was planted.
3. Keep dragging when a real loop is already closed. The loop stays closed, and the plants stay.
4. See a drag that cannot be followed with the plants held stop at the last pose that held them, with a reason, the way a loop stops at the last value that closed.

Done, on the fixtures in section 6, means:

- a planted point stays within 1e-4 mm of the world point where it was planted (`CLOSE_MM`, `src/pose-loops.ts:11`);
- a real pin or line in the same solve stays within that same 1e-4 mm;
- the dragged point is within 0.05 mm of the target when that target is reachable with the plants held (the distance Reach already calls reached, `src/pose.ts:259`);
- a target that is not reachable leaves the assembly at the last pose whose plants and real closures were within 0.01 mm (`FAIL_MM`, `src/pose-loops.ts:12`), and the status line says why;
- a Reach with no plant is the Reach that exists today.

### Non-goals

- No physics, no masses, no contact response. `motion_run` is unchanged. A plant is not a force and not a friction contact.
- No plant in an animation key. `Aim` already carries a reach, one part-frame point and one model-space target (`src/pose-anim.ts:13`, `src/pose-anim.ts:76-78`), and the sampler solves that one target with `solvePose` (`src/pose-anim.ts:449`). A hold that must survive a frame is a loop, which is already saved and already solved on every frame (`src/pose-anim.ts:453`). A plant is how a drag is held, not a key. Putting plants on `Aim::Reach` would store a view gesture in the script.
- No free-floating root. The assembly moves through its joints. The root member stays fixed unless it has a hinge of its own (`src/pose.ts:50-51`). A slide joint on the root member is refused (`src/pose.ts:66`). A slide whose parent is the root is a child and already moves: the can-press ram is that shape (`src/pose-loops.test.ts:70`). "Move the body" means the body is a jointed child of a fixed ground, not a new rigid-body degree of freedom.
- No new closure kind. A plane plant is not in this plan (D6). Gear-tooth contact, cams and table couplings stay where the loops plan left them.
- No change to the slicer, the G-code, the slice cache, the kernel or the project version. A plant is not written into the file (D2).
- No second Reach. A drag with no plant calls `solvePose` as it does now.

## 2. Current state

From `main` at `ed1180aa`. The line numbers in `docs/plan-pose-loops.md` section 2 were taken at `bc8d4a9`. They no longer match: `solvePose` does not start at line 180, and a slide is no longer skipped.

### Reach is one chain and one point

`solvePose` (`src/pose.ts:187-260`) is cyclic coordinate descent. The joints it turns are `poseChain` (`src/pose.ts:135-149`): from the grabbed member up through each member that has a joint, stopping before the first member with no joint. That member is the anchor and does not move (`src/pose.ts:194-197`). One call takes one part-frame point `at` and one model-space `target`.

Each sweep, up to 32, walks that chain once (`src/pose.ts:202-248`):

- a slide steps by the error projected onto its axis, in millimetres, and stops at its travel limits (`src/pose.ts:214-220`);
- a hinge takes the signed angle in the plane square to its axis and clamps (`src/pose.ts:221-227`);
- a ball turns along the shortest arc and clamps to its cone (`src/pose.ts:228-241`).

The sweep stops early when the grabbed point is within 0.05 mm of the target (`src/pose.ts:203`). The inputs are not mutated, so every pointer event can solve from the pose at the start of the gesture (`src/pose.ts:182-185`). The result reports the anchor, the final point, the distance, the sweep count and `reached` (`src/pose.ts:160-170`, `src/pose.ts:257-259`). An unreachable target is still a result: the three-hinge leg stretches toward it and `reached` is false (`src/pose.test.ts:114-116`). A part with no jointed chain is refused: "This part has no jointed chain to reach with." (`src/pose.ts:195`).

What one call cannot do:

- a second target, or a point that must stay while another moves;
- a joint that is not on the grabbed member's chain (the other leg, when the body is what moves);
- a limit reported as a reason on the drag itself (a limit clamps the joint and the distance is what is left).

### Closures are solved after the chain

A closure is a pin or a line between two members of one assembly (`src/assembly.ts:183-188`). Neither member is the other's parent (`src/pose-loops.ts:538-539`). After forward kinematics, `solveLoops` (`src/pose-loops.ts:291`) runs damped least squares on the joints the closures leave free (`src/pose-loops.ts:357-427`):

- the error is a 3-vector for a pin and the two components across the line for a line (`src/pose-loops.ts:143-154`);
- the Jacobian is numeric, one forward step of `STEP_EPS` (1e-2) per free degree (`src/pose-loops.ts:15`, `src/pose-loops.ts:256-266`);
- the step is damped (`lambda` starts at 1e-3) and solved by the dense elimination in `solveLinear` (`src/pose-loops.ts:235-254`, `src/pose-loops.ts:373-392`);
- a joint a step clamps is dropped from the next step (`src/pose-loops.ts:396-417`);
- a step that would throw a joint more than `BRANCH` (40) from the values at the start of the solve is refused, so the warm pose keeps its branch (`src/pose-loops.ts:14`, `src/pose-loops.ts:275-277`, `src/pose-loops.ts:412`);
- it aims at 1e-4 mm and gives up after 48 iterations (`src/pose-loops.ts:11`, `src/pose-loops.ts:369`).

Closures that share a joint are one group (`src/pose-loops.ts:572-594`). The rank test is the relative residual of a driven column against the free columns (`src/pose-loops.ts:561-562`, `src/pose-loops.ts:614-661`); `loopKeyRefusals` uses it to refuse a key on a joint the loop already sets (`src/pose-loops.ts:676-688`). `walkLoops` (`src/pose-loops.ts:331`) splits a long driver step and solves from the last closed pose. A move that cannot close to 0.01 mm is clamped back by bisection, and `loopSentence` says why (`src/pose-loops.ts:443-454`, `src/pose-loops.ts:468-522`).

Reach meets that solver only at the end. If the assembly already has closures, `solvePose` runs the descent and then `reachSettle` (`src/pose.ts:251-256`). The registration (`src/pose-loops.ts:712-717`) calls `solveLoops` with the chain marked driven, and returns `loopSentence` when the gap is over 0.01 mm. The descent and the loop solve do not share one residual: the loop pass can move the point the descent just placed. The sampler does the same split, and it does not walk a reach (`src/pose-anim.ts:453-464`).

Couplings are applied inside the loop solve: one unknown per gear train, and that lead moves the train (`src/pose-loops.ts:116-133`, `src/pose-loops.ts:226-228`).

### The gesture, the command and the call

The Reach tool is the rail button `reach` (`src/ui/chrome.ts:157`), command `pose-reach`, label "Reach", group Tools, key G (`src/ui/commands.ts:229`). Choosing it sets the view into reach and the status line to "Drag a point on a jointed part." (`src/app/pose.ts:462-467`).

A pointer down on a part starts the gesture (`src/pose-view.ts:773-786`). The target is the pointer ray met with a plane through the grabbed point, facing the camera (`src/pose-view.ts:781-791`). Every move solves from the assembly cloned at pointer down (`src/app/pose.ts:634-670`). `holdEdit` at the start and `flushEdit` at the end make the drag one undo step; Escape cancels it (`src/app/pose.ts:656-663`). When the distance left is over 0.05 mm the status line says "The grabbed point is N.NN mm from the target." (`src/app/pose.ts:664`). A part with no chain refuses the gesture with the same sentence as `solvePose` (`src/app/pose.ts:640-641`). The tool is not hidden when it cannot run.

`model_place` takes `reach: {at, to}` (`mcp/schema.ts:2065`). The session calls `solvePose` and refuses with the solver's reason (`src/assembly-edit.ts:699-707`). The reply carries `reached`, `distanceMm`, `point`, `anchor` and `sweeps` (`src/assembly-edit.ts:719-722`). One call is one undo step (`src/assembly-edit.ts:708`). The pose guide describes that one-chain drag (`mcp/guides.ts:419`).

There is no world member to pin to. `closeLoop` requires two members of the assembly (`src/pose-loops.ts:534-536`). A plant cannot be stored as a `Closure` without inventing a body.

The loops plan's speed bar is implemented for one pin and six free joints: 20 warm-up solves, then the median of 100, and the test fails when that median is not under 1 ms (`src/pose-loops.test.ts:311-344`). This plan did not re-run that test. The 1 ms figure below is the same budget, not a new measurement.

## 3. Approach

A plant is the loops plan's "temporary closure to the world", built as a residual, not as a `Closure` and not as a new member.

At the moment of planting, the point's world position is stored. While the drag runs, the plant's residual is that world position minus the point's world position now: three numbers, the same shape as a pin's `closureError` (`src/pose-loops.ts:143-146`). A line plant, if D6 takes it, stores a world point and a world direction and uses the two across-the-line components (`src/pose-loops.ts:147-154`). The residual is computed in the plant solve. It is not pushed onto `assembly.closures`, so `readAssemblies`, `loopKeyRefusals` and the project file do not see it.

The drag target is a second residual, the grabbed point against the pointer target, three numbers. It is the soft goal. The plants and the assembly's real closures are the hard rows.

### One solve, not descent then settle

When the gesture has at least one plant, do not run the coordinate descent. Build one error vector:

- each plant, unweighted;
- each real closure, unweighted, exactly the rows `readingOf` already stacks (`src/pose-loops.ts:160-170`);
- the drag residual, multiplied by a weight small enough that a plant gap of 0.01 mm outranks a drag miss of many millimetres.

Then take the damped step `solveClamped` already takes (`src/pose-loops.ts:357-427`), on the free joints below. The weight is not a number in this plan. P1 chooses it so the tests hold, and records the value it chose. The contract is the tolerances, not the weight. A step whose plant gap or closure gap is over 1e-4 mm is not accepted, even if the weighted residual fell. That is what keeps a large weight from becoming a soft spring.

A Reach with no plant does not enter this path. `solvePose` stays the descent it is, including the existing `reachSettle` when the assembly has closures. The three-hinge, slide, ball and anchor tests (`src/pose.test.ts:97-156`) keep calling `solvePose`.

Cyclic coordinate descent loses this comparison. It turns one chain toward one point (`src/pose.ts:202-248`). A second point has nowhere to go in that loop: a pass per plant fights the pass that just moved the drag, which is the split Reach and `reachSettle` already have (`src/pose.ts:251-256`). The damped solve already takes several residuals, clamps limits, refuses a branch jump and warm-starts. The loops plan named it for this job (`docs/plan-pose-loops.md:135`). Descent stays for the one-target drag, because that path is what the existing tests lock.

### Which joints move

The free set is the union of:

- `poseChain` of the dragged member (`src/pose.ts:135-149`);
- `poseChain` of each planted member;
- the loop joints (`src/pose-loops.ts:75-85`) of any real closure whose members sit on those chains.

A joint outside that set does not move. Planting eight claws and dragging the body includes every leg, because each claw's chain runs up through the body. Dragging one claw with nothing planted is today's chain, because the plant set is empty and the call is `solvePose`. A joint that is in the set but does not help the residuals stays near its start: the damped step is the small step, which is what a warm start wants.

The root member is not a free slide (`src/pose.ts:66`). A hinged root can turn (`src/pose.ts:89-100`). A child slide, parented on the root the way the can-press ram is parented on the frame (`src/pose-loops.test.ts:70`), already travels. The hip fixture is that shape: slides and a hinge whose parent is the fixed ground.

Couplings keep today's rule inside the solve: one unknown per train, and the lead moves the rest (`src/pose-loops.ts:116-133`, `src/pose-loops.ts:226-228`). A plant does not key a joint, so `loopKeyRefusals` is unchanged.

Limits clamp a step and drop that joint from the next one, as `solveClamped` does. Ball cones stay the ball step the loop solver already applies through `turnBall` (`src/pose-loops.ts:220-224`).

### Warm start and the branch

Each pointer event starts from the last pose of this gesture that held every plant and every real closure. The first event starts from the pose at pointer down. The solve's own `BRANCH` guard then keeps a toggle on the branch that pose was on (`src/pose-loops.ts:275-277`).

That is a change from Reach, which solves every event from the pose at pointer down (`src/app/pose.ts:652`, `src/app/pose.ts:670`). Restarting from pointer down is deterministic and is the right rule for one chain. On a loop it throws away the warm pose the branch guard uses. The undo snapshot is still the pose at pointer down: `holdEdit` / `flushEdit` already bracket the gesture (`src/app/pose.ts:656-663`), so the warm start does not add history steps.

`walkLoops` is not the drag's walker. It walks joint drivers (`src/pose-loops.ts:331-354`), and the sampler does not walk a reach: a reach is solved as it stands (`src/pose-anim.ts:463-464`). When the full target breaks a plant or a closure, bisect the target from the last held pose toward the pointer, the way `followTurn` bisects a driver (`src/pose-loops.ts:504-514`). Stop at the last pose whose plant gap and closure gap are within 0.01 mm. The dragged point's distance is whatever that pose leaves.

### When the drag cannot follow

The pose on screen is that last held pose. It does not jump to a pose that opens a plant or a loop. The status line keeps Reach's distance sentence when the miss is over 0.05 mm (`src/app/pose.ts:664`), and adds the cause in the shape of `loopSentence`: which plant or loop, and whether a named joint is at its limit or the links are at a dead point (`src/pose-loops.ts:443-454`). P2 writes the exact sentence once, and the e2e matches that string.

### What the view shows

A plant is a mark in the Pose view, drawn while Reach is the tool, in the pose colour. It is view state, the same class as the chain tint (`src/pose-look.ts:6-8`) and the Pose camera (`docs/plan-pose.md:293`). It is not a mesh edit and not a saved mark. Clicking a mark again removes that plant.

### Performance

Budget, not a measurement: one drag event stays under 1 ms for up to **N = 12 free joints** and **M = 4 point plants**. A real closure in that fixture stays inside the six free joints the loops timing test already covers (`src/pose-loops.test.ts:311`). The plants and the drag are what bring the free set to 12. The protocol is the one in `src/pose-loops.test.ts:328-344`: 20 warm-up solves, then 100 timed solves, the sorted sample at index 50 (`src/pose-loops.test.ts:342`), fail when that value is not under 1 ms (`src/pose-loops.test.ts:344`). The loops test prints the median, the min and the max (`src/pose-loops.test.ts:343`). The new test prints those, and the command and the machine, so a later reading of the log can see where the number came from. This plan did not run it.

Twelve and four are the envelope the new test locks. Twelve covers the two-legged fixture in section 6 with degrees to spare. Four point plants are more residuals than the one pin that timing test closes, and fewer than the spider's eight claws. The spider picture in `docs/plan-pose.md:260` (eight claws, a jointed leg under each) is the reason for the feature. It is not this budget. The Jacobian is one forward placement per free degree per iteration (`src/pose-loops.ts:256-266`), and `solveClamped` may take 48 iterations (`src/pose-loops.ts:369`). Promising 1 ms at a few dozen joints would be a guess. If a later measurement, printed with its command and machine, shows a larger envelope still under 1 ms, the budget can be raised in its own decision. The PR that misses 1 ms does not raise it.

## 4. Where it goes

| Question | Answer |
|---|---|
| 1. Stage | Pose. It changes design space (`modelPose` and joint values) and never the print layout. `docs/plan-interaction-model.md:24`, `CLAUDE.md:32`. |
| 2. Home | The Reach tool. Planting is a gesture of that tool, the way Close loop is a section of the Joint tool (`src/ui/commands.ts:231`, `src/app/pose.ts:1060`). The rail does not gain a button. Any other control that plants switches to Reach first, already armed. |
| 3. Command | `pose-plant`, label "Plant", group Tools, no key. G stays Reach (`src/ui/commands.ts:229`): planting is a new action, and Reach already has the key. The command's target is a Plant control in the Reach panel, the same pattern as `[data-pose-action="close-loop"]`. Choosing it from the palette opens Reach and arms the next click. |
| 4. When it cannot run | The Plant control stays on screen, disabled, with the reason in its tip. Not in Pose: "Plant is in Pose." Reach is not the tool: choosing the command opens Reach, so this reason is not the steady state. The selected part has no jointed chain, or the point is in another assembly: "This part has no jointed chain to reach with." (`src/pose.ts:195`) for a part with no chain, and "A plant is in the same assembly as the drag." for a different assembly. A drag with no plant keeps today's refusal (`src/app/pose.ts:640-641`). |
| 5. Word | **Plant.** The closure kind `pin` already means two members meet (`src/assembly.ts:187`, `mcp/guides.ts:426`), so a world hold does not take that word. "Plant" is the word in the command label, the command id, the MCP field `plant`, the guide, the tool tip and the status line. The Reach tool keeps its name: the drag is still a reach. The code type can say `Plant`; it is not a `Closure`. |
| 6. Undo | A plant is a view aid. Making or removing one is not a history step and is not saved. A drag is one Ctrl+Z, as Reach is now (`src/app/pose.ts:634-663`): `holdEdit` at pointer down, `flushEdit` at pointer up, `cancelEdit` on Escape. Undo restores the joints and leaves the plants. Leaving Reach, including Escape back to Select (`src/app/pose.ts:713`), drops the plants. |

The gesture. Plant arms the next click, the way Close loop arms the next click (`src/app/pose.ts:524-525`). That click records the surface point and disarms. A pointer down that is not armed starts a Reach drag, as `src/pose-view.ts:773` does today, so a drag never plants by accident. The drag target stays the camera plane (`src/pose-view.ts:781-791`).

## 5. MCP

No new tool. `model_place`'s `reach` object gains an optional `plant` array. Each entry is `{object, at}`: a member of the same assembly and a point in that member's part frame. The call plants those points at the world positions they have when the call starts, then reaches `at` toward `to` with the solve in section 3.

```
model_place { object, reach: { at, to, plant: [{ object, at }, ...] } }
```

`plant` omitted, or empty, is today's call: `solvePose`, the same reply fields (`src/assembly-edit.ts:699-722`).

With plants, the reply keeps `reached`, `distanceMm`, `point`, `anchor` and `sweeps`, and adds `plants`: one `{object, distanceMm}` per plant, and `held` true when every plant and every real closure ended within 0.01 mm. `reached` is still the dragged point within 0.05 mm. A call that cannot hold the plants returns the clamped pose, `held: true` at that pose, `reached: false`, and the sentence in `stopped`, the field a clamped loop already uses on a turn. A malformed plant (unknown member, a point that is not three finite numbers, a member of another assembly) is refused with `bad-placement` and moves nothing, as a bad reach is refused today (`src/assembly-edit.ts:702-705`).

The schema budgets stay the numbers in `mcp/schema.test.ts`. `model_place` is not one of the four first-contact tools (`mcp/groups.ts:57`: guide, call, plan_run, session_info), so a new property does not spend the 1,500-token first-contact budget (`mcp/schema.test.ts:154-155`). `guide {tool}` for `model_place` stays under the 3,000-token reply budget (`mcp/schema.test.ts:170-183`), and the tool's first sentence stays inside 20 to 200 characters (`mcp/schema.test.ts:180`). The property description stays one line, as `reach`'s is today (`mcp/schema.ts:2065`: "Reach a point."). The worked sentences go in `guide {kind:"pose"}` (`mcp/guides.ts:419`), next to the existing reach paragraph. `mcp/skills/lime-slice/SKILL.md` gains one line in the PR that ships the field, not in this plan.

An agent plants and moves with one call. It does not create a loop to the world, and it does not send a plant that outlives the call.

## 6. Milestones

Each one is its own PR, with this plan as its spec. UI work follows `verify-ui`: build first, headless Chromium, the spec in `test:smoke` three times with `--repeat-each=3`.

| Id | What | Proof |
|---|---|---|
| P1 | The planted solve, pure, beside `solvePose`. No view, no MCP, no project field. A Reach with no plant is `solvePose` unchanged. | `src/pose.test.ts` (or a sibling in `tools/unit-tests.txt`) on three fixtures built in the test, not loaded from a project. **Arm.** The three-hinge chain of `src/pose.test.ts:98-99`: fixed `body`, hinges `hip`, `knee2`, `ankle`, 10 mm apart, axis +Z, limits ±170. Plant the ankle point `[10,0,0]` at its world position in the straight pose, and assert `body` never moves. Build a folded pose with `turnHinge` that keeps that world point, and use the knee's world point there as a reachable target: the plant stays within 1e-4 mm and the knee within 0.05 mm. A target off that motion clamps; the plant stays within 0.01 mm and the body pose is the start pose. **Figure.** A fixed ground. The hip is a child of it, with two slides and a hinge so the hip can move in the plane. The ground is not given a slide (`src/pose.ts:66`). Two legs of two hinges each. Plant both feet. Drag a point on the hip to a pose the test first builds by joint moves that keep the feet: both plants within 1e-4 mm, the hip point within 0.05 mm. A target past the limits clamps, plants within 0.01 mm, and a joint at its limit is the one the sentence names. **Loop.** The crank-slider of `src/pose-loops.test.ts:51-75` (frame, crank, Link L, Ram, one pin). Plant a point on the frame. Drag the crank to the point it occupies at another legal angle: the pin gap and the plant stay within 1e-4 mm. Drag it off the circle the closure allows: the pin stays within 0.01 mm, the plant stays, and the result carries the clamp sentence. A call with no plant on the three-hinge chain matches `solvePose` to the existing tolerances. The timing test of section 3, the index-50 sample of 100 under 1 ms at N = 12 and M = 4. |
| P2 | The Reach gesture (section 4): Plant arms the next click, a mark, a drag from the last held pose, the status sentence, one undo step for the drag, plants dropped on leaving Reach. | An e2e beside `e2e/pose-reach.spec.ts`, added to `test:smoke`. A three-hinge fixture: plant the tip, drag the knee, the tip mark's world point stays, Undo restores the joints and the mark remains, Escape to Select clears the mark. A drag that cannot keep the plant shows the sentence and leaves the joints short of the pointer. The existing reach spec still passes. Screenshots in the owner's dark 1440×1000 view. |
| P3 | `model_place {reach:{plant}}` (section 5), the guide paragraph, the skill line. | `mcp/pose.test.ts` on the fake engine: a plant plus a reach on the three-hinge chain, `held` and `reached`, a clamp, a refusal that moves nothing, and a `reach` without `plant` matching today's reply. `mcp/schema.test.ts` budgets, unchanged numbers. |

P1 is the solver the other two call. P2 and P3 can follow in either order after P1. Neither widens N or M.

## 7. Risks and open decisions

Risks the milestones have to keep in view:

- The descent and the planted solve can disagree on a one-target drag if someone routes a plant-free call through the new path. P1's last bullet is that guard.
- A plant on a point a closure already holds is redundant. The residual is about zero and the rank of the real closure is unchanged, because the plant is not a `Closure` and does not enter `closureGroups`. The risk is a plant that contradicts the closure: the clamp fires, which is the crank-slider case in P1.
- Warm-starting from the previous event means a cancelled gesture must restore the pointer-down snapshot (`cancelEdit`), not the last warm pose. Reach already does this (`src/app/pose.ts:663`).
- The numeric Jacobian costs one placement per free degree per iteration. Section 3 states the budget that matches that cost. A spider with a plant on every claw is outside it until someone measures it.

| # | Question | Recommendation |
|---|---|---|
| D1 | The word | **Plant.** `pin` is the closure kind (`src/assembly.ts:187`). The command is `pose-plant`, the field is `plant`, the guide says plant. The Reach tool keeps its name and the key G. |
| D2 | Do plants persist? | No. A plant lives while the Reach tool is on and dies with it. It is view state, like the chain tint (`docs/plan-pose.md:293`). A hold that must be saved is a loop. Saving a plant would write a world constraint the file has no member for, and an older app would drop it on the next save. |
| D3 | The home | The Reach tool, with `pose-plant` arming the next click. A Shift-click plant was the other gesture; pointer down on a part already starts a drag (`src/pose-view.ts:773`), so an unarmed click must not plant. A new rail button spends a slot the loops plan already declined to spend (`docs/plan-pose-loops.md:141`). |
| D4 | Soft or hard | Plants and real closures are hard: a step is accepted only within 1e-4 mm, and a failed drag clamps at 0.01 mm. The drag residual is weighted into the same damped system. The weight is picked in P1 by those tolerances. Pure hard constraints with the drag only in the null space are the same contract; the weighted residual is how the existing elimination (`src/pose-loops.ts:373-392`) can express it without a second solver. Cyclic coordinate descent stays the path with no plant. |
| D5 | A drag that cannot follow | Clamp to the last pose that held every plant and every real closure within 0.01 mm. The status line gives the remaining distance and the cause, in the shape of `loopSentence`. The pose does not open a plant to reach the pointer. |
| D6 | Line and plane plants | Point plants only, through P3. A line plant is the hand-on-a-rail case and the residual already exists (`src/pose-loops.ts:147-154`); add it only after the point tests pass, as its own small PR. A plane plant is a foot that may slide. The loops plan left planes out (`docs/plan-pose-loops.md:143`). A foot that must stay put is a point plant. |
| D7 | How it lands | This plan as a docs-only PR. Then P1, P2, P3, each its own PR. P1 first. |

## 8. Constraints

- **Licence.** New code is MIT. No new dependency. The planted solve uses the elimination and the joint steps the loop solver already has.
- **Existing Reach.** No plant, no change: the same chain, the same 32 sweeps, the same 0.05 mm, the same slide and ball behaviour, the same `reachSettle` when closures are present.
- **Files.** A plant is not a project field. The version stays 4. Implementation PRs do not add a fixture project and do not write a profile path. The mechanisms in the tests are built in the test.
- **MCP.** No new tool. The budgets in `mcp/schema.test.ts` stay 1,500 and 3,000. The skill line lands with P3.
- **Slicer.** No new slice field. A posing session does not make the slice stale.
