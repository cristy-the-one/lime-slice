# Lime Slice raytracer

The renderer runs on the CPU with Rust and Rayon by default on a fresh checkout. **Auto** uses CUDA when available and falls back to CPU. **CPU** skips the GPU upload. **GPU** reports an error if CUDA cannot render the scene.

The two modes are independent Lime Slice implementations inspired by Blender. The Cycles-style mode traces multiple light bounces. The EEVEE-style preview uses direct lighting, ambient occlusion and single-bounce reflections. Neither requires Blender.

## Run locally

The Tauri desktop app runs the renderer in process. Open **Raytrace** in the toolbar or **Live RT** in Pose.

### Light and render a scene

1. In Pose, select a lamp, set its colour and turn up **Glow**. Start around 3.5. Zero turns it off and 10,000 is the maximum: a bulb of 1 cm needs thousands to light a room. A part made of `"nothing"` stays out of raytraced views until it glows, even if marked as glass. Glowing helpers render as luminous surfaces. Direct shadow rays treat glass as opaque.
2. Give parts a **Material** in Pose. Metals mirror, glass refracts, and wood, stone and print lines have a pattern that turns with the part. **Clay** in Raytrace shows every part in one grey, for the shapes alone.
3. Open **Raytrace** and choose **Day**, **Evening**, **Night** or **Only lamps**, which leaves out the studio lights and the sky. **Backdrop** changes the visible sky colour independently of the light on the model. The gradient uses stable dither to soften bands.
4. **Preview** checks the framing with one EEVEE sample at up to 640 × 480. Studio runs this preview automatically when CUDA is available and Live RT is off, unless you chose CPU. Use **Render** for the selected size and sample count, including square 1080 or 2048 and 4K. You can still save the last full PNG after trying another preview.
5. **Denoise** takes out bright specks and grain and keeps edges, engraving and shadows. It runs after a still or a refined Live RT frame on either device. Move the slider from 0 (off) through 50 (normal) to 100 (strongest). Less than 50 leaves some grain; more also smooths faint detail that could be grain. Toggle it to compare with the original. Studio keeps the last full picture, so you can adjust it without tracing again. It requires no additional runtime.

For MCP, use `model_place` with `glow` or recipe API 1.33 with `s.glow(&lamp, 3.5)`. Add the following option to `render_view` or `pose_animate`. Omit it for raster output. These tools render square images with `longEdge` from 64 to 1024. Set `denoise` to an integer from 0 to 100. The booleans `true` and `false` select 50 and 0. For a film, also supply `out` with `gif`, `apng` or `frames`. You can cancel a running job with `slice_cancel`.

```json
{
  "raytrace": {
    "engine": "cycles",
    "device": "auto",
    "lighting": "night",
    "samples": 64,
    "denoise": 35
  }
}
```

### Live RT

A moving camera is followed at once by a coarse frame, whose size follows what the card or processor manages. At rest samples add up, and the picture is shown at 1, 2, 4, 8 of them and so on (`src/live.rs`, `src/app/raytrace-frames.ts`). Indirect light is held to 10 and glossy surfaces are blurred once light has scattered, as in Blender's viewport, so the first samples have no fireflies. Stills do neither.

A part that is dragged, turned or played is followed in the same way, under Pose's handles. Each change sends the scene again under the same name, which costs the parts' poses and looks (`upload_scene_json`); the picture so far goes on with it. Colours, materials and lamps change like that too.

**OptiX AI (RTX)**, in the bar of Live RT, is NVIDIA's denoiser, which the graphics driver brings (`cuda/live_optix.cuh`). It makes a whole picture of one sample a pixel. While the camera moves only one pixel in four is traced: it doubles each side and steadies the frames by where each point was before, on a part that moved too: the card keeps where the parts stood in the last frame. It is off until chosen, and shut where there is no RTX card. Without it a moving camera is followed in EEVEE, and Lime's own filter cleans the samples at rest.

### Shapes and where they stand

A shape's triangles and the tree over them are in its own millimetres (`src/tree.rs`). A small tree on top holds the placed parts, each with its pose, and a ray is carried into a part's millimetres when it enters the part's box. So a part that moves costs its pose, and lamps, patterns and normals go with it. Distances along the ray are kept in the scene's millimetres, so the nearest hit is the same in both trees.

A part of a request may carry `pose`, three rows of four from its mesh to the scene. Stretched and mirrored poses work; one that leaves a part flat is refused. Without a pose the mesh stands where it was drawn.

Studio, Live RT and MCP send each shape once (`askWithShapes` in `src/raytrace-part.ts`, `src/shapes.rs`). A part goes over as the name of its shape and its pose. MCP names a shape by a hash of its mesh, the window by the array that holds it. Where the renderer does not hold a shape, it draws nothing and replies with `missing`; the same request then comes again with those meshes, as 32-bit floats beside the JSON (`with_shapes`). So nobody has to keep count of what the other side holds, also after the renderer was stopped. A shape is forgotten after 16 pictures without it, and in the window with the last picture that shows it. While `more` says that another picture follows, the shapes also stay on the card.

### Exact normals

A shape made in Model, or read from a STEP file, comes with its solid. The kernel meshes it once more to the same tolerance (`meshStep`), and says which way the surface faces at every corner (`src/exact.rs`). So a curve is round however it was cut into triangles, and an edge is an edge at any angle: cut glass keeps its ridges without `smooth: false`. A corner that the kernel's mesh does not have keeps the normal below, and so do an STL, a 3MF and a spring at its length.

