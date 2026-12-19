# Applies the standard security settings and the "Protect main" ruleset to a GitHub repo.
# Usage: .\scripts\github-security-setup.ps1 imprst/REPO_NAME
# Requires the GitHub CLI (gh), logged in with an account that has admin access to the repo.
# Dependency graph is not changed by this script; check it manually in Settings.

param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[^/\s]+/[^/\s]+$')]
    [string]$Repo
)

$ErrorActionPreference = "Continue"
$RulesetName = "Protect main"
$GitHubActionsIntegrationId = 15368
$failures = @()

function Invoke-Gh {
    param([string[]]$Arguments, [string]$Body)
    if ($PSBoundParameters.ContainsKey('Body')) {
        $output = $Body | & gh @Arguments 2>&1
    } else {
        $output = & gh @Arguments 2>&1
    }
    if ($LASTEXITCODE -ne 0) { throw ($output -join "`n") }
    return ($output -join "`n")
}

function Invoke-Step {
    param([string]$Name, [scriptblock]$Action)
    try {
        & $Action | Out-Null
        Write-Host "[ok]   $Name"
    } catch {
        Write-Host "[fail] $Name"
        Write-Host "       $($_.Exception.Message)"
        $script:failures += $Name
    }
}

& gh --version *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "GitHub CLI is not installed. Run: winget install --id GitHub.cli"
    exit 1
}

& gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "GitHub CLI is not logged in. Run: gh auth login"
    exit 1
}

$permission = (Invoke-Gh @('repo', 'view', $Repo, '--json', 'viewerPermission', '--jq', '.viewerPermission')).Trim()
if ($permission -ne 'ADMIN') {
    Write-Host "You need admin access to $Repo (your access: $permission)."
    exit 1
}

Write-Host "Applying security settings to $Repo"

Invoke-Step "Dependabot alerts" {
    Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/vulnerability-alerts")
}

Invoke-Step "Dependabot security updates" {
    Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/automated-security-fixes")
}

Invoke-Step "Private vulnerability reporting" {
    Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/private-vulnerability-reporting")
}

Invoke-Step "CodeQL default setup" {
    Invoke-Gh @('api', '-X', 'PATCH', "repos/$Repo/code-scanning/default-setup", '--input', '-') '{"state":"configured"}'
}

$securityBody = @{
    security_and_analysis = @{
        secret_scanning                 = @{ status = 'enabled' }
        secret_scanning_push_protection = @{ status = 'enabled' }
    }
} | ConvertTo-Json -Depth 5 -Compress

Invoke-Step "Secret scanning, push protection" {
    Invoke-Gh @('api', '-X', 'PATCH', "repos/$Repo", '--input', '-') $securityBody
}

$rulesetBody = @{
    name        = $RulesetName
    target      = 'branch'
    enforcement = 'active'
    conditions  = @{ ref_name = @{ include = @('~DEFAULT_BRANCH'); exclude = @() } }
    rules       = @(
        @{ type = 'deletion' },
        @{ type = 'non_fast_forward' },
        @{
            type       = 'pull_request'
            parameters = @{
                required_approving_review_count   = 0
                dismiss_stale_reviews_on_push     = $false
                require_code_owner_review         = $false
                require_last_push_approval        = $false
                required_review_thread_resolution = $false
            }
        },
        @{
            type       = 'required_status_checks'
            parameters = @{
                strict_required_status_checks_policy = $false
                do_not_enforce_on_create             = $false
                required_status_checks               = @(@{ context = 'checks'; integration_id = $GitHubActionsIntegrationId })
            }
        }
    )
} | ConvertTo-Json -Depth 10 -Compress

Invoke-Step "Ruleset '$RulesetName'" {
    $existing = (Invoke-Gh @('api', "repos/$Repo/rulesets")) | ConvertFrom-Json
    $match = $existing | Where-Object { $_.name -eq $RulesetName } | Select-Object -First 1
    if ($match) {
        Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/rulesets/$($match.id)", '--input', '-') $rulesetBody
    } else {
        Invoke-Gh @('api', '-X', 'POST', "repos/$Repo/rulesets", '--input', '-') $rulesetBody
    }
}

Invoke-Step "Verify secret scanning settings" {
    $current = Invoke-Gh @('api', "repos/$Repo", '--jq', '.security_and_analysis') | ConvertFrom-Json
    foreach ($name in @('secret_scanning', 'secret_scanning_push_protection')) {
        if ($current.$name.status -ne 'enabled') { throw "$name is $($current.$name.status)" }
    }
}

Invoke-Step "Verify Dependabot alerts" {
    Invoke-Gh @('api', "repos/$Repo/vulnerability-alerts")
}

Write-Host ""
Write-Host "Current settings on $Repo"
& gh api "repos/$Repo" --jq '.security_and_analysis' 2>&1
& gh api "repos/$Repo/rulesets" --jq '.[] | .name, .enforcement' 2>&1

Write-Host ""
Write-Host "Dependabot malware alerts cannot be set by this script. Turn them on manually:"
Write-Host "  Settings > Advanced Security > Dependabot malware alerts > Enable"

Write-Host ""
if ($failures.Count -eq 0) {
    Write-Host "Done. Check that Dependency graph is on in Settings, since this script does not set it."
    Write-Host "The 'checks' status requirement works once the CI workflow has run at least once on the repo."
    exit 0
}
Write-Host "Finished with failures: $($failures -join ', '). Fix these in Settings on GitHub."
exit 1
