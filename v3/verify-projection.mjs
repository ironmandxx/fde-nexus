import assert from 'node:assert/strict';
import { test } from 'node:test';
globalThis.NEXUS_DEPLOYMENT = { phasePolicies: { 'fixture-workflow:1:2': {
  clarify: 'clarify', design: 'design', implement: 'implement', review: 'review', test: 'test', deliver: 'deliver',
} } };
const { LoopForgeSource, deliveryEvolution, evolutionDemo, issueLabel, links,
  loopEvolution, projectFormation, projectState, readIssues, runState } = await import('./universe/loopforge.js');

test('external mode identifies an authenticated but incompatible API before reading business records', async () => {
  const reads = [];
  let state;
  const source = new LoopForgeSource(() => {}, value => { state = value.state; }, {
    interval: 0, external: true, read: async path => {
      reads.push(path);
      if (path === '/auth/current') return { user: { id: 1, isGuest: false } };
      return { operations: [{ method: 'GET', path: '/api/projects', readOnly: true }] };
    },
  });
  try {
    await source.refresh();
    assert.deepEqual(reads, ['/auth/current', '/capabilities']);
    assert.equal(state, 'incompatible');
  } finally { source.destroy(); }
});

test('a new authenticated instance can return null for an empty Run list', async () => {
  const operations = ['projects', 'issues', 'assistant/sessions', 'runs', 'runs/{id}']
    .map(path => ({ method: 'GET', path: '/api/' + path, readOnly: true }));
  let state;
  const source = new LoopForgeSource(() => {}, value => { state = value.state; }, {
    interval: 0, external: true, read: async path => ({
      '/auth/current': { user: { id: 1, isGuest: false } }, '/capabilities': { operations }, '/runs': null,
    })[path] ?? (path === '/runs' ? null : []),
  });
  try {
    await source.refresh();
    assert.equal(state, 'live');
    assert.deepEqual(source.data.runs, []);
  } finally { source.destroy(); }
});

test('a new healthy run does not erase older pending reviews or failures', () => {
  const [project] = projectState({
    projects: [{ id: 'p', name: '项目' }],
    issues: [{ id: 'i', projectId: 'p', status: 'todo' }],
    sessions: [{ id: 's', issueId: 'i', generationStatus: 'running' }],
    runs: [
      { id: 'review', executionContext: { issueId: 'i' }, status: 'running', nodes: { n: { status: 'waiting_approval' } } },
      { id: 'failure', projectId: 'p', status: 'failed' },
      { id: 'newer', projectId: 'p', status: 'running', updatedAt: '2026-12-04T02:10:00Z' },
      { id: 'unrelated', projectId: 'x', status: 'failed' },
    ],
  });
  assert.equal(project.form, 'vortex');
  assert.equal(projectFormation(project, true).stage, 'organizing');
  assert.equal(project.attention, true);
  assert.deepEqual(project.approvals.map(run => run.id), ['review']);
  assert.deepEqual(project.failures.map(run => run.id), ['failure']);
  assert.equal(project.activeRuns.length, 2);
  assert.equal(project.activeSessions.length, 1);
});

test('run states retain queue, pause, approval, old failures and workspace roles separately', () => {
  const runs = [
    { id: 'one', status: 'running', nodes: { node: { status: 'failed' } } },
    { id: 'two', status: 'queued' }, { id: 'three', status: 'waiting', pauseRequested: true },
    { id: 'four', status: 'waiting', nodes: { node: { status: 'waiting_human' } } },
    { id: 'five', status: 'failed', nodes: { node: { status: 'waiting_approval' } } },
    { id: 'six', status: 'waiting', kind: 'workspace' }, { id: 'seven', status: 'unexpected' },
  ].map(run => ({ ...run, projectId: 'p' }));
  assert.deepEqual(runs.map(runState), ['running', 'queued', 'paused', 'approval', 'failed', 'workspace', 'unknown']);
  const data = { projects: [{ id: 'p' }], issues: [], sessions: [], runs };
  const [state] = projectState(data);
  assert.deepEqual(state.approvals.map(item => item.id), ['four']);
  assert.deepEqual(state.currentErrors.map(item => item.id), ['one']);
  assert.equal(state.activeRuns.length, 4);
  const [resolved] = projectState({ ...data, runs: runs.map(run => ({ ...run, status: 'failed' })) });
  assert.equal(resolved.attention, false);
  assert.equal(resolved.failures.length, 6);
});

