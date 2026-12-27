# Optional Windows backend. Keep the DLL, import library and linker files together.
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\..\target\raytrace-cuda'),
    [ValidateSet('native', 'all-major')][string]$Architecture = 'native'
)

$ErrorActionPreference = 'Stop'
$nvcc = Get-Command nvcc.exe -ErrorAction SilentlyContinue
if (!$nvcc) { throw 'Install the CUDA Toolkit and add its bin directory to PATH.' }

$compiler = (Get-Command cl.exe -ErrorAction SilentlyContinue).Source
if (!$compiler) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere) {
        $compiler = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
            -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\cl.exe' | Sort-Object -Descending | Select-Object -First 1
    }
}
if (!$compiler) { throw 'Run this script in an x64 Visual Studio Developer PowerShell with C++ build tools.' }

$source = Join-Path $PSScriptRoot 'cuda\raytrace_cuda.cu'
$dir = New-Item -ItemType Directory -Force -Path $OutputDirectory
Push-Location -LiteralPath $dir.FullName
try {
    & $nvcc.Source --compiler-bindir (Split-Path -Parent $compiler) --shared --cudart static `
        -O3 "-arch=$Architecture" $source -o lime_raytrace_cuda.dll
    if ($LASTEXITCODE -ne 0) { throw "nvcc failed with exit code $LASTEXITCODE." }
    Write-Output (Join-Path $dir.FullName 'lime_raytrace_cuda.dll')
} finally {
    Pop-Location
}
