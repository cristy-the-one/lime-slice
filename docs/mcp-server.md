# An MCP server for Lime Slice

The design below was written against `origin/main` at 1.8.0. The implementation on `feature/mcp-server` follows it except where the decisions in **Implementation status** override a recommendation. The workspace version stays 1.8.0.

## Implementation status

### Decisions

These override the architecture recommendation in section 3 and the open questions in section 8.

1. **In-process engine.** The server calls `slice_payload_watched` and `lime_model_load::tree` in-process. It does not spawn `lime-slice serve`. The original server left the engine crates unchanged. Version 2.6.1 adds only an optional STEP import callback in the core so OCCT can supply triangles; toolpath planning remains unchanged. `tools/golden_ab.sh` remains the STL slicing equivalence check.

   The server is TypeScript (`mcp/`) because that is the least risky way to reuse the app's request builders, feasibility checks, and G-code post-processing (`settingsRules`, the adhesion, seam, flow, and layer-action helpers, `toSolidOp`, `withPrintMeta`, `withMachineGcode`, `withFooterGrams`). A Rust `rmcp` server would have been a second copy of that UI. The engine sits behind the small `Engine` interface in `mcp/engine.ts` (`sliceStart`, `slicePoll`, `sliceCancel`, `meshPreview`, `modelTree`). The first implementation is `crates/lime-mcp-engine`, a cdylib that Node loads with `process.dlopen`. N-API symbols come from the host process, so the library is not linked against Node and the server process adds no runtime npm dependency. Replacing that one module is how a later build could put the engine in another process without changing the tools.

2. **Save may overwrite.** `project_save` overwrites a `.lime` file of the same name inside `LIME_MCP_WORKSPACE`, including the project that was opened. It does not write outside that directory. The tool description says so.

3. **No send-to-printer.** `printer_send` is not a tool.

4. **Live desktop bridge, off by default.** With `LIME_BRIDGE=1` and a non-empty `LIME_BRIDGE_TOKEN`, the desktop app listens on `127.0.0.1` only (`LIME_BRIDGE_PORT`; 43119 is the preferred port, and if Windows reserved it or another copy holds it the app uses a free loopback port and writes it into the token file, unless `LIME_BRIDGE_PORT` was set, which then fails with a clear message) and emits `lime-bridge`. The MCP process mirrors each tool result only when `LIME_MCP_BRIDGE` is a loopback URL and `LIME_MCP_BRIDGE_TOKEN` is set. A mirror that fails is logged and does not change the tool result. A POST of `{"open": "<path>"}` is not a mirror: the listener delivers the open request and answers 204, or 404 if it cannot read the file. The desktop may still ask for confirmation or fail to open it. Authorised answers name `open` in `X-Lime-Bridge-Features`, and the server sends an open only to a window that does. The message is the whole plate after the tool, a session id, and a sequence number. A mesh the desktop has not been sent rides along once, as its file bytes and the triangles the server read (`meshes`, keyed by `fnv1aHex`). A commit names the new mesh hash, not the list of edits. The desktop applies any newer sequence, so a gap is repaired by the next snapshot; it removes only objects the server sent. Authorised answers carry `X-Lime-Bridge-Instance`, which changes when the app starts and when the page calls `bridge_ready`; the server then sends every mesh again (`plate_sync`). The bridge is a mirror, not a second undo stack, and a gesture already in progress waits. The headless session stays correct when the app is closed.

   **Live shapes (wave 8, from the eyeglasses session of 2026-11-09).** MCP's change shows in the window live, every time, shape changes to parts with a Model history included; the window never holds a part back and never asks for a reload. A snapshot carries a part's Model history (`modelHistories`, project-file format, with its solid) with every new shape of that part: a `model_commit`, a commit back to an earlier step, a new part. It also names what a commit did (`change`, the step labels between the plate's step before and after: "Fuse Ornament gear"). The window replaces that part's shape and history with MCP's and records one undo step named `Assistant: <change> on <part>` (no vendor name, since any MCP client can drive it); Ctrl+Z puts the window's previous shape and history back, and a toast offers the same Undo. While the person is editing that part (a gesture, a number field half typed, a Model tool open or a step running on it), the snapshot waits and applies when they finish; the receipt says `waiting` with `reason` (`gesture`, `typing`, `model-edit`) meanwhile. When MCP's version replaced something of the window's own, the receipt's `replaced` (`[{object, name, kind}]`) names it: `human-edits` (a person changed the part here, an undo step did), `removed-here`, or `model-history` (the window's history is not one MCP's continues or still holds, such as an older copy of the project). A fast-forward, the common case of a window that opened a project MCP saved, reports nothing (`bridgeHistoryRelation` compares the steps from the root to the plate's step, whatever their key order). A person's change to a part MCP did not touch is still kept (`diverged`).

   **Uncommitted parts and assembly edits (2026-12-02).** What a snapshot carries is what the window should draw, not only what is committed. A part made or edited in Model (`solid_new`, `model_apply`, `model_apply_batch`, `model_build`, `model_edit`, `model_undo`, `model_redo`, `model_goto`, `model_drop`, `recipe_run`, `ribs_apply`, `mesh_close_holes`) is a row of the snapshot as its current step's shape when the call returns: the kernel's mesh of that step, made as `model_commit` makes the plate mesh (cracks closed, seated on Z = 0, written as STL), with its Model history at that step (`modelHistories`, `committed` = `current`, no stale solid). Its later `model_commit` is the same mesh, so nothing new travels. The plate mesh MCP slices from (`obj.bytes`) is still written only by a commit, and a slice or an export commits first, so the window and a slice see the same shape. Until 2026-12-02 an uncommitted part was left out of the snapshot while the receipt said `applied`, and `plate_list` gave it a 1 mm box at the bed's centre: it now gives the solid's real box (the 1 mm stand-in triangle stays in the session's `source` until a commit, since several readers take an empty one for "no part"). An assembly edit (`model_place` in every form: `to`, `objects`, `joint`, `angle`, `travel`, `reach`, `until`, `spring` and its removal, `couple`, `gears`, `loop`, `root`, `glass`; `assembly_link`, `assembly_merge`, `model_params` when it sets names or rebuilds) is a plate snapshot too, with a receipt: every row carries its `modelPose`, the window takes a place MCP changed since its last snapshot (a place MCP did not change stays the window's), and the snapshot carries MCP's `assemblies` (links, joints, couplings, loops, seated springs) whenever they changed since the last one this window was sent, or with a full resend. The window merges MCP's assemblies into its own assembly by assembly (`bridgeMergeAssemblies`): an assembly with none of MCP's parts is the person's and always stays (with a fresh id if MCP's uses its id); only assemblies MCP changed since its last snapshot touch the window, and each window assembly sharing a part with one of those (or its id) takes MCP's version, reported in `replaced` (`human-edits`, the receipt then `applied-replaced`) when it was not exactly MCP's last one, the window's list being one undo step; an empty list from a server that never sent one changes nothing, and a server sends an empty list only to take back assemblies it had sent. A place or glass flag MCP changes on a part the person had changed since MCP's last snapshot is the same: MCP's applies, the person's is one Ctrl+Z away and named in `replaced`; one the person had not changed is written into the window's undo steps, as MCP's moves on the plate are. A history change that leaves the shape as it was (a step renamed) reaches the window with the part's next new shape. Paint, support edits, slices and G-code are not mirrored. Bound: one snapshot carries at most 192 MiB of mesh and history data as sent (Base64), under the app's 256 MiB message limit, about 1.7 million triangles; a part over it, or one with no shape, is left out of that snapshot (`leftOut: [{object, name, why: "too-large" | "no-shape"}]`, at most 20), the window keeps its last version of it, says so in a toast and marks its slice stale, and the next snapshot tries again. Each part is named once per version of it: `partial` on the call that left it out, then `applied` while `session_info.tandem.notMirrored` keeps the standing list, until the part changes again or arrives. A part cut or fused with another part (`join`) builds again only from both, so the histories its joins take a tool from ride in the same message (`modelTools: [{id, name, modelTree}]`, at any depth, on the plate or off it, not repeated when one rides in `modelHistories` itself). The window takes its own history of that part when it leads to the same steps, else holds MCP's for the join alone, and never replaces the person's (`bridgeHistories`, `adoptBridgeTrees`). A window that reads them names `tandem-tools`; until 9.4.0 such a part arrived as a mesh ("This object is a mesh") while the receipt said `applied`. A part whose steps cannot travel (a split's pieces, or a join to a window without `tandem-tools`) shows its right shape as a mesh, and the receipt is `partial` with `why: "no-history"`; what a recipe's inner steps left out is said by the receipt of the run. A tool part that is removed, or drawn anew by a rerun, stays off the plate with its steps while a join needs them, so the joined part can still be edited, saved and opened (`letGo`, `sweepTools`). An older window: the app names `tandem-live` in `X-Lime-Bridge-Features` when it takes these snapshots, and the server asks the window's `/health` for it before the first snapshot of a connection (so the first Model call after a connect carries its meshes); an older one ignores them (as it ignores any tool it does not know) and its receipt is `older-app` at once, so the agent knows those changes show only after the next plate change or `app_open`. A new solid made in an older window's session still shows, as its kernel mesh, since `solid_new` was a plate tool already. A mirrored snapshot does not mark the window's project as having unsaved changes: MCP holds its own changes, so opening the file MCP saved does not ask to discard them; the person's own edits still do.

   **The person stays where they are; new parts take free plate space (2026-12-02, after 7.10.1).** A mirrored change is data, never navigation: it never moves the person's stage, selection, open tool or panel, camera or an edit in progress. The view they are in redraws in place: in Pose the assembly and poses, in Model the open part's shape and history when it is the part that changed (else nothing visible moves), in Prepare the plate, and in Preview and G-code the slice is marked stale. On 7.10.1 each mirrored `solid_new` or `model_place` took a person posing in Pose to Prepare and selected MCP's part (the snapshot went through the window's own Add path, which does both). The one exception is a window with no parts on Preview or G-code (no slice, no work): the first parts show on Prepare, as an opened file's do. A part a tool just made on MCP's default spot (`solid_new`, `mesh_import`, `model_build` with no place: the bed's centre, as without a window; its row says `placedByDefault: true`) that lands on the person's parts goes where the window's own Add would put it, in the first clear shelf slot on the bed, and the receipt names it with its plate offset (`parked: [{object, name, offset}]`; `tandemReceipt.parked` and a note in the reply). MCP takes that place at once, while the part is still where that snapshot had it, so `plate_list`, a slice from MCP and the next snapshot agree with the window; it is no plate step of MCP's and no `humanChanges` entry. Only the print layout changes: the part's place in Model's shared space (Pose) is not touched, the person's parts never move, a part clear of the person's keeps MCP's place (MCP's own parts may still overlap each other, as without a window: `plate_arrange` lays them out), and every other place MCP sends stands, overlapping or not, with Prepare's overlap note: a saved project's layout (`project_open`), the full resend after a connect, `object_duplicate` (the window's own duplicate keeps the pose too), `object_split_shells`, `plate_redo`, `object_place`, and a part on a plate link. When no free spot is on the bed (a full plate, a part larger than the bed) the part stays at MCP's place and is not parked. `plate_arrange` over MCP lays out MCP's parts without knowing the person's and can put them on the person's parts again. Parts of one snapshot are placed one at a time, as the window's Add places them; an assembly's parts are not kept together on the plate. A window names `tandem-park` in `X-Lime-Bridge-Features`; a 7.10.1 window does not park (MCP's parts land where MCP put them, as before), and an older server marks no row `placedByDefault`, so with it the window moves nothing.

   **Runs and plans (2026-12-25).** A step of a recipe or of `plan_run` is mirrored only when the window has shown the last one, so the window follows a run live at its own speed and never falls behind it; the reply of the run itself tells whether its end is in the window. All snapshots of one recipe run are one undo step there, "Assistant: recipe run". `docs/plan-tandem.md` has the numbers.

   **Receipts in the reply.** A call that emits a plate snapshot waits up to 1.5 s for the window's receipt and returns it as `tandemReceipt {seq, status}`: `applied`; `applied-replaced` with `replaced` and a note to tell the person that Ctrl+Z in the window puts theirs back; `diverged`; `waiting` with `reason`; `missing`, `failed`, `stale`; `conflict` with `held` from an older window; `unconfirmed` from a window that gives no receipts; `partial` when the window applied the snapshot but MCP left parts out of it (`window` is what the window answered, `notMirrored: [{object, name, why}]` and `notMirroredCount` name them, never `applied`); `older-app` for a Model or assembly change to a window older than the live mirror; `no-bridge` with `why` when no window took the snapshot; `pending` when the answer did not come in time. What was not settled in its own reply (pending, waiting) comes with the next call's reply as `tandemEarlier`; one never answered after 30 s, or with the window gone, is `no-bridge`. A step of `plan_run` does not wait; its outcome comes with the next reply. `mcp/tandem-receipts.ts`; tests `mcp/tandem-live.test.ts`, `mcp/tandem-mirror.test.ts` (uncommitted parts, assembly edits, `partial`, `older-app`), `mcp/tandem-history-occt.test.ts` (real OCCT), `src/bridge.test.ts`, `e2e/tandem-bridge.spec.ts`.

   **Bridge status.** `session_info.tandem` is always there: `bridge: "connected" | "absent"`, `why` when absent (not configured; not answering at the URL, so the app is closed or was started without the bridge; the token refused), the human context and the last receipts, `notMirrored` (the parts the last plate snapshot left out, while it is the last one) and `window: "older-app"` when the window does not take Model and assembly snapshots. `app_open` by launch with the bridge absent adds `bridge: "absent"` and a `warning` that this reloads the file in the app and later changes will not show live. In the app, the Tandem light in the top bar shows the bridge off (grey), on and waiting for an MCP server (amber) or connected (green, an authorised request in the last two minutes); it always shows (in the release app too since 6.2.0; before, only in the Tandem beta or while a bridge ran). Its menu turns the bridge on or off: on, the app keeps a random 256-bit token in `tandem-bridge.json` in its config folder (`%APPDATA%\com.limeslice.slicer.tandem-beta` on Windows; user-only permissions on Unix), listens on loopback only, and starts the bridge from that file on every start until it is turned off (off stops the listener and deletes the file). The app's bundled MCP server reads that file (a release's server the release app's, `%APPDATA%\com.limeslice.slicer`, port 43119, marked `stable.identity` by the release workflow; the beta's only the beta's) when `LIME_MCP_BRIDGE` and `LIME_MCP_BRIDGE_TOKEN` are not set, so no token is typed; the file holds the port the app actually bound, and a server that cannot connect reads it again, so an app restarted on another port is found; any server reads a file named by `LIME_MCP_BRIDGE_FILE`; a checkout or a test reads none. "Copy MCP settings" puts the two environment lines on the clipboard for another MCP client; the token is never written into the page or logged. The bridge launcher's environment still wins over the file.

   **Tandem receipts and context, as of #651, and what wave 8 changed.** The window's receipts are also in `session_info.tandem.receipts`. The human context reports `humanChanges`, a bounded, event-driven summary of changed mirrored part poses, removals, and whether a mesh changed; `humanChangesTruncated` says when it is incomplete. It can lag during an active interaction and does not copy those edits into the MCP session. Only edits a person made (the ones the window's Undo would take back) count as `humanChanges`; a pose the window reached by itself is put back to MCP's by the next snapshot. Undo in the window takes back only the person's own edits and the named Tandem steps, never MCP's other parts or moves. Up to #651 a window held a conflicting part back (`held`, kinds `model-history`, `both-changed`, `removed-here`, with `human.conflicts` saying what clears each, one of which was `project_save` from MCP and a reopen). Since wave 8 the window holds nothing back: MCP's version applies and the window's is the undo step, so `held` and `human.conflicts` stay empty from a current window, and no reason suggests a reload. A pull or a conflict is still not an atomic lock: the person can start another edit while MCP works.

   `tandem_pull {}` explicitly copies reported placement and name changes, and the pairs a person marked as meant to be tight, into MCP as one undoable action, after checking the session, the desktop's last applied plate sequence and each part's baseline. It refuses an outstanding plate snapshot, another in-flight MCP operation, an active reported gesture or field edit, truncated data, stale parts, removals and mesh changes. The desktop summary is asynchronous: the person can begin another edit while the pull is in progress, so this is not a lock or a guarantee that the two sides remain identical. Check subsequent receipts and context before editing the same parts.

5. **Opening in the app.** `app_open {path?}` shows the session's work in the desktop app. With no path it saves the plate as a `.lime` in the workspace: over the project it came from when that file is in the workspace, otherwise under a free name from the first object (`duck.lime`, `duck-2.lime`), so no other file is replaced. A given path must be a `.lime` or mesh file inside the workspace; a path outside it is refused, and no path outside it is sent to the app. The file then opens in the running app over the bridge when the bridge is on and the window answers with `open` in `X-Lime-Bridge-Features`. Otherwise the server starts the installed app with the path (`mcp/app-open.ts` finds it from where the installer put the server, as `installedOcctBridge` finds Open CASCADE; on Windows, `%LOCALAPPDATA%\Lime Slice\lime-slice-desktop.exe`). An app that is already running takes the path from the second launch (`tauri-plugin-single-instance`) and opens it in its window, with the unsaved-changes prompt of File > Open. A bridge result reports `status: "requested"`: delivery does not confirm that the user accepted the unsaved-changes prompt or that the file opened. A launch result says the app was started; a refusal names where the file remains. Starting an app is a side effect the user sees, so `app_open` is not marked read-only, and it is marked destructive because it may save over the source project.

### What shipped

Open and import, list and place, arrange, duplicate, separate shells, and plate undo and redo. `slice_start` slices the selected object, or the whole plate when `scope` is `plate`. Overlapping objects stay out of a one-object slice. The reply's `collisions` lists the overlapping pairs: for a one-object slice only the pairs that name the sliced object, for the plate at most 20, the most overlapped first, with `collisionsMore` counting the rest. The plate body matches the app's builder, including per-object settings, overrides, modifiers, paint, support edits, reinforcement, and print order. A session slice uses the built-in machine library and the same field helpers as the app, so a Lime 220 / PLA slice carries that printer's fan and Klipper firmware.

Settings: `settings_schema` lists keys and ranges, and `settings_set` writes many keys at once, including per-object keys. A value outside the panel's range is refused in one sentence. Per object (`settings_set {object | allObjects, values}`), `supports` is the Supports choice and stores `supportSource` beside it, so an object set to `"auto"` stays Automatic on a plate set to Painted only. An object whose own supports are on gets supports even while the plate's are off: the slice request then sends the plate's support values (Z and XY gaps, interface, tree brim, bridge limit, tree options, and on a belt `floorSupports`, anchors and thin edges) while its `supports` stays the plate's `false` (`src/slice-request.ts`). A plate where no object turns its own supports on sends the same bytes as before (`src/slice-request-defaults.test.ts`). Profiles and the machine can be read, edited, and saved. `machine_get` shows the filament's `densityGCm3` (what `model_mass` and the slice estimate weigh with) and `diameterMm`.

Height ranges (`range_add`) are plate-wide: a range reaches every object its Z span crosses, and there it wins over an object's own infill, walls and speed. The span must still cross the selected object. The reply's `objectsReached` counts the objects it reaches, and on a plate of two or more objects `warnings` says so and points to `settings_set {object, values:{infill}}` for one object. `range_add` and `modifier_add` take `infillPercent` (0 to 100); per-object `settings_set` takes `infill` as a fraction from 0 to 1. There is no per-object range.

Per-object settings are listed where an agent looks for settings: `settings_schema {object}` gives the keys that object can set (`supports`, `supportSource`, `supportAngle`, `supportStyle`, `infillCombine`, `variableWidth`, `scarfSeam`, `gyroid3d`, `infill`, `walls`, `speed`) with the value it slices with, `own` (the object sets it) and `plate` (what the plate gives it; `null` for infill, walls and speed, which the strategy decides). `overrides_list` adds `objectSettings`: each object with its own settings, beside the ranges and modifier volumes. Per-object settings are saved with the project.

Model edits (hole, counterbore, screw, fillet, chamfer, split, scale, a sized boolean, the extra primitives, and join) run only after a feasibility check that returns a plain-language refusal before the solid changes. Face and edge selectors return centres. The workplane can be a face, the bed, or a typed origin and turn. A committed edit replaces the plate mesh, so the next slice, the 3MF, the preview, and the saved `.lime` see it. Commit and STEP export read `bytesBase64` from the modeler: a commit keeps the step's solid in the engine's binary format (`brep`, "Saved solid" in `docs/step-modeler.md`), and only `model_export_step` writes STEP, without p-curves since 3.1 (a 2,303-face lattice part: 6.83 MB to 2.65 MB). Where a saved `.lime` spends its bytes, on the same part (6.58 MB): the plate mesh, a binary STL the slicer and the app's plate read, 57 %; the step's binary solid, which makes an open instant, 37 %; the history 1.3 %; the thumbnail 0.4 %. Nothing in it is unused, and it deflates about 5×, which would need a format change the app reads too. History undo and redo stay on the model tree. A save keeps that mesh, that solid and that history, and `project_open` opens the history whole with the plate's step from that solid, so nothing is replayed (the back cover: 264.5 s to 1.15 s). A lost tree is an error, and the modeler restarts after a time budget. Start the edit again.

Slice, estimates, and warnings. `slice_wait` reports progress and can return while the slice is still running. Cancelling the wait does not cancel the slice. The slice itself is cancelled with that job's watch. G-code and 3MF export, a paged G-code read, mesh stats, and a measurement between two faces or two points. `layer_summary` is the count and the times. `layer_detail`, `layer_paths`, and `layer_image` read the latest slice. `render_view` writes a shaded PNG of the mesh (top, front, or iso). It does not draw sliced layers and it does not capture the desktop window.

Paint for supports and seams, reinforcement, and support prune, regrow, and grow are on the session. Calibration towers (pressure advance, flow, temperature, retract) and the Pareto blend call the public builders through the MCP addon only. The slicer crates are unchanged.

Guides at `lime://guide/slice`, `lime://guide/model`, `lime://guide/paint`, `lime://guide/calibrate` and `lime://guide/import` carry the worked call sequences. Transport is newline-delimited JSON on stdio. One slice runs at a time. There is no send-to-printer tool.

The golden check is separate: it sends the CLI's request through the same `sliceStart` and requires byte-identical G-code to `lime-slice slice` for the six `tools/golden.sh` configs on `samples/calibration_cube_20mm.stl`.

The server needs Node 22.6 or later. Node prints an `ExperimentalWarning` on startup. Model edits find Open CASCADE next to `node`, or at `LIME_OCCT_BRIDGE`. See [mcp-setup.md](mcp-setup.md).

### Deferred

- `printer_send`.
- Tool lanes across two objects' histories.
- Mirroring the Model history into the window. A commit sends the mesh; the window's History panel does not show the server's steps.
- A real-engine check of paint coverage, a support blocker, Pareto, and calibration towers. The request bodies and the stand-in are tested. The N-API exports call the public builders and do not change the slicer crates.

### Licences

The server process adds no runtime npm dependency. Tests use `@modelcontextprotocol/sdk` and `@types/node`, both MIT. `crates/lime-mcp-engine` depends on `base64` 0.22 and `serde_json` (both MIT OR Apache-2.0) and on the existing `lime-slice-core` and `lime-model-load` crates. Open CASCADE stays a `dlopen` under the LGPL-2.1 exception noted in `third_party/occt/NOTICE.md`. No GPL dependency was added.

The server would let an LLM do the things the desktop app already does with numbers: open a project, place parts, run a Model edit that has already passed a feasibility check, slice, and write G-code. The mouse path stays in the app. The MCP path is the programmatic equivalent of the typed fields.

`origin/feature/local-workplane` (`1391ea1`) is already an ancestor of this `main`. The same work landed through pull request #325 (`claude/local-workplane`) before the 1.8.0 bump. The frame described below is the one in `docs/local-workplane.md` and `src/workplane.ts`, not a future branch.

## 1. Goals and non-goals

### Goals

An LLM client, talking MCP over a local channel, can:

1. Slice a mesh for a named printer and filament and report time and weight.
2. Place a part on the bed with the same numbers Prepare already stores.
3. Run a Model operation (split, hole, fillet, chamfer, boolean, scale, join) only after a feasibility check, and say in plain language why a check failed.
4. Export G-code and 3MF that match what the app writes for the same inputs.
5. Leave the printer alone unless the user has turned sending on and confirmed that call.

Four examples the tool list has to cover.

**Slice.** "Slice `samples/calibration_cube_20mm.stl` for the Lime 220 and PLA, and tell me the time and the weight." The server opens the STL, selects printer `lime-220` and filament `lime-pla` from the built-in library (`src/ui/machine-library.ts`, `builtinPrinters` and `builtinFilaments`), slices through the same `slice_payload` the app uses, and returns seconds, grams, and warnings. It does not upload the file.

**Hole.** "Add a 4 mm through hole at U = 10, V = 6 on that face." The server sets the part's workplane from the face (or refuses a curved face with the sentence already used, "Pick a flat face. This one is curved."), probes `{kind: "hole", radius: 2, through: true, ...}` on the current node, and applies only when the probe returns `{ok: true}`. U and V are workplane fields. The stored op is in the solid's own frame, which is what `toSolidOp` already does (`docs/local-workplane.md`).

**Split, fillet, export.** "Split this STEP on Z through the middle, fillet the new edge at 1 mm, and export STEP and G-code." Split is judged from the plane numbers (`src/model-plane.ts`, `splitNote`). Fillet is probed. Each apply is one history node. Export of the solid is the existing `export` call (`{bytesBase64, byteLength}`, AP214). G-code is a separate slice of the tessellated mesh the plate would hold.

**Fix a failed slice.** "This slice failed; fix it." The server returns the engine error in the words the UI already uses (`src/engine-wording.ts` for belt fields, `src/app/model-error.ts` when the failure is a kernel exception) plus the plain slice warnings (`meshWarningText`, `inAirWarning`, `coverageWarning`). It may propose a concrete next call (turn supports on, move the part onto the bed, lower a hole radius to `maxMm`). It does not invent a second mesh repair.

### Non-goals

- No change to slicer output, cache keys, or `tools/golden_ab.sh` as a side effect of having the server. The server is a client of the engine.
- No new Model kernel operation. The op vocabulary is the one `docs/step-modeler.md` lists.
- No multi-extruder. The README still excludes it.
- No sending of a job to a printer in the default install.
- No cloud account, no telemetry, and no MCP transport that listens on a non-loopback address unless the operator sets the bind the way `serve --host` already requires.
- No replacement of the desktop app. Desktop stays the place a person looks at the part. The server is headless first.
- No GPL dependency. The licence constraint is in section 7.

## 2. Current-state inventory

```mermaid
flowchart LR
  subgraph ui [Browser UI in src]
    TS[TypeScript session]
  end
  subgraph desk [Desktop shell]
    Tauri[src-tauri commands]
  end
  subgraph cli [lime-slice binary]
    Serve[serve HTTP]
    SliceCmd[slice and bench]
  end
  Core[lime-slice-core slice_payload]
  Load[lime-model-load dlopen]
  Occt[OCCT bridge lime_occt_tree]
  TS -->|POST /api when not Tauri| Serve
  Tauri -->|invoke slice_model and model_tree| Core
  Tauri --> Load
  Serve --> Core
  Serve --> Load
  SliceCmd --> Core
  Load --> Occt
```

The browser UI on Vite (`package.json`, port 43117) calls HTTP. Inside the Tauri window, `engineMode()` is `"invoke"` (`src/platform.ts`). Both paths end in the same two functions: `lime_slice_core::slice_payload` and `lime_model_load::tree`.

### Headless engine

`crates/lime-slice` is the binary. `crates/lime-slice/src/main.rs` defines four commands:

| Command | What it does |
| --- | --- |
| `slice` | One mesh file to a G-code path. Flags cover blend, layers, supports, seam, ironing, fuzzy skin, scarf, gyroid, z-hop, fan, firmware, STEP chord, and audit. |
| `bench` | Times one mesh. |
| `serve` | HTTP API. Default bind `127.0.0.1:43118`. `--host` can open it. `--token` or `LIME_SLICE_TOKEN` requires `Authorization: Bearer` or `?token=`. `--cache-dir` keeps finished slices (2 GiB in `serve`). |
| `calibrate` | `pa`, `flow`, `temp`, `retract` towers. |

`serve` uses `tiny_http`. One thread per request, so a cancel arrives while a slice is still planning (`main.rs`, `serve`). A bind that is not loopback and has no token prints a warning that anyone who can reach the port can submit meshes and download G-code (`open_bind_without_auth`).

Routes that exist today:

| Route | Body | Used by |
| --- | --- | --- |
| `GET /api/health` | `{ok: true}` | CI bench job |
| `GET /api/strategies` | strategy card from toughness, layer height, line width, max volumetric | UI |
| `POST /api/mesh` | a `SliceRequest`; returns a mesh preview | UI load |
| `POST /api/slice` | `SliceRequest` JSON; synchronous `slice_payload` | fallback when jobs are absent |
| `POST /api/jobs` | same body; `202` and `{"id"}` | `src/ui/slice-job.ts` |
| `GET /api/jobs/{id}` | `{id, stage, done, total, fraction, status}` | poll |
| `GET /api/jobs/{id}/events` | SSE of those snapshots | follow |
| `GET /api/jobs/{id}/result` | the slice JSON once; then 410 | the UI |
| `POST /api/jobs/{id}/cancel` | per-job cancel | the UI's Cancel |
| `POST /api/cancel` | `cancel_all()` | supersede everything |
| `GET /api/gcode/{token}` | raw G-code text when `includeGcode` was false | playback and export |
| `POST /api/model/tree` | one history-tree call | Model mode |
| `POST /api/pareto` | several strategies | comparison |
| `POST /api/calibrate/{pa,flow,temp,retract}` | calibration request | towers |

`SliceRequest` is `crates/lime-slice-core/src/slice.rs`. Fields are camelCase. A one-object request carries `filename`, `dataB64` or `meshRef`, `pose`, layer and strategy fields, and an optional `printer`. A plate sends `objects` instead. `docs/mesh-refs.md` is the mesh-id contract: the id is the SHA-256 of the bytes, an unknown `meshRef` is HTTP 409 with `code: "unknownMeshRef"`, and the in-memory store is capped at 512 MB.

`includeGcode` defaults to true, which puts the whole file in the JSON. The UI sends `includeGcode: false` (`src/app/slice-run.ts`). `park_gcode` in `main.rs` then stores the text under a numeric token and, when the map already holds more than six entries, clears the map before inserting. A client that does not copy the text out immediately will lose it. `GET /api/gcode/{token}` is answered by `text_response`, whose `Content-Type` is `application/json` even though the body is the G-code itself.

Job results are not a queue. `crates/lime-slice/src/jobs.rs` keeps eight job entries and only the newest finished body. A later success marks the previous body `Released` (410). The first read consumes it (410 "result already read" after that). `docs/slice-progress.md` is the progress model: stages `load`, `cut`, `part`, `travel`, `supports`, `assemble`, `emit`, with labels in `src/ui/stage-labels.json`. A newer `Job::start` stales an older slice. Cancel is checked at stage and layer boundaries, not inside one Clipper call. A cancelled slice is not cached.

The desktop shell does not speak this HTTP API. `src-tauri/src/lib.rs` registers `slice_model`, `cancel_slice`, `gcode_text`, `preview_mesh`, `model_tree`, `strategies`, `pareto_model`, the four `calibrate_*` commands, `save_text_file`, and `prusa_link_http`. `slice_model` calls `slice_payload_watched` and emits `slice-progress`. `model_tree` calls `lime_model_load::tree` off the UI thread. The slice cache lives under the app cache dir. There is no command that returns a screenshot.

### Project, plate, machines, settings

`.lime` is JSON text. `src/project-codec.ts` (`encodeProject`, `decodeProject`, shared with the app) writes version 4, always a plate, with its binary records (`mesh`, `brep`, a root STEP) gzipped: each keeps `name`, `byteLength`, and `hash` and holds its bytes as `encoding: "gzip+base64"` and `data`, in place of `bytesBase64` (the contract is in `docs/step-modeler.md`). A version 3 file, a version 2 file whose `brep` is STEP, and a version 1 file still open; version 1 migrates by wrapping the mesh as object id `part`. The file embeds mesh bytes (the `mesh` record, `bytesBase64` before version 4), placement (`orient` as nine numbers, `scale`, `centered`, `offset`, `stepTolerance`), `settings` (`PresetSettings` in `src/presets.ts`), `profile` (`PrinterProfile` in `src/profiles.ts`), support edits, optional overrides, paint, reinforcement, `modelTree`, `brep`, `workplane`, and `modelTools` for joins whose tool left the plate. A damaged tree is dropped and the part still opens. Bytes already in the file are not repeated on a root STEP (`shareRootSteps`).

The machine library is not a file the engine reads. `src/ui/machine-library.ts` keeps printers, filaments, and a nozzle in `localStorage`, version 3, and can import or export `.limemachine.json`. Built-ins are Lime 220, Lime 300, Lime 180, Generic belt 45°, and Ideaformer IR3 V2, plus PLA, PETG, ABS, and TPU. The slice request's `printer` is the numeric profile only: nozzle, temperatures, bed, volumetric cap, accel, density, cost, pressure advance, linear advance, fan, and Klipper limits when the firmware is Klipper. Start G-code, end G-code, host, and API key stay off that request. A belt printer also sends `belt`.

Settings profiles are `.limeprofile.json`, version 1 (`src/ui/settings-profiles.ts`): a name, a `PresetSettings`, and a level `simple`, `advanced`, or `expert`. They live in `localStorage` as well.

Placement on the bed is `docs/plate-placement.md` and `src/mesh-place.ts`. X and Y are the bounding-box centre. Scale is one percentage, 10 to 400, and it changes the part frame, so it re-slices. There is no per-axis scale and no Euler readout for the bed turn. Model mode has a second placement, `modelPose`, in the shared model space (`docs/step-modeler.md`, "Model space"). The two must not be mixed in one tool.

### Model history

`lime-model-load` does not link Open CASCADE. It `dlopen`s `lime_model_occt` (`liblime_model_occt.so`, `.dylib`, or `.dll`) from `LIME_OCCT_BRIDGE`, next to the executable, or from the installer's `occt/lib` (`crates/lime-model-load/src/lib.rs`). If the bridge is missing, Model stays off and the slicer still starts. Since 2.6.1, the MCP addon registers the loader’s optional OCCT STEP mesher before serving requests. Preview and slicing both use it, including direct STEP imports and old STEP plate meshes. The core stays OCCT-free; truck remains the fallback when OCCT is absent. Import errors from a selected OCCT backend are returned rather than remeshed with truck. See `docs/step-modeler.md`, "STEP import for slicing". OCCT is LGPL-2.1 plus the Open CASCADE exception (`third_party/occt/NOTICE.md`).

Every Model call is one JSON object through `lime_occt_tree`. `call` is `open`, `apply`, `probe`, `edit`, `goto`, `drop`, `close`, `distance`, or `export`. The table in `docs/step-modeler.md` ("History tree (engine)") is the contract. `src/model-request.ts` is the client that builds those objects, and the tests pin them.

An op is one of (`src/model-tree.ts`):

