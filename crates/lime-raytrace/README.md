# Lime Slice raytracer

The renderer runs on the CPU with Rust and Rayon by default on a fresh checkout. **Auto** uses CUDA when available and falls back to CPU. **CPU** skips the GPU upload. **GPU** reports an error if CUDA cannot render the scene.

The two modes are independent Lime Slice implementations inspired by Blender. The Cycles-style mode traces multiple light bounces. The EEVEE-style preview uses direct lighting, ambient occlusion and single-bounce reflections. Neither requires Blender.

## Run locally

The Tauri desktop app runs the renderer in process. Open **Raytrace** in the toolbar or **Live RT** in Pose.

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

Start the desktop app or helper from that shell. The loader reads the absolute DLL path once per process. If the variable is unset, it looks for `lime_raytrace_cuda.dll` beside the executable. Use only a trusted build from the matching source revision.

Check the device shown after rendering. For the browser helper, `Invoke-RestMethod http://127.0.0.1:43118/info` also reports whether it detected CUDA. Stop the process before rebuilding its DLL.
