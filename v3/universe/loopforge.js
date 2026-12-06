const base = '/loopforge/api';
const deployment = globalThis.NEXUS_DEPLOYMENT;
const native = deployment?.loopforgeUrl || 'http://127.0.0.1:8090/';
const activeRunStates = new Set(['queued', 'running', 'waiting', 'approval', 'paused', 'pausing', 'cancelling']);
const runOrder = ['running', 'approval', 'pausing', 'paused', 'queued', 'waiting', 'cancelling'];
const activeGenerationStates = new Set(['queued', 'running', 'streaming', 'generating']);
const terminalIssues = new Set(['done', 'closed', 'cancelled', 'canceled', 'resolved']);
const attentionNodes = new Set(['waiting_approval', 'waiting_human']);
const lists = { projects: '/projects', issues: '/issues', sessions: '/assistant/sessions', runs: '/runs' };
const labels = {
  queued: '排队中', running: '执行中', approval: '待审批', paused: '已暂停', pausing: '暂停中',
  waiting: '等待中', failed: '执行失败', succeeded: '执行完成', cancelled: '已取消', unknown: '状态未识别', cancelling: '取消中',
  workspace: '会话工作区',
};
const loopNodeActivity = { clarify: '需求定型中', design: '方案设计中', implement: '开发实现中', review: '独立评审中', test: '测试验证中', deliver: '交付汇总中' };
// An optional local policy is keyed by the exact frozen workflow identity.
const loopPhasePolicies = deployment?.phasePolicies || {};

export const links = {
  home: native,
  login: new URL('login.html', native).href,
  settings: native + '#/settings/executors/quick-access',
  projects: native + '#/projects',
  attachment(id) { return new URL('api/assistant/attachments/' + encodeURIComponent(id), native).href; },
  issueConversation(projectId, issueId) {
    const url = new URL(native);
    url.search = new URLSearchParams({ projectId, chatIssue: issueId });
    url.hash = '/collaboration';
    return url.href;
  },
  item(section, id, projectId) {
    const url = new URL(native);
    if (projectId) url.searchParams.set('projectId', projectId);
    if (id && section === 'issues') url.searchParams.set('issueId', id);
    if (id && section === 'collaboration') url.searchParams.set('chatSession', id);
    url.hash = '/' + section + (id && section !== 'issues' ? '/' + encodeURIComponent(id) : '');
    return url.href;
  },
};
for (const [key, section] of Object.entries({ issues: 'issues', bot: 'collaboration', workflows: 'sops', designer: 'flow', runs: 'runs' })) {
  links[key] = links.item(section);
}

