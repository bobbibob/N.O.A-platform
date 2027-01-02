import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

void TEST_ROOT;
async function md() {
  const window = {};
  vm.runInNewContext(await readFile(new URL('./public/agents.js', import.meta.url), 'utf8'), { window, document: { querySelector: () => null } });
  return window.NoaMarkdown;
}
const plain = value => JSON.parse(JSON.stringify(value));
const links = nodes => nodes.flatMap(n => (n.t === 'link' ? [n.href, ...links(n.c)] : n.c ? links(n.c) : []));
const texts = nodes => nodes.map(n => (n.t === 'text' ? n.v : n.t === 'code' ? n.v : n.c ? texts(n.c) : '')).join('');

test('markdown blocks: headings, lists (2 levels, numbered start), table, quote, fenced code, rule, paragraphs', async () => {
  const { markdown } = await md();
  const blocks = plain(markdown('## Итог\nабзац\nвторая строка\n\n1. раз\n2. два\n   продолжение\n  - вложенный\n\n- a\n- b\n\n| Агент | Статус |\n|:--|--:|\n| медиа-агент | **работает** |\n| разработчик |\n\n> цитата\n> ещё\n\n```bash\nls -la | grep x\n```\n---\n#### мелкий'));
  assert.deepEqual(blocks.map(b => b.t), ['h', 'p', 'ol', 'ul', 'table', 'quote', 'pre', 'hr', 'h']);
  assert.equal(blocks[0].level, 2); assert.equal(blocks[8].level, 3, 'h4+ shown as h3');
  assert.deepEqual(blocks[1].c.map(n => n.t), ['text', 'br', 'text'], 'line breaks kept');
  assert.equal(blocks[2].items.length, 3); assert.equal(texts(blocks[2].items[1].c), 'двапродолжение'); assert.equal(blocks[2].items[2].level, 1);
  assert.equal(blocks[4].rows.length, 2); assert.equal(blocks[4].rows[1].length, 2, 'short row padded to the header');
  assert.equal(blocks[4].rows[0][1][0].t, 'b');
  assert.equal(blocks[5].c[0].t, 'p');
  assert.equal(blocks[6].v, 'ls -la | grep x', 'code block is verbatim (no table, no markup)'); assert.equal(blocks[6].lang, 'bash');
  assert.equal(plain(markdown('3. три\n4. четыре'))[0].items[0].n, 3);
});

test('inline: bold/italic/strike/code, links in **…**, trailing punctuation is not part of the address, snake_case is not italic', async () => {
  const { inline, markdown } = await md();
  const bold = plain(inline('**Скачать: https://192.0.2.10/alina-latest.apk**'));
  assert.equal(bold[0].t, 'b'); assert.deepEqual(links(bold), ['https://192.0.2.10/alina-latest.apk']);
  for (const [text, href] of [['см. https://example.com/a.', 'https://example.com/a'], ['(https://example.com/a)', 'https://example.com/a'], ['«https://example.com/a»', 'https://example.com/a'], ['https://example.com/a**', 'https://example.com/a'], ['https://example.com/x_y?z=1!', 'https://example.com/x_y?z=1'], ['`https://in.code` и https://ok.ru;', 'https://ok.ru']]) {
    assert.deepEqual(links(plain(inline(text))), [href], text);
  }
  assert.deepEqual(links(plain(inline('[сайт](https://example.com/p) и [x](javascript:alert(1))'))), ['https://example.com/p'], 'only http(s) markdown links');
  assert.deepEqual(plain(inline('a *b* _c_ ~~d~~ `e*f*`')).map(n => n.t), ['text', 'i', 'text', 'i', 'text', 's', 'text', 'code']);
  assert.deepEqual(plain(inline('file_name_here и 2*3*4')).map(n => n.t), ['text'], 'snake_case and arithmetic stay text');
  assert.equal(plain(markdown('![Глаз](/api/chat/files/0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a)'))[0].c[0].t, 'img');
  assert.equal(plain(markdown('![x](https://evil.example/a.png)'))[0].c.some(n => n.t === 'img'), false, 'external image is never an image');
});

test('markdown is XSS-safe: HTML stays text, no node carries raw HTML or non-http links', async () => {
  const { markdown } = await md();
  const blocks = plain(markdown('<img src=x onerror=alert(1)>\n**<script>alert(1)</script>**\n[a](https://x.y/"><script>)\n| <b>x</b> |\n|---|\n| y |'));
  const walk = nodes => nodes.flatMap(n => [n, ...(n.c ? walk(n.c) : []), ...(n.items ? n.items.flatMap(i => walk(i.c)) : []), ...(n.head ? n.head.flatMap(walk) : []), ...(n.rows ? n.rows.flat().flatMap(walk) : [])]);
  const all = walk(blocks);
  assert.ok(all.every(n => ['p', 'h', 'ul', 'ol', 'table', 'quote', 'pre', 'hr', 'text', 'br', 'code', 'b', 'i', 's', 'link', 'img'].includes(n.t)), 'only known node types');
  assert.ok(all.filter(n => n.t === 'link').every(n => /^https?:\/\/[^\s<>"]+$/.test(n.href)), 'links are plain http(s) without quotes/brackets');
  assert.ok(all.some(n => n.t === 'text' && n.v.includes('<img src=x onerror=alert(1)>')), 'HTML shown as text');
});
