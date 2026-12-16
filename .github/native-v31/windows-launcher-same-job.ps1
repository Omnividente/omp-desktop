# Private pre-build control; run from the same disposable hosted Windows job.
# Does not change the app, policies, registry or user settings.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_REPOSITORY -ne 'Omnividente/omp-desktop' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_ACTIONS -ne 'true' -or ![Environment]::UserInteractive) {
  throw 'Expected the disposable hosted Windows proof job'
}
$current = Get-Process -Id $PID
if ($current.SessionId -le 0 -or $PSVersionTable.PSEdition -ne 'Core') {
  throw 'Expected the already-running interactive pwsh'
}
$pwsh = (Resolve-Path -LiteralPath $current.Path).ProviderPath
if (![IO.Path]::IsPathFullyQualified($pwsh) -or [IO.Path]::GetFileName($pwsh) -ine 'pwsh.exe') {
  throw 'Could not verify the already installed pwsh'
}
$source = Join-Path $env:GITHUB_WORKSPACE '.github\native-v31\omp-receiver.cs'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$probe = Join-Path $PSScriptRoot 'windows-launcher-only.mjs'
foreach ($file in @($source, $csc, $probe)) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Required audited launcher file missing' }
}
$source = (Resolve-Path -LiteralPath $source).ProviderPath
$csc = (Resolve-Path -LiteralPath $csc).ProviderPath
$probe = (Resolve-Path -LiteralPath $probe).ProviderPath
$sourceSha = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
if ($sourceSha -ne 'ac3f090cbcfa46547dbd277feca6a8994657d81b4d8de92f7f1745add90fb30a') {
  throw 'Audited owned C# source digest mismatch'
}
$temp = (Resolve-Path -LiteralPath $env:RUNNER_TEMP).ProviderPath
$root = Join-Path $temp ('omp-v31-owned-compiler-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -Path $root -ItemType Directory
$receiver = Join-Path $root 'omp-receiver.exe'
& "$csc" /nologo /warnaserror /target:exe /platform:x64 /r:System.Drawing.dll /r:System.Windows.Forms.dll "/out:$receiver" "$source"
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $receiver -PathType Leaf)) {
  throw 'Owned synthetic Windows fixture did not compile'
}
$compilerDigest = (Get-FileHash -LiteralPath $receiver -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "WINDOWS_LAUNCHER_COMPILER_INPUT $sourceSha $compilerDigest"
& node "$probe" "$receiver" "$pwsh"
if ($LASTEXITCODE -ne 0) { throw 'Windows launcher/foreground proof incomplete; skip Rust build' }
"OMP_PROOF_WINDOWS_RECEIVER=$receiver" | Out-File $env:GITHUB_ENV -Append -Encoding utf8
"OMP_PROOF_WINDOWS_PWSH=$pwsh" | Out-File $env:GITHUB_ENV -Append -Encoding utf8
