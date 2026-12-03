param([Parameter(Mandatory = $true)][string]$KeyPathBase64)

$ErrorActionPreference = 'Stop'
$keyPath = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($KeyPathBase64))

Write-Host 'CNHCAR SSH Agent 設定' -ForegroundColor Cyan
Write-Host '這個視窗會保持開啟，方便你輸入私鑰密碼。' -ForegroundColor Gray
Write-Host "私鑰路徑：$keyPath"

try {
    if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
        throw "找不到私鑰檔案：$keyPath"
    }

    $agent = Get-Service -Name ssh-agent -ErrorAction Stop
    $startupMode = (Get-CimInstance Win32_Service -Filter "Name='ssh-agent'").StartMode
    if ($startupMode -eq 'Disabled') {
        Set-Service -Name ssh-agent -StartupType Manual
    }
    if ($agent.Status -ne 'Running') {
        Start-Service -Name ssh-agent
        (Get-Service -Name ssh-agent).WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
    }

    Write-Host "`n請在下方輸入私鑰密碼（如果有設定）：" -ForegroundColor Yellow
    & ssh-add $keyPath
    if ($LASTEXITCODE -ne 0) {
        throw 'ssh-add 無法載入這把私鑰。請確認密碼及私鑰格式。'
    }

    Write-Host "`n目前載入的金鑰：" -ForegroundColor Green
    & ssh-add -l
    if ($LASTEXITCODE -ne 0) { throw 'Agent 已啟動，但目前沒有成功載入金鑰。' }
    Write-Host "`n完成。管理中心仍會使用設定欄位指定的私鑰路徑。" -ForegroundColor Green
} catch {
    Write-Host "`n設定失敗：$($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ''
Read-Host '按 Enter 關閉此視窗' | Out-Null