async function read(path, signal) {
  const response = await fetch(base + path, { signal, credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) {
    const error = new Error('LoopForge HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

class ContractError extends Error {}

function rows(value) {
  if (!Array.isArray(value) && !Array.isArray(value?.items)) throw new ContractError('LoopForge 列表格式不匹配');
  const items = Array.isArray(value) ? value : value.items;
  if (items.some(item => !item || typeof item.id !== 'string' || !item.id)) throw new ContractError('LoopForge 条目标识缺失');
  return items;
}

function supportsReadContract(catalog) {
  const paths = new Set((Array.isArray(catalog?.operations) ? catalog.operations : [])
    .filter(item => item?.method === 'GET' && item.readOnly === true && typeof item.path === 'string')
    .map(item => item.path.replace(/\{[^}]+\}/g, '{}')));
  return ['/api/projects', '/api/issues', '/api/assistant/sessions', '/api/runs', '/api/runs/{}']
    .every(path => paths.has(path));
}

export async function readIssues(fetcher, signal) {
  const items = new Map();
  let offset = 0;
  for (let page = 0; page < 25; page++) {
    const result = await fetcher('/issues?limit=100&offset=' + offset, signal);
    if (Array.isArray(result)) {
      if (offset) throw new Error('LoopForge 需求分页中断');
      return rows(result); // Earlier bridge and the unpaged native endpoint.
    }
    const batch = rows(result);
    if (result.offset !== offset || typeof result.hasMore !== 'boolean' || !Number.isInteger(result.total)) {
      throw new Error('LoopForge 需求分页回执无效');
    }
    batch.forEach(item => items.set(item.id, item));
    offset += batch.length;
    if (!result.hasMore) {
      if (items.size !== result.total) throw new Error('LoopForge 需求列表同步期间发生变化');
      return [...items.values()];
    }
    if (!batch.length) break;
  }
  throw new Error('LoopForge 需求分页超过本次同步范围');
}

const date = entry => Date.parse(entry.updatedAt || entry.createdAt || '') || 0;
const sorted = items => items?.toSorted((a,b) => date(b) - date(a)) ?? null;
const explicitProject = item => item.projectId || item.executionContext?.projectId || item.repository?.projectId;
const issueIdOf = item => item.issueId || item.executionContext?.issueId;

// An Issue is optional for a native project Run; an explicit one must still match.
export function selectLoopRun(project, issueId, runId) {
  const members = issueId ? project?.issueThreads?.[issueId]?.runs : project?.resultCandidates;
  return members?.find(run => sameLoop(run, project.id, issueId, runId));
}

export function issueLabel(project, issue) {
  return project.key && Number.isInteger(issue.number) && issue.number > 0 ? `${project.key}-${issue.number}` : issue.id;
}

export const issueStatus = issue => ({ open: '待处理', todo: '待处理', pending: '待处理', draft: '草稿',
  in_progress: '处理中', in_review: '评审中', done: '已完成', closed: '已关闭', cancelled: '已取消',
  canceled: '已取消', resolved: '已解决' })[issue.status] || issue.status || '未知';

export function runState(run) {
  if (run.kind === 'workspace') return 'workspace';
  if (['failed', 'error'].includes(run.status)) return 'failed';
  if (['succeeded', 'completed'].includes(run.status)) return 'succeeded';
  if (['cancelled', 'canceled'].includes(run.status)) return 'cancelled';
  if (run.cancelRequested && ['running', 'waiting', 'queued'].includes(run.status)) return 'cancelling';
  if (run.status === 'paused' || (run.pauseRequested && run.status === 'waiting')) return 'paused';
  if (run.pauseRequested && run.status === 'running') return 'pausing';
  if (run.status === 'waiting_approval' || (['waiting', 'running'].includes(run.status) &&
    Object.values(run.nodes || {}).some(node => attentionNodes.has(node?.status)))) return 'approval';
  if (['queued', 'pending'].includes(run.status)) return 'queued';
  return ['running', 'waiting'].includes(run.status) ? run.status : 'unknown';
}

export function newerRun(previous, current) {
  if (!previous || !current || previous.id !== current.id) return current;
  if (Number.isInteger(previous.executionGeneration) && Number.isInteger(current.executionGeneration) &&
      previous.executionGeneration !== current.executionGeneration) {
    return previous.executionGeneration > current.executionGeneration ? previous : current;
  }
  if (Number.isInteger(previous.revision) && Number.isInteger(current.revision)) {
    return previous.revision > current.revision ? previous : current;
  }
  return date(previous) > date(current) ? previous : current;
}

export const runLabel = run => labels[runState(run)];
export const sessionLabel = session => ({
  idle: '未开始生成', queued: '排队中', running: '生成中', streaming: '生成中',
  generating: '生成中', completed: '回复完成', failed: '生成失败', interrupted: '生成中断',
  cancelled: '已取消', canceled: '已取消', stopped: '已停止', timeout: '生成超时',
})[session.generationStatus] || '生成状态未识别';

const hasArtifact = item => Number(item.artifactCount) > 0 || item.artifacts?.length > 0 ||
  (typeof item.artifacts === 'number' && item.artifacts > 0);
const runIds = session => [session.workspaceRunId, session.runId, ...(session.ownWorkspaceRunIds || [])].filter(Boolean);

function scopedIssue(item, issues, extraIds = []) {
  const keys = new Set([item.issueId, item.executionContext?.issueId, ...extraIds].filter(Boolean));
  if (!keys.size) return { state: 'unlinked' };
  if (keys.size !== 1) return { state: 'conflict', ids: [...keys] };
  const [id] = keys;
  const issue = issues.get(id);
  if (!issue) return { state: 'unavailable', id };
  const projects = [item.projectId, item.executionContext?.projectId, item.repository?.projectId].filter(Boolean);
  if (projects.some(project => project !== issue.projectId)) return { state: 'conflict', ids: [id] };
  return { state: 'linked', id };
}

export function projectState(data) {
  const issueById = new Map(data.issues?.map(issue => [issue.id, issue]));
  const runById = new Map(data.runs?.map(run => [run.id, run]));
  const memberships = new Map();
  for (const [issueId, lookup] of Object.entries(data.issueConversations || {})) {
    if (lookup?.state !== 'ready' || lookup.stale) continue;
    for (const session of lookup?.items || []) {
      if (!memberships.has(session.id)) memberships.set(session.id, []);
      memberships.get(session.id).push(issueId);
    }
  }
  const linksBySession = new Map((data.sessions || []).map(session => {
    const link = scopedIssue(session, issueById, [data.sessionFiles?.[session.id]?.issueId, ...(memberships.get(session.id) || [])]);
    const lookup = data.issueConversations?.[link.id];
    const contradicted = link.state === 'linked' && lookup?.state === 'ready' && !lookup.stale && !memberships.get(session.id)?.includes(link.id);
    return [session.id, contradicted ? { state: 'conflict', ids: [link.id] } : link];
  }));
  const conflicts = new Set([...linksBySession.values()].filter(link => link.state === 'conflict').flatMap(link => link.ids));
  const direct = item => explicitProject(item) || issueById.get(issueIdOf(item))?.projectId;
  const sessionProject = session => direct(session) || runIds(session).map(id => runById.get(id)).filter(Boolean).map(direct).find(Boolean);
  const runProjects = new Map();
  for (const session of data.sessions || []) {
    const project = sessionProject(session);
    if (!project) continue;
    for (const id of runIds(session)) {
      if (!runProjects.has(id)) runProjects.set(id, new Set());
      runProjects.get(id).add(project);
    }
  }
  const runProject = run => direct(run) || (runProjects.get(run.id)?.size === 1 ? [...runProjects.get(run.id)][0] : undefined);
  const scoped = (items, id, owner) => sorted(items?.filter(item => owner(item) === id));
  return data.projects.toSorted((a,b) => a.id.localeCompare(b.id)).map(project => {
    const issues = scoped(data.issues, project.id, direct);
    const sessions = scoped(data.sessions, project.id, sessionProject)?.map(session => {
      const exact = linksBySession.get(session.id);
      // An associated issue can be shown only within this same visible project.
      const issueLink = exact.state === 'linked' && issueById.get(exact.id)?.projectId !== project.id
        ? { state: 'conflict', ids: [exact.id] } : exact;
      return { ...session, issueLink };
    });
    const sessionFacts = Object.fromEntries((sessions || []).filter(session => data.sessionFiles?.[session.id])
      .map(session => [session.id, data.sessionFiles[session.id]]));
    const runs = scoped(data.runs, project.id, runProject);
    const byIssue = (items, relation) => {
      const result = new Map();
      for (const item of items || []) {
        const link = relation(item);
        if (link.state !== 'linked') continue;
        if (!result.has(link.id)) result.set(link.id, []);
        result.get(link.id).push(item);
      }
      return result;
    };
    const conversationsByIssue = byIssue(sessions, session => session.issueLink);
    const runsByIssue = byIssue(runs?.filter(run => run.kind !== 'workspace'), run => scopedIssue(run, issueById));
    const issueThreads = Object.fromEntries((issues || []).map(issue => {
      const lookup = data.issueConversations?.[issue.id];
      const associated = conversationsByIssue.get(issue.id) || [];
      const unresolved = (lookup?.items || []).some(item => !associated.some(session => session.id === item.id));
      return [issue.id, {
        sessions: associated,
        conflict: conflicts.has(issue.id),
        lookup: lookup?.stale || unresolved ? 'partial' : lookup?.state,
        runs: runs ? runsByIssue.get(issue.id) || [] : null,
      }];
    }));
    const issueForRun = Object.fromEntries(Object.entries(issueThreads)
      .flatMap(([issueId, thread]) => thread.runs?.map(run => [run.id, issueId]) || []));
    const completedLoop = runs?.find(run => runState(run) === 'succeeded' && issueForRun[run.id]);
    const cachedCompletion = completedLoop && data.loopDetails?.[completedLoop.id];
    const completedDetail = cachedCompletion?.run && newerRun(completedLoop, cachedCompletion.run) !== cachedCompletion.run
      ? null : cachedCompletion;
    const activeIssues = issues?.filter(item => !terminalIssues.has(item.status));
    const activeRuns = runs?.filter(item => activeRunStates.has(runState(item)));
    const activeSessions = sessions?.filter(item => activeGenerationStates.has(item.generationStatus));
    const approvals = runs?.filter(run => runState(run) === 'approval');
    const failures = runs?.filter(run => runState(run) === 'failed');
    const currentErrors = runs?.filter(run => runState(run) === 'running' && Object.values(run.nodes || {}).some(node => node?.status === 'failed'));
    const artifactRefs = runs?.filter(hasArtifact);
    const sessionArtifacts = sessions?.flatMap(session => (data.sessionFiles?.[session.id]?.items || [])
      .map(file => ({ session, file, stale: data.sessionFiles[session.id].stale })));
    const previewRefs = runs?.filter(run => data.previews?.[run.id]?.value)
      .map(run => ({ run, preview: data.previews[run.id].value, stale: data.previews[run.id].stale }));
    const latest = sorted([...(issues || []), ...(sessions || []), ...(runs || [])])[0];
    const healthState = [issues, sessions, runs].every(Boolean) && !data.degraded ? 'linked' : 'partial';
    const resultCandidates = (runs || []).filter(run => run.kind !== 'workspace' &&
      sameLoop(run, project.id, issueIdOf(run), run.id) &&
      scopedIssue(run, issueById).state !== 'conflict');
    const latestLoop = resultCandidates.toSorted((a, b) =>
      (Date.parse(b.createdAt) || date(b)) - (Date.parse(a.createdAt) || date(a)))[0];
    const failedCurrent = latestLoop && runState(latestLoop) === 'failed' ? latestLoop : null;
    const results = resultCandidates.flatMap(member => nativeResults(data.loopDetails?.[member.id], member, project.id,
      issueForRun[member.id], healthState !== 'linked'))
      .sort((a, b) => Date.parse(b.run.createdAt || b.file.createdAt || '') - Date.parse(a.run.createdAt || a.file.createdAt || ''));
    const resultErrors = resultCandidates.flatMap(run => {
      const detail = data.loopDetails?.[run.id];
      const error = detail?.resultError || detail?.error;
      return error ? [{ run, error }] : [];
    });
    const checked = resultCandidates.filter(run => {
      const detail = data.loopDetails?.[run.id];
      return detail?.checkedAt != null && detail.run && !detail.stale && !detail.error && !detail.resultError &&
        newerRun(run, detail.run) === detail.run;
    }).length;
    const resultScan = { total: resultCandidates.length, checked, unchecked: resultCandidates.length - checked };
    const loopFacts = Object.fromEntries(resultCandidates.map(run => {
      return [run.id, loopEvolution({ projectId: project.id, issueId: issueIdOf(run), member: run, detail: data.loopDetails?.[run.id],
        healthy: healthState === 'linked', receivedAt: data.receivedAt, receipts: data.receipts,
        receiptsStale: data.receiptsStale, phasePolicies: data.phasePolicies })];
    }));
    const availableResults = (data.receipts || []).flatMap(receipt => {
      if (receipt.projectId !== project.id || !receipt.generationId || !receipt.sha256 ||
          receipt.verification !== 'passed' || receipt.available !== true) return [];
      const matched = sessionArtifacts?.find(({ session, file }) => session.id === receipt.sessionId &&
        file.id === receipt.artifactId && file.generationId === receipt.generationId);
      const workspace = runs?.find(run => run.id === receipt.runId && run.kind === 'workspace');
      if (!matched || !workspace || !runIds(matched.session).includes(workspace.id)) return [];
      const { delivery, stage } = deliveryEvolution({ key: project.id + ':' + matched.session.id, projectId: project.id,
        session: { ...matched.session, generationId: receipt.generationId, generationStatus: 'completed', workspaceRunId: workspace.id },
        run: { ...workspace, projectId: project.id }, artifact: matched.file, evidence: receipt,
        healthy: !matched.stale && !data.receiptsStale && healthState === 'linked' });
      return stage === 'delivered' ? [{ ...matched, receipt, stale: delivery.stale }] : [];
    });
    for (const facts of Object.values(loopFacts)) {
      if (facts?.deliverable && facts.evidence && !results.some(item => item.run.id === facts.run.id && item.file.id === facts.artifact.id))
        availableResults.push({ file: facts.artifact, receipt: facts.evidence, stale: facts.stale,
        run: facts.run, issueId: facts.identity.issueId });
    }
    availableResults.unshift(...results.filter(item => item.usable));
    availableResults.sort((a, b) => (Date.parse(b.run?.createdAt || b.file.createdAt || b.file.publishedAt) || 0) -
      (Date.parse(a.run?.createdAt || a.file.createdAt || a.file.publishedAt) || 0));
    const defaultResult = availableResults[0];
    const form = availableResults.length ? 'planet' : activeSessions?.some(session => active.has(session.generationStatus)) ? 'vortex' : 'chaos';
    const states = new Set(activeRuns?.map(runState));
    const activePhase = activeRuns?.length === 1 ? loopFacts[activeRuns[0].id]?.phase : null;
    const activityLabel = activePhase?.active.length === 1 ? loopNodeActivity[activePhase.active[0]] :
      activePhase?.active.length === 0 ? '执行中 · 阶段未识别' : undefined;
    const activity = [...runOrder.filter(key => states.has(key)).map(key => key === 'running' && activityLabel ? activityLabel : labels[key]),
      ...(activeSessions?.length ? ['Main Bot 生成中'] : [])];
    const outcome = availableResults.length ? '已有可用成果' :
      sessionArtifacts?.length || artifactRefs?.length ? '已有产物 · 可用性待核实' : '未见已核实成果';
    const status = activity.join(' · ') || (healthState === 'partial' ? '活动覆盖不完整' :
      defaultResult ? defaultResult.failedNodes?.length || failedCurrent
        ? '已有可用成果 · 执行异常' : '已有可用成果' :
      completedLoop ? availableResults.length ? '已有可用成果' :
        !hasArtifact(completedLoop) && !completedDetail?.run?.artifacts?.length ? '执行完成 · 无产物' :
        completedDetail?.preview?.state === 'missing' ? '执行完成 · 暂无预览' : '执行完成 · 成果待核对' :
      activeIssues?.length ? '有活动需求' : runs?.some(run => runState(run) === 'unknown') ? '运行状态未知' : '未见活动');
    return {
      id: project.id, key: project.key, name: project.name || project.id, description: project.description, form, status,
      attention: Boolean(approvals?.length || currentErrors?.length), currentErrors,
      issues, issueThreads, sessions, sessionFacts, runs, approvals, failures, activeIssues, activeSessions, activeRuns, artifactRefs, previewRefs, sessionArtifacts,
      issueForRun, completedLoop, completedDetail, loopFacts, availableResults, defaultResult, results, resultErrors, resultCandidates, resultScan,
      latestLoop, failedCurrent, outcome, healthState,
      latestActivity: latest?.updatedAt || latest?.createdAt, receivedAt: data.receivedAt,
    };
  });
}

const errorState = error => ({401:'login', 403:'forbidden', 404:'missing', 410:'expired'})[error?.status] || 'unavailable';
const identity = user => String(user.id ?? user.username ?? user.name ?? 'local');
const nonPublic = error => [401, 403].includes(error?.status);

export class LoopForgeSource {
  constructor(onSnapshot, onConnection, options = {}) {
    this.onSnapshot = onSnapshot;
    this.onConnection = onConnection;
    this.read = options.read || read;
    this.interval = options.interval ?? 10000;
    this.external = options.external ?? deployment?.external ?? false;
    this.now = options.now || (() => new Date());
    this.previewScope = null;
    this.failures = 0;
    this.receipts = [];
    this.openEvents = options.openEvents ?? (typeof EventSource === 'function' ? url => new EventSource(url) : null);
    this.loopTransport = 'poll';
    this.streamFailures = 0;
    this.retryStreamAt = 0;
  }

  setReceipts(receipts, stale) {
    this.receipts = receipts;
    this.receiptsStale = stale;
    if (!this.data) return;
    this.data.receipts = receipts;
    this.data.receiptsStale = stale;
    this.emit();
    if (!this.previewRequest) void this.refreshPreviews();
  }

  clear() {
    this.stopLoopStream();
    this.data = null;
    this.user = null;
    this.compatible = false;
    this.lastSynced = null;
    this.onSnapshot([], { hasProjects: false });
  }

  offline() {
    this.stopLoopStream();
    this.request?.abort();
    this.previewRequest?.abort();
    clearTimeout(this.timer);
    this.onConnection({ state: 'offline', user: this.user, lastSynced: this.lastSynced });
  }

  schedule() {
    if (!this.interval || this.closed) return;
    if (this.failures >= 4) return;
    const fast = this.deliveryScope || this.loopScope?.follow && ['connecting', 'poll', 'settling'].includes(this.loopTransport);
    const wait = (fast ? Math.min(this.interval, 1250) : this.interval) * Math.min(2 ** this.failures, 6);
    this.timer = setTimeout(() => this.refresh(), wait);
  }

  async refresh({ manual = false } = {}) {
    if (this.closed) return;
    if (manual) {
      this.failures = 0;
      this.compatible = false;
      this.streamFailures = 0;
      this.retryStreamAt = 0;
    }
    clearTimeout(this.timer);
    this.request?.abort();
    const controller = this.request = new AbortController();
    const signal = controller.signal;
    const timeout = setTimeout(() => controller.abort('timeout'), 12000);
    try {
      const auth = await this.read('/auth/current', signal);
      if (signal.aborted) return;
      if (this.external && typeof auth?.user?.isGuest !== 'boolean') throw new ContractError('未知的身份回执');
      if (!auth?.user || auth.user.isGuest) {
        this.clear();
        this.onConnection({ state: 'login' });
        return;
      }
      if (this.user && identity(this.user) !== identity(auth.user)) this.clear();
      this.user = auth.user;
      if (this.external && !this.compatible) {
        if (!supportsReadContract(await this.read('/capabilities', signal))) throw new ContractError('缺少必需的 LoopForge 读取能力');
        this.compatible = true;
      }
      const keys = Object.keys(lists);
      const results = await Promise.allSettled(keys.map(key => key === 'issues'
        ? readIssues(this.read, signal)
        : this.read(lists[key], signal).then(value => key === 'runs' && value === null ? [] : rows(value))));
      if (signal.aborted) return;
      const report = Object.fromEntries(keys.map((key, index) => [key, results[index]]));
      if (results.some(result => result.reason?.status === 401) || report.projects.reason?.status === 403) {
        const state = results.some(result => result.reason?.status === 401) ? 'login' : 'forbidden';
        this.clear();
        this.onConnection({ state });
        return;
      }
      const previous = this.data || {};
      const errors = keys.filter(key => report[key].status === 'rejected');
      if (this.external && ['projects', 'runs'].some(key => report[key].reason instanceof ContractError)) {
        throw new ContractError('LoopForge 项目或运行列表格式不匹配');
      }
      const priorRuns = new Map(previous.runs?.map(run => [run.id, run]));
      const facts = key => report[key].status === 'fulfilled'
        ? key === 'runs' ? report[key].value.map(run => newerRun(priorRuns.get(run.id), run)) : report[key].value
        : nonPublic(report[key].reason) ? null : previous[key] ?? null;
      const projects = facts('projects');
      const retain = (entries, key) => {
        const ids = new Set(facts(key)?.map(item => item.id));
        return Object.fromEntries(Object.entries(entries || {}).filter(([id, entry]) => entry && ids.has(id))
          .map(([id, entry]) => [id, errors.includes(key) ? { ...entry, stale: true } : entry]));
      };
      this.data = { projects, issues: facts('issues'), sessions: facts('sessions'), runs: facts('runs'), receivedAt: this.now().toISOString(),
        degraded: errors.length > 0, previews: retain(previous.previews, 'runs'), sessionFiles: retain(previous.sessionFiles, 'sessions'),
        issueConversations: retain(previous.issueConversations, 'issues'), loopDetails: retain(previous.loopDetails, 'runs'),
        receipts: this.receipts, receiptsStale: this.receiptsStale };
      if (!errors.length) this.lastSynced = this.now();
      this.failures = errors.length ? this.failures + 1 : 0;
      this.onConnection({ state: errors.length === 0 ? 'live' : errors.length === keys.length || !projects ? 'unavailable' : 'partial',
        user: this.user, lastSynced: this.lastSynced, errors, exhausted: this.failures >= 4,
        forbidden: errors.filter(key => report[key].reason?.status === 403) });
      this.emit();
      await this.refreshPreviews(signal);
      if (!signal.aborted) this.syncLoopStream();
    } catch (error) {
      if (signal.aborted) return;
      const incompatible = this.external && (error instanceof ContractError || error instanceof SyntaxError || error.status === 404);
      if (nonPublic(error) || incompatible) this.clear();
      this.failures++;
      this.onConnection({ state: incompatible ? 'incompatible' : errorState(error), user: this.user,
        lastSynced: this.lastSynced, exhausted: this.failures >= 4 });
    } finally {
      clearTimeout(timeout);
      if (this.request === controller && (!signal.aborted || signal.reason === 'timeout')) {
        if (signal.reason === 'timeout') {
          this.failures++;
          this.onConnection({ state: 'unavailable', user: this.user, lastSynced: this.lastSynced, exhausted: this.failures >= 4 });
        }
        this.schedule();
      }
    }
  }

  emit() {
    this.onSnapshot(this.data?.projects ? projectState(this.data) : [], {
      hasProjects: Boolean(this.data?.projects), loopDetails: this.data?.loopDetails, loopTransport: this.loopTransport,
    });
  }

  watch(project, deliveryId = null, issueId = null, loop = null) {
    const id = project?.id ?? null;
    if (id === this.previewScope && deliveryId === this.deliveryScope && issueId === this.issueScope &&
        loop?.id === this.loopScope?.id && loop?.follow === this.loopScope?.follow) return;
    this.previewScope = id;
    this.deliveryScope = deliveryId;
    this.issueScope = issueId;
    this.loopScope = loop;
    this.stopLoopStream();
    this.streamFailures = 0;
    this.retryStreamAt = 0;
    this.previewRequest?.abort();
    if (id && this.data?.projects) void this.refreshPreviews().then(() => this.syncLoopStream());
  }

  stopLoopStream(transport = 'poll') {
    clearTimeout(this.streamHandshake);
    this.loopStream?.close();
    this.loopStream = null;
    this.loopTransport = transport;
  }

  syncLoopStream() {
    const { previewScope: projectId, issueScope: issueId, loopScope: scope } = this;
    const runId = scope?.id;
    const listed = this.data?.runs?.find(run => run.id === runId);
    const detail = this.data?.loopDetails?.[runId];
    const run = detail?.run && newerRun(listed, detail.run) === detail.run ? detail.run : listed;
    const visible = this.data?.projects?.some(project => project.id === projectId) &&
      (!issueId || this.data?.issues?.some(issue => issue.id === issueId && issue.projectId === projectId));
    if (this.closed || !scope?.follow || !visible || !listed || !sameLoop(run, projectId, issueId, runId) ||
        this.data.degraded || ['login', 'forbidden', 'conflict'].includes(detail?.error)) {
      if (this.loopStream) {
        this.stopLoopStream();
        this.emit();
      }
      return;
    }
    if (['succeeded', 'failed', 'cancelled'].includes(runState(run))) {
      const reconciled = detail?.run && !detail.stale && detail.checkedAt != null &&
        detail.preview && !['unknown', 'unavailable'].includes(detail.preview.state);
      if (!reconciled) {
        if (this.loopTransport !== 'settling') {
          this.loopTransport = 'settling';
          this.emit();
        }
        return;
      }
      if (this.loopTransport === 'ended') return;
      this.stopLoopStream('ended');
      this.emit();
      return;
    }
    if (!this.openEvents || this.loopStream || this.streamFailures >= 4 || this.now().getTime() < this.retryStreamAt) return;
    const stream = this.loopStream = this.openEvents(base + '/runs/' + encodeURIComponent(runId) + '/stream');
    this.loopTransport = 'connecting';
    const fallback = () => {
      if (this.loopStream !== stream) return;
      this.stopLoopStream();
      this.streamFailures++;
      this.retryStreamAt = this.now().getTime() + 1000 * 2 ** this.streamFailures;
      this.emit();
      this.schedule();
    };
    this.streamHandshake = setTimeout(fallback, 6000);
    stream.onerror = fallback;
    stream.addEventListener('run', event => {
      if (this.loopStream !== stream || this.loopScope !== scope) return;
      let incoming;
      try {
        incoming = JSON.parse(event.data)?.run;
      } catch {
        fallback();
        return;
      }
      // The native ID is a Run revision. Logs and telemetry have independent cursors and stay in LoopForge's native UI.
      if (!sameLoop(incoming, projectId, issueId, runId) || !Number.isSafeInteger(incoming.revision) ||
          event.lastEventId !== String(incoming.revision)) {
        fallback();
        return;
      }
      const current = this.data?.loopDetails?.[runId];
      const summary = this.data?.runs?.find(run => run.id === runId);
      if (!summary || !sameLoop(summary, projectId, issueId, runId) ||
          newerRun(summary, incoming) !== incoming || newerRun(current?.run, incoming) !== incoming) return;
      clearTimeout(this.streamHandshake);
      this.streamFailures = 0;
      const first = !['sse', 'settling'].includes(this.loopTransport);
      if (!first && current?.run?.revision === incoming.revision &&
          current.run.executionGeneration === incoming.executionGeneration && !current.stale) return;
      const sameGeneration = Number.isSafeInteger(incoming.executionGeneration) &&
        current?.run?.executionGeneration === incoming.executionGeneration;
      const sameRevision = sameGeneration && current.run.revision === incoming.revision;
      const events = incoming.events?.length || !sameGeneration ? incoming.events : current?.run?.events;
      const run = { ...incoming, events };
      this.data.loopDetails[runId] = { ...(sameRevision ? current : {}), run, receivedAt: this.now().toISOString() };
      this.data.runs = this.data.runs.map(item => item.id === runId ? {
        ...item, status: run.status, revision: run.revision, updatedAt: run.updatedAt,
        executionGeneration: run.executionGeneration,
        pauseRequested: run.pauseRequested, cancelRequested: run.cancelRequested, nodes: run.nodes,
        artifactCount: run.artifactCount ?? run.artifacts?.length ?? item.artifactCount,
      } : item);
      const terminal = ['succeeded', 'failed', 'cancelled'].includes(runState(run));
      this.loopTransport = terminal ? 'settling' : 'sse';
      this.emit();
      if (terminal) void this.refresh();
    });
    this.emit();
  }

  rereadLoop() {
    const detail = this.data?.loopDetails?.[this.loopScope?.id];
    if (detail) detail.stale = true;
    return this.refresh({ manual: true });
  }

  scanMoreResults() {
    if (!this.previewRequest || this.previewRequest.signal.aborted) return this.refreshPreviews();
  }

  async refreshPreviews(snapshotSignal) {
    const data = this.data;
    const id = this.previewScope;
    const deliveryId = this.deliveryScope;
    const issueId = this.issueScope;
    if (!data?.projects || snapshotSignal?.aborted) return;
    this.previewRequest?.abort();
    const controller = this.previewRequest = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000), ...(snapshotSignal ? [snapshotSignal] : [])]);
    const projects = projectState(data);
    const project = projects.find(item => item.id === id);
    const selected = project?.sessions?.find(session => session.id === deliveryId);
    const visibleProjects = new Set(data.projects.map(item => item.id));
    const evidenceSessions = new Map(this.receipts.slice(-12).filter(receipt => visibleProjects.has(receipt.projectId))
      .map(receipt => [receipt.sessionId, receipt.projectId]));
    const sessions = new Map((data.sessions || []).filter(session => evidenceSessions.has(session.id) &&
      evidenceSessions.get(session.id) === explicitProject(session))
      .map(session => [session.id, { session, owner: explicitProject(session) }]));
    for (const session of selected ? [selected] : (project?.sessions || []).slice(0, 6)) {
      sessions.set(session.id, { session, owner: id });
    }
    const readIssueConversations = async () => {
      if (!issueId || !project?.issues?.some(issue => issue.id === issueId)) return null;
      try {
        const items = rows(await this.read('/issues/' + encodeURIComponent(issueId) + '/conversations', signal));
        return { state: 'ready', items };
      } catch (error) {
        return { state: [401, 403].includes(error.status) ? 'forbidden' : 'unavailable' };
      }
    };
    const deliverables = [...sessions.values()].map(async ({ session, owner }) => {
      const previous = data.sessionFiles[session.id];
      const signature = [session.updatedAt, session.generationId, session.generationStatus].join('|');
      const live = session.id === deliveryId;
      if (!live && previous?.signature === signature && !previous.stale) return [session.id, previous];
      try {
        const prefix = '/assistant/sessions/' + encodeURIComponent(session.id);
        const [metadata, generation] = await Promise.all([
          this.read(prefix + '/deliverables', signal),
          live && session.generationId ? this.read(prefix + '/generation-facts', signal).catch(error => {
            if (error.status === 401 || error.status === 403) throw error;
            return null;
          }) : null,
        ]);
        if (metadata.id !== session.id || metadata.projectId && metadata.projectId !== owner ||
            metadata.workspaceRunId && !runIds(session).includes(metadata.workspaceRunId)) {
          return [session.id, null];
        }
        const bound = generation?.id === session.generationId && generation?.sessionId === session.id && generation?.projectId === owner;
        return [session.id, { items: metadata.items, replies: metadata.replies, partial: metadata.partial,
          requestedAt: metadata.requestedAt, issueId: metadata.issueId, signature, stale: false, generation: bound ? generation : null,
          receivedAt: this.now().toISOString() }];
      } catch (error) {
        if ([401, 403, 404].includes(error.status)) return [session.id, null];
        return [session.id, previous ? { ...previous, stale: true } : null];
      }
    });
    const loop = this.loopScope;
    const member = selectLoopRun(project, issueId, loop?.id);
    const readLoop = async ({ run: listed, projectId, issueId: boundIssue }) => {
      const previous = data.loopDetails[listed.id];
      const prefix = '/runs/' + encodeURIComponent(listed.id);
      const checkedAt = this.now().getTime();
      try {
        const run = await this.read(prefix, signal);
        if (!sameLoop(run, projectId, boundIssue, listed.id)) return { error: 'conflict', checkedAt };
        if (newerRun(listed, run) !== run || newerRun(previous?.run, run) !== run) {
          if (listed.id === loop?.id && ['sse', 'settling'].includes(this.loopTransport) && previous?.run && !previous.stale) return null;
          return { ...previous, stale: true, error: 'lagging', checkedAt };
        }
        let preview;
        try {
          const value = await this.read(prefix + '/preview', signal);
          preview = value?.runId === run.id && (!value.projectId || value.projectId === projectId)
            ? { state: value.status, value } : { state: 'conflict' };
        } catch (error) {
          preview = { state: errorState(error) };
        }
        let resultEvidence;
        let resultError;
        if (hasArtifact(run) || run.workflowSnapshot?.preview?.enabled || preview.state === 'ready') {
          try {
            const evidence = await this.read(prefix + '/result-evidence', signal);
            if (evidence?.runId === run.id && evidence.revision === run.revision &&
                evidence.executionGeneration === run.executionGeneration) resultEvidence = evidence;
            else if (evidence) resultError = 'lagging';
          } catch (error) {
            resultError = errorState(error);
          }
        }
        return { run, preview, resultEvidence, resultError, receivedAt: this.now().toISOString(), checkedAt };
      } catch (error) {
        return nonPublic(error) || error.status === 404 ? { error: errorState(error), checkedAt } :
          { ...previous, stale: true, error: 'unavailable', checkedAt };
      }
    };
    const now = this.now().getTime();
    const due = (item, run) => {
      if (!run || run.id === member?.id) return [];
      const detail = data.loopDetails[run.id];
      const outdated = detail?.run && newerRun(run, detail.run) !== detail.run;
      const interval = detail?.resultError || detail?.error ? 15000 : 60000;
      const expired = now - (detail?.checkedAt ?? -Infinity) >= interval;
      return outdated || expired ? [{ run, projectId: item.id, issueId: issueIdOf(run),
        checkedAt: detail?.checkedAt ?? -1 }] : [];
    };
    const overview = projects.flatMap(item => item.resultCandidates.flatMap(run => due(item, run)))
      .toSorted((a, b) => Number(a.checkedAt !== -1) - Number(b.checkedAt !== -1) ||
        Number(b.projectId === id) - Number(a.projectId === id) || a.checkedAt - b.checkedAt)
      .slice(0, 3);
    const scopedRuns = member ? [{ run: member, projectId: id, issueId }, ...overview] : overview;
    const [files, conversations, details] = await Promise.all([
      Promise.all(deliverables), readIssueConversations(),
      Promise.all(scopedRuns.map(async scope => [scope.run.id, await readLoop(scope)])),
    ]);
    if (controller.signal.aborted || snapshotSignal?.aborted || this.closed || id !== this.previewScope ||
        deliveryId !== this.deliveryScope || issueId !== this.issueScope || loop !== this.loopScope || this.data !== data) return;
    for (const [sessionId, entry] of files) data.sessionFiles[sessionId] = entry;
    if (conversations) data.issueConversations[issueId] = conversations;
    for (const [runId, detail] of details) {
      if (!detail) continue;
      const current = data.loopDetails[runId];
      // A REST read may finish after a more recent push. Its preview can be
      // reconciled later, but its older Run snapshot must not replace the push.
      const outdated = current?.run && detail.run && newerRun(current.run, detail.run) === current.run;
      if (!outdated) {
        data.loopDetails[runId] = detail;
        data.previews[runId] = detail.preview?.value ? { value: detail.preview.value, stale: Boolean(detail.stale) } : null;
      }
    }
    if (this.previewRequest === controller) this.previewRequest = null;
    if (files.length || conversations || details.some(([, detail]) => detail)) this.emit();
  }

  destroy() {
    this.closed = true;
    this.stopLoopStream();
    this.request?.abort();
    this.previewRequest?.abort();
    clearTimeout(this.timer);
  }
}

