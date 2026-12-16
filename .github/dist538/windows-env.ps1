# Dot-source inside the hosted proof step. Bind only the running image's own pwsh.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess -or ![Environment]::UserInteractive -or
    $env:GITHUB_REPOSITORY -cne 'Omnividente/omp-desktop' -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:GITHUB_EVENT_NAME -cne 'push' -or
    $env:GITHUB_REF -cne 'refs/heads/dot/proof-dist-538') {
  throw 'Expected an isolated interactive hosted Windows proof'
}
$current = Microsoft.PowerShell.Management\Get-Process -Id $PID
if ($current.Id -ne $PID -or $current.SessionId -le 0 -or $current.ProcessName -ine 'pwsh' -or
    $PSVersionTable.PSEdition -cne 'Core' -or $PSVersionTable.PSVersion.Major -ne 7) {
  throw 'Expected the active 64-bit PowerShell 7 process'
}
$program = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
if (![IO.Path]::IsPathFullyQualified($program) -or $program -ine $env:ProgramFiles -or
    ![IO.Path]::IsPathFullyQualified($current.Path)) {
  throw 'Runner has no verified Program Files path'
}
$expected = [IO.Path]::Combine($program, 'PowerShell', '7', 'pwsh.exe')
if ($current.Path -ine $expected -or $PSHOME -ine [IO.Path]::GetDirectoryName($expected)) {
  throw 'Unsupported active PowerShell executable'
}
$leaf = Microsoft.PowerShell.Management\Get-Item -LiteralPath $current.Path
if ($leaf -isnot [IO.FileInfo] -or $leaf.FullName -ine $expected -or
    ($leaf.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Unowned or non-regular PowerShell executable'
}
$env:OMP538_PWSH = $leaf.FullName
$env:OMP538_PWSH_SHA256 = (Microsoft.PowerShell.Utility\Get-FileHash -LiteralPath $leaf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
$env:OMP538_PWSH_SESSION = [string]$current.SessionId
