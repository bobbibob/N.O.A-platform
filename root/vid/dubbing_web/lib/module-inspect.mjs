// #80: разбор .age и манифест зависимостей для окна согласия. Установка — только после confirm.
// requires в module.json (всё необязательно):
//   { "runtimes": {"node": ">=20", "python3": ">=3.10"}, "modules": {"studio": ">=1.0.0"},
//     "packages": [{"manager":"npm","name":"ws","version":"^8"}], "commands": ["ffmpeg"] }
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { zipUnpack, validateManifest, platformProblem } from '/opt/noa/noa-engine/src/modules.js';

export const PERMISSIONS = {
  network: ['Доступ к сети', 'medium'], files: ['Чтение и запись файлов', 'high'], agents: ['Работа с агентами', 'medium'],
  storage: ['Хранилище данных модуля', 'low'], hooks: ['Реакция на события платформы', 'medium'], skills: ['Навыки агентов', 'medium'],
  system: ['Данные о системе', 'low'], shell: ['Запуск команд', 'high'],
  'agent-icon': ['Смена аватарок агентов', 'medium'], 'image-generation': ['Генерация изображений', 'medium'],
};
const ver = s => String(s ?? '').match(/\d+(?:\.\d+){0,2}/)?.[0].split('.').map(Number).concat(0, 0).slice(0, 3) ?? null;
const cmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
export function satisfies(have, range) {
  const h = ver(have); if (!h) return false;
  const r = String(range ?? '').trim(); if (!r || r === '*') return true;
  const w = ver(r); if (!w) return false;
  if (r.startsWith('>=')) return cmp(h, w) >= 0;
  if (r.startsWith('>')) return cmp(h, w) > 0;
  if (r.startsWith('^')) return h[0] === w[0] && cmp(h, w) >= 0;
  if (r.startsWith('~')) return h[0] === w[0] && h[1] === w[1] && cmp(h, w) >= 0;
  return cmp(h, w) === 0;
}
const run = (cmd, args) => new Promise(res => execFile(cmd, args, { timeout: 5000 }, (e, out, err) => res(e ? null : String(out || err))));
export const defaultProbe = {
  async runtime(name) { if (name === 'node') return process.version; const o = await run(name, ['--version']); return o ? o.trim() : null; },
  async command(name) { if (!/^[\w.+-]+$/.test(name)) return false; for (const d of (process.env.PATH || '').split(':')) { try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return true; } catch {} } return false; },
};

