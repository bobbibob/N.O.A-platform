import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runningAgents, createAgentProcesses } from './agent-processes.mjs';

const daniil = 'ses_agent_main_daniil', roman = 'ses_roman', grisha = 'ses_grisha', idle = 'ses_idle';
const agents = [
  { id: daniil, directory: '/srv/agents/daniil' },
  { id: roman, directory: '/srv/agents/roman' },
  { id: grisha, directory: '/srv/agents/grisha', claude_session_id: 'b94f5e83-263e-4ce8-afdc-d458a0366d83' },
  { id: idle, directory: '/srv/agents/idle' },
];

test('running agents from processes: Claude executors by session id, pipelines from the agent folder or a mapped folder', () => {
  const processes = [
    { args: ['/root/.local/bin/claude', '-p', '--resume', '234167a2-8fc2-4ec2-a4e7-e3346167c6de', '--output-format', 'json'], cwd: '/opt/noa' },
    { args: ['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', '-p', '--session-id', 'b94f5e83-263e-4ce8-afdc-d458a0366d83'], cwd: '/' },
    { args: ['/bin/bash', './kiv5_prep.sh', 'es'], cwd: '/tmp/daniil-work' },
    { args: ['-bash'], cwd: '/srv/agents/idle' },                       // idle shell in a folder: not work
    { args: ['opencode', 'serve', '--service'], cwd: '/srv/agents/idle' }, // service: not work
    { args: ['/root/.local/bin/claude', '-p', '--resume', '00000000-0000-4000-8000-000000000000'], cwd: '/' }, // unknown sid
  ];
  const running = runningAgents({ processes, agents, sessionIds: { '234167a2-8fc2-4ec2-a4e7-e3346167c6de': roman }, paths: { [daniil]: ['/tmp/daniil-work'] } });
  assert.deepEqual([...running].sort(), [daniil, grisha, roman].sort());
  assert.ok(runningAgents({ processes: [{ args: ['/bin/bash', '/srv/agents/daniil/dub-runner/kiv5_resume.sh', 'it'], cwd: '/tmp' }], agents }).has(daniil), 'script from the agent folder');
  assert.equal(runningAgents({ processes: [{ args: ['/bin/bash', '/srv/agents/daniil-old/x.sh'], cwd: '/tmp' }], agents }).size, 0, 'a sibling folder with the same prefix is not the agent');
  assert.equal(runningAgents({ processes, agents: [], sessionIds: { '234167a2-8fc2-4ec2-a4e7-e3346167c6de': 'ses_removed' } }).size, 0, 'only registered agents');
});

test('helpers of `opencode serve` (MCP servers in agent folders) are not work; its tool shells are', () => {
  const processes = [
    { pid: 100, ppid: 1, args: ['/usr/local/lib/node_modules/@opencode/cli/bin/opencode.exe', 'serve', '--service'], cwd: '/' },
    { pid: 101, ppid: 100, args: ['python3', '/opt/noa/julia/gui-mcp/gui_mcp.py'], cwd: '/srv/agents/roman' },
    { pid: 102, ppid: 100, args: ['/bin/bash', '-c', './render.sh'], cwd: '/srv/agents/daniil' },
    { pid: 103, ppid: 102, args: ['ffmpeg', '-i', 'a.mp4'], cwd: '/srv/agents/daniil' },
    { pid: 200, ppid: 1, args: ['python3', '/opt/noa/julia/gui-mcp/gui_mcp.py'], cwd: '/srv/agents/idle' }, // not a serve child: as before
  ];
  assert.deepEqual([...runningAgents({ processes, agents })].sort(), [daniil, idle].sort());
});

