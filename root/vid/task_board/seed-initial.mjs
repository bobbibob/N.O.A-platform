// Idempotent seed of the initial task cards. Cards reflect only verified facts
// stated by владелец/координатор on 3 октября 2026; nothing is marked completed from
// old messages or from activity alone. Re-running never duplicates cards.
import { createTaskStore } from './tasks-store.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const store = createTaskStore({ file: process.env.DUBBING_TASKS_FILE || path.join(root, 'data', 'tasks.json') });

const INITIAL_CARDS = [
  {
    title: 'Android: новые UI, вкладки, темы, терминал, стриминг',
    status: 'running',
    executor: 'Android-агент',
    scope: 'first',
    description: 'Разработка новых экранов, вкладок, тем, терминала и стриминга не завершена.',
    result: 'Проверено: функциональность не завершена; прошедший CI 37147893215 — лишь отдельная сборка, не подтверждает готовность функций.',
  },
  {
    title: 'Android: FCM — клиент получен, service-account сервера нет',
    status: 'running',
    executor: 'Android-агент',
    scope: 'first',
    description: 'Push-уведомления: клиентская часть получена, серверная — нет.',
    result: 'Проверено: FCM client JSON получены; server service-account ещё нет.',
  },
  {
    title: 'связной: endpoint второго VPS',
    status: 'blocked',
    executor: 'связной',
    scope: 'second',
    description: 'Endpoint второго сервера недоступен для проверки.',
    blocker: 'Заблокирован провайдером: HTTP 403 (provider 403).',
  },
  {
    title: 'Озвучка студии (медиа-агент)',
    status: 'blocked',
    executor: 'медиа-агент',
    scope: 'first',
    description: 'Озвучка заданий студии. Статус очереди running не является фактическим процессом.',
    blocker: 'Заблокирован провайдером: HTTP 403 (provider 403).',
    result: 'Проверено: очередь показывает running, но фактического процесса нет.',
  },
  {
    title: 'OmniRoute: установка и публичный URL',
    status: 'running',
    executor: 'не подтверждён',
    scope: 'shared',
    description: 'Установка и настройка OmniRoute выполняются.',
    result: 'Выполняется, но публичный URL не подтверждён.',
  },
  {
    title: 'Соцкоманда: offline skills и MCP',
    status: 'preparing',
    executor: 'соцкоманда',
    scope: 'shared',
    description: 'Готовятся offline skills и MCP; аккаунты не подключены.',
    result: 'Подготовка без аккаунтов; готовность не подтверждена.',
  },
];

const existing = await store.list();
let created = 0, skipped = 0;
for (const card of INITIAL_CARDS) {
  const duplicate = existing.some(item => item.title === card.title && item.executor === card.executor);
  if (duplicate) { skipped++; continue; }
  const created_card = await store.create({ ...card, updated_by: 'координатор' });
  created++;
  console.log(`created ${created_card.id} · ${card.title}`);
}
console.log(JSON.stringify({ created, skipped, total: existing.length + created }, null, 2));
