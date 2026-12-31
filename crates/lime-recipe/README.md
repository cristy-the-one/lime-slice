# lime-recipe

The crate a recipe uses: a short Rust program the MCP tool `recipe_run`
builds with `lust build --sandbox` and runs, talking to the MCP server over
stdin and stdout (protocol v1, `docs/plan-recipes.md`).

It has no dependencies and its own small JSON type, so lust (no proc
macros, edition 2024) and rustc build it the same way, and a recipe sends
the same calls under both (`cargo test -p lime-recipe` checks the JSON;
`mcp/recipe.test.ts` checks a whole recipe against a scripted host).

```rust
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let width = s.param_f64("width", 60.0);
    let part = s.solid_new(ops::cuboid(width, 20.0, 4.0)).unwrap();
    for i in 0..4 {
        let x = -width / 2.0 + width * (i as f64 + 0.5) / 4.0;
        s.apply(&part, ops::hole_through([x, 0.0, 4.0], [0.0, 0.0, -1.0], 3.2)).unwrap();
    }
    s.done(&part);
}
```

Every op an MCP edit takes can be sent as JSON: `Json::obj().set("kind",
"fillet").set("edges", ...)`. The `ops` helpers cover the common ones.

## Geometry

`geom2d` and `lattice` do the 2D work a recipe would otherwise write by
hand: polygons and regions with holes, booleans, offsets, rounded corners,
cleanup, the `loops` an `extrude` takes, and cell patterns clipped to a
region (`examples/vent_plate.rs`). They use their own sine, cosine and
arctangent, so a recipe sends the same bytes under lust and rustc, whose
libm differ in the last bit on Windows (`mcp/recipe-geom2d.test.ts`).
`tests/kernel_reference.rs` checks the booleans against Open CASCADE.
Everything stays in `src/lib.rs`: the recipe host copies only that file.

## Values a person picks (API 1.2)

`s.face("face").rule("largest_up").get()` declares a face of the part and
`s.outline("shape").default_poly(&geom2d::rect(80.0, 60.0)).get()` a closed
outline; `s.pick_face(&part, &face)` and `s.pick_outline(&shape)` resolve them
through the host's `pick` call, giving the face's index, normal, point, area
and outline, or the outline as a `Section`. The person picks them in the
Plugins panel and History (a face clicked in the view, a sketch, a face's
outline); an agent passes an index, `{normal, nearPoint}`, `{sketch}`,
`{face}`, `{loops}` or `{data}`. `s.refuse(sentence)` ends a run with a plain
reason; `s.bounds(&part)` is the part's box.

## Text and curved faces (API 1.3)

`s.face("wall").curved().get()` declares a face parameter that takes any face, not only a flat one. `s.pick_face` then says what it
got: `kind` (`plane`, `cylinder`, `cone`, `sphere`, or `other` for a torus or a freeform face), and for a cylinder or a cone its
`axis` and `radius`. A curved face has no one normal (`normal` is zero), no outline (`outline` is empty), and a point on it
(`point`); it is kept in a plugin step as `{surface, nearPoint}` and found again by the face of that surface under the point. A
parameter without `.curved()` refuses a curved face in the 1.2 sentence.

`s.lettering(&part, &face, "LOT 42", &Lettering::new(6.0, 0.8).font("mono").around())` is the `text` op as a typed call, on the face
`pick_face` gave, flat or curved (one history step; `Lettering` also takes `.style`, `.weight`, `.spacing`, `.line_spacing`,
`.align`, `.angle`, `.stroke_width`, `.axis`, `.u`, `.v`, `.project`, `.flip`, `.engrave`). The plan called the struct `Text`,
which `s.text(name, default)`'s parameter builder already is, and the method `model.text`, which a recipe has no `model` for.

`s.text_outline("LIME", "sans", 10.0)` is the letters as a `Section`: `.region` for `geom2d`, `.loops` for `extrude`, centred on the
origin with U right and V up. The host lays the text out, since this crate reads no fonts. `text_outline_with(text, &Lettering)` takes
the style, weight, spacing, line spacing, alignment, angle and pen width too. A letter the font lacks is a `Refusal` with the
layout's sentence.

## One frame for reads and cuts (API 1.4)

