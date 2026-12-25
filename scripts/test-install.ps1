# Run from the project root with one native Windows release archive in dist.
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$env:SCALPTA_INSTALL_DIR = Join-Path $work 'test bin'
$archive = 'scalpta-windows-x86_64.zip'
$hash = (Get-FileHash "dist/$archive" -Algorithm SHA256).Hash.ToLowerInvariant()
function Invoke-WebRequest {
    param($Uri, $OutFile, [switch]$UseBasicParsing)
    if ($Uri -like '*/SHA256SUMS') { "$hash  $archive" | Set-Content $OutFile -Encoding ascii }
    elseif ($Uri -like "*/$archive") { Copy-Item "dist/$archive" $OutFile }
    else { throw "Unexpected URL: $Uri" }
}
try {
    ./install.ps1 -NoPath
    $env:SCALPTA_VERSION = 'v0.1.0'
    ./install.ps1 -NoPath
    $hash = '0' * 64
    try {
        ./install.ps1 -NoPath
        throw 'Accepted corrupt checksum'
    } catch {
        if ($_.Exception.Message -notlike 'SHA-256 mismatch*') { throw }
    }
    & (Join-Path $env:SCALPTA_INSTALL_DIR 'scalpta.exe') doctor
    if ($LASTEXITCODE) { throw 'Previous installation was damaged' }
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force
}