export async function inspectAge(buf, { mods, probe = defaultProbe, bundled = null, platformVersion = null } = {}) { // platformVersion: () => 'x.y.z'|null
  // AGE2 must be signature-verified and decrypted without installing. Legacy
  // AGE1 remains on the existing ZIP path. Keep the original artifact bytes in
  // pending so confirmInstall re-verifies AGE2 immediately before installation.
  const opened = await mods.inspectArtifact?.(buf);
  const files = opened?.files ?? zipUnpack(buf);
  if (!files['module.json']) throw new Error('В модуле нет module.json');
  const raw = JSON.parse(files['module.json'].toString());
  const m = validateManifest(raw);
  if (m.entry && !files[m.entry]) throw new Error('Нет файла entry: ' + m.entry);
  const installed = mods.list();
  if (installed.some(x => x.id === m.id && x.builtin)) throw new Error('id занят встроенным модулем: ' + m.id);
  const cur = installed.find(x => x.id === m.id);
  const req = raw.requires ?? {}, needs = [];
  const add = n => needs.push(n);
  if (m.minPlatform) { const pv = typeof platformVersion === 'function' ? platformVersion() : null, pp = platformProblem(m, pv);
    add({ kind: 'platform', name: 'платформа', version: '>=' + m.minPlatform, have: pv, status: pp ? 'conflict' : 'ok', reason: pp ?? 'версия платформы подходит', installable: false }); }
  const rt = { ...(m.entry ? { node: '>=18' } : {}), ...(req.runtimes ?? {}) };
  for (const [name, range] of Object.entries(rt)) {
    const have = await probe.runtime(name);
    add({ kind: 'runtime', name, version: range, have, status: !have ? 'missing' : satisfies(have, range) ? 'ok' : 'conflict',
      reason: !have ? `${name} не найден на сервере` : satisfies(have, range) ? 'уже установлен' : `установлен ${have}, нужен ${range}`, installable: false });
  }
  for (const [id, range] of Object.entries(req.modules ?? {})) {
    const d = installed.find(x => x.id === id);
    add({ kind: 'module', name: id, version: range, have: d?.version ?? null, status: !d ? 'missing' : !satisfies(d.version, range) ? 'conflict' : d.enabled ? 'ok' : 'disabled',
      reason: !d ? 'модуль не установлен' : !satisfies(d.version, range) ? `установлен ${d.version}, нужен ${range}` : d.enabled ? 'уже установлен' : 'установлен, но выключен', installable: false });
  }
  for (const p of req.packages ?? []) {
    const nm = String(p?.name ?? ''); if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(nm) || (p.manager ?? 'npm') !== 'npm') throw new Error('requires.packages: допустим только npm, имя ' + nm);
    const inBundle = Object.keys(files).some(f => f.startsWith(`node_modules/${nm}/`));
    const has = inBundle || (bundled ? await bundled(nm) : false);
    add({ kind: 'package', name: nm, version: p.version ?? '*', have: has ? (inBundle ? 'в пакете' : 'на сервере') : null, status: has ? 'ok' : 'will-install',
      reason: inBundle ? 'входит в файл .age' : has ? 'уже есть на сервере' : 'будет поставлен через npm (без скриптов установки)', installable: true });
  }
  for (const c of req.commands ?? []) {
    const ok = await probe.command(String(c));
    add({ kind: 'command', name: String(c), status: ok ? 'ok' : 'missing', reason: ok ? 'найдена в системе' : 'программа не найдена, поставить должен администратор', installable: false });
  }
  const permissions = m.permissions.map(id => ({ id, label: PERMISSIONS[id]?.[0] ?? id, risk: PERMISSIONS[id]?.[1] ?? 'unknown' }));
  const missing = needs.filter(n => n.status !== 'ok');
  const blockers = needs.filter(n => ['missing', 'conflict'].includes(n.status) && !n.installable).map(n => `${n.kind} ${n.name}: ${n.reason}`);
  const willInstall = needs.filter(n => n.status === 'will-install').map(n => ({ kind: n.kind, name: n.name, version: n.version }));
  const summary = [
    `${m.name} ${m.version}${cur ? ` (обновление с ${cur.version})` : ''}`,
    ...needs.map(n => `${n.status === 'ok' ? '✓' : n.status === 'will-install' ? '↓' : '✗'} ${n.kind} ${n.name}${n.version ? ' ' + n.version : ''} — ${n.reason}`),
    ...permissions.map(p => `Права: ${p.label}`),
  ];
  const fp = opened?.signerKeyId ?? null;
  const publisher = opened ? { fingerprint: fp, trusted: !!opened.trusted, label: opened.own ? 'Своя сеть' : opened.trusted ? 'Доверенный издатель' : 'Неизвестный издатель' }
    : { fingerprint: null, trusted: false, label: 'Старый формат (AGE1), без подписи издателя' };
  const kind = !opened ? 'legacy' : opened.exportPolicy === 'one-time' ? 'one-time' : 'reusable';
  const mode = { kind, label: { legacy: 'Старый формат (AGE1)', 'one-time': 'Одноразовый', reusable: 'Универсальный' }[kind] };
  const needsPublisherConfirm = !!opened && !publisher.trusted;
  const code = blockers.length ? 'blocked' : needsPublisherConfirm ? 'needs-confirm-publisher' : 'ready';
  const text = blockers.length ? 'Установка невозможна: ' + blockers.join('; ')
    : needsPublisherConfirm ? `Издатель ${fp} не в доверенных. Установите, только если знаете, от кого код.` : 'Можно устанавливать.';
  return {
    publisher, mode, transport: opened?.transport ?? 'AGE1-legacy', status: { ok: code !== 'blocked', code, text }, needsPublisherConfirm,
    module: { id: m.id, name: m.name, version: m.version, description: m.description, author: m.author, kind: m.kind, files: Object.keys(files).length,
      size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), hasEntry: !!m.entry },
    update: cur ? { from: cur.version, to: m.version } : null,
    needs, missing, permissions, willInstall, blockers, canInstall: blockers.length === 0, summary,
  };
}

// Хранилище ожидающих подтверждения установок: token -> {buf, manifest}. Хранится только в памяти, TTL 30 мин.
export function createPending({ ttl = 30 * 60e3, now = Date.now } = {}) {
  const m = new Map();
  const gc = () => { for (const [k, v] of m) if (now() - v.at > ttl) m.delete(k); };
  return {
    put(buf, manifest) { gc(); const token = randomBytes(16).toString('hex'); m.set(token, { buf, manifest, at: now() }); return { token, expiresAt: now() + ttl }; },
    peek(token) { gc(); return m.get(token) ?? null; },
    take(token) { gc(); const v = m.get(token); if (v) m.delete(token); return v ?? null; },
    drop(token) { return m.delete(token); },
  };
}
