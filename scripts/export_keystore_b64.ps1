$Keystore = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) "keystore\auto-minder.jks"
if (-not (Test-Path $Keystore)) {
    Write-Error "Keystore not found: $Keystore. Run scripts/build_apk.ps1 first."
    exit 1
}
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Keystore))
Set-Clipboard -Value $b64
Write-Host "[OK] ANDROID_KEYSTORE_BASE64 copied to clipboard ($($b64.Length) chars)."
Write-Host "Paste it into GitHub repo Settings -> Secrets and variables -> Actions -> ANDROID_KEYSTORE_BASE64"
