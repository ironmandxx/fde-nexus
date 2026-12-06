import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoopForgeSource, projectFormation, projectState } from './universe/loopforge.js';

const projectId = 'p';
const approvedAt = '2026-12-06T10:02:00Z';
const builtAt = '2026-12-06T10:00:00Z';
function fixture({ id = 'r', kind = 'web', status = 'succeeded', failure = 'summary',
  preview = 'ready', createdAt = builtAt, generation = 5 } = {}) {
  const artifact = { id: id + '-file', runId: id, nodeId: 'publish', attempt: 1,
    executionGeneration: generation, sha256: 'a'.repeat(64), createdAt,
    path: kind === 'web' ? 'dist/index.html' : 'out/result.xlsx', mediaType: kind === 'web' ? 'text/html' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  const verification = { ...artifact, id: id + '-check', sha256: 'b'.repeat(64), path: 'check.json', mediaType: 'application/json' };
  const approval = { ...artifact, id: id + '-decision', nodeId: 'accept', sha256: 'c'.repeat(64),
    path: 'decision.md', mediaType: 'text/markdown', createdAt: approvedAt };
  const linked = { id, projectId, executionGeneration: generation, revision: 8, status, createdAt, artifactCount: 3 };
  const run = { ...linked, artifacts: [artifact, verification, approval],
    nodes: { test: { status: status === 'failed' && failure === 'test' ? 'failed' : 'succeeded', attempt: 1 },
      publish: { status: 'succeeded', attempt: 1 }, accept: { status: 'succeeded', attempt: 1, finishedAt: approvedAt },
      summary: { status: status === 'failed' && failure === 'summary' ? 'failed' : 'succeeded', attempt: 1 } },
    workflowSnapshot: { id: 'custom', version: 2, revision: 9, preview: kind === 'web' ? { enabled: true } : undefined,
      nodes: ['test', 'publish', 'accept', 'summary'].map(id => ({ id, type: id === 'accept' ? 'approval' : 'script' })),
      edges: [['test','publish'],['publish','accept'],['accept','summary']].map(([source,target]) => ({source,target,when:'success'})) } };
  const bind = a => ({ id: a.id, nodeId: a.nodeId, attempt: a.attempt, sha256: a.sha256 });
  const evidence = { runId: id, revision: linked.revision, executionGeneration: generation,
    artifacts: [{ ...bind(artifact), kind, archive: 'ready', check: bind(verification) }],
    approvals: [bind(approval)], preview: { state: preview, artifactId: preview === 'ready' ? artifact.id : undefined } };
  return { linked, run, evidence, artifact };
}
function result(...fixtures) {
  return projectState({ projects: [{ id: projectId }], issues: [], sessions: [], runs: fixtures.map(f => f.linked),
    loopDetails: Object.fromEntries(fixtures.map(f => [f.linked.id, { run: f.run, resultEvidence: f.evidence }])),
  })[0];
}

test('A: a direct Excel run is downloadable and its scoped human approval counts', () => {
  const f = fixture({ kind: 'file', preview: 'not-required' });
  const p = result(f);
  assert.equal(p.availableResults[0]?.file.id, f.artifact.id);
  assert.equal(p.availableResults[0].accepted, true);
  assert.equal(p.availableResults[0].issueId, undefined);
});

test('B: a direct web run has a downloadable exact file and ready preview', () => {
  const f = fixture();
  const p = result(f);
  assert.equal(p.availableResults[0]?.previewState, 'ready');
  assert.equal(p.availableResults[0].archiveState, 'ready');
  assert.equal(p.form, 'planet');
});

test('C: downstream summary failure keeps verified delivery and exposes the exception', () => {
  const f = fixture({ status: 'failed' });
  const p = result(f);
  assert.equal(p.availableResults[0]?.run.id, f.run.id);
  assert.deepEqual(p.availableResults[0].failedNodes.map(n => n.id), ['summary']);
  assert.match(p.status, /异常/);
});

test('D: an upstream application test failure blocks verification', () => {
  const p = result(fixture({ status: 'failed', failure: 'test' }));
  assert.equal(p.results?.[0]?.verification, 'failed');
  assert.equal(p.availableResults.length, 0);
});

test('E: the source probes a project run even when the list has no preview configuration', async () => {
  const f = fixture();
  const paths = [];
  let latest;
  const source = new LoopForgeSource(projects => { latest = projects[0]; }, () => {}, { interval: 0, read: async route => {
    paths.push(route);
    return ({ '/auth/current': { user: { id: 1 } }, '/projects': [{ id: projectId }],
      '/issues?limit=100&offset=0': [], '/assistant/sessions': [], '/runs': [f.linked],
      '/runs/r': f.run, '/runs/r/preview': { id: 'pv', runId: 'r', status: 'ready' },
      '/runs/r/result-evidence': f.evidence,
    })[route];
  } });
  try {
    await source.refresh();
    assert.ok(paths.includes('/runs/r/preview'));
    assert.equal(latest.availableResults[0]?.file.id, f.artifact.id);
  } finally { source.destroy(); }
});

test('F: keep an earlier usable result when the newest fails, and default to the newly verified result when available', () => {
  const old = fixture({ id: 'old' });
  const next = fixture({ id: 'new', status: 'failed', failure: 'test', createdAt: '2026-12-06T10:01:00Z' });
  let p = result(old, next);
  assert.equal(p.defaultResult?.run.id, 'old');
  assert.equal(p.results[0].run.id, 'new');
  assert.equal(projectFormation(p, true), null);
  next.run.nodes.test.status = 'succeeded';
  next.run.nodes.summary.status = 'failed';
  p = result(old, next);
  assert.equal(p.defaultResult?.run.id, 'new');
  assert.equal(p.availableResults.length, 2);
});

test('G/H: preserve download and distinguish expired, absent, forbidden and failed preview checks', () => {
  for (const preview of ['expired', 'missing', 'forbidden', 'unavailable']) {
    const p = result(fixture({ preview }));
    assert.equal(p.results?.[0]?.archiveState, 'ready');
    assert.equal(p.results[0].previewState, preview);
    assert.equal(p.availableResults.length, 0);
  }
});

test('another generation, attempt, digest, run or project cannot lend a receipt or approval', () => {
  for (const change of [
    f => { f.evidence.executionGeneration--; }, f => { f.evidence.runId = 'other'; },
    f => { f.evidence.artifacts[0].sha256 = 'd'.repeat(64); }, f => { f.evidence.artifacts[0].attempt++; },
    f => { f.run.executionContext = { projectId: 'other' }; },
  ]) {
    const f = fixture();
    change(f);
    assert.equal(result(f).availableResults.length, 0);
  }
  const f = fixture();
  f.run.artifacts[2].createdAt = '2026-12-06T09:30:00Z';
  assert.equal(result(f).availableResults[0]?.accepted, false);
});

test('parallel results share a project without claiming a current or historical version', () => {
  const excel = fixture({ id: 'excel', kind: 'file' });
  const webpage = fixture({ id: 'web', createdAt: '2026-12-06T10:01:00Z' });
  const report = fixture({ id: 'report', kind: 'file', createdAt: '2026-12-06T10:01:30Z' });
  report.linked.issueId = report.run.issueId = 'another-issue';
  const p = result(excel, webpage, report);
  assert.deepEqual(p.availableResults.map(item => item.run.id), ['report', 'web', 'excel']);
  assert.equal(p.defaultResult?.run.id, 'report');
  assert.ok(p.availableResults.every(item => !item.supersedes && !item.currentVersion));
});

test('bounded rounds scan beyond six recent attempts and expose the remaining count', async () => {
  const earliest = fixture({ id: 'old-valid' });
  const recent = Array.from({ length: 9 }, (_, n) => fixture({ id: 'probe-' + n,
    status: 'failed', failure: 'test', createdAt: new Date(Date.parse(builtAt) + (n + 1)*1000).toISOString() }));
  const fixtures = [...recent, earliest];
  let latest;
  let reads = 0;
  const source = new LoopForgeSource(projects => { latest = projects[0]; }, () => {}, { interval: 0, read: async route => {
    const top = { '/auth/current': { user: { id: 1 } }, '/projects': [{ id: projectId }],
      '/issues?limit=100&offset=0': [], '/assistant/sessions': [], '/runs': fixtures.map(f => f.linked) };
    if (Object.hasOwn(top, route)) return top[route];
    const f = fixtures.find(f => route.split('/')[2] === f.run.id);
    if (route.endsWith('/result-evidence')) return f.evidence;
    if (route.endsWith('/preview')) return { id: 'preview', runId: f.run.id, status:'ready' };
    reads++;
    return f.run;
  } });
  try {
    for (let i = 0; i < 4; i++) {
      const prior = reads;
      await source.refresh();
      assert.ok(reads - prior <= 3);
      assert.equal(latest.resultScan.total, 10);
      assert.equal(latest.resultScan.unchecked, Math.max(0, 10 - (i + 1)*3));
    }
    assert.equal(latest.defaultResult.run.id,'old-valid');
  } finally { source.destroy(); }
});

test('direct Run facts follow the actual attempt through failure, retry, validation and delivery', () => {
  const f = fixture();
  const target = { ...f.run.nodes };
  f.run.workflowSnapshot.nodes.push({ id:'make', type:'agent', metricStage:'development' });
  f.run.workflowSnapshot.nodes.find(node => node.id === 'test').metricStage = 'testing';
  const generation = f.run.executionGeneration;
  const frame = (revision, status, nodes, artifacts = [], evidence = null, executionGeneration = generation) => {
    f.linked = { ...f.linked, revision, status, executionGeneration };
    f.run = { ...f.run, revision, status, nodes, artifacts, executionGeneration };
    f.evidence = evidence && { ...evidence, revision };
    return result(f);
  };
  const final = f.evidence;
  const artifacts = f.run.artifacts;
  let p = frame(1, 'queued', { make: { status:'pending', attempt:0 } });
  assert.equal(p.loopFacts.r?.stage, 'submitted');
  p = frame(2, 'running', { make: { status:'running', attempt:1 } });
  assert.equal(projectFormation(p,true)?.stage, 'executing');
  p = frame(3, 'failed', { make: { status:'failed', attempt:1 } });
  assert.ok(p.loopFacts.r.blocked);
  p = frame(4, 'running', { make: { status:'running', attempt:2 } }, artifacts, final, generation+1);
  assert.equal(p.loopFacts.r.stage,'executing');
  assert.equal(p.loopFacts.r.verified,false);
  p = frame(5, 'running', { ...target, test: { status:'running', attempt:1 } }, [], null, generation+1);
  assert.equal(p.loopFacts.r.stage,'verifying');
  p = frame(6, 'succeeded', target, artifacts.map(a => ({ ...a, executionGeneration:generation+1 })),
    { ...final, executionGeneration:generation+1 }, generation+1);
  assert.equal(p.loopFacts.r.stage,'delivered');
  assert.equal(p.defaultResult.file.id,f.artifact.id);
  assert.equal(projectFormation(p,true),null);
});
