# Publish the DSH compatibility job summary and fail when any version did not
# pass. This step is invoked with `if: always()` so the summary is available
# even when the sequential test step failed or produced no results.
#
# Inputs:
#   DSH_VERSIONS        - whitespace-separated expected @deepseek-ai/dsh versions
#   RUNNER_TEMP         - directory containing dsh-results.json
#   GITHUB_STEP_SUMMARY - GitHub Actions job summary file
$ErrorActionPreference = 'Continue'
$versions = @($env:DSH_VERSIONS -split '\s+' | Where-Object { $_ })
$resultsPath = Join-Path $env:RUNNER_TEMP 'dsh-results.json'
$results = @()
if (Test-Path -LiteralPath $resultsPath) {
  $results = @(Get-Content -LiteralPath $resultsPath -Raw | ConvertFrom-Json)
}

$summary = @(
  '## DSH compatibility test results',
  '',
  '| DSH version | Result | Duration | Detail |',
  '| --- | --- | --- | --- |'
)
$failed = 0
foreach ($version in $versions) {
  $result = $results | Where-Object { $_.version -eq $version } | Select-Object -First 1
  if ($null -eq $result) {
    $failed++
    $summary += "| $version | not run | - | no result recorded |"
  } elseif ($result.status -eq 'passed') {
    $summary += "| $version | passed | $($result.durationSeconds)s | - |"
  } else {
    $failed++
    $detail = [string]$result.detail
    if ([string]::IsNullOrWhiteSpace($detail)) { $detail = "$($result.stage) failed" }
    $detail = ($detail -replace '\s+', ' ').Replace('|', '\|')
    if ($detail.Length -gt 200) { $detail = $detail.Substring(0, 197) + '...' }
    $summary += "| $version | failed | $($result.durationSeconds)s | $detail |"
  }
}
$summary += ''
if ($failed -eq 0) {
  $summary += "All $($versions.Count) DSH versions passed."
} else {
  $summary += "$failed of $($versions.Count) DSH versions failed or did not run."
}

$summary | Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Encoding utf8
$summary | Write-Output
if ($failed -gt 0) {
  Write-Output "::error::$failed of $($versions.Count) DSH versions failed or did not run."
  exit 1
}
