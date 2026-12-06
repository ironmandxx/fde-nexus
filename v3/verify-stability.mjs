import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoopForgeSource, loopEvolution, newerRun, projectState } from './universe/loopforge.js';

const projectId = 'p';
const issueId = 'i';
const scope = { projectId, issueId };
const policies = {
  'custom:2:3': { intake: 'clarify', blueprint: 'design', writing: 'implement', checks: 'test', publish: 'deliver' },
};
const artifact = { id: 'a', runId: 'r', nodeId: 'publish', attempt: 1, sha256: 'a'.repeat(64) };
const finalRun = { id: 'r', workflowId: 'custom', workflowSnapshot: { id: 'custom', version: 2, revision: 3 },
  executionContext: scope, executionGeneration: 5, revision: 10, status: 'succeeded',
  nodes: { publish: { status: 'succeeded', attempt: 1 } }, artifacts: [artifact] };
const receipt = { kind: 'loop', ...scope, runId: 'r', executionGeneration: 5, artifactId: 'a', nodeId: 'publish',
  attempt: 1, sha256: artifact.sha256, deliveryKind: 'file', verification: 'passed', acceptance: 'accepted' };
const evolve = (run, change = {}, last) => loopEvolution({ ...scope, member: run, detail: { run },
  healthy: true, phasePolicies: policies, receipts: [receipt], ...change }, last);

test('same LOOP artifact can be independently verified, accepted, and surfaced in the project', () => {
  const evolved = evolve(finalRun);
  assert.equal(evolved.stage, 'delivered');
  assert.ok(evolved.verified && evolved.accepted && evolved.deliverable);
  const [project] = projectState({ projects: [{ id: projectId }], issues: [{ id: issueId, projectId }], sessions: [],
    runs: [finalRun], loopDetails: { r: { run: finalRun } }, phasePolicies: policies, receipts: [receipt] });
  assert.equal(project.availableResults[0]?.file.id, 'a');
});

test('web delivery requires a same-version, reachable preview in addition to verification', () => {
  const web = { ...receipt, deliveryKind: 'web' };
  const waiting = evolve(finalRun, { receipts: [web] });
  assert.equal(waiting.verified, true);
  assert.equal(waiting.deliverable, false);
  assert.equal(waiting.stage, 'verified');
  assert.equal(evolve(finalRun, { receipts: [{ ...web, available: true, href: 'http://localhost:49152/' }] }).stage, 'delivered');
});

test('explicit frozen workflow mapping handles different IDs, concurrent nodes and unrecognized versions', () => {
  const running = { ...finalRun, status: 'running', artifacts: [], nodes: {
    intake: { status: 'running', attempt: 1 }, writing: { status: 'running', attempt: 1 },
  } };
  const current = evolve(running);
  assert.equal(current.stage, 'executing');
  assert.deepEqual(current.phase.active.sort(), ['clarify', 'implement']);
  const unknown = evolve({ ...running, workflowSnapshot: { ...running.workflowSnapshot, revision: 4 } });
  assert.equal(unknown.phase.source, 'unknown');
  assert.equal(unknown.status, '执行中 · 阶段未识别');
  assert.equal(unknown.target.facets, 0);
});

test('new Run lease generation and retried node never adopt old proof or the old shape', () => {
  const prior = evolve(finalRun);
  const resumed = { ...finalRun, executionGeneration: 6, revision: 2, status: 'waiting',
    nodes: { intake: { status: 'pending', attempt: 0 }, publish: { status: 'pending', attempt: 2 } } };
  const next = evolve(resumed, {}, prior);
  assert.notEqual(next.key, prior.key);
  assert.equal(next.verified, false);
  assert.equal(next.artifacts.length, 0);
  assert.equal(next.stage, 'submitted');
  assert.equal(newerRun(finalRun, resumed), resumed);
  assert.equal(newerRun(resumed, finalRun), resumed);
  const retried = { ...resumed, executionGeneration: 5, revision: 11 };
  assert.equal(evolve(retried, {}, prior).stage, 'submitted');
});

