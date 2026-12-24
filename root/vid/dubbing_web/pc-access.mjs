// Доступ агентов к ПК пользователя: установщик отдаётся с панели, секретов в нём нет.
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const SKILLS = { watch: '/root/.claude/skills/watch', learn: '/root/.claude/skills/learn' };
const COMMON_NOTE = 'Каждое действие агента подтверждает сам Claude Code; установщик спрашивает подтверждение на каждом шаге.';
export const PLATFORMS = {
  mac: { ready: true },
  win: { ready: true, name: 'Windows', file: 'win/installer.cmd', uninstall: 'win/uninstaller.cmd', note: COMMON_NOTE,
    steps: ['Нажми «Скачать установщик» — файл сохранится в «Загрузки».', 'Дважды щёлкни файл. Если Windows предупредит (SmartScreen) — «Подробнее» → «Выполнить в любом случае».', 'В окне отвечай Enter на каждый шаг и подтверди вход в аккаунт Claude в браузере.'] },
  linux: { ready: true, name: 'Linux', file: 'linux/installer.sh', uninstall: 'linux/uninstaller.sh', note: COMMON_NOTE,
    steps: ['Нажми «Скачать установщик» — файл сохранится в «Загрузки».', 'В терминале: bash ~/Загрузки/NovusOrdoAgentum-Linux.sh', 'Отвечай Enter на каждый шаг (sudo не нужен, если выбрать nvm) и подтверди вход в аккаунт Claude.'] },
  android: { ready: true, name: 'Android (Termux)', command: true, uninstall: 'android-uninstall.sh', note: 'Ограничение: Termux — текстовый терминал; агент видит только файлы Termux и (после termux-setup-storage) общую память, другими приложениями управлять не может.',
    steps: ['Установи Termux из F-Droid (версия из Google Play устарела).', 'Нажми «Скопировать команду» и вставь её в Termux.', 'Отвечай Enter на каждый шаг и подтверди вход в аккаунт Claude.'] },
};
export const OS_NAMES = ['mac', 'win', 'linux', 'android'];
// pc-detect-os begin
function detectOs(ua) {
  ua = String(ua || '').toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/mac/.test(ua)) return 'mac';
  if (/win/.test(ua)) return 'win';
  if (/linux|x11|cros/.test(ua)) return 'linux';
  return 'other';
}
// pc-detect-os end
export { detectOs };
const SECRET_NAMES = ['.env', '.env.*', '*.key', '*.pem', '*.secret', 'credentials*', '.git'];

export function baseFromRequest(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

export function installerCommand(base) {
  if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(base)) throw new Error('bad base');
  return `#!/bin/bash
# Novus Ordo Agentum — установщик доступа агентов к этому Mac.
# Скачивает актуальный установщик с панели и запускает его. Секретов здесь нет.
export NOA_BASE='${base}'
echo "Novus Ordo Agentum: загружаю установщик с $NOA_BASE"
tmp="$(mktemp -t noa-install).sh"
curl -fsSL "$NOA_BASE/api/pc-access/mac-install.sh" -o "$tmp" || { echo "Не удалось скачать установщик"; read -r -p "Enter для выхода"; exit 1; }
/bin/bash "$tmp"; code=$?
rm -f "$tmp"
read -r -p "Готово (код $code). Нажми Enter, чтобы закрыть окно"
`;
}

export function skillTarball(name) {
  const dir = SKILLS[name];
  if (!dir) return null;
  const args = ['-czh', '-C', path.dirname(dir), ...SECRET_NAMES.flatMap(n => ['--exclude', n]), path.basename(dir)];
  return spawn('tar', args, { stdio: ['ignore', 'pipe', 'ignore'] });
}

const FIELDS = { os: /^(mac|win|linux|android)$/, version: /^[0-9A-Za-z._-]{1,32}$/, arch: /^[0-9A-Za-z_-]{1,16}$/ };
export function cleanPing(body) {
  const out = {};
  for (const [k, re] of Object.entries(FIELDS)) {
    const v = String(body?.[k] ?? '');
    if (!re.test(v)) { if (k === 'os') return null; continue; }
    out[k] = v;
  }
  return out;
}

export function createStore(file) {
  return {
    async get() { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return {}; } },
    async ping(body, now = new Date()) {
      const p = cleanPing(body); if (!p) return null;
      const cur = await this.get();
      cur[p.os] = { ...p, at: now.toISOString() };
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(cur), { mode: 0o600 });
      return cur[p.os];
    },
    async revoke(os) {
      if (!OS_NAMES.includes(os)) return false;
      const cur = await this.get();
      if (!(os in cur)) return true;
      delete cur[os];
      await writeFile(file, JSON.stringify(cur), { mode: 0o600 });
      return true;
    },
  };
}

