# N.O.A для Windows (PowerShell 5.1+). Первый выбор: VPS (SSH) или этот компьютер (через Docker Desktop).
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Target vps|local] [-Ssh user@host] [-Net noa] [-Port 3080] [-Check]
param([string]$Target = "", [string]$Ssh = "", [string]$Net = "noa", [int]$Port = 3080, [string[]]$HostName = @(), [switch]$Check)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if ($Net -notmatch '^[A-Za-z0-9_-]+$') { throw "Имя сети: только латиница, цифры, - и _" }
if (-not $Target) {
  if ([Environment]::UserInteractive -and -not $Check) {
    Write-Host "Куда ставить N.O.A?"; Write-Host "  1) VPS (SSH)"; Write-Host "  2) Этот компьютер"
    $a = Read-Host "Выбор [1/2]"
    if ($a -eq "1") { $Target = "vps" } elseif ($a -eq "2") { $Target = "local" } else { throw "Нужно 1 или 2" }
  } else { throw "Укажите -Target vps -Ssh user@host или -Target local" }
}
switch ($Target) {
  "vps" {
    if (-not $Ssh) { $Ssh = Read-Host "SSH-адрес сервера (user@host)" }
    if ($Ssh -notmatch '^[A-Za-z0-9_.@:-]+$') { throw "Недопустимый SSH-адрес" }
    $hostArgs = ($HostName | ForEach-Object { "--host $_" }) -join " "
    $remote = "$Net --target local --port $Port $hostArgs".Trim()
    if ($Check) { Write-Host "CHECK: vps ok, ssh $Ssh -> sh install.sh $remote"; exit 0 }
    if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { throw "Не найден ssh (Параметры -> Приложения -> Дополнительные компоненты -> OpenSSH Client)" }
    if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { throw "Не найден tar" }
    $pkg = Join-Path $env:TEMP "noa-pkg.tgz"
    tar -czf $pkg -C $PSScriptRoot .
    scp $pkg "${Ssh}:/tmp/noa-pkg.tgz"
    if ($LASTEXITCODE -ne 0) { throw "Не удалось скопировать пакет на сервер" }
    ssh $Ssh "rm -rf /tmp/noa-pkg && mkdir -p /tmp/noa-pkg && tar -C /tmp/noa-pkg -xzf /tmp/noa-pkg.tgz && cd /tmp/noa-pkg && sh install.sh $remote"
    if ($LASTEXITCODE -ne 0) { throw "Установка на VPS завершилась с ошибкой ($LASTEXITCODE)" }
  }
  "local" {
    $docker = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $docker) {
      Write-Host "Для режима «этот компьютер» нужен Docker Desktop: https://www.docker.com/products/docker-desktop/"
      if ($Check) { Write-Host "CHECK: docker не найден (это нормально для проверки)"; exit 0 }
      exit 1
    }
    if ($Check) { Write-Host "CHECK: local ok, docker найден, net=$Net port=$Port"; exit 0 }
    docker build -t "noa-$Net" --build-arg "NET=$Net" .
    docker rm -f "noa-$Net" 2>$null | Out-Null
    docker run -d --name "noa-$Net" --restart unless-stopped -p "127.0.0.1:${Port}:3080" -v "noa-$Net-cfg:/root/.config/noa" -v "noa-$Net-home:/root/.noa" -v "noa-$Net-status:/opt/noa/status" "noa-$Net"
    Write-Host "Готово. Откройте http://127.0.0.1:$Port/ — запустится мастер первичной настройки."
  }
  default { throw "-Target: vps или local" }
}
