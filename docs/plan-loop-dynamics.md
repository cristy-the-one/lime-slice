# Plan: loops under dynamics

Status: plan, for review. Written 2026-11-28 against `main` at `017b1b08` (v7.7.1). Docs only: this PR adds this file and changes nothing else.

`docs/plan-pose-loops.md` (L1–L3, shipped in 7.7.x) closes a pin or a line after every joint move. Its decision D4 makes `motion_run` refuse an assembly that has closures, and its "Later" section names the follow-on: "`motion_run` with closures as constraints (Lagrange multipliers in the existing integrator)" (`docs/plan-pose-loops.md:134`). This plan is that follow-on.

The test case is the lever can press in the repo fixtures (`mcp/fixtures/can-press/can_press.rs`, `mcp/fixtures/can-press/press_stroke.rs`): a lever hinged on the frame, two links hinged on the lever, a ram that slides on the frame, and a pin from each link to the ram pin. The stroke keys only the lever (`mcp/fixtures/can-press/press_stroke.rs:2`). Kinematically that already works. Dynamically it does not run.

## 1. Goal

`motion_run` simulates an assembly that has pin or line closures, and returns a time series of the same shape it returns today.

On the can press, a torque on the lever (or gravity on the ram) moves the mechanism. The links and the ram follow. Each pin stays closed. Joint limits and the contacts the integrator already applies still act. The reply is the run's report and, when frames are asked for, the same kind of animation keys.

Done, for that press, means:

- every pin stays within 0.01 mm for the whole run (the kinematic fail tolerance, `FAIL_MM` in `src/pose-loops.ts:12`);
- at each lever angle the run actually reaches, the ram's travel matches the fixture's `ram_z` (`mcp/fixtures/can-press/can_press.rs:123-126`) to 0.01 mm;
- a joint limit or a dead point stops the run with a sentence and the time, on the branch it was on.

### Non-goals

- Friction in the closure itself. A pin or a line is frictionless and rigid. Coulomb friction at a frame hinge's pivot stays what `motion_run` already applies.
- Compliance: bushing clearance, link stretch, a soft pin.
- Any closure that is not a pin or a line. A plane, a cam, and gear-tooth contact stay out. Gear trains stay the rigid couplings they are.
- Ball joints, and hinges that are not parallel. Both stay refused with the sentences they have today.
- A joint on a moving part when no closure ties that chain back to the frame. An arm on an arm, and a planet on a carrier, stay refused. A clock with no closures is unchanged.
- Contact between arbitrary meshes. The analytic Graham element stays for a frame-mounted escapement. A general mesh contact was left out of hinge dynamics because of its cost (`docs/plan-hinge-dynamics.md:89-92`), and it stays out.
- A second simulate path on `pose_animate`. That tool stays kinematic (decision D6).

## 2. Current state

From `main` at `017b1b08`.

### Coordinates

A run's unknowns are joint values, not the Cartesian pose of each body.

`buildSystem` (`src/dynamics.ts:206`) keeps a body when its hinge or slide sits on the assembly's fixed root (`src/dynamics.ts:221`). A ratchet click is the exception: it rides on the part it sits on (`src/dynamics.ts:222-225`). A ball joint is refused (`src/dynamics.ts:219`). A hinge whose axis is not parallel to the first hinge is refused (`src/dynamics.ts:255`). A joint whose parent moves is refused: "X is hinged on Y, which moves: only parts whose joint sits on the frame are covered." (`src/dynamics.ts:228`, asserted in `src/dynamics.test.ts:279`). The root itself must be fixed (`src/dynamics.ts:208-209`).

Rigid couplings (gear meshes, ratios, winches) then fold a train into one generalized coordinate `q`, the lead body's joint in radians or millimetres (`src/dynamics.ts:283-304`). Each body on that train moves `scale · q`. The coordinate's inertia is the reflected scalar `Σ sᵢ² Iᵢ` (`src/dynamics.ts:353-358`). The mass matrix the stepper stores is diagonal and constant: `inv[c] = 1 / coord.inertia`, taken once in the constructor (`src/dynamics.ts:555`).