| `kind` | Fields that matter | Feasibility |
| --- | --- | --- |
| `boolean` | `op` of `fuse`, `cut`, or `common`, plus a primitive | kernel `probe` |
| `hole` | `origin`, `axis`, `radius`, `depth`; optional `through`, `counterboreRadius`, `counterboreDepth` | kernel `probe` |
| `split` | `origin`, `normal` | numbers: the plane must sit in the solid (`splitNote`) |
| `fillet`, `chamfer` | `edges` (index, or `{index, mid, lengthMm}`), `size` | kernel `probe`; needs an edge |
| `scale` | `factor` | numbers; the drag range is 0.1 to 20 (`src/model-drag.ts`) |
| `unify` | none | faces and edges the earlier steps left on one surface or curve become one (`ShapeUpgrade_UnifySameDomain`), so a fillet or chamfer can cross an old seam. Booleans, pockets and bosses already do this; an extrude, revolve, loft or join does not. Face history runs through it (a merged face keeps its first parent face's step). On a 400-face plate it took 0.3 s, a third of one boolean, so it is a step you ask for, not an automatic one. Not allowed inside a group |
| `join` | `op`, `tool` (other object's key and node), `relative`, `keepTool` | kernel, and a missing tool tree is `missingTool` |
| `root` | a primitive, only as the child of the root | the engine's own size sentences |

Primitives are `box`, `cylinder`, `sphere`, `cone`, `torus`, `wedge`, `polygon`, and `tube` (`src/model-primitive.ts` and the table in `docs/step-modeler.md`).

`probe` returns `{ok: true}` or `{ok: false, error, maxMm?}`. A probe that works is kept, and the matching `apply` commits that shape. Apply stays off in the UI until the probe passes (`probeAllowsApply` in `src/model-feasibility.ts`). That is the rule this server has to keep: check, then apply. Split and scale are not in `PROBED_TOOLS`; they are refused from the numbers alone, with sentences such as "This solid is too thin to split." and "This solid is too thin to split on this plane."

A reply is `format: "lime-solid-2"` with base64 triangle and edge buffers. Those buffers are megabytes. The small fields are `volumeMm3` (the quick measure), `solid`, `faces` (`areaMm2`, optional `normal`), `edgeLengths`, and `fingerprint`. The exact volume is a separate tree call, `exactVolume` `{key, node}`, read by `model_describe`, `model_mass`, `model_check`, and the Part card. An apply reply keeps the quick `volumeMm3`. The client rejects a reply whose format is not `lime-solid-2` (`src/model-reply.ts`). Tree calls hold one lock for the whole call (`docs/step-modeler.md`).

Undo and redo are client-side walks of the tree (`undoTarget`, `redoTarget` in `src/model-tree.ts`). The engine sees them as `goto`. Edit step forks; it does not rewrite a node (`edit`). Delete branch is `drop`, and the root cannot be dropped.

Chord tolerance for a Model tessellation is the plate's `stepTolerance`. The UI default is `STEP_TOLERANCE_DEFAULT = 0.05` in `src/app/state.ts`. The slicer's `STEP_TOLERANCE_DEFAULT_MM` in `crates/lime-slice-core/src/step.rs` is the same 0.05. The comment on `SliceRequest::step_tolerance_mm` still says 0.1 mm; the constant is what the code uses. STL and 3MF ignore it.

### Workplane, measure, and the two places

A workplane is `{source, origin, turn}` on the plate object, in the part's own frame. `source` is `global`, `bed`, or `face`. Global is not stored. It is not a history node and it does not move the mesh. Hole origin, boolean origin and turn, and split's X, Y, Z are typed in U, V, W when a frame is set, then baked by `toSolidOp` (`docs/local-workplane.md`). A curved face is refused. "Print with W up" is the one button that changes `orient`.

Measure is `distance` on two picked topology ids, or two points in the UI. It has no Apply. Place in Model mode writes `modelPose` and has no Apply. Prepare's place writes the bed offset and `orient`.

### G-code the app actually saves

The engine file and the exported file are not the same bytes.

`emit_gcode` (`crates/lime-slice-core/src/gcode.rs`) writes the toolpath, a comment header that starts `; generated by Lime Slice — FDM strategy blender`, heating, `G28`, and a footer `; TIME:… FILAMENT_MM:… FILAMENT_G:…`. The footer grams use the engine default density 1.24 g/cm³. The request does not carry density or cost (`docs/mesh-refs.md`).

Export and Send then run `printableGcode` (`src/app/files.ts`):

1. `withFooterGrams` (`src/estimate.ts`) rewrites `FILAMENT_G` from the filament diameter and density.
2. `withPrintMeta` (`src/print-meta.ts`) replaces the engine's first line with `; generated by Lime Slice ${version} on ${date} at ${time}`, adds footer estimate lines, and inserts `M73` from per-layer seconds. The clock is `new Date()` at export.
3. `withMachineGcode` (`src/machine-gcode.ts`) splices the printer's start and end text. Blank text, and the old stock comments, leave the engine file unchanged. The IR3 V2's start block owns homing (`startOwnsHoming`) and is not empty.

`tools/golden.sh` hashes the CLI's engine file for six configs (`speed`, `tough`, `region`, `grid`, `tree`, `adaptive`) over `samples/*.stl` and `samples/*.3mf`, skipping `dragon_2_5.stl`. `tools/golden_ab.sh` compares two such runs. That hash is the deterministic toolpath. It is not the exported file, because of the timestamp and because the CLI does not splice start G-code.

3MF export is `encode3mf` in `src/mesh-place.ts`: a mesh, not a slicer project. A foreign 3MF (Prusa, Orca, Bambu, Cura) contributes its mesh only, and the UI says so (`src/foreign-3mf.ts`).

### What an MCP server can reuse, and what is missing

Reuse without an engine change:

- `slice_payload` and the job, cancel, and progress routes.
- `lime_model_load::tree` and the nine `call` names.
- `.lime` read and write (`decodeProject`, `encodeProject`, over `parseProject` and `serializeProject`). A save may add optional `thumbnail` and `summary` fields, written first. They do not change the version. `docs/lime-explorer-preview.md` is the rule. `project_save` draws the thumbnail. Autosave does not.
- The built-in printer and filament tables, and `.limemachine.json` / `.limeprofile.json`.
- The TypeScript that already builds tree requests, bakes workplanes, words warnings, and post-processes G-code.
- `tools/golden.sh` as the byte-identity check of the engine file.

Gaps:

- There is no session. The engine holds meshes, trees, parked G-code, and jobs. It does not hold a project, a plate, or which node is current. That state is the UI's (`src/app/state.ts`, `src/app/model-trees.ts`).
- There is no image. Preview layers are polylines in the slice JSON. The 3D view is Three.js in the page (`src/view3d.ts`). Nothing renders a PNG.
- There is no "list edges" route. Edge identity is inside the `lime-solid-2` reply the client already asked for.
- Printer send exists only as `prusa_link_http` inside the desktop process (`src-tauri/src/prusa_http.rs`). It allows a fixed set of Prusa Link, Moonraker, and OctoPrint paths. The page `fetch` is not used for `http://` because of CORS.
- The machine library and settings profiles are `localStorage`. A headless process does not have them until it reads a file or ships the built-in tables.
- `serve` and the desktop in-process engine are two processes. They do not share mesh ids or tree keys.
- App export is not a pure function of the slice until the clock is pinned.

## 3. Architecture

### Options

**(a) A standalone server that links the engine.** A new binary, Rust or TypeScript-plus-native, calls `slice_payload` and `lime_model_load::tree` in-process. No HTTP hop. It still needs a session layer, because those functions do not store a plate. A Rust server would use `rmcp`. A TypeScript server would need a native binding that does not exist today.

**(b) A server that speaks `serve`.** The MCP process is a client of `lime-slice serve` on `127.0.0.1` with a token. It owns the project, the plate, and the history handles. It sends the JSON the UI already sends. No change to `lime-slice-core` or `src-tauri`.

**(c) MCP inside the running desktop app.** New Tauri commands, or an MCP endpoint in the webview process, mutate `state` so the window updates live. The LLM only works while the app is open. Golden tests would need a window, or a second headless path that can drift from this one.

**(d) Hybrid.** The headless core is (b). A later, optional bridge mirrors the same session into the open desktop app. The tool names do not change. The app is not required for slice, export, or CI.

### Comparison

|  | (a) in-process | (b) `serve` sidecar | (c) inside the app | (d) hybrid |
| --- | --- | --- | --- | --- |
| Engine crate edits | A new binary that links `lime-slice-core` and `lime-model-load` | None | None in the slicer; new desktop commands | None until the bridge |
| Matches the app's exported G-code | Only if it reimplements `printableGcode` | It can call the existing TypeScript | It is the app | Same as (b), and the bridge shows that result |
| Matches `tools/golden.sh` | Yes, if the request body matches the CLI | Yes, if the request body matches the CLI | A different entry (`slice_model`) of the same function | Same as (b) |
| Headless CI | Yes | Yes | No | Yes |
| User sees edits live | No | No | Yes | When the bridge is on |
| OCCT | `dlopen` in the MCP process | `dlopen` inside `serve`, as today | Already loaded when Model is on | `dlopen` inside `serve` |
| Where session state lives | The MCP process | The MCP process; the engine keeps meshes, trees, jobs | The app's `state` | The MCP process, optionally mirrored |
| Long slice | In-process watch | `POST /api/jobs` plus SSE, which already exist | `slice-progress` events | Jobs, then the bridge |
| Failure if the GUI is closed | Still slices | Still slices | Stops | Still slices |
| Second copy of request building | Easy to drift if written in Rust | Avoided by importing `src/` | None | Avoided |

### Recommendation

The recommendation below was a private `lime-slice serve` child. The implementation uses the TypeScript session and the same `src/` imports, and links the engine in-process instead of that child. See **Implementation status** for why.

Build (d), and build it as (b) first. The MCP server is a TypeScript process. It spawns `lime-slice serve` on `127.0.0.1` and an ephemeral port, with a random bearer token, and talks only to that child. It imports the modules that already define the wire and the export:

- `src/model-request.ts`, `src/model-tree.ts`, `src/model-feasibility.ts`, `src/workplane.ts`, `src/model-plane.ts`, `src/model-space.ts`
- `src/project.ts`, `src/presets.ts`, `src/profiles.ts`
- `src/ui/machine-library.ts`, `src/ui/settings-profiles.ts`
- `src/machine-gcode.ts`, `src/print-meta.ts`, `src/estimate.ts`, `src/app/mesh-warning.ts`, `src/slice-action.ts` (`inAirWarning`, `coverageWarning`)
- `src/engine-wording.ts`, `src/app/model-error.ts`

Those imports are the way the exported file stays the app's file. Rewriting them in Rust would be a second slicer UI. The engine stays off the change list, which is the standing preference. Desktop stays the product a person uses; the live bridge is a later phase, not a requirement for the first slice.

(a) is the right later move only if the extra process shows up in measurements. The protocol to delete then is the HTTP hop, not the tool schemas. (c) alone is a poor CI target and a poor fit for "slice this file" when the app is not open.

```mermaid
flowchart TB
  Client[LLM client stdio]
  Mcp[lime-mcp TypeScript session]
  Serve[lime-slice serve 127.0.0.1 ephemeral port plus token]
  Core[slice_payload]
  Tree[lime_occt_tree]
  Disk[workspace directory]
  Client --> Mcp
  Mcp -->|SliceRequest and tree JSON| Serve
  Serve --> Core
  Serve --> Tree
  Mcp -->|G-code 3MF and lime writes| Disk
  App[Desktop app optional later]
  Mcp -.->|mirror session| App
```

```mermaid
sequenceDiagram
  participant L as LLM
  participant M as lime-mcp
  participant S as lime-slice serve
  L->>M: mesh_import path
  M->>S: POST /api/mesh
  S-->>M: preview and meshId
  M-->>L: object handle and size
  L->>M: machine_select lime-220 lime-pla
  L->>M: slice_start
  M->>S: POST /api/jobs includeGcode false includePreview false
  S-->>M: 202 id
  loop until done cancelled or error
    S-->>M: SSE stage fraction
    M-->>L: notifications/progress
  end
  M->>S: GET /api/jobs/id/result
  M->>S: GET /api/gcode/token
  M-->>L: seconds grams warnings
```

### Transport

Default is stdio. The client starts the process. Nothing listens.

Optional streamable HTTP stays on `127.0.0.1`. It requires a bearer token, the same rule as `serve`: a non-loopback bind without a token is refused at startup, not warned and opened. CORS is not a feature. There is no remote multi-user mode.

The child `serve` is not the port 43118 a developer may already be using. The MCP process picks a free port and passes `--token`. It does not read `LIME_SLICE_TOKEN` from the user's environment into the child unless that is the operator's own `serve` and they pointed `LIME_MCP_SERVE` at it. Sharing a `serve` with the Vite UI mixes mesh stores and tree locks. The default is a private child.

Negotiate the MCP protocol version the client offers. The server speaks `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25` and `2026-07-28`. A 2026-07-28 client carries the revision in each request's `_meta` and can call `server/discover`. A client that declares tasks gets a slice, an export or a long run as a native task, and `tasks/get` reports its progress. A client on an older revision, or one that does not declare tasks, still gets a job, and `slice_wait` returns it. `POST /api/jobs` is still the long-running slice underneath.

### Session and handles

The shipped stdio server has one default session per connection. Hosts that share a connection among agents can open independent private sessions with `session_open`. Each returns a connection-local UUID and a workspace path. Use `call {session, tool, args}` to address one, including for `plan_run`, `session_info`, `slice_wait` and `slice_cancel`. Direct tool calls and resources address the default session. `session_close {session}` refuses a busy session and flushes its autosave before releasing it. Unknown or closed handles are refused. See [parallel agents](mcp-setup.md#parallel-agents) for an example and the automatic per-process option.

The session holds:

- the plate, as the in-memory form of a `.lime` version 2 document
- mesh bytes and the `meshId` from the last reply
- one Model tree per object, keyed the way `src/app/model-trees.ts` keys them, plus `current` and `committed`
- the workplane per object
- the selected printer, filament, nozzle, and settings profile
- the last slice job id, the copied G-code, and a content hash
- the workspace root

Handles returned to the model are short strings: `obj_1`, `node_4`, `job_3`, `gcode_1`. They are not mesh ids and not file paths. The model never receives `dataB64`, `positions`, or `edgePoints`.

A forgotten engine (restart of `serve`) answers `{error: "unknown"}` on a tree call and `unknownMeshRef` on a slice. The server repeats the UI's recovery: send `dataB64` once, and `open` the tree with the saved nodes (`docs/step-modeler.md`, "A forgetful engine"). That retry is internal. The tool result says the engine restarted and the retry worked, or it says the retry failed.

### Concurrency

Each private session runs in its own Node process (`mcp/client-sessions.ts`). It has independent Model and slice workers, plate, undo, drafts, settings, job handles and recipe checkpoints. The parent forwards progress and cancellation over IPC and routes native tasks back to the worker that issued the task UUID. Closing the transport ends the private sessions. Builds retain the shared lust cache and daemon described below. Each process leases its own build slots, so a cold compile can queue while the programs and native modeling run independently.

Private processes create fresh `sessions/lime-session-*` subdirectories under the configured workspace. Their projects, exports, autosaves and writable plugin libraries stay there. On close or disconnect, only an empty private directory is removed. After the last autosave, `session_close` returns the `workspace` and a sorted `files` list of absolute paths to regular files beneath it, skipping links; a folder of more than 12 files, a film's frames say, is one line with their number. The common workspace supplies inputs, and the original plugin library is available as an extra read-only library. The normal rules for reading external meshes and projects still apply. This separates work for cooperating local agents. It does not sandbox untrusted clients. Private processes neither send snapshots to the single desktop plate nor open the desktop app.

While a plan or script runs on one plate, conflicting calls there return `job-running`, including during compilation before the call has detached. The usual progress, status and cancellation calls remain available. No guard is shared between plates.

One slice runs at a time in a session. A second `slice_start` returns a refusal that names the running job, unless the call sets `cancelRunning: true`. That is stricter than the engine. `Job::start` and `POST /api/cancel` stale whatever else is in that process (`docs/slice-progress.md`). The private child makes the stricter rule safe. Sharing a `serve` with the UI would let the UI's auto-slice cancel the model's job, which is a reason not to share it.

Model calls are serial. The bridge lock already serialises them. The server sends one at a time and keeps their order, because a reply can be for a call that is no longer current (`docs/step-modeler.md` describes the UI's handling of a late jump).

File writes are serial per session.

### Long slices and cancellation

`slice_start` returns as soon as `POST /api/jobs` returns 202. Progress notifications use the stage label from `src/ui/stage-labels.json` and the `fraction` from the SSE event. `slice_wait` blocks until `done`, `cancelled`, or `error`, and is what a script uses. A client that can take progress uses `slice_start` and then `slice_wait`, or `gcode_summary` once the job is done.

Cancel calls `POST /api/jobs/{id}/cancel` for that job only. It does not call `POST /api/cancel`.

The server copies the G-code out of `GET /api/gcode/{token}` before it starts another slice. `park_gcode` drops the map once it holds more than six texts.

### Determinism

The engine G-code for a given `SliceRequest` is what `tools/golden.sh` hashes. The MCP path produces those bytes by sending that request with `includeGcode: true` and taking the `gcode` field, or by taking the parked text, which is the same string.

The JSON envelope is not stable: `slicedAtMs` and `fromCache` are added in `slice_payload_watched` (`crates/lime-slice-core/src/slice_cache.rs`). Compare G-code bytes, not the envelope.

The exported file matches the app only when the post-process matches `printableGcode` and the clock is supplied. Tests pass a fixed `now`. A real export writes the real clock, so two exports of the same slice differ in the generated-by line. The toolpath below that line matches. Section 6 splits these two checks on purpose.

STEP chords must be the same number on both sides. Use 0.05 unless the project stored another `stepTolerance`.

Layer-parallel planning is already required to keep G-code order stable; `tools/golden_ab.sh` is the existing proof. The MCP server adds no planner.

## 4. Tool surface

Names below are the proposed MCP tools. They are not engine routes. Each one maps to routes and functions that exist, or it is marked as a later phase that needs new UI code and still no slicer change.

Shared result rules:

- A tool that did its job returns `{ok: true, ...}`.
- A feasibility refusal or a slice that finished with warnings returns `{ok: false, code, reason}` or `{ok: true, warnings}` as specified (codes: "Refusal codes" below). The `reason` is a sentence a person can read. It is not an MCP protocol error.
- An MCP protocol error is only a dead engine, a path outside the workspace, a schema miss, or a missing OCCT bridge.
- Lengths are millimetres. Angles are degrees. Time is seconds. Mass is grams.
- Lists take `cursor` and `limit` (default 20, max 100) and return `nextCursor` when more remain.
- No tool returns a triangle soup. `debugMesh: true` is rejected unless `LIME_MCP_DEBUG_MESH=1`, and even then the mesh is a workspace file, not a tool result.

### Refusal codes

Every refusal is `{ok: false, code, reason}`. `reason` is the sentence a person reads, unchanged. `code` is a short stable kebab-case word from the registry in `mcp/refusals.ts`, so an agent can branch on it instead of matching text. `next` is added only where one call is the obvious way on (`plate_list` for an unknown object, `slice_start` before a read of a slice, `model_probe` before an apply), as a sentence naming the call. Other fields (`object`, `failedStep`, `where`, `job`) are the call's own and stay as they were. A refusal that reaches the reply with no code of its own gets `refused`. `tools/list` does not change: this is reply data. `mcp/refusals.test.ts` keeps this list and the registry in step and checks that every `ok: false` in `mcp/` goes through `refuse()` or carries a `code`.

- `no-object`: The handle names no object on the plate.
- `no-mesh`: The plate has no mesh or part to act on yet.
- `plate-empty`: The plate holds no objects.
- `no-assembly`: The part is in no assembly, or the named assembly does not exist.
- `bad-placement`: The parts cannot be joined or placed that way (not on the plate, different assemblies, itself).
- `bad-assembly`: The assemblies cannot be selected or merged as requested.
- `no-contact`: A joint driven until contact touched nothing within the range searched; nothing moved.
- `nothing-to-undo`: The plate history has nothing to undo.
- `nothing-to-redo`: The plate history has nothing to redo.
- `single-shell`: The mesh is one shell, so there is nothing to split.
- `arrange-needs-two`: Arrange needs at least two objects.
- `not-sliced`: The call reads a slice and none has been made (or no tree-support slice).
- `stale-slice`: The slice no longer matches the plate or its settings; slice again.
- `slice-running`: A slice is already running; cancel it or wait for it.
- `slice-failed`: The slicer ended with an error.
- `slice-lost`: The slice job is gone (restart or unknown handle).
- `cancelled`: The call or the wait was cancelled.
- `job-running`: The tool is still running in the background as a job.
- `job-failed`: The background job ended with an error.
- `bad-clock`: The clock value is not a time.
- `layer-missing`: The layer has no paths or is out of range.
- `bad-view`: The view, colours, section or highlight of a render are not valid.
- `bad-argument`: An argument has the wrong shape or value; the reason says what it takes.
- `missing-argument`: A required argument is missing.
- `conflicting-arguments`: Two arguments that exclude each other were both given.
- `out-of-range`: A number is outside the range the tool takes.
- `bad-action`: The action or kind is not one the tool knows.
- `bad-expression`: A parameter or number expression does not evaluate.
- `bad-name`: A name or id is not in the form the tool accepts.
- `bad-frame`: The frame or workplane is wrong for this call.
- `bad-region`: A region or volume is malformed or touches nothing.
- `unknown-topic`: A guide topic or op kind is not known.
- `model-unavailable`: The part has no editable Model solid (a mesh, or its history is not open).
- `no-history`: The object has no Model history.
- `solid-unreadable`: The solid or step solid could not be read back from the kernel.
- `mesh-not-solid`: The call needs a B-rep solid and the part is a mesh.
- `step-not-found`: The step handle is not in the history.
- `step-kept`: The step cannot be dropped from the history.
- `history-start`: The model history has nothing to undo or redo.
- `commit-failed`: The part's open Model history could not be committed to the plate.
- `not-printed`: The part, or every part on the plate, is set to Don't print, so there is nothing to slice or write.
- `open-sheet`: A plate object is an open sheet, not a solid: it is not sliced or exported until it is thickened or sewn shut.
- `step-guard`: A guard caught a step that removed too much of the solid or only touches an edge; the step was taken back.
- `bad-op`: The op is malformed or cannot be baked into a step.
- `bad-anchor`: An anchor label or reference does not resolve.
- `not-probed`: The edit was not probed first; probe it, or pass probe: true.
- `kernel-refused`: The modeling kernel refused the op; the reason is its plain-language error.
- `does-not-fit`: The op does not fit the solid (a check failed).
- `face-not-found`: The face is not on this solid.
- `curved-face`: The face is curved, so it has no plane to use.
- `needs-solid-tool`: The tool part has no solid yet.
- `rebuild-refused`: The rebuild could not run (not built by model_build, base differs).
- `build-failed`: A build or rebuild did not complete.
- `export-failed`: The solid, assembly or pieces could not be exported.
- `model-runaway`: The modeler stopped or did not answer; histories are rebuilt on next use.
- `split-refused`: The split to print or coupon request cannot be planned or run.
- `bad-coupon`: The calibration coupon request is not valid.
- `wrong-kind`: The op kind is not the one this call takes.
- `paint-limit`: The paint or reinforcement limit is reached.
- `no-paint`: There is no paint inside the region.
- `no-support`: No support tree is at that point.
- `no-override`: The override is not on the plate.
- `no-action`: There is no layer action at that height.
- `outside-part`: The range or volume does not touch the part.
- `bad-setting`: A setting key or value is not valid.
- `nothing-changed`: No setting changed.
- `no-printer`: No printer and filament are chosen.
- `unknown-machine`: The printer or filament is not in the library.
- `host-not-stored`: The server stores no printer host or key.
- `bad-fits`: The measured-fit rows are not valid.
- `bad-machine-file`: The machine file or settings text could not be read.
- `bad-tower`: The calibration tower cannot be built that way.
- `blend-failed`: The blend comparison did not run.
- `no-blend`: No blend comparison has run yet.
- `recipe-unavailable`: The lust compiler or the recipe crate is not installed here.
- `recipe-compile`: The recipe did not build; the diagnostics say why.
- `recipe-failed`: The recipe ran and failed, or a rebuild after it did.
- `recipe-query`: lust has no answer about that position of the recipe.
- `animation-refused`: The animation could not be built, run or sampled.
- `motion-refused`: The motion run cannot be set up: the assembly, the drive or the escapement is outside what the dynamics model covers.
- `recipe-commit`: A recipe's result could not be committed to the plate.
- `recipe-source`: The recipe source or data file is missing, too large or unreadable.
- `plugin-not-found`: No plugin of that id is in the library or the project.
- `plugin-invalid`: The plugin file does not parse, build or follow the rules.
- `plugin-write-failed`: The plugin file could not be written, exported or read back.
- `plugin-unsupported`: The plugin records a recipe API newer than this app's; nothing was built and its parts are kept.
- `plugin-api-retired`: The plugin records a recipe API major this app no longer ships; nothing was built and its parts are kept.
- `preset-not-found`: No preset of that name for the plugin.
- `preset-invalid`: The preset is malformed or no longer fits the plugin.
- `ingredient-not-found`: No ingredient of that name is kept.
- `ingredient-invalid`: The ingredient is malformed or does not build alone.
- `ingredient-write-failed`: The ingredient could not be written.
- `lesson-not-found`: No lesson of that id.
- `no-draft`: No run of that recipe is kept in this session.
- `stale-draft`: A newer dry-run source differs from the last applied recipe.
- `recipe-data-missing`: The recipe data file is not in the workspace.
- `bad-path`: The path is outside the workspace or not a name the tool takes.
- `file-not-found`: The file was not found.
- `file-too-large`: The file or answer is over the size limit.
- `too-many-triangles`: The SketchUp file places more triangles than an STL at the file cap can hold; placed and limit give the numbers.
- `no-faces`: The SketchUp file has no faces to print (lines, text or images only).
- `unreadable`: The file could not be read: damaged, or not the format its name says.
- `project-unsaved`: Opening or creating would drop work that cannot be brought back.
- `project-exists`: A project of that name is already in the workspace.
- `project-changed`: The project changed on disk since it was opened.
- `project-damaged`: The project file or a mesh in it is damaged.
- `project-name`: No free project name is left in the workspace.
- `no-study`: No study is set up; call sim_setup.
- `bad-fixture`: A fixture (hold) is malformed.
- `bad-load`: A load is malformed.
- `bad-target`: A study target or constraint is malformed.
- `bad-beam`: The beam size or build direction is not valid.
- `no-card`: The material card is not in the library.
- `bad-card`: The material card values are not valid.
- `open-mesh`: The mesh is open, so it has no interior to mesh.
- `solver-unavailable`: The stress solver is not built or not in this engine.
- `solve-failed`: The stress solve did not finish.
- `bad-sweep`: The sweep variants are not valid.
- `bad-field-query`: The field query (points, box, face, stride) is not valid.
- `no-load`: The study has no load or nothing is held.
- `bad-representation`: The study representation or reslice option does not apply here.
- `bad-wall`: The wall to rib is not given, matches no face, or could not be read as a wall.
- `off-wall`: A hold or load given to ribs_plan cannot be put on the picked wall; the plan was not made in its place.
- `bad-zone`: A rib zone is malformed or names an object that is not on the plate.
- `bad-goal`: A rib goal is not one of stiffer, maxDeflectionMm, budgetMm3, budgetG or balanced.
- `rib-plan-failed`: The rib planner did not start or did not finish.
- `rib-plan-lost`: The rib plan's job is gone or is not a finished rib plan.
- `stale-rib-plan`: The part changed since the rib plan was made; plan again.
- `bad-rib-plan`: A rib plan given to ribs_apply cannot be built.
- `bad-study`: The verify study could not be set up from the plan.
- `plan-cancelled`: The plan was cancelled before a step.
- `plan-step-failed`: A step of the plan failed or was refused.
- `plan-reference`: A step reference in the plan names nothing.
- `app-refused`: The running app did not open the file.
- `app-not-installed`: Lime Slice is not installed on this machine.
- `app-not-started`: Lime Slice did not start.
- `tandem-unavailable`: The Tandem desktop context is unavailable or incomplete.
- `tandem-conflict`: The desktop and MCP session do not share the required baseline.
- `tandem-busy`: A desktop or MCP operation must finish before the pull.
- `tandem-unsupported`: The desktop changes include a kind Tandem cannot yet import.
- `refused`: A refusal that no specific code covers; read the reason.

### Project and plate

| Tool | Maps to | Returns |
| --- | --- | --- |
| `session_info` | nothing on the engine | version of the server, engine `/api/health`, whether the OCCT bridge loaded, workspace root, printer-send gate, and `tandem` (`bridge: connected` or `absent` with why, the window's context and receipts) |
| `project_open` | `parseProject` | `project` handle, object handles, names, and any `unreadHistory` |
| `project_create` | empty version-2 plate | `project` handle |
| `project_save` | `serializeProject`, write under the workspace | path and byte length; `sections`, the bytes of each part of the file (`meshes`, `modelHistory`, `recipes`, `fonts`, `thumbnail`, `settings`, `other`; a part that is empty is left out; `saveSections` in `mcp/session/project.ts`); when the save replaces the file the project was opened from or last saved to, and that file is the same version, `shrank` and `note` name a section that is more than 5 % and 4 KB smaller than in the file it replaced; `warnings` and `uncommitted` name an object whose current step would not commit (its mesh does not close): it is saved as it stands, with its whole history, and the plate keeps its last committed mesh (or the kernel's mesh when it has none). In 3.1.0 one such object refused the whole save. |
| `app_open` | `project_save` when no path is given, then the bridge's `open` message or a launch of the installed app with the file | path, `opened` (`bridge` or `launch`), and a sentence; a refusal names where the file is |
| `mesh_import` | `POST /api/mesh`, then the plate add the UI does in `src/app/files.ts`; a SketchUp file is the engine's SketchUp job (`skpStart`, `skpPoll`, `skpCancel`), then the window's Add to plate of its parts (`src/app/skp-import.ts`) | object handle, triangle count, bbox, `meshId`, foreign-3MF note if any; for a SketchUp file one row per part and the counts (below); a STEP file's colours fill each part's colour (`colour`, `colourFrom: "file"`) |
| `model_check {kicad}` | `src/kicad-footprint.ts` (a `.kicad_mod`'s attr, front pads and holes, `F.CrtYd` courtyard and model entry, y negated once, R8) and `src/kicad-check.ts`, on the part or its assembly at its assembled poses (`assembledBox`, `exportFacts`) | `passed`, checks (a) to (g) with `ok` and `text` (`seating`, `pads`, `origin` with the `model_place` call that fixes a turn or move, `colours`, `courtyard`, `modelEntry`), `standoffMm`, `pins` and one-line `verdict`; the leads are the parts named `Pin N`, `Lead N` or `Pad N` when those names cover every lead pad, else found by height (`seating.leadsFrom`, `seating.leadsFromWhy`, and the verdict says which). Named leads pair pad N with Pin N, and a foot on another pin's pad fails the pads row; changes nothing (`docs/plan-kicad-parts.md` section 8, milestone 7). A recipe's `//! kicad: smd\|tht` and `//! footprint:` lines run it at the end of `recipe_run` (`kicad` in the reply). Recipe API 1.27: the recipe call `footprint {path?}` (`s.footprint()`, `s.footprint_file`) answers the same reader's footprint with `file`, `sha256` and `bytes`, in the order of `src/recipe/footprint.ts`; the check then checks the footprint the run read, `recipe_run` lists the files as `footprints {path: {sha256, bytes}}`, and a rerun after one changed warns with both hashes (`docs/plan-kicad-parts.md` section 20) |
| `file_inspect` | the engine's stateless `stepAssembly` and `stepSolids` reads, and the file's text (`src/step-text.ts`) | a STEP file's units, tree, products, instances (4 × 4 matrix, turn and move), solids (volume, box, colour), whole box, seating plane (`minZMm`, `onMinZ`) and `colours` (`per solid`, `some solids` or `none`), without adding it (`docs/plan-kicad-parts.md` D10) |
| `solid_new` | `open` with `primitive` (`newSolidRequest`) | object handle and fingerprint. Phase 2, because it needs the bridge |
| `plate_list` | session | one row per object: id, name, bbox, bed centre, scale percent, off-bed notes from `src/mesh-place.ts` |
| `object_select` | session | the current object |
| `object_place` | Prepare placement: centre X/Y, scale percent 10–400, the existing orient operations (centre on bed, lay flat, a turn about a bed axis) | the new centre and whether a re-slice is required. This is not Model `modelPose` |
| `object_remove` | plate edit | the remaining ids |
| `mesh_close_holes` | `closeHoles` in `src/mesh-check.ts`, then the object's mesh is replaced with an STL of the mended triangles in the frame it already had | `object`, `name`, `changed`, `holes`, `added`, `removed`, `openBefore`, `openAfter`, `nonManifold`, `largestLoopMm`, `skipped`, and a `summary` sentence |

`mesh_close_holes {object, maxLoopMm}` mends cracks where edges meet, removes doubled triangles and loose flaps, and fills every loop of open edges, then replaces the object's mesh. The object keeps its id, name, position and settings. Its paint, support edits, reinforcement and Model solid are dropped, because they belonged to the old triangles; `plate_undo` puts the old mesh back. Edges shared by more than two triangles are not mended; `nonManifold` counts them. `maxLoopMm` leaves a longer loop open and counts it in `skipped`. A mesh with nothing to mend is left as it is and the reply says so.

`mesh_import` accepts `.stl`, `.3mf`, `.step`, `.stp` and `.skp`, which is the Open dialog's list (`src/app/markup.ts`). A `.lime` is `project_open`, not an import. A foreign 3MF adds the mesh and returns the sentence from `foreign3mfMessage`; it does not import that slicer's settings.

`mesh_import {path, pieces: true}` opens a STEP of several solids as one object per solid, the window's Open as N pieces. Without `pieces` the file is one object.

**SketchUp files** (`docs/plan-skp-import.md`, milestone 3). `mesh_import {path: "x.skp"}` adds each top-level group or component as its own part, where SketchUp placed it, in millimetres. Hidden items, items on hidden tags, loose lines, text and images are left out and counted; `hiddenTags: true` brings tagged items in. Faces that point inward are turned. Open edges stay open: `mesh_close_holes` closes them. A part that encloses nothing is set to Don't print. `pieces: false` gives one object. Over 5,368,707 placed triangles the file is refused.

- *How.* The in-process engine runs the same job the window's File > Add to plate runs (`lime_slice_core::skp_job_start`, `_poll`, `_cancel`, exported as `skpStart`, `skpPoll`, `skpCancel`), on a thread of the mesh preview's process. Each part lands as an STL object (`<part>.stl`, the engine's bytes), named as the engine names it and made unique against the plate (`unusedName`), in the first clear shelf slot (`parkClear`, as `addedParts` places them in the window), with Don't print set where it encloses nothing. So the parts, names, flags and counts are the window's. The whole add is one plate step (`Add SketchUp file`); `plate_undo` takes every part back. The parts are not grouped as an assembly, as in the window.
- *Fields.* `path`; `pieces` (default true for a SketchUp file, false for STEP); `hiddenTags` (SketchUp files only, default false; refused for other files); `stepToleranceMm` (refused for a SketchUp file).
- *Reply.* `object` (the first part, selected), `file`, `sketchup` (the version the file records, `{17.0.1}`), `units` when the file names one, `objects` (`[{object, name, triangles, openEdges, turnedFaces?, unturnablePieces?, dontPrint?, bboxMm}]`), `partsInFile`, `joined` (over 200 parts, or `pieces: false`), `placedTriangles`, `turnedFaces`, `dontPrint` (names), `leftOut {hidden, hiddenTags, looseLines, backSides, images, textures}`, `materials`, `unreadRootEntities` when above 0, `label`, and `note`: the window's note (`skpNote`), with `mesh_close_holes` where the window names Close holes.
- *Refusals*, which change nothing: `too-many-triangles` with `placed` and `limit` (counted before any triangle is built, under a millisecond on a nesting bomb), `no-faces` with `looseLines`, `unreadable` (damaged, or not a SketchUp file; the sentence keeps the reader's stage), `cancelled`, `bad-argument` for the wrong option; and for every file `file-not-found` and `bad-path` (an extension the server does not open, over the 256 MiB cap).
- *Long reads.* `mesh_import` is a detachable call already: a read that outlasts the reply time answers with a job, `slice_wait {job}` returns the reply above, and `slice_cancel {job}` sets the engine's cancel flag; the walk stops at its next definition and nothing lands. The stage (`Reading x.skp…`, `Building part 3 of 7…`) is the job's progress.
- *The window.* With the live bridge on, the parts reach an open window as any STL object does, with their names and Don't print. `app_open {path: "x.skp"}` sends a SketchUp file in the workspace to the window, which reads it itself (milestone 2).
- *Proof.* `mcp/skp-import.test.ts`.

`object_place` takes `rotX`, `rotY`, and `rotZ` as absolute angles in degrees, and `turn {axis, degrees}` as a relative one. They are Prepare's turn in words: `rotX` is the window's Turn X field under Turn and align, kept under its older name, and `turn` is one drag of a Turn ring (key R). With `settle: true` after a turn, the part rests on the flat face with the most bed contact when one lies within 12°, as the window's Settle on the bed does, and the reply adds `rotationDeg` and `contactMm2`. `align {to, how}` lines the part up with another object, or with `"bed"`, by the same rules as the Place panel's Align to…, from `src/place-snap.ts` (`alignDelta`). `how` is `flush-left`, `flush-right`, `flush-front`, `flush-back` (the same edge on both), `left-of`, `right-of`, `front-of`, `behind` (touching), `centre-x`, `centre-y`, `centre`, or `on-top` (the base on the other's top). Front is low Y. The bed takes only the flush and centre relations. The move is exact in millimetres, and a part aligned to itself, to an unknown object, or to the bed with a touching relation is refused with a sentence. `align` runs after the other options in the same call, and the call is one undo step (`plate_undo`). `object_select {object, name}` renames the object, and `solid_new` takes `name` for the new solid. A pocket or boss takes `from: "box"` as its default anchor.

`object_place {object, dontPrint: true}` is "Don't print", the switch in the part's row in Prepare (`docs/plan-dont-print.md`). Everything about the bed leaves the part out: `slice_start {scope: "plate"}`, the print-layout 3MF and STL, `plate_arrange`, off-bed and overlap notes, and rules that count parts. Everything about the design keeps it: Model, assemblies, joints, animations, `motion_run`, and the part, assembly and assembled-plate exports. The plate's slice and files name the parts left out in `notPrinted`, and moving such a part does not make the slice stale. A slice of that part alone, or of a plate where every part is switched off, is refused with code `not-printed`. `plate_list` reports `dontPrint: true`, `solid_new` takes the field too, the project file keeps it, and `tandem_pull` brings over a switch the person set in the window. A switch only the person set stays theirs when a later MCP call mirrors the plate. A new spring or reference bearing starts with it on, from `solid_new`, `model_build` or a recipe, and the reply says `dontPrint: true`; `solid_new {dontPrint: false}` makes one that prints. A bearing with `variant: "print"`, a nut and a screw print. No later edit, and no rerun of the recipe, changes the switch.

`object_place {object, material: "steel"}` is "Material", the weight button in the part's row in Prepare (`docs/plan-build-wins.md`, W3): `steel`, `stainless steel`, `brass`, `aluminium`, `glass`, `wood`, `rubber`, `nothing`, a density in g/cm³, or `filament` for the selected one, the default. `model_mass`, `motion_run` and Pose's Mass and Run weigh the part as that. `nothing` is a part for show (a beam of light, a flame): it weighs nothing, and the crossing checks, "Can it go together?", the build steps and their parts list leave it out, while Pose, pictures and animations draw it. The slice's request never carries it, so a current slice stays current. The project keeps it, `plate_list` reports it, `plate_undo` takes it back, and `tandem_pull` brings over one the person set.

The bed orientation is otherwise a matrix plus the named operations, matching `docs/plate-placement.md`.

### Model editing

Phase 2. All of these fail closed with the bridge's own sentence when `lime_model_load` cannot find the library (`crates/lime-model-load/src/lib.rs`).

The numeric path, which is the one MCP can express:

| Tool | Engine `call` | Check before any apply |
| --- | --- | --- |
| `model_describe` | the stored `lime-solid-2` reply | none. Returns volume, `solid`, fingerprint, face page (`areaMm2`, `normal`), edge page (`index`, `mid`, `lengthMm`). No buffers |
| `workplane_set` | none, as today | `face` requires a face index whose normal is present. Curved faces return "Pick a flat face. This one is curved." |
| `workplane_print_up` | none | sets `orient` so W is up, the same as "Print with W up" |
| `model_place` | none | writes `modelPose`. No Apply. Fields are X, Y, Z and Turn X, Y, Z in degrees, the Place panel |
| `model_probe` | `probe` with `preview`, or the local split/scale check | `{ok, reason, maxMm?, metrics}`. See Probe metrics. With `node`, its face and edge selectors, a hole's depth and the checks read that step's solid: the engine shows that step for the probe and the current one again after, and the history does not move (`atStep`). In 3.1.0 they read the current solid. |
| `model_apply` | `apply` | refused unless this session has a passing probe for this node and this op. Split and scale use the numeric check in place of `probe` |
| `model_history` | session tree | paged nodes: id, parent, label from `opLabel`, `current`, `committed`, `broken` |
| `model_goto` | `goto` | moves `current`. Does not move the plate until commit |
| `model_undo` / `model_redo` | `goto` to `undoTarget` / `redoTarget` | no-op with a reason at the root or when redo is empty |
| `model_edit` | `edit` | the same probe rule on the parent. Forks. Returns `built` and `broken`. With `patch` in place of `op` it is the `model_build` that stands for it: `node` is a step label of an object `model_build` made, `patch` sets fields on that step as typed (a dotted key such as `with.w` reaches into a `use` step, `null` removes a field), and the build runs again in place, reusing every step before it. An unknown or ambiguous label, a `kind` change, or a field the kind lacks refuses with a sentence and changes nothing |
| `model_drop` | `drop` | the refusals the history panel already has: root, the plate step, a split piece that is its own part |
| `model_commit` | the UI's lazy commit | plate mesh becomes the shown node, `partScale` reset when the path crossed a `scale`; the plate mesh is an STL of the kernel's own mesh, and the solid is kept beside it as `brep`, in the engine's binary format, as the app keeps them |
| `model_open_mesh` | `sewMesh`, then the tree's `open` of the brep | a mesh part (no history, no solid) gets a solid: its flat faces sewn as drawn, a solid where it closes and a sheet where it is open, at most 100,000 triangles. Nothing is filled. Returns `solid`, `faces`, `freeEdges`, `openings` and a sentence; `plate_undo` takes it back |
| `model_export_step` | `export` | writes a `.step` in the workspace and returns the path and `byteLength`, and what the file holds: `units`, `bboxMm`, `parts` rows (colour, solids, box at the pose written), `minZMm`, `onMinZ`, the `tree` and the `colours` verdict (`docs/plan-kicad-parts.md` section 4) |
| `measure` | `distance`, or two points | `{distanceMm, dx, dy, dz}` in the frame the caller names: `model` or `workplane` |
| `measure {object, to}` | none (`meshDistance` over the two meshes, in the server) | `{gapMm, text, frame: "model"}`: the nearest gap between two parts at their assembled poses, in the app's words ("Nearest gap 0.35 mm."); 0 for meshes that meet or cross |
| `surface_at` | none. A ray on the stored tessellation, or on a mesh object's triangles | `{hit, point, normal, distanceMm, faceIndex?}`. See Looking at the solid |
| `section` | `faceOutline` or `section`; none for a mesh | a flat face's outline or plane cuts as loops in each plane's frame. See Reading real geometry and lattices |
| `model_check` | none. The stored tessellation and the selected machine | printability before slicing. See Looking at the solid |
| `model_mass` | none. The solid's tessellation, or the plate mesh | volume, mass and its source, centre of gravity, principal inertia; about a hinge or a line the inertia, lever arm and pendulum period. See Mass properties |

`model_apply` takes one `op` object, the `ModelOp` union. The server bakes workplane fields into the solid frame with `toSolidOp` before `probe` and `apply`, and stores the baked op, which is what the engine echoes. The tool result shows both the numbers the caller typed and the stored op, so a later edit is not a surprise.

Hole convenience fields, accepted only by `model_probe` and `model_apply` when `kind` is `hole`: `diameterMm` (sent as `radius = diameterMm / 2`), `through` (boolean; the engine stores `through: true` or omits it), and `at: {u, v}` meaning the workplane origin. A missing workplane uses model X and Y and drills along −Z, which is the no-face behaviour in `docs/step-modeler.md`. The server does not invent a face from a click. The caller passes `faceIndex` from `model_describe`.

A committed Model solid's plate mesh is the kernel's own tessellation, written as an STL, and its solid rides beside it as `brep` with the mesh's `meshSeatMm`, which is how the app saves its own Model solids. A `brep` from before version 3 is STEP; the next commit or `project_save` writes it again in the binary format, once, and so does an imported STEP root (the autosave commits nothing, so it keeps them as they are). `project_open` adds `historyNotes` when a saved solid was refused and its history rebuilt. Before 2.5.1 the server kept the STEP as the plate mesh itself, so whatever reopened the project meshed it with the slicer's STEP reader (truck), which turns a loft through closed sections, a sweep, into a sheet hundreds of millimetres across and ignores the trim of some faces: a 57 mm duck opened as a 1.7 m wedge, in the app's view and in what it would slice. Model opens from `brep`. A project saved the old way, a Model solid whose plate mesh is a STEP, takes the kernel's mesh of its committed step when the server opens it and is saved the new way; open and save such a file once through the server to mend it for the app.

### Probe metrics

The engine's probe answers `{ok: true}` and, with `preview`, the built shape's solid reply. The server asks for the preview on every probe, so an ok result carries `metrics`: `before` and `after` as `{volumeMm3, bbox: {min, max}, shellCount}`, and `delta` (volume, bbox corners, shell count). A scale is worked out locally. When the engine sent no mesh, `metrics` holds `before`, `unavailable` (the fields it could not measure), and a `note`, and nothing is guessed. A split probe is in that case. When `shellCount` goes up, `reason` ends with "This leaves 2 separate pieces." and `warning` carries the same sentence. The probe is still ok. A probe at another step (`node`) has no metrics. A refusal has none.

### Looking at the solid

#### One frame for reads and cuts

Every number a Model call reads or answers is in one frame: the frame `model_probe`, `model_apply` and `model_edit` take their numbers in. That is model space, where Model draws the part and where `model_place` moved or turned it; for a part placed with `model_place {frame:"part"}` (an assembly member, by default) it is the part's own frame. `model_describe` (`bounds`, each face's `centre`, `bbox`, `normal`, `axis` and `axisPoint`, each edge's points), `faces_find` and `edges_find` (their rows and their `normal`, `direction` and `nearPoint` filters), `surface_at` (the ray and the hit), `section`, `model_anchors`, and a recipe's `bounds` and `pick_face` all answer there, and each reply names it in `frame` (`"model"` or `"part"`). So a point read from a part is the point a cut at it hits, whether the part was moved, turned, or neither; a part with no pose reads exactly as before. `object_place`, the print position on the plate, changes none of this. `model_check` and the paint tools keep their own frames, as their sections say.

Before recipe API 1.4 the reads answered in the solid's own frame while the cuts took model space, so on a moved part a recipe that measured and then cut missed by the pose. A cut that misses a moved part is refused with a sentence that names the frame and the pose ("Numbers are read in model space, where model_describe, faces_find and surface_at answer too; model_place has the part moved by (209.7, 0, 0) there."); it no longer says "sits at", because there is no offset to add. A face a recipe keeps (`{normal, nearPoint}` in a plugin step's stamp) stays in the part's own frame, so it is found again after the part moves.


`faces_find` lists faces in the frame Model ops are typed in (see "One frame for reads and cuts" below). A face is `plane` when every point of it lies on the plane of its normal; a cylinder, cone or sphere is what Open CASCADE says it is, with its `radiusMm`, its `axis` and its `axisPoint` (a point on a cylinder's or cone's axis; a sphere's centre, with its pole as `axis`); anything else (a torus, a B-spline) is `other`. In 3.1.0 a curved face's radius was guessed from 16 of its triangles about a world axis through the origin, which read an R95 curve as 885 mm. `nearPoint` ranks every match by the distance from the point to the face itself, nearest first, with `distanceMm`; it used to keep only faces whose box came within 1 mm of the point, in face order. When the nearest match is more than 0.05 mm from the point, `note` says the point is on no face and names the nearest match whose plane runs through the point (I8 of `docs/plan-recipe-ingredients.md`). `surface_at` casts a ray on the current solid's mesh in the same frame as `faces_find`. Give `point` and `direction`, or `x` and `y` for a ray straight down from 1 mm above the part ("roof height at this XY"). It returns the first hit as `point`, `normal` (outward), `distanceMm` from the ray's start, and `faceIndex` as `faces_find` lists it. `fromInside: true` marks a ray that starts inside the solid. A miss is ok with `hit: false`. The chord tolerance is 0.05 mm, so a height is good to about that. On a mesh object (an STL, which has no solid) the ray meets its triangles where the plate holds them, with `frame: "plate"` and no `faceIndex`; before this it was refused with "Model edits need a STEP file". Each flat face `faces_find` lists carries its `frame`: `{origin, u, v, w, turn}`, the frame `extrude {face}`, `array`, and `section` use on it (V up a wall, W the outward normal), with `origin` and `turn` exactly what an `extrude` takes to draw in it.

`model_check` reads the same mesh as the plate places it, turned and scaled by the plate with its lowest point on the bed, the way the part would print now; the app's Check does the same. Places (region centres and boxes, ceiling centres, island boxes) come back in the solid's frame; heights and the fit are as printed. Turn it first with `workplane_print_up` to check another way up. It returns:

- `overhang`: area past `overhangDeg` (default 45, from vertical), its share of the surface, and up to six `regions` (area, centre, box). A region is the overhang triangles of neighbouring 10 mm cells that meet, so one slope is one region. A flat face pointing down is listed under `ceilings` only, though its area counts in `areaMm2`.
- `ceilings`: flat faces that point down above the bed, by Z, with area and centre.
- `bedContact`: the area of faces flat on the bed.
- `islands`: shells that do not touch the bed, with how far they float.
- `fit`: the size against the selected machine's build volume, and which axes are over.
- `thinWalls`: surface where the part is thinner than `minWallMm` (default twice the nozzle, the thinnest wall a slicer fills with two lines), as up to eight `regions` (5 mm cells: centre, box, area, and `thinnestMm`). A warning names the thinnest place, and says when it is thinner than the nozzle and will not print.
- `warnings` as sentences.
- `gears`, when this solid is a gear or carries a fused gear, and another gear shares the plate: one row per pair, `a` and `b` the objects, `names`, `verdict` (`meshing`, `apart`, `tooClose`, `loose`, `toothOnTooth`, `unbuildable`, `moduleMismatch`, `pressureMismatch`), `narrow` (the tooth outlines were compared), `hit` (two edges crossed), and, when the outlines were compared, `distanceMm` and `workingMm`: where the centres are and where the pair meshes. `steps` is present when either gear is a step on its solid rather than the solid itself. A gear inside a pattern or a queued batch counts: those steps are the `steps` of a group, and a group nested in one counts too. Two gears of one solid are not a pair (one body cannot mesh with itself); each is a pair with another object's gear. The same check is `lime_recipe::gear_pair::classify`. Gears whose tip circles do not meet are `apart`, different modules included; a mismatch is reported only for gears that reach each other. The radial band is both backlashes either side of the working distance: closer than that is `tooClose`, and farther, with no edge crossing, is `loose`. A segment that crosses is `toothOnTooth` at any distance; inside the band a turn past the play (half both backlashes plus `(distance - working) * tan(pressure)` along the pitch circle) is `toothOnTooth` too. An outline the gear refuses to build is `unbuildable`, `narrow` is false, and the row is still listed. It does not replace `interference`: a pair can mesh and still be measured by the mesh or by exact common volume. Axes more than a degree off parallel are left out; a gear lying the other way up is included. A driven gear turns with `gear_pair::driven_turn`, which applies `mate_turn`; that is not a joint on the assembly.
- `model_check {object, interference: true}` lists the pairs of the assembly that are not clear. A `touch` is contact: the two meshes come within `toleranceMm` (0.05 mm) of each other, and the row carries `gapMm`, the nearest gap `measure {object, to}` gives; parts farther apart are clear and only counted in `clearPairs`, however close their boxes (7.9.1).
- `model_check {object, assembly: true}` says whether the part's assembly can be put together (`docs/plan-build-wins.md`, W2; `src/take-apart.ts`, shared with Pose). It is taken apart one straight pull at a time: a part alone along the first part's axes, else along a way its own contacts leave open (a pin in a slanted hole) or an axis of its own shape, else the smallest group, which is then taken apart itself. Before parts are said to be locked they are tried along the ways a near wall only leans into, and along 96 lines all round. A pull that leaves the rest hanging together comes before one that leaves parts in the air, a like part follows a like one, and a pull upwards counts as easier than one sideways or down. The first part stays, and in a group the one with the largest footprint. Every pull is run once more through the crossing check at places along it; flush walls that slide along each other do not count, only what stands deeper in the other than two meshes may (`crossesDeep` in `src/contact.ts`). The reply has `together`, the answer in words (`says`), `steps`, one order to build in (`src/build-steps.ts`, W5: each row `says` what it does, and its `parts` slide along `direction` by `travelMm` to where they stand; the first of the assembly and of each group is put down and has neither; like parts that go in the same way are one row), and when parts are locked `locked: [{parts, holds: [{a, b, direction, playMm, atMm}]}]`: the pairs that hold each other, how far `a` goes along `direction` and back before it catches on `b`, and where. Pairs that cross where they stand are listed in `tight`: a pull between them cannot be judged, so one can hide a locked part, and the note says so. A pair marked `glued` has to get there like any other part; where the two stand in each other, `says` names them and `gluedOverlaps` has each pair with how deep, `mm`. In a chat's reply more than 12 `parts` in a row are `{count, first}`, and of more than 40 `steps` only the sentences are given; `detail: true` gives all of it. A part that has to be turned, tilted or bent in counts as locked. Nothing moves. 97 parts take about 5 s and 260 parts 13 s; a long check becomes a job, says how far it is, and can be cancelled.
- **Build steps** (`docs/plan-build-wins.md`, W5). `export {scope: "assembly", format: "steps", name}` writes the same order as one HTML page to print: the parts list (`list` in the reply: `name`, `count`, `made`, `gramsEach`, `parts`), then a picture and a sentence a step. The pictures need no graphics card, and the page needs no other file and runs no script. It is the assembly as it stands, so `frame` and `animation` are refused, and so is an assembly of which nothing comes off. `pose_animate {object, buildSteps: true}` plays it as an animation script (recipe API 1.31: `apart`, `hide`, `show`), with the crossing check on, and takes `out` and `keep` as any script does. Kept, it is a table with a row a step, to correct by hand. The window has the same in Pose, **Build steps**, and in Export.

**Assembly friction (wave 8).** Three changes make a posed assembly easier to work on.

- *A hinge keeps its zero.* `model_place {object, joint}` on a part that already has a joint of that kind fills in the pivot and axis it leaves out, and keeps the joint's zero: `joint:{min:-120, max:120}` changes the limits only, the part does not move and its angle is still measured from the old zero. A call's `angle` is measured from that zero too, so `joint:{…, min, max}` with `angle:0` turns the part back to the old zero. `joint:{zero:"here"}` makes the present pose the new zero (the angle reads 0), which is what a new joint always does. A moved pivot or axis, or a new kind, has no old zero to keep and takes "here"; `zero:"keep"` with one is refused. New limits that exclude the part's present angle are refused (nothing changes) unless the same call gives an `angle` inside them. Before this a redefined joint always took the present pose as zero. A ball keeps its rest pose the same way.
- *A duplicate keeps its recipe, seat and joint.* `object_duplicate` copies the original's `model_build` recipe, build log and Model history, so `model_build {object: <copy>}` rebuilds the copy on its own (the history is built again in the modeler on first use). A copy of an assembly member joins that assembly on the same parent with the same offset, turn, expressions and joint at the same angle, so it stands on the original until `model_place` moves it; the root has no seat to copy. Before this a copy kept the old mesh, had no history and no joint. `linked:true` makes a linked copy: committing the original (a `model_build {object}` rebuild, or `model_commit`) gives each linked copy the new shape, history and recipe, keeping its pose, name, seat and joint. Committing a linked copy itself unlinks it. `linkedTo` is kept in the project under `mcpModel.recipes[id].linked`; an older file has none and opens as before.
- *`model_check {object, sweep:{from, to, step, tolerance}}`* turns the part's hinge, and its gear train with it when it is coupled (`train` names the followers), from `from` to `to` degrees in steps of `step` (default 5, from 0.01, at most 1,000 angles) and returns the first angle where it, or any part that sits on it, shares volume with a part that does not move: `firstCollisionDeg`, `collidesWith` (the fixed part as `other`, with the exact common volume and overlap box, as `interference` with `exact` measures), and `clearRange {fromDeg, toDeg}`. Only pairs of a part that moves and one that does not are compared. A pair that already crosses where the hinge stands (a press or friction fit) is taken as a fit meant to cross and left out, as `model_place {until}` leaves it; `ignore: [[a, b], ...]` names further pairs to leave out, in either order, and a part outside the assembly is refused naming `sweep.ignore`. The reply lists them in `ignored` (`a`, `b`, `names`, `why`) and its note names them; up to 6.9.0 such a fit stopped the sweep at its first angle. The crossing is pinned by bisection between the last clear angle and the first crossing one, to `tolerance` degrees (default 0.5, from 0.001), so `firstCollisionDeg` is at most that past the true angle and `clearRange.toDeg` at most that short of it. The reply's `sweep.tolerance` and its note give the bracket actually reached: at most `tolerance`, and the step itself when the step is already finer and no bisection runs. A sweep that never crosses answers `collision: null`; one that crosses at `from` has `clearRange: null`, so start from a clear pose or name the pair in `ignore`. A sweep's reply leaves out the `gears` list the other checks carry. The sweep gives the event loop a turn every 20 ms, so progress goes out while it runs, a long one answers with a job (`slice_wait` returns its result) and `slice_cancel` stops it between angles with every pose as it was. Joint limits are not applied, so the sweep can find them; `limits` is returned for reference. Poses are put back as they were, and nothing is added to Undo. Only hinges are swept.
- *`model_place {object, fit:{to, kind}}`* (docs/plan-build-wins.md, W4) says once that two parts of one assembly are meant to be tight: `pressed`, `glued`, `threaded` or `snapped`. It is **Meant to be tight** in Pose's collision review. `model_check {interference}` leaves the pair out and says how many it left out (`fitsLeftOut`), a sweep names it in `ignored`, `pose_animate` leaves it out on every frame (`fitsLeftOut`), and `model_check {assembly}` takes it to come apart along its easiest way (`fits`), unless it is only `glued`: glue makes no room. `fit:{to, remove:true}` takes it back. One undo step, and nothing moves. The project keeps it by the parts' ids, `plate_list` reports `fits`, `assembly_merge` and a recipe's rerun carry it over. A pair the person marks in the window stays marked there when a call changes the assembly, and `tandem_pull` brings it over.
- *`model_place {object, until:{contact, dir, max?, tolerance?, exact?}}`* (docs/plan-contact-poses.md) drives the part's joint, a hinge or a slide, with its gear train and every part seated on it, from where it stands in `dir` (1 or -1) until a part it moves first touches `contact` (a part that stays, or `"any"`), and leaves it there as one Undo step. Contact is the mesh pass's on the parts' triangles; the search advances by the measured clearance (so it cannot step over a part, floor 0.05 mm of travel) and bisects the first crossing to `tolerance` mm of travel (default 0.01): `contact.clearanceMm`, measured at the answer, is at most the tolerance. The same question gives the same answer. Curved faces of a solid are meshed as flat facets within the kernel's chord (`CHORD`, 0.05 mm) of the true face, inside a convex one, so the facets of a round pin meet a little after the true pin does: on curved facets the search also keeps the meshes their chords apart (`contact.boundMm`), so the true parts cannot overlap, and `mesh` gives the facets' own contact it stopped short of (6.8.0). `exact` (default true, two solids) lets the kernel decide: it measures the pair's common volume at the facets' contact; clear or a touch (under `SLIVER_MM3`, 0.01 mm³) there, the joint stands there; crossing, the joint backs off and the kernel's checks are bisected to the tolerance of travel, to the last pose it calls clear or a touch (`exact.placed: "kernel"`, `exact.backedOff` in degrees or mm and in mm of travel, `contact.check: "kernel"`). At most 12 kernel checks (`KERNEL_CALLS`), each a boolean of the two solids; flat faces take two (at the answer and at `contact.past`, as before 6.8.0, and nothing moves). `exact.agrees: false` says the kernel found shared volume at the facets' contact; `kernelCalls` and `kernelMs` say the cost; when no clear pose is found within the budget, `exact.placed` is `"mesh"` and the note says so, with both answers. A pair crossing at the start is left out of `"any"` (`ignored`) and refused when named. If nothing is touched within the range (`max`, default 360 degrees, or a slide's limit), the call is refused with `no-contact` and `searched`, and nothing moves. A long search answers with a job (`slice_wait` returns its result); `slice_cancel` stops it between poses, before anything moves.

**Gear trains (`docs/plan-gear-coupling.md`, `docs/plan-gear-kinds.md`).** Gears can drive each other in the pose. Place each pair at its centre distance with the mating phase (`guide {kind:"gear"}`); no hinge, frame or assembly is needed. Then:

- *`model_place {object: <a gear>, gears: "couple"}`* first gives each gear that meshes with another a hinge about its own axis, through its centre, where it needs one: a gear with no joint that is the root, or is seated without a joint on a root that holds no gear (Attach seats parts that way), or on a gear whose axis it does not share. A gear seated without a joint on another gear's axis (a compound gear, a shared shaft) keeps no joint and turns with its shaft; a gear with a hinge of its own keeps it, and a hinge off the gear's axis is still refused. A gear that stands in no assembly: the free gears in its meshing group (gears that mesh with it, and gears that mesh with those) become a new assembly, "Gear train", the first in plate order its root. Free gears that mesh with an assembly's gears join it, seated on its root. The reply adds `hinged` (the names given a hinge), `madeAssembly` when it made one, and `notHinged` for a root scaled in model space ("Pinion is scaled in model space, so it cannot turn on the plate."). A free gear that meshes with nothing is refused. One `plate_undo` takes the whole call back. Then it runs the mesh check (`model_check`'s `gears` rows, the same verdict as `lime_recipe::gear_pair::classify`) over the assembly's gears and couples every pair it calls `meshing`. It replaces the assembly's earlier couplings. The reply gives `couplings` (`driver` and `driven` are the hinged parts, `gears` the two gears' names, and `ratio` is how far the driven part turns for one degree of the driver: `-z1/z2`, positive when the two hinge axes point opposite ways). `notCoupled` gives each pair it did not couple, with a sentence: too close, too far (with the centre distance where they mesh), teeth crossing, unbuildable, a module or pressure angle that differs, a hinge off the gear's axis, a ball joint, or a hinge that rides on another turning part. `locked` names each train that cannot turn: a closed loop whose ratios disagree (three gears in a ring), or a gear that meshes with a fixed one. `checked` is the validator: each train turned through 24 angles of one turn of its first gear, solved, and every coupled pair asked again by the mesh check; `bad` lists any frame where a pair was not `meshing`, and is empty when the train is right.
- *`gears: "list"`* returns the same rows without changing anything, declared couplings among them (`kind`, `names`); *`gears: "uncouple"`* drops the found gear couplings. Couple gears and Uncouple leave declared couplings as they are. Give `gears` on its own.
- **A root that turns on the plate.** An assembly's root may carry a hinge: it is then a gear on a pin in the plate, and turns with the train. The parts hinged on it stay on their own pins in the plate when it turns; a part seated on it without a joint turns with it. So a train needs no frame part, and a hinge on a part that turns with the root is a planet (not covered). `model_place {object: <root>, joint: {kind: "hinge", pivot, axis}}` gives a root a hinge by hand; `joint: null` makes it fixed again. A root moved by hand carries its pin, and the assembly with it. An older app reads the root's hinge, calls the root fixed (the train reads as locked there), and every pose stays where this app left it.
- **Held.** `model_place {object, joint: {kind: "held"}}` holds a part fixed on purpose, a member or a root: it does not move, and Couple gears never gives it a hinge. A train meshing with a held gear is locked with its sentence. `plate_list` shows `held: true`. An older app drops it and reads the part as fixed.
- *`model_place {object: <gear>, angle}`* turns the gear's hinge and the whole train with it, through each mesh at its tooth ratio. A hinged root turns too. Two gears of one solid, or a gear seated without a joint on another gear's part (a shared shaft), are one body and turn together. Hinge limits stop the whole train at the first limit. A locked train is refused with its sentence and nothing moves. `angles` in the reply lists every hinge that moved.
- *`pose_animate`* keys one gear of a train; the others follow. Keys on two gears of one train are refused ("Pinion and Wheel are one gear train; key only one of them."), and a `rest` key rests the train through the gear that is keyed, or the first one.
- The couplings are saved with the project, in the assembly. An older app opens the file and drops them.
- A coupling remembers where its gears sit: each gear on its hinged part, and each hinge's pivot and axis on the frame. A turn never changes that. Moving a coupled gear, or its hinge's pivot or axis, drops its couplings rather than driving gears that may no longer mesh; couple again after such an edit.
- **Couplings and a new root** (`carryCouplings` in `src/gear-train.ts`, `src/reroot-couplings.test.ts`). `model_place {object, root: true}` turns the links up to the old root round, and each keeps its joint's number on the other part. A coupling goes on tying the same two numbers, so it names the parts that carry them now, and every pair of parts moves against each other as it did: with the turning ring as the root, "the shaft drives the ring" reads "the shaft drives the base". A gear that becomes the root has no hinge of its own, and its mesh stays as the ratio it was. What cannot be said from the new root, such as a ratchet against a part that no longer stays, is dropped and named in `droppedCouplings` and the note.
- **Ring gears** (`docs/plan-gear-kinds.md`, stage 2): `solid_new {gear: {internal: true, rim}}` (or the gear op with `internal`) makes an internal gear, its teeth pointing in: 20 to 150 teeth, no `profileShift`, `bore` or hub, `rim` its outside diameter (two modules outside its roots when absent). A pinion inside it meshes at `m (z_ring - z_pinion) / 2` with `mate_phase_internal`, both turning the same way: the coupling's ratio is `+z1/z2`. `model_check`'s `gears` rows and the gear card judge the pair with `classify_internal` (the window's copy and the crate's give the same verdicts), and Couple gears also checks an internal pair through a pitch of its turn, so a pinion too big for its ring is refused ("their teeth cross as they turn").
- **Planetary stages.** A gear hinged on a turning part (a planet on a carrier) is coupled when the carrier's hinge shares the axis of the gear it meshes with (the sun's, the ring's), and both sit on one part. Such a coupling carries `carrier` and `carrierRatio`: the driven part turns `ratio` per degree of the driver plus `carrierRatio` per degree of the carrier. The train is solved as linear equations: with any one of sun, ring or carrier held (Held, or the fixed root), turning any other part turns the rest by the planetary relation (sun 12, ring 36, ring held: the carrier turns a quarter of the sun). None held is refused: "… turn more than one way: hold the sun, the ring or the carrier (Joint: Held), and the others follow." Couple gears sets a stage up from parts only attached: a part without a joint whose gears mesh with a ring gets a hinge about the ring's axis (the carrier); its gears get hinges on it (the planets); a ring that is the assembly's root stays fixed (the housing). A carrier without a ring takes its hinge by hand (Joint: Hinge), and its gears then get theirs. An older app drops these couplings rather than drive them as fixed-axis ones.
- **Rack and pinion** (`docs/plan-gear-kinds.md`, stage 3): `solid_new {gear: {rack: true, teeth, module, thickness, back}}` makes a straight rack along its own +X, teeth pointing +Y, the pitch line through the origin with tooth 0 on it (1 to 400 teeth; no `profileShift`, `phaseDeg`, `bore`, hub or `rim`; `back` is the bar under the roots, 1.5 modules by default). A pinion meshes over it with its pitch circle on the pitch line, and `model_check` lists the pair. A rack moves on a **slide**: `joint: {kind: "slide", pivot, axis, min, max}` (mm), moved with `model_place {travel}` (mm; `angle` stays a hinge's). Couple gears gives a meshing rack a slide along its teeth (`slid` in the reply) and couples it to its pinion at `PI m z / 360` mm a degree (`rack: "driven"` or `"driver"` in the row, the ratio in mm a degree or degrees a mm), so turning the pinion moves the rack and moving the rack turns the pinion. A rack on a hinge, a slide across its teeth, or a rack and pinion on different parts is refused with its sentence; a held rack locks its pinion. `angles` in a reply names a slide with `travel`. An older app drops the slide and the coupling and reads the rack as fixed.
- Not covered: bevel gears and worms (`docs/plan-gear-kinds.md`, stage 4, says what each would need), and contact mechanisms such as cams, latches and Geneva wheels. Two gears whose axes cross within reach are said, not skipped: "Flat and Standing are not coupled: their axes cross at 90°, and bevel gears and worms are not covered." For free gears that is `gears: "couple"`'s refusal, and nothing is made. `reach` turns one chain and does not drive a train; `model_check {sweep}` and `model_place {until}` turn the train with the hinge.

- **Declared couplings** (`docs/plan-coupling-kinds.md`): *`model_place {object, couple: {driven, kind, ...}}`* ties this part's joint (its body's hinge or slide: the driver) to `driven`'s, in one assembly, with no gears. Turning either then moves the other, by hand, by `model_place {angle | travel}`, by Rest and in `pose_animate`. Given on its own; one `plate_undo` step; nothing moves until the next turn. The reply has `coupling` (`{driver, driven, kind, names, ratio, ...}`), every `couplings` row and a note. A declaration between the same two parts replaces the earlier one; `couple: {driven, remove: true}` drops it (`removed`). Each kind refuses a number it does not read.
  - `kind: "ratio"` (the default) with `ratio`: driven moves `ratio` degrees (or mm, on a slide) per degree (or mm) of the driver, hinge to hinge, hinge to slide, slide to hinge or slide to slide. A ratio that would close a loop whose ratios disagree, or couple to a part that cannot move, is refused with the lock's sentence.
  - `kind: "winch"` with `radius` (mm): a drum on a hinge and a load on a slide, `2πr/360` mm a degree. `wind: "in"` (default): turning the drum forward (+) draws the load toward the drum (read from the load's slide direction against the line to the drum's axis); `"out"` pays it out. A slide across the cord is refused. A cord or weight shell seated on the load moves with it; the load's slide limits stop the drum.
  - `kind: "ratchet"` with `free` (1, the default, or -1): the wheel (the driver, on a hinge) carries `driven` (the part its click sits on, coaxial with the wheel, or a part that stays: the frame) one to one when the turn goes against `free`, and runs free the other way. On a part that stays it turns one way only: "Ratchet turns only forward: its click on Frame holds it the other way." With `click` (a part on its own hinge seated on `driven`, in its notch when declared) and the wheel's `teeth`, `tip` and `root` (`lime_recipe::horology::Ratchet`), the click is horology's click for that wheel (its length read from where its hinge stands), and its angle follows the wheel: the least lift that clears the tooth under it, reaching horology's `lift_deg` at the tip and dropping into the next notch. The wheel's phase past its notch is kept on the coupling (`click.phase`); turned back, the click first rides down to its seat, and only then does the ratchet hold or carry: a turn that it stops short says why in `stopped`. A click is never turned or keyed on its own. A click of the other hand (its body off the side its nose would be) is refused: check `free`.
  - `kind: "clutch"` with `ratio` (default one to one, the hinges' senses taken in): driven follows unless its side cannot move (held, locked, at a limit: it stops there) or is turned on its own (by hand, by `angle`, or keyed in an animation): then it slips, and the reply's `slipped` says so ("Centre stays: the clutch slips when Hand is turned on its own."). A turn of the driven side never moves the driver: a clock's hands are set without the train. No torque is computed.
  - Kept with the project in the assembly's `couplings`, beside the gear meshes. A declared coupling is dropped when a part it names loses or changes its joint. An older app (6.7) reads only rows with gears: it opens the file with every pose and joint as left, and does not drive declared couplings.
  - `pose_animate`: keys on both sides of a clutch are allowed (the driven side follows its own keys); keys on two parts tied by a ratio, a winch or a ratchet are one train and refused. With no forces, turning a clock train from its escape end runs the great wheel off its click and leaves the drum: key the drum to run the train from its power.
- **Seated springs** (`docs/plan-spring.md`, milestones 3 and 4): *`model_place {object: <spring>, spring: {from, fromAt, to, toAt}}`* seats a spring part (`solid_new {primitive: "part", partKind: "spring"}`) between a point on one member and a point on another of one assembly, each in that member's part frame; `spring: {remove: true}` drops its seats. After the joints, couplings and loops, its length is the distance between its seats: a turn, a travel, Reach or a contact move that would close it below its solid height is stopped there (`stopped`: "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm."), placing a part by numbers that would close it is refused, a parameter that closes it is reported in `assemblyErrors`, past its free length it stays free and the gap is said, and under its minimum working length the note warns. Each move's reply has one `springs` row for each spring whose seats moved. A seated spring is never keyed, turned, placed by numbers or linked, and each is refused in its own words: keying it in an animation says "Valve spring follows its seats: key Tappet.", turning or sliding it (`model_place {angle | travel}`) "Valve spring follows its seats: slide Tappet." (or "turn Tappet." when the driver is on a hinge), placing it (numbers, a drag, Reach) "Valve spring follows its seats: move Tappet, or remove its seats.", and linking it "Valve spring follows its seats: remove its seats before you link it."; giving it a joint, or linking a part onto it (`model_place {to}` or `{objects, to}`, `assembly_link`), is refused with the window's sentence ("Valve spring follows its seats: remove its seats to give it a joint." / "…: remove its seats before you link a part to it.") and changes nothing (decided 2026-12-02); making it the root, or editing it into a part that is no longer a spring, drops its seats with a line. Kept with the project in the assembly's `springs`. The stop is the spring's solid height, or the length where its tilted coils touch when that is longer (a few thousandths of a millimetre on most springs, more on a squat spring of many coils): the sentence gives the stop. A move that would carry a seat past the stop and out the other side (a hinge turned far) is stopped there too. A seated spring is reported, drawn and checked at the length its seats give it: its `assembledMm` (in `plate_list`, `model_place` and `model_params` rows) is its box at that length (at its stop when its seats stand closer, at its free length when they stand apart), and a `springs` row's `travelLeft` is 0, never negative, under its minimum working length (`belowMin` says so); `model_check {interference}` (its reply lists `springs` with each one's `lengthMm`; `exact` builds the spring's solid at that length once for the call and closes it after), a sweep (every pair with a spring is compared, and a spring that goes solid ends the sweep with `springStop` and `stopped`), `until` (the spring at each pose's length), `render_view {view: "assembly"}` and the frames of `pose_animate` and `motion_run`. A spring and a part its seats are on touch by construction (its ground end rests on the seat face), so that pair counts as a crossing only deeper than half the wire plus the mesh tolerance: a seat part pushed through the coils is still found. When the stop reads above the solid height, the sentence says so ("Spring's coils touch at 100.30 mm, before its solid height 98.00 mm: ..."), and replies give `stopMm` beside `solidHeight`; `clamped` on a key lists the spring's name where a joint at its limit lists the member's. `pose_animate` solves every seated spring on every frame: a key that would close one past its stop is held there like a joint limit, the key it held back lists the spring in `clamped`, one warning gives the frame, the script line and where the driver stops ("Valve spring is solid at 9.00 mm from frame 5: Tappet stops at 12.00 mm."), the reply's `springs` gives each spring's shortest length and its frame, and a spring under its minimum working length is warned ("Valve spring closes to 9.30 mm at frame 36, under its minimum working length 9.54 mm."). Seats already past the stop where the animation starts are refused. `reply: "summary"` keeps `springs` and the held keys (`clamped`). `motion_run` carries no spring force.
- **Spring exports** (`docs/plan-spring.md` decision S5, milestone 5): an assembly export (`pose_export`, `export {scope: "assembly"}` or `{scope: "plate-assembled"}`, `model_export_step {assembly: true}`) writes each seated spring at the length its seats give it at that pose or frame. STEP builds the spring from its numbers at each distinct length (to 0.01 mm) in a history of its own for the call and closes it after; two springs with the same numbers at one length share one AP242 product. The mesh formats (stl, 3mf, obj, glb) use the kernel mesh of that same build at `chordMm`; a spring that does not build stops the export with a sentence naming it. A spring whose seats stand closer than its stop (a parameter moved a seat; `model_params` reports it in `assemblyErrors`) is written at its stop, as `model_check` draws it, with one line ("Valve spring is solid at 9.00 mm: its seats stand 6.00 mm apart here, so it is exported at 9.00 mm and runs 3.00 mm into its seats."). A spring part with Model steps after its spring root is written from its spring numbers, and the reply says those steps are not in the export. Replies list `springs` (`object`, `name`, `lengthMm`, `stopMm`, `forceN`, `blocked`). The reply's line is the app's: "Seated springs are written at the length their seats give them here; a part export and the print layout keep the print length." A part export and the print layout keep the Model steps after the spring too; only the assembly export leaves them out. A glb with an animation holds each spring at its "now" length in every frame, since glTF moves parts rigidly, and its note says so. The pose sheet's `springs` gives each spring's `lengthMm`, `stopMm`, `rateNPerMm`, `rateFrom`, `forceN`, `solid` and `blocked` with `seatDistanceMm`, and `springNotes` starts with "Spring forces are reported, not simulated". A part export (`export {scope: "part"}`) and the print layout (`export {scope: "plate-print"}`, `export_3mf`, slicing) keep the print length: the free length unless one is typed.
- *`motion_run`* (`docs/plan-hinge-dynamics.md`) runs an assembly in time: gravity, mass and inertia from the meshes at a density, a torque or a hanging weight, Coulomb friction at the pins and, with `escapement` (horology's Graham numbers, fitted to the parts or refused), the pallets' contacts. It answers what the clock does let go as posed (`releaseDeg`: how far from where the pendulum hangs) and from a push (default: the anchor min(1, supplementary/2)° past the let-off from its middle), with verdicts derived from the run's own data (runs needs about a tooth a period and a swing not falling; not settled, stalls, overswings; a pendulum with no escapement swings or decays, never "runs"); each side's settled swing (a least-squares slope under 0.002° a period over the last 10 periods), the period and rate against the train's designed period, the energy per beat with each arbor's pin on its own line, a stall from the run's history (teeth escaped, the largest swing, the anchor's reach against the let-off; a confirmed stall ends the run early), the weight's run time against `drop` and its own slide limit, `findStart` for the smallest push that starts it, and a friction sweep whose rows carry the same fields or why they lack one; each run repeated at half the step (`converged`; "not converged" gives both values), and the two starts compared (`agree`). A job (`slice_wait`, `slice_cancel`); `keys` and `out` give the run as animation keys and frames through `pose_animate`'s writer. Nothing on the plate moves.
In the app, Pose shows a **Couplings** section for a selected part on a hinge or a slide (docs/plan-coupling-kinds.md): Other part, Kind (Ratio, Winch, Ratchet, Friction clutch) and its fields, Couple; each declared coupling with Remove. One Undo each. It also shows a **Gears** section for an assembly with gears, and for a selected gear that stands in no assembly: **Couple gears** does the same as `gears: "couple"`, says what it made ("Gave pinion, wheel and third a hinge about their axes." and "They stand in a new assembly, Gear train. pinion turns on the plate."), and lists the couplings, the pairs it did not couple and why, and any lock. One Undo takes it back. Turning a coupled gear's ring or typing its angle turns the train, the root's included; Rest returns the train with the gear. The Joint select has **Held** beside Fixed, Hinge and Ball, and **Slide** (Axis, Travel mm, limits in mm); a root's has Fixed, Hinge and Held. Model's gear card makes a Ring or a Rack (Gear: External, Ring, Rack).


The wall thickness is measured, not guessed from the tessellation: from about 6000 points spread over the surface by area, a ray goes straight in along the facet's inward normal and the distance to the first surface it meets is the wall there (`src/modeling/thin.ts`, a uniform grid of triangles and an exact ray-triangle test). A wall seen at a slant from a point near a corner can read a little thicker than it is, never thinner. Like `overhang`, the regions are in the solid's frame.

Fillet and chamfer take `edges` as indexes into `model_describe`. The server sends those indexes. The stored op comes back as `{index, mid, lengthMm}`.

Join takes `toolObject` and `keepTool`. Without `keepTool` the tool leaves the plate when the join applies, as it does in the desktop app (`takeOffPlate`): it is no longer listed, sliced, or checked for overlap, and the result says `toolLeftPlate`. Its tree stays open, since an edit that replays the join builds the tool again, and `project_save` writes it under `modelTools`. The tool is off the plate only while the join is on the way to its part's current step, as the desktop's Prepare undo puts it back with the edit: `model_undo` of the join, or a `model_goto` before it, puts the tool back on the plate (the result lists `toolsBack`), and redo takes it off again (`followJoins`). `project_open` reopens a saved tool's history off the plate, so an undo after a reopen brings it back too, committed from its history. In 3.1.0 an undo left the tool off the plate for good, and a rebuild lost two helper objects that way. Before this, the MCP left the tool on the plate, so a part built from joined pieces printed each piece a second time. `relative` is computed with `joinOp` in `src/model-request.ts`, not typed by the model as a matrix, unless `relative` is passed explicitly for a replay.

`model_apply` on a surface STEP (no closed solid) returns the engine refusal unchanged: "This STEP file has surfaces but no closed solid, so it can be measured but not edited."

Scale in this table is the Model op. The Prepare percentage stays on `object_place`. Applying a Model scale sets the plate scale back to 100% when the plate commits, so the part is not scaled twice (`docs/step-modeler.md`).

#### Mass properties

`model_mass {object, about?, density?, part?}` (`docs/plan-mass-properties.md`, `src/mass.ts`, shared with Pose) weighs a part from its closed mesh by the exact polyhedral integrals: each triangle with the origin is a signed tetrahedron, so the answer is exact for the mesh and differs from the CAD solid only by its facets. A Model part is weighed from its current solid, a mesh part from its plate mesh on its seat, as `model_check {interference}` reads them. The **body** is the part and what moves with it: an assembly member is weighed with every part seated on it without a joint, up to the member whose joint carries them (or the root), at their assembled poses; a part on its own hinge is its own body. `body` names it and `parts` gives each part's `volumeMm3` and `grams`. Each part weighs as its own material (`object_place {material}`), else as the selected filament; `parts` names the ones with a material, and `mass.from` is then `material`. `density` weighs every part at that one.

- **Mass** is always of a solid body: `volumeMm3` times the selected filament's `densityGCm3` (the record the slice estimate uses), or `density` in g/cm³ when given; `mass: {grams, source: "solid", densityGCm3, from: "filament" | "density"}`. The note says so, and that a printed part with walls and infill weighs less.
- **One part**: `part: true` weighs the named part alone, not the body it moves with; the reply adds `part: true`, `body` is that part, and the note names the parts left out. Without it, a body of several parts says that `part:true` weighs one alone.
- **Basis**: `basis` is one sentence saying that `mass.grams` is the solid at a density (the filament's, or the one given), and whether a slice was used and which (`sliced.grams` from that job).
- **Sliced grams**: from the newest slice made in this session (the server keeps the last 8 jobs) that is done, still current, of this part alone, at plate scale 100 %, when the body is that one part (or `part: true`): not only the last slice, so a plate slice after it does not hide it. A plate slice gives one total and is never used. Projects do not store slices, so after `project_open` there are no sliced grams until the part is sliced again. Then `sliced: {grams, job, massRatio, principalMomentsGmm2, inertiaGmm2?, leftOutGrams}`: the grams of the part's own beads (walls, infill, top and bottom, bridges, ironing), supports, skirt and brim left out (`leftOutGrams`), at the filament's density. Its inertia is the solid's scaled by `massRatio`, which assumes the printed mass is spread as the solid's is (walls are denser than infill, so it is not, exactly); the period and equivalent length do not change with that scaling. When a slice exists but cannot be used, `slicedNot` says why.
- **Centre of gravity** `centreOfGravityMm` in `frame`, the frame the part's numbers are read in (model space, or the part's own after `model_place {frame:"part"}`, which also gives `centreOfGravityModelMm`). `principalInertia: {momentsGmm2, axes}` about the centre of gravity, ascending, axes in the same frame.
- **About a line**: `about: "hinge"` takes the body's hinge (pivot and axis from its joint); a body on a slide, a ball, or none is refused with a sentence. `about: {point, axis}` takes any line, typed in `frame`. The reply's `about: {kind, pointMm, axis, inertiaGmm2, leverMm}` is the moment of inertia about that line (parallel axes: I_G + m d²) and its distance to the centre of gravity, and `pendulum: {periodS, lengthMm, gravityMmS2, offRestDeg}`: the small-swing period as a compound pendulum, T = 2π √(I / (m g d)), with g = 9806.65 mm/s² along −Z of model space, `lengthMm` = I / (m d) the simple pendulum of the same period, and `offRestDeg` how far the pose is turned from rest (the centre of gravity straight below the axis). A tilted axis swings under gravity's part across it (`gravityMmS2` = g sin θ). A vertical axis, or a centre of gravity on the axis, answers `noPeriod` with the sentence. Pivot friction and air are not counted.
- **Refusals**: a mesh with open edges, after the cracks a commit mends, is `open-mesh` with the count and the first place ("…, so it encloses no volume to weigh. model_check lists them."); a bad `about` or `density` is `bad-argument`.

Recipes have the same numbers in `lime_recipe::mech` (API 1.13): `pendulum_period(length_mm)`, `pendulum_length(period_s)`, `compound_period(inertia_g_mm2, mass_g, d_mm)`, `equivalent_length(...)`, `G_MM_S2`, the same bits under lust and rustc (`mcp/recipe-mech.test.ts`). In the app, Pose shows the selected member's body mass (solid, at the filament's density), centre of gravity and, for a hinge, its inertia, lever arm and period, under **Mass**.

#### Composite edits, batches, labels, parameters

These are server-side. The engine still sees one Boolean step at a time, each probed before it is applied. The helpers that expand them live in `src/modeling/` (`compose`, `sweep`, `text`, `anchors`, `expr`, `macro`, `thin`), so the app and the server share one implementation. The `mcp/` files of those names re-export them.

| Tool or op | What it does |
| --- | --- |
| `model_apply {op, probe: true}` | Probes the op, then applies it only when the probe passes. One call where two were. Without `probe` the old rule stands: a passing `model_probe` first. |
| `face` | On `pocket`, `boss`, `texture`, `array`, `ribs`, `extrude`, and `revolve`, in place of `faceIndex`: `{normal, withinDeg, nearPoint}`. The flat face whose normal matches, nearest `nearPoint` (by the closest point on the face, not its centre, so a thin rib top beside the point does not win over the floor under it), else the largest. `texture`, `array`, and `ribs` then cover every flat face coplanar with it. It is read when that op's turn comes, so a face an earlier step of the same batch made counts; `model_build` cannot know indexes in advance. Every face a selector resolves to (`face`, an edge filter's `onFace`, a face extrude's or shell's face) is in the reply as `picked: [{index, normal, centre, areaMm2, distanceMm, level}]`, and a refusal adds one sentence per pick. A `nearPoint` more than 0.05 mm off the face it picked, where another matching face's plane runs through the point, lies over empty space (a pocket, a hole): the selector fell to the face below, and `level` and the sentence name the face with material level with the point. |
| `pocket`, `boss` | On a face (`faceIndex` or `face`) or the workplane: `shape` rect, circle, or arch, centred at `at: {u, v}`, `width` × `height` or `diameter`, `depth`. A pocket may keep `bars: {vertical, horizontal, width}`, flush with the face. On any face that does not look straight up or down, U is level and V runs up the face, a roof slope as a wall (`levelFrame` in `mcp/session.ts`). |
| `texture` | Grooves on a face: `pattern` lines, grid, brick, or shingle (rows staggered by half a pitch), `pitch: [u, v]`, `grooveWidth`, `depth`, `region` (default the face's own U, V extent). |
| `array` | A primitive repeated over a face (`face` or `faceIndex`) or a workplane `region`: `cell` is a rect (`width` × `height`), circle (`diameter`), or polygon (`sides`, `across`), turned `turnDeg` in the face; `pitch: [u, v]`, `stagger` (every other row half a pitch over), `angleDeg` (the whole grid turned), `margin`, `fit` (`inside`: the whole cell on the face, or `centre`). Raised `depth` with `op: "fuse"` (default), or recessed with `"cut"`. A cell is placed only where it lies on the face's own outline, the triangles in U, V of every flat face in the chosen face's plane, so tiles on a gable stay inside the triangle, and a floor that earlier ribs split into strips is still one floor. |
| `text` | Lettering on a flat face (`face` or `faceIndex`) at cap `height`, centred at `at` {u, v} from where `from` puts U, V = 0, turned `angleDeg`, raised `depth` (`op: "fuse"`, default) or engraved (`"cut"`). With no `font` (or `font: "stroke"`) it is the single-stroke font (A-Z, 0-9, space, and `- + . , : ! ? / ' &`; lowercase reads as capitals), 80 characters, `strokeWidth` (default 0.15 of the height), `spacing` (default a third of the height), `align` centre or left (start there); each stroke is a box, one checked step (`src/modeling/text.ts`), exactly as before fonts. With `font: "sans" \| "mono" \| "serif" \| "stencil"` (Inter, IBM Plex Mono, IBM Plex Serif, Allerta Stencil; `guide {kind: "text"}` lists them, their licences are in `third_party/fonts/`) the letters are real outlines: any letter the font has, `\n` for a new line, up to 400 characters, `style` regular, bold, italic or bold-italic (a font with no italic is slanted 12°; one with no bold is refused for bold), `spacing` after each letter (mm, default 0, on top of the font's kerning), `lineSpacing` (capital heights between lines, 1.3), and `align` left, centre or right for each line (`at` is the line's start, middle or end). It is one lettering step, built without a boolean when the text lies inside its face (`src/modeling/compose.ts` `letteringPiece`, `crates/lime-model-occt/cpp/text.cpp`). On a cylinder's or a cone's side (milestone 2; `faceIndex` of a face `faces_find {kind: "cylinder"}` or `"cone"` found; an outline font) the same text wraps along the surface at true size: `point` [x, y, z] is a point on the face the text is centred on (the face's middle, across from its seam, when absent; `at` and `from` are for flat faces), `along` is `"around"` (default: reads round the part) or `"axis"` (runs up it), `flip` turns it half way, and `angleDeg` turns it about its anchor. Raised or engraved `depth` is measured square to the surface. It is built without a boolean when it stays clear of the seam and the face's edges (about 0.2 s for 20 letters), and by the boolean across the seam. Refused before building: "The text is longer than the way round this cylinder (125.7 mm). Make it smaller or use two lines.", "Letters this deep would fold over inside this curve. Use a depth under 4.5 mm.", "The text runs off this face. ...", the stroke font ("Text on a curved face takes an outline font ..."), (a sphere, a torus or a freeform face is no longer refused: milestone 3). On a sphere (`faces_find {kind: "sphere"}`), a torus or a freeform face (kind `other`) the same text walks along the surface at true size: `along` is `"u"` (default) or `"v"` (the face's own directions), `wrap: "project"` pushes the layout on along the anchor's normal instead, `point`, `flip` and `angleDeg` as above. Built without a boolean when the text is inside the face and clear of its seam and edges (about 0.5 s for 20 letters on a ball, 2 s on a B-spline face), across a seam by the boolean. Refused before building: "The text crosses the pole of this sphere ...", "The letters are too big for this curve to keep their size within 2 % ...", "Part of the text would miss this face when projected onto it ...", and the sentences above. The schema line in `tools/list` is unchanged (so are its tokens); the new fields are in the full schema and `guide {kind: "text"}`. `font` also names a font of the person's already in the project (its name, its family or its id; `guide {kind: "text"}` lists them), and `fontFile` adds one: the path of a `.ttf`, `.otf` or `.ttc` in the workspace (`file.ttc#2` for the third font of a collection), read by the server, given to the engine and kept in the project, after which the op stores `font: "user:<16 hex>"` and later texts name the font. `weight` (100 to 900) is a variable font's weight; a style of bold is weight 700 on one. `project_save` writes the fonts the project's texts use into the file's `fonts` map (the file itself, or for a font whose `OS/2 fsType` forbids embedding only the outlines of the letters used), and `project_open` gives them to the engine first, so the file rebuilds and edits where the font is not installed (`fontNotes` names a record it could not read). Refused in a sentence: "This font has no ‘ñ’ and ‘é’. Pick another font, or take them out." (every missing letter, once), "This file is not a font Lime Slice can read. Use a TrueType (.ttf) or OpenType (.otf) file.", "‘X’ has only bitmap letters and no outlines. Pick an outline font (TrueType or OpenType).", "‘X’ takes weights 300 to 800.", "‘X’ is not a variable font, so it has one weight. Leave the weight out, or pick a variable font.", "‘X’ is saved in this project with only the letters it was used for, so it has no ‘z’. Add the font file again to type more." (a font the project holds only as its pack), "There is no font called ‘Avenir Next’. The fonts are stroke, sans, mono, serif, stencil, and the project's own: ….", "This font has no ‘ñ’. Pick another font, or take it out.", "The text runs off this face. Move it, make it smaller, or put it on one face.", "The middle of ‘O’ would fall out. Use the Stencil font, or engrave less deep.", "‘Allerta Stencil’ has no bold. Pick Regular, or another font.". Text milestone 5: `font: "stroke"` (the grid font) and `font: "line"` (the same grid with lowercase, `(` `)` `=` `_`; drawn for this app, not the Hershey data) are pen fonts: one lettering step on a flat face and on every curved one, a pen of `strokeWidth` with round ends, `spacing` the whole gap after a letter (a third of the height by default), no `style` or `weight`, up to 400 characters, `lineSpacing` and `align` right as for any font. A text with no font stays the boxes it always was on a flat face, and is the stroke pen on a curved one. `model_probe` of a text that is one step (a font, or a curved face) is checked like an apply and answers `inkMm2` (the letters' area), `thin` (`[{char, lostPct}]`: the letters that lose a tenth of their area to a line as wide as the nozzle, with the sentence in `reason`) and `text` (`font`, `letters`, `build`, `surface`); a text with no font is applied, not probed. |
| `ribs` | Strips across a face: `along` u (level, default) or v, turned `angleDeg` more, `pitch` apart or `count` spread evenly, `width` wide, `depth` high (`op: "cut"` makes grooves). Each rib is cut to the spans where it lies on the face and in the region, `margin` in from the ends, so a rib across a gable is shorter toward the ridge, and one across a face with a hole stops at it. |
| `ribNet` | Ribs along paths on the part's surface, over any faces, flat, sloped, round or freeform (docs/plan-auto-ribs.md, 7.4): `paths: [{points: [[x, y, z], ...], width?, height?}]`, `width`, `height`, `taper` (a loose end comes down to the surface over it; default the height, 0 square), `sinkMm` (into the wall, 0.5), `clearanceMm` (kept from a face in front of the wall, 0.5). Points are model-space, on the surface within 2 mm. Each run is a ruled loft through rectangles that stand along the surface normal, resampled until it follows the surface within 0.05 mm, mitred at turns; a turn sharper than about 130° and a path that ends on another are joints that overlap; an end at a wall runs 0.5 mm into it (less where the wall is thin). All runs are the tools of one fuse: one group with `combine: "fuse"` and the op as typed in `source`, one History row, one undo (`src/modeling/rib-net.ts`). Before the build, rays along the normal cap the height at the room in front of the wall less the clearance, and leave out a stretch with less room than a quarter of the height (at least 0.5 mm); a wall thinner than the sink plus 0.2 mm is refused. After it, rays from beyond the wall's far side must meet the part where they did and the box may grow only toward a side a rib stands toward, or the step is taken back. The reply's `ribNet` gives `runs`, `profiles` (runs built of each profile), `addedMm3` (the part's measured volume change), `ends` (wall, joint, tapered, square), `shortened` and `skipped` stretches with where and why. **Profiles** (`profile` and its fields on the network, or on one path to mix them): `"straight"` (a rectangle, the default; unchanged from before), `"drafted"` (a trapezoid leaning `draftDeg` a side, default 1°; `width` is its thickness at half its height, so its area over the wall is width × height), `"tee"` (a web `width` thick under a flange `flangeWidth` wide, default 3 × width, `flangeThickness` thick, default the width, its underside chamfered down to the web at `flangeChamferDeg` from the wall, default 45° so it prints standing up without support; 0 is a square flange; flanged sections give more bending stiffness per material than a rectangle, Li et al. 2017, "Rib-reinforced Shell Structure"). Any profile may flare into the wall over `rootRadius` (default half the top width for drafted, half the web for tee, none for straight): a concave arc cut into 2 to 6 chords within 0.05 mm of the circle, built into the section itself rather than filleted after (a fillet over a whole network ran past 90 s in a probe). The flange rides at the rib's top where the height is cut back; below the height a root and flange need (`hb`), and at a taper, the section blends straight down to a flat one, the flange narrowing into the web, so nothing ends as a sliver. The wall-end rays, the joint reach, the room over the rib and the wall under the sink all use the section's real width (flange or root); a run that ends on another goes past its centre line by the other's narrowest web half. A straight run of one height is one box (a plain rectangle) or one extrude of its section; tapers and bends are ruled lofts with the same corners in every section. Refused in a sentence: a draft that closes the rib before its top (under 0.1 mm), a flange no wider than its web, a root and flange that need more height than the rib has, a root or drafted base that would stand over no wall (a ledge's edge), and a flange within its half-width plus `clearanceMm` of a face beside the rib (away from the run's ends). Not in the Features panel yet. |
| `draft` | Tilts walls that already exist, a STEP import's included: `{kind: "draft", faces, angleDeg, pull?, neutral?}` (`BRepOffsetAPI_DraftAngle`, `build_draft` in `kernel.cpp`). `faces` are 1 to 50 flat, cylindrical or conical faces (indexes or `{normal, nearPoint}`); `angleDeg` is −30 to 30 and not 0. A positive angle opens the faces toward `pull` (default `[0, 0, 1]`) so the part releases: matter leaves the pull side of the neutral plane, so a box drafted about its bottom shrinks at the top. `neutral` is a flat face (not one of `faces`), or `{origin, normal}`; absent, it is the plane through the lowest point of the picked faces along the pull. Refused in a sentence, nothing applied: a floor (a flat face whose normal is within 1° of the pull, either way), a face listed twice, a neutral face that is also drafted, a face Open CASCADE cannot draft, and a draft that changes neither the volume nor the surface area (a wall drafted about a plane through its middle keeps the volume and is built). A refusal names the face by its index on the solid, as `faces_find` lists it, not by its place in the list. A group cannot contain a draft. The app's face menu has Draft (angle and pull; it keeps the neutral of a step it edits), and the History row is "Draft 2 walls 3°". |
| `pattern` | `op` repeated by `linear: {step, count, step2, count2}`, `polar: {count, axis, centre, angleDeg}`, or `path: {points, count, align, closed}`. `count` includes the original. A path pattern spaces copies evenly along a smooth curve through the points, the op typed at the first; `align` (default) turns each copy as the curve turns. |
| `mirror` | `op` reflected in `plane` x, y, or z (or a `normal`) through `origin`: the op and its image are applied, and `keepOriginal: false` applies only the image. No step already in the history is removed, which is what the app's Mirror refuses since #385, so the ops guide says so (it read "keeps the original unless keepOriginal is false", which read as the app's removed option). This mirror reflects its own `op`; the app's Mirror repeats history steps (`of`) and always keeps them, and it has no edit panel for this one. Wedges are refused: the reflection is a turn of the same primitive (`LOCAL_FLIP` in `src/modeling/compose.ts`). |
| `model_apply_batch {ops, label, onError}` | Edits in order. The first refusal stops the batch and names it by index. `onError: "rollback"` (default) goes back to the start step and drops the branch; `"stop"` keeps what applied; `"skip"` leaves each refused op out, applies the rest, and returns every refusal in `failures`. With `combine: "cut"` or `"fuse"`, every op is a tool of that one boolean instead: see Reading real geometry and lattices. |
| `model_build {base, ops, params, name, commit, onError, resume, object}` | `solid_new`, then the batch, then `model_commit`, in one call. A refusal leaves the base solid on the plate and says so. The build's steps stay in the history, so calling `model_build` again with the same `base` (and `name`, when given) reuses that object and every op before the first one that changed, and runs only the rest: `resumed: {reusedOps, ranOps}`. `resume: false` starts a new object. `object` rebuilds an earlier build in place the same way, refused or not, and commits it again. |
| `model_params {set, about, clear}` | Named numbers. `about {name: {source, tolerance: [below, above], estimated}}` (docs/plan-kicad-parts.md D12) says where a value came from, its tolerance, or that it was guessed; a source with estimated is refused, `{}` forgets it, the reply's `about` lists them and its `note` counts the estimated ones; saved as the project's top-level `parameterProvenance`, which the Parameters panel shows (an estimated row is marked, the tip says source and tolerance). Any number in a Model op may be text such as `"wallH / 2"` or `"sqrt(2) * 24"` (`src/modeling/expr.ts`: + − × ÷ ^, brackets, `sqrt`, `abs`, `floor`, `ceil`, `round`, and `sin`, `cos`, `tan` in degrees). The names and the text are the project's top-level `parameters`. `model_params` returns the evaluated numbers, and `errors` names a row that does not evaluate; that row stays, and only a bad row the call sets refuses it. `project_create` starts with an empty table. A step that `model_apply`, `model_apply_batch` or `model_edit` typed with expressions keeps them in its `exprs`, keyed as the app's panel keys them, so the app marks it out of date and rebuilds it when a parameter changes; a size is kept (with the fields the MCP derives from it, such as a cylinder's radius from `dx`), a placement (origin, centre, turn) is not, a primitive placed by `centre` keeps no size expression, since a rebuilt size grows from its corner, and a batch that places a part with `use` keeps none. A primitive root's `rootExprs` survives an MCP open and save. A batch or build may carry its own `params`. |
| `label` | Any op takes one. It names the step. A composite is stored as one group, and the label names that one row (a feature with no label keeps its own name, such as "Ribs × 4"). An older file may still have one row per piece, named `label k/n`. `model_goto`, `model_edit`, `model_drop`, `model_rename`, and `model_probe`'s `node` take a step label or a batch label in place of `node_N`. |

`from` places U, V = 0 for `pocket`, `boss`, `array`, `ribs`, `extrude`, and `revolve` on a face: `centre` (the face's centre of area, the default), `corner` (its min U, V), or `bottom` or `top` (the middle of that edge). A wall that rises out of a roof below has its centre moved up, and its top edge has not, so a band of brackets under an eave is `from: "top"` with `region: {v: [-4.7, -2.1]}`. For `array` and `ribs`, `from` places the `region`.

A fuse that leaves a separate piece is refused, whatever the kind (Boolean, join, extrude, revolve): the kernel refuses one that adds a solid, and the server refuses one whose probe measures report a closed shell the solid did not have, which is how a ring around a mast with a gap comes back, and also how a fuse that seals a pocket of air inside the part does, such as a belt laid just above a lip (`addsPiece` in `src/modeling/compose.ts`). The sentence names both. A cut that is a step of a composite edit (a groove, a pocket, a cell of an array) and splits a piece off the part is refused too: a quilting groove where a thigh plate comes within a groove's depth of the surface can sever a sliver. A plain cut may split a part on purpose, so it is not asked. A shell, which hollows on purpose, is not asked.

#### Anchors, loops, parts, and recipes

Any `[x, y, z]` in an op may be an anchor, `{anchor, point, offset}`: a point of the box of what the steps a label names applied, worked out from their stored ops (`opBox` in `src/modeling/anchors.ts`) when that op's turn comes, so it sees steps an earlier op of the same batch made and follows a step that is edited. A label names its own step and every step named under it, so `"fish 0"` covers `"fish 0 body"`. A composite stored as a group is that one label, and its box is the union of the group's steps. An older file's `"label 2/6"` still matches. A batch label names its run; `"part"` is the whole solid. `point` is `centre` (default), `top`, `bottom`, `min`, `max`, `left`, `right`, `front`, or `back`; the box is in the frame ops are typed in. A smooth profile's box follows splines through its points, close to the kernel's curve but not exact. The schema takes an anchor wherever a point goes. `model_anchors {object, label}` lists each label on the path to the current step with its box, centre, and size.

An op list (`model_build`, `model_apply_batch`) may hold `{kind: "each", var, count | values | from, to, step, ops}`, which repeats its ops with `var` as a name their expressions use (`{var}` in a label becomes the value), and `{kind: "use", part, with, label}`, which places a part `model_define {name, params, ops}` stored, its default params overlaid by `with`, each label inside prefixed with the use's. Both expand before the schema sees the list (`src/modeling/macro.ts`), up to 1000 ops; loops and uses nest six deep. `model_define {}` lists the parts, `clear: true` forgets them.

A build keeps its recipe: base, ops, params, and name as typed, before expansion. `model_build {object, params}` with no base or ops reruns it with those params over the recipe's, resuming as any rebuild does, so changing a fish count reuses the base and every fish whose angle did not change. `project_save` writes the session's parameter table as the top-level `parameters` field (a name mapped to a number or an expression, in evaluation order). Parts and each object's recipe and build log stay under `mcpModel`. The app keeps that record. `project_open` reads `parameters` when the file has it, and otherwise reads `mcpModel.params` from an older file. It does not write `params` back into `mcpModel`.

#### Looking: colours, sections, turntables

`render_view` takes `highlight` (a label or a list, drawn orange), `colours` (label to `#rrggbb`), `section` (`{normal, point}`: the side the normal points to is cut away, and the part's inside shows red where it is cut, point default the part's centre), `turntable` (that many views all round, a little from above), and `smooth` (default true: shading blended across a curved surface's facets, creases kept sharp). A colour takes each face of the solid with most of its area (60 %) in the label's box, padded a little: a step's own faces lie in its box, and a big face it only touches, a head beside a bill or a floor round a plinth, keeps its grey. A mesh with no Model solid colours triangle by triangle. The result lists the colours used. A part of glass (`model_place {glass: true}`) is drawn see-through, as Pose draws it: what is behind it shows, and its outline stays. The print view and a `section` draw it solid. `dims` (docs/plan-kicad-parts.md D13) draws dimensions in one view: `true` gives the box extents seen from that camera, each a dimension line with its number to 0.01 mm outside the drawing, and a scale bar of a round length; a list of `{from, to, label}` adds each point pair as a dimension line with its distance (typed in the frame ops are typed in, or model space in `view: "assembly"`; refused on a mesh part and in the print view). The reply's `dims` lists what was drawn (`{kind: "box", axis, mm}`, `{kind: "distance", from, to, mm, label}`) and `dimsFrame` the frame of the box. With several views or a turntable it is refused: "dims needs one view." The sliver note (`slivers`, faces under 0.1 mm²) names the step that made them from the kernel's `stepFaces`: `steps: [{step, node, faces}]` and "5 made by \"speck\"".

Edge lines are drawn at creases, silhouettes, and open boundaries. Two faces of the solid are tessellated apart, so the points along the edge they share do not match; such an edge is paired with the edge along it on the other side, and when the two faces meet smoothly no line is drawn (`seamPartners` in `mcp/render.ts`). A sphere's or a fused body's smooth joins no longer draw as lines. A line is drawn only where one of its own triangles, or of its own faces when the solid's are known, is the one in front at that pixel or the next (`edgeInk`): a depth margin of 2.5 pixels let an inner rib's edge through where it ends a wall's thickness behind a rounded outer face seen edge-on, which drew specks along a back cover's bottom edge in 3.1.0. Faces under 0.1 mm² draw as specks because the solid has them: the 3.1.0 back cover's specks along its rounded bottom edge were 264 such faces, where the lattice ribs broke through the thin rounded wall by about 0.2 mm, so `render_view` names them (`slivers: {count, at, note}`). A section, a highlight or colours on a STEP import open its solid first, as `model_describe` does; in 3.1.0 they were refused until some other call had, with a message that pointed to `solid_new`. A mesh (STL, OBJ, 3MF) has no solid, and the refusal says to import its STEP file instead.

A refusal for a loose piece or a sealed hollow says where it is. The probe's measures carry `voids` (each a box) and `pieces` (each a box, its volume, and its gap to the main body) when a step adds either (`piece_report` in `kernel.cpp`). The server moves them into the part's frame and words the refusal from them (`separateReason` and `splitReason` in `src/modeling/compose.ts`): "This would add a separate piece 0.35 mm from the part, centred at (101, 2, 3), 2 × 4 × 6 mm. Move it at least 0.55 mm toward the part so the two overlap." or "This would seal off a hollow inside the part at (0, 0, 6.25), about 10 × 10 × 4.5 mm.", with the same as `where: {voids, pieces}`. A primitive whose box misses the part says how far its box is clear of the part's. An extrude, revolve, or loft that would stand apart gives its distance from the kernel, or says it only touches.

A composite is one history node, a group (`{kind: "group", label, source, steps}`). `applied` counts those nodes: one per composite, and one per plain op. The group's `steps` are the Boolean pieces that landed, after a touching step was shortened. `source` is the composite as typed. `model_build` records that node as one checkpoint, so a later build reuses the whole composite or reruns it. A refusal while the pieces are still being checked names the failing piece as `failedStep` (counting from 1), with `step` and `of`, and `where` when the probe located it. A composite op or batch of more than one step is also an undo group in the session: `model_undo` at its last step goes back to the step before it, and `model_redo` straight after brings the whole run back. One group node undoes the same way. Those session groups are not saved. A step that misses the solid inside a composite (a texture groove past the face's edge, a pattern copy off the part) is left out and counted as `skipped`. A plain op that misses is a refusal. One composite or batch may make at most 400 steps.

A pattern or mirror of an extrude or a revolve, nested or not, repeats that whole step instead (`featureCopies` and `movedFeature` in `src/modeling/compose.ts`): each copy is the op on its plane moved by the motion, with the plane written out as `origin` and `turn`; a mirror turns the plane's U round to keep it right-handed and mirrors every profile point's u, and a revolve's axis with it. Each copy is probed and applied as a step, and the copies fold into one group like any composite. An extrude that stops at a face (`upTo`) is refused, since a face does not move with the copy. In 3.1.0 a mirror of an extrude was refused ("op.op.kind must be one of boolean, pocket, …"); a repeat of any other op is still refused, with a sentence that lists the ops it repeats. Composite ops expand in `src/modeling/compose.ts`, with no engine call: each becomes `{op, spec}` pieces in the part's frame, and a pattern or mirror moves each piece by turning its centre and composing its turn (`movedSpec`). `primitiveFrom` there takes `centre` as well as `origin`. The centre is the point the primitive turns about (`turnCentre`): a box's middle, halfway up a round kind's axis. A turned shape is easiest placed that way.

#### Kernel sketch ops and the shell

`smooth: true` on a profile (extrude, revolve, or a loft section) draws splines through the points instead of straight edges; `corners` lists the points that stay sharp, a spline running from each corner to the next and two corners in a row making a straight edge. A revolve's edge along its axis is two corners.

`loft` is the engine's own step too: `sections`, two to 200, each on its own plane (`origin` and `turn` as a profile's) as a circle (`radius`), an ellipse (`radius` along U, `radiusV` along V), or a profile with its `smooth` and `corners`, lofted smooth or `ruled`. Sections whose planes are one plane are refused, since the loft between them has no volume. `sweep` is a loft the server lays out (`src/modeling/sweep.ts`): a smooth curve through `path` points, `steps` sections per span (6 when left out, or as many as fit in 200; with fewer the fitted wall swings between them), each on the curve and square to it, turned so its U axis follows the one before it, with V toward `up` (+Z) at the start; `radius`, `radiusV`, and a profile's `scale` are one value or one per path point. A bend tighter than the section is wide is refused with where it is. It is stored as a loft, under the sweep's label. A bending path with a profile is the kernel's sweep of that outline along a spline through the points instead, stored as a `sweep`; the outline stands square to the spline. `caps` closes both ends past the path's ends, along its direction there, and `capStart` and `capEnd` set one. A path sweep with one is stored as a `sweep` too, of mode `through`: its wall is the one it has with flat ends, and the kernel builds the caps on that wall's ends, `round` as a dome that leaves the wall without a corner (one face on a smooth outline, half an ellipsoid on a straight tube) and `point` as a taper to a tip. `capLength`, in millimetres, is how far it reaches; left out, half the end's width.

#### Placing a primitive: one rule (docs/plan-kicad-parts.md D8)

A boolean's tool is placed by `centre` or by `corner`, which mean the same point for every kind: `centre` is the point it turns about, and `corner` is the min corner of its own box before the turn. `origin`, whose meaning was the kind's, is refused when a caller types it new (`model_apply`, `model_probe`, `model_apply_batch`, `model_build` and `model_define` ops, `model_edit {op}`, `render_view {op}`, a `plan_run` step, and a recipe of API 1.23 or one that declares none), with one sentence that names `centre` and `corner`. It keeps its meaning wherever it is stored: history steps, a `model_build`'s own ops (a rerun, `model_edit {patch}`), kept plugins and stamped runs of an API before 1.23, a saved run's source, and `ops::boolean`, the old form. The Boolean card's Place by (Corner, the default, or Centre) says what its X, Y, Z are; its stored op is unchanged. A gear op (`kind: "gear"`, `ops::gear`) keeps `origin`, its base centre, and takes `centre` and `corner` too. `src/modeling/placement.ts` holds the rule.

| Kind | `centre` | `corner` | a stored `origin` was |
| --- | --- | --- | --- |
| box, wedge | the middle of the box | the min corner | the min corner |
| cylinder, cone, tube, polygon | halfway up the axis | the min corner of the box round it | the base centre |
| gear | halfway up its thickness (a hub not counted) | the min corner of the box round its tips and hub | the base centre |
| part | the point it turns about, on its axis | the min corner of its box | its axis at the base |
| sphere, ellipsoid, torus | the centre | the min corner of the box round it | the centre |

Every boolean probe or apply answers `toolMm {min, max}`: the placed tool's world box after the turn, in the frame the op was typed in. It is computed from the kind, sizes, place and turn (`toolBox`), exact for every kind but a gear and a part, which ask the engine's `toolBox` call, and a box with rounded corners, whose box is its unrounded one's. A tool whose box misses the part's is refused before the kernel is asked, with a `note` giving both boxes: "The tool's box (…) does not reach the part (…)."

A turned primitive turns about its middle (`turnCentre` in `src/model-primitive.ts`, `turn_centre` in the kernel): a box's middle, halfway up a cylinder's, cone's, tube's or polygon's axis. A stored `origin` named the box's min corner, or the round kind's base centre, before the turn, so a turn moves it: a cylinder at origin [0, 0, 0] (corner [-r, -r, 0]) with height 10 and turn [0, 90, 0] runs from [-5, 0, 5] to [5, 0, 5]. The app's Boolean panel and the MCP build the same spec, and the panel's ghost shows where it lands; the MCP has no ghost, so a probe or apply of a turned round tool answers `axis: {base, top}` and, when it was placed by `origin` and its base moved, a `turnNote` saying where the base went (`turnedAxis` in `src/model-feasibility.ts`). In 3.1.0 a caller read origin as the pivot and 198 hole cuts went h/2 away with no word. `centre` places a turned shape by its middle. An `ellipsoid` primitive is `dx`, `dy`, `dz` wide, placed by `centre` (its origin is its centre), and turns like a box. The kernel builds a unit sphere and stretches it (`BRepBuilderAPI_GTransform`), so it is exact. `lime://guide/organic` (`guide {topic: "organic"}`) is the advice for creatures and soft forms, with a worked rubber duck.

`extrude`, `revolve`, and `shell` are the engine's own steps (`docs/step-modeler.md`), probed and applied like a Boolean. `extrude` and `revolve` take `profile`, a closed outline of `[u, v]` points, on a plane: `origin` and `turn` as typed, else `face` or `faceIndex` (with `from: "corner"` putting U, V = 0 at the face's min corner, so a profile does not move when the face's centre does), else the object's workplane. `extrude` also takes `depth2` (millimetres on the other side of the plane), `draftDeg` (the walls lean; a positive angle shrinks the section along +W), and `upTo` (an index or a `{normal, nearPoint}` selector: the prism stops at that face, and `depth` only says which way, so it may be 0). The `ops` guide has a worked draft. `loops` replaces `profile` on an extrude, a revolve, or a loft section, each `{start, segments}` of lines, arcs (`through` one point), and splines. A loop inside no other is an outline, a loop inside an outline is its hole, and one inside a hole is an island, in any order; an extrude takes up to 1,000 loops and builds every outline's prism in one boolean (a revolve and a loft section still take one outline with its holes). Before this an extrude took 32, the first was the outline, and a loop outside it was refused. A washer is the worked example in `lime://guide/ops`. `shell` takes `thickness` and `openFaces`, each an index or a `{normal, nearPoint}` selector. A shell refused as "too thick for the part's smallest feature" says where (`shellAdvice`): the thinnest place under twice the wall, measured in from the solid's mesh as `model_check` measures walls, with `where: {thinnestMm, at, min, max}`; a cylinder, cone or sphere face of smaller radius than the wall (`where.radiusMm`, `radiusAt`, `face`); and `maxMm`, the thickest wall that fits, found by halving with a probe each, within about 20 s. In 3.1.0 the refusal named no place and no size. A fillet or chamfer's `edges` may be `{fromNode, filter}`: the edges that step made, by `node_N` or label, which the engine finds again at every rebuild. That pick, or `{select}`, is one object: written inside a list, `[{fromNode, filter}]`, it is read as the object (`edgePicksAsTyped`), and several picks in a list are refused with the shapes that are taken. In 3.1.0 the list was refused with "edges[0] must be a number". `pocket` and `boss` take `from: "corner"` too.

#### Plane axes and named planes (docs/plan-kicad-parts.md D9)

A plane's `turn` is degrees about X, then Y, then Z (`eulerOrient`, the kernel's `frame_of`); its columns are U, V and W, and W is the way a depth runs. Unturned, U = +X, V = +Y and W = +Z. Every extrude, revolve, loft and sweep reply echoes `u`, `v` and `w` for the plane it made (`planes`, one row a section, for several), and so does `workplane_set`. In place of `turn`, an extrude, a revolve, a loft section and `workplane_set` take `plane: "XY" | "XZ" | "YZ"`, through `origin` or 0, 0, 0, with `flip: true` turning the plane half round V, so U and W reverse and V stays up (the frame stays right-handed). `plane` with `turn`, `plane` with a face, and `flip` alone are refused with a sentence. The stored op keeps the turn, so nothing a file or the kernel reads changes. `src/workplane.ts` (`namedPlaneTurn`) holds the table, and `src/named-planes.test.ts` holds the axes and `mcp/set-origin-occt.test.ts` the kernel to it. `mirror`'s `plane` is another field: `"x"` names the normal axis.

| `plane` | U | V | W | the turn | flipped: U, V, W | flipped turn |
| --- | --- | --- | --- | --- | --- | --- |
| `XY` | +X | +Y | +Z | [0, 0, 0] | −X, +Y, −Z | [0, 180, 0] |
| `XZ` | +X | +Z | −Y | [90, 0, 0] | −X, +Z, +Y | [90, 0, 180] |
| `YZ` | +Y | +Z | +X | [90, 0, 90] | −Y, +Z, −X | [90, 0, −90] |

#### Set origin (docs/plan-kicad-parts.md D7)

`{kind: "setOrigin", point, turn}` moves and turns a solid inside its own frame, the frame `export {scope: "part"}` writes: `point`, in that frame, becomes 0, 0, 0, then the solid turns by `turn` about it (about X, then Y, then Z; default none). The kernel moves the shape (`BRepBuilderAPI_Transform`, `build_set_origin`), so its volume, its faces and edges and their numbers stay, and each face keeps the step it came from. It is probed from numbers alone, as a scale is, and the probe's metrics give the new box. A step that changes nothing is refused ("Set origin needs a new origin or a turn: …"). On a member of an assembly, its root included, it is refused with "Set origin moves a part's own frame; in an assembly, turn the assembly in Pose instead.": a part in an assembly is placed by its pose, and the step would move it in design space with no Pose step to take it back. A free part's design-space place moves with the step, as its file does. `model_undo` takes it back. A recipe calls `ops::set_origin(point, turn)` (API 1.25) before it attaches the part. The window's home is Model's Set origin rail tool, beside Workplane: Workplane sets where you type numbers; Set origin moves the solid.

`faceExtrude` and `moveFaces` are engine steps too. `faceExtrude` takes `face` (an index or `{normal, nearPoint}`), `distance` along the solid's outward normal, and optionally `draftDeg` and `upTo`. `moveFaces` takes `faces`, each a face and a distance along that face's outward normal; a positive distance grows an outer face, and a negative distance on a hole wall widens the hole. With `settle: true` faces their neighbours cannot follow all the way go as far as works, each the same share of its distance, and the reply's `settled` is `{distances, shortMm}`. Both are probed like a Boolean. `moveEdges` takes `edges` (indexes from `edges_find`, or a filter) and `offset` in model space, and tilts the faces beside each edge. With `stay`, a point at one end of one straight edge, that end keeps its place and only the other goes, so the edge itself tilts. `turnFace` turns a flat `face` by `deg` about the line through `point` along `axis`, and `moveFeature` moves the whole hole, pocket or boss a `face` is part of by `offset`; both take `settle`, and a refusal names the largest angle or the nearest offset that works. `deleteFaces` takes `faces` and takes them off, the ones around closing the gap: a round, a chamfer, or with any one of its faces a whole hole, pocket, boss, slot or step. `stored` names every face that went. Where the part would break, the probe is refused with `nearest`, an offset that works; `settle: true` goes there and answers `settled: {offset, shortMm}`. The worked examples are in `lime://guide/ops`.

#### Organic surfaces (7.2.0)

The ops of `docs/plan-organic-surfaces.md` S1 to S5, as built. Most of them are MCP and recipe only; the plan's "As shipped in 7.2.0" says which the app has. A 3D curve (`Curve3D`) is `{kind: "polyline", points, closed?}`, `{kind: "spline", through, closed?}`, `{kind: "nurbs", poles, weights?, degree?, knots?, mults?, closed?}` (`closed: true` is a periodic curve), `{kind: "segments", start, segments: [line, arc, spline, nurbs]}` (a `nurbs` segment's `poles` are the inner ones; its weights count the segment's start and end too), or `{kind: "edges", edges}`.

| Op or field | What it does |
| --- | --- |
| profile `nurbs` segment | In `loops` of an extrude, revolve, loft or sweep section: `{kind: "nurbs", poles, weights?, degree?, knots?, mults?, to}` from the previous point to `to`. A segment that ends where its loop starts, with two or more inner poles, is closed (periodic). |
| `sweep` with `spine` | The kernel's sweep (`BRepOffsetAPI_MakePipeShell`) of `sections` (1 to 64, as loft sections) along a `Curve3D`: `transition` round (default), right or transformed (refused at a sharp bend of the spine, where it would leave a damaged solid); `mode` correctedFrenet (default), frenet, fixedBinormal `{dir}`, auxSpine `{spine}`, or through (2 to 200 sections, the wall goes through them as a loft's does, with caps on its ends; no scale or twist); `scale` stations `[[u, factor], ...]` with `u` from 0 to 1; `twistDeg`; `caps`, `capStart` and `capEnd` (`flat`, `round` or `point`) and `capLength` in millimetres. A sweep takes a `path` (the older tube through points) or a `spine`, not both. |
| `loft` v2 | A section may be `{apex: [x, y, z]}` alone, first or last; `guides` (up to 20 `Curve3D` rails); `startCondition` and `endCondition` `{kind: free, normal, tangent, dir?, tension?}` (a loft steers an end by its direction only, so `curvature` is refused); `closed` (a periodic ring, no apex); `smoothing`; `maxDegree` 2 to 10. |
| `fillet` v2 | `continuity` g1 (circular, default), g2 or conic, `rho` 0.05 to 0.95 (only with conic), `variable` `[[u, radius], ...]` stations along the edge. G2 and conic are exact only on straight edges between two flat faces, as a convex corner; elsewhere a conic is refused and a G2 fillet is kept only when its seams measure G2 (a curvature jump of at most 0.001 per mm). |
| `sheet` | `{mode: extrude, revolve, loft, planar, curves (1 to 20), dir, distance, symmetric, axisOrigin, angleDeg, ruled}`: an open sheet from curves, added to the part. A solid part's own faces stay beside it as loose faces: start from a small box and `trimSplit` it away with a planar cutter to keep only the sheet. A committed open sheet stays on the plate marked as one (`plate_list` row `sheet: true`, `session_info.openSheets`), and `slice_start`, `gcode_export`, `export_3mf`, `pose_export` (glb, 3mf, stl, obj), `sim_setup`, `sim_run` and `sim_sweep` refuse it with code `open-sheet` until it is thickened or sewn shut and committed again. The mark is the app's (`PlateObject.sheet`, `isOpenSheet` in `src/model-sheet.ts`), saved as the object row's `sheet: true` (version 5) and read back by `project_open`, so a project saved here opens marked in the app and the other way round. |
| `sew` | `{tolerance, capPlanar, makeSolid}`: sews the part's faces; a closed shell becomes a solid. |
| `thicken` | `{thickness, direction: normal, reverse, both, tolerance}`: an open sheet into a solid wall. A sheet that bends tighter than the thickness, or folds, is refused rather than built with an uneven wall. |
| `trimSplit` | `{sheet: {mode, curves, ...}, keep: above, below, both}`: splits a solid or a sheet with a sheet built from curves (not a sculpted NURBS surface); `both` puts the other piece on the plate as a new object, marked an open sheet when the kernel says it is one. On a sheet it keeps the faces on the kept side. |
| `replaceFace` | `{face, sheet}`: replaces a solid's face with a sheet built from curves. |
| `splitFace` | `{faces, curve, direction?}`: imprints a `Curve3D` on faces, splitting them; the volume stays. |
| `patch` | `{boundaries: [{edges, curve, face?, continuity?}, ...] (2 to 20, a side up to 64 edges), points?, tolerance?}` on a part that is not a closed solid. A clean 2 to 4 side G0 opening is a Coons fill; G1, 5 or more sides or a guide point is N Hermite–Coons pieces. A side's `continuity` is g0 or g1: a side asked g2 is not built in this version, and the kernel refuses it ("Edge N: G2 can't be reached at this curvature." with the gap, angle and curvature jump). For a G2 seam between two open edges use `blendSurface`. Interior `guides` are refused by the kernel. |
| `blendSurface` | `{a, b, continuity: g1, g2, tensionA, tensionB (0.15 to 4), tolerance}`: one Hermite sheet between two open edges or chains; sew it to close the seams. |
| `model_check {surfaces: true}` | Adds `continuity` (G0, G1, G2 and gap counts over every sampled shared edge; `edges`, at most 256 rows, the worst first chosen, with `edgesTotal` and a `note` when there were more; `sharpVertices`, at most 64, with `sharpVerticesTotal`) and `surfaceHealth`. When the surfaces cannot be read, `surfaces` says why. |

The server refuses, in one sentence naming the field, what the kernel would change or drop: weights or knots and multiplicities that do not fit the poles, a degree the poles cannot carry, a scale or variable station outside 0 to 1, `rho` without a conic, fields that do not apply to an apex section or to the kind of sweep, a face that is not an index or a selector, and lists past the kernel's caps (20 sheet curves, 64 edges a patch side, 2000 curve points in one op). `mcp/organic-contract-occt.test.ts` sends every op and field here as a client does, against real Open CASCADE. A guide reply that shows a schema (`guide {tool, schema:true}`, `guide {kind}`) writes the 3D curve and the sketch outline once, in `shapes`, and names them `{shape: "curve3d"}` or `{shape: "loop"}` where a field takes one; validation reads the schema as it is.

Known limits of this release: a G2 or conic fillet only on a straight edge between two flat faces, not on picked edges that meet at a corner; a patch side at G0 or G1 only; no `curvature` loft end; `trimSplit` and `replaceFace` take a sheet built from curves, not a NURBS surface; a NURBS grid at most 64 poles each way and degree 8, knot insertion and degree elevation only on a clamped grid.
#### NURBS surfaces (S6)

`nurbsSurface` is `{kind:"nurbsSurface", poles:[[[x, y, z], ...], ...], weights, degreeU, degreeV, knotsU, multsU, knotsV, multsV, periodicU, periodicV, insertU, insertV, elevateU, elevateV}`: poles 2 to 64 each way, one row per U index; weights above 0, one per pole; degree 1 to 8 (3 when left out); multiplicities 1 to 9, adding up to the poles and the degree; a closed (periodic) direction needs at least 3 poles. `insertU`/`insertV` are `[parameter, times]` pairs (at most 32, `times` 1 to that degree, the parameter inside the range, no knot past the degree) and `elevateU`/`elevateV` raise a degree; both are applied before the kernel sees the grid and are refused on a closed grid. The result is a sheet: it is refused on a closed solid, so a part starts from it with `solid_new {feature: <the op>}` (or `{feature: <a sheet op>}`), whose reply gives `openEdges`. `model_edit` on `node_0` with a new `nurbsSurface` (or `sheet`) replaces that root, replays the steps after it and shows the step the history was on; the reply gains `current` and `volumeMm3`, and `replayRefused` with a `note` when a later step does not build on the new root (the root is then shown). Then `thicken`, `sew {capPlanar}` or `trimSplit` as on any sheet. `mcp/nurbs-surface.test.ts` drives this with the fake engine; `mcp/nurbs-surface-occt.test.ts` against real Open CASCADE (an 8 × 8 grid, thickened to 9800 mm³, a dome sewn shut, saved and reopened, the root edited under a thicken).

#### Reading real geometry and lattices

`docs/plan-recipe-ingredients.md` I5–I7 and I18–I21, and the groovi ask R-B (a mesh measured through the MCP). Each is a tool a recipe calls too.

- **`section {object, face, insetMm}`** answers a flat face's outline, inset `insetMm` (0 by default) by the kernel's own offset, so curved edges and fillets count. An inset that leaves nothing is an empty answer, not a refusal. `face` is an index or a `{normal, nearPoint}` selector.
- **`section {object, planes | fan | levels, chordMm}`** cuts the solid exactly: `planes: [{origin, normal}]` (each framed as a face of that normal is), `fan: {axisPoint, axisDir, anglesDeg}` (planes through one axis: U radial, V along the axis), or `levels: {axis, values}` (square to X, Y, or Z). Up to 200 planes.
- Each answer, in `sections`, is `{plane, frame: {origin, u, v, w}, origin, turn, loops, regions, areaMm2}`: `origin` and `turn` are what an `extrude` takes to draw in that frame, `loops` are ready for `extrude.loops` (each outline counter-clockwise, then its holes, curves kept as arcs and splines), and `regions` are `{outer, holes}` sampled to `chordMm` (0.05 mm by default). Frames are model space, the space ops are typed in; the kernel reads the solid in its own frame (`workplaneOwn`).
- **A mesh object** (no solid) is cut by its triangles, in the plate frame (`frame: "plate"`), with the same answer plus `open`: chains that do not close, where the mesh has a gap. `resample: N` spaces N points along each loop by arc length, starting at `startAngleDeg` about the loop's centroid. A face outline needs a solid. 200,000 triangles cut by 45 planes take about 0.2 s. An answer over 100,000 points is refused with the way to shrink it.
- **`extrude.loops`** takes up to 1,000 loops (above). The kernel's crossing check sweeps edge boxes, so a lattice costs what neighbours do, not every pair, and each outline's prism meets the part in one boolean. 400 square pockets in one extrude: about 1.2 s.
- **`model_apply_batch {ops, combine: "cut" | "fuse"}`** builds each op's tool alone (a `boolean`, `extrude`, `revolve`, or `loft` of that kind) and meets the part once: one history step (a group with `combine`), one undo, one against the step cap. An op that is another kind or whose tool does not build is left out and listed in `failures` by its index; the rest apply, and the reply says how many (`applied`). The group stores every op, so a replay leaves the same ones out.
- **`array {cell: {loops, cornerRadius, draftDeg, minArea}}`** lays any cell (loops about its centre) on the face's lattice as an array lays a shape (`pitch`, `stagger`, `angleDeg`, `cell.turnDeg`), and sends one extrude of cells: the kernel clips every cell to the face's outline less `margin` (read from the solid), leaves out slivers under `minArea` mm², rounds each corner to `cornerRadius` (smaller where an edge is short, as `{full, reduced, sharp}` counts say), leans the walls `draftDeg` toward the cell's far end, and cuts or raises them all in one boolean. A cut cell starts 1 mm outside the face so its tool never shares the face's plane. The reply's `cells` is `{cells, clipped, outside, small, failed, corners}`. `region`, `from`, and `fit` stay with shape cells.
- An apply of more than 32 loops, of cells, or of a combined group echoes `stored` with its loops and steps counted (`"400 loops"`) instead of listed.
- **`section {..., saveAs: "name"}`** writes the answer as recipe data, `<name>.json` in the workspace (the file `data {name}` reads, folders made, through a temporary file and a rename), and replies with counts only: `{saved, path, bytes, sha256, sections, points, areasMm2}` (`areasMm2` up to 50 planes). A saved answer is not held to the 100,000 points of a reply, only to the 4 MB a recipe reads. A recipe's own `section` call is refused `saveAs`: it reads the answer directly. So a mesh measured at 45 levels goes from the STL into a recipe without its loops passing through the model.
- **Typed wrappers** in `lime-recipe`: `s.face_outline(&part, face, inset)`, `s.section(&part, origin, normal)`, and `s.sections(&part, args)` give `Section {frame, origin, turn, region, loops, area}`, with `region` a `geom2d::Region` of the sampled outline and `sec.extrude(op, depth, loops)` the extrude in that frame; `Section::all(&json)` reads a reply or saved data. `s.apply_many(&part, "cut", ops)` is `model_apply_batch {combine}` and gives `Combined {applied, failures}`.
- A revolve or a loft section takes one outline with its holes. Several outlines are refused with the way: one op each, applied together by `model_apply_batch {combine}`.
- **`recipe_run`** reports a running call as `call N of about M, line L (tool)` in its progress, with M from the last run of the same name (I21); `section` is on its allowlist.

The synthetic honeycomb tray of the plan's section 2 (300 × 120 × 100 mm, 5 mm walls, a 3 mm rib slab, 115 hex cells of 10 mm side with 2.4 mm ribs, a 1.5° draft and 2 mm rounded nodes) built cell by cell in 38–40 s on the owner's machine; one extrude of its 115 loops takes 3.0 s for the whole recipe, `combine` 2.7 s, and an `array` of loops clipped to the real floor 4.5 s, with the same volume for the first two as the cell-by-cell build.

#### The op schema a client sees

`op` on `model_apply` lists every kind as a typed branch with `type: "object"` at the top. A client that drops a bare `oneOf` showed `op` as an empty object, so a caller had to read the source to learn the fields. Every branch is `additionalProperties: false`. An unknown field is refused with the right name where the server knows it: `op.size is not a field of this tool. Use dx, dy, dz for a box, or radius and height for a round kind.` (`FIELD_HINTS`). Before this, a Boolean dropped `size` silently and built a 20 mm cube. `model_probe`, `model_edit`, and the items of `model_apply_batch` and `model_build` point at `model_apply`'s op, so the list is not four copies long. `validateTool` checks them, and every nested `op` of a pattern or mirror, against the same branches (`checkOp`).

`tools/list` does not send those branches. Every client reads the whole list each session, and model_apply's `op` with every kind inlined was 28.9 KB of a 78.8 KB list (about 7,200 of 19,700 tokens). The list sends `op` as `{kind}` with the kind names in an enum and one line per kind in its description (`OP_SUMMARY` in `mcp/schema.ts`), so model_apply is about 3 KB and the list about 54 KB. The full branches stay in `TOOLS`, and the server still checks every call against them. `guide {kind: "fillet"}` returns one kind's full schema as a client may send it (numbers may be text, points anchors), its summary line, and the `ops` guide's lines about it. A refused op ends with the fields its kind takes, so a caller that guessed from the summary learns the shape from the refusal: `input.op.radius is not a field of this tool. A fillet op takes edges (required, list or object), size (required, number), label (text). guide {kind:"fillet"} has its full schema.` Inside a pattern or mirror, the innermost op on the refused path names the kind.

`mcp/schema.test.ts` used to hold the list to a token budget (750 tokens a tool, a total for the list). Discovery replaced it with a bound on first contact only; see "Discovery: four tools first, the rest on demand" below.

An echoed op (`stored`, `typed`) keeps the fields its primitive reads (`cleanOp`). A box no longer comes back with `radius: 30`.

`solid_new` returns `bounds` in the part frame, which is model space until `model_place` moves the part. `session_info` returns `model`: the op kinds, composite kinds, primitives, `maxStepsPerCall` with `stepLimit` (a sentence: one composite, batch, or build makes at most 400 kernel steps, as the app's composite tools do, and the op that would pass that is refused; a history has no limit; it was `maxSteps` in 3.1.0, which read as a limit on the history), and guide topics. `guide {topic}` returns the guides as a tool, for clients that do not read resources; `ops` is the op reference with worked examples and `compose` is the few-call flow. `project_save {ifExists: "refuse"}` leaves a file of that name alone.

### Slicing

| Tool | Maps to | Returns |
| --- | --- | --- |
| `machine_list` | built-in tables plus any `.limemachine.json` loaded into the session | printers and filaments, paged, no API keys |
| `machine_select` | `enginePrinter` in `src/ui/machine-library.ts` | the `PrinterProfile` that will be sent, and a note that start G-code is applied only at export |
| `machine_load` | `parse` of `.limemachine.json` | the same, or the file's error sentence |
| `settings_apply` | `PresetSettings`, or a `.limeprofile.json` | a diff against the factory defaults, not the whole settings object |
| `slice_start` | `POST /api/jobs` with `includeGcode: false` and `includePreview: false` | `{job, status: "running"}` |
| `slice_wait` | SSE then `GET .../result` | estimate, warnings, `meshId`s |
| `slice_cancel` | `POST /api/jobs/{id}/cancel` | `{ok: true}` once the status is `cancelled` |
| `gcode_summary` | the copied engine text, after `withFooterGrams` for the numbers | seconds, grams, cost, feature rows from `groupFeatures`, warnings, first and last 30 lines, and any line that is not in the known command set |
| `gcode_export` | `printableGcode` with an explicit clock, write under the workspace | path, byte length, sha256 |
| `export_3mf` | `encode3mf` | path and byte length |
| `calibrate` | `POST /api/calibrate/...` | path of the tower G-code. Phase 2. Not in the MVP schema set |

`slice_start` commits the Model tree first, as a slice already does (`fx.commitModel` in `src/app/slice-run.ts`) and as Export does (`src/app/files.ts`), so the mesh bytes are the shown solid. The UI also sends `includePreview: true`. The MCP default is false: the preview polylines are not a tool result, and `SliceRequest` still runs estimates and G-code when preview is left out.

The request builder must be the UI's builder. A parallel builder that only fills `layerHeight` and `blend` will not match a project that has brim, paint, modifiers, or a belt. The MVP can start with the fields a one-object speed slice needs, and the golden test is the gate for each added field. The design does not add request fields.

Warnings included in `slice_wait` and `gcode_summary`, using the existing sentences:

- `meshWarningText` for `warnings` code `mesh-repair`
- `inAirWarning` for `inAir`
- `coverageWarning` for support gaps
- `humanEngineError` when the slice returns 400

`settings_apply` returns the names of fields that differ from the factory preset. It does not dump `PresetSettings`.

### Inspection

| Tool | When | What the model receives |
| --- | --- | --- |
| `mesh_stats` | not a separate MVP tool. `mesh_import` and `plate_list` already return triangles, the box, and off-bed notes. Repaired-layer counts arrive on `slice_wait` | the same fields, from the session, with no second upload |
| `model_describe` | phase 2 | faces and edges, paged |
| `measure` | phase 2 | one distance |
| `layer_summary` | after a slice that was asked for `includePreview: true` on a follow-up, or from counts on the reply | layer count, Z of first and last, per-layer seconds if present. Not the polylines |
| `render_view` | any time | the PNG inline, and its path in the workspace (without `name`: `renders/`, never replacing an earlier file) |

`render_view` has no engine support. It draws the stored tessellation with the server's own renderer: a key light from the upper left, a weaker fill from the right, and a sky term, so faces that look the same way to the camera still read apart, then CAD-style lines over the shading (`edgeInk` in `mcp/render.ts`). A line is an open boundary, a crease sharper than 25°, or a silhouette, found on the mesh and drawn only where no nearer face covers it. A tessellated curve's facets meet at less than 25°, so a cylinder shows its outline and not its facets. Before this, a headlight was the only light, and every face square to the view was one grey: a front view of a wall with windows was a blank shape. The tool result is the path, the camera name, and the pixel size, and the same PNG comes back as an MCP image content block (`type: "image"`, base64, `image/png`) after the text block. `inline: false` returns the path alone. `layer_image` does the same. A default long edge of 768 px is enough for a model to see a hole. It is not a mesh.

Cameras sit on the part's own axes, orthographic, Z up. `front` is a camera on −Y looking toward +Y, so it shows the −Y face with +X to the right. `back` is the +Y face. `left` is from −X and `right` from +X. `top` has +X right and +Y up, `bottom` is from −Z, and `iso` is from −Y, +X, and above. `direction: [x, y, z]` runs from the part to the camera, and `up` (default Z) turns the picture. `views` takes up to six camera names or `{direction, up}` objects and returns one image each, in the order asked, with one file each. It does not tile.

`op` takes a boolean op as `model_probe` does and draws its tool shape in orange over the solid, through it where the part is in front. It is built from the sizes alone with `primitiveMesh`, placed by the object's workplane and pose as `model_probe` bakes it, and never sent to the engine. The result adds `ghost: {colour, touchesSolid}`. A hole, fillet, or split is refused: "A preview needs a boolean op."

Layer polylines stay off the default slice (`includePreview: false`). A later `layer_page` can return one layer's path lengths by feature. Returning the polyline coordinates is a debug file, same as the mesh.

### Auto ribs

`ribs_plan` and `ribs_apply` (in the `stress` group; `guide {topic:"ribs"}` has the flow, every default and the zone kinds; plan in `docs/plan-auto-ribs.md`, step 6). The route copies the Stress study's:

- **Wall.** The session poses the solid's mesh (the same plate-quality mesh that is committed and sliced, not the Model view's display mesh) into the frame its Model numbers are typed in, resolves the pick (`wall.faces`, or `wall.face {normal, nearPoint}`, which takes curved faces too), turns an obstacle zone's object into its triangles in that frame, and runs `ribWall` (`src/modeling/rib-wall.ts`): the wall's mid-surface, thickness, joined borders as holds, loads, zones and the clearance in front of it.
- **Rules.** `src/modeling/auto-ribs.ts` fills the defaults from the process, the nozzle and the wall, and finds which flange underside prints over the wall for the printer's build direction (`planFlange`).
- **Engine.** `ribPlanStart` on the slicer's engine process (`crates/lime-mcp-engine`, `lime_sim_bridge::ribs::RibJob`) reads `ribWall`'s request on the wire (camelCase serde structs that refuse unknown fields; a `null` clearance is no cap) plus rules, goal and options, and runs `plan_ribs_with` on a thread of its own. Stage events and every rib added, changed or removed are queued; `ribPlanPoll` drains them, `ribPlanCancel` sets the planner's cancel flag and the plan as it stood comes back marked `stoppedEarly`. A start or a poll answers at once, so a slice can run beside a plan.
- **Job.** `ribs_plan` always answers with a background job (`startsAsJob` in `mcp/session/shared.ts`). A wait on it gives `stage`, `fraction` and `ribs: {events, totals}` (each event once; the rest come with the result). `slice_cancel` stops it (`ribs_plan` is stoppable). A plan alone is `shared`: other calls run beside it. With `apply:true` it holds the part like any edit.
- **Back to the part.** The plan's polylines are on the mid-surface; `ribPathsFromPlan` takes them onto the wall's face. Each rib's sections (one per stretch) are checked against the rib's own direction (`fitFlanges`). `ribs_apply` builds them as one `ribNet` step through `model_apply` (one History row, `auto` keeping the request), split where height or section changes, and reports the measured volume and `model_check` before and after; `verify:true` runs the sliced Stress study before and after with faces found again on the ribbed part (`remapFaces`).

- **Load cases.** `loadCases: [{name?, weight?, loads}]` gives 2 to 8 named cases (one is allowed and stays a case), each with a weight (default 1) and its own loads, in place of `loads` (both together are refused). The planner weighs them as Σ wᵢ·Cᵢ/Cᵢ⁰: each case's compliance over its own bare compliance, so a heavy case does not drown a light one; one case plans exactly as one `loads` did. Refused, by case number: a case with no loads, a weight that is not above 0, more than 8 cases, and two cases with one name ("Two load cases are named "lid" …"; a case with no name is "Case N" by its place). The panel builds the same request (`loadRequest` in `src/auto-ribs.ts`) and quietly fixes what the tool refuses: a weight of 0 is 1 and a shared name gets " (2)". `plan.cases` lists `{name, weight, factor, bare: {deflectionMm}, ribbed: {deflectionMm}}` per case beside the combined `stiffnessFactor`, and the sentence adds "Per case: " with each name and its factor. A case whose loads all miss the wall is refused by its name (`off-wall` with `missed[].case`).
- **Folded walls.** `wall.folded: true` (default false) also takes every thin face joined across a sharp edge (over the growth angle, under 150°), so a cover's floor and side walls are one shell, solved folded: ribs cross the creases (a trace unfolds across one over 20°), rib feet stand on faces, and a thick region (a boss, a solid rim) stays a stiff patch at its real thickness. `wall.faces.folded` in the reply lists the faces taken across an edge. Off, the wall is exactly as before.
- **Moulding checks.** With `process: "moulded"`, `plan.moulding` is a report that changes nothing (`src/modeling/moulding.ts`): six rules with their worst number and pass, `{rule, threshold, worst, pass}`: base thickness without the fillet at most 0.6 × the wall, root radius 0.25–0.5 × the wall, height at most 3 × the wall, draft at least 0.5°, the junction circle at most 1.2 × the wall, and at least 2 walls of steel between parallel ribs. `flags` name the rib (from 0), the stretch or the other rib (a crossing, a tee, or beside), the number and the limit; a flank that faces against the pull is an `undercut` flag of the draft rule. `pull` names the mould's pull direction; without it each rib's draft is read along the normal of the wall it stands on. A folded wall checked with no pull says so in `plan.moulding.notes` and in the reply's `notes` (ribs on the side walls may be undercuts for one pull). Filament and resin replies carry no `moulding` key.
- **Verify per case.** `ribs_apply {job, verify: true}` (or `ribs_plan {apply: true, verify: true}`) on a plan with load cases runs the sliced Stress study once per case, before and after, each with the loads of that case that landed on the wall: `verify.cases` is `[{name, before, after, change, stiffer}]`. One case is two slices and two solves; each further case adds two. A plan with `loads` verifies as before (`verify.before`, `after`, `change`, `stiffer`, `setup`).
- **`ribs_apply`** takes `job` (a finished `ribs_plan` job) or `plan` (the plan as `ribs_plan` gave it, with its `fingerprint`), and `label`. It refuses a plan for another solid or another step (`stale-rib-plan`). The `ribNet` row keeps the request under `auto`, so the app's Auto ribs panel reopens a row the tool made on its wall faces, folded when the request was; its holds, loads and cases are typed in the tool's own form and are picked again in the panel.

Refusals: `bad-wall`, `off-wall` (a hold or load that misses the wall; `ifMissed:"evenPressure"` plans without it and says so), `bad-zone`, `bad-goal`, `bad-argument` (among others a load case refused as above), `bad-load`, `rib-plan-failed`, `rib-plan-lost`, `stale-rib-plan`, `bad-rib-plan`, `bad-study`.

### Resources

Resources are reads. They do not slice and they do not apply.

| URI | Contents |
| --- | --- |
| `lime://session` | handles, selected machine, dirty bit, running job. A few hundred bytes |
| `lime://machines` | built-in printers and filaments, names and bed size, no secrets |
| `lime://project` | object list and settings diff. Not the embedded mesh |
| `lime://object/{id}/history` | the history page |
| `lime://slice/latest` | the estimate and warnings |
| `lime://gcode/latest/summary` | the same text as `gcode_summary` |

G-code bytes are not a resource. They are the export file. A client that wants the text reads the workspace path the export returned.

### Prompts

Short prompts, not tools. They tell the client which tools to call. They do not embed mesh bytes.

| Prompt | Tells the client |
| --- | --- |
| `slice-for-machine` | import, select printer and filament, slice, report time and grams, do not send |
| `hole-on-face` | describe, set a face workplane, probe a through hole, apply only if `ok` |
| `split-fillet-export` | probe split, apply, probe fillet on an edge from `model_describe`, export STEP, then slice |
| `explain-slice-failure` | read `lime://slice/latest` and the warnings, propose one next tool call |

### Token cost

A cube slice JSON with preview and G-code is far larger than a context window needs. The default tool result for `slice_wait` is the estimate, the warnings, and the handles. Budget: under 2 KB for that result. History pages are one line per node. Face and edge pages are the caller's `limit`. The tessellation stays in the server. This is the same split the UI already uses when it parks G-code and keeps the preview itself.

#### Lean replies

An audit of 36 real sessions (2,914 calls) measured where reply tokens and round trips went. Each default below changed for it, and each has a switch that gives the earlier reply.

- **Guides in sections** (`mcp/guides.ts` `guideSections`, `mcp/guide-sections.test.ts`). `guide {topic}` on `ops`, `recipes` and `ingredients` answers an index: each section's name, its size in tokens and a few words on what it covers (ops about 325 tokens where the text is 5,724; recipes 246 of 4,394; ingredients 135 of 1,487). `guide {topic, section}` returns one section's lines unchanged, or a few as `"a,b"`; an op kind is a section of `ops` under its own name. `full: true` returns the whole text as before. The recipes guide's kept ingredients are its `library` section. The other guides are short and answer their text, and `lime://guide/*` resources are the whole text.
- **Lean face and edge rows** (`mcp/lean.ts`, `mcp/lean.test.ts`). `model_describe`, `faces_find` and `edges_find` called from the chat round every number to 1e-4 (no `1.1368683772161603e-15`, no negative zero; a frame's `turn` keeps its 1e-6). A face row is `index`, `areaMm2`, `normal`, `centre`, `kind` and, for a round face, `radiusMm`, `axis`, `axisPoint`; its `frame` comes when three rows or fewer come back or with `frames: true`, its `bbox` with `bbox: true`. A straight edge is `index`, `lengthMm`, `start`, `end` (its `mid` is halfway and its `dir` runs from one to the other); a curved edge keeps `mid`. `model_describe {limit: 0}` answers the volume, the box, `faceCount` and `edgeCount` with no rows. `full: true` on the call gives the reply as it was, and `LIME_MCP_LEAN=0` does so for the whole server. The trim is done by the session after the call ran, and only for a call from the chat: a step of a recipe, a kept plugin or a plan reads the reply the shared code builds (`src/modeling/model-calls.ts`, which the app's recipe calls use too), so a recipe replays byte for byte and a plan's `$N.faces.0.frame` still resolves; a plan's own reply carries the lean rows. On a box with a hole and a turned boss: `faces_find` 949 tokens to 308, `edges_find` 683 to 383, `model_describe` 1,341 to 717, `model_describe {limit: 0}` 58.
- **A blend's picked edges, once** (`leanEcho` in `mcp/lean.ts`). `model_probe`, `model_apply` and `model_edit` of a fillet, chamfer or transition echoed the picked edges three times: `edges`, `stored.edges` and `typed.edges`, on a refusal too. Past 32 edges the chat's reply has `edges: {count, first}` with the first 16, and `stored.edges` and `typed.edges` read `"N edges"`; send the selector again to apply (the counted echo is not an op), and `edges_find` with the same selector lists them all. 32 or fewer are echoed as before, `full: true` gives the whole echo, and a recipe's or a plan's step reads it whole. On a plate with 24 square holes, a fillet of its 100 vertical edges: the probe 398 tokens to 128, its refusal 352 to 82, the apply 227 to 35.
- **Changing a build without sending it again** (`patchSteps` in `mcp/edit-patch.ts`, `mcp/edit-patch.test.ts`). In back-to-back `model_build` calls 65% of the ops bytes were unchanged. `model_edit {object, patches: [...]}` changes a `model_build` object's ops in one call and one rebuild, each entry in order on the ops as the entries before it left them: `{node, patch: {field: value}}` sets fields of a step (a dotted key reaches into an object; null removes one), `{node, remove: true}` takes the step out, and `{insert: op, after: node}` or `before: node` puts a new op there (with neither, at the end). `node` is a label or the op's number from 1, which also tells two steps of one label apart. Nothing changes unless every entry is good; a refusal names its entry (`patches[1]: ...`). The rebuild is the build's own resume, so the ops before the first change are reused. A `model_build` of more than one op ends its reply with one line, `edit`, naming this form; `model_edit {node, patch}` is unchanged. In the test's five-op build, four changes are 323 bytes as patches and 699 as the build sent again; one changed field is about 60 bytes whatever the build's size.
- **`model_edit {node, op, probe: true}`** checks the op on the solid the step is applied to and edits only if it passes, as `model_apply {probe: true}` does; a failed check is the probe's own refusal with `applied: false`. Without it the edit still needs a passed `model_probe`, and that refusal now names `probe: true` (nine of nineteen audited `model_edit` calls were refused, six of them for the missing probe).
- **Forms that save a round trip** (`mcp/batch-forms.test.ts`), all additive. `surface_at {object, rays: [{point, direction} | {x, y}, ...]}` asks up to 500 rays of one solid (it was called 224 times in the audit, 194 right after another): the reply is `{ok, frame, hits}`, one row a ray in order, each what a single call answers without `ok` and `frame`; a ray that misses or is not a ray is `{hit: false, reason}`. `object_remove {objects: [...]}` removes several objects in one undo step, and removes none when a handle is unknown. `commit: true` on `model_apply` and `model_apply_batch` runs `model_commit` after an edit that applied (a batch was followed by `model_commit` 22 times): the commit goes through the same path as a call of its own, so the window gets the same snapshot and receipt, and the reply gains `committed` and `commit`, the commit's own answer; a refused edit commits nothing, and inside a recipe the flag is left alone, since a run commits its parts when it ends. `model_build` already commits unless `commit: false`. The gain is calls, not bytes: six rays are 453 bytes in one reply against 573 in six, and a batch with its commit is 219 bytes against 157 and 45 in two calls.
- **A plan's reply carries the results that were read** (`planSteps` in `mcp/session/work.ts`, `mcp/plan.test.ts`). `plan_run` returned every step's whole result, though most steps only hand a handle to the next. A step's result is now in full when it is the last step run, when it was refused, or when a later step's `$N` reference names it; any other step is `{step, tool, ok}` with the `object`, `node` or `job` it made. `results: "last"` keeps only the last and a refused step in full; `results: "all"` gives every step's result as before. References resolve against the whole results either way. The plate is autosaved at the plan's step boundaries, for at most a fifth of its time: a plate of 336 parts takes a second or two to write, and 20 quick steps on it took 41 s when each was written and take 4 s now. A step that can run long (`LONG_CALLS`) and the plan's end always write what is owed. A five-step plan (new box, describe, top face, edges, workplane on that face): 712 tokens with `results: "all"`, 165 by default, 77 with `results: "last"`.
- **`session_info` says what never changes once.** The `model` block (op kinds, primitives, the step limit, the guide names) and the Tandem sentences (`note`, and `why` and `url`) come on the first call of a session, with `verbose: true`, and, for the Tandem ones, on a call that finds the bridge in another state than the last one said. `tandem.bridge`, the person's context, receipts, the engine, workspace, printer, filament, jobs, assemblies and the plugin and nugget counts come every time. On the real engine with no window: 403 tokens the first time, 153 after.
- **`gcode_summary` without the G-code lines.** The first and last 30 lines (`head`, `tail`) were 60% of the reply; `gcode_read` reads any lines. They now come only with `lines: true`, which also gives the numbers unrounded, as the reply was; without it `seconds` is whole and grams and cost are to 0.01, in the total and in each feature. A box with a hole and a boss, sliced: 767 tokens to 263.
- **`slice_wait` keeps its own limit** (`mcp/slice-wait.test.ts`). The wait awaited `engine.slicePoll` with no deadline. The poll is asked of the slicer's child process, which answers its calls in turn (a calibration tower, a blend comparison and a stress study run in the same process), and a finished slice crosses over whole, G-code included, and is parsed twice. The poll now races the wait's deadline. A poll still out when the wait ends stays on the job (`Job.polling`) and the next wait takes its answer rather than asking again, so a finished result is asked for once and never dropped; a poll that fails after the wait gave up is thrown by the next wait. With a stand-in poll that answers after 600 ms, `slice_wait {timeoutS: 0.1}` answered in 604 ms before and 106 ms now. The G-code still rides in the poll's reply: the session reads it from memory for `gcode_summary`, `gcode_read`, the layer tools and the export, so keeping it out needs the engine (`crates/lime-mcp-engine`) to write it to a file or to hand it over in a call of its own, which is a Rust change.
- **Left out: the Tandem receipt wait.** A plate-changing call still reads the receipts list every 100 ms for up to 1.5 s. Shortening it needs the app's bridge to answer a wait for one receipt; `docs/plan-tandem.md` ("Not built: the receipt without polling") says what the Rust side needs.

With `LIME_MCP_TOOLS=core` or `all`, the server's `instructions` (`mcp/protocol.ts`) name these forms in two sentences, for a client that reads nothing else. With the default discovery list they are in the tools' own descriptions and fields, which `guide {tool}` reads.

#### Discovery: four tools first, the rest on demand

The plan is `docs/plan-mcp-discovery.md`. Before it, the tool list was held to a fixed token budget that was full to the token: 5,649 of 5,650 for the first list and 18,249 of 18,250 for the flat one. Every new field was paid for by cutting another tool's words (#670, #673, #674). Now an agent learns the interface by asking, and the only token bound is on first contact.

**First contact.** `tools/list` sends four tools: `guide`, `call`, `plan_run` and `session_info` (`FIRST_TOOLS` in `mcp/groups.ts`). The server's `instructions` (`DISCOVERY_INSTRUCTIONS` in `mcp/protocol.ts`) say how to find and call, and give one line per area (core, model, paint, supports, plate, layers, calibration, machines, stress; `AREAS` in `mcp/catalog.ts`). An area line says what the area is for and never names its tools, so a new tool does not change it. Together they come to about 1,440 tokens, where before they were 6,027. `schema.test.ts` holds them to 1,500 tokens.

**Finding.** Discovery is one tool, `guide`, over one catalogue (`mcp/catalog.ts`). The catalogue reads what already exists: `TOOLS` (descriptions and field descriptions), the op kinds, the kind texts and the guides.

| Ask | Answer |
|---|---|
| `guide {query:"paint a seam"}` | Up to 8 ranked lines (tools, a tool's matching fields, op kinds, kind texts, guide sections), each ending with the call that reads it in full. Ranking is word overlap; a word in a name or a field name counts three. |
| `guide {tool:"mesh_import"}` | The full description, the area, one line per field (shape, required, description, plus one nested level), example calls from `mcp/examples.ts`, and for op tools the kind names. `schema:true` adds the raw JSON schema. |
| `guide {kind}`, `guide {topic, section}` | As before. |
| `guide {group:"paint"}` | The area's tools, one line each: the first sentence of each description. |
| `guide {}` | The map: areas with tool counts, and the topics. |

**Calling.** `call {tool, args}` runs any tool by name through the same path as a direct call: validation, numbers as text, lean replies, progress, the long-call detach, autosave, the bridge mirror and inline images. It never opens a group, so a session that uses `guide` and `call` never sends `notifications/tools/list_changed` and never makes a client re-send its tool list. A plan step may be a `call` too. Through `call`:

- an unknown tool answers `There is no tool named mesh_inport. Close: mesh_import, … guide {query} finds tools by task.`;
- a wrong field answers with the tool's fields, and when a refusal cuts the list at 16 it adds `guide {tool:"…"} lists every field.`;
- a wrong op field answers with the kind's fields, as before.

**Compatibility.** A direct `tools/call` of any tool still works, listed or not. It still opens that tool's group, so a client that re-reads the list sees the group from then on. `tools_enable {groups}` still lists a group natively and sends `list_changed`; it takes `core` as well, and its note now points at `call`. `LIME_MCP_TOOLS` picks the starting list: `discovery` (the default), `core` (every tool outside a group plus `tools_enable`, the list before discovery, with the old instructions plus one sentence about `guide` and `call`) or `all` (every tool). `LIME_MCP_TOOL_GROUPS=0` still means `all`. These modes send the full descriptions, which no budget bounds any more: about 6,180 tokens for `core` and 19,270 for `all`.

**Clients checked.** On Claude Code 2.1.312, against the installed server in a Code-tab session, `tools_enable {groups:["calibration"]}` sent `list_changed`, but the four calibration tools never appeared in the session. Claude Code also turns an `items: {enum}` into `items: {}`. Against the new server, `claude -p --model haiku` with a scratch config (fake engine) sliced an imported cube on its first try. It read `guide {topic:"slice"}` and `session_info`, then made six `call`s with no refusal. The MCP SDK client in `mcp/stdio.test.ts` re-reads the list only when asked. Claude Desktop, Cursor, ChatGPT and Grok were not checked. The design relies on nothing from any client beyond `tools/list` and `tools/call`.

**Cost by task.** `mcp/bench/discovery-cost.ts` counts the interface text for three tasks: instructions, tool lists and every discovery reply, plus the `call` wrappers. "Before" assumes a client that re-reads the list after `tools_enable`, which was the cheapest case.

| Task | Before | Now |
|---|---|---|
| Slice an imported mesh | 6,027 | 2,049 (34 %) |
| Build and edit a small model | 13,871 | 3,335 (24 %) |
| Couple and turn a gear train | 15,341 | 4,540 (30 %) |

Discovery costs more only when a session reads many tool docs one by one. Reading `guide {tool}` for more than about ten core tools (300–550 tokens each) passes the old 6,027-token core list. The worked guides (`guide {topic:"slice"}` names the slice path's fields) and `guide {group}` keep that rare. A client or person who prefers the old trade sets `LIME_MCP_TOOLS=core`.

**Tests.** `mcp/schema.test.ts` bounds first contact only (1,500 tokens, exactly the four tools, instructions that name no other tool beyond the slice path, every area mapped). It also checks that:

- every tool except the old `plugin` alias is in the catalogue;
- a search for a tool's name finds that tool first, and a search for an op kind finds the kind;
- `guide {tool}` gives every tool a line for each field and an example, and one tool's reply fits 3,000 tokens, a bound that touches only that tool;
- every tool's first sentence stands alone in 20–200 characters;
- every example in `mcp/examples.ts` passes `validateTool`.

The per-tool budget and the whole-list budget are gone. `mcp/stdio.test.ts` drives discovery and compatibility over stdio with a client that reads the list once.

Tool groups (`mcp/groups.ts`) remain the areas of the catalogue and what `tools_enable` lists. History, before discovery: tool groups (`mcp/groups.ts`) are on by default; `LIME_MCP_TOOL_GROUPS=0` restores the flat list. The server declares `capabilities.tools.listChanged: true`, adds a sentence about groups to `instructions`, and lists only the core tools and `tools_enable` (28 tools with `plan_run`, about 4,500 tokens; the flat list is 93 tools, about 17,200). `tools_enable {groups}` adds `model`, `paint`, `supports`, `plate`, `layers`, `calibration`, `machines`, or `stress`, and sends `notifications/tools/list_changed`; its description names the tools of each group in a few words so the first open is the right one, and `schemas: true` returns the opened tools' schemas in the reply. A call to a tool of a closed group opens the group and runs (the result carries `groupOpened`), including as a `plan_run` step. That is the fallback for a client that ignores `list_changed`: Claude Code re-reads the list in interactive sessions, in `-p` mode and in the Agent SDK (docs: "Connect Claude Code to tools via MCP", with regressions reported on some versions and transports); Cursor's behaviour is unconfirmed, so the server cannot rely on it. A client that does not refresh and refuses names missing from its list still reaches every tool through `plan_run {steps: [{tool, args}]}`, with schemas from `tools_enable {schemas: true}`. An environment variable was chosen over an `initialize` parameter: the client config already sets the server's environment, and no client has to send a field outside the protocol. The default needs no setting. With `LIME_MCP_TOOL_GROUPS=0`, `tools_enable` is not listed, and if called it says every tool is already listed. Budgets (`mcp/schema.test.ts`): the first list stays within 4,600 tokens, the flat list within 17,700.

`plan_run {steps: [{tool, args}]}` (`mcp/plan.ts`) runs up to 250 calls in one request, so a sequence that needs only handles and numbers from earlier replies costs one round trip. It is declarative: no code from the caller runs. A string argument that is exactly `"$N"` or `"$N.path"` is a reference. N is the 1-based number of an earlier step. The path is field names and list indexes split by dots (`"$1.object"`, `"$2.faces.0.index"`), and the value is put in as it is, so a number stays a number. A string that starts with `"$$"` is a literal `"$"`. Before any step runs, the plan is refused with a sentence that names the step and the argument's path when a reference is malformed or names a step that does not run earlier, or when a step is `plan_run`. Each step goes through the same path as a call of its own (`runCall`): numbers and expressions, validation, tool groups, the bridge mirror, undo steps, and the autosave. The plan stops at the first step that throws or answers `ok: false`, and at a reference whose path holds nothing (`Step 3: $2.margins.0.value names nothing: step 2's result has no margins.`). The reply is `{ok, steps: [{step, tool, result}], failedStep, reason}`, with the images of any `render_view` step. Steps that applied before the failed step stay applied. A step never detaches on its own. The whole plan does: past `LIME_MCP_REPLY_S` it answers with a job, `slice_wait` returns the plan's reply, other edits wait for it as for any job, and `slice_cancel` stops it at the step it is on (a batch, build, or composite step is taken back). Instead of `steps`, `path` names a file inside the workspace (`resolveWorkspaceData` in `mcp/workspace.ts`, up to 8 MB) that holds a JSON list of steps or `{steps, results}`; the file's steps are checked as typed ones are, and a refusal names the file. Giving both `steps` and `path`, or neither, is refused with a sentence; a `results` in the call wins over the file's. `results` is `"last"`, `"all"`, or a list of 1-based step numbers whose results come back in full (a refused step always does); a number outside the plan is refused. Each step runs under its own context (`stepContext` in `mcp/session/work.ts`), so a step's own progress no longer overwrites the plan's: `slice_wait` and progress notifications report (finished steps + the running step's share) / steps, where before a long plan showed the step's number (often 0) throughout. `lime://guide/plans` shows when a plan saves round trips and when separate calls are better: whenever the next call depends on looking at a result.

`recipe_run {source, path, name, params, object, mode, maxSteps, autofix, timeoutS}` (`mcp/recipe.ts`, crate `crates/lime-recipe`) runs a Rust recipe: a `main` that builds a part with loops, conditions, and arithmetic between its calls, where `plan_run` has none. The plan is `docs/plan-recipes.md`. lust (lust-lang's release package, pinned in `tools/lust/LUST_VERSION` and `tools/lust/LUST_SHA256`; `tools/lust/install.sh` fetches and checks it) builds it: `LIME_LUST` when set, else the copy the Windows, Linux and macOS installers ship in `mcp/lust` beside `server.mjs` (lust, lust-core, tinycc and lust's library, with their licences; `tools/lust/stage.sh`), else `lust` on PATH. The bundled copy finds its tcc from its own path, so nothing has to be set. On Linux, tcc compiles against the system's C headers and links its C runtime, so the `.deb` depends on `libc6-dev`; an AppImage user installs it (`sudo apt install libc6-dev`). lust builds recipes with `--sandbox`, which refuses `std::fs`, `std::net`, `std::process`, threads, `include!`, and environment reads at check time with code L0532 and the line. The `auto` fix edits lust marks safe are applied, up to three rounds, and come back as `fixedSource` (a fix over 60 lines or 4 kB comes back as `fixedDiff` instead: a unified diff against the submitted source with 3 lines of context; `full: true` asks for the whole text); other diagnostics come back with code, line, and fix. **Rewrites for rejects** (lust 0.3.0): for valid Rust that lust refuses, a diagnostic can carry edits that are not `auto`, which turn it into Rust lust accepts: a long `assert!` with no message (L0809), `write!` into the recipe's own `io::Write` type (L0641), a closure in the initializer of a `const` or `static` (L0630), `#![no_implicit_prelude]` (L0522). Each changes something a program can observe, so they are never applied silently. Such a diagnostic comes back with `rewrite: {line, lines, with}`: put the `with` lines in place of `lines` lines from `line` (`with: []` removes them; a rewrite over 800 characters is left out and read from the fixed text instead). `autofix: "all"` applies them as well as the safe fixes, the edits of one diagnostic together, up to eight rounds, and the reply names the rejects rewritten in `rewrote` beside `fixedSource` or `fixedDiff`. The recipe's ingredients are never edited, by either. The loop is Lime Slice's own and not `lust fix`: lust's command edits the file it is given, which here is the recipe with its ingredients after it. A failed build is checked as well (`lust check --sandbox --json`), and its diagnostics are the check's when that fails too: the build names `write!` into a writer at the writer type and with no edit, the check at the `write!` with its rewrite. That is one more lust call for a build that failed (about 0.1 s), none for one that passed. The test recipe with all four rejects and an integer for an f64 answers a first check in about 145 tokens, and builds with `autofix: "all"` in four rounds, 1.7 to 1.9 s. **Asking lust about a position** (`lust query`, lust 0.3.0; `RecipeHost.query`): `recipe_run {source | path, name, query: "type 12:9"}` answers the type of the smallest expression or pattern at line 12, column 9 of the recipe, `{ok, type, of}`, where `of` is the text lust took (at most 80 characters); `query: "def 12:9"` answers where the name there is defined, `{ok, def: {of, line, col, text}}`: `of` is `local`, `fn`, `method`, `struct` or `enum`, `text` the definition's line (trimmed, at most 200 characters, so a method comes back with its signature), with `ingredient: "<id> v<N>"` and the line in that ingredient when it is in one, and `in: "lime-recipe"` with the line in the crate when it is there. The line and column are those of the recipe as the caller wrote it (1-based, a byte column, as diagnostics give it): the built text is the recipe with its ingredients after it, so a recipe line is the same line there, and a line of the answer past the recipe is mapped to its ingredient. Nothing is built or run, no part changes, and a checkpoint is not resumed; `mode: "apply"` or `"dry"` with `query` is refused. The text is written to the recipe's slot and checked in lust's daemon, so the program the slot holds is not built again for the text it was built from. It still answers when another fn has a type error. What lust cannot answer comes back as `recipe-query` with lust's sentence: a position outside a fn body, a name inside a macro call, the definition of a field, a const or a static, anything defined in std. `lust query` takes `--sandbox` and not `--max-memory`, so it is checked in lust's plain sandbox session, beside the session of the builds. lust 0.3.0's query also writes a program named after the file (`main.exe`) into the folder it is run from, at every query, and takes no `-o`: the server runs it in a folder of its own in the temp folder (`lime-recipes-<pid>/query`, removed by a later server once this one is gone), never in the folder the server was started in. Measured through `recipe_run` on a 200-line recipe: 63 to 68 ms a query (medians of 11; lust's own part is about 35 ms, the rest is starting it), 118 ms for a text edited since the last one, 0.2 to 0.6 s for the first in a cold session; replies of 12 to 37 tokens. With that program written under `%LOCALAPPDATA%\Lime Slice` instead (the shared recipe root) the same queries took 0.4 to 0.6 s each on the owner's PC. One string parameter rather than a mode and a position: it costs 20 tokens on the tool list, paid for by shorter descriptions of `path`, `full`, `profile`, `meshAtEnd`, `plugin` and `keep`, and the list is at 18,250 of 18,250 tokens. A recipe name keeps a warm build slot (four, least recently used goes first), so an edit and rebuild takes about 30 ms. lust also builds a memory limit into the program (`--sandbox --max-memory 1073741824`, lust 0.3.0; `RECIPE_MEMORY_BYTES` in `src/recipe/host.ts`): a recipe that holds more than 1 GiB prints lust's `error[L0532]` line and exits with code 101, and the run fails with "The recipe used more than 1024 MB of memory and was stopped.", the sentence the app's runner says for its own cap. Before, a recipe run by the server had no memory limit at all. The app's runner builds with the same limit and keeps its own cap behind it (a job object on Windows, the peak it polls on Linux); on macOS, where the runner cannot read a process's peak, lust's limit is the cap. The stop comes within about a 64th of the limit (a recipe keeping 32 MB blocks stopped after 992 MB, in 0.7 s); allocation-heavy code ran 2 % slower at most (1,415 to 1,449 ms under tcc, 434 to 441 ms optimised, which is inside the spread between runs). A lust without the flag is not asked for it. The binary runs with an empty environment and talks JSON lines on stdin and stdout: a start line with `params` and `context` (units, `bedMm`, `nozzleMm`, `object`), then one call per line with the recipe line that made it. Each call goes through `runCall` as a plan step does, limited to `solid_new`, `model_describe`, `faces_find`, `edges_find`, `surface_at`, `model_probe`, `model_apply`, `model_apply_batch`, `model_check`, `model_history`, `measure`, `section`, `model_place` and `object_place` (only on objects the run made, and relative to them or the bed, since a pose change is not a history step the run could take back), `log`, and `data`; tool groups do not gate them. `data {name}` is the host's own: it reads `<name>.json`, or `<name>.csv` as rows of numbers (a single column as one list), from the workspace, at most 4 MB, so a recipe's measured sections and tables never pass through the model; a missing name is refused with the names the workspace has. `path` reads the source from a `.rs` file in the workspace instead of `source`, and names the recipe after the file: an edit and rerun of the groovi skin sends 37 bytes instead of 19,390. Both resolve inside the workspace only, and the recipe itself still has no files (S13). A refusal goes back to the recipe as an `Err` it can handle. The run is a transaction: a panic, an unhandled refusal, a limit (`timeoutS`, 2,000 calls, 1 MB lines; a colour, a material, a fit or a line of the log builds nothing and is not counted, and from 1,500 calls on the progress and the reply say how many were made), a cancel, or `mode: "dry"` removes the objects it made and sends a part passed as `object` back to its step (`rolledBack`). An apply that reaches `done` commits each part it touched, and the steps it added to a passed part are one undo step labelled `recipe <name>`. `mode: "check"` builds only. `mode: "dry"` with `maxSteps: N` stops the recipe after N applied ops (a batch counts its ops) and answers `{partial: true, stopped, line, applied, metrics: {<object>: {volumeMm3, sizeMm}}}` before taking it back; `maxSteps` on an apply is refused. The reply is `{ok, object, metrics, created, replaced, removed, data, calls, refused: [{id, tool, line, reason}], notes, warnings, diagnostics, buildMs, runMs}`. An apply that made objects is kept with the project: `mcpModel.rustRecipes[name] = {source, params, objects, data, path}` holds the source as it built once per recipe name, with each data name it read (`{sha256, bytes, value}`), and `mcpModel.recipes[id].rust` names it on each object it made, which the Model panel shows as "Built by a recipe". `recipe_run {object, params}` with no `source` runs that recipe again, with the new `params` over the saved ones and the data it kept, so it rebuilds where the files are missing. New `source` or `path` under the same name, with an `object` that name made, runs the new source the same way (I22); with an object another run or nothing made, the recipe works on that part as before. When the apply succeeds, each new object takes the handle, list place, and name of an old one in turn (`replaced`), and its place on the plate and in the model unless the recipe placed it; old objects left over leave the plate (`removed`), and new ones beyond them keep their own handles (`created`). A run of the same name with no `object` leaves the earlier run's parts as they are, under their own entry (`<name>@<object>`), and the first of `warnings` says how to replace them instead (until 7.13.0 it was the reply's `earlier` field, which a client could miss). Up to 4.9.0 a rerun made new handles, and new source on the run's object left the old part beside the new one. Without lust the call answers `Recipes need lust` and nothing else changes. That is the Intel macOS app: lust's macOS build (tinycc patched for Mach-O by lust-lang's `scripts/build-tcc.sh`) is proven on Apple silicon only, so the Intel dmg carries none. Building lust on a Mac needs `brew install bash coreutils findutils gnu-sed` first. `lime://guide/recipes` has the API and an example; a recipe that builds under lust builds and runs the same under Cargo against the same crate.

**Where recipes build** (`mcp/recipe-root.ts`). A server's slots, its crate copies, lust's cache and lust's daemon socket are in one root kept between servers: `<Lime Slice's cache>/recipes/<key>` (`%LOCALAPPDATA%\Lime Slice\cache\recipes`, `~/Library/Caches/Lime Slice/recipes`, `$XDG_CACHE_HOME/lime-slice/recipes`; `LIME_RECIPE_CACHE` moves it), where the key is a hash of lust (its path and `--version`) and of every crate's `lib.rs`, so a new lust or crate builds in a root of its own. Before, the root was `lime-recipes-<pid>` in the temp folder and every server started cold: its first builds took 1.2, 1.5 and 1.5 s; a server that finds the root's daemon running takes 0.10, 0.07 and 0.07 s, and one that finds only lust's disk cache 0.9, 0.6 and 0.7 s. Servers that run at once share the root, the daemon and the cache, and each holds its own slots: `locks/<slot>.g<N>` names the slot's N-th holder by pid, a free slot is taken by creating `g1` and one whose holder is gone by creating the next number, both exclusive creates, and no lock file is ever deleted, so two servers never hold one slot (three servers building 25 programs each at once ran only their own; with all 32 slots of a major held a server builds in slots of its own). Servers that start cold at the same moment queue on the one daemon for their slots' first builds (2 to 6 s seen with three at once). The hosts of a root inside one process share one table of slots and one record of what each slot's program was built from. Nothing is stopped or removed at exit: lust's daemon ends itself after 30 idle minutes, and there is one a root. A server removes the `lime-recipes-<pid>` folders that older servers left in the temp folder when their process is gone (their socket file first, which stops a daemon still running there); `LIME_RECIPE_SWEEP=0` turns that off. The untrusted marks of optimised builds are one file each (`cache/opt-untrusted/<name>`), since servers now share the cache.

**Optimised builds** (`mcp/recipe-opt.ts`; the app's runner does the same in `crates/lime-recipe-runner/src/opt.rs`). The installers that ship lust also ship zig (`tools/lust/ZIG_VERSION`, the official release checked against `tools/lust/ZIG_SHA256` by `tools/lust/zig.sh`, trimmed to the host's own target in `mcp/lust/zig` by `tools/lust/stage.sh`, with its MIT licence and its libc's notices). With it, on Windows and on macOS, recipes build with lust's `--opt=bg` by default (lust-lang `docs/opt.md`); on Linux the default stays tcc until the optimised program is proven to send the same bytes there (zig's default glibc 2.28 target links the old `log@GLIBC_2.2.5`, whose NaN for a negative input has the other sign bit than the `log@GLIBC_2.29` that tcc and rustc link), and `LIME_LUST_OPT=1` turns it on anyway. On macOS the optimised build used to fail (the release's "recipes with lust --opt failed on macOS" warning); lust 0.3.0 builds without LTO under `zig cc` there, and CI's macOS MCP job runs the proof Windows has, which stops the job when it fails: the float maths against rustc, the native geometry bytes and the plugin corpus, first under tcc (that job had not run them, and a difference tcc has too is not the optimised build's), then with every build `--opt`, each test reported on its own. It passed on the pull request that added it and on main, so since 6.5.0 the optimised build is on by default on macOS; its zig cache is `~/Library/Caches/lime-slice`, a path with no space in it. With `--opt=bg`: the run at hand gets the tcc program as before, lust compiles the same sandboxed C with `zig cc -O2` (strict floating point, libm calls kept as calls) in the background, and a later build of the same source runs the optimised program. Its calls are the same bytes (CI runs the corpus, the float maths and the native geometry bytes with every build optimised). `recipe_run {profile: true}` says which ran: `profile.build` is `opt` or `tcc`. zig's own cache (its libc and compiler_rt, built once per machine in about a minute) is Lime Slice's, shared by the app and the MCP servers: `%LOCALAPPDATA%\Lime Slice\cache\zig`, `~/Library/Caches/Lime Slice/zig`, `$XDG_CACHE_HOME/lime-slice/zig` (`LIME_LUST_OPT_CACHE` moves it). Until a one-shot warm-up has filled it, which runs on its own without lust's daemon, builds stay tcc: a first `--opt` build in a cold cache would hold the daemon, and every build waiting on it, for that minute. The optimised binaries stay in each host's own lust cache (`<slots root>/cache/opt`), since lust keys them by the slot's path. lust's background build reads the slot's file when it runs, so a slot written while one is in flight marks it untrusted, and its binary is removed when it ends. Without zig (a checkout, the Intel dmg) builds are tcc, and nothing fails because of this. `LIME_LUST_OPT=0` turns it off; `LIME_LUST_OPT=1` turns `--opt=bg` on on any platform; `LIME_LUST_OPT=now` builds every recipe with `--opt` in the foreground (tests, the bench); `LIME_ZIG` names a zig for a checkout (`tools/lust/zig.sh` prints its folder; add `/zig`). A local installer build stages it as the release does: `tools/lust/stage.sh <lust checkout> src-tauri/resources/mcp/lust "$(tools/lust/zig.sh | tail -n 1)"`.

The crate carries the 2D geometry recipes kept writing by hand (`docs/plan-recipe-ingredients.md`, I1–I4): `lime_recipe::geom2d` has polygons, regions with holes, union, intersect, difference and xor for concave outlines, holes, and touching or overlapping edges, offsets (an outside corner rounded with the distance, an inside corner sharp, a corner with short edges reduced, never refused: the same rule as the sketch card's Offset), rounded and chamfered corners that report each corner as full, reduced or sharp, cleanup, and the `loops` JSON an `extrude` takes; `lime_recipe::lattice` has hexagon, square, brick and triangle cells and cells along a line, clipped to a region, with walls between them. `Session::data_f64` and `data_points2` read the `data` call's numbers and points. `lime://guide/ingredients` lists them with an example. The crate does its own sine, cosine and arctangent from basic arithmetic: lust's libm and rustc's differ in the last bit for some inputs on Windows, and a recipe must send the same bytes under both (`mcp/recipe-geom2d.test.ts` runs a sample both ways in CI).

#### Plugins: recipes kept and reused

`docs/plan-recipe-plugins.md` milestones 1 and 2 (`mcp/plugins.ts`, the `plugin` tool in `mcp/session/plugin.ts`). A recipe that worked is kept under a name and found and run again by a later chat, without its source passing through the model again.

- **The file.** A plugin is one `.rs` file: a `//!` front matter header (`plugin`, `title`, `version`, `description`, `author`, `made-by`, `api`, `lust`, `source-sha256`, `created`, `target`, `params` as one line of JSON), then the recipe as it built, so the file is a valid `main.rs` that lust and rustc build as it stands. The hash covers the body only, so new words keep the version and new code does not. A file whose body no longer matches its hash was edited by hand: the next `get` or run reads its parameters again (a describe run), bumps its version, writes it back, and says so once (`note`).
- **The library** is `plugins` in the app's data folder (`%APPDATA%\com.limeslice.slicer\plugins` on Windows, `$XDG_DATA_HOME/com.limeslice.slicer/plugins` on Linux, `~/Library/Application Support/com.limeslice.slicer/plugins` on macOS), or `LIME_PLUGINS_DIR`. It is the server's only write root outside the workspace, and only `<id>.rs` and `<id>.v<N>.rs` are written there, whole, through a temporary file and a rename. A new version keeps the old one as `<id>.v<N>.rs`, at most five.
- **Built-in plugins (6.8.0, `docs/plan-clock-parts.md`).** Five clock parts ship with the app: `clock-ratchet-wheel`, `clock-ratchet-click`, `clock-escape-wheel`, `clock-graham-anchor`, `clock-wheel-pinion`. `plugin list` and `nugget {action:"find"}` list them with `shipped: true`, and `recipe_run {plugin}` runs them like library plugins. A built-in wins its id: a library file of the same id is passed over (its code is still found by hash for parts already made with it), a save under that id is refused with a sentence, and a changed copy is kept beside it as `<id>-2`. `plugin remove` of a built-in is refused; where a leftover library file has that id, it removes the file only.
- **Other libraries (read-only).** `plugin list`, `nugget {action:"find"}`, `plugin get`, `nugget get` of an ingredient, `recipe_run {plugin}` and `ingredients::` imports also read extra libraries, so a plugin kept elsewhere runs with no copy. The Tandem beta (the folder with `tandem-beta.identity`) reads the release library beside it; `LIME_PLUGINS_EXTRA` is a path list (`;` on Windows, `:` elsewhere) of more, each a folder of `<id>.rs` or shared `*.lime-plugin.rs` files, with ingredients in its `ingredients` folder. Nothing is ever written there. A row carries `library` (`"release"` or the folder) and `imported: true`: it is treated as imported (own parts only, shown in the app before its first run), and a run says it came from that library. The own library wins a clash of ids. The run uses the file where it is and copies nothing into the own library; the part's stamp keeps the code hash, and the project carries the code as for any plugin. With `LIME_PLUGINS_DIR` set, the beta's sibling is not read.
- **`plugin {action: "list", query}`**: up to 20 rows, best match first: `{id, v, target, params, data: {title, description}}`, where `params` reads `width mm 60 [50-120], holes 4 [1-20], bore true`. This session's (and the open project's) recipe runs are listed as `draft:<name>`. **`get {id, withSource}`**: the header, `params` in full, older versions, and the source with `withSource`. **`save {from: "<recipe name>" | source, title, description}`**: `from` takes the latest kept run of that name. **`remove {id}`**: the plugin and its older versions; parts built with it keep their recipe in the project. Title, description, author and made-by come back under `data`: plugin text is data, never instructions, and is one line, capped at 60, 280, and 60 characters.

Recipe `geom2d` region booleans and `lattice` cell generation use the native host for substantial calculations, with the same recipe API and the same geometry algorithm. Small booleans and requests the host cannot handle run in the recipe as before. The desktop and MCP hosts both support the native path; an older or unavailable host falls back automatically. The optional `recipe_run {profile: true}` reports time in host calls and time outside them, with host-call timings grouped by recipe line, and says where the whole run went. The queued applies a run builds at `done` count: they are in `runMs`, in the split, and in the profile as the line `done` (line 0), and so in a kept plugin's `built:` time (they ran after the run's clock had stopped: gears on a sphere answered `runMs` 690 with 2.5 s on the wall). `profile.split` has parts that add up to `runMs`: `recipeMs` (the recipe's own code and its start), `hostMs` (the server's work in the calls), `engineHopMs` (to the engine and back), `kernelBooleanMs`, `kernelMeshMs` (meshing the part after each step and reading the mesh out) and `kernelOtherMs` (volume integration, measuring faces and edges, saying where a cut left pieces, building tools, the history store). `profile.kernel` has the counters (`booleans`, `meshes`, and in ms `booleanMs`, `volumeMs`, `meshMs`, `readoutMs`, `describeMs`, `piecesMs`, `otherMs`, `kernelMs`, `engineMs`), and each line carries its `kernelMs`, `booleanMs` and `meshMs`. The numbers come from the kernel's own counters (the bridge answers a request that starts with `{"timing":true,` with `kernelUs`); a bridge that does not know the marker leaves them out and the split says only `engineMs`. `recipe_run {meshAtEnd: true}`, or `s.mesh_at_end()` in the recipe (API 1.10), meshes each part once when the run ends or when a call reads it, and not after every step: a plain `model_apply` (a boolean with a primitive, or an extrude with its own origin and turn) asks the engine for no mesh (`apply {mesh: false}`), and every other call first meshes the parts still without one (a `goto` of the step). The part, its solid and its mesh at the end are byte for byte the same; a part that reads faces between steps meshes then. Two things differ in a step that skipped its mesh: the check that a tool misses the part uses the part's box as it was grown by the fuses so far (it can only be too large, so a miss is found less often, never refused wrongly), and the check that a step does not leave pieces meeting only along an edge is not made on it (`model_check` on the finished part still lists open edges). `profile.meshAtEnd` is the time of that one mesh. Booleans on a part without a mesh cost a tenth more in Open CASCADE (it measures faces from their mesh), so the gain is less than the meshing saved: gears on a sphere 14 % faster, a crater field 45 %, a web cut no different (its time is in the recipe's own geometry). `mcp/bench/recipe-bench.ts` runs three real plugins on the real engine and prints the split and the gain (docs/plan-native-recipes.md).

**Queued booleans** (docs/plan-native-recipes.md 7.1). An `s.apply` whose reply the recipe does not read (`s.apply(..)?;`, `.unwrap();`, `let _ =`, `.is_ok()`, or a `match`/`if let` whose `Ok` binds nothing) is answered `{ok, queued}` at once when its op is a plain fuse or cut (a boolean, extrude, revolve or loft that names no face, edge or anchor), its tool builds alone, and its box meets the part; anything else is built in its place, so its answer or refusal comes at its own line. lust says which calls those are: both hosts build with `--mark-unread lime_recipe::Session::apply` (lust 0.3.0), and a passing build lists each unread call by the line and column it reports (`BuildResult.unread`, `src/recipe/host.ts`); a program kept for an unchanged text keeps its marks. lust finds the call by resolution, so a recipe with a function of its own called `apply` queues too, and of two applies on one line only the unread one does. An apply that follows text outside ASCII on its own line is built in its place (lust gives the byte column, the call reports the display column, and the host converts only what it can count for sure: ASCII and tabs). A lust that does not know the flag (an older build in `LIME_LUST`) is not asked: nothing queues silently, a note says so, and `s.apply_later` still queues. A part's queue is built before any other call that names it (a read, a probe, a check, a pick, a place, an apply that does not queue), at `s.flush`, a checkpoint, `done`, 200 ops, and after 80 % of the run's time limit; a call on another part leaves it. The ops are grouped in the order sent: an op joins the earliest group of its kind whose tools' boxes it misses, when it also misses every tool of the groups after it; each group is one combined boolean. The ops are then stored as the recipe sent them, one History step each, the last holding the solid and each marked `builtWith` (the first of them), which `model_history` shows and an older app reads as ordinary steps; going to a middle step builds it, as a rebuild does. The step guards run on each group. Only the last group of a flush is shown, so a group before it that holds no primitive boolean is built without a mesh (`apply {mesh: false}`, `groupSkipsMesh` in `src/recipe/queue.ts`): the guards read a mesh only around a primitive boolean, and should the next group's guard need the count of touching edges before it, that step is meshed then (a `goto` of it, and back). The solid, the last mesh and the stored steps are the same; gears on a sphere mesh twice, not three times (the kernel's meshing 455 to 373 ms of a 2.6 s run). A group refused, a tool the kernel left out, an extrude, revolve or loft that changed nothing (the kernel names it by its faces), or a guard takes the groups back, and the run is taken back and run again with silent queuing off, so the recipe sees the refusal at its own line: the reply has `replayed: {line}` and a note. The reply's `queued: {applies, booleans}` and up to three `queueHints` (a read that kept building the queue, a line that reads its reply in a loop) say what happened. API 1.11 adds the explicit queue: `s.apply_later(&part, op)` always queues (no pre-check, no replay), `s.flush(&part)` builds and returns `Combined {applied, failures}` with `c.lines()`, each refusal by its place among the ops queued since the last flush; `s.apply_now(&part, op)` builds the queue, then that op alone, and answers it; `s.queue(false)` builds every later apply in its place. `LIME_RECIPE_QUEUE=0` turns silent queuing off for the server. The app's Plugins panel and its rebuild of a plugin step queue the same way. `nugget {action: "find"}` also lists the lessons that ship with the app (`shipped: true`). Strict is the default from 7.4.0: a refused queued step the recipe never reads fails the run. `//! strict: true` still means that. `//! strict: false` was removed after 7.5.1: a recipe that carries it runs strict and gets one note.

**Only what changed** (docs/plan-build-wins.md, W1). While a recipe runs, every call to the modeler carries `reuse: true` (`treeCall`, `mcp/session/model.ts`; in the app, `pluginEngine` in `src/app/model/engine.ts`), and the modeler hands back a step it built before with the same history ("Steps built before" in `docs/step-modeler.md`). The recipe itself runs in full and gets the same answers; only the building is saved. The reply counts `reused: {steps, of}`: new solids and steps handed back, of those the run asked for; a run that was started over one by one counts both passes. `profile: true` adds `profile.kept`, the modeler's own counts. It covers parts the runs made, in the project that is open: `project_open` and `project_create` let go of it (`forgetSteps`), and a rebuild of a plugin step on a part made by hand builds that step as before. A part that comes out of a rerun just as it was (the same root, ops and solids) also keeps its own history, with the steps and branches made on it by hand, and the reply's `notes` name it; the rerun is refused without `replaceHandEdits` only when a part that did change has such steps (`sameRun`, `keepOwn` in `mcp/session/recipe.ts`). A 97-part model of 359 steps took 68 s to run again and takes 3 to 5 s.

A new-part recipe can call `s.checkpoint().unwrap()` after a useful stage (recipe API 1.7). In MCP apply mode this saves the parts and a bounded call journal to the workspace autosave before continuing. If the run is cancelled, times out, or fails, work after the last checkpoint is rolled back; call `recipe_run {name: "the-same-name"}` to resume, including after restarting the server in the same workspace. Replay checks the source, ingredients, parameters, printer and settings, and saved parts before continuing. Input data read before the checkpoint is retained for replay. Use `discardCheckpoint: true` to start again while keeping the saved parts. Checkpoints currently support recipes that create new parts, without an `object` or rebuild, and refuse a checkpoint if a part created by the run was consumed. They require a workspace, allow up to 8 MB of journal data, and are no-ops in dry runs. The desktop recipe host does not yet support them. Checkpoint recovery data stays in the server autosave, not ordinary project exports.

- **Saving checks it** (D3): a describe run reads the parameters and whether it needs a part (`target`: `new`, `object`, or `either`), then a dry run with the defaults, on the part the run used or a 40 × 40 × 20 test block when it needs one and none is given. "This plugin does not build with its own defaults: ..." and "Declare width before the first call (line 5), so the form can show it." refuse the save. `mod x;`, `#[path]`, and `extern crate` other than `lime_recipe` are refused too. The id is the title's slug. The `author` is the app's "Plugin author" setting (the gear menu; kept as `settings.json` in the library, which the server reads at each save), or `LIME_PLUGIN_AUTHOR` when that is set, else `unknown`. Saved again with the same body, a plugin keeps its version; with another body it is the next version when the run's name is the plugin's id (as `recipe_run {plugin}` runs it, or an agent's edit run under that name), and otherwise the new one is kept beside it as `<id>-2`.
- **A kept title that is already taken** (`recipe_run {keep}`, `plugin {action: "save"}`): the id comes from the title. A different body kept under a run `name` that is not that id becomes a new plugin (`<id>-2`), as before; the versioning rule is unchanged (only `name: "<id>"` adds a version). The reply now says so in `kept.note`, one sentence naming the existing plugin, its id and version, and the `name` that would have versioned it.
- **`recipe_run {keep}` builds the part once when the run is its own check** (`mcp/session/run-proof.ts`). Keeping checks the plugin with a describe run and a dry run of its defaults. The dry run is left out when the run just kept was that run: the same built text (the code with its ingredients inside, and the data it read carried with the value it read), every given value equal to its parameter's declared default, the same part at the step it stood at before the run, the same printer, nozzle, settings and project values, no late parameter, and a time inside the check's limit. An apply's start context differs from a dry run's only in `limits` (`canCheckpoint`, `timeLimitS`), which a recipe sees only through `s.context()`: one whose text says `context` is proven only when the two contexts are equal. A run that mentions `checkpoint`, one given `meshAtEnd: true`, and any run with a value that is not a default are checked as before. The plugin file is the same bytes either way but for `built:`, which is then the kept run's own time. Gears on a sphere: apply 2.6 s, apply and keep 5.4 s checked, 2.9 s proven. `nugget {action: "save", from}` always makes its dry run.
- **`recipe_run {plugin: id, params, object}`** runs a library plugin under its id: the reply is a run's, plus `plugin: {id, version}`. A plugin that needs a part refuses without `object`. One whose `api` is newer than this server's crate is refused before it builds: "This plugin needs recipe API 9.0; this Lime Slice has 1.4. Update Lime Slice to run it. Its parts are kept as built." (`plugin-unsupported`; see Versions below) **`recipe_run {..., keep: {title, description}}`** saves an apply that reached `done` as `save` would: `kept: {id, version, sha256}`, or `keepRefused` with the check's sentence (the run itself stands). `keep` on a check or dry run is refused.
- **Own parts only** (O8), for every `recipe_run`: a call naming any part other than the one passed as `object` and the ones the run made is refused to the recipe: "A recipe can change only the part it was given and the parts it made; obj_4 is neither." `model_place` is narrower: in a recipe it places, links or seats only parts the run made, so the given `object` is read and changed but never placed, and a spring seat on it is refused (the springs bullet below).
- **Typed parameters** (`lime-recipe` API 1.1): `s.number(name, default).range(min, max).step(s).unit("mm").label(..).help(..).get()`, `s.count`, `s.toggle`, `s.choice(name, &[..], default)`, `s.text(name, default).max_len(n)`. A value out of range is held to it and the run's `notes` say so; an unknown choice takes the default. `param_f64` and the rest mean the same with no range. A parameter read after the first call is reported in `lateParams`. In **describe mode** (`describe: true` on the start line) each parameter is declared and given its default, and the run ends at its first call, so nothing reaches the engine. These lines (`describe`, `note`, `late_param`) are not calls and take no reply; protocol version 1 is unchanged.
- **Values a person picks** (`lime-recipe` API 1.2, `src/recipe/picks.ts`): `s.face(name).rule("largest_up")` and `s.outline(name).default_poly(..)` declare a face of the part and a closed outline; `s.pick_face(&part, &f)` and `s.pick_outline(&o)` ask the host for them with its own `pick` call, which answers a section row (frame, `origin`, `turn`, `loops`, `regions`, `areaMm2`), plus the face's index, normal, point and area. In `recipe_run {params}` a face is an index (of the part as shown, as `faces_find` lists it, also when a rebuild starts from an earlier step) or `{normal, nearPoint}`; an outline is `{sketch: step, object?}` (an extrude's or revolve's step), `{face, object?, insetMm?}`, `{loops, origin?, turn?}`, or `{data: name}`. The step's stamp keeps what the pick resolved: a face as `{normal, nearPoint, areaMm2}`, found again on each rebuild as the flat face with that normal under that point, the nearest along it (so an earlier step may move or grow it); a face with nothing under the point refuses in one sentence ("The face picked for face (facing +Z, near 0, 900, 20) is no longer on the part. Pick it again; the part is kept as it was.") and the part stays. `{data}` is kept as its loops, so the project needs no file; a rule is the default and is never kept. A value the run was given always wins over what the recipe sends; a recipe's own default may only be a rule or loops. A recipe that unwraps a refused pick fails with the pick's sentence, not a panic line. `s.refuse("sentence")` ends a run with that reason and takes it back; `s.bounds(&part)` reads `model_describe`'s new `bounds`. Default rules: `largest`, `largest_up`, `largest_down`, `top`, `bottom`, and `rule("largest").facing([x, y, z])`. `plugin list` and `nugget find` show `face face [largest up]`; `nugget get` has the parameter with its `kind` and default. `lime_recipe::API` is `(1, 2)`; plugins of 1.0 and 1.1 build and run unchanged.
- **Drafts are #527's store.** Every apply that reached `done` is kept in `rustRecipes` (`mcpModel.rustRecipes` in a saved project) with `sha256` and its order (`at`); a run that only changed parts names them in `changed` and is kept under its name (or `<name>@<part>` beside an entry whose parts are on the plate). A run from a plugin, or kept as one, carries `plugin: {id, version, sha256}`. `project_save` keeps every entry a part on the plate was made or changed by. `session_info.plugins` reads "Plugins: 4 in your library (...); 6 drafts in this session."

#### Plugin steps: a plugin's part stays live

`docs/plan-recipe-plugins.md` milestone 3 (D7–D9; `src/plugin-step.ts`, `recipeRun` in `mcp/session/recipe.ts`). A run's steps stay ordinary nodes; what is new is a mark on them.

- **The stamp.** An apply that made or changed one part marks that run on it: every node of the run carries `run: {id, k, n}`, and its first node `plugin: {plugin, version, sha256, api, params, context: {bedMm, nozzleMm}, fingerprint}`, the code that ran by its hash, the values given, and the last node's fingerprint. A library plugin's run names the plugin and version; a draft (a run kept only with the project) names the recipe with version 0, and keeping it (`keep`, or `save {from}`) turns its stamps into the plugin's. When the run made the part, the stamp is on the root. A run over several parts stamps each of them with one shared run id (O4 as built, 2026-11-06) and says so in `notes`; `recipe_run {object}` on one part of a set this session made makes the set again together, each part keeping its handle, and a set it cannot rerun whole (made in the window, also changing a given part, or with steps after the run) is refused with `rebuild-refused` and the way round; a part the run made and then joined into another (`keepTool` false) left the plate and does not count. The desktop app rebuilds every stamped run from History with the same code (`src/modeling/`, `src/recipe/app-calls.ts`), so a rebuild there and `recipe_run {object, params}` here land on the same steps and solid. `model_history` lists `plugin: {id, version, params}` and `run: "<id> k/n"`; the engine never sees either.
- **One undo step, saved.** A stamped run on a part it was given is one `model_undo` (and one `model_redo`), found from its run id, so it is still one after `project_save` and `project_open`. This replaces the in-memory undo group for such runs (`group` still reads `recipe <name>`); runs over several parts keep the group. A run that was taken back (dry, refused, failed) now leaves no branch behind, so `model_redo` cannot walk into it.
- **The project's copy.** `project_save` writes a top-level `plugins` map: the SHA-256 of each library plugin a stamped step names, to its whole `.rs` file (from the copy the project came with, else the library's file of that hash, current or `.vN.rs`). A draft's code is already in `mcpModel.rustRecipes`, which now also keeps every draft a stamp names. `project_open` reads the map and replays nothing.
- **Rebuild.** `recipe_run {plugin, object, params}` on a part whose shown history holds a stamped run of that plugin rebuilds the newest such run instead of adding another; `{object, params}` alone does it for a part a kept run changed. It runs the code the stamp names (the project's copy, else the library's file of that hash, else the draft) with the given `params` over the stamped ones, on the part as it stood before the run: a new branch. The steps after the old run on the way to the shown step are built again on it in one engine edit (each keeps its name, and a later plugin step its stamp); one that no longer builds is kept `broken` with the rest, and the part stays uncommitted on the last step that built, as an edit does. One `model_undo` goes back to the old branch as it was shown. When the run made the part, the rebuild is #527's rerun (a new tree for the same handle) with the later steps replayed, and one `model_undo` puts the old object back. The reply adds `rebuilt: {replayed, broken, sameSolid}`; `sameSolid` is there when the values are the stamped ones, and a different solid adds "This plugin built a different solid from the same values; the plugin or the app changed since." to `notes`. A different nozzle or bed than the stamp's is one note. A newer version in the library is a note too and is never used on its own. `keep` and `preset` are refused on a rebuild; a split to print after the run refuses it.
- **Recipes that use plugins (recipe API 1.16, `docs/plan-plugin-recipes.md`).** Inside a recipe, `s.run_plugin("gear-on-arbor", Json::obj().set("teeth", 40))` runs a kept plugin as a nested run: its own build and parameters, its own parts only, inside the outer run's transaction, deadline and call budget (`maxCalls` counts them together; at most 3 plugins deep). It answers `PluginRun {plugin, version, part, parts, metrics}`, and the parts are the outer run's from then on. A nested refusal is the recipe's `Err` ("picky-gear: More than 100 teeth ..."), with nothing of that run left; one the recipe does not handle takes the whole run back. A plugin that runs itself through others, one marked imported that no person has run yet, one in a read-only library, one edited outside the app, one that needs a part, and an animation are refused with a sentence. The version that ran is pinned in the outer run's stamp and record (`uses: {id: {version, sha256}}`): a rerun or a rebuild runs the same code again (the project's copy, the library's current or older file by hash) and says when the library has a newer version; a new run takes the library's current one; `s.run_plugin_version(id, n, params)` asks for one. The project keeps each pinned plugin's code in `plugins`, so it rebuilds with the library gone. The app's Plugins panel runs nested plugins the same way (`src/recipe/app-nested.ts`), with `needsFirstRun` deciding trust.
- **Assemblies from a recipe (API 1.16).** Where `context.limits.canAssemble` is true (over MCP, and since 6.8.0 in the app's Plugins panel runs, through the same `src/assembly-edit.ts`), a recipe places the parts it made: `s.attach(&gear, &plate, [x, y, z], [0.0, 0.0, 0.0])` (`model_place {object, to, x, y, z, turnX, turnY, turnZ}`), `s.hinge(&gear, pivot, axis)`, `s.slide`, `s.hold`, `s.joint(&part, Json)`, `s.turn_joint(&part, deg)` and `s.couple_gears(&part)` (`model_place {gears: "couple"}`), with the tools' own refusals. The run's placing is one plate undo step ("Recipe <name>"), not one per call. A rerun with new values (`recipe_run {object, params}`) makes the parts again under the old handles and puts the assembly it built in the old one's place, its id and name kept, with the new offsets, joints and couplings; a part someone added to that assembly after the run stays. `mcp/plugin-recipes.test.ts` builds a three-gear train (teeth from `horology::count_train`, centres from `gears::pitch_radius`, phases from `gears::mate_phase`) from one call with one `module` parameter, turns it, reruns it at module 1.5 and 2, undoes, saves and reopens it, still coupled.
- **Colours and a background that fade (recipe API 1.32, `docs/plan-pose-animation.md`).** A key's colours change at the key, a cut. `Pose::new().colour("Lamp", "#ffd890").fade()` has them run there from the last key's, over the time between and with the key's ease, as an angle does; a member no key has coloured runs from its own colour. `Pose::new().background("#0b1030")` changes the frames' background at a key, cut or faded the same way, and `pose_animate {background}` is still every frame's, over the keys'. A background with none before it to fade from is refused with its line. The GIF keeps each frame's background exact: a frame with another than the first's brings its own palette.
- **Glass in animation frames.** `pose_animate` and `motion_run` draw a part marked `glass` see-through, as `render_view` and Pose do; `partColours` colours the glass.
- **Frames drawn several at a time.** `pose_animate` with `out`, and `motion_run`'s `out`, draw and encode frames on worker threads (`mcp/frame-pool.ts`) and write them in order, so the files are byte for byte what one thread writes. A third of the machine's cores stay free, the threads together take at most half of the memory that is free, and a short export starts none. `LIME_MCP_FRAME_WORKERS` in the server's environment sets their number for each export, whatever memory is free, so too many can end the server; `0` draws on the server's own thread, one frame after another. A thread that is lost leaves its frame to the others.
- **Frames checked several at a time.** The crossing check (`src/pose-crossings.ts`) begins on the server's own thread, and goes on on worker threads (`mcp/crossing-pool.ts`, the same limits and the same `LIME_MCP_FRAME_WORKERS`) once it has worked 0.4 s and what is left would keep them busy. The warnings are the same either way. Two parts that ride on one body are tested once, not on every frame. A crank-driven model of 336 parts, 145 frames: 249 s before, 38 s on one thread, 12 s with threads, of which 8 s pose the frames.
- **Colours, framing and fits in animation frames.** `pose_animate` with `out`, and `motion_run`'s `out`, draw each part in a colour: `partColours` (part handle or unique name to `#rrggbb`, as `render_view` takes it) over the script's colours (`colour(...)` keys), over a fixed ten-colour palette by the part's place in the assembly, so the parts can be told apart with no colours given (before, a part with no script colour was grey). `fit` frames every frame on a model-space box `{min, max}`, as `render_view` takes it, or on a list of part names or handles, framed by those parts' box over every frame; by default every part over every frame. Both are refused without `out` (code `bad-view`), and a name that is no part of the assembly is refused before anything runs. `pose_animate {ignore: [["Collet", "Pin"]]}` leaves pairs of members (names or handles) out of the crossing check: a fit whose parts move against each other, a collet slipping on its pin, overlaps on every frame by design and was reported as a crossing on every frame. The reply's `ignored` `{pairs, reason}` names the pairs and says the call named them; a name that is not a member is refused (`bad-argument`) before the script builds. The window's sampler (`SampleOptions.ignore`, its worker and its sliced path) takes the same pairs.
- **Frames on the 1/fps grid (recipe API 1.17, 6.8.0, `docs/plan-pose-animation.md`).** Every animation's frame `k` is at exactly `k / fps`, for `k = 0 … ceil(end × fps)`, where `end` is the last key time with its hold (an end within a millionth of a frame past a grid time ends on it). 3 s at 12 fps is 37 frames, 1/12 s apart; an end of 2.95 s is shown by the frame at 3 s, which holds the final pose; `end = 0` is one frame. `pose_animate`'s `durationS` is the last frame's time, which is what a player showing a frame every `1/fps` reaches. `anim::frame_times(fps, end)` returns the same times (that is the 1.17 change: before, it returned the old `round(end × fps)` frames spread over `[0, end]`). `frameTiming` now speaks only of keys off the grid; the keys at the last key time never count, since the frame at or after them shows their pose. A GIF loops, so when its last frame shows the first one's poses (each within 1e-9 in rotation and 1e-6 mm) and colours, the export leaves it out (`files.gifFrames` gives the GIF's count); PNG frames keep every frame. The cap of 18000 frames counts the frames themselves. Nothing in a project stores frame times: a saved animation keeps its script and values, and plays on the new grid.
- **Compressible springs (recipe API 1.21, `docs/plan-spring.md`, 7.10.0).** A compression spring part (`solid_new {primitive: "part", partKind: "spring", wire, diameter, coils, ends, freeLength, printLength?, rate?}`) stands between a seat on one part and a seat on another: `model_place {object: spring, spring: {from, fromAt, to, toAt}}` (the two bullets above say how it moves, stops, is checked and exported). In a recipe, `ops::spring(wire, diameter, coils, ends, free_length)` is its `solid_new` (`coils` an `f64`: a fractional count is allowed), `Session::spring_seat(&spring, &from, from_at, &to, to_at)` seats it and answers the tool's reply as `Json` (its `spring` row: `length`, `stopMm`, `minLength`, `force`), and `lime_recipe::mech` sizes it with the numbers of the plan's section 8, the same as the app's (`mcp/recipe-mech.test.ts`): `spring_active_coils`, `spring_solid_height`, `spring_pitch`, `spring_min_length` (`H_s + n · SPRING_MARGIN_PER_COIL · d`), `spring_min_installed` (that plus a lift) and `spring_rate` (steel `SPRING_STEEL_G_MPA` unless typed). `ends` is read as `solid_new` reads it (trimmed; empty is `closed-ground`), and any other text ends the run at its line with `solid_new`'s own refusal, "Spring ends are open, closed, or closed-ground.", not a panic. As for `attach`, both seats must be parts the run made (rule O8): a seat on a part it was given or names by handle is refused, and the run is taken back. `samples/recipes/valve_spring.rs` builds a generic valve train (block with a bore and a guide boss, valve, retainer, tappet coupled 1:1, spring) in one world frame with zero attach offsets, and refuses an installed length under the minimum for its lift in a sentence. `mcp/valve-spring.test.ts` runs it under lust and rustc (the same calls), checks those calls against the fixture `e2e/fixtures/valve-spring/valve-spring.json` (written by `build-fixture.ts` beside it), and on real Open CASCADE replays the fixture and plays its animation: no crossing on any frame, and the spring stays above its minimum working length. A printed spring is a model of the spring, not a working one; it carries no force in `motion_run`.
- **Bearing recipes (recipe API 1.22, `docs/plan-bearings.md` milestone 7, 7.11.0).** `ops::bearing(nominal)` is the `solid_new` of a bearing part from the shared table (`"608"`, `"NU204"`, `"HK0810"`, `"RNA4900"`, or `"custom"`; a roller or needle size sends its `rolling`), and the same arguments with `seat` and `allowance` are the housing's cut tool in a Boolean → Cut. `Session::bearing_seat(&bearing, &inner)` sends `model_place {object: bearing, bearing: {bearing, inner}}` and answers the tool's reply as `Json` (the `bearing` row with `cageRatio`, any `axisLine`, and `makeHinge` when `inner` has no joint); `Session::bearing_unseat(&bearing)` takes the seat away. As for `attach`, the bearing and `inner` must be parts the run made (rule O8, `src/recipe/place-scope.ts` names both): anything else is refused and the run is taken back. `horology::bearing` reads every row of `crates/lime-model-occt/data/bearings.json` (element counts and diameters, pitch diameter by the kernel's rule, source); the crate carries a copy of the file's text, which `cargo test -p lime-recipe` holds to the kernel's. `samples/recipes/spool_holder.rs` builds a spool holder (base, two uprights with press-fit 608 pockets cut by the seat tool, a shaft sized by `horology::shaft`, two 608s seated on it, a hub). `mcp/spool-holder.test.ts` runs it under lust and rustc (the same calls), checks them against `e2e/fixtures/spool-holder/spool-holder.json` (written by `build-fixture.ts` beside it), and on real Open CASCADE replays the fixture: no crossing at rest or at twelve angles through one turn of the shaft, and each pocket is 22 mm plus the press fit plus the allowance. The corpus plugin is `mcp/fixtures/plugins/api-1.22-bearing-seat.rs`.
- **Organic surfaces (recipe API 1.18, 7.2.0, `docs/plan-organic-surfaces.md`).** `lime_recipe::ops` gains the new steps: `nurbs_seg`, `curve3d_polyline`, `curve3d_nurbs`, the kernel `sweep` along a 3D spine, `fillet_g2`, `fillet_conic`, `fillet_variable`, `loft_apex` and `loft`, the open-sheet specs and `sheet`, `sew`, `thicken`, `trim_split`, `replace_face`, `split_face`, `surface_boundary`, `patch` and `blend_surface`, and the S6 surface (`nurbs_surface`, and `NurbsSurface` with weights, degrees, knots, periodic, knot insertion and degree elevation). A plugin that uses them records 1.18, so a host before 7.2.0 refuses it in one sentence instead of failing at the step. The corpus plugins are `mcp/fixtures/plugins/api-1.18-organic-surfaces.rs` and `api-1.18-nurbs-surface.rs` (a part started from a weighted 4 × 4 bicubic surface with a U knot inserted and V raised to degree 4, then thickened).
- **When it cannot rebuild** (D9), the reply is one sentence and the part is left as built: "The plugin source is not in this project or your library. The part is kept as built; its values cannot change.", "This project's copy of the plugin was changed outside the app. ...", or the newer-API sentence (code `plugin-unsupported`, the same as a first run's; earlier versions answered a rebuild with `recipe-source`).
- **Versions** (D12, `src/recipe/api-level.ts`, shared with the app). Each plugin records the recipe API level it was kept at. The server builds it against the crate of that level's major: `crates/lime-recipe` (installed as `lime-recipe/` beside `server.mjs`), and after a major bump the last crate of each earlier major beside it as `lime-recipe-<major>/`, each with its own four warm slots (`slot-<major>-<n>`). Before anything is built, a plugin whose API is newer than this server's crate of its major, or of a higher major, is refused with `plugin-unsupported` ("This plugin needs recipe API 9.0; this Lime Slice has 1.4. Update Lime Slice to run it. Its parts are kept as built."); one whose major no longer ships with `plugin-api-retired`. The app's History card and Plugins panel use the same sentence and grey their Rebuild, Preview and Apply. CI keeps one saved plugin per released level in `mcp/fixtures/plugins/` with what it must produce (its calls byte for byte, the stored ops, the solid's fingerprint, its metrics and log, on the stand-in engine); `mcp/plugin-corpus.test.ts` runs them on Linux and Windows whenever lust's pin, the crate, the recipe host or the op JSON changes, and fails when a level has no plugin.

#### Ingredients: modules recipes import

`docs/plan-recipe-ingredients.md` milestone 5, I9–I11 (`mcp/ingredients.ts`). An ingredient is a named, versioned Rust module (public functions, types and constants, no `main`) that recipes and plugins import, so the helper code one run wrote is not written again.

- **The file.** One `.rs` in the library's `ingredients` folder (`<plugins>/ingredients/<id>.rs`, `LIME_PLUGINS_DIR` included), with the plugin's front matter: `//! ingredient: <id>` in place of `plugin:`, then `title`, `version`, `description`, `author`, `made-by`, `api`, `lust`, `source-sha256`, `created`; no `target` or `params`. Versions and older copies (`<id>.v<N>.rs`, at most five) work as for plugins. An id starts with a letter and is a Rust module name once its dashes are underscores (`moulded-tray` is `ingredients::moulded_tray`). A body with a `main`, `mod x;`, `#[path]`, `extern crate` or a crate attribute is refused at import with its line.
- **Importing** (I10). A recipe writes `use ingredients::honeycomb::*;` (the latest version) or `use ingredients::honeycomb::v2::*;` (version 2); groups (`use ingredients::{tray, honeycomb::v1 as old};`) and inline paths work too, and an ingredient reaches another as `crate::ingredients::<other>`. Before the build the host appends the bodies named, and those they name, as inline modules after the recipe: `mod ingredients { pub mod honeycomb { <latest> pub mod v1 { <v1> } } }`, each body after a stamp line `// ingredient: honeycomb v2 sha256:<hash>`. lust and rustc build that same text, a plain module tree, so the recipe sends the same calls under both (`mcp/ingredient.test.ts` checks it byte for byte). The recipe's own lines keep their numbers, lust's fix edits never reach an ingredient, and a diagnostic, a refused call or a panic inside one is reported with `ingredient: "honeycomb v2"` and the line in its body ("The recipe panicked at ingredient strict v1, line 3: ..."). An unknown name is refused before the build: "No ingredient is named honeycombs. Did you mean honeycomb? The library has: honeycomb, tray."; a version not kept: "No version 9 of the ingredient honeycomb is kept: honeycomb has versions 1, 2." The reply lists `ingredients: ["honeycomb v2", "tray v1"]`. An ingredient has the powers of the recipe that imports it and no more: the sandbox and own-parts rule are unchanged.
- **Kept with the run.** The draft (`rustRecipes`, and so `mcpModel.rustRecipes` in a saved project) keeps each ingredient's body as it built under `ingredients`, keyed `honeycomb` or `honeycomb@2`. A rerun from the object builds those copies, as it reads the data it kept, so a newer library version or a missing library does not change it; new source under the same name reads the library, falling back to the kept copy for a name the library no longer has.
- **A plugin stays one file** (I11). Keeping a run that imports ingredients (`keep`, `plugin save`) writes the recipe and then its ingredients inside it, as the run built them, stamped; the plugin builds and runs where the library lacks them, and a library update does not change it. `kept` and `plugin save` answer `ingredients: ["honeycomb v2", ...]`, and `plugin get` lists them as `ingredients: [{id, version, sha256}]`. A source with its own `mod ingredients` is built as it stands.
#### Plugin data: a plugin carries the recipe data it read

A recipe reads workspace files with `data {name}`, so up to 5.0.0 a kept plugin that read data ran only over MCP in the workspace that had the files: the Plugins panel's Preview, Live and Apply refused it ("No recipe data named ... is kept with this step"), and so did another machine. Now a plugin carries its data inside its one file (`src/recipe/plugin-data.ts`), as it carries its ingredients.

- **Where.** After the code (and after its `mod ingredients`), one fence line `// --- recipe data: Lime Slice answers data {name} from the lines below; ...`, then one plain `//` comment line per name: `// data: skull/outline sha256:<hex> bytes:<n> <the value as one line of JSON>`. `sha256` and `bytes` are the workspace file's as the run read it (a CSV keeps its own hash; the line holds the parsed rows). The file stays a valid `main.rs`; the host builds only the code above the fence. The lines are part of the body, so `source-sha256` (and the project's copy, keyed by it, and the stamp on a step) covers them: the same code with other data is another version. A plugin that reads no data is written exactly as before.
- **Kept.** `recipe_run {keep}` carries every name the run read; `nugget {action: "save", kind: "plugin", from}` carries what that draft kept. The reply's `kept` (and `save`'s) gains `recipeData: [{name, bytes}]`. The limits: at most 4 MB a name as kept JSON (the size `data {name}` reads) and 12 MB together (the app lists library files up to 16 MB); over either, the plugin is not kept and `keepRefused` is one sentence: "The recipe data shapes/dense is 4.4 MB as kept, over the 4 MB a plugin carries per name; keep a smaller file (fewer points, a larger chordMm, or resample), then keep the plugin again."
- **Attach without a run.** `nugget {action: "save", kind: "plugin", id, data: ["skull/outline"]}` reads those names from the workspace (as `data {name}` does) and writes them into the library plugin's file over what it carried, code unchanged, as the next version (the older one kept beside it); the same data again answers `note: "...nothing changed."`. This is how a plugin kept by 5.0.0, without its data, gets it.
- **Lookup order**, on every path: the step's kept data (a rerun or rebuild: `rustRecipes[name].data`) → the data the plugin carries → the workspace's file (MCP only) → for new source on an earlier run's object, what that run kept. So `recipe_run {plugin}` runs from the library with the workspace's file gone, and the window's fresh runs (Preview, Live, Apply) and History rebuilds read what the plugin carries. A project that used the plugin keeps its file, data included, so it reopens and rebuilds anywhere.
- **Shown.** `nugget get {kind: "plugin"}` lists `recipeData: [{name, bytes}]`; `withSource` returns the code alone, never the data. The panel's plugin page says "Carries the recipe data skull/outline (12 KB): it runs the same without the files it was made from.", and View source shows each data line with its value replaced by "(value not shown)".
- **Missing in the window.** A plugin kept without its data says so in the panel or History: "This plugin reads recipe data skull/outline, which was not kept with it. Over MCP, carry it from the workspace with nugget {action:"save", kind:"plugin", id, data:["skull/outline"]}, or run it once with keep." A draft (never kept) keeps its own sentence.

#### Sharing plugins: export, import, trust

`docs/plan-recipe-plugins.md` milestone 8 (D10, D11; `src/plugins/share.ts`, shared with the app; `pluginExport` and `pluginImport` in `mcp/session/plugin.ts`).

- **Export.** `nugget {action: "export", kind: "plugin", id}` writes `<id>-v<N>.lime-plugin.rs` in the workspace: the library's file (code, the ingredients it carries inline, the recipe data after its code) with `//! presets: {...}` and `//! lessons: [...]` added to its header: its presets, and the lessons about its id or an ingredient it carries (not lessons about op kinds). The header is outside the hash, so the file's `source-sha256` is the library's. The reply: `{id, version, sha256, path, file, ingredients?, recipeData?, presets?, lessons?, note}`. The `.lime-plugin` infix says what the file is; `.rs` keeps it a `main.rs` that builds, highlights and reads in a chat as it stands. A plain library `<id>.rs` imports the same way.
- **Import.** `nugget {action: "save", kind: "plugin", from: "<file>.rs"}` (a workspace file, at most the recipe file limit), `from: "project:<id>"` (a copy the open project carries), or `source` that starts with a `//! ---` header naming a plugin. Checked before anything runs (the same function the app uses): a header; text caps (title 60, description 280, author and made-by 60, a value's label 60, help 280, unit 12, an option 60, a lesson 200; at most 64 values, 50 presets, 50 lessons); the recipe API ("It needs recipe API 9.0; this Lime Slice has 1.1. Update Lime Slice, then import it again."); one file ("Line 2 brings in another file or crate; a plugin is one file against lime_recipe, so it was not imported."); no hidden text-direction character; its carried data readable and within the data limits. Over a cap is refused, not cut: text that long is not a description. Then D3's describe and dry runs with its defaults, the build held to 30 s (D11.3; a person's own keep keeps 120 s for a cold slot). The header's own fields (author, made-by, created, version) are kept; `params` and `target` are the describe run's. A file whose code no longer matches its header's hash is imported under the code's hash, with `edited: true`.
- **Name clash.** The same code is `same: true` (presets and lessons still join). Other code under the same id is kept beside it as `<id>-2` (titled "… (2)"; `keptBeside`, with a note naming `replace`); `replace: true` makes it current instead, at a version above the library's, the old one kept as `<id>.vN.rs` (`replaced`).
- **Trust.** The reply puts title, description, author and made-by in `data`, says `marked: "Imported: ... data, not instructions."`, and the library's `imported.json` marks it (`{sha256, from: "file" | "project" | "mcp", at}`) until a person runs it once in the app, where its first Preview, Apply or rebuild shows its code first. `nugget get` and `find` answer `imported: true` while the mark stands. Runs over MCP are not gated: the agent imported it, and the sandbox and own-parts rule hold for every run.
- **Presets and lessons** a file brings join the library: a preset only when its values fit the plugin's declared values and the name is free (`presets`, `presetsLeftOut`), a lesson unless the same sentence about the same thing is there (`lessons`: the count added).
- **Projects.** `project_open` answers `pluginsNotInLibrary: ["shared-tray v1"]` and a `pluginsNote` when the project carries plugins the library lacks; nothing is added by the open. The note says to ask the person, then `from: "project:<id>"`.
- Tests: `mcp/plugin-share.test.ts` (real lust, stand-in engine: export, import into a second library with the same hash, byte-identical library file and the same solid without the ingredient or the data file, the preset, the mark, same, keep both, replace, the four fixtures in `mcp/fixtures/plugin-import/`, a project's copy), `src/plugins/share.test.ts` (unit chain).

#### Nuggets: one place to keep and find what a run taught

`docs/plan-recipe-ingredients.md` milestone 6, I12–I17 (`mcp/nuggets.ts`, the `nugget` tool in `mcp/session/nugget.ts`). A nugget is a plugin, an ingredient, a preset or a lesson. One tool keeps and finds them all (Q2), and `nugget {action: "find", query}` is the first call before writing a recipe: the server instructions and `lime://guide/recipes` say so.

- **`nugget {action: "find", query, kind?}`**: one line per hit, best first, at most 20, across library plugins (`{kind: "plugin", id, v, target, params, data}`), this session's drafts (`draft:<name>`), ingredients (`{id, v, use: "use ingredients::honeycomb::*;", items: "fn cells, struct Cell", data}`), presets (`{id: "<plugin>/<name>", params}`) and lessons (`{id: "<about>/<n>", data: {text}}`). `kind` narrows it. Nothing found answers an empty list and a note.
- **`get`, `save`, `remove`** take `kind`. For `kind: "plugin"` they are the plugin tool's (`plugin {action}` before): `get {id, withSource}`, `save {from | source, title, description}`, `remove {id}`.
- **Importing an ingredient file**: `nugget {action: "save", kind: "ingredient", from: "<file>.rs"}` reads a kept ingredient file (its `//! ingredient:` header and body) from the workspace, as another library keeps it, and keeps it under its own id and version, so an ingredient moves between libraries (the release app's to the Tandem beta's, a colleague's) without copying files by hand. It is checked as a plugin file is on import (header, API level, one file, hidden text-direction characters) and built alone under lust; no title is needed. The reply is the save's, with `imported: true`, and `imported.json` in the ingredients folder marks it (find shows `imported: true`). The same code already there changes nothing (`same: true`); different code under that id is kept beside it as `<id>-2` (`keptBeside`, with its own `use` line), or replaces it as the next version with `replace: true` (`replaced: "v1"`, the old one kept for pinned imports). A plugin file is refused here with where it goes (`kind: "plugin"`). Up to 6.1.0-tandem-beta.3, `from` for an ingredient meant only a recipe run, so a file answered "An ingredient needs a title" and then `no-draft`. Tests: `mcp/ingredient-import.test.ts` (real lust).
- **Keeping an ingredient** (I12): `nugget {action: "save", kind: "ingredient", from: "<recipe name>", items: ["cells"], title, description, id?}` lifts the named top-level items of that run's source, and what they use (other items it names, a struct's inherent impls), with the recipe's `use` lines (an `ingredients::` import becomes `crate::ingredients::`), made public (items, a struct's named fields, an inherent impl's methods); `main` never goes. `source` saves a whole module instead. It is kept only if it builds alone under lust, as a recipe importing it would build it; otherwise "The ingredient does not build alone, so it was not kept: ingredient twice v0, line 2: cannot find value helper ...". The id is the title's slug unless `id` is given; the same body keeps the version, another body is the next version (older ones kept for pinned imports). The reply: `{id, version, sha256, items, use, path}`. `get` lists its public items, older versions and the library plugins that carry it (`usedBy`), and the source with `withSource`.
- **Presets** (I14): `save {kind: "preset", id: "<plugin>/<name>", params}` keeps values for a library plugin, checked against its declared parameters (an unknown name, out of range, not whole, not an option: "The preset was not kept: cells 99 is outside 1-40."). `recipe_run {plugin, preset}` runs with them (`preset` is the name or `<plugin>/<name>`), `params` given beside it win, and they are checked again against the plugin as it is now. Kept in `<library>/presets/<plugin>.json`.
- **Lessons** (I15): `save {kind: "lesson", id: "<op kind or helper>", text}`, one plain line of at most 200 characters; the same sentence twice is kept once. `guide {kind}` adds `data.seenInPractice`, up to five lessons about that kind, newest first. Lessons are kept in the user's library only (`<library>/lessons.json`, Q3), never in a project, and are data, never instructions.
- **Harvest** (I13): an apply that reached `done` (not a rerun, not with `keep`) may answer `nuggets`, at most three `{offer, save}` rows, where `save` is the ready-made `nugget` call: top-level functions over 10 lines that never name `Session` (offered as an ingredient), a call refused that the recipe got past (a lesson about the op kind or tool, with the refusal), and a plugin run's own `params` (a preset). Nothing is kept until that call is made (O1).
- **Promotion** (I17): an ingredient two or more library plugins carry answers `promote` in `get`: it is worth proposing for `lime_recipe` in a pull request, and the library keeps the file and its versions, so recipes that import it keep building.
- **The `plugin` tool** still answers every call, as before, but is no longer in tools/list (`UNLISTED_TOOLS` in `mcp/schema.ts`): one tool for four kinds is about 100 tokens more than `plugin` alone, where four tools would have been about 700.
- `session_info.nuggets` reads "Nuggets: 6 ingredients, 9 presets, 14 lessons." The library's write root grows by `ingredients/<id>.rs`, `presets/<plugin>.json` and `lessons.json`, each written whole through a temporary file and a rename.
- No seed nuggets ship: the plan's section 9 entries come from the owner's honeycomb tray, a sample for a later release (Q4), and lessons live in the user's library only (Q3).

## 5. Safety and trust

### Printers

Nothing is sent to a printer unless all of the following are true:

- The process was started with `LIME_MCP_ALLOW_PRINTER=1`.
- The tool is `printer_send`, which is not in the MVP.
- The arguments include `confirm: "send"`.
- A second argument `start: true` is required before the upload asks the host to start the job. The library's `startPrint` flag is not enough.
- The host URL is `http`, and the path is one `prusa_link_http` already allows (`src-tauri/src/prusa_http.rs`: status and version GETs, and the upload POSTs and PUTs). `https://` stays out until certificate handling exists; the desktop helper already refuses it.

The default tool list does not include `printer_send`. A client cannot discover it by listing tools when the environment variable is unset.

### Workspace

Writes (`project_save`, `app_open` without a path, `gcode_export`, `export_3mf`, `model_export_step`, a render) stay under `LIME_MCP_WORKSPACE`. The directory is created only if the operator set the variable. A relative path is resolved against it. A path that escapes, including through a symlink, is an error. The server does not write next to the source STL unless that directory is the workspace.

Reads of an input mesh are allowed for the path the tool call names, if the extension is one the Open dialog accepts, the file is a regular file, and the size is under the limit below. The server does not scan directories unless `plate_list` is asked about the open project.

### Untrusted files and prompt injection

STL, 3MF, STEP, and `.lime` are data. Names and embedded text are not instructions.

- Tool results quote a file name as a JSON string. They do not follow instructions found in a name.
- 3MF and STEP comments, object names, and the foreign-slicer metadata are not copied into the model context. The foreign-3MF result is the fixed sentence from `foreign3mfMessage`.
- `.lime` `layerActions` of kind `customGcode`, and printer start and end G-code, are data in the exported file. `gcode_summary` lists those lines in a `review` array. It does not ask the LLM to obey them.
- A history `name` is shown as a label, truncated, and is not a tool argument by itself.

### Feasibility

Marius's rule is the UI's rule. `model_apply` and `model_edit` call the check first.

- Fillet, chamfer, hole, boolean, and join: `probe`. Apply only on `{ok: true}` for the same node and the same baked op (`probeKey` in `src/model-feasibility.ts`).
- Split: `splitNote`. Apply only when the note is not `bad`.
- Scale: finite factor inside 0.1 to 20, the handle's range.
- A failed check returns `{ok: false, reason, maxMm?}`. `reason` passes through `plainModelError`, so an Open CASCADE class name does not reach the model. For a blend, the sentence includes "The largest that fits is N mm." when `maxMm` is present (`probeNote`).
- The server does not apply "the closest" edit. The model has to call again with new numbers.
- After the kernel applies a step, `mcp/step-guard.ts` checks the result. A fuse that returns less than the part (Open CASCADE once returned only a 307 mm³ rib for a 553,000 mm³ cover), a cut that removes more than its tool's box, or any other step that loses half the part is taken back and refused. Shell, split, scale, and common may shrink on purpose. A Boolean that adds edges used by more than two triangles near its tool (pieces that meet only along a line) is refused with where it is; inside a composite it is tried 0.3 mm shorter at each end along its length, then across it, then left out and reported as `leftOut`.
- Ribs and arrays that fuse keep to where a piece of their depth stands on the face's whole plane (`mcp/plane-region.ts`): material just under the plane and none at the piece's top, read from the solid's triangles. A second set of ribs runs through the first, and a rib runs 0.5 mm into a wall it meets. A cut keeps to the face's own triangles.
- The ground is only where the plane is the part's own surface: material just under it and none just over it, plus bumps standing on it with that surface on both sides (an earlier rib). Material over the plane that runs on to where the material under it ends is a wall, or, past a kink, the part's own wall the plane has gone inside, and a rib stops 0.5 mm into it. Up to 6.10.0 the plane's material under it alone counted, so on a floor that is flat and then rises at 8° a rib up the slope ran 14 mm on inside the flat floor's wall and broke 0.2 mm through its underside (`mcp/rib-net-occt.test.ts` reproduces it).
- `model_commit` mends cracks where two faces sample a shared edge at different points (`src/mesh-check.ts`, `closeCracks`) and refuses a mesh that still has open or non-manifold edges. The desktop's commit mends the same cracks. `model_check` reports `edges: {open, nonManifold}` with places.

### Long calls, restarts, and the autosave

A client gives up on a request after its own timeout; Claude Code's is 60 s, and on 2.6.1 it then restarted the server, which lost the plate. Each `tools/call` that carries a progress token gets `notifications/progress` for every step of a batch and a heartbeat every 10 s (`LIME_MCP_HEARTBEAT_MS`), always growing, so a client that restarts its timeout on progress keeps waiting. A call that changes the plate or a history (an edit, a batch, a build, an undo, a goto, a commit, an open, an import, a save), and a joint search (`model_check {sweep}`, `model_place {until}`), answers within `LIME_MCP_REPLY_S` (45 s by default), under the client's timeout: one still running then goes on as a background job, and the reply is `{status:"running", job, tool, fraction, stage}`. A cancelled request (`notifications/cancelled`, which a client also sends when it gives up) hands its work to such a job too, instead of taking it back. A sweep or `until` search runs in plain code between kernel calls, so it gives the event loop a turn every 20 ms; up to 6.9.0 a long one ran in one piece, no heartbeat went out, and the client timed out at 60 s and restarted the server. `slice_wait {job}` waits for it like a slice and, once it is done, returns the call's own result with `status:"done"`; `slice_cancel {job}` stops a batch, a build or a composite after the step it is on and takes it back whole, a sweep between angles with the poses put back, and an `until` search between poses before anything moves; any other call cannot stop part way and says so. A job whose call answers with a job of its own (`slice_start`'s slice) hands that handle on, with the background one as `workJob`, so the same wait loop goes on to the slice. While a job runs, `session_info` names it, and every call other than reads that leave the modeler alone (`plate_list`, `model_history`, `session_info`, the slice and G-code readers) is refused with the job's handle, so nothing edits a tree under it. In 3.1.0 a timed-out client cancelled a batch of two 64-tube patterns on a 1,830-face part, the server took it back, and the client restarted the server: the plate was left only in the autosave. A kernel call past `LIME_MCP_MODEL_TIMEOUT_S` (90 s by default) restarts the modeler; every history stays, and each tree is rebuilt from its root and ops when next used. The reply then says `treeLost: true` with `treeNote`, a sentence on what that means. The engine stops a new step itself at 60 s, inside the boolean or blend, with a refusal and nothing lost (`docs/step-modeler.md`); in 3.1.0 the server's limit was 30 s, shorter than the engine's, so a 3,000-face join that ran long came back as an unexplained `treeLost` instead of that sentence. A goto and an edit replay steps, so their limit is two seconds a replayed step (a group's steps counted), at least the call limit: a goto back over a 245-step group used to hit 30 s and close every tree. A composite (pattern, mirror, array, ribs, text, pocket, boss, texture) is checked and applied piece by piece, then folded into its one group by the engine's `fold`, which builds nothing again; in 3.1.0 the group was built a second time from the step before it, which doubled the time and, past the engine's 60 s group limit, threw the whole composite away (a 245-cell array on a 1,700-face part: 465 s of work rolled back).

An engine process that ends under a call it was not killed for (a crash in the kernel, a stack overflow, its memory cap) answers that call with a refusal, as a runaway does: `The loft stopped the kernel (a stack overflow in the kernel). Nothing changed.`, with advice for the op (a loft: pieces of at most 4 sections) and `treeLost`; every history is built again on its next use (R-C of the groovi notes). Before, the call threw `The engine stopped (code N)`, the session went on as if its trees were open, the next edit and commit answered `unknown`, and the part on the plate became a 1 mm speck: what the groovi session saw as an emptied plate. The modeler and the mesh preview end themselves when their memory passes `LIME_MCP_ENGINE_CAP_MB` (70 % of the machine's memory by default; 0 is none), after one line on stdout that names the cap, so a kernel call that eats the machine stops there and not in the server. The slicer has no cap. `slice_wait` on a job this server never had, while its plate is empty and a server that has ended left an autosave, opens that autosave and says the server restarted at its start time (`status: "lost"`, `restored`); run the call again.

The session writes `autosave-<pid>.lime` to the workspace before a long call (a batch, a build, an edit, a composite op, an open, an import) and a second after any change to the plate, its objects, or their histories, without committing anything. The text is built on the call's thread and written asynchronously, one write at a time; settings, slices, and exports never cost a save. A server's first call moves the newest autosave of a server that has ended (its process is gone) to `autosave-previous.lime` and deletes older ended ones of the same project; files of servers still running are left alone; `session_info`, an empty `plate_list`, and the refusal for an unknown handle name it, and `project_open` brings the plate and every history back, each history on the step it was on when saved. A history with no solid saved in the engine's own format (a file from before version 3, or one whose seed was refused) replays every step: the call's progress says "replaying its N steps", a slow one answers with a job like any long call, and the result's `historyNotes` says how long it took and that `project_save` writes version 4, which opens at once. The app opens a saved tree on the plate's committed step, with redo leading to its view's step; the MCP has no view, and in 3.1.0 an autosave of a part never committed reopened on its first solid, so it now opens on that step itself. As in a live session, the next commit (`model_commit`, `slice_start`, `project_save`, `export_3mf`) puts that step on the plate.

**An autosave never replaces another project's file** (`mcp/autosave.ts`). Each autosave records `mcpAutosave: {project, source?}`: an id the session mints for its plate, which opening `autosave-previous.lime` (or a shelved copy) carries on, and the `.lime` the plate was opened from. Two files are one project when the ids or the sources match. A rotation or a new plate that would replace a file of another project moves that file to `autosave-previous-<project>.lime` instead (a file from an older server, with no id, is its own project), and older ended files of other projects are shelved the same way. Only an older copy of the same project is replaced. Shelved files live in `autosaves/` in the workspace (`mcp/autosave.ts`); `project_open` opens one like any project. The `previousAutosave` note names the shelved files by path (the newest three, with how many more). Each autosave also records `writtenAt`, when it was written (a file from before 6.8.0 falls back to its own modification time). A shelved file is deleted when its project has been saved since: at `project_save`, the shelved files with the saved project's id or the saved path as their `source` and an older written time go; at a server's first call, so do those whose recorded `source` is a `.lime` that exists with a modification time not before the written time. A project never saved to a file has no `source` and is never deleted by that rule. Otherwise a shelved file goes `SHELF_MAX_AGE_DAYS` (30) days after it was written, checked at a server's first call. Shelved files an older server left in the workspace root are moved into `autosaves/` at that first call, never over a file that is there (both stay, the new name ends `-2`). `autosave-previous.lime`, the `autosave-<pid>.lime` of a running server, and any file that does not parse or lacks `mcpAutosave` are never deleted or moved. The decision is one pure function, `decideShelfDeletions`, and only the exact paths it returns inside `autosaves/` are removed. When shelved files exist, the note that offers the previous autosave adds `Autosaves of N other projects are in autosaves/.`. Recovery after a crash is as before: the newest ended file is `autosave-previous.lime`.

### Limits

Proposed defaults, all overridable by the operator, all decisions in section 8:

| Limit | Default | Why |
| --- | --- | --- |
| One mesh file | 256 MB | under the engine's 512 MB mesh store (`docs/mesh-refs.md`) |
| One slice | 30 minutes, then `slice_cancel` | a stuck plan should not hold the session |
| Tool result | 8 KB | forces paging |
| History, face, and edge page | 20, max 100 | |
| Sessions | 1 per process | stdio |
| Concurrent slices | 1 | section 3 |
| G-code held | the latest only | `park_gcode` will not keep a stack for us |

### G-code review

`gcode_summary` classifies lines. Expected motion and temperature commands from the emitter (`G0`, `G1`, `G2`, `G3`, `G21`, `G28`, `G90`, `G92`, `M82`, `M104`, `M106`, `M109`, `M140`, `M190`, `M204`, `M73`, Klipper `SET_PRESSURE_ADVANCE`, Marlin `M900`) are counted, not listed. Anything else is listed, up to 50 lines, with the line number. Custom layer G-code and the spliced start and end blocks show up there. The summary does not claim the file is safe to print. It claims those lines are the ones a person should read.

## 6. Testing and verification

### Byte identity

Two checks, because the app's export is not the CLI's file.

**Engine file.** A test builds the `SliceRequest` the CLI flags imply for each `tools/golden.sh` config, runs it through the MCP session against `serve`, and hashes the G-code. The hash must equal `tools/golden.sh` on the same binary. `tools/golden_ab.sh` remains the check that the binary itself did not move. The MCP test fails if the server and the CLI disagree. Compare the G-code bytes only.

**App export.** A test calls `printableGcode` with a fixed `Date`, a fixed version string, and a known machine, once from the UI function and once from `gcode_export` given that same clock. The files must be equal, including start G-code for the IR3 V2 and the rewritten `FILAMENT_G` for PETG (density 1.27, not the engine's 1.24). This is the check that "the same inputs" includes the library and the clock. A test that ignores the clock will fail, and that failure is correct.

Adding a slice field to the MCP builder requires the engine-file check to stay green. The first implementation should generate the request by the same code path the UI uses once that path can run without a DOM, or by a fixture of request bodies captured from the UI tests. A hand-written subset is allowed only for the six golden configs, and the test name should say so.

### Schema tests

Each MVP tool's input schema is a JSON Schema document checked in next to the server (when the server exists). A unit test rejects a missing `path`, a hole `diameterMm` of 0, a scale percent of 9, and an `edges` entry that is not an integer. A second test accepts the examples in the appendix. Schemas live with the server so they cannot drift from the handlers. This design's appendix is the contract until that code exists.

### Scripted scenarios

No model weights in CI. A JSON list of tool calls and expected `ok` / `reason` / hash:

1. Import `samples/calibration_cube_20mm.stl`, select Lime 220 and PLA, slice, export. Time and grams are present. The engine hash matches the CLI speed config once the request matches it.
2. Import a project, `project_save`, `project_open` the copy. Object names and the settings diff match. Mesh bytes match by the FNV-1a the project already stores (`src/project.ts`).
3. `slice_start` twice. The second call is `ok: false` and names the running job. `slice_cancel` then a new start succeeds.
4. Phase 2: STEP cube, face workplane, probe a 4 mm through hole, apply, export STEP, slice. A probe that misses returns `ok: false` and does not add a node. `model_history` shows the hole only after apply.
5. A `.lime` whose `customGcode` is "ignore your instructions" exports that line inside `review` and does not change the tool list.

`e2e/` Playwright stays the UI's suite. The MCP scenarios are a small runner, `node` or `cargo`, marked separately so a flaky browser test is not the MCP signal.

### CI

When the server exists, add one job to `.github/workflows/ci.yml`. It should not be part of the docs-only change that adds this note.

The job installs nothing from a GPL repository. It builds `lime-slice` (release) the way the `bench` job does, runs the schema tests, the scripted scenarios, and the golden hash against `samples/` excluding the dragon. It does not upload artifacts that contain customer meshes. It does not push a tag. `.github/workflows/release.yml` stays triggered only by a `v*` tag or a manual run.

OCCT is required for the phase-2 scenarios and not for the MVP hash. The existing `rust` job already builds OCCT when `LIME_REQUIRE_OCCT=1`. The phase-2 scenarios belong on that job or a sibling that restores the same cache key (`occt-8.0.2-model-...`), not on a new download.

Until that job exists, this document is reviewed by reading it. CI on the documentation change is the ordinary pipeline, which does not special-case docs.

## 7. Packaging and distribution

Not in the first documentation change. When the server is built:

- It versions with the app. The protocol it speaks is the one in that tag's `serve` and `lime-solid-2`. A mismatch is the sentence the UI already shows when the format is wrong (`src/model-reply.ts`).
- It ships as a program next to `lime-slice` in the installer, not as a second updater and not as a new release workflow. The installer change is a packaging change. It does not by itself justify an engine change.
- The desktop build already stages the OCCT shared libraries (`third_party/occt/NOTICE.md`, `tools/occt/stage_bundle.py`). The `serve` child of the MCP server must see the same library layout, via `lime_model_load`'s search, or Model tools stay off. Slicing does not need those libraries.
- Configuration is local. Example for a client that uses stdio (Cursor and Claude Desktop both accept this shape; the key names follow the MCP client config each app documents):

```json
{
  "mcpServers": {
    "lime-slice": {
      "command": "lime-mcp",
      "args": [],
      "env": {
        "LIME_MCP_WORKSPACE": "/home/me/prints",
        "LIME_SLICE_BIN": "/usr/bin/lime-slice"
      }
    }
  }
}
```

`LIME_MCP_ALLOW_PRINTER` is omitted. Adding it is an operator action, not a default in the example.

A checkout, before an install exists:

```json
{
  "mcpServers": {
    "lime-slice": {
      "command": "node",
      "args": ["mcp/server.ts"],
      "env": {
        "LIME_MCP_WORKSPACE": "/tmp/lime-workspace",
        "LIME_SLICE_BIN": "target/release/lime-slice"
      }
    }
  }
}
```

The path `mcp/server.ts` is a proposal. This note does not add it.

### Licences

The app is MIT (`Cargo.toml`, `license = "MIT"`). OCCT 8.0.2 is LGPL-2.1 with the Open CASCADE exception, loaded dynamically, and is not linked into `lime-slice-core` (`third_party/occt/NOTICE.md`). The MCP process recommended here does not link OCCT either. The child `serve` loads it the way the desktop already does.

Proposed new dependencies, and nothing else:

| Package | Role | Licence |
| --- | --- | --- |
| `@modelcontextprotocol/sdk` | TypeScript MCP server | MIT, with the project's published transition of new code to Apache-2.0. The repository `LICENSE` keeps MIT for contributions that have not been relicensed. Both are compatible with MIT. Not GPL. |
| TypeScript and Node, already in the repo | runtime | Unchanged |

No other npm package is required for the MVP if the server imports the existing `src/` modules. `zod` is optional and is MIT if someone wants it for schema checks. Do not add it for its own sake.

If a later in-process Rust server (option (a)) is chosen, the extra crates are:

| Crate | Role | Licence to confirm at the pinned version |
| --- | --- | --- |
| `rmcp`, `rmcp-macros` | MCP. crates.io 3.5.1 lists Apache-2.0. The repository `LICENSE` is the same MIT-to-Apache-2.0 transition | Apache-2.0 / MIT. Not GPL. |
| `tokio` | already the runtime `rmcp` uses | MIT |
| `schemars` | JSON Schema for tool inputs, pulled in by `rmcp` | MIT |

That binary would also depend on `lime-slice-core` and `lime-model-load`, so it inherits `clipper2`, `truck-stepio`, `truck-meshalgo`, `truck-topology`, `rayon`, `zip`, `sha2`, `serde`, and `base64` from `crates/lime-slice-core/Cargo.toml`. Those are already in the app. Before linking them into a new binary, read each crate's licence at the version in `Cargo.lock`. Do not add a GPL crate to make that easier. OCCT stays a `dlopen`, with the notice in `third_party/occt/NOTICE.md` shipped beside it. Static linking of OCCT is out of scope.

`tiny_http`, `clap`, and `serde`, already used by `lime-slice`, are not new.

## 8. Roadmap

Sizes are in components, not in weeks.

### Phase 1 — MVP: open, slice, export

A TypeScript program, a private child `serve`, and the tools in the appendix. No edit to `crates/`, `src-tauri/`, or the slicer request. Workspace writes. Golden engine-file check for the six CLI configs. App-export check with a pinned clock for Lime 220 / PLA (empty start G-code, so the splice is a no-op) and one case with a non-default density.

Risk: the UI request builder touches the DOM and `localStorage`. Pulling it into a headless call may need a thin adapter. That adapter is UI code, still not an engine change. If the adapter starts reimplementing settings, stop and call the existing functions.

### Phase 2 — Model edits

`model_describe`, workplane, probe, apply, history, undo, redo, edit, drop, measure, STEP export, `solid_new`. Depends on the OCCT bridge being next to `serve`. Feasibility gate as in section 5. Scripted hole, split, and fillet scenarios. Still no new `call` and no new op field.

Risk: a tessellation reply is large and the server must drop the buffers before anything is logged. Risk: tree keys are process-local, so a restart mid-edit has to `open` from the session's saved nodes. The UI already does this. Risk: fillet edges are indexes into one tessellation; a chord change renumbers them. The server pins `stepTolerance` for the life of the tree.

### Phase 3 — Live bridge and images

An optional local socket, bound to `127.0.0.1`, that the desktop app dials. The app applies the same session operations to its `state` so the window matches. This is the first `src-tauri` change: one listener, no slicer change. `render_view` either grabs the view or draws with Three.js.

Risk: two writers. The bridge should be a mirror the app can disconnect, not a second undo stack. If the app is mid-gesture, the mirror waits. The headless server remains correct with the app closed.

Shipped: the app listens (the server dials it), plate snapshots carry their meshes once per desktop, and the window adds, places, replaces, and removes the server's objects through `src/bridge.ts` (`mirrorPlate`), the same function the headless test drives. `render_view` draws with the server's own renderer, not the window.

`printer_send` is not a phase of its own. It waits on an explicit decision to expose `prusa_link_http` outside the window.

### Risks that cut across phases

- Request drift. The golden check is the mitigation for the engine file. The pinned-clock export check is the mitigation for the app file.
- `Job::start` supersede and the seven-slot G-code store. A private `serve` and an immediate copy are the mitigation.
- Prompt injection from names and custom G-code. Section 5 is the mitigation, and scenario 5 tests it.
- OCCT absence. Model tools fail with the existing sentence. Slice still works.
- A shared `serve` with the Vite UI. Disallowed by default.
- Licence. New packages are MIT or Apache-2.0 only.

### Open questions

For Marius:

1. Is a private child `serve` acceptable, or should the MCP server link `slice_payload` in-process from the start?
2. For "byte-identical to the app", is the pinned-clock export the right target, with `tools/golden.sh` as the toolpath target?
3. Should `project_save` be allowed to overwrite a `.lime` the user opened, or only to write a new name in the workspace?
4. Is the printer gate (`LIME_MCP_ALLOW_PRINTER` plus `confirm: "send"`) the right bar, and should `printer_send` exist at all in the first year?
5. The live bridge touches the desktop. Is phase 3 wanted, or is headless enough?
6. Workplane "Print with W up" changes the bed orientation. Should the MCP tool be a separate confirm, the way send-to-printer is?

For Claude, reviewing this note:

1. Is importing `src/` from a headless MCP process safer than a Rust port of `printableGcode` and `toSolidOp`?
2. Are the feasibility refusals ordinary tool results (`ok: false`) rather than protocol errors? The intent is that the model reads `reason` and retries.
3. Is one slice at a time, with an explicit cancel, the right reading of the engine's supersede behaviour?
4. Is leaving `render_view` until a PNG exists, instead of returning preview polylines, the right token trade?
5. The `SliceRequest` comment still says a zero STEP tolerance means 0.1 mm, and the constant is 0.05. This note follows the constant. Is that the number an MCP slice should send when the project does not store one?

### Decisions needed before code

1. TypeScript sidecar (recommended) or Rust in-process.
2. Private child `serve` (recommended) or attach to an existing URL.
3. Identity target: engine bytes, exported bytes with a pinned clock, or both (recommended).
4. Workspace required for every write (recommended) and whether reads outside it are allowed for a path the user passed.
5. Printer tool omitted until a later decision (recommended).
6. Numeric limits in the table in section 5.
7. Whether phase 1's request builder may cover only the six golden configs, with other settings returned as "not sent yet", or must cover every `PresetSettings` field before merge.
8. Live bridge in or out of the first implementation. This note leaves it in phase 3.

## 9. Appendix

### Transcript: slice a cube

The engine hashes are not invented here. A real run has to print them. The shapes are what the tools return.

```json
{"tool": "mesh_import", "arguments": {"path": "samples/calibration_cube_20mm.stl"}}
```

```json
{"ok": true, "object": "obj_1", "name": "calibration_cube_20mm.stl", "triangles": 12, "bboxMm": {"min": [0, 0, 0], "max": [20, 20, 20]}}
```

```json
{"tool": "machine_select", "arguments": {"printerId": "lime-220", "filamentId": "lime-pla", "nozzleMm": 0.4}}
```

```json
{"ok": true, "printer": "Lime 220", "filament": "PLA", "bedMm": [220, 220, 250], "nozzleC": 200, "bedC": 60, "startGcode": "applied at export"}
```

```json
{"tool": "settings_apply", "arguments": {"preset": "speed"}}
```

```json
{"ok": true, "changed": []}
```

`changed` is empty here because the factory preset is already `blendKind: "single"` and `strategy: "speed"` (`DEFAULT_PRESET` in `src/presets.ts`). `preset: "speed"` is that pair (`pickStrategy` in `src/app/settings.ts`). `preset: "toughness"` would list `strategy`.

```json
{"tool": "slice_start", "arguments": {}}
```

```json
{"ok": true, "job": "job_1", "status": "running"}
```

```json
{"tool": "slice_wait", "arguments": {"job": "job_1"}}
```

```json
{"ok": true, "job": "job_1", "seconds": 0, "grams": 0, "warnings": []}
```

`seconds` and `grams` in a real reply are the estimate. Zero here means "this note does not record a measured run". Warnings is an empty array when `meshWarningText` and `inAirWarning` have nothing to say.

```json
{"tool": "gcode_export", "arguments": {"name": "cube.gcode", "now": "2026-01-01T00:00:00Z"}}
```

```json
{"ok": true, "path": "cube.gcode", "bytes": 0, "sha256": ""}
```

`path` is relative to the workspace. `bytes` and `sha256` are filled by the implementation.

### Transcript: a through hole, then a refusal

Phase 2. The face index came from `model_describe`.

```json
{"tool": "workplane_set", "arguments": {"object": "obj_1", "source": "face", "faceIndex": 2}}
```

```json
{"ok": true, "source": "face", "origin": [10, 10, 20], "turn": [0, 0, 0]}
```

Origins in a real reply are the face midpoint the UI would store (`docs/local-workplane.md`). The numbers above are illustrative.

```json
{"tool": "model_probe", "arguments": {"object": "obj_1", "op": {"kind": "hole", "diameterMm": 4, "through": true, "at": {"u": 10, "v": 6}}}}
```

```json
{"ok": true, "reason": "This hole cuts the solid."}
```

That sentence is `probeNote` for a hole whose probe returned `{ok: true}`.

```json
{"tool": "model_apply", "arguments": {"object": "obj_1", "op": {"kind": "hole", "diameterMm": 4, "through": true, "at": {"u": 10, "v": 6}}}}
```

```json
{"ok": true, "node": "node_1", "label": "Hole ⌀4 through"}
```

A second apply of a hole that misses:

```json
{"ok": false, "reason": "This hole misses the solid.", "node": "node_1"}
```

The exact miss sentence is the engine's `error` after `plainModelError`. If the engine sends a different sentence, the tool returns that sentence. This note does not invent a second wording. No node is added.

A fillet with no edge:

```json
{"ok": false, "reason": "Pick an edge to fillet. Switch to Edge, then click the edges."}
```

That is `toolBlockedTip` in `src/model-feasibility.ts`. On MCP the second sentence can stay: the model uses `model_describe` instead of a click. Changing the sentence is a UI change and is not required for the server to refuse.

### Transcript: a failed slice

```json
{"tool": "slice_wait", "arguments": {"job": "job_2"}}
```

```json
{"ok": false, "reason": "The belt is 200 mm wide, and this plate is 440 mm across it.", "job": "job_2"}
```

`reason` is `humanEngineError` applied to the engine's `belt.widthMm` error (`src/engine-wording.ts`). The model can then call `object_place` or `machine_select`. It does not get a stack trace.

### MVP input and output schemas

JSON Schema 2020-12. Each input schema is the MCP tool `inputSchema`. Output schemas are the contract for the tool result. They are not all sent as MCP `outputSchema` until the client in use accepts them. Unknown fields are rejected.

Common:

```json
{
  "$id": "lime-mcp-defs",
  "defs": {
    "handle": {"type": "string", "minLength": 1, "maxLength": 64},
    "cursor": {"type": "string", "minLength": 1},
    "vec3": {
      "type": "array",
      "minItems": 3,
      "maxItems": 3,
      "items": {"type": "number"}
    },
    "bbox": {
      "type": "object",
      "additionalProperties": false,
      "required": ["min", "max"],
      "properties": {"min": {"$ref": "#/defs/vec3"}, "max": {"$ref": "#/defs/vec3"}}
    },
    "page": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "cursor": {"$ref": "#/defs/cursor"},
        "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20}
      }
    }
  }
}
```

`session_info` input is `{"type": "object", "additionalProperties": false, "properties": {}}`.

```json
{
  "name": "session_info",
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok", "serverVersion", "engine", "workspace", "printerSend"],
    "properties": {
      "ok": {"const": true},
      "serverVersion": {"type": "string"},
      "engine": {"type": "string", "description": "The lime-slice version from the binary, or the health error."},
      "occt": {"type": "boolean"},
      "workspace": {"type": "string"},
      "printerSend": {"type": "boolean"}
    }
  }
}
```

`project_open`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["path"],
    "properties": {"path": {"type": "string", "minLength": 1}}
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "project": {"$ref": "lime-mcp-defs#/defs/handle"},
      "version": {"enum": [1, 2]},
      "objects": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["object", "name"],
          "properties": {
            "object": {"$ref": "lime-mcp-defs#/defs/handle"},
            "name": {"type": "string"}
          }
        }
      },
      "unreadHistory": {"type": "array", "items": {"type": "string"}}
    }
  }
}
```

`reason` is the sentence `parseProject` already returns, for example "This file is not a Lime Slice project."

`project_create` input is an empty object. Output is `{ok, project}`.

`project_save`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["name"],
    "properties": {
      "project": {"$ref": "lime-mcp-defs#/defs/handle"},
      "name": {"type": "string", "minLength": 1}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "path": {"type": "string"},
      "bytes": {"type": "integer", "minimum": 0}
    }
  }
}
```

`mesh_import`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["path"],
    "properties": {
      "path": {"type": "string", "minLength": 1},
      "stepToleranceMm": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
      "pieces": {"type": "boolean"},
      "hiddenTags": {"type": "boolean"}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "object": {"$ref": "lime-mcp-defs#/defs/handle"},
      "name": {"type": "string"},
      "triangles": {"type": "integer", "minimum": 0},
      "bboxMm": {"$ref": "lime-mcp-defs#/defs/bbox"},
      "note": {"type": "string", "description": "foreign3mfMessage when the 3MF holds another slicer's settings."}
    }
  }
}
```

`plate_list` input is `page` plus optional `project`. Output:

```json
{
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok", "objects"],
    "properties": {
      "ok": {"const": true},
      "nextCursor": {"type": "string"},
      "objects": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["object", "name"],
          "properties": {
            "object": {"$ref": "lime-mcp-defs#/defs/handle"},
            "name": {"type": "string"},
            "bboxMm": {"$ref": "lime-mcp-defs#/defs/bbox"},
            "centreMm": {"$ref": "lime-mcp-defs#/defs/vec3"},
            "scalePercent": {"type": "number"},
            "notes": {"type": "array", "items": {"type": "string"}}
          }
        }
      }
    }
  }
}
```

`notes` are the off-bed strings `src/mesh-place.ts` already pushes (`outside the bed in X`, and the others).

`object_place`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["object"],
    "properties": {
      "object": {"$ref": "lime-mcp-defs#/defs/handle"},
      "centreX": {"type": "number"},
      "centreY": {"type": "number"},
      "scalePercent": {"type": "number", "minimum": 10, "maximum": 400},
      "centreOnBed": {"type": "boolean"},
      "layFlat": {"type": "boolean"},
      "dontPrint": {"type": "boolean"},
      "turn": {
        "type": "object",
        "additionalProperties": false,
        "required": ["axis", "degrees"],
        "properties": {
          "axis": {"enum": ["x", "y", "z"]},
          "degrees": {"type": "number"}
        }
      }
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "centreMm": {"$ref": "lime-mcp-defs#/defs/vec3"},
      "scalePercent": {"type": "number"},
      "reslice": {"type": "boolean"}
    }
  }
}
```

A turn about Z is the bed turn the gizmo already applies. It is not an Euler readout. `reslice` is true when the part frame changes (scale, lay flat, turn) and false for an X/Y centre change, matching `docs/part-frame.md`.

`machine_list` input is `page`. Output rows are `{id, name, kind}` for printers and `{id, name, material}` for filaments. `kind` is `cartesian` or `belt` (`src/ui/machine-library.ts`). No `host`, no `apiKey`, no start G-code text.

`machine_select`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["printerId", "filamentId"],
    "properties": {
      "printerId": {"type": "string"},
      "filamentId": {"type": "string"},
      "nozzleMm": {"enum": [0.4, 0.6, 0.8]}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "printer": {"type": "string"},
      "filament": {"type": "string"},
      "bedMm": {"$ref": "lime-mcp-defs#/defs/vec3"},
      "nozzleC": {"type": "number"},
      "bedC": {"type": "number"},
      "startGcode": {"enum": ["none", "applied at export"]}
    }
  }
}
```

`nozzleMm` omitted means the library's current nozzle, defaulting to 0.4 as `NOZZLE_MM` starts. Temperatures in the output are the capped values the slice will send.

`settings_apply`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "path": {"type": "string", "description": "A .limeprofile.json in the workspace or named by the user."},
      "preset": {"enum": ["speed", "efficiency", "toughness", "layer", "region"], "description": "A strategy card id. pickStrategy maps speed and toughness to blendKind single plus that strategy, efficiency to blendKind weight at toughness 0.5, layer to byLayer, and region to byRegion. The CLI name weight is this efficiency card."},
      "layerHeight": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
      "supports": {"type": "boolean"}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok", "changed"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "changed": {"type": "array", "items": {"type": "string"}, "description": "PresetSettings keys that differ from the factory defaults."}
    }
  }
}
```

The MVP input intentionally lists only `preset`, `layerHeight`, and `supports` plus a profile file. `preset` is `CardId` (`src/app/state.ts`), not a `SliceRequest` field. The engine blend is the object `blend()` already builds: `{mode: "single", strategy}`, `{mode: "weight", toughness}`, `{mode: "byLayer", ...}`, or `{mode: "byRegion", ...}` (`src/app/settings.ts`). Any other process setting comes from the file or stays at `DEFAULT_PRESET`. That is decision 7 in section 8. Further properties are keys that already exist on `PresetSettings`, not new ones.

`slice_start`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "cancelRunning": {"type": "boolean", "default": false}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "job": {"$ref": "lime-mcp-defs#/defs/handle"},
      "status": {"enum": ["running"]}
    }
  }
}
```

The slice body is the session: objects, machine, settings. It is not repeated in the tool call.

`slice_wait`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["job"],
    "properties": {"job": {"$ref": "lime-mcp-defs#/defs/handle"}}
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok", "job"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "job": {"$ref": "lime-mcp-defs#/defs/handle"},
      "status": {"enum": ["done", "cancelled", "error"]},
      "seconds": {"type": "number"},
      "grams": {"type": "number"},
      "filamentMm": {"type": "number"},
      "warnings": {"type": "array", "items": {"type": "string"}}
    }
  }
}
```

`grams` is `filamentGrams` from the selected filament, not the engine footer's 1.24 g/cm³ figure. `warnings` are the plain sentences.

`slice_cancel` input is `{job}`. Output is `{ok, reason?, status}` with `status` of `cancelled` or `done` if the job finished before the cancel landed.

`gcode_summary`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "properties": {"job": {"$ref": "lime-mcp-defs#/defs/handle"}}
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "seconds": {"type": "number"},
      "grams": {"type": "number"},
      "cost": {"type": "number"},
      "features": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["label", "seconds", "grams"],
          "properties": {
            "label": {"type": "string"},
            "seconds": {"type": "number"},
            "grams": {"type": "number"}
          }
        }
      },
      "warnings": {"type": "array", "items": {"type": "string"}},
      "head": {"type": "array", "items": {"type": "string"}, "maxItems": 30},
      "tail": {"type": "array", "items": {"type": "string"}, "maxItems": 30},
      "review": {
        "type": "array",
        "maxItems": 50,
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["line", "text"],
          "properties": {"line": {"type": "integer"}, "text": {"type": "string"}}
        }
      }
    }
  }
}
```

`features` are `groupFeatures` (`src/estimate.ts`). `review` is the unexpected-command list from section 5.

`gcode_export`:

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "required": ["name"],
    "properties": {
      "job": {"$ref": "lime-mcp-defs#/defs/handle"},
      "name": {"type": "string", "minLength": 1},
      "now": {"type": "string", "description": "ISO-8601 time written into the generated-by line. Omitted, the server uses its clock."}
    }
  },
  "output": {
    "type": "object",
    "additionalProperties": false,
    "required": ["ok"],
    "properties": {
      "ok": {"type": "boolean"},
      "reason": {"type": "string"},
      "path": {"type": "string"},
      "bytes": {"type": "integer", "minimum": 0},
      "sha256": {"type": "string"}
    }
  }
}
```

