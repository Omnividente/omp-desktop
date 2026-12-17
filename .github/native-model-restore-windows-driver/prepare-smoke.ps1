#Requires -Version 7.2
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false
$stage = 'host'
$sdkHttp = $null
$sdkCurlExit = $null
$sdkVerifyExit = $null
$sdkCompileExit = $null
try {
    if (-not $IsWindows -or $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ARCH -cne 'X64' -or
        $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_ACTIONS -cne 'true' -or
        $env:GITHUB_REPOSITORY -cne 'Omnividente/omp-desktop' -or $env:GITHUB_EVENT_NAME -cne 'push' -or
        $env:GITHUB_REF -cnotin @('refs/heads/dot/proof-540-tauri-owned','refs/heads/dot/proof-544-windows-desktop') -or $env:GITHUB_RUN_ATTEMPT -cne '1') { throw 'host' }
    $stage = 'sdk-download'
    $root = Join-Path $env:RUNNER_TEMP 'omp541-wv2-smoke'
    if (Test-Path -LiteralPath $root) { throw 'destination-exists' }
    $null = New-Item -Path $root -ItemType Directory
    $package = Join-Path $root 'sdk.nupkg'
    $curl = Join-Path ([Environment]::GetFolderPath('System')) 'curl.exe'
    $href = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg'
    $reply = & $curl --disable --proto '=https' --tlsv1.2 --noproxy '*' --connect-timeout 8 --max-time 40 --max-filesize 10000000 `
        --silent --output $package --write-out '%{http_code}' -- $href 2>$null
    $sdkCurlExit = $LASTEXITCODE
    if ([string] $reply -match '^[0-9]{3}$') { $sdkHttp = [int] $reply }
    if ($sdkCurlExit -ne 0 -or $sdkHttp -ne 200) { throw 'download' }
    $stage = 'sdk-identity'
    if ((Get-Item -LiteralPath $package).Length -ne 8769233 -or
        (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant() -cne 'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74') {
        throw 'package-pin'
    }
    # The complete archive is pinned; verify NuGet Publisher/Repository signatures before using its contents.
    $stage = 'sdk-signature'
    & dotnet nuget verify --all --verbosity quiet $package *> $null
    $sdkVerifyExit = $LASTEXITCODE
    if ($sdkVerifyExit -ne 0) { throw 'package-signature' }
    $stage = 'sdk-entries'
    $zip = [IO.Compression.ZipFile]::OpenRead($package)
    try {
        $required = @('lib/net462/Microsoft.Web.WebView2.Core.dll','lib/net462/Microsoft.Web.WebView2.WinForms.dll',
                      'runtimes/win-x64/native/WebView2Loader.dll')
        foreach ($name in $required) {
            $entries = @($zip.Entries | Where-Object { $_.FullName -ieq $name })
            if ($entries.Count -ne 1 -or $entries[0].FullName -cne $name -or
                $entries[0].Length -le 0 -or $entries[0].Length -gt 4194304) { throw 'sdk-entry' }
            $output = Join-Path $root ($name.Split('/')[-1])
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $output, $false)
        }
    } finally { $zip.Dispose() }
    $stage = 'sdk-host-compile'
    $framework = Join-Path ${env:ProgramFiles(x86)} 'Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $refs = @('mscorlib.dll','System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll' |
        ForEach-Object { '/reference:' + (Join-Path $framework $_) })
    $refs += @('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll' |
        ForEach-Object { '/reference:' + (Join-Path $root $_) })
    $hostPath = Join-Path $root 'OwnedWebView.exe'
    & $compiler /noconfig /nologo /nostdlib+ /langversion:5 /warnaserror+ /target:exe /platform:x64 `
        "/out:$hostPath" @refs (Join-Path $PSScriptRoot 'OwnedWebView.cs') *> $null
    $sdkCompileExit = $LASTEXITCODE
    if ($sdkCompileExit -ne 0 -or -not (Test-Path -LiteralPath $hostPath -PathType Leaf)) { throw 'compile' }
    $digest = (Get-FileHash -LiteralPath $hostPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [ordered]@{result='WIN541_SMALL_HOST_BUILT'; sdkVersion='1.0.2903.40'; sdkIdentityAndSignature=$true
        hostSha256=$digest; webViewSession=$false; productProof=$false} | ConvertTo-Json -Compress
    exit 0
} catch {
    [ordered]@{result='WIN541_SMOKE_SETUP_INCOMPLETE'; stage=$stage; productProof=$false
        sdkHttp=$sdkHttp; sdkCurlExit=$sdkCurlExit; sdkVerifyExit=$sdkVerifyExit; sdkCompileExit=$sdkCompileExit
    } | ConvertTo-Json -Compress
    exit 24
}
