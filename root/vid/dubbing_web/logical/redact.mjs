// Best-effort removal of credentials from text that is about to cross engines.
// It is a safety net, not a guarantee: secrets should never enter the chat in the first place.
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[скрыт приватный ключ]'],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})\b/g, '[скрыт ключ]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[скрыт токен]'],
  [/\b(AKIA[0-9A-Z]{16})\b/g, '[скрыт ключ]'],
  [/\b(AIza[0-9A-Za-z_-]{30,})\b/g, '[скрыт ключ]'],
  [/\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g, '[скрыт токен]'],
  [/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '[скрыт токен]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[скрыт]'],
  [/((?:api[_-]?key|token|secret|password|passwd|пароль|ключ)\s*[:=]\s*)["']?[^\s"']{6,}["']?/gi, '$1[скрыт]'],
  [/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[скрыт]@'],
];

export function redact(text) {
  let out = String(text ?? ''), hits = 0;
  for (const [re, rep] of RULES) out = out.replace(re, (...m) => { hits++; return rep.replace('$1', m[1] ?? ''); });
  return { text: out, hits };
}
