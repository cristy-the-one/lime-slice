# Windows release runners have no GPU. Build for multiple architectures with
# a private compiler, without installing a driver or changing the machine.
param([Parameter(Mandatory)][string]$ToolchainDirectory)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# CUDA 13.3's cudafe++ crashed on the default VS 2026 runner. Use the same
# v143 compiler AND headers as the tested VS 2022 build, just for this step.
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Visual Studio C++ build tools are missing' }
Import-Module (Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=amd64 -host_arch=amd64 -vcvars_ver=14.44'
$cl = (Get-Command cl.exe).Source
Write-Host "CUDA host compiler: $cl"
if ($cl -notmatch '[\\/]MSVC[\\/]14\.44\.\d+[\\/]bin[\\/]Hostx64[\\/]x64[\\/]cl\.exe$') {
    throw "Expected the MSVC 14.44 x64 toolset, found $cl"
}

$root = New-Item -ItemType Directory -Path $ToolchainDirectory

# https://developer.download.nvidia.com/compute/cuda/redist/redistrib_13.3.0.json
$packages = @(
    @('cuda_nvcc',   '13.3.33',    '8fed1ab69ed4e637ad76baff572579630674df9ff02570777800782ee5bdfbc5'),
    @('cuda_crt',    '13.3.33',    '752c528281a06a0ddf89237d760ffd6acde1b9cd59efc35803c2591127ef55f0'),
    @('cuda_cudart', '13.3.29',    '1feb7dd266813ffe8dbc24e115183a5ac35a4795c8d34aca0df85ab616b64d9c'),
    @('libnvvm',     '13.3.33',    'e8e48fcceb3ffeb3e421f29fc40252580c6dfd2a841bea3490782233048a5f00'),
    @('cccl',        '13.3.3.3.1', '607dcfca31da168171fbdae5b7096ade646c4c2b1e0ff2899077dde0ccbdd6fb')
)
foreach ($package in $packages) {
    $name, $version, $sha256 = $package
    $archive = "$name-windows-x86_64-$version-archive.zip"
    $zip = Join-Path $root.FullName $archive
    Write-Host "Fetching $archive"
    Invoke-WebRequest "https://developer.download.nvidia.com/compute/cuda/redist/$name/windows-x86_64/$archive" -OutFile $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) { throw "Checksum mismatch for $archive" }
    # Windows ships bsdtar, which can read ZIP files even if Git's tar comes first on PATH.
    & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $root.FullName --strip-components=1
    if ($LASTEXITCODE -ne 0) { throw "Failed to extract $archive" }
}

$env:CUDA_PATH = $root.FullName
$env:PATH = "$env:CUDA_PATH\bin;$env:PATH"
$out = Join-Path $PSScriptRoot '..\..\target\raytrace-cuda'
# NVIDIA's OptiX headers, for the denoiser Live RT offers on RTX cards. The denoiser itself comes with the graphics
# driver; the headers are NVIDIA's, under its OptiX licence, and only this build reads them.
$optix = Join-Path $root.FullName 'optix'
git init -q $optix
git -C $optix fetch -q --depth 1 https://github.com/NVIDIA/optix-dev f1f6dd803f3159992d248178f6e09421c6eb8b6d
git -C $optix checkout -q FETCH_HEAD
if ($LASTEXITCODE -ne 0) { throw 'Failed to fetch the OptiX headers' }
& "$PSScriptRoot\..\..\crates\lime-raytrace\build-cuda.ps1" -OutputDirectory $out -Architecture all-major -OptixInclude "$optix\include"

# Check the same entry points as the runtime loader without requiring a GPU.
$dll = (Resolve-Path -LiteralPath "$out\lime_raytrace_cuda.dll").Path
$module = [System.Runtime.InteropServices.NativeLibrary]::Load($dll)
try {
    foreach ($symbol in 'lime_cuda_available', 'lime_cuda_shape_create', 'lime_cuda_shape_destroy', 'lime_cuda_scene_create_v5', 'lime_cuda_scene_render_v3', 'lime_cuda_scene_linear_v2', 'lime_cuda_optix', 'lime_cuda_scene_live', 'lime_cuda_scene_destroy') {
        [void][System.Runtime.InteropServices.NativeLibrary]::GetExport($module, $symbol)
    }
} finally {
    [System.Runtime.InteropServices.NativeLibrary]::Free($module)
}