test('uses upstream issue pagination and stops an inconsistent snapshot', async () => {
  const paths = [];
  const result = await readIssues(async path => {
    paths.push(path);
    const offset = Number(new URL(path, 'http://localhost').searchParams.get('offset'));
    return { items: [{ id: String(offset) }], total: 2, offset, hasMore: offset === 0 };
  });
  assert.deepEqual(paths, ['/issues?limit=100&offset=0', '/issues?limit=100&offset=1']);
  assert.deepEqual(result.map(item => item.id), ['0', '1']);
  await assert.rejects(readIssues(async () => ({ items: [], total: 1, offset: 0, hasMore: true })), /分页/);
});

const failure = status => Object.assign(new Error('fixture failure'), { status });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('updates unselected projects, retains last known facts during outage and handles permission loss', async () => {
  const statuses = [];
  let snapshot;
  let inaccessible = 0;
  let disconnected = false;
  let guest = false;
  let run = 'queued';
  const source = new LoopForgeSource(value => { snapshot = value; }, status => statuses.push(status), {
    interval: 0,
    read: async path => {
      if (disconnected) throw failure(502);
      if (path === '/auth/current') return { user: { id: 1, isGuest: guest } };
      if (path === '/projects') return [{ id: 'p1' }, { id: 'p2' }];
      if (path === '/runs') {
        if (inaccessible) throw failure(inaccessible);
        return [{ id: 'r', projectId: 'p2', status: run }];
      }
      return [];
    },
  });
  await source.refresh();
  assert.equal(snapshot[1].status, '排队中');
  assert.equal(statuses.at(-1).state, 'live');
  const time = statuses.at(-1).lastSynced;
  inaccessible = 502;
  await source.refresh();
  assert.equal(statuses.at(-1).state, 'partial');
  assert.equal(statuses.at(-1).lastSynced, time);
  assert.equal(snapshot[1].runs[0].id, 'r');
  inaccessible = 403;
  await source.refresh();
  assert.deepEqual(statuses.at(-1).forbidden, ['runs']);
  assert.equal(snapshot[1].runs, null);
  inaccessible = 0;
  disconnected = true;
  source.offline();
  assert.equal(statuses.at(-1).state, 'offline');
  await source.refresh();
  assert.equal(statuses.at(-1).state, 'unavailable');
  disconnected = false;
  run = 'running';
  await source.refresh({ manual: true });
  assert.equal(snapshot[1].status, '执行中');
  guest = true;
  await source.refresh();
  assert.equal(statuses.at(-1).state, 'login');
  assert.deepEqual(snapshot, []);
  source.destroy();
});

