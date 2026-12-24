// .th — контейнер тем оформления платформы: тот же ZIP, что и .age (packAge/unpackAge из age.mjs), но свой манифест
// theme.json + theme.inf (человекочитаемая справка) + подпись ed25519. Тема НЕ содержит исполняемого кода: только
// цветовые переменные, CSS (проверяется фильтром ниже) и картинки/шрифты. Логотип платформы тема менять не может.
import { createPublicKey, sign, verify } from 'node:crypto';
import { packAge, unpackAge, sha256, keyFingerprint } from '../age.mjs';

export const TH_FORMAT = 1;
export const TH_LIMITS = { entries: 200, file: 5 * 1024 * 1024, total: 20 * 1024 * 1024, ratio: 100, css: 256 * 1024 };
// Переменные, которые читает оформление страницы (см. matrix-page.css / light). Значения — только цвета.
export const THEME_VARS = ['--ink', '--muted', '--line', '--green', '--soft', '--paper', '--surface', '--accent-ink', '--mx-accent', '--mx-card', '--mx-card2', '--panel-bg', '--text-color'];
const ASSET_EXT = { '.png': [0x89, 0x50, 0x4e, 0x47], '.jpg': [0xff, 0xd8, 0xff], '.jpeg': [0xff, 0xd8, 0xff], '.webp': [0x52, 0x49, 0x46, 0x46], '.gif': [0x47, 0x49, 0x46, 0x38], '.woff2': [0x77, 0x4f, 0x46, 0x32] };
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.\s,%\/]+\)|hsla?\(\s*[\d.\s,%deg\/]+\))$/;
const FIXED = new Set(['theme.json', 'theme.inf', 'theme.sig', 'signer.pub']);
const fail = (code, message) => Object.assign(new Error(message), { code });
const canon = value => JSON.stringify(value, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));
const extOf = name => (name.match(/\.[A-Za-z0-9]+$/) || [''])[0].toLowerCase();

// Фильтр CSS: тема не может ни тянуть внешние ресурсы, ни исполнять код, ни трогать логотип платформы (решение владельца 6.10.2026).
export function checkCss(css, assets = new Set()) {
  const text = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  if (Buffer.byteLength(css) > TH_LIMITS.css) throw fail('CSS_SIZE', 'CSS темы больше 256 КБ.');
  if (/@import|@charset|@namespace|<\s*\/?\s*(style|script)|expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding/i.test(text)) throw fail('CSS_FORBIDDEN', 'В CSS запрещены @import, скрипты, expression и подобное.');
  if (/\\[0-9a-f]{1,6}/i.test(text)) throw fail('CSS_ESCAPE', 'CSS-экранирование (\\xx) запрещено: так обходят фильтр.');
  if (/platform-logo|nolg|logo-seal|logo3d|logo-guard|brand|noa-avatar/i.test(text)) throw fail('CSS_LOGO', 'Тема не может обращаться к логотипу платформы (/opt/noa/brand).');
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    const u = m[2].trim().replace(/^\.\//, '');
    if (!/^assets\/[A-Za-z0-9_\-\/.]+$/.test(u) || u.includes('..') || !assets.has(u)) throw fail('CSS_URL', `url(${m[2]}) допустим только на файл из assets/ внутри темы.`);
  }
  if (/url\s*\(/i.test(text.replace(/url\(\s*(['"]?)[^'")]*\1\s*\)/gi, ''))) throw fail('CSS_URL', 'Некорректный url() в CSS.');
  if (/@font-face/i.test(text) && /src\s*:[^;}]*(https?:|\/\/|data:)/i.test(text)) throw fail('CSS_URL', 'Шрифты — только из assets/.');
  return true;
}

// theme.inf — простой INI: [Theme] Name/Id/Version/Author/Contact/License/Base/Description. Должен совпадать с theme.json.
export function parseInf(text) {
  const out = {}; let section = '';
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line[0] === ';' || line[0] === '#') continue;
    const s = /^\[([A-Za-z]+)\]$/.exec(line); if (s) { section = s[1]; continue; }
    const kv = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line); if (kv && section === 'Theme') out[kv[1]] = kv[2];
  }
  return out;
}
export const renderInf = m => ['[Theme]', `Name=${m.title}`, `Id=${m.id}`, `Version=${m.version}`, `Base=${m.base}`, `Author=${m.author || ''}`, `Contact=${m.contact || ''}`, `License=${m.license || ''}`, `Description=${String(m.description || '').replace(/\r?\n/g, ' ')}`, ''].join('\r\n');

function checkManifest(m, entries) {
  if (m.format !== TH_FORMAT) throw fail('FORMAT', `Неподдерживаемая версия формата .th: ${m.format}`);
  if (m.kind !== 'theme') throw fail('BAD_MANIFEST', 'kind должен быть theme.');
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(m.id || '')) throw fail('BAD_MANIFEST', 'Некорректный id.');
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) throw fail('BAD_MANIFEST', 'Версия должна быть вида 1.2.3.');
  if (typeof m.title !== 'string' || !m.title.trim() || m.title.length > 60) throw fail('BAD_MANIFEST', 'title: до 60 символов.');
  if (!['dark', 'light'].includes(m.base)) throw fail('BAD_MANIFEST', 'base: dark или light.');
  if (m.vars !== undefined) {
    if (!m.vars || typeof m.vars !== 'object' || Array.isArray(m.vars)) throw fail('BAD_MANIFEST', 'vars: объект.');
    for (const [k, v] of Object.entries(m.vars)) { if (!THEME_VARS.includes(k)) throw fail('BAD_VAR', `Переменная ${k} не поддерживается.`); if (typeof v !== 'string' || !COLOR.test(v.trim())) throw fail('BAD_VAR', `${k}: нужен цвет (#hex, rgb(), hsl()).`); }
  }
  if (!entries.has('preview.png')) throw fail('NO_PREVIEW', 'Нужен preview.png (миниатюра темы).');
  if (m.css !== undefined && (typeof m.css !== 'string' || !entries.has(m.css) || !m.css.endsWith('.css'))) throw fail('BAD_MANIFEST', 'css: путь к .css внутри архива.');
  const assets = new Set();
  for (const [name, data] of entries) {
    if (FIXED.has(name) || name === m.css) continue;
    if (name !== 'preview.png' && !name.startsWith('assets/')) throw fail('BAD_PATH', `Файл ${name}: картинки и шрифты — только в assets/ (и preview.png).`);
    const magic = ASSET_EXT[extOf(name)]; if (!magic) throw fail('BAD_TYPE', `Тип файла не разрешён: ${name} (png, jpg, webp, gif, woff2; svg запрещён).`);
    if (!magic.every((b, i) => data[i] === b)) throw fail('BAD_TYPE', `Содержимое ${name} не совпадает с расширением.`);
    assets.add(name);
  }
  if (m.css) checkCss(entries.get(m.css).toString('utf8'), assets);
  return assets;
}

// files: [{name,data}] (theme.css, assets/*, preview.png). key — { publicKey (base64 spki der), privateKey (KeyObject) } как в age-tool.
export function buildTheme({ manifest, files, key }) {
  const list = Object.fromEntries(files.map(f => [f.name, sha256(Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data))]));
  const full = { ...manifest, format: TH_FORMAT, kind: 'theme', files: list, ...(key ? { signer: keyFingerprint(key.publicKey) } : {}) };
  const entries = new Map(files.map(f => [f.name, Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data)]));
  checkManifest(full, entries);
  const out = [{ name: 'theme.json', data: JSON.stringify(full, null, 2) }, { name: 'theme.inf', data: renderInf(full) }, ...files];
  if (key) out.push({ name: 'theme.sig', data: sign(null, Buffer.from(canon(full)), key.privateKey).toString('base64') }, { name: 'signer.pub', data: key.publicKey });
  return packAge(out);
}