Units inside the stepper are millimetres, grams, seconds and radians (`src/dynamics.ts:14`). Gravity is `G_MM_S2` = 9806.65 mm/s² along −Z (`src/mass.ts:17`), applied as a generalized force about the body's fixed axis (`src/dynamics.ts:171-180`). `forces()` adds that gravity and the drive's constant torque (`src/dynamics.ts:587-591`). There is no velocity-dependent force.

That is exact for a clock: every arbor is fixed in the frame, so each body's inertia about its axis is a constant and there is no Coriolis term. It is why the can press cannot be a system even after the closure check below is removed. The links are attached to the lever (`mcp/fixtures/can-press/can_press.rs:330-336`), so their hinges do not sit on the frame.

The full inertia tensor of a mesh about its centre already exists (`MassBody.inertiaGmm2`, `src/mass.ts:148-149`). The dynamics path never reads it. It asks only for the moment about one fixed line (`aboutAxis`, `src/mass.ts:224`).

### The step

The integrator is Moreau's midpoint step, fixed `h` (`src/dynamics.ts:529-530`, `src/dynamics.ts:621-682`). Free motion is the position Verlet scheme: half a step of positions, the forces at that midpoint, a whole step of velocities, half a step of positions (`src/dynamics.ts:624-636` and `src/dynamics.ts:675-679`). Contacts, joint limits, ratchets, clutches and pivot friction are velocity impulses, solved together at the midpoint by projected Gauss–Seidel (`solveRows`, `src/dynamics.ts:703-738`, at most 400 sweeps). A normal impulse is at least 0; a friction impulse stays inside its Coulomb bound; a bound impulse (a clutch, a pivot) stays inside its bounds (`src/dynamics.ts:726-728`).

`solveRows` multiplies by the diagonal `inv` (`src/dynamics.ts:709`). A row whose `jᵀ M⁻¹ j` is not positive is skipped (`src/dynamics.ts:722`). The comment on the solver calls the rows "a handful" (`src/dynamics.ts:699`).

Default `dt` is 5e-5 s (`src/motion.ts:16`). A caller may set 1e-6 to 2e-3 s (`src/motion.ts:17`). `runMotion` calls `stepper.step()` once per step (`src/motion.ts:367`). A coordinate that becomes non-finite aborts with "The run blew up (a number went infinite): use a smaller dt." (`src/motion.ts:391`). A confirmed stall ends the run early and keeps `endedAtS` (`src/motion.ts:229`, the stall break in `runMotion`).

A step in which a contact opens, closes or is still being made is repeated as 8 sub-steps, and those may be repeated once more, so an event is placed to `dt/64` (`REFINE` and `CLOSING`, `src/dynamics.ts:692-694`). Between events the step stays `dt`.

The energy ledger books each impulse's work over the step's mean velocity (`src/dynamics.ts:662-673`). On a frictionless pendulum that residual stays inside the symplectic error: the test asks for the energy to stay within 1e-6 of the swing's over 100 swings (`src/dynamics.test.ts:115`).

### What is already enforced

- **Joint limits** are unilateral stops on a coordinate, offered when the rest of the step would reach them (`limitElement`, `src/dynamics.ts:456-466`), with the run's restitution.
- **Pivot friction** is one bound row per coordinate, `μ · r_pin · N`, built once (`src/dynamics.ts:557-564`). Slides are frictionless there: the pin loop in `buildSystem` skips a slide (`src/dynamics.ts:342`).
- **Couplings.** A rigid train is not a constraint during the step. It is already one coordinate. A ratchet is a one-way row between two coordinates (`src/dynamics.ts:376-381`). A clutch is a bound row (`src/dynamics.ts:383-386`). A planet carrier is refused before any of this (`src/dynamics.ts:213`).
- **Contacts.** The only contact element is the analytic Graham escapement, added by `prepareMotion` after `buildSystem` (`src/motion.ts:136-154`). It contributes normal and friction rows to the same Gauss–Seidel problem.
- **Viscous drag** is an implicit damping on the free velocity (`src/dynamics.ts:632-634`), default 0.

