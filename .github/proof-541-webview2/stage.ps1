$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64' -or
    $env:GITHUB_REPOSITORY -cne 'Omnividente/omp-desktop' -or
    $env:GITHUB_REF -cne 'refs/heads/dot/proof-541-webview2' -or
    $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_RUN_ATTEMPT -ne '1') {
  throw 'Use the exact isolated hosted proof branch'
}
$root = (Get-Item -LiteralPath $env:OMP_541_GEOMETRY_ROOT).FullName
$approved = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
if (!$root.StartsWith($approved,[StringComparison]::OrdinalIgnoreCase)) { throw 'Incorrect proof scratch' }
$trees = @{
  base = '779a53c06006fb495f90ba00b34be0b9bb828a27'
  candidate = '23e5b5ef75dae8c691393f4e16c9f7d61a61c8e6'
}
$out = Join-Path $root 'pages'
[IO.Directory]::CreateDirectory($out) | Out-Null
if ((& node -p process.version) -ne 'v22.22.2') {throw 'Expected the pinned Node version'}
foreach ($side in @('base','candidate')) {
  Push-Location (Join-Path $root $side)
  try {
    & npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {throw "Locked install failed: $side"}
    & npm run build
    if ($LASTEXITCODE -ne 0) {throw "Production frontend build failed: $side"}
    $support = Join-Path $PWD '.tmp/sidebar-fixture'
    [IO.Directory]::CreateDirectory($support) | Out-Null
    foreach ($name in @('entry.jsx','compile.mjs')) {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $support $name)
    }
    & node (Join-Path $support 'compile.mjs') $side $out $trees[$side]
    if ($LASTEXITCODE -ne 0) {throw "Production stylesheet/fixture generation failed: $side"}
  } finally { Pop-Location }
}
foreach ($side in @('base','candidate')) {
  $m = Get-Content -LiteralPath (Join-Path $out "$side.manifest.json") -Raw | ConvertFrom-Json
  if ($m.side -cne $side -or $m.tree -cne $trees[$side] -or $m.htmlSha256 -cnotmatch '^[a-f0-9]{64}$') {
    throw 'Invalid generated fixture manifest'
  }
  $actual = (Get-FileHash -LiteralPath (Join-Path $out "$side.html") -Algorithm SHA256).Hash
  if ($actual -ine $m.htmlSha256) {throw 'Unexpected generated fixture bytes'}
}
$dest = Join-Path $out 'webview2'
[IO.Directory]::CreateDirectory($dest) | Out-Null
foreach ($name in @('Layout.cs','probe.js','run.ps1')) {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot "webview2/$name") -Destination (Join-Path $dest $name)
}

# Do not swap arbitrary fixture digest strings at runtime. Both generated HTML hashes
# are pinned on the proof branch to the independently reconstructed exact source.
$pkg = Join-Path $root 'webview2.nupkg'
$url = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg'
& curl.exe --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 60 --output $pkg $url
if ($LASTEXITCODE -ne 0) {throw 'Official pinned SDK download failed'}
& (Join-Path $dest 'run.ps1') -SdkPackage $pkg
