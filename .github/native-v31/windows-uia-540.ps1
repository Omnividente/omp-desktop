# Windows proof-only stage wrapper, not a local/production entry point.
param([Parameter(Mandatory=$true)][ValidateSet('Preflight','Behavior')][string]$Phase)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_REPOSITORY -ne 'Omnividente/omp-desktop' -or
    $env:GITHUB_REF -ne 'refs/heads/dot/proof-v31-native' -or
    $env:GITHUB_EVENT_NAME -ne 'push' -or $env:GITHUB_RUN_ATTEMPT -ne '1' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:RUNNER_ARCH -ne 'X64' -or $env:GITHUB_ACTIONS -ne 'true' -or
    ![Environment]::UserInteractive -or ![Environment]::Is64BitProcess -or
    (Get-Process -Id $PID).SessionId -le 0 -or $PSVersionTable.PSEdition -ne 'Core') {
  throw 'WINDOWS_540_HOST_REFUSED'
}
$temp = (Resolve-Path -LiteralPath $env:RUNNER_TEMP).ProviderPath
$report = Join-Path $temp 'omp540-windows-report'
if ($Phase -eq 'Preflight') {
  if (Test-Path -LiteralPath $report) { throw 'WINDOWS_540_EXISTING_REPORT' }
  $null = New-Item -ItemType Directory -Path $report
}
if (!(Test-Path -LiteralPath $report -PathType Container)) { throw 'WINDOWS_540_REPORT_MISSING' }
$stage = 'known-folders'
function Assert-EmptyProfile {
  $roam = [Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)
  $local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  $knownUserProfileRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
  foreach ($folder in @($roam,$local,$knownUserProfileRoot)) {
    if (![IO.Path]::IsPathFullyQualified($folder) -or !(Test-Path -LiteralPath $folder -PathType Container)) {
      throw 'WINDOWS_540_KNOWN_FOLDERS'
    }
  }
  $appProfile = Join-Path $roam 'com.ompdesk.desktop'
  foreach ($item in @($appProfile,(Join-Path $local 'com.ompdesk.desktop'),(Join-Path $knownUserProfileRoot '.omp'))) {
    if (Test-Path -LiteralPath $item) { throw 'WINDOWS_540_EXISTING_DEFAULT_PROFILE' }
  }
  $appProfile
}
function Invoke-Owned([string]$Exe,[string]$Mode,[string]$Output,[int]$TimeoutMs) {
  $stdout = Join-Path $report ($Output + '.jsonl')
  $stderr = Join-Path $report ($Output + '.tool.txt')
  if ((Test-Path -LiteralPath $stdout) -or (Test-Path -LiteralPath $stderr)) { throw 'WINDOWS_540_EXISTING_NATIVE_LOG' }
  $p = Start-Process -FilePath $Exe -ArgumentList $Mode -WorkingDirectory $env:OMP_PROOF_ROOT -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  if (!$p.WaitForExit($TimeoutMs)) {
    try { $p.Kill($true); $null = $p.WaitForExit(4000) } catch { }
    Get-Content -LiteralPath $stdout | ForEach-Object { Write-Host $_ }
    throw 'WINDOWS_540_OWNED_PROCESS_TIMEOUT'
  }
  Get-Content -LiteralPath $stdout | ForEach-Object { Write-Host $_ }
  if ($p.ExitCode -ne 0) { throw 'WINDOWS_540_OWNED_PROCESS_FAILED' }
}
function New-StageFailure([string]$StageName,[System.Management.Automation.ErrorRecord]$Failure) {
  # Only emit exact, known constants and a line number. No user text, paths or stack traces.
  $knownCodes = @(
    'WINDOWS_540_BEHAVIOR_RECEIPT'
    'WINDOWS_540_BINARY_MISMATCH'
    'WINDOWS_540_EVERGREEN_UNAVAILABLE'
    'WINDOWS_540_EXISTING_DEFAULT_PROFILE'
    'WINDOWS_540_EXISTING_NATIVE_LOG'
    'WINDOWS_540_EXISTING_REPORT'
    'WINDOWS_540_FRAMEWORK_REFERENCE_MISSING'
    'WINDOWS_540_HOST_REFUSED'
    'WINDOWS_540_KNOWN_FOLDERS'
    'WINDOWS_540_MISSING_PREFLIGHT_PIN'
    'WINDOWS_540_OWNED_PROCESS_FAILED'
    'WINDOWS_540_OWNED_PROCESS_TIMEOUT'
    'WINDOWS_540_PREFLIGHT_RECEIPT'
    'WINDOWS_540_RECEIVER_COMPILE'
    'WINDOWS_540_RECEIVER_SOURCE_WRONG'
    'WINDOWS_540_REPORT_MISSING'
    'WINDOWS_540_STAGED_APP_MISMATCH'
    'WINDOWS_540_UIA_COMPILE'
  )
  $knownTypes = @('SessionStateUnauthorizedAccessException','UnauthorizedAccessException',
    'ItemNotFoundException','DriveNotFoundException','FileNotFoundException','DirectoryNotFoundException',
    'IOException','NativeCommandExitException','RuntimeException','InvalidOperationException')
  $errorCode = 'UnclassifiedError'
  if ($knownCodes -ccontains $Failure.Exception.Message) {
    $errorCode = $Failure.Exception.Message
  } elseif ($knownTypes -ccontains $Failure.Exception.GetType().Name) {
    $errorCode = $Failure.Exception.GetType().Name
  }
  $row = @{result='WINDOWS_540_STAGE_FAILED'; phase=$StageName; code=$errorCode; domProof=$false}
  $safeIds = @('VariableNotWritable','NativeCommandError','ProgramExitedWithNonZeroCode',
    'PathNotFound,Microsoft.PowerShell.Commands.ResolvePathCommand')
  if ($safeIds -ccontains $Failure.FullyQualifiedErrorId) {
    $row.errorId = $Failure.FullyQualifiedErrorId
  }
  $scriptLine = $Failure.InvocationInfo.ScriptLineNumber
  if ($scriptLine -is [int] -and $scriptLine -gt 0 -and $scriptLine -le 2048) {
    $row.line = $scriptLine
  }
  $row
}
try {
  $appProfile = Assert-EmptyProfile
  $env:OMP_PROOF_MODE = 'hosted'
  $env:OMP_540_SETTINGS = Join-Path $appProfile 'settings.json'
  if ($Phase -eq 'Preflight') {
    $stage = 'registered-evergreen-version'
    $runtimeGuid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $keys = @(
      ('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\' + $runtimeGuid),
      ('HKCU:\Software\Microsoft\EdgeUpdate\Clients\' + $runtimeGuid)
    )
    $versions = @(foreach ($key in $keys) {
      $p = Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
      if ($p.pv -match '^\d+(\.\d+){3}$' -and [version]$p.pv -gt [version]'0.0.0.0') { $p.pv }
    }) | Sort-Object -Unique
    if (!$versions) { throw 'WINDOWS_540_EVERGREEN_UNAVAILABLE' }
    $env:OMP_540_WEBVIEW_VERSIONS = $versions -join ','
    Write-Host "WINDOWS_540_REGISTERED_EVERGREEN $env:OMP_540_WEBVIEW_VERSIONS"
    @{phase='registered-evergreen-version'; versions=@($versions); app=$false; domProof=$false} |
      ConvertTo-Json -Compress | Out-File (Join-Path $report 'environment.jsonl') -Encoding utf8
    $stage = 'compile-owned-helpers'
    $root = Join-Path $temp ('omp540-windows-'+[Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $root
    $env:OMP_PROOF_ROOT = $root
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
    $csc = Join-Path $framework 'csc.exe'
    $receiverSource = Join-Path $PSScriptRoot 'omp-receiver.cs'
    $nativeSource = Join-Path $PSScriptRoot 'windows-uia-540.cs'
    if ((Get-FileHash -LiteralPath $receiverSource -Algorithm SHA256).Hash -ine
        'ac3f090cbcfa46547dbd277feca6a8994657d81b4d8de92f7f1745add90fb30a') {
      throw 'WINDOWS_540_RECEIVER_SOURCE_WRONG'
    }
    # The desktop compiler's default csc.rsp imports runtime assemblies that conflict
    # with explicitly supplied references. Use one .NET Framework 4.8 reference pack.
    $referenceRoot = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFilesX86)) 'Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
    $commonNames = @('mscorlib.dll','System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll')
    $uiaNames = @('UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll','System.Management.dll','System.Web.Extensions.dll')
    $pinnedRefs = @{}
    foreach ($name in ($commonNames + $uiaNames)) {
      $assembly = Join-Path $referenceRoot $name
      if (!(Test-Path -LiteralPath $assembly -PathType Leaf)) { throw 'WINDOWS_540_FRAMEWORK_REFERENCE_MISSING' }
      $pinnedRefs[$name] = "/r:$assembly"
    }
    $receiverRefs = @($commonNames | ForEach-Object { $pinnedRefs[$_] })
    $nativeRefs = $receiverRefs + @($uiaNames | ForEach-Object { $pinnedRefs[$_] })
    $receiver = Join-Path $root 'omp-receiver.exe'
    $native = Join-Path $root 'windows-uia-540.exe'
    & $csc /noconfig /nostdlib+ /nologo /target:exe /platform:x64 /warnaserror @receiverRefs "/out:$receiver" "$receiverSource"
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $receiver -PathType Leaf)) { throw 'WINDOWS_540_RECEIVER_COMPILE' }
    & $csc /noconfig /nostdlib+ /nologo /target:exe /platform:x64 /warnaserror @nativeRefs "/out:$native" "$nativeSource"
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $native -PathType Leaf)) { throw 'WINDOWS_540_UIA_COMPILE' }
    $stage = 'owned-visible-uia-input'
    Invoke-Owned $native '--preflight' 'preflight' 40000
    $rows = @(Get-Content -LiteralPath (Join-Path $report 'preflight.jsonl') | ForEach-Object { ConvertFrom-Json $_ })
    $receipt = @($rows | Where-Object result -eq 'WINDOWS_540_UIA_INPUT_PREFLIGHT')
    if ($receipt.Count -ne 1 -or $receipt[0].retargetedRepeat -lt 1 -or
        $receipt[0].sinkMainKeyup -ne 1 -or $receipt[0].ownedHwnd -ne $true -or
        $receipt[0].app -ne $false -or $receipt[0].domProof -ne $false) {
      throw 'WINDOWS_540_PREFLIGHT_RECEIPT'
    }
    @(
      "OMP_PROOF_ROOT=$root",
      "OMP_540_WEBVIEW_VERSIONS=$env:OMP_540_WEBVIEW_VERSIONS",
      "OMP_540_NATIVE_SHA=$((Get-FileHash -LiteralPath $native -Algorithm SHA256).Hash)",
      "OMP_540_RECEIVER_SHA=$((Get-FileHash -LiteralPath $receiver -Algorithm SHA256).Hash)"
    ) | Out-File $env:GITHUB_ENV -Append -Encoding utf8
  } else {
    $stage = 'verify-exact-build-and-toolchain'
    $root = (Resolve-Path -LiteralPath $env:OMP_PROOF_ROOT).ProviderPath
    if (!$root.StartsWith($temp.TrimEnd('\')+'\', [StringComparison]::OrdinalIgnoreCase) -or
        !$env:OMP_540_WEBVIEW_VERSIONS -or $env:OMP_PROOF_APP_TREE -ne '917e6aea38bb3b8d7c4a840f303d2271d817a666' -or
        !(Test-Path -LiteralPath (Join-Path $report 'preflight.jsonl') -PathType Leaf)) {
      throw 'WINDOWS_540_MISSING_PREFLIGHT_PIN'
    }
    $native = Join-Path $root 'windows-uia-540.exe'
    $receiver = Join-Path $root 'omp-receiver.exe'
    if ((Get-FileHash -LiteralPath $native -Algorithm SHA256).Hash -ne $env:OMP_540_NATIVE_SHA -or
        (Get-FileHash -LiteralPath $receiver -Algorithm SHA256).Hash -ne $env:OMP_540_RECEIVER_SHA -or
        ($env:OMP_PROOF_BINARY_SHA256 -notmatch '^[0-9a-f]{64}$') -or
        (Get-FileHash -LiteralPath $env:OMP_PROOF_BINARY -Algorithm SHA256).Hash -ine $env:OMP_PROOF_BINARY_SHA256) {
      throw 'WINDOWS_540_BINARY_MISMATCH'
    }
    $app = Join-Path $root 'app'
    $null = New-Item -ItemType Directory -Path $app
    $exe = Join-Path $app 'omp-desktop.exe'
    [IO.File]::Copy($env:OMP_PROOF_BINARY,$exe,$false)
    if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ine $env:OMP_PROOF_BINARY_SHA256) {
      throw 'WINDOWS_540_STAGED_APP_MISMATCH'
    }
    $stage = 'exact-app-owned-uia-and-real-conpty'
    Invoke-Owned $native '--run' 'behavior' 130000
    $rows = @(Get-Content -LiteralPath (Join-Path $report 'behavior.jsonl') | ForEach-Object { ConvertFrom-Json $_ })
    $receipt = @($rows | Where-Object result -eq 'WINDOWS_540_BEHAVIOR_PASS')
    if ($receipt.Count -ne 1 -or $receipt[0].productTree -ne $env:OMP_PROOF_APP_TREE -or
        $receipt[0].binarySha256 -ne $env:OMP_PROOF_BINARY_SHA256 -or $receipt[0].samePid -ne $true -or
        $receipt[0].retargetedHeldWin32Downs -ne 3 -or $receipt[0].unexpectedBytes -ne 0 -or
        $receipt[0].deliberateCR -ne 1 -or $receipt[0].freshSelection -ne 'C' -or
        $receipt[0].domProof -ne $false -or $receipt[0].baselineRed -ne $false) {
      throw 'WINDOWS_540_BEHAVIOR_RECEIPT'
    }
  }
} catch {
  $stageFailure = New-StageFailure $stage $_
  $stageJson = $stageFailure | ConvertTo-Json -Compress
  $stageJson | Out-File (Join-Path $report 'first-failure.jsonl') -Encoding utf8
  Write-Host $stageJson
  throw "Windows 540 failed at $stage ($($stageFailure.code))"
}