### Where a closure is refused

`prepareMotion` returns before `buildSystem` when the assembly has any closure (`src/motion.ts:128`):

```ts
if (assembly.closures?.length) return { reason: "Loops are not simulated yet." };
```

The MCP handler turns that into `motion-refused` (`mcp/session/motion.ts:101`). The unit test locks the sentence (`src/pose-loops.test.ts:307-308`). The guide tells the agent the same thing (`mcp/guides.ts:426`). The skill says a loop is `model_place {loop}` and that turning one joint moves the others (`mcp/skills/lime-slice/SKILL.md:146`); it does not mention `motion_run`.

So the sentence a person sees today is the D4 refusal, not the moving-parent sentence. Removing only line 128 would still refuse the can press, at `src/dynamics.ts:228`, because the links are hinged on the lever.

### What the kinematic side already does

A closure is a pin (3 equations) or a line (2 equations) (`src/assembly.ts:183-188`), stored on the assembly (`src/assembly.ts:172-176`). After forward kinematics, `solveLoops` runs damped least squares on the joints the loop leaves free (`src/pose-loops.ts:291`). It targets 1e-4 mm (`CLOSE_MM`, `src/pose-loops.ts:11`) and a move that cannot reach 0.01 mm is clamped back, with `loopSentence` (`src/pose-loops.ts:444-453`): "The loop between Link L and Ram cannot close past 247.3°: the links are at their dead point." A limit names the joint instead of the dead point.

The Jacobian is numeric, one forward placement per free joint, step `STEP_EPS` = 1e-2 (`src/pose-loops.ts:15`, `src/pose-loops.ts:256-266`). The iteration cap is 48 (`src/pose-loops.ts:369`). A step that would throw a joint more than `BRANCH` = 40° off the warm pose is refused (`src/pose-loops.ts:14`, `src/pose-loops.ts:275-277`), so a toggle keeps its branch.

Closures that share a joint are one group. The comment names the can press: both pins share the ram (`src/pose-loops.ts:564`). Rank is a relative residual of each driven column against the free columns, with `DRIVE_SPAN` = 1e-6 (`src/pose-loops.ts:562`, `src/pose-loops.ts:605-634`, `driverInSpan` at `src/pose-loops.ts:647-654`). The parallel press is accepted when the lever is keyed and refused when a link is keyed (`src/pose-loops.test.ts:274-277`). Driving the ram into the toggle clamps, says "dead point", and does not flip branch (`src/pose-loops.test.ts:145-157`).

`sampleAnimation` calls that solver after the keys, and `walkLoops` when one step is too long (`src/pose-anim.ts:453-478`). `trainTurn` does the same unless the caller passes `followLoops: false` (`src/gear-train.ts:695`).

The crank-slider tests use the press's formula, `zr(θ) = zp + r·sinθ − sqrt(L² − (r·cosθ)²)`, with r = 35 mm and L = 110 mm (`src/pose-loops.test.ts:48-49`). Keying the crank from 100° to 250° keeps the ram within 0.01 mm of that formula and the pin within 1e-4 mm (`src/pose-loops.test.ts:106-107`). The fixture's lever stroke is the same range: `crank_up` 100°, `crank_down` 250° (`mcp/fixtures/can-press/can_press.rs:138-139`). At θ = 270° the crank tip lies on the ram's line (cos θ = 0) and `ram_z` is zp − r − L, crank and link in one line. The built stroke stops twenty degrees short of that line. The kinematic dead point the tests already hit is the other way round: driving the ram, not the lever (`src/pose-loops.test.ts:149`).

### Playback and undo

`animationOf` keys one hinge per coordinate, the drive's train first (`src/motion.ts:849-866`). A coordinate whose bodies are all slides is not keyed. A winch survives that because the drum is a hinge on the same coordinate and the coupling rebuilds the slide at sample time. A loop whose independent joint is the ram has no such hinge.

