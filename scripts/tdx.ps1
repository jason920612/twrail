param([switch]$Token)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Requires Windows PowerShell 7' }
$dir = Join-Path $env:LOCALAPPDATA 'TWRAIL'
$file = Join-Path $dir 'tdx.xml'
if ($Token) {
    if (-not (Test-Path -LiteralPath $file)) { exit 2 }
    try {
        $keys = Import-Clixml -LiteralPath $file
        $body = @{
            grant_type = 'client_credentials'
            client_id = ConvertFrom-SecureString -SecureString $keys.id -AsPlainText
            client_secret = ConvertFrom-SecureString -SecureString $keys.secret -AsPlainText
        }
        $result = Invoke-RestMethod -Method Post -Uri 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token' -Body $body -TimeoutSec 15
        $result | Select-Object access_token,expires_in | ConvertTo-Json -Compress
        exit 0
    } catch { exit 3 }
}
$id = Read-Host 'TDX Client ID' -AsSecureString
$secret = Read-Host 'TDX Client Secret' -AsSecureString
if ($id.Length -eq 0 -or $secret.Length -eq 0) { throw '兩個欄位都需要填寫' }
New-Item -ItemType Directory -Path $dir -Force | Out-Null
@{id=$id;secret=$secret} | Export-Clixml -LiteralPath $file
Write-Host '已加密儲存。TWRAIL 會在需要校正時自動讀取。'


