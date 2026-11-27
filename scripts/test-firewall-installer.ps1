$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$hookPath = Join-Path $root 'src-tauri/nsis/firewall.nsh'
$installScript = Join-Path $root 'src-tauri/nsis/install-firewall.ps1'
$failures = New-Object System.Collections.Generic.List[string]

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        $failures.Add($Message)
    }
}

Assert-True (Test-Path -LiteralPath $hookPath) "missing $hookPath"
Assert-True (Test-Path -LiteralPath $installScript) "missing $installScript"

$hook = Get-Content -LiteralPath $hookPath -Raw
$script = Get-Content -LiteralPath $installScript -Raw

# The hook must never leave a script next to the app or launch a visible window.
Assert-True ($hook -notmatch '(?i)File\s+"/oname=install-firewall\.ps1"') 'hook still installs the script into $INSTDIR'
Assert-True ($hook -notmatch '(?i)-File\s+\$\"\$INSTDIR') 'hook still runs a script from $INSTDIR'
Assert-True ($hook -match [regex]::Escape('Delete "$INSTDIR\install-firewall.ps1"')) 'hook does not clean up the legacy installed script'
Assert-True ($hook -match [regex]::Escape('File "/oname=filebridge-firewall.ps1"')) 'hook does not embed the firewall script into the installer'
Assert-True ($hook -match [regex]::Escape('SetOutPath "$PLUGINSDIR"')) 'hook does not extract the script into $PLUGINSDIR'
Assert-True ($hook -match [regex]::Escape('-Mode check')) 'hook does not run the strict check mode before applying'
Assert-True ($hook -match [regex]::Escape('-ExePath')) 'hook does not pass the exact executable path to the checker'
Assert-True ($hook -match '(?i)nsExec::ExecToStack') 'hook does not run the strict check hidden with nsExec'
Assert-True ($hook -match [regex]::Escape('StrCmp $R8 "1" fbFirewallReady fbFirewallFailed')) 'post-apply check failure can still report success'
Assert-True ($hook -match [regex]::Escape('fbFirewallFailed:')) 'hook has no explicit failure branch'
Assert-True ($hook -notmatch '(?i)findstr') 'hook still uses text matching with findstr'
Assert-True ($hook -notmatch '(?i)netsh\s+advfirewall') 'hook still uses unstructured netsh output'
Assert-True ($hook -match '(?i)-Mode\s+apply') 'hook has no elevated apply step'
Assert-True ($hook -match '(?i)ExecShell\s+"runas"') 'hook does not elevate the apply step'
Assert-True ($hook -match '(?i)SW_HIDE') 'hook does not hide the elevated window'
Assert-True ($hook -match '(?i)-WindowStyle\s+Hidden') 'hook does not ask PowerShell to stay hidden'
Assert-True ($hook -match [regex]::Escape('-DonePath')) 'hook does not pass a completion marker path'
Assert-True ($hook -match '(?i)IfFileExists') 'hook does not wait for the elevated step'
Assert-True ($hook -notmatch '(?i)-Command\s') 'hook still uses an inline -Command'
Assert-True ($hook -notmatch '(?i)-Protocol\s+Any') 'hook still uses -Protocol Any'
Assert-True ($hook -notmatch '(?i)-Profile\s+Any') 'hook still uses -Profile Any'

# The embedded script keeps the hardened, structured rule definition.
Assert-True ($script -match '(?i)\[ValidateSet\(''check'',\s*''apply''\)\]') 'firewall script has no check/apply mode'
Assert-True ($script -match '(?i)-LocalPort\s+42080') 'firewall script missing TCP 42080'
Assert-True ($script -match '(?i)-LocalPort\s+42081') 'firewall script missing UDP 42081'
Assert-True ($script -match '(?i)-Profile\s+Domain,Private') 'firewall script does not force Domain,Private'
Assert-True ($script -match '(?i)-Protocol\s+TCP') 'firewall script missing TCP protocol'
Assert-True ($script -match '(?i)-Protocol\s+UDP') 'firewall script missing UDP protocol'
Assert-True ($script -match 'Test-FirewallRule') 'firewall script has no per-rule validation'
Assert-True ($script -match 'Test-ProgramAllowRules') 'firewall script does not reject extra program-wide Allow rules'
Assert-True ($script -match 'Get-NetFirewallApplicationFilter\s+-Program\s+\$resolvedExe') 'firewall script does not narrow the program filter before reading rules'
Assert-True (([regex]::Matches($script, 'Test-ProgramAllowRules')).Count -ge 3) 'firewall script does not reuse the program check after apply'
Assert-True ($script -match 'Enabled') 'firewall script does not require enabled rules'
Assert-True ($script -match '(?i)Set-Marker') 'firewall script has no completion marker'
Assert-True ($script -notmatch '(?i)Disable-WindowsOptionalFeature|Set-MpPreference|Add-MpPreference') 'firewall script touches Defender'