Pose's Run button (`src/app/pose.ts:1213`, action `motion-run`) clones the assembly (`src/app/pose.ts:1298`) and plays the report back from that snapshot (`finishMotion`, `src/app/pose.ts:1348`). It does not call `noteEdit`. Cancel says "Run cancelled: nothing changed." (`src/app/pose.ts:711`). The MCP handler returns the report and the frame files (`mcp/session/motion.ts:122-147`) and does not write joint values back onto the plate. A run is not an edit. Ctrl+Z in Pose undoes plate edits; it has nothing to undo after a run. `model_undo` does not apply either.

There is no `COMMANDS` entry for Run. The home is the Pose panel's Run block and the MCP tool `motion_run`.

### What a step costs now

Measured 2026-11-28 on this agent VM, and not committed. The machine string is what Node reports: Linux 6.12.113+, Node v22.23.4, 4 cores, `os.cpus()[0].model` = `Intel(R) Xeon(R) Processor`.

Command shape: `node --experimental-strip-types --no-warnings`, building the pendulum in `src/dynamics.test.ts:64-70` (rod `box(3, 3, 140)`, bob `box(30, 10, 30)`, hinge pivot `[0, 0, 70]`, axis `[0, 1, 0]`, started at 10°) through `buildSystem` and `new Stepper(system, 5e-5)`, then `step()`. Each trial is 2000 warmup steps and then 20000 steps, which is one simulated second at the default dt. Five trials. The median is the third of the five wall times.

| System | Median of 5 | Per step | Range of the five |
|---|---|---|---|
| Friction 0, no elements, 1 coordinate | 5.405 ms / 20000 steps | 0.270 µs | 0.241–1.083 µs (the first trial is the slow one) |
| Friction 0.3, one pivot row, 1 coordinate | 7.796 ms / 20000 steps | 0.390 µs | 0.314–0.929 µs |

A separate run started already past a ±5° stop, so a normal row was live on every step: median 16.589 ms / 20000 = 0.829 µs/step. That is an engaged stop, not the idle step, and it is not the budget baseline.

The same session timed the kinematic solver on the crank-slider at 180° (`src/pose-loops.test.ts:51-76`), 100 calls after 20 warm-up calls:

| Call | Median | Min | Max |
|---|---|---|---|
| `trainTurn` of 1° (the drag path, loop included) | 0.1701 ms | 0.0708 ms | 1.4778 ms |
| `solveLoops` on an already-closed pose (gap 1.03e-13 mm) | 0.0090 ms | 0.0076 ms | 0.1764 ms |
| `solveLoops` after a crank nudge of 5e-5 rad with `followLoops: false` (gap 0.005214 mm, about one default step at 1 rad/s) | 0.0287 ms | 0.0264 ms | 0.7142 ms |

Calling the already-closed `solveLoops` on every step of that one simulated second is 20000 × 0.0090 ms = 180 ms, against 5.405 ms for the free pendulum second, 180 / 5.405 = 33.3×. The nudged call is 20000 × 0.0287 ms = 574 ms, which is 574 / 5.405 = 106× the free pendulum second. The two assemblies are different sizes, so D-L1 measures both costs on one assembly. The ratio is already enough to rule out a 48-iteration numeric solve on every step: the kinematic budget of 1 ms per drag (`docs/plan-pose-loops.md:150`) would be 20 s of compute per simulated second at 20000 steps.

`docs/plan-hinge-dynamics.md` section 8 records about 3.5 µs/step for the test clock with its escapement, on another machine, at an earlier date. That figure is not re-measured here and is not the baseline for this plan.

## 3. Approaches

The "Later" line assumes the closure can be dropped into the integrator as it stands. It cannot. The links are not coordinates. Both formulations that can hold a pin have to admit a hinge or a slide whose parent moves, and then the inertia about that joint depends on the pose. A link on the lever has a configuration-dependent contribution to the kinetic energy, and the equations gain a Coriolis term that `forces()` does not have. The tensor for that already sits on `MassBody`. What does not exist is the body whose axis moves, and the reduced (or multiplied) equation that uses it.

A moving-parent body is created only when a pin or a line ties its chain. Without that, `buildSystem` keeps the sentence at `src/dynamics.ts:228`. Clocks stay on the path they have.

