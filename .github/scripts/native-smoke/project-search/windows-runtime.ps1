# Windows hosted-only private copy of the installed signed Microsoft WebView2
# runtime, with read/execute grants on that fresh directory only. No global
# firewall or runtime change. W8 ownership helper binds exact copied browser.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ARCH -cne 'X64' -or
    $env:GITHUB_REPOSITORY -cne 'Omnividente/omp-desktop' -or
    $env:GITHUB_REF -cne 'refs/heads/dot/proof-project-message-search-native-once' -or
    $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_RUN_ATTEMPT -cne '1' -or
    $env:GITHUB_JOB -cne 'verify') { throw 'not disposable project search witness job' }
$homePath=Join-Path "${env:ProgramFiles(x86)}" 'Microsoft\EdgeWebView\Application'
$source=Get-ChildItem -LiteralPath $homePath -Directory | Where-Object {
  $_.Name -match '^\d+\.\d+\.\d+\.\d+$' -and
  (Test-Path -LiteralPath (Join-Path $_.FullName 'msedgewebview2.exe') -PathType Leaf)
} | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$source -or $source.Attributes -band [IO.FileAttributes]::ReparsePoint -or
    @(Get-ChildItem -LiteralPath $source.FullName -Recurse -Force -Attributes ReparsePoint).Count) { throw 'no plain installed WebView2' }
$original=Join-Path $source.FullName 'msedgewebview2.exe'
$sig=Get-AuthenticodeSignature -LiteralPath $original
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(^|, )CN=Microsoft Corporation(,|$)') { throw 'unqualified Microsoft WebView2' }
$runtime=Join-Path $env:RUNNER_TEMP ("omp-project-search-wv2-"+[guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $runtime) { throw 'runtime collision' }
New-Item -ItemType Directory -Path $runtime | Out-Null
Copy-Item -LiteralPath @(Get-ChildItem -LiteralPath $source.FullName -Force | ForEach-Object FullName) -Destination $runtime -Recurse -Force
$browser=(Resolve-Path -LiteralPath (Join-Path $runtime 'msedgewebview2.exe')).Path
if ((Get-FileHash -LiteralPath $browser).Hash -cne (Get-FileHash -LiteralPath $original).Hash -or
    @(Get-ChildItem -LiteralPath $runtime -Recurse -Force -Attributes ReparsePoint).Count) { throw 'WebView2 copy mismatch' }
& "$env:SystemRoot\System32\icacls.exe" $runtime '/grant' '*S-1-15-2-2:(OI)(CI)(RX)' '*S-1-15-2-1:(OI)(CI)(RX)' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'private runtime ACL failed' }
$names=@(Get-ChildItem -LiteralPath $runtime -Recurse -Force -File -Filter '*.exe' | ForEach-Object { $_.Name.ToLowerInvariant() } | Sort-Object -Unique)
if ($names.Count -lt 1 -or $names.Count -gt 128 -or 'msedgewebview2.exe' -notin $names) { throw 'runtime-exe-names' }
$env:NATIVE_SEARCH_WV2=$browser
$env:NATIVE_SEARCH_WV2_NAMES=ConvertTo-Json -Compress -InputObject @($names)
& node .github/scripts/native-smoke/project-search/run.mjs
if ($LASTEXITCODE -ne 0) { throw 'native Windows witness failed' }
