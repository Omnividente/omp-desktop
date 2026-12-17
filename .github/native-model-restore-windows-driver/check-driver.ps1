#Requires -Version 7.2
[CmdletBinding()]
param(
    [ValidatePattern('^[0-9]{1,5}(\.[0-9]{1,5}){3}$')]
    [string] $RuntimePin = '131.0.2903.86',
    [ValidatePattern('^([0-9a-f]{64})?$')]
    [string] $ArchiveSha256 = '',
    [switch] $RetainExactForNative
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false
$stage = 'host'
$owned = $null
$retained = $null
$record = [ordered]@{
    scope = 'microsoft-driver-identity-only'; productProof = $false
    driverExecuted = $false; registeredRuntime = $null; bundledDriver = $null
    curlVersion = $null; libcurlVersion = $null; httpStatus = $null; downloaderExit = $null; archiveBytes = $null
    archiveSha256 = $null; driverBytes = $null; driverSha256 = $null
    driverProductVersion = $null; driverFileVersion = $null; authenticodeStatus = $null; microsoftSigner = $false
    certificateThumbprint = $null; retainedExactForNative = $false
}

function Read-CurlVersionPair([string] $Banner) {
    $part = '[0-9]{1,4}(?:\.[0-9]{1,4}){2}'
    $format = '^curl (?<tool>' + $part + ')\s[^\r\n]*\blibcurl/(?<library>' + $part + ')(?:\s|$)'
    $match = [regex]::Match($Banner, $format)
    if (-not $match.Success) { throw 'curl-version-unavailable' }
    return [pscustomobject]@{
        Tool=[version] $match.Groups['tool'].Value
        Library=[version] $match.Groups['library'].Value
    }
}
function File-Version([string] $File) {
    $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($File)
    return '{0}.{1}.{2}.{3}' -f $metadata.FileMajorPart, $metadata.FileMinorPart, $metadata.FileBuildPart, $metadata.FilePrivatePart
}
function Product-Version([string] $File) {
    $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($File)
    return '{0}.{1}.{2}.{3}' -f $metadata.ProductMajorPart, $metadata.ProductMinorPart, $metadata.ProductBuildPart, $metadata.ProductPrivatePart
}
function Copy-BoundedDriverMember([IO.Stream] $Source, [IO.Stream] $Target, [long] $Declared, [long] $Limit) {
    if ($Declared -lt 128 -or $Declared -gt $Limit -or $Limit -gt 104857600) { throw 'bad-driver-member' }
    $buffer = [byte[]]::new(65536)
    $written = 0L
    while ($true) {
        # Read at most the remaining allowance plus one byte to distinguish true EOF from overflow.
        $request = [int] [Math]::Min([long] $buffer.Length, $Declared - $written + 1L)
        $count = $Source.Read($buffer, 0, $request)
        if ($count -eq 0) { break }
        if ($count -gt ($Declared - $written)) { throw 'driver-member-overflow' }
        $Target.Write($buffer, 0, $count)
        $written += $count
    }
    if ($written -ne $Declared) { throw 'driver-member-short' }
    return $written
}
function Require-Amd64([string] $File) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($File))
    try {
        if ($reader.BaseStream.Length -lt 128 -or $reader.ReadUInt16() -ne 0x5a4d) { throw 'not-pe' }
        $reader.BaseStream.Position = 0x3c
        $offset = $reader.ReadUInt32()
        if ($offset -lt 64 -or $offset -gt ($reader.BaseStream.Length - 6)) { throw 'bad-pe-offset' }
        $reader.BaseStream.Position = $offset
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw 'not-amd64' }
    } finally { $reader.Dispose() }
}
function Read-RuntimeRegistration {
    $client = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $hives = @([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryHive]::CurrentUser)
    foreach ($hive in $hives) {
        $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Registry32)
        try {
            $clientKey = $baseKey.OpenSubKey($client, $false)
            if ($null -eq $clientKey) { continue }
            try {
                $version = [string] $clientKey.GetValue('pv', '')
                if ($version -eq '' -or $version -eq '0.0.0.0') { continue }
                if ($version -notmatch '^[0-9]{1,5}(\.[0-9]{1,5}){3}$') { throw 'invalid-pv' }
                $version
            } finally { $clientKey.Dispose() }
        } finally { $baseKey.Dispose() }
    }
}