test('NOA_IDLE_JOB=1 jobs and services from the map "ignore" list are not work, nor are their children', () => {
  const processes = [
    { pid: 300, ppid: 1, args: ['/bin/bash', '/srv/agents/daniil/jobs-1213.sh'], cwd: '/srv/agents/daniil', idle: true },
    { pid: 301, ppid: 300, args: ['sleep', '38680'], cwd: '/srv/agents/daniil' },
    { pid: 400, ppid: 1, args: ['/usr/bin/python3', '/srv/agents/roman/ml/mlapi.py', 'callback-server', '--forever'], cwd: '/' },
    { pid: 500, ppid: 1, args: ['/bin/bash', './coleta_loop.sh'], cwd: '/srv/agents/grisha/ml' },
    { pid: 501, ppid: 500, args: ['sleep', '120'], cwd: '/srv/agents/grisha/ml' },
    { pid: 600, ppid: 1, args: ['/bin/bash', './render.sh'], cwd: '/srv/agents/idle' },  // real work: still counts
  ];
  const ignore = ['ml/mlapi.py callback-server', './coleta_loop.sh', 'short'];        // < 8 chars: dropped
  assert.deepEqual([...runningAgents({ processes, agents, ignore })], [idle]);
  assert.deepEqual([...runningAgents({ processes, agents })].sort(), [grisha, idle, roman].sort(), 'without the list services count, idle jobs never do');
});