test('fixed object rereads its terminal details without enabling SSE or switching Run', async () => {
  let listed = { ...finalRun, revision: 9, status: 'running', artifacts: [] };
  let snapshot;
  const other = { ...finalRun, id: 'newer-run', revision: 12 };
  const source = new LoopForgeSource((projects, meta) => { snapshot = { projects, ...meta }; }, () => {}, {
    interval: 0, openEvents: () => assert.fail('fixed view must not subscribe'),
    read: async r => ({
      '/auth/current': { user: { id: 1 } }, '/projects': [{ id: projectId }], '/issues?limit=100&offset=0': [{ id: issueId, projectId }],
      '/assistant/sessions': [], '/runs': [listed, other], '/issues/i/conversations': [],
      '/runs/r': listed, '/runs/newer-run': other, '/runs/r/preview': { id: 'pv', runId: 'r', status: 'ready' },
    })[r],
  });
  try {
    await source.refresh();
    source.watch(snapshot.projects[0], null, issueId, { id: 'r', follow: false });
    await source.refresh();
    assert.equal(snapshot.loopDetails.r.run.status, 'running');
    listed = finalRun;
    await source.refresh();
    assert.equal(snapshot.loopDetails.r.run.status, 'succeeded');
    assert.equal(snapshot.loopDetails.r.run.artifacts[0].id, 'a');
    assert.equal(snapshot.loopDetails.r.preview.state, 'ready');
  } finally { source.destroy(); }
});

test('late SSE cannot cross Run, Issue or project selection, and permission loss closes the current stream', async () => {
  const projects = [{ id: 'p' }, { id: 'q' }];
  const issues = [{ id: 'i', projectId: 'p' }, { id: 'j', projectId: 'p' }, { id: 'k', projectId: 'q' }];
  const runs = issues.flatMap(issue => (issue.id === 'i' ? ['r', 'r2'] : [issue.id + '-run']).map(id => ({
    ...finalRun, id, executionContext: { projectId: issue.projectId, issueId: issue.id },
    status: 'running', artifacts: [],
  })));
  const streams = [];
  let visible = true;
  let state;
  const source = new LoopForgeSource((projects, meta) => { state = { projects, ...meta }; }, () => {}, {
    interval: 0,
    openEvents: url => {
      const stream = { url, close() { this.closed = true; }, addEventListener(_, callback) { this.receive = callback; } };
      streams.push(stream);
      return stream;
    },
    read: async r => ({
      '/auth/current': { user: { id: 1, isGuest: !visible } }, '/projects': projects, '/issues?limit=100&offset=0': issues,
      '/assistant/sessions': [], '/runs': runs,
    })[r] ?? runs.find(run => r === '/runs/' + run.id) ?? [],
  });
  const send = (stream, run) => stream.receive({ data: JSON.stringify({ run }), lastEventId: String(run.revision) });
  try {
    await source.refresh();
    for (const run of runs) {
      const ids = run.executionContext;
      source.watch(state.projects.find(project => project.id === ids.projectId), null, ids.issueId, { id: run.id, follow: true });
      await source.refresh();
      const current = streams.at(-1);
      assert.match(current.url, new RegExp('/' + run.id + '/stream$'));
      if (streams.length > 1) {
        const previous = streams.at(-2);
        assert.equal(previous.closed, true);
        send(previous, { ...run, revision: 21 });
        assert.equal(state.loopDetails[run.id].run.revision, 10);
      }
      const oldEvents = [{ runId: run.id, type: 'run.test.finished', timestamp: '2026-12-05T05:00:00Z' }];
      send(current, { ...run, events: oldEvents });
      assert.deepEqual(state.loopDetails[run.id].run.events, oldEvents);
      send(current, { ...run, revision: 11 });
      assert.deepEqual(state.loopDetails[run.id].run.events, oldEvents, 'a slim update in the same generation retains its context');
      send(current, { ...run, executionGeneration: 6 });
      assert.equal(state.loopDetails[run.id].run.executionGeneration, 6);
      assert.deepEqual(state.loopDetails[run.id].run.events || [], [], 'a retried Run must not display a prior generation event as its latest fact');
    }
    visible = false;
    await source.refresh();
    send(streams.at(-1), { ...runs.at(-1), revision: 30 });
    assert.equal(streams.at(-1).closed, true);
    assert.deepEqual(state.projects, []);
  } finally { source.destroy(); }
});