const statuses = {
  submitted: '需求已进入', executing: '执行中', waiting: '等待继续', failed: '执行中断',
  artifact: '产物已生成', verifying: '独立验证中', verified: '独立验证通过', delivered: '稳定星球', unknown: '等待交付事实',
};

const formations = {
  unknown: { flow: 0, shell: 0, surface: 0, facets: 0, dust: 0 },
  submitted: { flow: 0, shell: 0, surface: 0, facets: 0, dust: 1 },
  executing: { flow: 1, shell: .29, surface: .21, facets: .30, dust: .91 },
  artifact: { flow: 1, shell: .94, surface: .64, facets: .48, dust: .61 },
  verified: { flow: 1, shell: 1, surface: .87, facets: .17, dust: .34 },
  delivered: { flow: 1, shell: 1, surface: 1, facets: 0, dust: .07 },
};

// The deployed delivery templates use these node IDs in both summaries and details.
// Unknown workflows can show activity without implying that implementation began.
const loopFormations = {
  ...formations,
  organizing: { ...formations.submitted, flow: .30 },
  planning: { ...formations.submitted, flow: .65 },
  executing: { flow: 1, shell: .49, surface: 0, facets: 0, dust: .94 },
  verifying: formations.executing,
};
const metricPhase = { clarification:'clarify', development:'implement', testing:'test' };

