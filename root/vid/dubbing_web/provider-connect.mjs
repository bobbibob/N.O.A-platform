import { runOpenCode, invalidateModelCatalog } from './opencode-chat.mjs';

const bad = message => Object.assign(new Error(message), { status: 400 });
export function createProviderConnections({ run = runOpenCode } = {}) {
  let cached; const attempts = new Map();
  async function api(method, route, data) {
    const args = ['api', method, route]; if (data) args.push('--data', JSON.stringify(data));
    const { stdout } = await run('opencode', args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim() ? JSON.parse(stdout).data : null;
  }
  async function catalog() {
    if (cached?.until > Date.now()) return cached.data;
    const data = await api('get', '/api/integration'); if (!Array.isArray(data)) throw new Error('Invalid integrations');
    cached = { until: Date.now() + 15_000, data }; return data;
  }
  function publicMethod(method) {
    const fields = (method.form || []).map(field => ({ key: field.key, type: field.type, title: field.title, required: field.required, hidden: field.hidden, default: field.hidden ? undefined : field.default, options: field.options, when: field.when, placeholder: field.placeholder }));
    return { id: method.id || 'key', type: method.type, label: method.label || 'API-ключ', fields, supported: fields.every(field => field.type === 'string') };
  }
  async function listCredentials(providerId) {
    const data = await api('get', '/api/credential');
    if (!Array.isArray(data)) return [];
    return data.filter(c => c.integrationID === providerId).map(c => ({
      id: c.id, label: c.label, active: c.active, method: c.value?.type || 'unknown',
      account_id: c.value?.metadata?.accountID || null,
      expires: c.value?.expires || null, method_id: c.value?.methodID || null,
    }));
  }
  async function createCredential(providerId, label, value, activate = true) {
    await api('post', '/api/credential', { integrationID: providerId, label, value, activate });
    cached = undefined; invalidateModelCatalog();
  }
  async function activateCredential(credentialId) {
    await api('post', `/api/credential/${encodeURIComponent(credentialId)}/activate`);
    cached = undefined; invalidateModelCatalog();
  }
  async function updateCredentialLabel(credentialId, label) {
    await api('patch', `/api/credential/${encodeURIComponent(credentialId)}`, { label });
  }
  async function removeCredential(credentialId) {
    await api('delete', `/api/credential/${encodeURIComponent(credentialId)}`);
    cached = undefined; invalidateModelCatalog();
  }
  return {
    async list() {
      return { providers: (await catalog()).filter(item => !item.id.startsWith('mcp_')).map(item => ({ id: item.id, name: item.name, connected: item.connections?.length > 0, methods: item.methods.filter(method => ['key', 'oauth'].includes(method.type)).map(publicMethod) })).filter(item => item.methods.length) };
    },
    async accounts(providerId) {
      return { accounts: await listCredentials(providerId) };
    },
    async addAccount(providerId, label, value, activate = true) {
      await createCredential(providerId, label, value, activate);
      return { connected: true };
    },
    async switchAccount(credentialId) {
      await activateCredential(credentialId);
      return { connected: true };
    },
    async renameAccount(credentialId, label) {
      await updateCredentialLabel(credentialId, label);
      return { connected: true };
    },
    async removeAccount(credentialId) {
      await removeCredential(credentialId);
      return { connected: true };
    },
    async connect(input) {
      const provider = (await catalog()).find(item => item.id === input.provider_id && !item.id.startsWith('mcp_'));
      const method = provider?.methods.find(item => (item.id || 'key') === input.method_id && ['key', 'oauth'].includes(item.type));
      if (!method || !publicMethod(method).supported) throw bad('Этот способ подключения недоступен в веб-интерфейсе.');
      const answer = input.answer || {}; if (typeof answer !== 'object' || Array.isArray(answer)) throw bad('Некорректные поля подключения.');
      if (Object.keys(answer).some(key => !method.form?.some(field => field.key === key))) throw bad('Неизвестное поле подключения.');
      for (const field of method.form || []) {
        if ((field.when || []).some(condition => condition.op === 'eq' ? answer[condition.key] !== condition.value : answer[condition.key] === condition.value)) continue;
        if (field.required && !answer[field.key]) throw bad('Заполните обязательные поля.');
        if (answer[field.key] !== undefined && (typeof answer[field.key] !== 'string' || answer[field.key].length > 4000)) throw bad('Некорректное поле подключения.');
      }
      const route = '/api/integration/' + encodeURIComponent(provider.id) + '/connect/';
      if (method.type === 'key') {
        if (typeof input.key !== 'string' || !input.key.trim() || input.key.length > 16000) throw bad('Введите API-ключ.');
        await api('post', route + 'key', { key: input.key.trim(), answer, label: input.label?.trim() || undefined }); cached = undefined; invalidateModelCatalog();
        return { connected: true, note: 'Подключение сохранено в OpenCode. Доступность ключа подтвердится при запросе к модели.' };
      }
      const attempt = await api('post', route + 'oauth', { methodID: method.id, answer, label: input.label?.trim() || undefined });
      if (!attempt?.attemptID || !/^https:\/\//.test(attempt.url)) throw new Error('Invalid OAuth attempt');
      for (const [id, saved] of attempts) if (saved.until < Date.now()) attempts.delete(id);
      attempts.set(attempt.attemptID, { provider_id: provider.id, until: Date.now() + 30 * 60_000 });
      return { attempt: { id: attempt.attemptID, url: attempt.url, instructions: attempt.instructions, mode: attempt.mode } };
    },
    async status(id) {
      const saved = attempts.get(id); if (!saved || saved.until < Date.now()) throw bad('Подключение истекло. Начните заново.');
      const result = await api('get', `/api/integration/${encodeURIComponent(saved.provider_id)}/connect/oauth/${encodeURIComponent(id)}`);
      if (result.status === 'complete') { cached = undefined; invalidateModelCatalog(); }
      return { status: result.status, ...(result.status === 'failed' ? { message: 'OpenCode не завершил вход. Попробуйте другой способ подключения.' } : {}) };
    },
    async complete(id, code) {
      const saved = attempts.get(id); if (!saved || saved.until < Date.now()) throw bad('Подключение истекло. Начните заново.');
      if (typeof code !== 'string' || !code.trim() || code.length > 16000) throw bad('Введите код авторизации.');
      await api('post', `/api/integration/${encodeURIComponent(saved.provider_id)}/connect/oauth/${encodeURIComponent(id)}/complete`, { code: code.trim() });
      cached = undefined; invalidateModelCatalog(); return { connected: true };
    },
  };
}