import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { role, roleForms, DEFAULT_ROLES } from './roles.mjs';

const file = join(TEST_ROOT, 'roles-test.json');
const withEnv = (env, fn) => {
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.entries(env).forEach(([k, v]) => v === undefined ? delete process.env[k] : process.env[k] = v);
  try { return fn(); } finally { Object.entries(saved).forEach(([k, v]) => v === undefined ? delete process.env[k] : process.env[k] = v); }
};

test('без roles.json — нейтральные названия ролей', () => withEnv({ NOA_ROLES_FILE: join(TEST_ROOT, 'нет.json'), NOA_ROLE_MEDIA: undefined, NOA_ROLE_COORDINATOR: undefined }, () => {
  assert.deepEqual(role('coordinator'), DEFAULT_ROLES.coordinator);
  assert.deepEqual(role('media'), { name: 'медиа-агент', genitive: 'медиа-агента', dative: 'медиа-агенту' });
  assert.equal(role('liaison').dative, 'связному');
}));

test('roles.json: строка и объект с явными падежами', () => {
  writeFileSync(file, JSON.stringify({ coordinator: 'Ольга', media: { name: 'Пётр', genitive: 'Петра', dative: 'Петру' } }));
  withEnv({ NOA_ROLES_FILE: file, NOA_ROLE_MEDIA: undefined, NOA_ROLE_COORDINATOR: undefined }, () => {
    assert.deepEqual(role('coordinator'), { name: 'Ольга', genitive: 'Ольги', dative: 'Ольге' });
    assert.deepEqual(role('media'), { name: 'Пётр', genitive: 'Петра', dative: 'Петру' });
  });
});

test('env важнее roles.json; падежи из файла к чужому имени не применяются', () => {
  writeFileSync(file, JSON.stringify({ media: { name: 'Пётр', genitive: 'Петра', dative: 'Петру' } }));
  withEnv({ NOA_ROLES_FILE: file, NOA_ROLE_MEDIA: 'Иван' }, () => assert.deepEqual(role('media'), { name: 'Иван', genitive: 'Ивана', dative: 'Ивану' }));
});

test('автопадежи', () => {
  assert.deepEqual(roleForms('координатор'), { genitive: 'координатора', dative: 'координатору' });
  assert.deepEqual(roleForms('Мария'), { genitive: 'Марии', dative: 'Марии' });
  assert.deepEqual(roleForms('Таня'), { genitive: 'Тани', dative: 'Тане' });
  assert.deepEqual(roleForms('Ada'), { genitive: 'Ada', dative: 'Ada' });
});

test('битый файл, пустые строки и длинные имена', () => {
  writeFileSync(file, '{не json');
  withEnv({ NOA_ROLES_FILE: file, NOA_ROLE_MEDIA: '   ' }, () => assert.equal(role('media').name, 'медиа-агент'));
  withEnv({ NOA_ROLES_FILE: file, NOA_ROLE_MEDIA: 'я'.repeat(200) }, () => assert.equal(role('media').name.length, 80));
  assert.throws(() => role('boss'), /неизвестная роль/);
});
