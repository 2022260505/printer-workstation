param([switch]$UseExistingBuild)

$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$version = (Get-Content -Raw -LiteralPath (Join-Path $project 'package.json') | ConvertFrom-Json).version
$application = Join-Path $project 'dist/release-demo/win-unpacked'
$archive = Join-Path $project "dist/release-demo/Lab-Manager-Demo-$version-x64.zip"

if (!$UseExistingBuild) {
    Push-Location -LiteralPath $project
    try {
        & npm.cmd run dist:demo
        if ($LASTEXITCODE -ne 0) { throw 'Demo build failed.' }
    } finally { Pop-Location }
}

if (!(Test-Path -LiteralPath (Join-Path $application 'Lab Manager Demo.exe') -PathType Leaf)) {
    throw 'The demo executable is missing.'
}
$privatePattern = '(?i)^(Data(?:-Win7)?|Cache|Network|Local Storage|Session Storage|Cookies|.*\.sqlite3(?:-.*)?|.*\.pem|.*\.key|\.env(?:\..*)?|.*(?:settings|connection|templates|user-risk)\.bin|demo-(?:members|scenes|visitors)\.png)$'
if (Get-ChildItem -LiteralPath $application -Recurse -Force | Where-Object { $_.Name -match $privatePattern } | Select-Object -First 1) {
    throw 'The build folder contains local runtime data. Rebuild in a clean output directory.'
}
if (Test-Path -LiteralPath $archive) { throw "Archive already exists: $archive" }
$staging = "$archive.partial.zip"
& tar.exe -a -cf $staging -C $application .
if ($LASTEXITCODE -ne 0) { throw 'Creating the demo ZIP failed.' }
Move-Item -LiteralPath $staging -Destination $archive
Get-Item -LiteralPath $archive
