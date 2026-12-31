# Plan: materials you can see, a material designer, and what a lamp sees

Status: approved by the owner on 2026-12-30, with everything in one version, 10.4.0 (D1). D2 to D5 as recommended. Built on `claude/materials-10-4`. Written against `main` at `742fb6fb` (10.3.0).

The owner, on 2026-12-30: the material is chosen "in "prepare" … that is so not the place for it … we exit pose, the only place where the material has any real influence, visually". And: "can you add more materials? and maybe add some "node based material designer"? for the next upgrade for the app. if shadow is short/simple, put both in the same version."

| | Step | What it gives the owner | Size |
|---|---|---|---|
| M1 | Material moves to Pose, and Pose shows it | Choose steel and see steel, without leaving the stage | small |
| M2 | More plain materials | About 25 more to pick from, each with its look and its weight | small |
| M3 | What a lamp sees | The outline a lamp at a place throws of a part, and its size | small |
| M4 | Patterns: wood, stone, brushed metal, print lines | Materials that are more than one colour, in both renderers | large |
| M5 | The material designer | Build your own from nodes, with a live preview | large, needs M4 |

## 1. What is there today

- `src/part-material.ts` has seven materials and `nothing`. A material sets the **weight** (balance, motion, build steps) and, when raytraced, the **look** (`material_preset` in `crates/lime-raytrace/src/lib.rs`).
- It is chosen from a button on the part's row in Prepare (`src/app/part-material-menu.ts`). Colour, Glass and Glow are in Pose.
- **Pose does not show it.** Every part is drawn with the same roughness and metalness (`solid` in `src/pose-view.ts`), so steel, wood and plastic look alike. Only Raytrace and Live RT tell them apart. The glb export writes the same two numbers for every part.
- A renderer's material is one colour and six numbers. The only pattern is the bed's grid, written into `surface_albedo`.
- The Raytrace dialog has a Material of its own, which overrides every part's.

## 2. The six questions

1. **Stage:** Pose. It owns how the assembly looks, and it also shows the weight and the balance. Prepare only lays out the print, which never reads the material.
2. **Home:** Pose's look fields, with Colour, Glass and Glow. The designer opens from there.
3. **Command:** `part-material` moves to the Pose group (label "Material"). `material-designer`, label "Material designer…", is new.
4. **When it cannot run:** with no part selected it is shown disabled, with "Select a part." as its tip.
5. **Word:** "Material" everywhere, as in `object_place {material}` and `s.material`.
6. **Undo:** Ctrl+Z in Pose, one step per choice.

## 3. M1: the material moves to Pose, and Pose shows it

- **Material** becomes the first of the look fields: a button with a swatch and the name, which opens the same card as today (names, densities, "Other, g/cm³"). The button leaves Prepare's list; Don't print stays there.
- Pose selects one part at a time, so the card stays open while you click from part to part.
- Pose draws each part with its material's roughness, metalness and base colour. Metals need something to reflect, so the scene gets a small built-in room for reflections (three.js has one; no picture file).
- A part's own colour still wins over the material's, as in the renderers today.
- **Glass** stays a switch only for files that have it; choosing the material "glass" does the same and is the one way offered (D2).
- The glb export writes the real numbers.

**Proof:** a steel, a wood and a plastic ball in Pose, side by side with Raytrace; the frame time of the 217-part clock, before and after; old files open unchanged.

## 4. M2: more plain materials

One table (`src/looks.ts`), read by the app, the server and recipes, which hand the renderers its numbers, instead of a list in TypeScript and a second one in Rust. Each row: name, density, colour, roughness, metalness, clear coat, transmission, index of refraction.

- **Metals:** copper, bronze, gold, silver, chrome, titanium, cast iron, black anodised aluminium.
- **Plastics:** glossy, matte, silk, clear PETG, carbon-fibre filled, acrylic, nylon, foam.
- **Glass and stone:** frosted glass, tinted glass, ceramic, porcelain, concrete.
- **Soft and natural:** leather, felt, paper, cork, wax.

Searchable, in groups, each with a small ball rendered from its numbers. As built, `material` stays the weight and a new field, `look`, names what it looks like. So an older app still reads copper's weight (D3).

