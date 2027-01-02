import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicTask, PUBLIC_TASKS, renderPublicTask } from './public-task.mjs';
test('fixed IDs, full groups and items, no unrelated task or private fields', () => {
  const tasks = Object.entries(PUBLIC_TASKS).map(([slug, config]) => ({ id: config.id, title: slug, executor: 'private', description: 'secret', links: [{url:'/chat'}],
    progress: 20, groups: Array.from({length: slug === 'youtube' ? 11 : 3}, (_,n) => ({id:`g${n}`,title:`Video ${n}`,state:'processing', note:'secret', items: [{name:'EN',status:'waiting',note:'private',ig:'3702126372706504406',cover:'https://evil.test/x'}]})) }));
  for (const slug of ['youtube','instagram']) {
    const result = publicTask(tasks, slug);
    assert.equal(result.id, PUBLIC_TASKS[slug].id);
    assert.equal(result.groups.length, slug === 'youtube' ? 11 : 3);
    assert.equal(result.groups.reduce((n,g)=>n+g.items.length,0),result.groups.length);
    const json = JSON.stringify(result);
    assert.ok(!/private|secret|evil|executor|description|links/.test(json));
    assert.ok(!json.includes(PUBLIC_TASKS[slug === 'youtube' ? 'instagram' : 'youtube'].id));
  }
  assert.equal(publicTask(tasks,'constructor'),null);
  assert.equal(publicTask(tasks,tasks[0].id),null);
  assert.equal(publicTask([],'youtube'),null);
});
test('standalone pages retain mandatory seal and existing UI/player, no board/chat modules', () => {
  for (const slug of ['youtube','instagram']) {
    const html = renderPublicTask(slug);
    assert.match(html,/logo-seal.svg/); assert.match(html,/Novus Ordo Agentum/);
    assert.match(html,/video-player.js/); assert.match(html,/tasks.js/);
    assert.doesNotMatch(html,/id="tasks-list"|chat.js|app.js|href="\/"/);
  }
  assert.equal(renderPublicTask('unknown'),null);
});
