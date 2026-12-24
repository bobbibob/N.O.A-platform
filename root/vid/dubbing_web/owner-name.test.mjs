import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerName, ownerFile, DEFAULT_OWNER } from './owner-name.mjs';
import { defaultConfig, createGeneration } from './generation.mjs';
import { createImageGenerator } from './cf-image.mjs';
import { createAgentMessagingPlugin } from './agent-messaging-plugin.mjs';
import phoneBrowser from './phone-browser-plugin.mjs';
import { createOpenCodeDispatcher } from '/root/.noa/modules/studio/src/opencode-dispatch.mjs';

// Профиль владельца из конфига (owner.json): имя и падежи берутся из файла, а не из кода.
const HERE = dirname(fileURLToPath(import.meta.url));
const OWNER = { name: 'Олег', genitive: 'Олега', dative: 'Олегу', instrumental: 'Олегом', utc_offset_hours: 7 };
const dir = join(TEST_ROOT, 'owner');
mkdirSync(dir, { recursive: true });
const OWNER_FILE = join(dir, 'owner.json'), NETWORK_FILE = join(dir, 'network.json');

function profile(owner, network) {
  rmSync(OWNER_FILE, { force: true }); rmSync(NETWORK_FILE, { force: true });
  if (owner) writeFileSync(OWNER_FILE, JSON.stringify(owner));
  if (network) writeFileSync(NETWORK_FILE, JSON.stringify(network));
  process.env.NOA_OWNER_FILE = OWNER_FILE; process.env.NOA_NETWORK_FILE = NETWORK_FILE;
  delete process.env.NOA_OWNER_NAME;
}

// Описания инструментов и ответы push из плагина сообщений (fake ctx как в agent-messaging-plugin.test.mjs).
async function messagingTools() {
  const root = join(dir, 'msg'); mkdirSync(root, { recursive: true });
  const registryFile = join(root, 'sessions.json'), mainSessionFile = join(root, 'main');
  writeFileSync(registryFile, '[]'); writeFileSync(mainSessionFile, 'ses_main');
  const tools = {};
  const ctx = {
    tool: { transform: async cb => cb({ namespace: () => {}, add: value => { tools[value.name] = value; } }) },
    session: { get: async () => ({ location: { directory: root } }), context: async () => [], synthetic: async input => input },
  };
  await createAgentMessagingPlugin({ root, registryFile, mainSessionFile, now: () => 100_000, fetchImpl: async () => new Response('{}') }).setup(ctx);
  return tools;
}

async function phoneNamespace() {
  let ns;
  await phoneBrowser.setup({ tool: { transform: async cb => cb({ namespace: value => { ns = value; }, add: () => {} }) } });
  return ns.description;
}

// живой модуль studio берёт имя владельца из center.json (HOME/.noa/module-data/studio), а не из owner.json
async function dispatchText(centerOwner) {
  const home = join(dir, 'home'), cdir = join(home, '.noa', 'module-data', 'studio');
  rmSync(home, { recursive: true, force: true });
  if (centerOwner) { mkdirSync(cdir, { recursive: true }); writeFileSync(join(cdir, 'center.json'), JSON.stringify({ ownerName: centerOwner })); }
  const oldHome = process.env.HOME; process.env.HOME = home;
  try { return await dispatchTextIn(); } finally { process.env.HOME = oldHome; }
}
async function dispatchTextIn() {
  const bin = join(dir, 'fake-opencode.cjs'), out = join(dir, 'dispatch.txt'), sh = join(dir, 'fake-opencode');
  writeFileSync(bin, `const p = JSON.parse(process.argv[process.argv.indexOf('--data') + 1]);
require('fs').writeFileSync(${JSON.stringify(out)}, p.text);
process.stdout.write(JSON.stringify({ id: p.id }));`);
  writeFileSync(sh, `#!/bin/sh\nexec node ${bin} "$@"\n`); chmodSync(sh, 0o755);
  await createOpenCodeDispatcher({ sessionId: 'ses_test', executable: sh })({ id: 'v-1', title: 'Тест' });
  return readFileSync(out, 'utf8');
}

// lib/modules-web.mjs вычисляет BUILTINS при импорте — проверяем в отдельном процессе с нужным окружением.
const builtinsDescription = () => execFileSync(process.execPath, ['--input-type=module', '-e',
  "import { BUILTINS } from './lib/modules-web.mjs'; process.stdout.write(BUILTINS.find(m => m.id === 'notifications').description)"],
{ cwd: HERE, env: { ...process.env }, encoding: 'utf8' });

