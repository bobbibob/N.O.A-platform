// Контракт ядра для модулей: ctx.platform.agents (Техник, этап 2, решение владельца «путь B»).
// Тонкий слой над chatSessions: модуль (agent-transfer.age) не знает внутренностей сайта, только этот контракт.
import { generateKeyPairSync, createPublicKey, createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const fingerprint = pem => createHash('sha256').update(String(pem).trim()).digest('hex').slice(0, 16);
const readJson = async (file, fallback) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } };

export function createPlatformAgents({ chatSessions, base = '/root/.config/noa', file = path.join(base, 'web-chat-sessions.json'), claudeHome = process.env.CLAUDE_CONFIG_DIR || '/root/.claude', network = process.env.NOA_NETWORK || 'vps1' } = {}) {
  const paths = {
    registry: file,
    histDir: file + '.claude',
    logicalDir: path.join(base, 'logical-sessions'),
    workspaces: path.join(file + '.claude', 'workspaces'),
    toolsFile: file + '.claude-tools.json',
    claudeHome,
    // Главный агент не лежит в реестре (синтезируется в chat-sessions): запись из его main-settings, без workspace (иначе экспорт всего /opt/noa).
    async entryOf(id) {
      const main = chatSessions?.mainId === id ? chatSessions.list().find(a => a.id === id) : null;
      if (!main) return null;
      const saved = await readJson(file + '.main-settings', {});
      return { ...saved, id, title: main.title, engine: main.engine || saved.engine || 'opencode', kind: 'agent', isAgentMain: true };
    },
  };
  const keyFile = path.join(base, 'agent-transfer-signing.json');
  const trustFile = path.join(base, 'agent-transfer-trusted.json');
  let key = null;
  const loadKey = async () => {
    if (key) return key;
    key = await readJson(keyFile, null);
    if (!key?.publicKey || !key?.privateKey) {
      const pair = generateKeyPairSync('ed25519');
      key = { publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
      await mkdir(base, { recursive: true, mode: 0o700 });
      const tmp = keyFile + '.tmp'; await writeFile(tmp, JSON.stringify(key), { mode: 0o600 }); await rename(tmp, keyFile);
    }
    return key;
  };
  const need = () => { if (!chatSessions) throw Object.assign(new Error('Управление агентами не подключено.'), { status: 503 }); return chatSessions; };
  const api = {
    paths, network,
    // Под нагрузкой `opencode api get` не успевает — отдаём кэш сессий, а не пустой список/ошибку.
    async list() { need(); await chatSessions.refresh?.()?.catch?.(() => {}); return chatSessions.list().filter(a => a.kind === 'agent').map(a => ({ id: a.id, title: a.title, main: !!a.main, engine: a.engine || 'opencode', project: a.project || null, ...(a.extra_projects?.length ? { extra_projects: a.extra_projects } : {}) })); },
    get mainId() { return chatSessions?.mainId ?? null; },
    // кто сейчас в работе: {id: bool}; нужна модулю banners для напоминаний (без неё модуль не будит никого)
    async activity() { return (await chatSessions.activity?.())?.activities || {}; },
    async send(toId, text) { return need().sendAgentMessage({ from_id: chatSessions.mainId, to_id: toId, request_id: randomUUID(), text }); },
    // Серверный вызов модуля от системного отправителя из белого списка ядра (sys_*); агентам через HTTP/MCP недоступен.
    async sendSystem(sysId, toId, text) { return need().sendSystemMessage({ sys_id: sysId, to_id: toId, request_id: randomUUID(), text }); },
    async remove(id) { return need().remove(id); },
    async createAgent(title, engine) { return need().createAgent(engine && typeof engine === 'object' ? { title, ...engine } : engine ? { title, engine } : { title }); },
    async updateSettings(id, input) { return need().updateSettings(id, input); },
    getEntry(id) { try { return JSON.parse(readFileSync(file, 'utf8')).find(a => a.id === id) || null; } catch { return null; } }, // запись реестра как есть (directory, claude_session_id, …)
    get signing() { return key; },
    async trusted() { await api.ensureKey(); const own = fingerprint(key.publicKey); const extra = await readJson(trustFile, []); return new Set([own, ...(Array.isArray(extra) ? extra : [])]); },
    async ensureKey() { return loadKey(); },
  };
  return api;
}
