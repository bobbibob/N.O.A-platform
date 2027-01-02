# Novus Ordo Agentum — отключение доступа агентов к этому Windows-компьютеру. Секретов нет.
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$base = $env:NOA_BASE
function Ask($q) { $a = Read-Host "$q [Enter/Y = да, N = нет]"; return ($a -eq '' -or $a -match '^[YyДд]') }
Write-Host 'Будет сделано (каждый шаг — с подтверждения): удаление Claude Code, скиллов watch/learn и отметки на панели. Node.js не удаляется.'
if (Ask 'Удалить Claude Code (npm rm -g)?') { npm rm -g @anthropic-ai/claude-code }
if (Ask 'Удалить скиллы watch и learn?') { foreach ($s in 'watch','learn') { Remove-Item -Recurse -Force (Join-Path $env:USERPROFILE ".claude\skills\$s") -ErrorAction SilentlyContinue } }
if ($base -and (Ask 'Снять отметку «подключён» на панели?')) {
  try { Invoke-RestMethod -Method Post -Uri "$base/api/pc-access/revoke" -ContentType 'application/json' -Body (@{ os='win' } | ConvertTo-Json) | Out-Null; Write-Host '  ✓ отметка снята' } catch { Write-Host "  не удалось: $($_.Exception.Message)" }
}
Write-Host 'Готово. Вход в аккаунт Claude (выйти): команда  claude /logout  до удаления, либо в настройках аккаунта Claude.'