function sameLoop(run, projectId, issueId, runId) {
  if (!run || run.kind === 'workspace' || run.id !== runId) return false;
  const projects = [run.projectId, run.executionContext?.projectId, run.repository?.projectId].filter(Boolean);
  const issues = [run.issueId, run.executionContext?.issueId].filter(Boolean);
  return projects.length > 0 && projects.every(id => id === projectId) &&
    (issueId ? issues.length > 0 && issues.every(id => id === issueId) : issues.length === 0);
}

function currentArtifacts(run) {
  return (Array.isArray(run.artifacts) ? run.artifacts : []).filter(item => item.runId === run.id && !item.stale &&
    (item.executionGeneration == null || item.executionGeneration === run.executionGeneration) &&
    item.nodeId && Number.isInteger(item.attempt) && item.attempt > 0 &&
    ['succeeded', 'waiting_approval'].includes(run.nodes?.[item.nodeId]?.status) &&
    run.nodes[item.nodeId].attempt === item.attempt && item.id && item.sha256);
}

function deliveryGraph(run) {
  const plan = run.workflowSnapshot || {};
  const definitions = new Map((plan.nodes || []).map(node => [node.id, node]));
  const reach = (from, to) => {
    const remaining = [from];
    const visited = new Set();
    while (remaining.length) {
      const node = remaining.pop();
      if (visited.has(node)) continue;
      visited.add(node);
      for (const edge of plan.edges || []) {
        if (edge.source !== node || (edge.when && edge.when !== 'success')) continue;
        if (edge.target === to) return true;
        remaining.push(edge.target);
      }
    }
    return false;
  };
  const failedNodes = Object.entries(run.nodes || {}).filter(([, node]) => ['failed', 'error'].includes(node?.status) ||
    ['fail', 'reject'].includes(node?.gateResult?.decision)).map(([id]) => ({ id, name: definitions.get(id)?.name || id }));
  const impacts = (file, check) => {
    const testFailed = failedNodes.some(n => n.id === 'test' || definitions.get(n.id)?.metricStage === 'testing' ||
      n.id === file.nodeId || n.id === check?.nodeId || reach(n.id, file.nodeId) || (check && reach(n.id, check.nodeId)));
    const onlyDownstream = failedNodes.length > 0 && failedNodes.every(n => reach(file.nodeId, n.id) && (!check || reach(check.nodeId, n.id)));
    return { testFailed, onlyDownstream };
  };
  return { reach, definitions, failedNodes, impacts };
}

