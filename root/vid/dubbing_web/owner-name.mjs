// Имя владельца сети для функциональных строк (описания инструментов, push, генерация, задания студии).
// Порядок: env NOA_OWNER_NAME → owner.json рядом с network.json (NOA_OWNER_FILE) → profile.ownerName из мастера → «владелец».
// owner.json: { "name", "genitive", "dative", "instrumental", "utc_offset_hours" } — падежи необязательны.
import fs from 'node:fs';
import path from 'node:path';

const NETWORK_FILE = () => process.env.NOA_NETWORK_FILE || '/root/.config/noa/network.json';
export const ownerFile = () => process.env.NOA_OWNER_FILE || path.join(path.dirname(NETWORK_FILE()), 'owner.json');
export const DEFAULT_OWNER = Object.freeze({ name: 'владелец', genitive: 'владельца', dative: 'владельцу', instrumental: 'владельцем', utc_offset_hours: 0 });

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const clean = v => typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : '';

// Падежи по умолчанию: для имени на согласную (Иван → Ивана/Ивану/Иваном), иначе имя без изменений.
export function ownerForms(name) {
  const consonant = /[бвгджзклмнпрстфхцчшщ]$/i.test(name);
  return consonant ? { genitive: name + 'а', dative: name + 'у', instrumental: name + 'ом' } : { genitive: name, dative: name, instrumental: name };
}

export function ownerName() {
  const file = readJson(ownerFile());
  const name = clean(process.env.NOA_OWNER_NAME) || clean(file?.name) || clean(readJson(NETWORK_FILE())?.profile?.ownerName);
  if (!name) return { ...DEFAULT_OWNER };
  const own = file && clean(file.name) === name ? file : {};
  const forms = ownerForms(name);
  const offset = Number(own.utc_offset_hours);
  return {
    name,
    genitive: clean(own.genitive) || forms.genitive,
    dative: clean(own.dative) || forms.dative,
    instrumental: clean(own.instrumental) || forms.instrumental,
    utc_offset_hours: Number.isFinite(offset) && Math.abs(offset) <= 14 ? offset : 0,
  };
}
