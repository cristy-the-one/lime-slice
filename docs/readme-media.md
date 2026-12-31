# Making the README's pictures and clips

The pictures and clips in `README.md` are made by `tools/readme-media`, so they can be made again when the window changes. The same scripts make a few clips for other documents; the table says which. Every picture shows only parts that ship in the repository (`samples/`) or that the scripts model themselves.

| File | Made by | What it shows |
| --- | --- | --- |
| `preview-3d.png`, `prepare.png`, `clip-slice.gif`, `layer-estimate.png`, `settings-search.png` | `slice.media.ts` | `samples/overhang_ledge.stl` on the Lime 220, PLA, speed strategy, supports turned on from the issues pill |
| `belt-preview.png`, `clip-belt.gif` | `belt.media.ts` | the same sample on the Ideaformer IR3 V2 belt, supports on |
| `clip-model.gif`, `model-history.png` | `model.media.ts` | a sketch extruded, a hole cut through it, the first step edited from History |
| `model-text.png` | `model.media.ts` | a cylinder with text wrapped round it, built by `mcp-media.ts` |
| `model-split.png` | `model.media.ts` | Split to print on a 320 mm bar |
| `clip-support-paint.gif` | `slice.media.ts` | Block, Enforce, local Erase and Undo on the Overhang sample |
| `kicad-right.png`, `kicad-turned.png` | `e2e/kicad-check.spec.ts` | Four-lead switch checked against its footprint in two orientations |
| `pose-selection.png`, `clip-gear-train.gif` | `pose.media.ts` | three gears built by `mcp-media.ts`, coupled in Pose and turned |
| `pose-materials.png`, `material-designer.png` | `pose.media.ts` | ten parts of ten materials built by `mcp-media.ts`, the Material card open on one, then the designer on it |
| `pose-move.png` | `pose.media.ts` | the same scene with Move on the walnut block, the pointer on its X-Y square |
| `clip-escapement.gif` | `mcp-media.ts` | a Graham escapement run by `motion_run` and drawn by the MCP server |
| `clip-valve-spring.gif` | `mcp-media.ts` (`LIME_MEDIA_ONLY=valve-spring`, needs `LIME_LUST`) | a valve spring seated between a block and a retainer on a sliding valve, keyed 8 mm open and shut by `pose_animate`, the spring drawn at each frame's length; shown in `docs/plan-spring.md` and in the README |
| `stress-cantilever.png` | `stress.media.ts` | the Stress worked example, with the engine's recorded reply (`e2e/fixtures/sim-cantilever.json`) |
| `ribs-buckling.png` | `ribs.media.ts` | a 160 × 100 × 20 mm box, shelled to a 1 mm wall with the top open, then Auto ribs on the inner floor at Resist buckling (the default 3×). The force, 750 N along the 160 mm side, goes through the 100 mm × 1 mm section (7.5 MPa). The card shows "Buckles at 3.2× the load (was 1.3×).", the ideal-load warning, "Loose ends are not extended or closed, and ribs stay at full height.", "2 rib ends stop short of a wall or another rib", and "A thicker wall and an even grid are compared only on a Stiffer plan." |
| `model-parts.png` | `parts.media.ts` | the Part card with its kind select open on Fasteners, Fittings, Brackets, Pulleys, Springs and Bearings, and three parts the script built: a Nut M6, a GT2 pulley of 20 teeth and an L-bracket 40 × 30 × 3, M4 |
| `prepare-phone.png`, `preview-phone.png`, `model-phone.png` | `phone.media.ts` | the compact layout at 390 × 844 |

The other files in `docs/screenshots` belong to other documents (`docs/step-modeler.md`, the tutorials and the reviews).

## What it needs

- A built window: `npm run build`. The specs serve `dist/` with `vite preview`, so a run before the build shows the old code.
- A release engine with the Open CASCADE bridge, for Model and for real slices:

  ```bash
  LIME_OCCT_BRIDGE=/path/to/lime_model_occt.dll target/release/lime-slice serve --port 43218
  ```

  On Windows the Open CASCADE libraries must sit in the same folder as the bridge; on `PATH` they are not found.

  `LIME_MEDIA_API` points the window at another engine (default `http://127.0.0.1:43218`).
- For `mcp-media.ts`: the MCP engine library (`LIME_MCP_ENGINE`, for example `target/release/lime_mcp_engine.dll`) and `LIME_OCCT_BRIDGE`. It uses a fresh workspace and an empty plugin library of its own.
- `ffmpeg` and ImageMagick's `magick` on `PATH` (or `FFMPEG` and `MAGICK`): ffmpeg encodes the GIFs, ImageMagick compresses the PNGs to 256 colours.

## Run

From the repository root, the MCP part first, since the Pose and lettering pictures open the projects it writes to `artifacts/readme-media/`:

```bash
node --experimental-strip-types --no-warnings tools/readme-media/mcp-media.ts
npx playwright test -c tools/readme-media/playwright.config.ts
```

One spec at a time: `npx playwright test -c tools/readme-media/playwright.config.ts slice.media`. `LIME_PW_PORT` moves the preview server, and `LIME_MEDIA_OUT` writes into another folder, to compare before replacing. Headless Chromium only, one worker. Auto-slice runs in Preview only, so the specs that turn supports on open Preview first, wait for the slice, then press "Turn on supports" in the issues pill (`turnOnSupports` in `media.ts`).

The files go straight into `docs/screenshots` (a Playwright run empties `test-results/`). Open every picture and look at a few frames of every clip before committing: no empty view, no half-loaded panel, no error toast. Keep each clip under about 1.5 MB.

## How the clips are made

A clip is a series of screenshots taken step by step, each shown for a number of frame times, then encoded by ffmpeg with one palette for the clip (`Clip` in `media.ts`). Taking the pictures step by step rather than in real time keeps a clip the same on a slow machine. The escapement clip is the GIF `motion_run` writes itself, cropped and re-encoded with fewer colours.

For the KiCad comparison, run `npx playwright test e2e/kicad-check.spec.ts` and copy `kicad-right.png` and `kicad-turned.png` from `test-results/kicad-check/` to `docs/screenshots/`.
