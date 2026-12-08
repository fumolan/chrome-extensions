param([string]$Origin = "")
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$hostBat = Join-Path $PSScriptRoot "lc_engine_host.bat"
if (-not $Origin) {
  $extPath = (Resolve-Path (Join-Path $root "extension")).Path.TrimEnd("\")
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($extPath))
  $id = -join ($bytes[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
  $Origin = "chrome-extension://$id/"
}
if (-not $Origin.EndsWith("/")) { $Origin = "$Origin/" }
$manifest = @{
  name = "com.lanchat.host"
  description = "LAN Chat network engine"
  path = $hostBat
  type = "stdio"
  allowed_origins = @($Origin)
} | ConvertTo-Json
$dir = Join-Path $env:LOCALAPPDATA "LanChat"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$mp = Join-Path $dir "com.lanchat.host.json"
$manifest | Out-File -FilePath $mp -Encoding utf8
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.lanchat.host" /ve /t REG_SZ /d "$mp" /f | Out-Null
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.lanchat.host" /ve /t REG_SZ /d "$mp" /f | Out-Null
Write-Host ""
Write-Host "OK. Engine registered for Chrome and Edge."
Write-Host "Allowed extension: $Origin"
Write-Host "Manifest file    : $mp"
Write-Host "Restart Chrome/Edge completely."