Every read answers in the frame `s.apply` takes its numbers in: model space, where a part `model_place` moved or turned stands
(the part's own frame when it was placed with `frame: "part"`). `s.bounds`, `s.pick_face`, and the raw `faces_find`, `edges_find`,
`surface_at`, `model_describe` and `section` calls all do, so measure the part, compute a point, and cut at it: no offset to add.
Before 1.4 the reads answered in the solid's own frame, so on a moved part such a cut missed by the pose. `PickedFace` gains
`centre` (a sphere's) and `axis_point` (a point on a cylinder's or a cone's axis, or a sphere's centre). A picked face is still kept
in the part's own frame, so it stays on the part when the part moves.

## Gears (API 1.12)

`gears` is the library's `involute-gears` v1, adopted with the same names and the same numbers bit for bit
(`gear_outline`, `mate_phase`, `idler_centre`, `rack_outline`, ...; `tests/gears.rs` and `mcp/recipe-gears.test.ts`
compare them with the library copy in `tests/fixtures`), and `Gear`, true involute outlines: splines on the flanks, the
cutting rack's root fillet and undercut, arcs at tip and root, any pressure angle and profile shift, in the crate's own
trig. `ops::gear` is the kernel's gear step, which builds the same outline (`guide {kind:"gear"}`).

`gear_pair::classify` says how two external spur gears stand (`apart`, `meshing`, `tooClose`, `loose`, `toothOnTooth`,
`unbuildable`, `moduleMismatch`, `pressureMismatch`) from their centres and phases. `gear_pair::driven_turn` turns the driver by an
angle and the driven gear by `mate_turn` before that check. Gears whose tip circles do not meet are `apart`, different modules included; the outlines are compared only
when they do (`docs/collision-prototype.md`).

## Clock ingredients (API 1.14)

`horology` holds what a mechanical clock needs beyond `gears`, as pure functions in the crate's own trig, so lust and rustc
give the same numbers (`tests/horology.rs`, `mcp/recipe-horology.test.ts`). Outlines are `gears::Outline`, closed and
counter-clockwise; `outline_points` turns one into a polyline.

- **Going train.** `train_ratio` multiplies `(wheel, pinion)` stages; `escape_period_s` is `3600 / (ratio × escape teeth)`,
  one tooth a period (160:1 on 30 teeth is 0.75 s). `count_train` finds tooth counts within `TrainLimits` whose ratio gives
  a wanted period exactly, or says why none does; `train_options` lists every one, the most balanced first.
- **Graham escapement.** `EscapeWheel` has pointed teeth leaning forward so a pallet touches the tip only. `Graham` is the
  anchor: the pallets embrace `span_teeth` (a whole number and a half), the pivot stands `tip_radius / cos(180° × span /
  teeth)` above the wheel (the tangent rule), the locking faces are arcs about the pivot (entry outer, exit inner, both
  between the same radii), the impulse faces straight. Lock and impulse are anchor degrees, drop wheel degrees; a pallet is
  half a pitch less the drop thick. `anchor()` is the outline about the pivot, `rest_pose()` where to put both parts, and
  `refusal()` says why a set of numbers cannot work, down to a pallet meeting a tooth anywhere but its tip over a stepped beat.
- **Ratchet and click.** `Ratchet` has radial faces; `click` gives the click's outline, its pivot on the tangent through the
  face it bears on (so the push passes through the pivot), the angle at which it seats, and the lift that clears the tips.
- **Cycloidal clock teeth.** `ClockWheel` and `ClockPinion` follow BS 978-2 as S. Parks derives it ("Designing Cycloidal
  Gears"): wheel addenda the true epicycloid of a circle half the pinion's pitch radius, cut at 0.95 of where the flanks meet,
  pinions with radial flanks and round, medium or high ogival tops from the standard's table. The epicycloid points are
  exact; the standard's 1.4 f_a drawing arc is not used. Root corners are sharp.
- **Bores.** `hole`, `shaft` and `pin_bore` add the mean clearance of an ISO 286 fit (running H9/d9, sliding H7/h6, press
  H7/p6) and a printing allowance you measure (how much your printer makes a hole of that size undersize, added to the drawn bore: positive when holes print small, usually tenths of a mm); an ISO press class differs from a sliding one by only 12 to 35 microns, below what a filament printer resolves, so a printed press fit needs its interference chosen by measurement; `bearing` knows 20 small ball bearings (608, 623 to 626, 683 to 685, 693 to
  695, MR63 to MR115) with their seats and shafts.
## Reads of an animation's rig (API 1.15)

An animation script names keys; the host poses the frames. To key from the geometry, a script reads the rig at a pose it
states (`docs/plan-contact-poses.md`): `rig.first_contact(&mut s, &at, "Wheel", 1)` drives the wheel's joint from where
it stands at `at` until a part it moves first touches a part that stays (`Option<Touch>`: the angle, the two parts, the
clearance left, at most 0.01 mm); `first_contact_with` takes a `ContactAsk` (a part to touch, a range, a tolerance);
`rig.clearance` is the least distance between two members (mm, 0 when touching or crossing), `rig.crossing` the mesh
pass's verdict, and `rig.angle` a member's angle there (a gear train's follower as its lead turns it). `at` is a `Pose`,
resolved as a key at time 0 would be; nothing moves and nothing is kept between reads. `anim::frame_times(fps, end)` are
the times the host samples frames at, so keys put there are shown as read: since API 1.17, `k / fps` for
`k = 0 ..= ceil(end * fps)`, every frame `1/fps` apart, an end off that grid shown by the next frame. The numbers are the host's: the crate sends
JSON and reads JSON, so lust and rustc builds send the same calls and get the same answers.

## Recipes that use plugins (API 1.16)

`s.run_plugin(id, params)` runs a kept plugin from inside a recipe and hands back what it made: `PluginRun {plugin,
version, part, parts, metrics}`. The host runs it as a run of its own (its build, its parameters, its own parts only)
inside this run's transaction, time and calls, pins the version that ran with this run's parts, and keeps its code with
the project. A refusal is an `Err` with the plugin's sentence; nothing of that nested run is left. `run_plugin_version`
asks for one version. Where the host can assemble (`context.limits.canAssemble`), `attach(&part, &parent, at, turn)`,
`joint`, `hinge`, `slide`, `hold`, `turn_joint` and `couple_gears` place the parts the run made, set their joints and
couple their gears, as `model_place` does. The crate only sends and reads JSON, so lust and rustc builds send the same
calls (`mcp/plugin-recipes.test.ts`). See `docs/plan-plugin-recipes.md`.

## Frames on the 1/fps grid (API 1.17)

The host samples every animation at frame `k` = `k / fps`, for `k = 0 ..= ceil(end * fps)`, where `end` is the last key
time with its hold; an end off that grid is shown by the next frame, which holds the final pose. `anim::frame_times(fps,
end)` returns exactly those times (before 1.17 it returned the old `round(end * fps)` frames spread over `[0, end]`), and
`k as f64 / fps as f64` is the same number, so a script that keys every `1/fps` puts each key on a frame. A plugin of an
earlier level built against this crate gets the new times too: they are the host's. See `docs/plan-pose-animation.md`.

## Set origin (API 1.25)

`ops::set_origin(point, turn)` is the Model step that moves and turns a part inside its own frame (docs/plan-kicad-parts.md
D7): `point`, in the part's frame, becomes 0, 0, 0, then the part turns by `turn`, degrees about X, then Y, then Z,
about that new origin. The shape does not change: its volume, its faces and their numbers stay. Use it when a part was
built in the wrong axes and its own frame is what a file is written in (`export {scope: "part"}`, a KiCad model). It is
refused on a member of an assembly, so set a part's origin before the run attaches it; an assembly is turned by its
root in Pose instead. Named planes need no builder: `.set("plane", "XZ")` and `.set("flip", true)` on an extrude, a
revolve or a loft section put the profile on that plane (`XY`: U = +X, V = +Y, W = +Z; `XZ`: U = +X, V = +Z, W = -Y;
`YZ`: U = +Y, V = +Z, W = +X; `flip` turns the plane half round V, so U and W reverse). The corpus plugin is
`mcp/fixtures/plugins/api-1.25-set-origin.rs`.

## Footprint (API 1.27)

`s.footprint()` is the KiCad footprint the run is for, read by the host with the reader `model_check {kicad}` uses
(docs/plan-kicad-parts.md section 20), as a `kicad::Footprint`: `name`, `file`, `sha256`, `bytes`, `attr`, `kind`,
`pads` (each with `number`, `pad_type`, `shape`, `at`, `fp`, `size`, `angle`, `corners`, `radius`, `drill`, `hole`),
`courtyard`, `models` and the reader's `warnings`. Every point is in the model's frame (R8, footprint y negated once, by
the host); `fp` keeps a pad's footprint numbers. `fp.pad("1")`, `fp.smd_pads()` and `fp.box_of_pads()` read it. The
footprint is the first of: the path `s.footprint_file(path)` names, a non-empty text param `footprint`, the
`//! footprint:` line, a `pads` param; with none the call is refused. The `//! kicad:` check checks the footprint the run
read. A recipe never reads the file itself (the sandbox has no file system). The corpus plugin is
`mcp/fixtures/plugins/api-1.27-footprint.rs`.

## KiCad geometry (API 1.28)

`use lime_recipe::kicad::*;` is the pure geometry of a KiCad part: datums and blocks, the site tables, the checks and
their refusal sentences, and the block plans. A `Datum` is a named point with a quarter turn (`q` 0 to 3, exact, no
trig). A `Block` is the part and its datums. `line`, `dual`, `quad`, `grid`, `staggered`, `keep` and `renumber` build
the sites. `match_pads` fits a footprint's pads to those sites and returns the refusal sentence when it cannot.
`plan_chip_body`, `plan_moulded_body`, `plan_exposed_pad`, `plan_end_cap`, `plan_no_lead_pad`, `plan_gull_wing` and
`plan_pin1_mark` return the box or profile, the datums and the pocket, and call nothing: the same bytes under lust
and rustc.

The same names without `plan_` build those solids. Each part is named and coloured in its `solid_new`. `chip_body`
stands `inset` above the board, so the end caps are what touch it, and it also builds the overcoat when `top_coat`
is above 0 and attaches it. `moulded_body` is the root: the box stands on z 0, `set_origin` lifts it to the standoff
before anything is attached, and the pockets are one cut. `terminal_pockets` matches the footprint and lists those
pockets at the pads, so they are known before the body exists. `pin1_pocket` is the pin-1 dot's seat in that same
cut: the disc fills it and the model's top stays the body's A. `attach` puts one
block's datum on a point in the parent's frame. `fit_to_footprint` puts one lead on each signal pad, named
`Pin <number>`, and the exposed-pad slab when the footprint has one. A run calls `s.mesh_at_end()` once, builds the
body first, attaches every lead to it, and ends with `s.done(&body)`. A check that cannot stand is `s.refuse` with
the plan's sentence. The corpus plugin is `mcp/fixtures/plugins/api-1.28-kicad-geometry.rs`. Family plugins come
one per PR after this.

## Provenance (API 1.26)

A number param can say where its value came from, its tolerance, or that it was guessed (docs/plan-kicad-parts.md D12):
`s.number("baseH", 3.5).unit("mm").source("catalogue p2").tolerance(-0.6, 0.0).get()` (the tolerance is below, then
above the value, in the param's unit), or `s.number("standoff", 0.1).estimated().get()`. A param with a source that is
also marked estimated, or a tolerance whose first number is above its second, ends the run at its `get` with a
refusal, in describe mode too, so such a plugin is never kept. The plugin header keeps the three fields, the Plugins
panel marks an estimated field and gives the source and tolerance in its tip, `nugget get` lists them, and
`recipe_run`'s reply lists every number param the run read with its value and provenance (`params`) whenever one has
any, and counts the estimated ones in `notes` ("2 of 5 values are estimated: standoff, leadT."). A run tells the host
each number param it reads on a line that takes no reply; nothing changes in the calls. Project variables take the
same fields: `model_params {about: {baseH: {source, tolerance, estimated}}}`. The corpus plugin is
`mcp/fixtures/plugins/api-1.26-provenance.rs`.

## Material (API 1.29)

`Session::material(&part, "steel")` sends `object_place {object: part, material: "steel"}`: what the part is made of, for
its weight (docs/plan-build-wins.md, W3). The names are steel, stainless steel, brass, aluminium, glass, wood and rubber;
`"filament"` is the selected one, and a number is a density in g/cm³. `model_mass`, `motion_run` and Pose's Mass and Run
weigh the part as that; the slice never reads it. A rerun keeps the material the recipe sets, and leaves one the person
set on a part the recipe says nothing about. The corpus plugin is `mcp/fixtures/plugins/api-1.29-material.rs`.

## Fits (API 1.30)

`Session::fit(&pin, &body, "pressed")` sends `model_place {object: pin, fit: {to: body, kind: "pressed"}}`: the two are
meant to be tight (docs/plan-build-wins.md, W4). The kinds are pressed, glued, threaded and snapped, and both parts are in
one assembly. `model_check {interference}`, sweeps and animations then leave the pair out and say how many they left out;
"Can it go together?" takes the pair to come apart. A rerun keeps the fits the recipe sets, and leaves the ones a person
set. The corpus plugin is `mcp/fixtures/plugins/api-1.30-fits.rs`.

## Parts that come in one by one (API 1.31)

Three calls on an animation's `Pose` (docs/plan-build-wins.md, W5), for a build or an exploded view. None needs a joint:

```rust
a.key(0.0, Pose::new().hide("Lid"));
a.key(1.0, Pose::new().show("Lid").apart("Lid", [0.0, 0.0, 40.0]));
a.key(2.0, Pose::new().apart("Lid", [0.0, 0.0, 0.0])).ease(Ease::InOut);
```

`apart` is how far a member stands from where its joints put it, in mm along x, y and z. It moves that member only, not what
sits on it, and runs from key to key as an angle does. `hide` takes members out of the picture, the framing and the crossing
check from its key on, until `show`. `pose_animate {buildSteps: true}` writes such a script from the order "Can it go
together?" found; with `keep` it is a plugin to correct by hand. The corpus plugin is
`mcp/fixtures/plugins/api-1.31-build.rs`.

## Colours that fade, and a background that changes (API 1.32)

A key's colours change at the key, a cut. `fade` has them run there from the last key's, over the time between and with the
key's ease, as an angle does; `background` sets the frames' background at a key, cut or faded the same way:

```rust
a.background("#a8d8ff");
a.key(0.0, Pose::new().colour("Lamp", "#404048"));
a.key(6.0, Pose::new().colour("Lamp", "#ffd890").background("#0b1030").fade()).ease(Ease::InOut);
```

`fade` is for the whole key: give a colour that is to cut a key of its own at the same time. A colour runs from the last key
that set it for that member, wherever that is, so a key with the same colour marks where a fade starts. A member no key and no
`Animation::colour` has coloured yet runs from its own colour, else its palette colour. A background has to have one to run
from. Half way is the middle of the two colours, channel by channel. The corpus plugin is
`mcp/fixtures/plugins/api-1.32-fade.rs`.

## Placed in one call, and a camera that moves (API 1.34)

`attach_with` is `attach` with what goes with it: a joint, a colour, a glow, glass and a material. A part whose joint is
refused is not attached either.

```rust
s.attach_with(&door, &frame, [30.0, 0.0, 0.0], [0.0; 3], Json::obj()
    .set("joint", Json::obj().set("kind", "hinge").set("pivot", [0.0; 3]).set("axis", [0.0, 0.0, 1.0]))
    .set("material", "walnut")).unwrap();
```

In an animation, `Pose::camera` says where the film is seen from at a key. It runs there from the last key that set one,
with the key's ease. `Camera::round(turn, height)` is in degrees, the turn from the front, so 0 to 360 goes all the way
round. `zoom` is so many times nearer than the whole model in the picture, and `at` is the point in the middle of it.

```rust
a.camera(Camera::round(0.0, 15.0));
a.key(6.0, Pose::rest().camera(Camera::round(360.0, 30.0).zoom(1.5))).ease(Ease::InOut);
```

The corpus plugin is `mcp/fixtures/plugins/api-1.34-attach-with.rs`.

## Glow (API 1.33)

Use the part's colour to light a raytraced scene. Set the strength from 0 (off) to 100.

```rust
s.colour(&lamp, "#ffe9a6").unwrap();
s.glow(&lamp, 3.5).unwrap();
```

The strength is saved in the project and can be edited in Pose under **Glow**. It leaves the part's
weight and print unchanged. A part made of `"nothing"` appears in raytraced pictures only when its glow
is above zero. The corpus plugin is `mcp/fixtures/plugins/api-1.33-glow.rs`.

## Part colour (API 1.23)

`Session::colour(&part, "#1c1c1e")` sends `model_place {object: part, colour: "#1c1c1e"}`: a part this run made gets
its display colour (docs/plan-kicad-parts.md, milestone 1). Pose draws it, and every render, animation frame and export
(STEP tree and flat, glb, 3MF, OBJ) uses it, unless the call or a kept animation colours the part itself; the slice
never reads it. A STEP file carries it on the part's solid, which is where KiCad reads a colour. A rerun that replaces
the part keeps the colour the recipe sets; a part the recipe does not colour keeps the one the person gave it. A part
the run did not make, or a colour that is not `#rrggbb`, is refused with the tool's sentence. `ops::...` builders take
`.set("colour", "#1c1c1e")` to colour a part as `solid_new` makes it.

## Bearings (API 1.22)

`ops::bearing(nominal)` is the `solid_new` of a bearing part (`partKind: "bearing"`) of a row of the shared table: a
ball bearing such as `"608"` or `"6202"`, a cylindrical roller bearing named with its form (`"NU204"`, `"NJ204"`), a
needle bearing (`"HK0810"`, `"NA4900"`, `"RNA4900"`), or `"custom"` with its sizes set. A roller or needle size sends its
`rolling` too; chain `.set("shields", "both")`, `.set("cage", false)`, `.set("form", "nj")` and the other `solid_new`
fields as needed, and the kernel refuses what it does not build, with its sentence. The same arguments with
`.set("seat", "press" | "sliding" | "running")` and `.set("allowance", mm)` are the housing's cut tool, for a Boolean
→ Cut only: `ops::boolean_corner("cut", ops::bearing("608").set("seat", "sliding").set("allowance", 0.1), corner)` cuts a
pocket of the outer diameter plus the fit's ISO 286 clearance plus the allowance, as deep as the bearing is wide, from
`corner`'s Z along +Z (its axis in the middle of the tool's box in X and Y), with a through bore that clears the inner ring. `Session::bearing_seat(&bearing, &inner)` sends
`model_place {object: bearing, bearing: {bearing, inner}}`: the bearing sits in its housing with no joint, `inner` (the
shaft or gear on its bore) is in the same assembly, and both are parts this run made (rule O8; anything else is refused
and the run is taken back). It answers the tool's reply as `Json`: the `bearing` row (`size`, `pitchDiameter`,
`cageRatio`, `innerAngleDeg`, `cageAngleDeg`, ...), an `axisLine` when the shaft's hinge is off the bearing's axis, and
`makeHinge`, a `model_place` input ready to send, when `inner` has no joint. `Session::bearing_unseat(&bearing)` takes
the seat away.

A new bearing is usually bought, so it starts as Don't print: it stands in its assembly and is left out of the slice.
One with `.set("variant", "print")` prints, and so does any with `.set("dontPrint", false)`. A spring starts the same way.
A rerun keeps what the person has set since.

`horology::bearing(name)` reads the shared table, `crates/lime-model-occt/data/bearings.json`, as the kernel does: the
boundary sizes, `open_width`, `rolling`, `forms` and the `form` a roller or needle name asks for, `element_count`,
`element_diameter`, `element_length` and `cup_wall` where the row has them, `pitch_diameter` by the kernel's rule (from
the raceway the catalogue prints, E − Dw or F + Dw, else (bore + outer) / 2), `source` and `derived`. An RNA's `bore` is
the raceway it runs on, Fw. `BEARINGS` names every row; the 20 rows of 1.14 keep their sizes. This crate is built from
its `lib.rs` alone (the hosts and the installers copy only that file), so the table's text is copied into it, and
`cargo test -p lime-recipe` fails when the copy and the kernel's file differ; the kernel's own test reads every row
through `horology::bearing`. `samples/recipes/spool_holder.rs` is a spool holder on two 608s.

## Compression springs (API 1.21)

`ops::spring(wire, diameter, coils, ends, free_length)` is the `solid_new` of a spring part (`partKind: "spring"`,
`coils` a total that may be fractional, `ends` `"open"`, `"closed"` or `"closed-ground"`); chain `.set("name", ..)`,
`printLength`, `rate` or `hand`. `Session::spring_seat(&spring, &from, from_at, &to, to_at)` seats it between a point on
one part and a point on another, each in that part's frame (`model_place {object, spring:{from, fromAt, to, toAt}}`),
on parts this run made, and answers the tool's reply as `Json`: the spring's length, `stopMm`, `minLength` and force,
or the tool's sentence when it is refused. Its length then follows its seats as the mechanism moves, and it stops a move
at its stop. `lime_recipe::mech` sizes it with the numbers of `docs/plan-spring.md` section 8, the same as the app's
(`mcp/recipe-mech.test.ts`): `spring_active_coils`, `spring_solid_height`, `spring_pitch`, `spring_min_length`
(`H_s + n · SPRING_MARGIN_PER_COIL · d`), `spring_min_installed` (that plus a lift) and `spring_rate` (steel,
`SPRING_STEEL_G_MPA`, unless typed). `ends` is read as `solid_new` reads it (trimmed; empty is `"closed-ground"`), and any other text ends the run with `solid_new`'s own refusal, "Spring ends are open, closed, or closed-ground.", at its line.
`samples/recipes/valve_spring.rs` builds a valve train with them. A printed spring is a model of the spring, not a
working one, and its force is reported, never simulated.

## Closed loops (API 1.20)

`Session::close_loop(a, at, b, at_b)` pins two part-frame points together: `model_place {object, loop:{to, at, toAt}}`.
`Session::close_loop_on_line` adds `along`, so the first point stays on that line. Turning one joint of the loop moves
the others. A part and its own parent are a joint, not a loop, and are refused.

## Keyable slides (API 1.19)

`Aim::Travel(mm)` keys a slide's travel in millimetres. It encodes as a JSON number, the same shape as a hinge's degrees;
the host reads millimetres when the joint is a slide. `Pose::set(name, Aim::Travel(mm))` is that aim. A slide driven by
a coupling is still keyed through its lead (the pinion), as before.

## Organic surfaces (API 1.18)

The ops of `docs/plan-organic-surfaces.md` (app 7.2.0), each the JSON `mcp/schema.ts` takes:

- curves: `ops::nurbs_seg` (an exact NURBS segment of a profile loop: interior poles, weights for every pole start and end
  included, degree, knots with their multiplicities), `ops::curve3d_polyline` and `ops::curve3d_nurbs` (a 3D curve;
  `closed: true` makes a NURBS curve periodic);
- `ops::sweep(op, sections, spine)`: the kernel's sweep of sections along a 3D spine (chain `transition`, `mode`, `scale`
  stations `[u, factor]` with `u` from 0 to 1, `twistDeg` with `.set`);
- `ops::fillet_g2`, `ops::fillet_conic` (`rho` 0.05 to 0.95) and `ops::fillet_variable` (`[u, radius]` stations);
- `ops::loft_apex` (a point section, first or last) and `ops::loft` (chain `guides`, `startCondition`, `endCondition`,
  `closed`, `smoothing`, `maxDegree` 2 to 10);
- open sheets: `ops::sheet_extrude_spec`, `sheet_revolve_spec`, `sheet_loft_spec`, `sheet_planar_spec`, then `ops::sheet`,
  `ops::trim_split` or `ops::replace_face` with a spec; `ops::sew`, `ops::thicken`, `ops::split_face`;
- `ops::surface_boundary`, `ops::patch` and `ops::blend_surface`.

A host before 7.2.0 does not build these steps: a plugin that uses one records 1.18, and an older host refuses it in one
sentence instead of failing at the step. The server refuses what does not fit before the kernel sees it (weights or
knots that do not match the poles, a degree the poles cannot carry, a station outside 0 to 1, rho without a conic). The
corpus plugin is `mcp/fixtures/plugins/api-1.18-organic-surfaces.rs`.
