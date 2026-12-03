$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ManagerUrl = 'http://127.0.0.1:4178'
$BrowserJob = $null
$StartupError = $null
$LocationPushed = $false

try {
    Push-Location $ProjectRoot
    $LocationPushed = $true

    $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 4178 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        $process = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
        $processDescription = if ($process) { "$($process.ProcessName) (PID $($process.Id))" } else { "PID $($listener.OwningProcess)" }
        throw "連接埠 4178 已被 $processDescription 使用。請先停止舊的本機管理中心，再重新執行本腳本。"
    }

    Write-Host '正在建置本機管理中心…' -ForegroundColor Cyan
    & npm.cmd --prefix frontend run build:local-manager
    if ($LASTEXITCODE -ne 0) { throw "前端建置失敗（exit code $LASTEXITCODE）。" }

    $BrowserJob = Start-Job -ArgumentList $ManagerUrl -ScriptBlock {
        param($url)
        $deadline = (Get-Date).AddSeconds(45)
        while ((Get-Date) -lt $deadline) {
            try {
                $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
                if ($response.StatusCode -eq 200) {
                    Start-Process $url
                    return '已在瀏覽器開啟本機管理中心。'
                }
            } catch { }
            Start-Sleep -Milliseconds 500
        }
        throw '等待本機管理中心啟動逾時。'
    }

    Write-Host "正在啟動本機管理中心：$ManagerUrl" -ForegroundColor Green
    Write-Host '此視窗會持續顯示服務訊息。按 Ctrl+C 停止管理中心。' -ForegroundColor Yellow
    & npm.cmd --prefix backend run manager:local
    if ($LASTEXITCODE -ne 0) { throw "本機管理中心已停止（exit code $LASTEXITCODE）。" }
} catch {
    $StartupError = $_.Exception.Message
    Write-Host "`n本機管理中心啟動失敗：$StartupError" -ForegroundColor Red
} finally {
    if ($BrowserJob) {
        if ($BrowserJob.State -eq 'Running') { Stop-Job $BrowserJob -ErrorAction SilentlyContinue }
        Remove-Job $BrowserJob -Force -ErrorAction SilentlyContinue
    }
    if ($LocationPushed) { Pop-Location }
}

if ($StartupError) {
    Read-Host '錯誤已保留在畫面上；按 Enter 關閉此視窗'
}