// 13.12 (техник): Яна (4c1f8405) после end_turn 07:54:02Z — persistent claude веба и его MCP-ребёнок не делают агента занятым.
test('the web\'s own persistent stream-json claude (idle between turns) and its MCP child are not work; other claude -p still are', () => {
  const yana = 'ses_noac626613ba11e2d6c3592395', sid = 'b4fb379b-c8d7-465d-aaff-0f56850d3661', host = 340610;
  const list = [...agents, { id: yana, directory: '/srv/agents/yana', claude_session_id: sid }];
  const persistent = ['/root/.local/bin/claude', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--max-turns', '60', '--strict-mcp-config', '--resume', sid];
  const processes = [
    { pid: 523044, ppid: host, args: persistent, cwd: '/srv/agents/yana' },
    { pid: 523127, ppid: 523044, args: ['node', '/srv/web/mcp-tools.mjs'], cwd: '/srv/agents/yana' },
    { pid: 700, ppid: 1, args: ['/root/.local/bin/claude', '-p', '--resume', 'b94f5e83-263e-4ce8-afdc-d458a0366d83'], cwd: '/' },   // not the web's: counts
  ];
  assert.deepEqual([...runningAgents({ processes, agents: list, host })], [grisha]);
  assert.deepEqual([...runningAgents({ processes, agents: list })].sort(), [grisha, yana].sort(), 'without host: the old behaviour');
  assert.deepEqual([...runningAgents({ processes: [{ ...processes[0], ppid: 1 }], agents: list, host })], [yana], 'a stream-json claude of someone else still counts');
});

// 14.12 (#34 техник): a claude-engine agent's own folder holds long-lived helpers it keeps open between turns — a headless
// CDP browser whose ppid got reparented to systemd, an MCP server. Their cwd sitting in the folder must NOT read as busy
// (that gave liveness "ход занят 375 мин"); only an explicit command naming a file in the folder is this agent's work.
test('claude-engine own folder: a helper merely sitting there (cwd) is not work; an explicit command in it is', () => {
  const ada = 'ses_ada';
  const list = [{ id: ada, directory: '/srv/agents/ada', engine: 'claude' }, { id: daniil, directory: '/srv/agents/daniil', engine: 'opencode' }];
  const chrome = ['/usr/bin/google-chrome', '--headless=new', '--no-sandbox', '--remote-debugging-port=9334', '--user-data-dir=/tmp/ada-tt/chrome-prof'];
  const helpers = [
    { pid: 10, ppid: 1, args: chrome, cwd: '/srv/agents/ada' },                                    // orphaned CDP browser: cwd only
    { pid: 11, ppid: 1, args: ['python3', '/opt/noa/julia/gui-mcp/gui_mcp.py'], cwd: '/srv/agents/ada' }, // MCP server orphaned from serve: cwd only
    { pid: 12, ppid: 1, args: ['cat'], cwd: '/srv/agents/ada' },
  ];
  assert.deepEqual([...runningAgents({ processes: helpers, agents: list })], [], 'no passive cwd process marks a claude agent busy');
  // An explicit invocation of a script inside the folder still counts (a real job the agent started).
  assert.ok(runningAgents({ processes: [{ pid: 13, ppid: 1, args: ['python3', '/srv/agents/ada/task.py'], cwd: '/' }], agents: list }).has(ada), 'explicit command naming a file in the claude folder counts');
  // Same browser in an opencode agent's folder: cwd still counts there (its tool shells run by cwd).
  assert.ok(runningAgents({ processes: [{ pid: 14, ppid: 1, args: chrome, cwd: '/srv/agents/daniil' }], agents: list }).has(daniil), 'opencode folder keeps the cwd signal');
});

// 14.12 (class 3, Фото-художник c2413eef «110 мин»): a live process clearly owned by agent B (its cwd sits in B's
// folder) passes a file under agent A's folder as an argument (B's muselab i2v reading A's source image). That
// cmdline mention must not flag A busy — only B is working; A's own command naming A's file still counts.
test('a process owned by another agent (cwd in its folder) does not flag the agent whose file it merely names', () => {
  const gen1 = 'ses_gen1', photo = 'ses_photo';
  const list = [{ id: gen1, directory: '/srv/agents/gen1', engine: 'opencode' }, { id: photo, directory: '/srv/agents/photo', engine: 'opencode' }];
  const i2v = { pid: 20, ppid: 1, args: ['/opt/noa/bin/muselab-1412/muselab', 'i2v', '/srv/agents/photo/k11/all/bordo.jpg', '-o', 'out.mp4'], cwd: '/srv/agents/gen1/k11/i2v' };
  const running = runningAgents({ processes: [i2v], agents: list });
  assert.ok(running.has(gen1), 'the owner (cwd in its folder) is busy');
  assert.ok(!running.has(photo), 'the agent whose file is only named by another agent process is not busy');
  // Photo running his own command naming his own file (cwd neutral) still counts.
  assert.ok(runningAgents({ processes: [{ pid: 21, ppid: 1, args: ['/opt/noa/bin/muselab-1412/muselab', 'i2v', '/srv/agents/photo/k11/all/bordo.jpg'], cwd: '/tmp' }], agents: list }).has(photo), 'the agent own command naming its file still counts');
  // A claude-engine A is likewise not flagged by another agent's process naming A's file.
  const list2 = [{ id: gen1, directory: '/srv/agents/gen1', engine: 'opencode' }, { id: photo, directory: '/srv/agents/photo', engine: 'claude' }];
  assert.ok(!runningAgents({ processes: [i2v], agents: list2 }).has(photo), 'claude agent A is not flagged by another agent process naming A file');
});

test('process scan is cached ≥ 5 s and reads session ids from the map files', async () => {
  const sidFile = join(TEST_ROOT, 'roman.session-id'), mapFile = join(TEST_ROOT, 'agent-process-map.json');
  await writeFile(sidFile, '234167a2-8fc2-4ec2-a4e7-e3346167c6de\n');
  await writeFile(mapFile, JSON.stringify({ sessionIdFiles: { [sidFile]: roman, [join(TEST_ROOT, 'missing')]: daniil }, paths: {} }));
  let scans = 0, clock = 1000;
  const scan = async () => { scans++; return [{ args: ['claude', '-p', '--resume', '234167a2-8fc2-4ec2-a4e7-e3346167c6de'], cwd: '/' }]; };
  const running = createAgentProcesses({ file: mapFile, scan, ttl: 5000, now: () => clock }); // D-050: дефолт ttl теперь 10 с, тест фиксирует 5 с явно
  assert.deepEqual([...await running(agents)], [roman]);
  clock += 4999; await running(agents);
  assert.equal(scans, 1, 'cached for 5 s');
  clock += 2; await running(agents);
  assert.equal(scans, 2);
  const broken = createAgentProcesses({ file: join(TEST_ROOT, 'no-map.json'), scan, now: () => clock });
  assert.equal((await broken(agents)).size, 0, 'no map: nothing guessed');
});
