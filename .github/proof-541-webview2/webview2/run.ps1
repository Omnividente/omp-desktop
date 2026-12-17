param(
  [Parameter(Mandatory=$true)] [string]$SdkPackage,
  [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
$baseHash = 'dd2b70ee4e57027378df9533955c707ce7db6a17db58ccb13fd38f3cf2f5c6d2'
$candidateHash = '3ea335f977099b8a7d0a151f04d9df6783f692f1937904c50610b5992dd62a66'
$sdkHash = 'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74'
$here = $PSScriptRoot
$fixture = Split-Path -LiteralPath $here
function AssertHash([string]$Path,[string]$Hash) {
  $f = Get-Item -LiteralPath $Path
  if ($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash -ine $Hash) {
    throw "Incorrect fixture input: $($f.Name)"
  }
}
$package = (Resolve-Path -LiteralPath $SdkPackage).ProviderPath
AssertHash (Join-Path $fixture 'base.html') $baseHash
AssertHash (Join-Path $fixture 'candidate.html') $candidateHash
AssertHash $package $sdkHash
if ($VerifyOnly) { Write-Output 'Exact fixture and Microsoft SDK hashes verified'; return }

if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  throw 'Use ordinary x64 PowerShell on an x64 Windows runner'
}
$approved = 'F:\OMP-Development\'
if ($env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:RUNNER_TEMP) {
  $approved = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
}
if (!$here.StartsWith($approved,[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Stage this under the dedicated scratch root in a disposable Windows session'
}
for ($dir = Get-Item -LiteralPath $here; $dir; $dir = $dir.Parent) {
  if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Do not use a junction, symlink or redirected release workspace'
  }
}
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'Existing .NET Framework x64 compiler not found' }
$run = Join-Path $here ('proof-' + [Guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $run) { throw 'Fresh output already exists' }
[IO.Directory]::CreateDirectory($run) | Out-Null
$outExe = Join-Path $run 'SidebarLayout.exe'
$oldTemp = $env:TEMP; $oldTmp = $env:TMP
try {
  $env:TEMP = $run; $env:TMP = $run
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($package)
  try {
    foreach ($entry in @('lib/net462/Microsoft.Web.WebView2.Core.dll',
                         'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
                         'runtimes/win-x64/native/WebView2Loader.dll')) {
      [IO.Compression.ZipFileExtensions]::ExtractToFile(
          $zip.GetEntry($entry),(Join-Path $run ([IO.Path]::GetFileName($entry))))
    }
  } finally { $zip.Dispose() }
  & $csc /nologo /target:exe /platform:x64 /langversion:5 /warnaserror+ `
      /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll `
      "/r:$(Join-Path $run 'Microsoft.Web.WebView2.Core.dll')" `
      "/r:$(Join-Path $run 'Microsoft.Web.WebView2.WinForms.dll')" `
      "/resource:$(Join-Path $here 'probe.js'),Probe.js" "/out:$outExe" (Join-Path $here 'Layout.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Existing compiler could not build the smoke host' }
  $stdout = Join-Path $run 'geometry.ndjson'
  $stderr = Join-Path $run 'host-errors.txt'
  $process = Start-Process -FilePath $outExe -ArgumentList ('"' + $fixture + '"') -WorkingDirectory $run `
    -NoNewWindow -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  if (!$process.WaitForExit(50000)) {
    $process.Kill()
    $process.WaitForExit()
    throw "The owned host did not finish in time (see $stdout)"
  }
  Get-Content -LiteralPath $stdout
  Get-Content -LiteralPath $stderr
  if ($process.ExitCode -ne 0) { throw "WebView2 smoke failed (exit $($process.ExitCode); see $stdout)" }
  Write-Output "WebView2 smoke passed; evidence: $stdout"
} finally { $env:TEMP = $oldTemp; $env:TMP = $oldTmp }