### A. Lagrange multipliers in the joint-space impulse problem

Every loop joint becomes a coordinate, including the links. The pin is a bilateral row in `solveRows`: `J v` brought to zero, or to a Baumgarte target `−(α/h) Φ` so the gap decays. After the step, the existing `solveLoops` can project `q` back onto the pin.

What this does to this stepper:

- `solveRows` is built for a diagonal, constant mass matrix and a handful of unilateral rows. A dense `M(q)` makes every row a linear solve, on every Gauss–Seidel sweep, up to 400 sweeps. The clock's rows are limits, pivots and a few pallet faces. A pin is 3 rows, and the can press has two pins.
- The two pins are redundant. The rank test that knows this lives in the kinematic solver (`DRIVE_SPAN`, one group for both pins). Projected Gauss–Seidel has no such test. Redundant bilateral rows converge slowly and can split the gap between the two pins.
- A bilateral row and a unilateral limit on the same joint fight. The limit says stop; the pin says follow.
- At a dead point `jᵀ M⁻¹ j` goes to 0 and the row is skipped (`src/dynamics.ts:722`). The pin opens, and the only failure the stepper has for that is the non-finite abort at `src/motion.ts:391`. The kinematic side already has a sentence for this pose.
- Baumgarte is a stiff spring-damper in constraint space. Hinge dynamics rejected stiff springs between gear teeth for the same reason: a stiffness nobody knows, a step small enough to resolve it, and chatter that belongs to the spring (`docs/plan-hinge-dynamics.md:43-46`). The default step was chosen for the escapement, not for a new stiffness.
- A projection after a multiplier step moves `q` off the point whose impulse work was booked (`src/dynamics.ts:662-673`). The ledger stops closing, or the projection's work has to be booked as well, in which case the multiplier and the projection are two mechanisms for one pin.

### B. Coordinate partitioning (recommended)

One independent coordinate is integrated. The others are dependent joint values from the loop.

The independent joint is the one the kinematic rank test would key. Prefer the driven joint when `driverInSpan` says it can still move; otherwise the shallowest joint in the group that can. The can press's lever is that joint for a torque on the lever, which is the case `pose-loops.test.ts:274` already accepts. The links and the ram are dependent. The second pin adds no coordinate: it is the same group.

Each step:

1. Build the constraint Jacobian at the current pose. D-L1 checks an analytic pin Jacobian (the point's velocity is a cross product with the joint axis, or a slide's axis) against the numeric `jacobian` the rank test uses today.
2. Solve the dependent rates from `J_d v_d = −J_i v_i`. The dependent columns are the free joints; a redundant column is dropped by the same residual test (`relativeResidual`), so the two parallel links do not both enter the solve.
3. The reduced inertia is `Gᵀ M(q) G` and the reduced force is `Gᵀ Q`, with `G = ∂q/∂q_i`. `Q` holds gravity, the drive, and the Coriolis term from `M(q)`. That scalar inertia and that scalar force are what `Coord.inertia` and `forces()` already are. The existing `Stepper` integrates the independent coordinate. Limits, pivot friction, ratchets, clutches and a frame-mounted escapement stay impulse rows on those coordinates.
4. Write the dependent joint values from the rates for this step. If the pin gap then exceeds `CLOSE_MM` (1e-4 mm), project with `solveLoops`, warm-started from this pose. Reset the dependent rates from `G` so the next step starts on the tangent. If the projection cannot reach `FAIL_MM` (0.01 mm), stop the run (D3, D5).

The stepper's shape does not change. The new code is `M(q)` for a joint whose axis moves, the Coriolis term, `G`, and the projection. Multipliers need the first two as well, and then also a different impulse solver.

Drift stays the kinematic solver's job, which already targets 1e-4 mm and fails at 0.01 mm. The velocity solve is what keeps the projection to one small correction instead of a 48-iteration search. Section 2 is why the search cannot run every step.

### C. Penalty springs

