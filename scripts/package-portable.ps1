param(
    [Parameter(Mandatory = $true)][string]$PythonDirectory,
    [string]$ModelsDirectory = (Join-Path $env:APPDATA 'Lab Manager/vision/models'),
    [string]$FfmpegExecutable = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
)

$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$pythonSource = (Resolve-Path -LiteralPath $PythonDirectory).Path
$ffmpegSource = (Get-Item -LiteralPath $FfmpegExecutable).Directory
$modelFiles = @('yolox_nano.onnx', 'face_detection_yunet_2023mar.onnx', 'face_recognition_sface_2021dec.onnx')
foreach ($file in $modelFiles) {
    if (!(Test-Path -LiteralPath (Join-Path $ModelsDirectory $file) -PathType Leaf)) {
        throw "Missing vision model: $file"
    }
}
& (Join-Path $pythonSource 'python.exe') -I -c 'import cv2, onnxruntime, numpy'
if ($LASTEXITCODE -ne 0) { throw 'The standalone Python runtime is missing vision dependencies.' }

$version = (Get-Content -Raw -LiteralPath (Join-Path $project 'package.json') | ConvertFrom-Json).version
$output = Join-Path $project "dist/portable-$version"
$archive = Join-Path $project "dist/Lab-Manager-Portable-$version-x64.zip"
if (Test-Path -LiteralPath $archive) { throw "Archive already exists: $archive" }
if (Test-Path -LiteralPath $output) { throw "Use a clean packaging directory: $output" }

Push-Location -LiteralPath $project
try {
    & npm.cmd exec -- electron-builder --win --x64 --dir --publish never "--config.directories.output=$output"
    if ($LASTEXITCODE -ne 0) { throw 'Portable Electron build failed.' }
} finally {
    Pop-Location
}

$application = Join-Path $output 'win-unpacked'
$resources = Join-Path $application 'resources'
$portablePython = Join-Path $resources 'python'
$portableFfmpeg = Join-Path $resources 'ffmpeg'
$portableModels = Join-Path $resources 'vision/models'
New-Item -ItemType Directory -Path $portablePython,$portableFfmpeg,$portableModels -Force | Out-Null

$pythonFiles = @('DLLs', 'Lib', 'LICENSE.txt', 'python.exe', 'python3.dll')
Get-ChildItem -LiteralPath $pythonSource | Where-Object {
    $_.Name -in $pythonFiles -or $_.Name -match '^(python3\d+|vcruntime140(?:_1)?)\.dll$'
} | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $portablePython -Recurse
}
$runtimeDlls = @('concrt140.dll', 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcomp140.dll')
foreach ($file in $runtimeDlls) {
    $dll = Join-Path ([Environment]::SystemDirectory) $file
    if (Test-Path -LiteralPath $dll) { Copy-Item -LiteralPath $dll -Destination $portablePython }
}

Copy-Item -LiteralPath $FfmpegExecutable -Destination (Join-Path $portableFfmpeg 'ffmpeg.exe')
Get-ChildItem -LiteralPath $ffmpegSource.FullName -Filter '*.dll' -File | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $portableFfmpeg
}
$ffmpegLicense = Join-Path $ffmpegSource.Parent.FullName 'LICENSE.txt'
if (Test-Path -LiteralPath $ffmpegLicense) { Copy-Item -LiteralPath $ffmpegLicense -Destination $portableFfmpeg }
& $FfmpegExecutable -version | Set-Content -Encoding utf8 -LiteralPath (Join-Path $portableFfmpeg 'version.txt')
foreach ($file in $modelFiles) {
    Copy-Item -LiteralPath (Join-Path $ModelsDirectory $file) -Destination $portableModels
}

Set-Content -Encoding ascii -LiteralPath (Join-Path $resources 'portable.flag') -Value 'portable'
Copy-Item -LiteralPath (Join-Path $project 'resources/PORTABLE-README.txt') -Destination $application
foreach ($name in @('Data', 'Data-Win7')) {
    if (Test-Path -LiteralPath (Join-Path $application $name)) { throw 'Runtime data must not be included in a portable package.' }
}
$stagedArchive = Join-Path $project "dist/Lab-Manager-Portable-$version-x64.partial.zip"
& tar.exe -a -cf $stagedArchive -C $application .
if ($LASTEXITCODE -ne 0) { throw 'Creating the portable ZIP failed.' }
Move-Item -LiteralPath $stagedArchive -Destination $archive
Get-Item -LiteralPath $archive
