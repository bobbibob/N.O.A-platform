import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createChannelQueue } from './channel-queue.mjs';
import { normalizeReason, reconcileStatus, isVerifiedResult } from './channel-reason.mjs';
void TEST_ROOT;

// The source JSON keeps the real reason in variant.message / variant.note while variant.blocker is often empty.
// Without normalization the web UI shows a blocked item with no reason at all.
test('reason is taken from message or note when the blocker field is empty', () => {
  assert.equal(normalizeReason({ blocker: null, message: 'перевод готов; голоса нет' }), 'перевод готов; голоса нет');
  assert.equal(normalizeReason({ blocker: null, note: 'готово к проверке' }), 'готово к проверке');
  assert.equal(normalizeReason({ blocker: '   ' , message: 'из message' }), 'из message');
  assert.equal(normalizeReason({ blocker: 'явная причина', message: 'другая' }), 'явная причина');
  assert.equal(normalizeReason({ message: 'готово' }, { status: 'completed' }), null, 'a finished item has no reason to show');
  assert.equal(normalizeReason({}), null);
  assert.equal(normalizeReason({ message: '   ' }), null);
});

test('a blocked variant with a verified file on Drive counts as completed', () => {
  const verified = { status: 'blocked', result_file_id: 'file123', checks: { files_verified: true, drive_verified: true } };
  assert.equal(isVerifiedResult(verified), true);
  assert.equal(reconcileStatus(verified), 'completed');
  assert.equal(reconcileStatus({ ...verified, checks: { files_verified: true, drive_verified: false } }), 'blocked', 'not confirmed on Drive stays blocked');
  assert.equal(reconcileStatus({ status: 'blocked', checks: { files_verified: true, drive_verified: true } }), 'blocked', 'without a file there is nothing to confirm');
  assert.equal(reconcileStatus({ status: 'running', result_file_id: 'f', checks: { files_verified: true, drive_verified: true } }), 'running', 'only a stale blocked status is reconciled');
  assert.equal(reconcileStatus({ status: 'completed' }), 'completed');
});

test('channel queue exposes the normalized reason and the reconciled status', async () => {
  const load = createChannelQueue({ run: async (exe, args) => {
    assert.equal(exe, 'rclone');
    return { stdout: JSON.stringify({ videos: [{
      id: 'v', title: 'Видео', status: 'blocked',
      variants: [
        { language: 'kk', status: 'blocked', blocker: null, message: 'kk: перевод готов; голоса нет' },
        { language: 'uz', status: 'blocked', blocker: null, message: 'uz: перевод готов; голоса нет', result_file_id: 'file456', checks: { files_verified: true, drive_verified: true } },
        { language: 'en', status: 'completed', blocker: null, message: null, result_file_id: 'file789' },
        { language: 'de', status: 'queued', blocker: null, message: 'просто заметка' },
      ],
    }] }) };
  } });
  const queue = await load();
  const video = queue.videos[0];
  assert.equal(video.variants[0].status, 'blocked');
  assert.equal(video.variants[0].blocker, 'kk: перевод готов; голоса нет');
  assert.equal(video.variants[1].status, 'completed', 'verified file on Drive means done');
  assert.equal(video.variants[1].blocker, 'uz: перевод готов; голоса нет');
  assert.equal(video.variants[2].status, 'completed');
  assert.equal(video.variants[2].blocker, null);
  assert.equal(video.variants[3].status, 'queued');
  assert.equal(video.variants[3].blocker, null, 'a queued item has no reason to show');
  assert.equal(video.blocker, null, 'a video without its own blocker shows none');
});

test('the channel page shows the reason the API returns and does not rebuild it in the browser', async () => {
  // Канал живёт в модуле studio: в dubbing_web/public/ его больше нет (хвост #71 — перенос дублей в бэкап),
  // живая раздача идёт из runtime-копии модуля. Проверяем ту копию, что отдаётся пользователю.
  const candidates = [
    new URL('./public/channel.js', import.meta.url),
    new URL('file:///root/.noa/modules/studio/public/channel.js'),
  ];
  let js = '';
  for (const url of candidates) { try { js = await readFile(url, 'utf8'); break; } catch {} }
  assert.ok(js, 'файл страницы канала найден (public/ или runtime-копия модуля studio)');
  assert.match(js, /video\.blocker/, 'the video reason from the API is shown');
  assert.match(js, /variant\.blocker && variant\.status === 'blocked'/, 'the variant reason from the API is shown');
  assert.doesNotMatch(js, /variant\.message/, 'the browser does not re-derive the reason from the raw JSON');
});