A force `−k Φ` on the pin, with `k` large enough that a lever torque cannot pull the pin past 0.01 mm. That is the stiff spring hinge dynamics already declined (`docs/plan-hinge-dynamics.md:43-46`): the stiffness is not a property of the press, the step has to resolve the penalty frequency, and the chatter and the energy oscillation belong to `k`. A frictionless energy check then passes or fails according to `k` and `dt` together. A soft spring would be a bushing, which is compliance, and compliance is a non-goal.

Penalty is not the formulation. It is not a fallback inside the step.

### On the recommended formulation

**Drift.** The pin gap is held to the numbers the kinematic side already uses: project when the gap exceeds 1e-4 mm, stop when a projection cannot reach 0.01 mm. There is no third tolerance (D2).

**A dead point.** The can press stroke runs from 100° to 250°, and the colinear pose of this crank-slider is 270°. A torque on the lever on this stroke approaches that pose and stops twenty degrees short of it. Driving the ram is the case that locks: the kinematic test already clamps there and says "dead point" (`src/pose-loops.test.ts:145-157`). The run does the same. When `driverInSpan` fails, or the dependent block `J_d` loses the rank the residual test requires, the run stops. It does not step through, and it does not take the other branch (`BRANCH` is already the kinematic guard). The sentence is `loopSentence`, plus the time (D3, D5).

**Redundant pins.** Reuse `closureGroups` and `relativeResidual`. The two links of the press are one group and one independent coordinate. The second pin is checked (its gap counts toward the 0.01 mm stop) and is not a second dynamic constraint.

**Joint limits.** A limit on an independent joint stays a `limitElement` stop. A limit on a dependent joint is the kinematic clamp: the projection refuses the step, and the run stops with the sentence the sampler already uses ("Ram is at its limit."). The same limit is not also a Gauss–Seidel row. Two enforcers on one stop will chatter.

**Couplings.** `trainScales` still runs first, and `freeJoints` already keeps one joint per rigid train (`src/pose-loops.ts:116-133`). A loop joint in a gear train moves with its lead; the lead is the independent coordinate when the rank test agrees. A ratchet or a clutch stays a row between reduced coordinates. A locked train and a planet carrier stay refused with the sentences they have.

**Contacts.** A Graham escapement whose wheel and anchor are frame-mounted, and are not joints of the loop, is untouched: its rows still index those coordinates. A contact on a body whose joint is dependent has to be written on the independent coordinate through `G`. That mapping is D-L3. The can press proof has no escapement. New mesh-to-mesh contact is a non-goal.

**Energy.** Verlet on the reduced coordinate is symplectic only while `M_r` is constant and the force is the matching gradient. `M_r` changes with the lever angle, the Coriolis term is part of `Q`, and a projection moves `q`. The ledger gains a line for the projection's work, the way it already has a line for stops. The frictionless check prints `(max E − min E) / |E(0)|` and is gated by D4. It is not the pendulum's 1e-6: that number is for a constant inertia and no projection (`src/dynamics.test.ts:115`).

**Step size and cost.** The default `dt` stays 5e-5 s. A loop does not introduce a stiffer step. The steady step is the reduced Verlet plus one linear solve for `G`. `solveLoops` runs when the gap exceeds 1e-4 mm, not on every step: section 2 measured an already-closed call at 9.0 µs median against a 0.270 µs free step. The budget is D7, a whole-run limit measured on the can press in D-L2; D-L1 reports the per-step cost on its unit assemblies for information.

**Frames.** The independent hinge is keyed, and `sampleAnimation` already closes the loop from that key (`src/pose-anim.ts:453`). The playback shows the solved pose. With the pin held to 0.01 mm during the run, that pose and the simulated pose agree to the same tolerance. A slide that is the independent coordinate has no key today (`src/motion.ts:856` keeps only a hinge); D-L2 keys it. The sampler already accepts a slide key in millimetres (`src/pose-anim.ts:74`).

## 4. Where it goes

