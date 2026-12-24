#!/usr/bin/env node
// node bin/noa-banner.js [--once] — обновляет закреплённый баннер из фактов. Env: NOA_BANNER_URL, NOA_TOOL_KEY, NOA_SESSION_ID, NOA_MILESTONES.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBrand } from '../src/brand.js';
import { createBannerPlugin, httpPublisher, runTests } from '../src/plugins/status-banner.js';
assertBrand();
const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { NOA_TOOL_KEY: key, NOA_SESSION_ID: sessionId, NOA_BANNER_URL: url = 'http://127.0.0.1:3000/api/internal/agent-tools/pinned-banner' } = process.env;
const publish = key && sessionId ? httpPublisher({ url, key, sessionId }) : async t => console.log(t);
const plugin = createBannerPlugin({ intervalMs: Number(process.env.NOA_BANNER_INTERVAL_MS ?? 60000), cwd, milestonesFile: process.env.NOA_MILESTONES ?? path.join(cwd, 'milestones.json'), publish, tests: process.env.NOA_BANNER_TESTS === '1' ? runTests : () => ({ pass: NaN, fail: NaN, ok: true }), clear: () => publish('') });
if (process.argv.includes('--once')) { await plugin.tick(true); } else plugin.start(true);
