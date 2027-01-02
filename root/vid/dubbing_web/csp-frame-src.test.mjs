import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Регрессия P1 #88: глобальный CSP главной должен разрешать фреймы своего origin (презентация #59 — iframe на /presentation/*.html),
// а вложенный html презентации — frame-ancestors 'self'. Строгие script-src и frame-ancestors 'none' глобально не ослаблять.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
const policies = [...src.matchAll(/(?:setHeader\('Content-Security-Policy',\s*|const csp = [^"]*?)"([^"]+)"/g)].map(m => m[1]);
// D-048: глобальный CSP намеренно с frame-ancestors 'self' (server.mjs: окно модуля — iframe своего origin); отличаем по frame-src.
const global = policies.find(p => p.includes('frame-src'));
const presentation = policies.find(p => p !== global && p.includes("frame-ancestors 'self'"));

test("глобальный CSP: frame-src содержит 'self'", () => {
  assert.ok(global, 'не найден глобальный CSP');
  const m = global.match(/frame-src ([^;]+)/);
  assert.ok(m, 'нет директивы frame-src');
  assert.ok(m[1].split(/\s+/).includes("'self'"), `frame-src без 'self': ${m[1]}`);
});

test("глобальный CSP остаётся строгим", () => {
  assert.match(global, /script-src 'self'(;|$)/);
  assert.match(global, /frame-ancestors '(?:none|self)'/);
  assert.doesNotMatch(global, /frame-ancestors [^;]*(\*|https?:)/, 'чужие сайты не встраивают панель');
});

test("CSP вложенной презентации: frame-ancestors 'self'", () => {
  assert.ok(presentation, 'не найден CSP презентации');
});