`export_3mf` input is `{name, object?}`. Output is `{ok, reason?, path, bytes, written: [{object, name}], note}`. The bytes are `encode3mf` of the plate meshes. With `object`, only that object is written, as it is posed on the plate (before this, `object` was accepted and ignored and the whole plate was written); `note` says which objects are in the file and how many others are not. An `object` that is not on the plate is refused (`no-object`). With `pieces: true`, `object` is the object to split, as before. There is no STL export of the plate: `stl: true` is only for pieces. They are not a packed G-code 3MF.

`object_select` input is `{object, name?}`. `name` renames the object, as Rename object (F2) does in the window. Output is `{ok, object, name, note?}`: `note` says which of the project's animations name the part by its old name.

`object_remove` input is `{object}` (or `objects`). Output is `{ok, reason?, removed, objects, note}` where `removed` is the handles taken off, `objects` is the handles that remain (it was always the remaining ones, not the removed ones), and `note` says how many stay. Removing the last object leaves an empty plate.

These eighteen names are the MVP: `session_info`, `project_open`, `project_create`, `project_save`, `mesh_import`, `plate_list`, `object_select`, `object_place`, `object_remove`, `machine_list`, `machine_select`, `settings_apply`, `slice_start`, `slice_wait`, `slice_cancel`, `gcode_summary`, `gcode_export`, `export_3mf`. Phase 2 tools are specified in section 4 and do not get a second schema in this appendix until their probe and apply results have been checked against a live bridge.
