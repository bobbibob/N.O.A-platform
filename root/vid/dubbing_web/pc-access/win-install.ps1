# Novus Ordo Agentum — доступ агентов к этому Windows-компьютеру (Claude Code).
# Секретов здесь нет. Каждый шаг спрашивает подтверждение. Можно запускать повторно.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$base = [Environment]::GetEnvironmentVariable('NOA_BASE')
function Say($t) { Write-Host "`n» $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  ✓ $t" -ForegroundColor Green }
function Ask($q) { $a = Read-Host "$q [Enter/Y = да, N = нет]"; return ($a -eq '' -or $a -match '^[YyДд]') }

Write-Host "Установщик доступа агентов к этому компьютеру. Будет сделано (каждый шаг — с вашего подтверждения):"
Write-Host "  1) Node.js LTS через winget (если его нет)"
Write-Host "  2) Claude Code: npm install -g @anthropic-ai/claude-code"
Write-Host "  3) Скиллы watch/learn с панели в $env:USERPROFILE\.claude\skills"
Write-Host "  4) Отметка «подключён» на панели (только ОС, архитектура, версия)"
Write-Host "  5) Вход в ваш аккаунт Claude в браузере"
if (-not (Ask 'Продолжить?')) { Write-Host 'Отменено.'; exit 1 }

Say 'Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host 'Нет winget. Установите Node.js LTS с nodejs.org и запустите установщик снова.'; exit 1 }
  if (-not (Ask 'Установить Node.js LTS через winget?')) { Write-Host 'Без Node.js продолжить нельзя.'; exit 1 }
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) { Write-Host "winget завершился с ошибкой ($LASTEXITCODE)."; exit 1 }
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js установлен, но не виден в этом окне. Закройте окно и запустите установщик ещё раз.'; exit 1 }
}
Ok "Node $(node -v)"

Say 'Claude Code'
if (Ask 'Установить/обновить Claude Code (npm install -g)?') {
  npm install -g @anthropic-ai/claude-code
  if ($LASTEXITCODE -ne 0) { Write-Host "npm install завершился с ошибкой ($LASTEXITCODE)."; exit 1 }
  Ok 'Claude Code установлен'
} else { Write-Host 'Пропущено.' }

Say 'Скиллы с панели'
if ($base -and (Ask 'Скачать скиллы watch и learn?')) {
  $dir = Join-Path $env:USERPROFILE '.claude\skills'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  foreach ($s in 'watch','learn') {
    if (-not (Test-Path (Join-Path $dir $s))) {
      try {
        $tmp = Join-Path $env:TEMP "noa-$s.tgz"
        Invoke-WebRequest -UseBasicParsing "$base/api/pc-access/skills/$s.tgz" -OutFile $tmp
        tar -xzf $tmp -C $dir
        $rc = $LASTEXITCODE; Remove-Item $tmp -Force -ErrorAction SilentlyContinue
        if ($rc -ne 0) { throw "tar вернул код $rc" }
        Ok "скилл $s"
      } catch { Write-Host "  скилл $s пропущен: $($_.Exception.Message)" }
    }
  }
}

Say 'Отметка на панели'
if ($base -and (Ask 'Отправить на панель отметку «подключён» (ОС, архитектура, версия)?')) {
  try {
    $arch = $env:PROCESSOR_ARCHITECTURE
    Invoke-RestMethod -Method Post -Uri "$base/api/pc-access/ping" -ContentType 'application/json' -Body (@{ os='win'; arch=$arch; version='1' } | ConvertTo-Json) | Out-Null
    Ok 'готово'
  } catch { Write-Host "  не удалось: $($_.Exception.Message)" }
}

Say 'Вход в аккаунт Claude'
Write-Host '  Подтвердите вход в окне браузера. Каждое действие Claude Code запрашивает подтверждение.'
if (Ask 'Запустить claude сейчас?') {
  if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Write-Host 'Команда claude не найдена. Закройте окно, откройте новое и запустите claude.'; exit 1 }
  claude
}