test('owner.json «Олег» — функциональные строки берут имя и UTC из конфига', async () => {
  profile(OWNER);
  assert.equal(ownerFile(), OWNER_FILE);
  assert.deepEqual(ownerName(), OWNER);
  // generation: владелец и строка сброса лимита
  assert.deepEqual(defaultConfig(dir).owner, { name: 'Олег', name_genitive: 'Олега', utc_offset_hours: 7 });
  const gen = createGeneration({ configDir: join(dir, 'gen'), configFile: join(dir, 'gen', 'none.json'), now: () => Date.parse('2026-10-06T16:00:00Z') });
  assert.match((await gen.quota()).resets, /^07:00 по времени Олега$/);
  // cf-image
  const img = await createImageGenerator({ dir: join(dir, 'cf'), now: () => Date.parse('2026-10-06T16:00:00Z') }).usage();
  assert.match(img.resets, /^07:00 по времени Олега$/);
  // push: описание инструмента и ask_options
  const tools = await messagingTools();
  assert.match(tools.push_robert.description, /^(Отправить push|Push) Олегу на устройство/);
  assert.match(tools.ask_options.description, /\(Олегу\)/);
  // phone-browser
  assert.match(await phoneNamespace(), /^Браузер на устройстве Олега\./);
  // dispatch задания студии
  assert.match(await dispatchText('Олег'), /^Олег добавил новое видео через студию\./);
  // modules-web: встроенный модуль «Уведомления»
  assert.equal(builtinsDescription(), 'Push Олегу и веб-уведомления.');
});

test('новая сеть без профиля: нейтральное «владелец» везде', async () => {
  profile(null);
  assert.deepEqual(ownerName(), DEFAULT_OWNER);
  assert.deepEqual(defaultConfig(dir).owner, { name: 'владелец', name_genitive: 'владельца', utc_offset_hours: 0 });
  const gen = createGeneration({ configDir: join(dir, 'gen0'), configFile: join(dir, 'gen0', 'none.json'), now: () => Date.parse('2026-10-06T16:00:00Z') });
  assert.match((await gen.quota()).resets, /^00:00 по времени владельца$/);
  const img = await createImageGenerator({ dir: join(dir, 'cf0'), now: () => Date.parse('2026-10-06T16:00:00Z') }).usage();
  assert.match(img.resets, /^00:00 по времени владельца$/);
  const tools = await messagingTools();
  assert.match(tools.push_robert.description, /^(Отправить push|Push) владельцу на устройство/);
  assert.match(await phoneNamespace(), /^Браузер на устройстве владельца\./);
  assert.match(await dispatchText(), /^Владелец добавил новое видео/);
  assert.equal(builtinsDescription(), 'Push владельцу и веб-уведомления.');
  for (const text of [tools.push_robert.description, tools.ask_options.description, await phoneNamespace(), await dispatchText(), builtinsDescription()])
    assert.doesNotMatch(text, /Олег/);  // имя прошлого профиля не залипает
});

test('мастер: profile.ownerName из network.json, падежи выводятся', () => {
  profile(null, { profile: { ownerName: '  Иван  ' } });
  assert.deepEqual(ownerName(), { name: 'Иван', genitive: 'Ивана', dative: 'Ивану', instrumental: 'Иваном', utc_offset_hours: 0 });
  profile(null, { profile: { ownerName: 'Мария' } });
  assert.equal(ownerName().dative, 'Мария', 'имя на гласную не склоняется автоматически');
});

test('env NOA_OWNER_NAME главнее файла; offset вне ±14 отбрасывается', () => {
  profile({ ...OWNER, utc_offset_hours: 99 });
  assert.equal(ownerName().utc_offset_hours, 0);
  process.env.NOA_OWNER_NAME = 'Пётр';
  assert.equal(ownerName().name, 'Пётр');
  assert.equal(ownerName().genitive, 'Пётра', 'чужие падежи из owner.json не подмешиваются');
  delete process.env.NOA_OWNER_NAME;
});

test('server.mjs: 503 push без устройства берёт имя из owner-name', () => {
  const src = readFileSync(join(HERE, 'server.mjs'), 'utf8');
  assert.match(src, /import \{ ownerName \} from '\.\/owner-name\.mjs'/);
  assert.match(src, /`Push не доставлен: у \$\{ownerName\(\)\.genitive\} нет зарегистрированного устройства\.`/);
});
