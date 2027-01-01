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
    if ($tick.nodes.Count -ne 15 -or ($tick.nodes.nodeId | Sort-Object -Unique).Count -ne 15) { throw "Invalid node inventory" }
    if ($tick.schemaVersion -ne 1 -or $tick.eventId -ne "$($tick.runId):$($tick.step)") { throw "Invalid tick identity" }
}
Test-GridiumEndpoint "gateway health" {
    $r = Invoke-RestMethod "$Gateway/health" -TimeoutSec 4
    if ($r.status -ne "ok" -or !$r.gateway) { throw "Gateway not ready" }
}
Test-GridiumEndpoint "gateway to engine" {
    $r = Invoke-RestMethod "$Gateway/market-state" -TimeoutSec 4
    if ($r.spotPrice -le 0) { throw "Missing market snapshot" }
    $zero = Invoke-RestMethod "$Gateway/node/0" -TimeoutSec 4
    if ($zero.nodeId -ne 0 -or $zero.id -ne "0xNode_0") { throw "Gateway node 0 mismatch" }
    # Retry once with a fresh quote if the 500 ms engine tick advanced between /quote and /execute-trade.
    $fill = $null
    $swapBody = $null
    for ($attempt = 0; $attempt -lt 4; $attempt++) {
        $quote = Invoke-RestMethod "$Gateway/quote" -Method Post -ContentType "application/json" -Body '{"side":"stable_to_energy","amountIn":10000000}' -TimeoutSec 4
        if ($quote.status -ne "quoted" -or $quote.amountOut -le 0) { throw "Invalid quote response" }
        $swapBody = @{ commandId = [guid]::NewGuid().ToString(); expectedRunId = $quote.runId; side = "stable_to_energy"; amountIn = 10000000; minAmountOut = $quote.amountOut; nodeId = 15; step = $quote.step; quoteId = $quote.quoteId } | ConvertTo-Json
        try {
            $fill = Invoke-RestMethod "$Gateway/execute-trade" -Method Post -ContentType "application/json" -Body $swapBody -TimeoutSec 4
            break
        } catch {
            if ($attempt -lt 3 -and $_.Exception.Response.StatusCode -eq 422 -and $_.ErrorDetails.Message -match 'Quote terms changed|Quote expired') {
                continue
            }
            throw
        }
    }
    if ($fill.status -ne "filled" -or $fill.settlementMode -ne "simulated") { throw "Expected simulated fill" }
    $retry = Invoke-RestMethod "$Gateway/execute-trade" -Method Post -ContentType "application/json" -Body $swapBody -TimeoutSec 4
    if ($retry.deliveryId -ne $fill.deliveryId) { throw "Duplicate swap did not return original fill" }
}
Test-GridiumEndpoint "chaos acceptance" {
    $run = (Invoke-RestMethod "$Engine/health" -TimeoutSec 4).runId
    foreach ($name in 'cloud_cover','peak_demand','malicious_actor','delivery_fail','reset') {
        $command = @{type=$name; commandId=[guid]::NewGuid().ToString(); expectedRunId=$run}
        $r = Invoke-RestMethod "$Engine/chaos" -Method Post -ContentType "application/json" -Body ($command | ConvertTo-Json) -TimeoutSec 4
        $expected = if ($name -eq 'reset') { 'cleared' } else { 'injected' }
        if ($r.status -ne $expected -or $r.event -ne $name -or $r.commandId -ne $command.commandId -or
            $r.runId -ne $run -or $r.effectiveStep -lt 1) { throw "Unexpected response for $name" }
    }
}
Test-GridiumEndpoint "proof generation" {
    try {
        $r = Invoke-RestMethod "$Gateway/api/generate-proof" -Method Post -ContentType "application/json" -Body '{"totalSolar":"8","totalLoad":"3"}' -TimeoutSec 30
        if (!$r.proof -or !$r.publicSignals.Count) { throw "Incomplete proof response" }
    } catch {
        if (!$RequireProof -and $_.Exception.Response.StatusCode -eq 503 -and
            $_.ErrorDetails.Message -match 'Circuit artifacts not found|Proof verifier disabled') {
            return "missing circuit artifacts"
        }
        throw
    }
}
Write-Host "PASS=$($counts.PASS) FAIL=$($counts.FAIL) SKIP=$($counts.SKIP)"
if ($counts.FAIL -gt 0) { exit 1 }
exit 0
