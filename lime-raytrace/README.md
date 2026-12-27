# lime-raytrace

A Blender **Cycles** & **EEVEE**-inspired raytrace renderer for **lime-slice**, written in **Blood** (`blood 0.0.25+`).

## Features

- **Two render engines**
  - **`cycles`** — Monte Carlo physically based multi-bounce path tracer with Next Event Estimation (soft area lights), GGX microfacet specular, clearcoat, dielectric glass transmission/refraction, Russian roulette, firefly clamping, and ACES Filmic tone mapping.
  - **`eevee`** — Fast direct PBR preview engine with multi-ray hemisphere ambient occlusion, soft shadows, and single-bounce metallic/clearcoat/glass reflections & refractions.
- **Native `lime-slice` material presets** (matching `src/part-material.ts`): `filament`, `steel`, `stainless`, `brass`, `aluminium`, `glass`, `wood`, `rubber`, `nothing`, plus custom `--color #RRGGBB` overrides.
- **Geometry & scene loaders**
  - Binary & ASCII `.stl` (works directly on `samples/*.stl`)
  - Wavefront `.obj` (vertices, normals, quads/polygons)
  - Multi-part `.json` scene manifests (per-part transforms, materials, colors, studio/print-bed floor, custom or preset cameras)
- **Fast acceleration & parallelism**
  - Binned-SAH BVH with iterative zero-allocation stack traversal
  - Multi-core scanline rendering via Blood's `std.tasks.PoolTasks` (`par_for_chunks_mut`)
- **Zero-dependency PNG output** using Blood `std.compress.deflate.deflate_zlib` + `std.hash.crc32`.

## Quick start

```powershell
cd lime-raytrace
blood test
blood build --release

# Fast EEVEE preview of a lime-slice sample STL
.\target\lime_raytrace.exe ..\samples\dragon_2_5.stl -o dragon-eevee.png --engine eevee --material filament --floor bed

# Full Cycles path-traced studio render
.\target\lime_raytrace.exe ..\samples\lime_hull.stl -o hull-cycles.png --engine cycles --samples 48 --material brass --floor studio
```

## Multi-part JSON scene example

```json
{
  "camera": "iso",
  "fov": 34,
  "floor": "bed",
  "env_strength": 0.78,
  "parts": [
    { "path": "../samples/dragon_2_5.stl", "material": "brass", "position": [-28, 0, 0] },
    { "path": "../samples/calibration_cube_20mm.stl", "material": "glass", "position": [22, -6, 0] },
    { "path": "../samples/arc_post.stl", "material": "filament", "color": "#52c45a", "position": [0, 26, 0] }
  ]
}
```