function nativeResults(detail, member, projectId, linkedIssue, stale) {
  const run = detail?.run;
  const evidence = detail?.resultEvidence;
  if (!run || !sameLoop(run, projectId, issueIdOf(member), member.id) || newerRun(member, run) !== run ||
      evidence?.runId !== run.id || evidence.revision !== run.revision || evidence.executionGeneration !== run.executionGeneration ||
      !Number.isInteger(run.executionGeneration) || run.executionGeneration < 1) return [];
  const files = currentArtifacts(run);
  const bound = ref => ref && files.find(file => file.id === ref.id && file.nodeId === ref.nodeId &&
    file.attempt === ref.attempt && file.sha256 === ref.sha256);
  const { reach, definitions, failedNodes, impacts } = deliveryGraph(run);
  return (evidence.artifacts || []).flatMap(probe => {
    const file = bound(probe);
    if (!file || probe.kind === 'site-bundle') return [];
    const check = bound(probe.check);
    const { testFailed, onlyDownstream } = impacts(file, check);
    const verified = Boolean(check) && !testFailed;
    const approval = verified && (evidence.approvals || []).map(bound).find(a => a && definitions.get(a.nodeId)?.type === 'approval' &&
      reach(file.nodeId, a.nodeId) && (check.nodeId === file.nodeId || reach(check.nodeId, a.nodeId)) &&
      Date.parse(a.createdAt) >= Math.max(Date.parse(file.createdAt), Date.parse(check.createdAt)));
    const preview = evidence.preview;
    const previewState = probe.kind !== 'web' ? 'not-required' : preview?.state === 'ready' && preview.artifactId !== file.id
      ? 'mismatch' : preview?.state || 'unknown';
    const download = probe.kind === 'web' && check ? (evidence.artifacts || []).find(item => item.kind === 'site-bundle' &&
      item.archive === 'ready' && bound(item)?.id && bound(item.check)?.id === check.id) : null;
    return [{ run, file, issueId: linkedIssue, kind: probe.kind, check, failedNodes, archiveState: probe.archive, previewState,
      verification: testFailed ? 'failed' : verified ? 'passed' : 'unknown', accepted: Boolean(approval), approval,
      approvalScope: approval ? definitions.get(approval.nodeId)?.taskPrompt : undefined,
      downloadId: download?.id || file.id, stale: stale || Boolean(detail.stale),
      usable: verified && probe.archive === 'ready' && (probe.kind !== 'web' || previewState === 'ready') &&
        (runState(run) !== 'failed' || onlyDownstream) }];
  });
}

