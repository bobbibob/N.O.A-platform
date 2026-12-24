// Раздачи на двух языках (владелец 29.11 через координатора): @halyava_mercado — RU, @GratisNoMercadoLivre — PT-BR.
// При создании раздачи модель переводит название, вариант и условия: в PT-версии нет кириллицы, в RU — она есть.
// Модель — `claude -p` без инструментов (подписка, токен из claude-oauth-token-2), как в teach-web.mjs.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const CYR = /[Ѐ-ӿ]/;
export const hasCyr = (s) => CYR.test(String(s ?? ''));

function serverEnv() {
  let token = '';
  try { token = readFileSync(process.env.CLAUDE_OAUTH_TOKEN_FILE || '/root/.config/noa/claude-oauth-token-2', 'utf8').trim(); } catch {}
  return { PATH: process.env.PATH, HOME: '/root', CLAUDE_CONFIG_DIR: '/root/.claude', ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) };
}

export const claudeHaiku = (prompt, { bin = process.env.CLAUDE_BIN || '/root/.local/bin/claude', timeoutMs = 90_000 } = {}) => new Promise((resolve, reject) => {
  const p = spawn(bin, ['-p', '--model', 'claude-haiku-4-5-20251001', '--strict-mcp-config', '--tools', '', '--max-turns', '1'], { stdio: ['pipe', 'pipe', 'pipe'], env: serverEnv() });
  let out = '', err = ''; const t = setTimeout(() => { p.kill(); reject(new Error('модель не ответила вовремя')); }, timeoutMs);
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('error', (e) => { clearTimeout(t); reject(e); });
  p.on('close', (c) => { clearTimeout(t); c === 0 && out.trim() ? resolve(out.trim()) : reject(new Error((err.trim() || out.trim()).slice(0, 200) || 'пустой ответ модели')); });
  p.stdin.end(prompt);
});

// Проверка готовых текстов (и перевода модели, и ручной правки на портале). Возвращает текст ошибки или null.
export function checkTexts(t, src = {}) {
  if (!t.title_ru || !hasCyr(t.title_ru)) return 'название RU: нужен текст по-русски';
  if (src.variant && !t.variant_ru) return 'вариант RU: пусто';
  if (src.terms) {
    if (!t.terms_ru || !hasCyr(t.terms_ru)) return 'условия RU: нужен текст по-русски';
    if (!t.terms_pt) return 'условия PT: пусто';
  }
  if (hasCyr(t.terms_pt)) return 'условия PT: есть кириллица';
  return null;
}

const cut = (v, max) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
export const normTexts = (t) => ({ title_ru: cut(t?.title_ru, 160), variant_ru: cut(t?.variant_ru, 120), terms_ru: cut(t?.terms_ru, 1500), terms_pt: cut(t?.terms_pt, 1500) });

export function buildPrompt({ title, variant, terms, query }) {
  const src = hasCyr(terms) ? 'ru' : 'pt';
  return [
    'Ты переводчик объявлений о раздаче товара для двух Telegram-групп: русскоязычной и бразильской (португальский Бразилии).',
    'Верни ТОЛЬКО JSON-объект без пояснений и без markdown с ключами: title_ru, variant_ru, terms_ru, terms_pt.',
    '- title_ru: короткое понятное название товара по-русски (до 80 символов, без брендовых SEO-слов).',
    '- variant_ru: вариант (цвет/размер) по-русски; если варианта нет — null.',
    `- terms_ru и terms_pt: условия раздачи. Исходные условия написаны на языке «${src}» — для этого языка верни их дословно, для другого — точный естественный перевод с тем же смыслом, эмодзи, нумерацией, суммами (R$) и переносами строк. Если условий нет — null.`,
    '- В terms_pt не должно быть ни одной кириллической буквы. Термины «Chave Pix», «Mercado Livre», числа, суммы и плейсхолдеры в квадратных скобках сохраняй как есть (плейсхолдер переведи внутри скобок).',
    `- Поисковый запрос «${String(query || '')}» не переводи и не меняй.`,
    '',
    `Название (португальский, из Mercado Livre): ${title || ''}`,
    `Вариант: ${variant || '—'}`,
    'Условия:',
    terms || '—',
  ].join('\n');
}

export function parseJson(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('модель вернула не JSON');
  return JSON.parse(s.slice(a, b + 1));
}

// src: { title, variant, terms, query } → { title_ru, variant_ru, terms_ru, terms_pt }; ошибка — throw.
// Условия на языке оригинала берём из исходника дословно: модель переводит только в другую сторону.
export async function translateCampaign(src, { generate = claudeHaiku } = {}) {
  const t = normTexts(parseJson(await generate(buildPrompt(src))));
  if (src.terms) {
    if (hasCyr(src.terms)) t.terms_ru = cut(src.terms, 1500); else t.terms_pt = cut(src.terms, 1500);
  } else { t.terms_ru = null; t.terms_pt = null; }
  if (!src.variant) t.variant_ru = null;
  const bad = checkTexts(t, src);
  if (bad) throw new Error(`перевод не прошёл проверку: ${bad}`);
  return t;
}
