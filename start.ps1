param(
    [switch]$NoBrowser,
    [switch]$StopOnly
)

$ErrorActionPreference = 'Stop'
try {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

$ProjectName = 'next-movie'
$OpenUrl = 'http://localhost:3001'
$ProjectDir = $PSScriptRoot
. (Join-Path (Split-Path -Parent $ProjectDir) '.araclar\launcher-common.ps1')

try {
    Write-Host "=== $ProjectName ===" -ForegroundColor Cyan

    Stop-PortProcess -Port 3001
    if ($StopOnly) {
        Write-Host "[OK] $ProjectName durduruldu (Port: 3001)." -ForegroundColor Green
        exit 0
    }

    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { throw "Node.js bulunamadi. Lutfen Node.js kurun." }
    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npmCmd) { throw "npm.cmd bulunamadi. Lutfen Node.js / npm kurulumunu kontrol edin." }

    if ((Test-Path -LiteralPath (Join-Path $ProjectDir 'package.json')) -and -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'node_modules'))) {
        Write-Host "[Kurulum] node_modules eksik; npm install calistiriliyor..." -ForegroundColor Yellow
        Push-Location $ProjectDir
        try {
            & $npmCmd.Source install
            if ($LASTEXITCODE -ne 0) { throw "npm install basarisiz oldu (Cikis kodu: $LASTEXITCODE)." }
        } finally { Pop-Location }
    }

    $lockFile = Join-Path $ProjectDir '.next\dev\lock'
    if (Test-Path -LiteralPath $lockFile) {
        Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
    }

    $nextBin = Join-Path $ProjectDir 'node_modules\next\dist\bin\next'
    $startCmd = if (Test-Path -LiteralPath $nextBin) {
        "`"$($nodeCmd.Source)`" `"$nextBin`" dev -p 3001 -H 127.0.0.1"
    } else {
        "call `"$($npmCmd.Source)`" run dev"
    }

    $svc = @{
        Name         = 'Next Movie Frontend'
        Port         = 3001
        WorkDir      = $ProjectDir
        HealthUrl    = 'http://127.0.0.1:3001/'
        TimeoutSec   = 60
        StartCommand = $startCmd
    }

    $item = Start-HiddenService -Service $svc
    Write-Host "[Bekleniyor] $($svc.Name) port kontrolu (127.0.0.1:3001)..." -ForegroundColor Cyan
    Wait-ServiceReady -Name $svc.Name -Port $svc.Port -TcpOnly -TimeoutSec $svc.TimeoutSec -WrapperProcess $item.Process -LogFile $item.LogFile
    Write-Host "[Hazir] $($svc.Name) -> $OpenUrl" -ForegroundColor Green

    if (-not $NoBrowser) {
        Write-Host "[Tarayici] Aciliyor: $OpenUrl" -ForegroundColor Cyan
        Start-Process $OpenUrl
    }
    exit 0
} catch {
    Write-Host "[HATA] $($_.Exception.Message)" -ForegroundColor Red
    if (-not $NoBrowser -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
        try { $null = Read-Host 'Cikmak icin Enter tusuna basin' } catch {}
    }
    exit 1
}
