# Phase 4 helper: create SSH key pair if needed, then tofu init/validate/plan
# (dev-sized: 1 x t3.medium). Review the plan before running aws-apply.ps1.
$ErrorActionPreference = 'Stop'
$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "User") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "Machine")

$repoRoot = Split-Path $PSScriptRoot -Parent
Set-Location (Join-Path $repoRoot "infra\aws")

$region = (aws configure get region 2>$null)
if (-not $region) { $region = "us-east-1" }
$region = $region.Trim()
Write-Output "REGION=$region"

$account = (aws sts get-caller-identity --query Account --output text).Trim()
Write-Output "ACCOUNT=...$($account.Substring($account.Length - 4))"

$keyPath = Join-Path $env:USERPROFILE ".ssh\openagentops-dev.pem"
$ErrorActionPreference = 'Continue'
aws ec2 describe-key-pairs --key-names openagentops-dev --region $region --query "KeyPairs[0].KeyName" --output text 2>$null | Out-Null
$keyPairExists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = 'Stop'
if (-not $keyPairExists) {
    New-Item -ItemType Directory -Force -Path (Split-Path $keyPath -Parent) | Out-Null
    aws ec2 create-key-pair --key-name openagentops-dev --region $region --query KeyMaterial --output text | Out-File -Encoding ascii $keyPath
    icacls $keyPath /inheritance:r /grant:r "$($env:USERNAME):(R)" | Out-Null
    Write-Output "KEYPAIR_CREATED=$keyPath"
} else {
    Write-Output "KEYPAIR_EXISTS=openagentops-dev local_key_present=$(Test-Path $keyPath)"
}

$ip = (curl.exe -s --max-time 10 https://checkip.amazonaws.com).Trim()
if (-not $ip) { $ip = "0.0.0.0"; Write-Output "WARN public IP detection failed, using 0.0.0.0/0 - restrict admin_cidr manually!" }
Write-Output "ADMIN_CIDR=$ip/32"

tofu init
tofu validate

# Write variables as JSON: PowerShell strips quotes from native-command args,
# which corrupts -var list values like availability_zones.
$workerType = if ($env:WORKER_TYPE) { $env:WORKER_TYPE } else { 't3.medium' }
$tfvars = @{
    region             = $region
    availability_zones = @("${region}a", "${region}b")
    worker_count       = 1
    worker_type        = $workerType
    artifacts_bucket   = "openagentops-artifacts-$account"
    key_name           = "openagentops-dev"
    admin_cidr         = "$ip/32"
}
$tfvars | ConvertTo-Json | Set-Content -Encoding ascii terraform.tfvars.json
Write-Output "WORKER_TYPE=$workerType"
tofu plan -out=tfplan
