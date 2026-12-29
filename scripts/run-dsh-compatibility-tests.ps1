# Run the full test suite against each configured DSH version sequentially.
#
# Inputs:
#   DSH_VERSIONS - whitespace-separated @deepseek-ai/dsh versions
#   RUNNER_TEMP  - directory for per-version installs, logs and dsh-results.json
#
# Every version is attempted even when an earlier version fails. This script
# exits 0 after writing the results so the always-on summary step can report
# all versions and decide the final job status.
$ErrorActionPreference = 'Continue'
$versions = @($env:DSH_VERSIONS -split '\s+' | Where-Object { $_ })
$results = [System.Collections.Generic.List[object]]::new()
$resultsPath = Join-Path $env:RUNNER_TEMP 'dsh-results.json'

foreach ($version in $versions) {
  Write-Output "::group::DSH $version"
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $status = 'failed'
  $stage = 'install'
  $exitCode = $null
  $detail = ''
  $dshRoot = Join-Path $env:RUNNER_TEMP "dsh-$version"
  $installLog = Join-Path $env:RUNNER_TEMP "dsh-$version-install.log"
  $testLog = Join-Path $env:RUNNER_TEMP "dsh-$version-test.log"

  try {
    New-Item -ItemType Directory -Path $dshRoot -Force | Out-Null
    $env:DSH_INSTALL_DIR = Join-Path $dshRoot 'node_modules\@deepseek-ai\dsh'

    Write-Output "Installing @deepseek-ai/dsh@$version"
    npm install --prefix $dshRoot --no-save --no-audit --no-fund --ignore-scripts "@deepseek-ai/dsh@$version" 2>&1 |
      Tee-Object -FilePath $installLog |
      ForEach-Object { Write-Output $_ }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
      $detail = "npm install exited with $exitCode"
    } else {
      $stage = 'verify'
      $manifestPath = Join-Path $dshRoot 'node_modules\@deepseek-ai\dsh\package.json'
      $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
      if ($manifest.name -ne '@deepseek-ai/dsh' -or $manifest.version -ne $version) {
        $detail = "Expected @deepseek-ai/dsh@$version, found $($manifest.name)@$($manifest.version)"
      } else {
        $stage = 'test'
        Write-Output "Running tests with DSH $version"
        npm test 2>&1 |
          Tee-Object -FilePath $testLog |
          ForEach-Object { Write-Output $_ }
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 0) {
          $status = 'passed'
          $stage = 'completed'
          $detail = ''
        } else {
          $detail = "npm test exited with $exitCode"
        }
      }
    }
  } catch {
    $detail = ($_.Exception.Message -replace '\s+', ' ').Trim()
    Write-Output "ERROR: $detail"
  } finally {
    $watch.Stop()
    $results.Add([pscustomobject]@{
      version = $version
      status = $status
      stage = $stage
      exitCode = $exitCode
      durationSeconds = [math]::Round($watch.Elapsed.TotalSeconds, 1)
      detail = $detail
    })
    Write-Output "RESULT DSH ${version}: $status ($($watch.Elapsed.TotalSeconds.ToString('F1'))s) $detail"
    Write-Output '::endgroup::'
    try {
      Remove-Item -LiteralPath $dshRoot -Recurse -Force -ErrorAction Stop
    } catch {
      Write-Output "WARN: could not remove ${dshRoot}: $($_.Exception.Message)"
    }
  }
}

ConvertTo-Json -InputObject @($results) -Depth 4 |
  Set-Content -LiteralPath $resultsPath -Encoding utf8
Write-Output "Results written to $resultsPath"
exit 0
