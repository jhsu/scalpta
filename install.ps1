# SPDX-License-Identifier: GPL-3.0-or-later
param([switch]$Source, [switch]$NoPath)

& {
    $ErrorActionPreference = 'Stop'
    $dir = $env:SCALPTA_INSTALL_DIR
    if (!$dir) { $dir = Join-Path $env:LOCALAPPDATA 'Scalpta\bin' }
    if (![IO.Path]::IsPathRooted($dir)) { throw 'SCALPTA_INSTALL_DIR must be absolute' }
    $dest = Join-Path $dir 'scalpta.exe'
    if (Test-Path -LiteralPath $dest -PathType Container) { throw "$dest is a directory" }
    $stage = Join-Path $dir ('.scalpta-' + [guid]::NewGuid())
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    $exe = Join-Path $stage 'scalpta.exe'
    try {
        if ($Source) {
            Push-Location -LiteralPath $PSScriptRoot
            try {
                & blood build scalpta.main -o $exe
                if ($LASTEXITCODE) { throw 'Blood build failed' }
            } finally { Pop-Location }
        } else {
            $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
            if ($arch -ne 'AMD64') { throw "No Windows binary for $arch. See https://github.com/jhsu/scalpta#install" }
            $base = 'https://github.com/jhsu/scalpta/releases'
            $tag = $env:SCALPTA_VERSION
            if (!$tag -or $tag -eq 'latest') { $base += '/latest/download' }
            elseif ($tag -cmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { $base += "/download/$tag" }
            else { throw 'Expected a tag like v0.1.0' }
            $archive = 'scalpta-windows-x86_64.zip'
            $zip = Join-Path $stage $archive
            $manifest = Join-Path $stage 'SHA256SUMS'
            Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS" -OutFile $manifest
            Invoke-WebRequest -UseBasicParsing "$base/$archive" -OutFile $zip
            $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
            if ((Get-Content -LiteralPath $manifest) -notcontains "$hash  $archive") {
                throw "SHA-256 mismatch for $archive"
            }
            Expand-Archive -LiteralPath $zip -DestinationPath $stage
        }
        & $exe --version
        if ($LASTEXITCODE) { throw 'Scalpta failed to start' }
        if ([IO.File]::Exists($dest)) { [IO.File]::Replace($exe, $dest, (Join-Path $stage 'previous.exe')) }
        else { [IO.File]::Move($exe, $dest) }
        Write-Host "Installed $dest"
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force }
    if (!$NoPath) {
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        if (($userPath -split ';') -notcontains $dir) {
            [Environment]::SetEnvironmentVariable('Path', "$dir;$userPath".TrimEnd(';'), 'User')
        }
        if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$dir;$env:Path" }
    }
}
