// Права: правила allow/ask/deny по имени инструмента; режимы: default | plan | auto.
// ask(call) -> Promise<boolean> подставляет интерфейс (веб-approve). Без ask и без allow — отказ.
export function makePermissions({ rules = [], mode = 'default', ask } = {}) {
  const check = async function (call, tool) {
    if (mode === 'plan' && !tool.readOnly) return { allow: false, reason: 'plan mode: only read-only tools' };
    const rule = rules.find(r => r.tool === call.name || r.tool === '*');
    const action = rule?.action ?? (tool.readOnly || mode === 'auto' ? 'allow' : 'ask');
    if (action === 'allow') return { allow: true };
    if (action === 'deny') return { allow: false, reason: 'denied by rule' };
    if (!ask) return { allow: false, reason: 'needs approval, no approver' };
    return (await ask(call)) ? { allow: true } : { allow: false, reason: 'rejected by user' };
  };
  check.setMode = m => { mode = m; };
  return check;
}

// Журнал: оборачивает check, пишет каждое решение в sink({ts,tool,input,allow,reason}).
export function withJournal(check, sink) {
  const j = async (call, tool) => {
    const res = await check(call, tool);
    sink({ ts: new Date().toISOString(), tool: call.name, input: call.input, allow: res.allow, reason: res.reason });
    return res;
  };
  j.setMode = check.setMode;
  return j;
}