$status = 24
try {
    if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64' -or
        $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
        $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_ARCH -cne 'X64' -or
        $env:GITHUB_REPOSITORY -cne 'Omnividente/omp-desktop' -or
        $env:GITHUB_REF -cnotin @('refs/heads/dot/proof-540-tauri-owned','refs/heads/dot/proof-544-windows-desktop') -or
        $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_RUN_ATTEMPT -cne '1' -or
        [string]::IsNullOrEmpty($env:RUNNER_TEMP) -or -not (Test-Path -LiteralPath $env:RUNNER_TEMP -PathType Container)) {
        throw 'requires-github-hosted-x64'
    }
    $stage = 'exact-native-retention-pin'
    if ($RetainExactForNative -and ($RuntimePin -cne '131.0.2903.86' -or
        $ArchiveSha256 -cne '16ad3ea073e26f0000d1315e0a851eeb44b2754c66d47652e265cce5dea662af')) {
        throw 'missing-reviewed-native-pin'
    }
    $stage = 'registered-runtime'
    $versions = @(Read-RuntimeRegistration | Sort-Object -Unique)
    $record.registeredRuntime = $versions
    if ($versions.Count -ne 1 -or $versions[0] -cne $RuntimePin) { throw 'missing-ambiguous-or-different-runtime' }
    $stage = 'bundled-driver-metadata'
    if ($env:EDGEWEBDRIVER) {
        $bundled = Join-Path $env:EDGEWEBDRIVER 'msedgedriver.exe'
        if (Test-Path -LiteralPath $bundled -PathType Leaf) { $record.bundledDriver = File-Version $bundled }
    }
    [ordered]@{result='DRIVER_REGISTERED_RUNTIME_OBSERVED'; registeredRuntime=$record.registeredRuntime
        bundledDriver=$record.bundledDriver; runtimePin=$RuntimePin; driverExecuted=$false; productProof=$false
    } | ConvertTo-Json -Compress -Depth 3

    $stage = 'bounded-system-curl'
    $curl = Join-Path ([Environment]::GetFolderPath('System')) 'curl.exe'
    $banner = @(& $curl --disable --version 2>$null)
    if ($LASTEXITCODE -ne 0 -or $banner.Count -eq 0) { throw 'curl-version-unavailable' }
    $curlPair = Read-CurlVersionPair ([string] $banner[0])
    $record.curlVersion = [string] $curlPair.Tool
    $record.libcurlVersion = [string] $curlPair.Library
    if ($curlPair.Tool -lt [version] '8.4.0' -or $curlPair.Library -lt [version] '8.4.0') { throw 'curl-cap-unavailable' }

    $stage = 'working-directory'
    $ownName = 'dot-541-driver-' + [Guid]::NewGuid().ToString('N')
    $owned = (New-Item -Path (Join-Path $env:RUNNER_TEMP $ownName) -ItemType Directory).FullName
    $archive = Join-Path $owned 'source.zip'
    $driver = Join-Path $owned 'msedgedriver.exe'

    $stage = 'microsoft-https-download'
    $url = 'https://msedgedriver.microsoft.com/{0}/edgedriver_win64.zip' -f $RuntimePin
    $response = & $curl --disable --proto '=https' --tlsv1.2 --noproxy '*' --connect-timeout 8 --max-time 40 --max-filesize 67108864 `
        --silent --output $archive --write-out '%{http_code}' -- $url 2>$null
    $record.downloaderExit = $LASTEXITCODE
    if ([string] $response -match '^[0-9]{3}$') { $record.httpStatus = [int] $response }
    if ($record.downloaderExit -ne 0 -or $record.httpStatus -ne 200) { throw 'download-not-admitted' }
    $stage = 'archive-pin'
    $record.archiveBytes = (Get-Item -LiteralPath $archive).Length
    if ($record.archiveBytes -lt 128 -or $record.archiveBytes -gt 67108864) { throw 'archive-size' }
    $record.archiveSha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ArchiveSha256 -and $record.archiveSha256 -cne $ArchiveSha256.ToLowerInvariant()) { throw 'archive-sha-mismatch' }

    $stage = 'canonical-archive-member'
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entries = @($zip.Entries | Where-Object { $_.FullName -ieq 'msedgedriver.exe' })
        $memberLimit = 104857600L
        if ($entries.Count -ne 1 -or $entries[0].FullName -cne 'msedgedriver.exe' -or
            $entries[0].Length -lt 128 -or $entries[0].Length -gt $memberLimit) { throw 'bad-driver-member' }
        $memberStream = $entries[0].Open()
        try {
            $driverStream = [IO.File]::Open($driver, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $record.driverBytes = Copy-BoundedDriverMember $memberStream $driverStream $entries[0].Length $memberLimit
            } finally { $driverStream.Dispose() }
        } finally { $memberStream.Dispose() }
    } finally { $zip.Dispose() }

    [ordered]@{result='DRIVER_ARCHIVE_METADATA_OBSERVED'; httpStatus=$record.httpStatus
        archiveBytes=$record.archiveBytes; archiveSha256=$record.archiveSha256
        driverBytes=$record.driverBytes; driverExecuted=$false; productProof=$false
    } | ConvertTo-Json -Compress
    $stage = 'signed-microsoft-amd64'
    Require-Amd64 $driver
    $sig = Get-AuthenticodeSignature -LiteralPath $driver
    $record.authenticodeStatus = [string] $sig.Status
    if ($record.authenticodeStatus -cne 'Valid' -or [string] $sig.SignatureType -cne 'Authenticode' -or
        $null -eq $sig.SignerCertificate) { throw 'not-valid-embedded-signature' }
    $record.microsoftSigner = $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -ceq 'Microsoft Corporation'
    if (-not $record.microsoftSigner) { throw 'not-microsoft-signer' }
    $record.certificateThumbprint = $sig.SignerCertificate.Thumbprint
    $stage = 'driver-version-match'
    $record.driverProductVersion = Product-Version $driver
    $record.driverFileVersion = File-Version $driver
    if ($record.driverProductVersion -cne $RuntimePin) { throw 'not-exact-driver-product-version' }
    $record.driverSha256 = (Get-FileHash -LiteralPath $driver -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($RetainExactForNative) {
        $stage = 'exact-native-driver-bytes'
        if ($record.archiveBytes -ne 9837791 -or $record.driverBytes -ne 17870408 -or
            $record.driverSha256 -cne 'c34a6b22814a18599f2a67bef922ba879ae44158f216d4d2df797d293f545665' -or
            $record.certificateThumbprint -cne '7920AC8FB05E0FFFE21E8FF4B4F03093BA6AC16E' -or
            $record.driverFileVersion -cne $RuntimePin) { throw 'native-pin-mismatch' }
        $target = Join-Path $env:RUNNER_TEMP 'omp541-reviewed-driver'
        if (Test-Path -LiteralPath $target) { throw 'native-driver-destination-exists' }
        $retained = (New-Item -Path $target -ItemType Directory).FullName
        $copy = Join-Path $retained 'msedgedriver.exe'
        [IO.File]::Copy($driver, $copy, $false)
        if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash.ToLowerInvariant() -cne $record.driverSha256) {
            throw 'retained-copy-hash-mismatch'
        }
        $record.retainedExactForNative = $true
    }
    $stage = 'done'
    $status = 0
} catch {
    # Never emit exceptions, profiles, paths, response bodies or inherited environment.
} finally {
    if ($null -ne $owned) {
        try { Remove-Item -LiteralPath $owned -Recurse -Force }
        catch { $stage = 'private-cleanup'; $status = 24 }
    }
    if ($status -ne 0 -and $null -ne $retained) {
        try { Remove-Item -LiteralPath $retained -Recurse -Force }
        catch { $stage = 'private-cleanup'; $status = 24 }
    }
}
$record.result = if ($status -eq 0) { 'DRIVER_PACKAGE_IDENTITY_OK_NO_EXECUTION' } else { 'DRIVER_PACKAGE_INCOMPLETE' }
$record.stage = $stage
$record | ConvertTo-Json -Compress -Depth 3
exit $status
