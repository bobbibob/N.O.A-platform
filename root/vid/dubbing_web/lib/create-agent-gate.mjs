// create_agent для глав отделов и главы сети: жёсткая проверка в коде (решения владельца 28.10 и 07.11.2026).
// Зависимости передаются снаружи, чтобы проверка тестировалась на заглушках.
export const MAX_AGENTS_PER_DEPARTMENT = 10;
// Глава всей сети (координатор): создаёт агентов в любом отделе или вне отделов (решение владельца 07.11.2026).
export const NETWORK_HEAD_ID = 'ses_noa05xit6qvs2lsiri0sjyky03';
const DEPARTMENT_ID = /^[a-z0-9-]{1,40}$/;

const fail = (status, message) => Object.assign(new Error(message), { status });

export async function createAgentForHead({ callerId, input, departments, technicalIds, listAgents, createAgent, updateSettings, limit = MAX_AGENTS_PER_DEPARTMENT, networkHeadId = NETWORK_HEAD_ID }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'Нужны title и zone.');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 60) throw fail(400, 'Имя агента: строка до 60 символов.');
  if (input.zone !== undefined && (typeof input.zone !== 'string' || input.zone.length > 60)) throw fail(400, 'Зона: строка до 60 символов.');
  if (input.engine !== undefined && !['claude', 'opencode'].includes(input.engine)) throw fail(400, 'Движок: claude или opencode.');
  if (input.instructions !== undefined && (typeof input.instructions !== 'string' || input.instructions.length > 8000)) throw fail(400, 'Инструкции: до 8000 символов.');
  if (input.project !== undefined && input.project !== null && (typeof input.project !== 'string' || !DEPARTMENT_ID.test(input.project))) throw fail(400, 'Отдел: id из латиницы, цифр и дефиса, до 40 символов.');
  if (typeof callerId !== 'string' || !callerId) throw fail(403, 'Создавать агентов могут только главы отделов.');
  const isNetworkHead = Boolean(networkHeadId) && callerId === networkHeadId;
  if (!isNetworkHead && (await technicalIds()).includes(callerId)) throw fail(403, 'Технический агент не может создавать агентов: это право глав отделов.');
  const all = (await departments()).filter(item => item && DEPARTMENT_ID.test(String(item.id)));
  let department = null;
  if (isNetworkHead) {
    // Глава сети выбирает отдел сам (input.project) или создаёт агента вне отделов.
    if (input.project) {
      department = all.find(item => item.id === input.project);
      if (!department) throw fail(400, `Отдел «${input.project}» не найден.`);
    }
  } else {
    // Обычному главе project из входа не нужен: отдел всегда свой (поле игнорируется, как и раньше).
    department = all.find(item => item.head_id === callerId);
    if (!department) throw fail(403, 'Создавать агентов могут только главы отделов, и только в своём отделе.');
  }
  if (department) {
    const existing = (await listAgents()).filter(item => item.project === department.id && item.id !== department.head_id).length;
    if (existing >= limit) throw fail(409, `В отделе «${department.name || department.id}» уже ${existing} агентов (лимит ${limit}).`);
  }
  // project определяет сервер (свой отдел главы или проверенный выбор главы сети); reports_to/push_access из входа игнорируются.
  const result = await createAgent({
    title: input.title.trim(), zone: input.zone?.trim() || undefined, engine: input.engine || 'claude',
    ...(department ? { project: department.id } : {}), push_access: 'none', reports_to: [callerId],
  });
  const id = result?.session?.id;
  if (input.instructions?.trim() && id) await updateSettings(id, { instructions: input.instructions });
  return { id, title: result?.session?.title, project: department?.id || null, department: department ? department.name || department.id : null, reports_to: callerId };
}