| Question | Answer |
|---|---|
| 1. Stage | Pose, and MCP. It is `motion_run`'s job. Design space and the print layout are unchanged. |
| 2. Home | Pose's Run block (`src/app/pose.ts:1182-1213`) and the tool `motion_run`. No new rail tool, no new menu entry. |
| 3. Command | None. `motion_run` already exists. Run is the panel button `motion-run`, and it is not a `COMMANDS` entry today. This plan does not add one. |
| 4. When it cannot run | The button stays, as it does for every other motion refusal (a ball joint, a moving parent, a bad escapement): the panel shows the sentence and MCP returns `motion-refused`. A run that starts and then cannot hold the pin stops at that time with the sentence (D5). The control is not hidden. |
| 5. Word | "Loop", the same word as the Joint tool, the guide and `model_place {loop}`. The code field stays `closures`. The refusal text keeps "loop". |
| 6. Undo | A run does not edit the assembly. Pose clones it and plays the result (`src/app/pose.ts:1298`, `src/app/pose.ts:1348`); MCP does not write joints back. Ctrl+Z and `model_undo` are unchanged, because there is no new step on the history. |

## 5. Milestones

Each one is its own PR, with this plan as its spec. The split is three, because the moving-parent body and the reduced coordinate are one change: the four-bar's coupler is hinged on the crank, so a formulation PR that leaves `buildSystem` refusing that joint has nothing to test.

| Id | What | Proof |
|---|---|---|
| D-L1 | The formulation in `src/dynamics.ts` and `src/motion.ts`'s model, with no MCP and no panel change. A moving-parent hinge or slide is a body when a pin or a line ties its chain; otherwise the old sentence. Reduced inertia, Coriolis, dependent rates, projection through `solveLoops` only past `CLOSE_MM`. | Unit tests on box meshes, the linkages in `src/pose-loops.test.ts` (the four-bar, the crank-slider with r = 35 and L = 110, the line slot, the twin-pin press). Over 2 s at the default `dt` and at `dt/2`: every pin and the line's gap ≤ 0.01 mm. The crank-slider's ram matches `zr(θ)` to 0.01 mm at the lever angles the run reaches. The lever angle matches the same reduced equation integrated at `dt/16`, and the test prints both values. Friction 0, viscous 0: the test prints `(max E − min E) / \|E(0)\|` and fails above D4's gate. Driving the ram into the toggle stops with the dead-point sentence and a time, and the crank stays on the branch it started on. Both pins of the twin-link press stay within 0.01 mm with one independent coordinate. The per-step cost is printed with the command, the machine and the denominators (20000 steps, median of 5, warmup stated), for the reduced step and for a step that also projects. |
| D-L2 | `prepareMotion` accepts closures. A closure the model still cannot represent (a ball, hinges that are not parallel, a moving joint with no closure) keeps that sentence. `motion_run` and Pose's Run both take the press. `animationOf` keys a slide when it is the independent coordinate. The reply's `leftOut` says that closure pins are frictionless and the links are rigid, and it reports the worst pin gap. | A unit test builds the fixture's joint graph, not the recipe solids: lever on the frame, two links on the lever, ram slide on the frame, two pins (`mcp/fixtures/can-press/can_press.rs:327-355`), dimensions and `ram_z` from `can_press.rs:123-126`. Box meshes. A torque on the lever: pins ≤ 0.01 mm, ram travel within 0.01 mm of `ram_z` at the lever angles reached, over a run long enough to move the lever through a real part of 100°–250°. Gravity on the ram, no torque: the run moves while the lever's column stays in span, and stops with the dead-point sentence and `endedAtS` when it does not. No `recipe_run` of the full press (the recipe test already spends a kernel build on the kinematic proof). |
| D-L3 | Limits, couplings and the existing contact rows, with a loop in the assembly. The guide line and the skill line. | A ram limit under a lever torque stops the run with the existing limit sentence and the time, pin still ≤ 0.01 mm up to that step. A ratio coupling on the lever's train follows, and the pin stays closed (the kinematic version is `src/pose-loops.test.ts:347`). An assembly that has both a frame-mounted limit (or a frame-mounted escapement) and a loop that does not include those bodies still enforces the limit or the escapement as it does today. `mcp/guides.ts:426` stops saying `motion_run` refuses a loop, and says what a loop run does and what it leaves out. `mcp/skills/lime-slice/SKILL.md` gains one line next to the 7.7.0 loop line. Pose's Run shows the same sentence. |