function evidenceFacts(evidence, kind, stale) {
  const verified = evidence?.verification === 'passed';
  const available = kind === 'web' && evidence?.available === true && Boolean(evidence.href);
  return { kind, verified, available, accepted: evidence?.acceptance === 'accepted',
    verifying: evidence?.verification === 'running', stale,
    deliverable: verified && (kind === 'file' || available) };
}

export function loopEvolution({ projectId, issueId, member, detail, healthy, receivedAt,
  receipts = [], receiptsStale, phasePolicies = loopPhasePolicies }, last) {
  if (!sameLoop(member, projectId, issueId, member?.id)) return null;
  if (detail?.error && ['login', 'forbidden', 'conflict'].includes(detail.error)) return null;
  const detailedRun = detail?.run;
  if (detailedRun && !sameLoop(detailedRun, projectId, issueId, member.id)) return null;
  const hasCurrentDetail = detailedRun && newerRun(member, detailedRun) === detailedRun;
  const run = hasCurrentDetail ? detailedRun : member;
  const workflow = run.workflowSnapshot?.version ? run.workflowSnapshot :
    detailedRun?.executionGeneration === run.executionGeneration ? detailedRun?.workflowSnapshot : run.workflowSnapshot;
  const generation = Number.isInteger(run.executionGeneration) ? run.executionGeneration : null;
  const key = JSON.stringify(['loop', projectId, issueId || null, run.id, generation]);
  const previous = last?.key === key ? last : null;
  const nativeState = runState(run);
  const waiting = ['queued', 'paused', 'pausing', 'approval', 'waiting', 'cancelling'].includes(nativeState);
  const problem = ['failed', 'cancelled'].includes(nativeState);
  const stale = !healthy || Boolean(detail?.stale);
  const definitions = new Map((workflow?.nodes || []).map(node => [node.id, node]));
  const policy = phasePolicies[`${workflow?.id || run.workflowId}:${workflow?.version}:${workflow?.revision}`];
  const semanticOf = id => {
    const node = definitions.get(id);
    return policy?.[id] || (node?.type === 'approval' ? 'approval' : metricPhase[node?.metricStage]);
  };
  const nodes = Object.entries(run.nodes || {}).filter(([, node]) => node).map(([id, node]) => ({
    id, status: node.status, attempt: node.attempt, name: definitions.get(id)?.name || id,
    type: definitions.get(id)?.type, semantic: semanticOf(id), decision: node.gateResult?.decision,
    startedAt: node.startedAt, finishedAt: node.finishedAt,
  }));
  const artifacts = currentArtifacts(run);
  const hasStarted = node =>
    ['running', 'succeeded', 'failed', 'waiting_approval', 'waiting_human'].includes(node.status) ||
    (Date.parse(node.startedAt) || 0) > 0;
  const observedNodes = nodes.filter(hasStarted);
  const observed = new Set(observedNodes.map(node => node.semantic));
  const activeNodes = nodes.filter(node => node.status === 'running' || attentionNodes.has(node.status));
  const phase = { source: policy ? 'frozen-workflow-map' : nodes.some(node => node.semantic) ? 'frozen-workflow-metadata' : 'unknown',
    active: [...new Set(activeNodes.map(node => node.semantic).filter(Boolean))],
    unknownActive: activeNodes.filter(node => !node.semantic).length };
  const executed = nativeState === 'running' || nativeState === 'succeeded' || observedNodes.length > 0;
  const matches = generation > 0 ? receipts.flatMap(evidence => {
    if (evidence.kind !== 'loop' || evidence.projectId !== projectId || (evidence.issueId || null) !== (issueId || null) ||
        evidence.runId !== run.id || evidence.executionGeneration !== generation ||
        (workflow?.preview?.enabled && evidence.deliveryKind !== 'web')) return [];
    const artifact = artifacts.find(file => file.id === evidence.artifactId && file.nodeId === evidence.nodeId &&
      file.attempt === evidence.attempt && file.sha256 === evidence.sha256);
    return artifact ? [{ artifact, evidence, delivery: evidenceFacts(evidence, evidence.deliveryKind, stale || Boolean(receiptsStale)) }] : [];
  }) : [];
  const proof = matches.find(item => item.delivery.deliverable) || matches.find(item => item.delivery.verified) || matches[0];
  const knownResults = nativeResults(detail, member, projectId, issueId, stale);
  const result = knownResults.find(item => item.usable);
  const artifact = result?.file || proof?.artifact || knownResults[0]?.file || artifacts.find(item => semanticOf(item.nodeId) === 'deliver');
  const impact = proof && deliveryGraph(run).impacts(proof.artifact);
  const delivery = result ? {kind:result.kind, verified:true, available:result.previewState === 'ready',
    accepted:result.accepted, deliverable:true, stale:result.stale} :
    proof && !impact.testFailed ? proof.delivery : evidenceFacts(null, workflow?.preview?.enabled ? 'web' : 'unknown', stale);
  const deliverable = Boolean(result) || delivery.deliverable && (nativeState === 'succeeded' || impact?.onlyDownstream);
  const blocked = waiting || problem || delivery.stale || nativeState === 'unknown';
  // Notes remain visible without promoting the current application shape.
  let stage = artifact ? (deliverable ? 'delivered' :
    delivery.verified ? 'verified' : 'artifact') :
    phase.active.includes('test') ? 'verifying' : observed.has('implement') ? 'executing' : observed.has('design') ? 'planning' :
      executed ? 'organizing' : nativeState === 'unknown' ? 'unknown' : 'submitted';
  const retried = previous?.nodes.some(old => nodes.some(node => node.id === old.id && node.attempt > old.attempt));
  if (blocked && previous && !retried && !deliverable && !impact?.testFailed) stage = previous.stage;
  const preview = (hasCurrentDetail && detail?.preview) || { state: 'unknown' };
  const latestEvent = sorted((run.events || []).filter(item => item.runId === run.id && item.type && item.timestamp)
    .map(item => ({ type: item.type, createdAt: item.timestamp })))[0];
  return {
    key, identity: { projectId, issueId, runId: run.id, workflowId: run.workflowId, workflowVersion: workflow?.version || null,
      workflowRevision: workflow?.revision || null, executionGeneration: generation },
    run, stage, target: loopFormations[stage], nativeState, executed, blocked, waiting, problem, stale,
    nodes, artifacts, artifact, phase, preview, reportedArtifacts: hasArtifact(run),
    workflowTests: nodes.filter(node => node.semantic === 'test' && node.attempt > 0),
    workflowApprovals: nodes.filter(node => node.semantic === 'approval' && node.type === 'approval' && node.attempt > 0),
    ...delivery, delivery, evidence: proof?.evidence, result,
    deliverable: Boolean(deliverable),
    status: delivery.stale ? '状态可能过期' : nativeState === 'running' && !phase.active.length ? '执行中 · 阶段未识别' : labels[nativeState],
    sourceAt: run.updatedAt || run.createdAt, latestEvent, receivedAt: (hasCurrentDetail && detail?.receivedAt) || receivedAt,
  };
}