The normals stay with the shape, so only the first picture waits for them. New solids come in groups of 24, the largest first, and are meshed side by side. What is still missing after a group is the progress that is shown ("Reading surfaces 48/146"). With `smooth: false` no solid is sent, and every triangle is flat.

Without a solid, faces that meet at less than 38° are smoothed into each other. The faces round a corner are weighed by their angle there, so that slivers do not bend the normal. Glass looked wavy from that.

### Glass and edges

- A lamp shines through clear glass (more than 85 % clear): its shadow ray passes, tinted by every surface. A path that then finds the same lamp straight through the glass does not count it again.
- The part of a glass that is not clear asks the lamps like any other surface. Left to chance, each lamp it found was a white speck.
- A sample falls in a Blackman-Harris window 1.5 pixels wide, as in Cycles. Edges are soft, not stepped.

`trace_cpu_cycles` in `src/lib.rs` and `trace_cycles` in `cuda/raytrace_cuda.cu` say the same things, and so do `World::walk` in `src/tree.rs` and `walk` there. Change both.

### How Denoise works

Both renderers measure how much the samples of a pixel differ: that is its grain. The filter (`src/denoise.rs`, one for both devices) averages neighbours in linear light, but only on the same part, in the same direction and on the same plane, and no further than the grain explains. It looks through clear glass and keeps the bed's grid. A material's pattern is set aside first and put back after, so wood keeps its grain. A pixel on an outline is put together again from the surfaces it covers. At 50, whatever differs by more than the grain can explain is brought back. With fewer than four samples the grain is guessed from the neighbours.

A pixel whose samples all missed the lamps measures no grain at all, and would stay as a black dot. So one that is much darker than those round it on the same surface borrows their grain. Only a dark one: on a screw head or an engraving neighbours differ too, and that is detail. On the rim of a glass every pixel shows another place, so there is nothing like it to average with. It moves towards the middle of the eight round it, no further than the grain still in it explains.

It takes about 0.2 s per million pixels on a 24-thread CPU, and works in bands to keep a 4K picture's memory small.

### Patterns

A material with a pattern is a short list of steps, nine numbers each, made from its nodes by `src/material-nodes.ts`. `src/pattern.rs`, `cuda/raytrace_cuda.cu` and Pose's shader (`src/material-glsl.ts`) run the same list. Change a step in all of them. `src/pattern-samples.json`, written by `src/material-nodes.test.ts`, holds Rust to the app's answers.

### Browser development

For browser development, run the helper from the repository root in one terminal.

```powershell
cargo run --release --locked -p lime-raytrace --bin lime-raytrace-server
```

In another terminal, run `npm run dev`. Vite proxies `/api/raytrace` to the helper at `http://127.0.0.1:43118`. To use port 43119 instead, set `LIME_RAYTRACE_ADDR=127.0.0.1:43119` for the helper and `LIME_RAYTRACE_URL=http://127.0.0.1:43119` for Vite before starting them.

## Optional CUDA on Windows

The Windows release workflow builds `lime_raytrace_cuda.dll` with a pinned CUDA toolchain and `-arch=all-major`. The NSIS installer puts it beside the app and the workflow checks the packaged file against the build. With a compatible NVIDIA GPU and driver, **Auto** can use it without installing the CUDA Toolkit. If the CUDA build fails, the release summary flags a CPU-only installer. Other platforms use the CPU.

The **Raytracer CUDA** check runs the same build with MSVC 14.44 on Windows and loads the DLL to verify its exports. A release dry run also requires a working CUDA build. For a CUDA-enabled release, look for the installer’s DLL checksum in the Windows job summary. Before publishing, test **Auto** on an NVIDIA machine with `LIME_RAYTRACE_CUDA_DLL` unset and confirm a finished render reports **CUDA GPU**.

### Build from source

Use an NVIDIA GPU with a compatible driver, the CUDA Toolkit with `nvcc.exe` on PATH, and Visual Studio C++ x64 build tools with a Windows SDK. The script builds for the local GPU with a statically linked CUDA runtime. Run these commands from the repository root in PowerShell.

```powershell
.\crates\lime-raytrace\build-cuda.ps1
$env:LIME_RAYTRACE_CUDA_DLL = (Resolve-Path .\target\raytrace-cuda\lime_raytrace_cuda.dll).Path
```

For OptiX, check out NVIDIA's headers (`git clone --depth 1 -b v9.1.0 https://github.com/NVIDIA/optix-dev`, under NVIDIA's own licence; they are not part of this repository) and pass `-OptixInclude <folder>\include`, or set `OPTIX_INCLUDE`. Without them the library builds as before and Live RT offers Lime's filter alone.

Rebuild the DLL with the app: an older one lacks the entry points this version asks for and leaves Auto on CPU.

Start the desktop app or helper from that shell. The loader reads the absolute DLL path once per process. If the variable is unset, it looks for `lime_raytrace_cuda.dll` beside the executable. Use only a trusted build from the matching source revision.

Check the device shown after rendering. For the browser helper, `Invoke-RestMethod http://127.0.0.1:43118/info` also reports whether it detected CUDA. Stop the process before rebuilding its DLL.