# ---------------------------------------------------------------------------
# Structured-rule regression with mocked firewall cmdlets. No real rule is
# read or written: the child PowerShell process shadows Get-NetFirewallRule,
# Get-NetFirewallPortFilter and Get-NetFirewallApplicationFilter.
# ---------------------------------------------------------------------------

$tempDir = Join-Path $env:TEMP ('filebridge-firewall-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
$scenarioPath = Join-Path $tempDir 'scenario.json'
$fakeExe = Join-Path $tempDir 'Program Files/Filebridge-Lan/filebridge-lan.exe'

$mockRulesPath = Join-Path $root 'scripts/firewall-mock-rules.ps1'

function New-Rule {
    param(
        [string]$Name,
        [string]$DisplayName,
        [string]$Profile,
        [bool]$Enabled = $true,
        [string]$Direction = 'Inbound',
        [string]$Action = 'Allow'
    )
    [pscustomobject]@{
        Name = $Name
        DisplayName = $DisplayName
        Direction = $Direction
        Action = $Action
        Profile = $Profile
        Enabled = $Enabled
    }
}

function New-Case {
    param(
        [object[]]$Rules,
        [hashtable]$Ports,
        [hashtable]$Apps
    )
    @{ rules = @($Rules); ports = $Ports; apps = $Apps }
}

function Invoke-MockCase {
    param(
        [string]$Label,
        [hashtable]$Case,
        [int]$ExpectedExit,
        [switch]$NoFullScan,
        [int]$MaxSeconds = 0
    )

    $Case | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $scenarioPath -Encoding UTF8
    $statsPath = Join-Path $tempDir 'stats.txt'
    Set-Content -LiteralPath $statsPath -Value '' -Encoding ASCII
    $env:FB_SCENARIO = $scenarioPath
    $env:FB_SCRIPT = $installScript
    $env:FB_EXE = $fakeExe
    $env:FB_MOCK = $mockRulesPath
    $env:FB_STATS = $statsPath
    $command = '. $env:FB_MOCK; . $env:FB_SCRIPT -Mode check -ExePath $env:FB_EXE'
    $started = Get-Date
    $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command $command 2>&1
    $elapsed = ((Get-Date) - $started).TotalSeconds
    $exitCode = $LASTEXITCODE
    $text = ($output | Out-String).Trim()
    Assert-True ($exitCode -eq $ExpectedExit) "$Label expected exit $ExpectedExit, got $exitCode`: $text"
    Assert-True ($text -notmatch '(?i)ParserError|CommandNotFound|防火墙配置失败') "$Label produced an internal error: $text"
    if ($MaxSeconds -gt 0) {
        Assert-True ($elapsed -lt $MaxSeconds) "$Label took $([math]::Round($elapsed, 2))s, expected under ${MaxSeconds}s"
    }
    if ($NoFullScan) {
        $stats = @(Get-Content -LiteralPath $statsPath -ErrorAction SilentlyContinue)
        $allRuleCalls = @($stats | Where-Object { $_ -eq 'all-rule' }).Count
        $programFilterCalls = @($stats | Where-Object { $_ -eq 'program-filter' }).Count
        Write-Host "STATS $Label all-rule=$allRuleCalls program-filter=$programFilterCalls"
        Assert-True ($allRuleCalls -eq 0) "$Label enumerated all firewall rules ($allRuleCalls calls)"
        Assert-True ($programFilterCalls -eq 1) "$Label did not narrow by program exactly once ($programFilterCalls calls)"
        Assert-True ($elapsed -lt 6) "$Label check did not exit promptly ($([math]::Round($elapsed, 2))s)"
    }
    if ($exitCode -eq $ExpectedExit) {
        Write-Host "PASS $Label"
    }
}

$ports = @{
    http = @{ Protocol = 'TCP'; LocalPort = '42080' }
    discovery = @{ Protocol = 'UDP'; LocalPort = '42081' }
}
$apps = @{
    http = @{ Program = $fakeExe }
    discovery = @{ Program = $fakeExe }
}

$http = New-Rule 'http' 'Filebridge-Lan' 'Domain, Private'
$discovery = New-Rule 'discovery' 'Filebridge-Lan Discovery' 'Domain, Private'

try {
    Invoke-MockCase -Label 'correct rules' -ExpectedExit 0 -NoFullScan -Case (New-Case -Rules @($http, $discovery) -Ports $ports -Apps $apps)

    $httpAny = New-Rule 'http' 'Filebridge-Lan' 'Any'
    Invoke-MockCase -Label 'Any profile' -ExpectedExit 1 -Case (New-Case -Rules @($httpAny, $discovery) -Ports $ports -Apps $apps)

    $discoveryPublic = New-Rule 'discovery' 'Filebridge-Lan Discovery' 'Public'
    Invoke-MockCase -Label 'Public profile' -ExpectedExit 1 -Case (New-Case -Rules @($http, $discoveryPublic) -Ports $ports -Apps $apps)

    $httpDisabled = New-Rule 'http' 'Filebridge-Lan' 'Domain, Private' -Enabled $false
    Invoke-MockCase -Label 'disabled rule' -ExpectedExit 1 -Case (New-Case -Rules @($httpDisabled, $discovery) -Ports $ports -Apps $apps)

    $wrongProtocolPorts = @{
        http = @{ Protocol = 'UDP'; LocalPort = '42080' }
        discovery = @{ Protocol = 'UDP'; LocalPort = '42081' }
    }
    Invoke-MockCase -Label 'wrong protocol' -ExpectedExit 1 -Case (New-Case -Rules @($http, $discovery) -Ports $wrongProtocolPorts -Apps $apps)

    $wrongPortPorts = @{
        http = @{ Protocol = 'TCP'; LocalPort = '42080' }
        discovery = @{ Protocol = 'UDP'; LocalPort = '42080' }
    }
    Invoke-MockCase -Label 'wrong port' -ExpectedExit 1 -Case (New-Case -Rules @($http, $discovery) -Ports $wrongPortPorts -Apps $apps)

    $httpDuplicate = New-Rule 'http-dup' 'Filebridge-Lan' 'Domain, Private'
    $duplicatePorts = @{
        http = @{ Protocol = 'TCP'; LocalPort = '42080' }
        'http-dup' = @{ Protocol = 'TCP'; LocalPort = '42080' }
        discovery = @{ Protocol = 'UDP'; LocalPort = '42081' }
    }
    $duplicateApps = @{
        http = @{ Program = $fakeExe }
        'http-dup' = @{ Program = $fakeExe }
        discovery = @{ Program = $fakeExe }
    }
    Invoke-MockCase -Label 'duplicate rules' -ExpectedExit 1 -Case (New-Case -Rules @($http, $httpDuplicate, $discovery) -Ports $duplicatePorts -Apps $duplicateApps)

    $legacy = New-Rule 'legacy' 'filebridge-lan.exe' 'Any'
    $legacyPorts = @{
        http = @{ Protocol = 'TCP'; LocalPort = '42080' }
        discovery = @{ Protocol = 'UDP'; LocalPort = '42081' }
        legacy = @{ Protocol = 'TCP'; LocalPort = '42080' }
    }
    $legacyApps = @{
        http = @{ Program = $fakeExe }
        discovery = @{ Program = $fakeExe }
        legacy = @{ Program = $fakeExe }
    }
    Invoke-MockCase -Label 'legacy extra Any rule' -ExpectedExit 1 -Case (New-Case -Rules @($http, $discovery, $legacy) -Ports $legacyPorts -Apps $legacyApps)

    $wrongApps = @{
        http = @{ Program = (Join-Path $tempDir 'Other/filebridge-lan.exe') }
        discovery = @{ Program = $fakeExe }
    }
    Invoke-MockCase -Label 'wrong program path' -ExpectedExit 1 -Case (New-Case -Rules @($http, $discovery) -Ports $ports -Apps $wrongApps)

    # N+1 regression: many unrelated rules must not make the check walk every
    # rule and query its Program. The mock delays each per-rule Program lookup.
    $noiseRules = @()
    $largePorts = @{}
    $largeApps = @{}
    foreach ($key in $ports.Keys) { $largePorts[$key] = $ports[$key] }
    foreach ($key in $apps.Keys) { $largeApps[$key] = $apps[$key] }
    for ($i = 0; $i -lt 500; $i += 1) {
        $noiseName = "noise-$i"
        $noiseRules += New-Rule $noiseName "Noise $i" 'Any'
        $largePorts[$noiseName] = @{ Protocol = 'TCP'; LocalPort = '42080' }
        $largeApps[$noiseName] = @{ Program = (Join-Path $tempDir "Other/noise-$i.exe") }
    }
    $env:FB_SLOW_APP = '1'
    Invoke-MockCase -Label '500 unrelated rules finish promptly' -ExpectedExit 0 -NoFullScan -MaxSeconds 6 -Case (New-Case -Rules (@($http, $discovery) + $noiseRules) -Ports $largePorts -Apps $largeApps)
    Remove-Item Env:\FB_SLOW_APP -ErrorAction SilentlyContinue

    $httpCompact = New-Rule 'http' 'Filebridge-Lan' 'Domain,Private'
    Invoke-MockCase -Label 'compact Domain,Private' -ExpectedExit 0 -NoFullScan -Case (New-Case -Rules @($httpCompact, $discovery) -Ports $ports -Apps $apps)
} finally {
    Remove-Item Env:\FB_SCENARIO -ErrorAction SilentlyContinue
    Remove-Item Env:\FB_SCRIPT -ErrorAction SilentlyContinue
    Remove-Item Env:\FB_EXE -ErrorAction SilentlyContinue
    Remove-Item Env:\FB_MOCK -ErrorAction SilentlyContinue
    Remove-Item Env:\FB_STATS -ErrorAction SilentlyContinue
    Remove-Item Env:\FB_SLOW_APP -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failures.Count -gt 0) {
    Write-Host 'FIREWALL_INSTALLER_TEST_FAILED'
    foreach ($failure in $failures) {
        Write-Host " - $failure"
    }
    exit 1
}

Write-Host 'FIREWALL_INSTALLER_TEST_OK'