export function projectFormation(project, healthy, previous) {
  if (project.availableResults.length) return null;
  if ((!healthy || project.healthState === 'partial') && previous) {
    return { ...previous, blocked: true, stale: true };
  }
  const ended = project.resultCandidates?.find(item => item.id === previous?.run?.id);
  const run = project.activeRuns?.find(item => previous?.run?.id === item.id) ||
    project.activeRuns?.toSorted((a, b) => runOrder.indexOf(runState(a)) - runOrder.indexOf(runState(b)))[0] ||
    (!project.activeSessions?.length ? project.latestLoop || ended || project.completedLoop : null);
  if (run) {
    const issueId = issueIdOf(run);
    const cached = project.completedDetail;
    const detail = cached?.run?.id === run.id && newerRun(run, cached.run) === cached.run ? cached : null;
    const facts = project.loopFacts?.[run.id];
    if (facts && !facts.blocked && healthy) return facts;
    if (facts && previous?.key !== facts.key) return facts;
    if (facts?.blocked && previous?.key === facts.key && !facts.deliverable &&
        previous.nodes.every(old => !facts.nodes.some(node => node.id === old.id && node.attempt > old.attempt))) {
      return { ...facts, stage: previous.stage, target: previous.target };
    }
    return facts || loopEvolution({ projectId: project.id, issueId, member: run, detail, healthy, receivedAt: project.receivedAt }, previous);
  }
  return null;
}

