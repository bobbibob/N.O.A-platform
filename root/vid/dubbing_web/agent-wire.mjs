// Шаг 2 плана «общий чат для агентов»: машинный формат записи и проверка источника.
// Чистый модуль, никуда не подключён (прод — только через rollq и окно координатора).
// Запись одной строкой: "@w type=rollq status=ready src=техник rollq=823 ses=ses_agent_main_x file=dubbing_web/group-rooms.mjs"
export const WIRE_TYPES = ['rollq', 'restart', 'hold', 'fact'];
export const WIRE_STATUSES = ['new', 'ready', 'queued', 'done', 'hold'];
const PRIVILEGED = new Set(['human', 'alina']);       // приказы — только они
const COMMAND_TYPES = new Set(['restart', 'hold']);   // от агента — лишь заявка (status=new)

const fail = error => ({ ok: false, error });

export function parseWire(text) {
  const line = String(text ?? '').trim();
  if (!line.startsWith('@w ') || line.includes('\n')) return fail('not_wire');
  const rec = {};
  for (const tok of line.slice(3).trim().split(/\s+/)) {
    const i = tok.indexOf('=');
    if (i < 1) return fail(`bad_token:${tok}`);
    const k = tok.slice(0, i), v = tok.slice(i + 1);
    if (!/^[a-z]+$/.test(k) || !v || k in rec) return fail(`bad_key:${k}`);
    rec[k] = v;
  }
  if (!WIRE_TYPES.includes(rec.type)) return fail('bad_type');
  if (!WIRE_STATUSES.includes(rec.status)) return fail('bad_status');
  if (!rec.src) return fail('no_src');
  if (rec.rollq !== undefined && !/^\d{1,6}$/.test(rec.rollq)) return fail('bad_rollq');
  if (rec.ses !== undefined && !/^ses_[A-Za-z0-9_]+$/.test(rec.ses)) return fail('bad_ses');
  if (rec.type === 'rollq' && !rec.rollq) return fail('rollq_needs_number');
  if (rec.type === 'fact' && !(rec.rollq || rec.file || rec.cmd)) return fail('fact_needs_source');
  return { ok: true, rec };
}

// role: 'human' | 'alina' | 'agent' — определяет сервер по отправителю, не по тексту.
// Агент не может выдать приказ: restart/hold от него принимается только как status=new.
export function authorize(rec, role) {
  if (PRIVILEGED.has(role)) return { ...rec, trusted: true };
  if (role !== 'agent') throw new Error('unknown_role');
  const downgraded = COMMAND_TYPES.has(rec.type) && rec.status !== 'new';
  return { ...rec, status: downgraded ? 'new' : rec.status, trusted: false, ...(downgraded ? { downgraded: true } : {}) };
}

export function formatWire(rec) {
  const order = ['type', 'status', 'src', 'rollq', 'ses', 'file'];
  const keys = [...order, ...Object.keys(rec).filter(k => !order.includes(k) && /^[a-z]+$/.test(k) && !['trusted', 'downgraded'].includes(k))];
  return '@w ' + keys.filter(k => rec[k] !== undefined).map(k => `${k}=${rec[k]}`).join(' ');
}
