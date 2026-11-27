# Test-only rule source: shadows NetSecurity cmdlets with scenario data.
# Loaded by the firewall regression before running install-firewall.ps1.
$ErrorActionPreference = 'Stop'
$scenario = Get-Content -LiteralPath $env:FB_SCENARIO -Raw | ConvertFrom-Json
$global:FbRules = @($scenario.rules)
$global:FbPorts = $scenario.ports
$global:FbApps = $scenario.apps

function Add-FbStat {
    param([string]$Value)
    if ($env:FB_STATS) {
        Add-Content -LiteralPath $env:FB_STATS -Value $Value
    }
}

function global:Get-NetFirewallRule {
    [CmdletBinding()]
    param(
        [string]$DisplayName,
        [Parameter(ValueFromPipeline = $true)]$Filter
    )
    process {
        if ($Filter) {
            Add-FbStat 'filtered-rule'
            if (-not $Filter.RuleName) { return @() }
            return @($global:FbRules | Where-Object { [string]$_.Name -eq [string]$Filter.RuleName })
        }
        if ($PSBoundParameters.ContainsKey('DisplayName')) {
            Add-FbStat 'named-rule'
            return @($global:FbRules | Where-Object { [string]$_.DisplayName -eq $DisplayName })
        }
        Add-FbStat 'all-rule'
        return @($global:FbRules)
    }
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
    param(
        [Parameter(ValueFromPipeline = $true)]$Rule,
        [string]$Program
    )
    process {
        if ($PSBoundParameters.ContainsKey('Program')) {
            Add-FbStat 'program-filter'
            foreach ($property in $global:FbApps.PSObject.Properties) {
                $entry = $property.Value
                if (-not $entry -or -not $entry.Program) { continue }
                try {
                    $left = [IO.Path]::GetFullPath([string]$entry.Program)
                    $right = [IO.Path]::GetFullPath([string]$Program)
                } catch {
                    continue
                }
                if ($left.Equals($right, [StringComparison]::OrdinalIgnoreCase)) {
                    [pscustomobject]@{
                        Program = [string]$entry.Program
                        RuleName = [string]$property.Name
                    }
                }
            }
            return
        }

        if (-not $Rule) { return }
        Add-FbStat 'pipeline-app'
        if ($env:FB_SLOW_APP -eq '1') {
            Start-Sleep -Milliseconds 20
        }
        $key = [string]$Rule.Name
        if ($global:FbApps.PSObject.Properties.Name -contains $key) {
            [pscustomobject]@{
                Program = [string]$global:FbApps.$key.Program
                RuleName = $key
            }
            return
        }
        return $null
    }
}