D-L1 is the whole formulation, so D-L2 should be a thin acceptance change plus the press proof. If D-L1's projection cannot hold 0.01 mm at the default `dt` on the crank-slider, D-L1 fails closed; D-L2 does not start, and the step size comes back as a measured fact rather than a new feature.

## 6. Open decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | The formulation | Coordinate partitioning (section 3.B), with the existing LM solve as the projection and the existing rank test for the independent joint and the redundant pin. Multipliers in `solveRows` fight that solver's diagonal mass matrix, its unilateral rows and its silent skip at a zero pivot. Penalty springs were already declined for gears. |
| D2 | The drift tolerance | Keep the kinematic pair. Project past 1e-4 mm (`CLOSE_MM`), stop past 0.01 mm (`FAIL_MM`). A dynamics-only tolerance would be a second number for the same pin. |
| D3 | A dead point | Stop with `loopSentence` and the time. Do not pass through, and do not flip branch. The lever-driven press stroke approaches the colinear pose and the ram-driven case locks, which is the kinematic test at `src/pose-loops.test.ts:145-157`. |
| D4 | The frictionless energy gate | The test prints `(max E − min E) / \|E(0)\|` over 2 s at the default `dt`, friction 0, viscous 0. It fails above 1e-4 (0.01% of the starting energy). That is looser than the pendulum's 1e-6 over 100 swings, on purpose: `M_r` varies and a projection moves `q`. If a correct D-L1 run prints a larger ratio, the gate comes back here with that number. The milestone does not raise the gate on its own. |
| D5 | A loop that fails mid-run | End the run at `endedAtS`, as a confirmed stall already does, and keep the series and the frames up to the last closed step. The report carries the sentence and the time. A `motion-refused` that drops the series throws away the motion up to the failure. A refusal before the first step (the assembly cannot be built) stays a refusal with no series. |
| D6 | `pose_animate` and a simulate path | No. `pose_animate` stays keys plus `solveLoops`. `motion_run` and Pose's Run are the simulate path. A flag on the animation tool would be a second home for the same job. |
| D7 | The cost budget | **Approved 2026-11-28 as a whole-run budget, not a per-step factor.** The can press (mcp/fixtures/can-press), driven by a lever torque, simulated for 2 s of motion at the default `dt` (5e-5 s, 40,000 steps), completes in under 1 s of wall time on CI's Linux runner, with the pins held (gap ≤ 0.01 mm). The timing is printed with the command and machine, median of 5 runs after one warm-up run. A per-step factor against a frame-only step (0.27 µs) was rejected: working out how the links follow the lever costs microseconds per step on its own. If D-L2 misses the budget, the step gets cheaper (an analytic or cached Jacobian, a cheaper rate solve); the budget is not raised in the PR that missed it. |

## 7. Constraints

- **Licence and dependencies.** No new dependency. The analytic Jacobian, the reduced inertia and the Coriolis term are TypeScript next to `Stepper`. The projection calls `solveLoops`, which is already in the tree.
- **Existing runs.** An assembly with no closures builds the same system and takes the same step. The refusal sentences for a ball, a non-parallel hinge, a moving parent with no closure, a locked train and a planet carrier stay. The clock report stays the clock report. A press with no escapement uses the existing `moves` state (`src/motion.ts:223`) plus the pin gap and, when it stops, the sentence.
- **Files.** Implementation PRs stay off the can-press recipe solids and off any project file. The mechanism in the tests is the joint graph and `ram_z` from `mcp/fixtures/can-press/can_press.rs`. No profile path is written into the repo.
- **The half step.** A loop run still repeats at `dt/2`, as every motion run does. The pin gap and the lever angle are compared at the two steps. A disagreement is "not converged", with both values, which is the rule hinge dynamics already uses.
- **MCP surface.** No new tool and no new field on the request. The reply gains the worst pin gap and, when the run stops early because of the loop, the sentence it already uses for a stall's timing (`endedAtS`).