const active = new Set(['running', 'streaming', 'generating']);
const failed = new Set(['failed', 'error', 'interrupted', 'cancelled', 'canceled', 'stopped', 'timeout', 'timed_out']);

export function deliveryEvolution(facts, last) {
  const { session, run, requested, healthy, evidence } = facts;
  const generationId = session.generationId;
  const key = facts.key + ':' + (generationId || 'unassigned');
  const artifact = generationId && facts.artifact?.generationId === generationId ? facts.artifact : undefined;
  const prior = last?.key === key ? last : null;
  const bound = Boolean(run && session.workspaceRunId === run.id && run.projectId === facts.projectId);
  const exact = Boolean(bound && artifact && evidence?.projectId === facts.projectId && evidence?.sessionId === session.id &&
    evidence?.runId === run.id && evidence?.artifactId === artifact.id && evidence?.generationId === generationId && evidence?.sha256);
  const delivery = evidenceFacts(exact ? evidence : null, 'web', !healthy);
  const { verified, available, accepted, verifying } = delivery;
  const executionProblem = facts.cancelRequested || failed.has(session.generationStatus);
  const validationProblem = exact && evidence.verification === 'failed';
  const problem = executionProblem || validationProblem;
  const paused = ['waiting', 'paused'].includes(session.generationStatus);
  const waiting = paused || (!artifact && ['queued', 'idle', 'completed'].includes(session.generationStatus));
  const executed = Boolean((generationId && (active.has(session.generationStatus) ||
    session.generationStatus === 'completed' || failed.has(session.generationStatus))) || prior?.executed);
  let stage = artifact && !executionProblem ? (verified ? (available ? 'delivered' : 'verified') : 'artifact') :
    executed ? 'executing' : requested ? 'submitted' : 'unknown';
  const blocked = problem || paused || (waiting && executed) || !healthy;
  if (blocked && prior && (!healthy || (prior.stage !== 'unknown' && !artifact))) stage = prior.stage;
  if ((problem || waiting) && !artifact && !prior && requested && !executed) stage = 'submitted';
  if (!available && healthy && verified && !problem && prior?.stage === 'delivered') stage = 'delivered';

  return {
    key, identity: { projectId: facts.projectId, sessionId: session.id, runId: run?.id, generationId },
    nativeState: session.generationStatus, phase: { source: 'assistant-generation', active: active.has(session.generationStatus) ? ['generation'] : [] },
    generationId, stage, target: formations[stage], requested, executed, artifact, bound, verified, verifying, available, accepted,
    delivery, deliverable: stage === 'delivered' && delivery.deliverable && !problem,
    attributionPending: Boolean(facts.attributionPending), evidence: exact ? evidence : null,
    sourceAt: artifact?.publishedAt || facts.sourceAt, receivedAt: facts.receivedAt, activity: facts.activity,
    problem, blocked, stale: !healthy, waiting,
    status: !healthy ? '状态可能过期' : problem ? (exact && evidence.verification === 'failed' ? '验证未通过' :
      facts.cancelRequested ? '取消请求已记录' : ['cancelled', 'canceled', 'stopped'].includes(session.generationStatus) ? '执行已取消' : '执行中断') :
      verifying ? statuses.verifying : facts.attributionPending && !artifact && !active.has(session.generationStatus) ? '产物归属待核实' :
        !artifact && session.generationStatus === 'completed' ? '回复完成 · 本轮无产物' :
        paused || (waiting && stage === 'executing') ? statuses.waiting : verified && !available ? '预览暂不可用' : statuses[stage],
  };
}

const sample = {
  key: 'sample-delivery', projectId: 'sample-delivery', healthy: true,
  session: { id: 'fixture-session', workspaceRunId: 'fixture-run', generationId: 'fixture-turn' },
};
const workspace = { id: 'fixture-run', projectId: 'sample-delivery', status: 'waiting', kind: 'workspace' };
const receipt = {
  projectId: 'sample-delivery', sessionId: 'fixture-session', runId: 'fixture-run', artifactId: 'fixture-artifact',
  sha256: 'fixture', generationId: 'fixture-turn',
};

// Each item is a complete snapshot. The renderer has no clock-driven stage progression.
export const evolutionDemo = [
  ['开始需求', {}],
  ['提交需求', { requested: true, session: { generationStatus: 'queued' } }],
  ['开始执行', { requested: true, run: workspace, session: { generationId: 'fixture-turn', generationStatus: 'running' } }],
  ['暂停等待', { requested: true, run: { ...workspace, pauseRequested: true }, session: { generationId: 'fixture-turn', generationStatus: 'paused' } }],
  ['收到失败', { requested: true, run: workspace, session: { generationId: 'fixture-turn', generationStatus: 'failed' } }],
  ['恢复执行', { requested: true, run: workspace, session: { generationStatus: 'running' } }],
  ['发布产物', { requested: true, run: workspace, session: { generationStatus: 'completed' }, artifact: { id: 'fixture-artifact', name: '演示交付物', generationId: 'fixture-turn' } }],
  ['开始独立验证', { evidence: { ...receipt, verification: 'running' } }],
  ['通过独立验证', { evidence: { ...receipt, verification: 'passed' } }],
  ['预览可访问', { evidence: { ...receipt, verification: 'passed', available: true, href: 'fixture-only' } }],
].reduce((steps, [action, patch], index) => {
  const previous = steps.at(-1);
  const facts = { ...(previous?.facts || sample), ...patch, session: { ...(previous?.facts.session || sample.session), ...patch.session } };
  steps.push({ action, facts, evolution: deliveryEvolution(facts, previous?.evolution), index });
  return steps;
}, []);