// Разбор без применения: манифест, хеши, подпись, inf, CSS. Бросает ошибку с code при любом нарушении.
export function inspectTheme(buf, { trusted = new Set() } = {}) {
  const entries = unpackAge(buf, TH_LIMITS);
  const raw = entries.get('theme.json'); if (!raw) throw fail('NO_MANIFEST', 'В архиве нет theme.json.');
  let manifest; try { manifest = JSON.parse(raw.toString('utf8')); } catch { throw fail('BAD_MANIFEST', 'theme.json не читается.'); }
  const body = new Map([...entries].filter(([n]) => !FIXED.has(n)));
  for (const [name, hash] of Object.entries(manifest.files || {})) { const d = entries.get(name); if (!d) throw fail('MISSING', `Нет файла ${name}`); if (sha256(d) !== hash) throw fail('HASH', `Хеш не совпал: ${name}`); }
  for (const name of body.keys()) if (!(name in (manifest.files || {}))) throw fail('EXTRA', `Лишний файл вне манифеста: ${name}`);
  checkManifest(manifest, body);
  const inf = entries.get('theme.inf'); if (!inf) throw fail('NO_INF', 'В архиве нет theme.inf.');
  const i = parseInf(inf.toString('utf8'));
  if (i.Id !== manifest.id || i.Version !== manifest.version || i.Name !== manifest.title) throw fail('INF_MISMATCH', 'theme.inf не совпадает с theme.json (Id/Version/Name).');
  let signature = { signed: false, trusted: false, signer: null };
  const pub = entries.get('signer.pub')?.toString('utf8').trim(), sig = entries.get('theme.sig');
  if (pub && sig) {
    let ok = false; try { ok = verify(null, Buffer.from(canon(manifest)), createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig.toString('utf8'), 'base64')); } catch {}
    if (!ok || manifest.signer !== keyFingerprint(pub)) throw fail('SIGNATURE', 'Подпись не сходится.');
    signature = { signed: true, trusted: trusted.has(keyFingerprint(pub)), signer: keyFingerprint(pub) };
  }
  return { manifest, entries: body, signature, inf: i };
}

// Экспорт: текущее оформление (переменные, CSS, картинки) -> .th. Импорт — inspectTheme + установка; обратный разбор — unpackTheme.
export function exportTheme({ id, title, version = '1.0.0', base = 'dark', author = '', contact = '', license = '', description = '', vars = {}, css = '', assets = [], preview, key }) {
  const files = [{ name: 'preview.png', data: preview }, ...assets.map(a => ({ name: a.name.startsWith('assets/') ? a.name : 'assets/' + a.name, data: a.data }))];
  const manifest = { id, title, version, base, author, contact, license, description, vars, requires: { core: 1 } };
  if (css) { manifest.css = 'theme.css'; files.push({ name: 'theme.css', data: css }); }
  return buildTheme({ manifest, files, key });
}
// Для редактирования/форка: проверенный разбор -> { manifest, css, assets:[{name,data}], preview }.
export function unpackTheme(buf, opts) {
  const r = inspectTheme(buf, opts), m = r.manifest;
  return { manifest: m, css: m.css ? r.entries.get(m.css).toString('utf8') : '', preview: r.entries.get('preview.png'), assets: [...r.entries].filter(([n]) => n.startsWith('assets/')).map(([name, data]) => ({ name, data })), signature: r.signature };
}