test('late snapshot and previous selected project preview cannot overwrite current facts', async () => {
  const oldRuns = deferred();
  const oldPreview = deferred();
  const requested = deferred();
  let snapshot;
  let calls = 0;
  let now = Date.now();
  let selected = false;
  let selectionReads = 0;
  const source = new LoopForgeSource(value => { snapshot = value; }, () => {}, {
    interval: 0,
    now: () => new Date(now),
    read: async path => {
      if (path === '/auth/current') return { user: { id: 1 } };
      if (path === '/projects') return [{ id: 'p1' }, { id: 'p2' }];
      if (path === '/runs') {
        if (++calls === 1) { requested.resolve(); return oldRuns.promise; }
        const workflowSnapshot = { preview: { enabled: true } };
        return [{ id: 'r1', projectId: 'p1', status: 'succeeded', workflowSnapshot },
          { id: 'r2', projectId: 'p2', status: 'succeeded', workflowSnapshot }];
      }
      if (path === '/runs/r1') return { id: 'r1', projectId: 'p1', status: 'succeeded' };
      if (path === '/runs/r2') return { id: 'r2', projectId: 'p2', status: 'succeeded' };
      if (path === '/runs/r1/preview') {
        if (selected && ++selectionReads === 1) return oldPreview.promise;
        throw Object.assign(new Error('Missing'), { status: 404 });
      }
      if (path === '/runs/r2/preview') return { id: 'fresh', runId: 'r2', status: 'ready' };
      return [];
    },
  });
  const oldRefresh = source.refresh();
  await requested.promise;
  await source.refresh();
  oldRuns.resolve([{ id: 'gone', projectId: 'p1', status: 'failed' }]);
  await oldRefresh;
  assert.deepEqual(snapshot[0].runs.map(item => item.id), ['r1']);
  now += 61000;
  selected = true;
  source.watch({ id: 'p1' });
  await new Promise(resolve => setImmediate(resolve));
  source.watch({ id: 'p2' });
  await new Promise(resolve => setImmediate(resolve));
  oldPreview.resolve({ id: 'late', runId: 'r1', status: 'ready' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshot[0].previewRefs.length, 0);
  assert.equal(snapshot[1].previewRefs[0].preview.id, 'fresh');
  source.destroy();
});

test('workspace attachment is linked through its session and does not turn a workspace into an active LOOP', () => {
  const [project] = projectState({ projects: [{ id: 'nexus' }], issues: [],
    runs: [{ id: 'r', kind: 'workspace', status: 'waiting' }],
    sessions: [{ id: 's', projectId: 'nexus', workspaceRunId: 'r', generationStatus: 'completed' }],
    sessionFiles: { s: { items: [{ id: 'a', name: 'index.html' }] } },
  });
  assert.equal(project.activeRuns.length, 0);
  assert.equal(project.approvals.length, 0);
  assert.equal(project.runs[0].id, 'r');
  assert.equal(project.sessionArtifacts[0].file.id, 'a');
  assert.equal(project.outcome, '已有产物 · 可用性待核实');
  assert.equal(links.item('issues', 'a b', 'nexus'), 'http://127.0.0.1:8090/?projectId=nexus&issueId=a+b#/issues');
  assert.match(links.item('collaboration', 's', 'nexus'), /projectId=nexus&chatSession=s#\/collaboration\/s$/);
});

test('missing facts remain unknown and do not imply delivery', () => {
  const [unknown] = projectState({
    projects: [{ id: 'p' }], issues: null, sessions: null, runs: [
      { id: 'released', projectId: 'p', status: 'succeeded', artifactCount: 2 },
    ],
  });
  assert.equal(unknown.healthState, 'partial');
  assert.equal(unknown.activeIssues, undefined);
  assert.notEqual(unknown.form, 'crystal');
  const [available] = projectState({
    projects: [{ id: 'p' }], issues: [], sessions: [], runs: [
      { id: 'released', projectId: 'p', status: 'succeeded', artifactCount: 2 },
    ],
  });
  assert.equal(available.outcome, '已有产物 · 可用性待核实');
  assert.equal(available.form, 'chaos');
});

const loopMember = { id: 'loop-r', workflowId: 'fixture-workflow', status: 'running',
  workflowSnapshot: { version: 1, revision: 2 },
  executionContext: { projectId: 'p', issueId: 'current' }, revision: 4, executionGeneration: 2,
  nodes: { implement: { status: 'running', attempt: 1 } } };
const loopInputs = { projectId: 'p', issueId: 'current', member: loopMember, healthy: true };

test('a first LOOP forms, while an existing proven result survives a different active and waiting issue', () => {
  const session = { id: 's', projectId: 'p', workspaceRunId: 'workspace-r', issueId: 'old' };
  const receipt = { projectId: 'p', sessionId: 's', runId: 'workspace-r', artifactId: 'a', generationId: 'g1',
    sha256: 'f'.repeat(64), verification: 'passed', available: true, href: 'http://localhost:4202/' };
  const dataset = { projects: [{ id: 'p' }], issues: ['old', 'current', 'review'].map(id => ({ id, projectId: 'p' })),
    runs: [loopMember, { ...loopMember, id: 'review-r', status: 'waiting', nodes: { review: { status: 'waiting_approval' } },
      executionContext: { projectId: 'p', issueId: 'review' } }, { id: 'workspace-r', kind: 'workspace', status: 'waiting' }],
    sessions: [session], sessionFiles: { s: { items: [{ id: 'a', generationId: 'g1' }] } },
  };
  const [first] = projectState(dataset);
  assert.equal(first.form, 'chaos');
  assert.equal(projectFormation(first, true).stage, 'executing');
  const [established] = projectState({ ...dataset, receipts: [receipt] });
  assert.equal(established.form, 'planet');
  assert.equal(projectFormation(established, true), null);
  assert.equal(established.availableResults[0].session.issueLink.id, 'old');
  assert.deepEqual(established.issueThreads.current.runs.map(run => run.id), ['loop-r']);
  assert.deepEqual(established.issueThreads.review.runs.map(run => run.id), ['review-r']);
  assert.equal(established.status, '执行中 · 待审批');
  assert.equal(established.approvals[0].id, 'review-r');
  for (const changed of [{ generationId: 'g2' }, { runId: 'loop-r' }, { verification: 'running' }, { available: false }]) {
    assert.equal(projectState({ ...dataset, receipts: [{ ...receipt, ...changed }] })[0].form, 'chaos');
  }
  for (const status of ['failed', 'cancelled', 'paused']) {
    const runs = [{ ...loopMember, status }, ...dataset.runs.slice(1)];
    assert.equal(projectState({ ...dataset, runs, receipts: [receipt] })[0].form, 'planet');
  }
});

test('native LOOP only advances on exact Run and current node attempt, and stops on wait, failure and disconnect', () => {
  const queued = loopEvolution({ ...loopInputs, member: { ...loopMember, status: 'queued', nodes: {} } });
  assert.equal(queued.stage, 'submitted');
  assert.equal(queued.blocked, true);
  const running = loopEvolution(loopInputs);
  assert.equal(running.stage, 'executing');
  assert.equal(running.blocked, false);
  assert.equal(queued.key, running.key);
  const target = { ...loopMember, status: 'succeeded', revision: 5, nodes: { deliver: { status: 'succeeded', attempt: 2 } },
    workflowSnapshot: { version: 1, revision: 2 },
    artifacts: [{ id: 'ours', runId: 'loop-r', nodeId: 'deliver', attempt: 2, sha256: 'ours' },
      { id: 'old', runId: 'loop-r', nodeId: 'deliver', attempt: 1, sha256: 'old' },
      { id: 'theirs', runId: 'different', nodeId: 'deliver', attempt: 2, sha256: 'theirs' }] };
  const completed = loopEvolution({ ...loopInputs, detail: { run: target, preview: { state: 'ready' } } }, running);
  assert.equal(completed.key, running.key);
  assert.equal(completed.stage, 'artifact');
  assert.equal(completed.identity.workflowVersion, 1);
  assert.deepEqual(completed.artifacts.map(item => item.id), ['ours']);
  assert.deepEqual([completed.verified, completed.available, completed.accepted], [false, false, false]);
  for (const [status, extra] of [['paused'], ['waiting', { nodes: { gate: { status: 'waiting_approval' } } }], ['failed'], ['cancelled']]) {
    const wait = loopEvolution({ ...loopInputs, member: { ...loopMember, status, ...extra } }, running);
    assert.equal(wait.stage, 'executing');
    assert.equal(wait.blocked, true);
  }
  const offline = loopEvolution({ ...loopInputs, healthy: false, detail: { run: target } }, running);
  assert.equal(offline.stage, 'executing');
  assert.equal(offline.stale, true);
  assert.equal(loopEvolution({ ...loopInputs, detail: { run: { ...target, executionContext: { projectId: 'p', issueId: 'old' } } } }), null);
  assert.equal(loopEvolution({ ...loopInputs, detail: { error: 'forbidden' } }), null);
});

test('requirements and design artifacts do not give the LOOP a shell before implementation', () => {
  const base = { ...loopMember, nodes: {
    clarify: { status: 'running', attempt: 1 }, design: { status: 'pending', attempt: 0 },
    implement: { status: 'pending', attempt: 0 },
  }, artifacts: [] };
  const stage = (run, previous) => loopEvolution({ ...loopInputs, member: run, detail: { run } }, previous);
  const clarify = stage(base);
  assert.equal(clarify.stage, 'organizing');
  assert.deepEqual([clarify.target.shell, clarify.target.surface, clarify.target.facets], [0, 0, 0]);
  const plan = { ...base, nodes: { ...base.nodes, clarify: { status: 'succeeded', attempt: 1 },
    design: { status: 'running', attempt: 1 } }, artifacts: [
    { id: 'requirements', runId: base.id, nodeId: 'clarify', attempt: 1, sha256: 'fixture' },
  ] };
  const design = stage(plan, clarify);
  assert.equal(design.stage, 'planning');
  assert.equal(design.artifacts.length, 1);
  assert.deepEqual([design.target.shell, design.target.surface, design.target.facets], [0, 0, 0]);
  const stopped = stage({ ...plan, status: 'paused' }, design);
  assert.equal(stopped.stage, 'planning');
  assert.equal(stopped.blocked, true);
  const developing = stage({ ...plan, nodes: { ...plan.nodes, implement: { status: 'running', attempt: 1 } } }, design);
  assert.equal(developing.stage, 'executing');
  assert.equal(developing.key, clarify.key);
  assert.ok(developing.target.shell > 0);
  assert.deepEqual([developing.target.facets, developing.target.surface], [0, 0]);
  const [project] = projectState({ projects: [{ id: 'p' }], issues: [{ id: 'current', projectId: 'p' }], sessions: [],
    runs: [{ ...base, nodes: { implement: { status: 'running', attempt: 1 } } }] });
  assert.equal(project.status, '开发实现中');
});

test('completed LOOP is reconciled on a fresh overview without treating native success as a usable preview', async () => {
  const ended = { ...loopMember, revision: 8, status: 'succeeded', artifactCount: 1,
    nodes: { deliver: { status: 'succeeded', attempt: 1 } } };
  const file = { id: 'delivery-note', runId: ended.id, nodeId: 'deliver', attempt: 1, sha256: 'fixture' };
  let projects;
  let reads = 0;
  const source = new LoopForgeSource(snapshot => { projects = snapshot; }, () => {}, {
    interval: 0,
    read: async path => {
      if (path === '/runs/loop-r') {
        reads++;
        return { ...ended, artifacts: [file] };
      }
      if (path.endsWith('/preview')) throw failure(404);
      return ({
        '/auth/current': { user: { id: 'observer' } }, '/projects': [{ id: 'p' }],
        '/issues?limit=100&offset=0': [{ id: 'current', projectId: 'p', status: 'done' }],
        '/assistant/sessions': [], '/runs': [ended],
      })[path];
    },
  });
  try {
    await source.refresh();
    assert.equal(projects[0].status, '执行完成 · 暂无预览');
    assert.equal(projectFormation(projects[0], true).stage, 'artifact');
    assert.equal(projects[0].availableResults.length, 0);
    await source.refresh();
    assert.equal(reads, 1);
  } finally {
    source.destroy();
  }
});

test('followed LOOP uses scoped SSE revisions, falls back to REST and reconnects without log cursors', async () => {
  const streams = [];
  const makeStream = url => {
    const stream = {
      url, closed: false, close() { this.closed = true; },
      addEventListener(type, callback) { this.accept = callback; },
      push(run) { this.accept({ data: JSON.stringify({ run }), lastEventId: String(run.revision) }); },
    };
    streams.push(stream);
    return stream;
  };
  let time = 0;
  let rest = { ...loopMember, revision: 1, nodes: { clarify: { status: 'running', attempt: 1 } } };
  let scope;
  const source = new LoopForgeSource((projects, meta) => { scope = { projects, ...meta }; }, () => {}, {
    interval: 0,
    openEvents: makeStream,
    now: () => new Date(time),
    read: async path => ({
      '/auth/current': { user: { id: 'fixture' } }, '/projects': [{ id: 'p' }],
      '/issues?limit=100&offset=0': [{ id: 'current', projectId: 'p' }],
      '/assistant/sessions': [], '/issues/current/conversations': [], '/runs': [rest],
      '/runs/loop-r': rest, '/runs/loop-r/preview': { id: 'preview', runId: 'loop-r', status: 'pending' },
    })[path],
  });
  try {
    await source.refresh();
    source.watch(scope.projects[0], null, 'current', { id: 'loop-r', follow: true });
    await source.refresh();
    assert.equal(streams.length, 1);
    assert.equal(streams[0].url, '/loopforge/api/runs/loop-r/stream');
    assert.equal(scope.loopTransport, 'connecting');
    streams[0].push({ ...loopMember, revision: 3 });
    assert.equal(scope.loopTransport, 'sse');
    assert.equal(scope.loopDetails['loop-r'].run.revision, 3);
    await source.refresh(); // Older REST response must leave the push intact.
    assert.equal(scope.loopDetails['loop-r'].run.revision, 3);
    assert.ok(!scope.loopDetails['loop-r'].stale);
    streams[0].push({ ...loopMember, revision: 2 });
    assert.equal(scope.loopDetails['loop-r'].run.revision, 3);
    streams[0].onerror();
    assert.equal(scope.loopTransport, 'poll');
    assert.ok(streams[0].closed);
    rest = { ...loopMember, revision: 4, status: 'paused' };
    await source.refresh();
    assert.equal(scope.loopDetails['loop-r'].run.status, 'paused');
    assert.equal(streams.length, 1);
    time += 2500;
    await source.refresh();
    assert.equal(streams.length, 2);
    streams[1].push({ ...rest, revision: 5, executionContext: { projectId: 'p', issueId: 'other' } });
    assert.equal(scope.loopTransport, 'poll');
    assert.equal(scope.loopDetails['loop-r'].run.revision, 4);
    await source.refresh({ manual: true });
    assert.equal(streams.length, 3);
    source.watch(scope.projects[0], null, 'current', { id: 'loop-r', follow: false });
    streams[2].push({ ...loopMember, revision: 6 });
    assert.equal(scope.loopDetails['loop-r'].run.revision, 4);
    assert.ok(streams[2].closed);
  } finally {
    source.destroy();
  }
});

test('same-name issues use distinct native IDs and reject ambiguous, missing and cross-project links', () => {
  const projects = [{ id: 'a', key: 'QA' }, { id: 'b', key: 'QB' }];
  const issues = [{ id: 'one', title: '同名', number: 1, projectId: 'a' },
    { id: 'two', title: '同名', number: 2, projectId: 'a' }, { id: 'b-one', projectId: 'b' }];
  const good = { id: 'good', issueId: 'one', projectId: 'a' };
  const scoped = { id: 'scoped', projectId: 'a' };
  const cross = { id: 'cross', issueId: 'b-one', projectId: 'a' };
  const loose = { id: 'loose', title: '同名', projectId: 'a' };
  const missing = { id: 'missing', issueId: 'deleted', projectId: 'a' };
  const ambiguous = { id: 'ambiguous', issueId: 'two', projectId: 'a' };
  const data = { projects, issues, sessions: [good, scoped, cross, loose, missing, ambiguous],
    issueConversations: { one: { state: 'ready', items: [good, scoped, ambiguous] } },
    runs: [{ id: 'loop', executionContext: { issueId: 'one', projectId: 'a' } },
      { id: 'workspace', kind: 'workspace', executionContext: { issueId: 'one', projectId: 'a' } },
      { id: 'cross-loop', executionContext: { issueId: 'one', projectId: 'b' } }] };
  const [a, b] = projectState(data);
  assert.deepEqual(a.issues.map(issue => issueLabel(a, issue)), ['QA-1', 'QA-2']);
  assert.deepEqual(a.issueThreads.one.sessions.map(session => session.id), ['good', 'scoped']);
  assert.deepEqual(a.issueThreads.one.runs.map(run => run.id), ['loop']);
  assert.deepEqual(a.issueThreads.two.runs, []);
  assert.deepEqual(b.issueThreads['b-one'].sessions, []);
  assert.equal(a.issueThreads.one.conflict, true);
  assert.equal(a.issueThreads.two.conflict, true);
  const states = Object.fromEntries(a.sessions.map(session => [session.id, session.issueLink.state]));
  assert.equal(states.cross, 'conflict');
  assert.equal(states.loose, 'unlinked');
  assert.equal(states.missing, 'unavailable');
  const [contradicted] = projectState({ ...data, issueConversations: { one: { state: 'ready', items: [] } } });
  assert.equal(contradicted.sessions.find(session => session.id === 'good').issueLink.state, 'conflict');
  assert.deepEqual(contradicted.issueThreads.one.sessions, []);
  assert.equal(links.issueConversation('a', 'one'), 'http://127.0.0.1:8090/?projectId=a&chatIssue=one#/collaboration');
});

test('a completed clarification reply without an attachment cannot use another generation’s evidence', () => {
  const original = evolutionDemo.at(-1).facts;
  const clarification = deliveryEvolution({ ...original,
    session: { ...original.session, generationId: 'clarification-only', generationStatus: 'completed' } });
  assert.equal(clarification.status, '回复完成 · 本轮无产物');
  assert.equal(clarification.artifact, undefined);
  assert.equal(clarification.verified, false);
  assert.notEqual(clarification.stage, 'delivered');
});

test('stability requires the same delivery artifact, independent verification, and available preview', () => {
  const finished = evolutionDemo.at(-1);
  assert.equal(finished.evolution.stage, 'delivered');
  assert.equal(finished.evolution.accepted, false);
  for (const field of ['projectId', 'sessionId', 'runId', 'artifactId']) {
    const mismatch = deliveryEvolution({ ...finished.facts, evidence: { ...finished.facts.evidence, [field]: 'other' } });
    assert.equal(mismatch.stage, 'artifact');
    assert.equal(mismatch.verified, false);
    assert.equal(mismatch.available, false);
  }
  const unavailable = deliveryEvolution({ ...finished.facts, evidence: { ...finished.facts.evidence, available: false } });
  assert.equal(unavailable.stage, 'verified');
  assert.equal(unavailable.available, false);
  const denied = deliveryEvolution({ ...finished.facts, evidence: { ...finished.facts.evidence, verification: 'failed' } });
  assert.equal(denied.stage, 'artifact');
  assert.equal(denied.problem, true);
  assert.equal(denied.status, '验证未通过');
});

test('outdated facts cannot evolve a delivery and fixture states preserve one identity', () => {
  const [unknown, submitted, executing, waiting, failed] = evolutionDemo;
  assert.equal(unknown.evolution.stage, 'unknown');
  assert.equal(submitted.evolution.stage, 'submitted');
  assert.equal(waiting.evolution.target, executing.evolution.target);
  assert.equal(failed.evolution.target, executing.evolution.target);
  assert.equal(waiting.evolution.blocked, true);
  assert.equal(failed.evolution.problem, true);
  const offline = deliveryEvolution({ ...evolutionDemo.at(-1).facts, healthy: false }, executing.evolution);
  assert.equal(offline.stage, 'executing');
  assert.equal(offline.target, executing.evolution.target);
  assert.equal(offline.stale, true);
  assert.equal(new Set(evolutionDemo.map(event => event.evolution.key)).size, 1);
});

test('a second generation in the same session cannot inherit a prior attachment, receipt or successful state', () => {
  const original = evolutionDemo.at(-1).facts;
  const first = { ...original, session: { ...original.session, generationId: 'first', generationStatus: 'completed' },
    artifact: { ...original.artifact, generationId: 'first' }, evidence: { ...original.evidence, generationId: 'first' } };
  const published = deliveryEvolution(first);
  assert.equal(published.stage, 'delivered');
  const uncertain = deliveryEvolution({ ...first, artifact: { ...first.artifact, generationId: undefined }, attributionPending: true });
  assert.equal(uncertain.status, '产物归属待核实');
  assert.equal(uncertain.verified, false);
  const wrongReceipt = deliveryEvolution({ ...first, evidence: { ...first.evidence, generationId: 'other' } });
  assert.equal(wrongReceipt.stage, 'artifact');
  const pausedWithArtifact = deliveryEvolution({ ...first, session: { ...first.session, generationStatus: 'paused' } });
  assert.equal(pausedWithArtifact.status, '等待继续');
  assert.equal(pausedWithArtifact.blocked, true);
  const staleWorkspace = { ...first.run, status: 'failed', pauseRequested: true };
  const newActive = deliveryEvolution({ ...first, run: staleWorkspace,
    session: { ...first.session, generationId: 'second', generationStatus: 'running' } }, published);
  assert.equal(newActive.status, '执行中');
  assert.equal(newActive.blocked, false);
  for (const generationStatus of ['running', 'failed', 'cancelled']) {
    const current = deliveryEvolution({ ...first, session: { ...first.session, generationId: 'second', generationStatus } }, published);
    assert.equal(current.stage, 'executing');
    assert.notEqual(current.key, published.key);
    assert.equal(current.artifact, undefined);
    assert.equal(current.verified, false);
    assert.equal(current.available, false);
    assert.equal(current.problem, generationStatus !== 'running');
  }
});
