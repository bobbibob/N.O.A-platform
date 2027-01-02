// Имена ролей агентов для функциональных строк (личность агентов, задания студии, генерация, тревоги модулей).
// Порядок: env NOA_ROLE_<РОЛЬ> → roles.json рядом с network.json (NOA_ROLES_FILE) → нейтральное название роли.
// roles.json: { "coordinator": "Имя" | { "name", "genitive", "dative" }, "media": …, "liaison": … } — падежи необязательны.
import fs from 'node:fs';
import path from 'node:path';

const NETWORK_FILE = () => process.env.NOA_NETWORK_FILE || '/root/.config/noa/network.json';
export const rolesFile = () => process.env.NOA_ROLES_FILE || path.join(path.dirname(NETWORK_FILE()), 'roles.json');
export const DEFAULT_ROLES = Object.freeze({
  coordinator: Object.freeze({ name: 'координатор', genitive: 'координатора', dative: 'координатору' }),
  media: Object.freeze({ name: 'медиа-агент', genitive: 'медиа-агента', dative: 'медиа-агенту' }),
  liaison: Object.freeze({ name: 'связной', genitive: 'связного', dative: 'связному' }),
});

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const clean = v => typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : '';

// Падежи по умолчанию: Иван → Ивана/Ивану, координатор → координатора/координатору, Ольга → Ольги/Ольге, Мария → Марии/Марии; иначе без изменений.
export function roleForms(name) {
  if (/[бвгджзклмнпрстфхцчшщ]$/i.test(name)) return { genitive: name + 'а', dative: name + 'у' };
  if (/ия$/i.test(name)) return { genitive: name.slice(0, -1) + 'и', dative: name.slice(0, -1) + 'и' };
  if (/[гкхжшщч]а$/i.test(name)) return { genitive: name.slice(0, -1) + 'и', dative: name.slice(0, -1) + 'е' };
  if (/а$/i.test(name)) return { genitive: name.slice(0, -1) + 'ы', dative: name.slice(0, -1) + 'е' };
  if (/я$/i.test(name)) return { genitive: name.slice(0, -1) + 'и', dative: name.slice(0, -1) + 'е' };
  return { genitive: name, dative: name };
}

export function role(key) {
  const fallback = DEFAULT_ROLES[key];
  if (!fallback) throw new Error(`неизвестная роль: ${key}`);
  const entry = readJson(rolesFile())?.[key];
  const own = entry && typeof entry === 'object' ? entry : {};
  const name = clean(process.env[`NOA_ROLE_${key.toUpperCase()}`]) || clean(typeof entry === 'string' ? entry : own.name);
  if (!name) return { ...fallback };
  const forms = clean(own.name) === name ? own : {};
  const auto = roleForms(name);
  return { name, genitive: clean(forms.genitive) || auto.genitive, dative: clean(forms.dative) || auto.dative };
}
