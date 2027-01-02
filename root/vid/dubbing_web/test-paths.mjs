// Тесты прямо из клона репозитория, без установки в /opt/noa: `npm test` подключает этот файл через --import.
// Импорты /opt/noa/… ведут в соседние папки клона (root/vid/…), если платформа на этой машине не установлена.
// Тесты закрытых частей (модуль студии, ключ подписи модулей, внутренние файлы студии) в открытом пакете отмечаются как пропущенные
// с причиной — если этих частей на машине нет.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const installed = fs.existsSync('/opt/noa/dubbing_web/server.mjs');
const STUDIO_AGE = process.env.STUDIO_AGE || (installed ? '/opt/noa' : ROOT) + '/web-agents/agent-mvc3ow7w-0ad9a7/studio-module/studio.age';
const STUDIO = 'нужен закрытый модуль студии (studio.age и его исходники), его нет в открытом пакете';
export const CLOSED_TESTS = {
  'channel-queue.test.mjs': STUDIO, 'elevenlabs-quota.test.mjs': STUDIO, 'chat-response.test.mjs': STUDIO,
  'server.test.mjs': STUDIO, 'archivist-kits.test.mjs': STUDIO,
  'implementation-checklist.test.mjs': 'внутренний план работ студии (IMPLEMENTATION-CHECKLIST.md) в пакет не входит',
  'public-status-boards.test.mjs': 'нужны данные публикаций студии (status/*), в пакет не входят',
  'lib/test-age2-server-contract.mjs': 'нужен ключ подписи модулей автора (age2/export-signer-private.pem)',
  'lib/test-module-install-jobs.mjs': 'нужен закрытый модуль agent-transfer.age',
};

if (!process.env.NOA_TEST_PATHS_HOOK) {
  process.env.NOA_TEST_PATHS_HOOK = '1';  // дочерние процессы тестов получат хук через NODE_OPTIONS
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --import ${pathToFileURL(fileURLToPath(import.meta.url)).href}`.trim();
}
const skip = fs.existsSync(STUDIO_AGE) ? {} : Object.fromEntries(Object.entries(CLOSED_TESTS).map(([f, why]) => [pathToFileURL(path.join(HERE, f)).href, why]));
if (!installed || Object.keys(skip).length) {
  register('data:text/javascript,' + encodeURIComponent(`
    const ROOT = ${JSON.stringify(installed ? null : pathToFileURL(ROOT).href)};
    const SKIP = ${JSON.stringify(skip)};
    export async function resolve(spec, ctx, next) {
      const m = ROOT && /^(?:file:\\/\\/)?\\/opt\\/noa\\/(.*)$/.exec(spec);
      const r = await next(m ? ROOT + '/' + m[1] : spec, ctx);
      if (!ctx.parentURL && SKIP[r.url]) return { url: 'data:text/javascript,' + encodeURIComponent(
        "import test from 'node:test'; test(" + JSON.stringify(r.url.split('/').pop()) + ", { skip: " + JSON.stringify(SKIP[r.url]) + " }, () => {});"), shortCircuit: true };
      return r;
    }`));
}