const checkBase = base => { if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(base)) throw new Error('bad base'); return base; };

export function installerWin(base, kind = 'install') {
  checkBase(base);
  const script = kind === 'uninstall' ? 'win-uninstall.ps1' : 'win-install.ps1';
  return ['@echo off', 'chcp 65001 >nul',
    'rem Novus Ordo Agentum - доступ агентов к этому Windows-компьютеру. Секретов здесь нет.',
    `set "NOA_BASE=${base}"`,
    'echo Novus Ordo Agentum: загружаю скрипт с %NOA_BASE%',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$f=Join-Path $env:TEMP 'noa-${script}'; try { Invoke-WebRequest -UseBasicParsing '%NOA_BASE%/api/pc-access/${script}' -OutFile $f } catch { Write-Host 'Не удалось скачать скрипт'; exit 1 }; & $f; Remove-Item $f -Force -ErrorAction SilentlyContinue"`,
    'echo.', 'pause', ''].join('\r\n');
}

export function installerLinux(base, kind = 'install') {
  checkBase(base);
  const script = kind === 'uninstall' ? 'linux-uninstall.sh' : 'linux-install.sh';
  return `#!/bin/bash
# Novus Ordo Agentum — доступ агентов к этому Linux-компьютеру. Секретов здесь нет.
export NOA_BASE='${base}'
echo "Novus Ordo Agentum: загружаю скрипт с $NOA_BASE"
tmp="$(mktemp -t noa-XXXXXX).sh"
curl -fsSL "$NOA_BASE/api/pc-access/${script}" -o "$tmp" || { echo "Не удалось скачать скрипт"; exit 1; }
/bin/bash "$tmp"; code=$?
rm -f "$tmp"
echo "Готово (код $code)."
`;
}

const FILES = {
  'win-install.ps1': ['text/plain', true], 'win-uninstall.ps1': ['text/plain', true],
  'linux-install.sh': ['text/x-shellscript'], 'linux-uninstall.sh': ['text/x-shellscript'],
  'android-install.sh': ['text/x-shellscript'], 'android-uninstall.sh': ['text/x-shellscript'],
};
const GEN = {
  'win/installer.cmd': ['NovusOrdoAgentum-Windows.cmd', 'application/octet-stream', b => installerWin(b)],
  'win/uninstaller.cmd': ['NovusOrdoAgentum-Windows-Uninstall.cmd', 'application/octet-stream', b => installerWin(b, 'uninstall')],
  'linux/installer.sh': ['NovusOrdoAgentum-Linux.sh', 'application/x-sh', b => installerLinux(b)],
  'linux/uninstaller.sh': ['NovusOrdoAgentum-Linux-Uninstall.sh', 'application/x-sh', b => installerLinux(b, 'uninstall')],
};

// Маршруты новых платформ (Mac-маршруты остаются в server.mjs без изменений). true — запрос обработан.
export async function handle(req, res, pathname, { dir, send, readBody, store, base }) {
  const sub = pathname.replace(/^\/api\/pc-access\//, '');
  if (req.method === 'POST' && sub === 'revoke') {
    const b = await readBody(req).catch(() => null);
    return (await store.revoke(String(b?.os ?? ''))) ? send(res, 200, { ok: true }) : send(res, 400, { error: 'Некорректная платформа.' }), true;
  }
  if (req.method !== 'GET') return false;
  const gen = Object.hasOwn(GEN, sub) && GEN[sub];
  if (gen) {
    if (!base) return send(res, 400, { error: 'Не удалось определить адрес панели.' }), true;
    const body = gen[2](base);
    res.writeHead(200, { 'Content-Type': `${gen[1]}; charset=utf-8`, 'Content-Disposition': `attachment; filename="${gen[0]}"`, 'Cache-Control': 'no-store' });
    return res.end(sub.endsWith('.cmd') ? Buffer.from(body, 'utf8') : body), true;
  }
  const f = Object.hasOwn(FILES, sub) && FILES[sub];
  if (f) {
    const text = await readFile(path.join(dir, sub), 'utf8');
    res.writeHead(200, { 'Content-Type': `${f[0]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
    return res.end(f[1] ? '\ufeff' + text : text), true;
  }
  return false;
}