## 5. M3: what a lamp sees

Short and simple, so it goes in the same version. Today the modelling session had to write its own script for it.

- **MCP:** `model_check {object, shadow: {from: [x, y, z] | "<lamp>", onto: {point, normal}}}`. The answer: the outline on that plane as loops, its size and area, whether light passes through, and a picture. With `drawing: loops` it also says how much of the drawing is covered, and how much spills over it.
- **Pose:** select a glowing part, then **Look from this lamp** moves the camera there. What you see is what it lights.
- Built from the part's triangles, projected and joined with the polygon code the slicer already has (`poly.rs`). No light bounces and no soft edge: it says where the shadow falls, not how dark it is.

**Proof:** a ball and a box against sums done by hand; the owner's stone with its three lamps against `design/proof.py`.

## 6. M4: patterns

A material can be a small **program**: a list of simple steps that turns a place on the part into colour, roughness and the rest. Three runners, one meaning: Rust, CUDA, and a shader written from it for Pose.

- **Steps:** position in the part, noise, rings, grain, bricks and checks, stripes along an axis, colour ramp, mix, add, multiply, clamp, bump.
- **Built in:** oak, walnut, beech, plywood, marble, granite, terracotta, brushed steel, and **print lines**, so a render looks like the print. As built they are 0.2 mm apart along the part's Z, and do not read the slice's layer height; the designer changes the spacing.
- The pattern sits in the part, so it turns with it and a cut shows the grain inside.
- **Denoise has to learn it.** The new filter knows parts and planes, and would take fine grain in wood for noise. It must filter the light and put the pattern back afterwards. Without this, M4 would undo 10.3.0.
- A material without a program costs nothing extra.

**Proof:** the same picture from Rust and CUDA within a level; Pose against Raytrace by eye; the time of a picture with ten patterned parts; wood with and without Denoise.

## 7. M5: the material designer

A window over Pose: nodes on the left, the part or a ball on the right, redrawn as you drag.

- **Nodes** are M4's steps, one output node called **Surface**, and lines between them. Colour, number and place have their own plug colours, and only fitting plugs join.
- Starts from any built-in material, never from an empty page.
- Every number can be dragged. Ctrl+Z works inside the designer.
- **Kept** in the project under a name, on each part that is made of it, and in the app's own list with **Keep for every project**. A part holds its own copy, so taking one off the list changes no part.
- **MCP and recipes** get the same thing: `object_place {material: {name, density, graph}}` and `s.material(&part, …)`, by its name once a part is made of it. As built, that needs no tool of its own and no new recipe API level.
- Written here, on plain HTML and SVG: no new library.

**Hints, added after 10.4.0.** The owner could make simple materials with it and nothing more. So the graph helps where you are: point at a plug and small balls show your own material with each node that fits there, one click away; **Effects** lays a finished look (rust, veins, bricks, cracks) over what is there and names the nodes it used; **Hints** switches it off, and stays off. New nodes: **Move**, **Distance**, **Angle** and **Repeat**. Cells can give the way to their edge, and a colour ramp holds sixteen stops and can change hard.

**Proof:** build walnut from nothing in the designer and get the built-in one; save, open and export; a browser spec for adding, joining, dragging and undo.

## 8. Decisions

- **D1. One version or two.** Decided: one. The owner chose "all in one version". Recommended had been two, M1 to M3 first.
- **D2. Glass.** *Recommended:* the material "glass" replaces the Glass switch. Files with the switch keep working. The other way is to keep both, with two ways to say one thing.
- **D3. New names in older apps.** *Recommended:* write the density beside the name, so the weight survives. The look is lost there either way.
- **D4. The Raytrace dialog's own Material.** *Recommended:* remove it once Pose shows materials. It overrides everything and is easy to forget. A clay look for all parts could stay as a tick box.
- **D5. Print lines.** *Recommended:* yes, as a material on any filament part, off by default.

## 9. Left out

Pictures as textures (they need unwrapping), light scattering inside wax or skin, and materials that change over an animation. Each can come later without undoing anything here.
