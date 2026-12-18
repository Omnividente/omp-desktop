$ErrorActionPreference='Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {throw 'Hosted Windows only'}
$here=(Get-Location).Path
if ($env:RATES_WIDTH -notin @('340','780') -or (Test-Path geometry-result.json) -or (Test-Path isolated-webview2)) {throw 'Fresh isolated output required'}
$env:TEMP=$here;$env:TMP=$here
$package=Join-Path $here 'webview2.nupkg'
if (!(Test-Path $package)) {
  $null = & curl.exe -fsSL --max-time 60 -o $package https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg
  if ($LASTEXITCODE -ne 0) {throw 'Could not acquire WebView2 managed SDK'}
}
if ((Get-FileHash $package -Algorithm SHA256).Hash -ine 'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74') {throw 'Unexpected WebView2 managed SDK digest'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive=[IO.Compression.ZipFile]::OpenRead($package)
try {
  foreach ($n in @('lib/net462/Microsoft.Web.WebView2.Core.dll','lib/net462/Microsoft.Web.WebView2.WinForms.dll','runtimes/win-x64/native/WebView2Loader.dll')) {
    [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($n),(Join-Path $here ([IO.Path]::GetFileName($n))))
  }
} finally {$archive.Dispose()}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:exe /platform:x64 /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /out:Layout.exe Layout.cs
if ($LASTEXITCODE -ne 0) {throw 'WebView2 layout host compile failed'}
& .\Layout.exe
if ($LASTEXITCODE -ne 0) {throw 'WebView2 did not produce a layout result'}
