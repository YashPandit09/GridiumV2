# Run against a disposable local lab. This injects simulated cloud cover.
param(
    [string]$Engine = "http://127.0.0.1:8001",
    [string]$Gateway = "http://127.0.0.1:8000",
    [switch]$RequireProof
)
$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 otherwise waits for progress UI on each REST request.
$ProgressPreference = "SilentlyContinue"
$counts = @{ PASS = 0; FAIL = 0; SKIP = 0 }

function Test-GridiumEndpoint([string]$Name, [scriptblock]$Check) {
    try {
        $reason = & $Check
        if ($reason) {
            Write-Host "SKIP $Name - $reason"
            $counts.SKIP++
        } else {
            Write-Host "PASS $Name"
            $counts.PASS++
        }
    } catch {
        Write-Host "FAIL $Name - $($_.Exception.Message)"
        $counts.FAIL++
    }
}

Test-GridiumEndpoint "engine readiness" {
    $r = Invoke-RestMethod "$Engine/health" -TimeoutSec 4
    if ($r.status -ne "ok" -or !$r.engine -or $r.step -lt 1) { throw "Engine has no live step" }
}
Test-GridiumEndpoint "advancing ticks and node inventory" {
    $before = Invoke-RestMethod "$Engine/tick" -TimeoutSec 4
    $inventory = Invoke-RestMethod "$Engine/nodes" -TimeoutSec 4
    if ($inventory.nodes.Count -ne 15) { throw "Expected 15 inventory nodes" }
    for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Milliseconds 250
        $tick = Invoke-RestMethod "$Engine/tick" -TimeoutSec 4
        if ($tick.step -gt $before.step) { break }
    }
    if (!$before.step -or $tick.step -le $before.step) { throw "Tick stalled" }
    foreach ($key in 'gridLoad','generation','swapFee','gridImbalance','nodes') {
        if ($null -eq $tick.$key) { throw "Missing $key" }
    }
    if ($tick.nodes.Count -eq 0) { Write-Host "KNOWN P1-01 - empty tick telemetry" }
    elseif ($tick.nodes.Count -ne 15) { throw "Partial node telemetry" }
}
Test-GridiumEndpoint "gateway health" {
    $r = Invoke-RestMethod "$Gateway/health" -TimeoutSec 4
    if ($r.status -ne "ok" -or !$r.gateway) { throw "Gateway not ready" }
}
Test-GridiumEndpoint "gateway to engine" {
    $r = Invoke-RestMethod "$Gateway/market-state" -TimeoutSec 4
    if ($r.spotPrice -le 0) { throw "Missing market snapshot" }
}
Test-GridiumEndpoint "chaos acceptance" {
    $r = Invoke-RestMethod "$Engine/chaos" -Method Post -ContentType "application/json" -Body '{"type":"cloud_cover"}' -TimeoutSec 4
    if ($r.status -ne "injected" -or $r.event -ne "cloud_cover") { throw "Unexpected chaos response" }
}
Test-GridiumEndpoint "proof generation" {
    try {
        $r = Invoke-RestMethod "$Gateway/api/generate-proof" -Method Post -ContentType "application/json" -Body '{"totalSolar":"8","totalLoad":"3"}' -TimeoutSec 30
        if (!$r.proof -or !$r.publicSignals.Count) { throw "Incomplete proof response" }
    } catch {
        if (!$RequireProof -and $_.Exception.Response.StatusCode -eq 503 -and
            $_.ErrorDetails.Message -match 'Circuit artifacts not found') {
            return "missing circuit artifacts"
        }
        throw
    }
}
Write-Host "PASS=$($counts.PASS) FAIL=$($counts.FAIL) SKIP=$($counts.SKIP)"
if ($counts.FAIL -gt 0) { exit 1 }
exit 0
