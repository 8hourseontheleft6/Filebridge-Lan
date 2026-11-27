# Test-only rule source: shadows NetSecurity cmdlets with scenario data.
# Loaded by the firewall regression before dot-sourcing install-firewall.ps1.
$ErrorActionPreference = 'Stop'
$scenario = Get-Content -LiteralPath $env:FB_SCENARIO -Raw | ConvertFrom-Json
$global:FbRules = @($scenario.rules)
$global:FbPorts = $scenario.ports
$global:FbApps = $scenario.apps

function global:Get-NetFirewallRule {
    [CmdletBinding()]
    param([string]$DisplayName)
    if ($PSBoundParameters.ContainsKey('DisplayName')) {
        return @($global:FbRules | Where-Object { [string]$_.DisplayName -eq $DisplayName })
    }
    return @($global:FbRules)
}

function global:Get-NetFirewallPortFilter {
    [CmdletBinding()]
    param([Parameter(ValueFromPipeline = $true)]$Rule)
    process {
        if (-not $Rule) { return }
        $key = [string]$Rule.Name
        if ($global:FbPorts.PSObject.Properties.Name -contains $key) {
            return $global:FbPorts.$key
        }
        return $null
    }
}

function global:Get-NetFirewallApplicationFilter {
    [CmdletBinding()]
    param([Parameter(ValueFromPipeline = $true)]$Rule)
    process {
        if (-not $Rule) { return }
        $key = [string]$Rule.Name
        if ($global:FbApps.PSObject.Properties.Name -contains $key) {
            return $global:FbApps.$key
        }
        return $null
    }
}
