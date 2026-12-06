import { UniverseScene } from './scene.js';
import { planetStyle, planetStyles } from './planet-appearance.js';
import { links, LoopForgeSource, runLabel, runState, newerRun, sessionLabel, issueLabel, issueStatus,
  deliveryEvolution, loopEvolution, projectFormation, selectLoopRun, evolutionDemo } from './loopforge.js';

const get = id => document.getElementById(id);
const panel = get('inspector');
const dialog = get('dialog');
const samples = [
  { id: 'sample-quality', name: '智能质检平台', form: 'energy', size: 1.97, layout: [.52,.35,1], attention: true },
  { id: 'sample-collaboration', name: '研发协同系统', form: 'planet', size: 1.59, layout: [.21,.42,0] },
  { id: 'sample-governance', name: '数据治理项目', form: 'chaos', size: 1.48, layout: [.83,.40,-2] },
  { id: 'sample-architecture', name: '平台架构升级', form: 'vortex', size: 2.03, layout: [.32,.73,0] },
  { id: 'sample-artifacts', name: '模型交付包', form: 'crystal', size: 1.69, layout: [.73,.73,1] },
];
const query = new URLSearchParams(location.search);
const observeDelivery = query.get('observe') === '1';
const sampleMode = query.get('demo') === '1';
const evolutionMode = query.get('demo') === 'evolution';
const appearanceMode = query.get('demo') === 'appearances';
const scaleMode = query.get('demo') === 'scale';
const scaleProjects = Array.from({ length: 20 }, (_, index) => ({
  id: `scale-${String(index + 1).padStart(2, '0')}`, name: `样本项目 ${index + 1}`, form: 'planet',
}));
const appearanceProjects = ['海盆研究', '山脊工程', '极地观测', '环带探测'].map((name, index) => ({
  id: 'appearance-' + (index + 1), name, form: 'planet', size: 1.62,
  layout: [[.30,.33,0],[.69,.34,0],[.30,.71,0],[.69,.72,0]][index],
}));
const demoProject = { id: 'sample-delivery', name: '客户跟进清单', size: 1.72, layout: [.50, .46, 0] };
const state = { projects: [], selected: null, active: null, mode: 'loading', connection: 'loading', motion: false,
  issueId: query.get('issue'), deliveryId: query.get('delivery'), turn: query.get('turn'), evidenceLoaded: false, localPreviews: [], observations: [],
  loopRunId: query.get('loop'), loopFollow: query.get('follow') === 'loop', loopDetails: {}, loopTransport: 'poll', formations: new Map(),
  demoStep: Math.max(0, Math.min(evolutionDemo.length - 1, Number.parseInt(query.get('step'), 10) || 0)) };
const connectionLabels = {
  live: 'LoopForge 已连接', loading: '连接 LoopForge', login: 'LoopForge 待登录', forbidden: 'LoopForge 无权限',
  unavailable: 'LoopForge 暂不可用', incompatible: 'LoopForge 接口不兼容', partial: '部分数据同步失败', offline: '连接已中断', sample: '演示模式',
};
const tagCache = new Map();
const activityTags = new Map();
let scene;
let source;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function nativeLink(label, href, primary = false) {
  const anchor = element('a', 'native-link' + (primary ? ' primary' : ''), label + ' ↗');
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  return anchor;
}

function action(label, fn, className = 'outline') {
  const button = element('button', className, label);
  button.type = 'button';
  button.onclick = fn;
  return button;
}

function labelPosition(id, x, y) {
  const button = tagCache.get(id);
  if (!button || button.hidden) return;
  const activity = activityTags.get(id);
  if (state.projects.length > 5) {
    button.style.left = `${x}px`;
    button.style.top = `${y}px`;
    if (activity) {
      activity.style.left = button.style.left;
      activity.style.top = `${y + 22}px`;
    }
    return;
  }
  const width = get('space').clientWidth;
  const panelWidth = panel.getBoundingClientRect().width;
  const preferred = button.dataset.form === 'energy' ? 58 : 28;
  const left = Math.min(x, width - panelWidth - 42 - button.offsetWidth - preferred);
  button.style.left = Math.max(28, left) + 'px';
  button.style.top = y + 'px';
  if (activity) {
    activity.style.left = button.style.left;
    activity.style.top = `${y + button.offsetHeight + 5}px`;
  }
}

function showProjects(projects, mode, details = {}, transport = 'poll') {
  state.mode = mode;
  state.projects = projects;
  state.loopDetails = details;
  state.loopTransport = transport;
  const ids = new Set(projects.map(item => item.id));
  for (const [id, button] of tagCache) {
    if (!ids.has(id)) {
      button.remove();
      tagCache.delete(id);
      activityTags.get(id)?.remove();
      activityTags.delete(id);
      state.formations.delete(id);
    }
  }
  for (const project of projects) {
    let tag = tagCache.get(project.id);
    if (!tag) {
      tag = action('', () => select(project.id), 'project-tag');
      tag.dataset.projectId = project.id;
      tag.addEventListener('pointerenter', () => scene?.hover(project.id));
      tag.addEventListener('pointerleave', () => scene?.hover(null));
      tag.append(element('strong'), element('span'));
      tagCache.set(project.id, tag);
      get('labels').append(tag);
    }
    let activity = activityTags.get(project.id);
    if (mode === 'live' && project.availableResults.length && (project.activeRuns?.length || project.activeSessions?.length)) {
      if (!activity) {
        activity = action('', () => openProjectActivity(project.id), 'project-activity outline');
        get('labels').append(activity);
        activityTags.set(project.id, activity);
      }
      activity.textContent = project.status + ' ›';
      activity.setAttribute('aria-label', project.name + ' · ' + project.status);
    } else if (activity) {
      activity.remove();
      activityTags.delete(project.id);
    }
    tag.dataset.form = mode === 'live' ? 'planet' : project.form;
    tag.dataset.appearance = planetStyles[planetStyle(project.id)];
    tag.firstElementChild.textContent = appearanceMode ? project.name + ' · ' + planetStyles[planetStyle(project.id)] : project.name;
    tag.lastElementChild.hidden = mode !== 'live' || !project.status;
    if (!tag.lastElementChild.hidden) {
      const summary = activityTags.has(project.id) || project.status === '未见活动' ? project.outcome : project.status;
      tag.lastElementChild.replaceChildren(element('i', 'dot'), document.createTextNode(summary));
    }
  }
  if (state.selected && !ids.has(state.selected)) state.selected = null;
  const requested = new URLSearchParams(location.search).get('project');
  if (requested && ids.has(requested)) state.selected = requested;
  if (!ids.has(state.active)) state.active = state.selected || projects[0]?.id;
  updateSelection(false);
}

function showConnection({ state: status, user, lastSynced, errors = [], forbidden = [], exhausted = false }) {
  state.connection = status;
  state.lastSynced = lastSynced;
  state.errors = errors;
  state.forbidden = forbidden;
  state.exhausted = exhausted;
  state.member = status === 'login' || status === 'forbidden' ? null : user?.id ?? state.member;
  const connection = get('connection');
  connection.dataset.state = status;
  connection.textContent = connectionLabels[status];
  const name = user?.chineseName || user?.displayName || user?.name || user?.username;
  get('settings').title = name ? name + ' · LoopForge 成员设置' : 'LoopForge 成员设置';
  updateSelection(false);
  if (status === 'live') refreshDeliveryEvidence();
}

function pickStar(id) {
  const delivery = state.currentLoop || state.currentDelivery;
  if (state.selected === id && delivery?.stage === 'delivered' && delivery.deliverable && !delivery.blocked && !delivery.stale) {
    if (evolutionMode) showDemoResult();
    else get('delivery-result')?.click();
    return;
  }
  select(id);
}

function openProjectActivity(id) {
  const project = state.projects.find(item => item.id === id);
  if (!project) return;
  const [run] = project.activeRuns || [];
  const issue = project.issues?.find(item => item.id === project.issueForRun[run?.id]);
  if (run && selectLoopRun(project, issue?.id, run.id) && project.activeRuns.length === 1 && !project.activeSessions?.length)
    openLoop(project, issue, run);
  else if (!run && project.activeSessions?.length === 1) {
    const [session] = project.activeSessions;
    openDelivery(project, session, session.generationId, session.issueLink?.state === 'linked' ? session.issueLink.id : null);
  }
  else select(id);
}

function clearLoop() {
  state.loopRunId = state.currentLoop = null;
  state.loopFollow = false;
}

function select(id) {
  if (state.selected === id) return;
  if (evolutionMode) return;
  const previous = state.selected;
  state.selected = id;
  state.issueId = null;
  state.deliveryId = null;
  state.turn = null;
  state.currentDelivery = null;
  clearLoop();
  if (id) state.active = id;
  updateSelection(true);
  if (id) get('back').focus({ preventScroll: true });
  else tagCache.get(previous)?.focus({ preventScroll: true });
}

function updateSelection(updateUrl) {
  const project = state.projects.find(item => item.id === (state.selected || state.active));
  const focus = Boolean(state.selected);
  const issueView = focus && Boolean(state.issueId);
  const issue = issueView ? project?.issues?.find(item => item.id === state.issueId) : null;
  const loopView = Boolean(focus && state.loopRunId);
  const deliveryView = evolutionMode || Boolean(focus && state.deliveryId) || loopView;
  get('back').hidden = !focus || evolutionMode;
  get('back').textContent = deliveryView && issueView ? '← 返回需求详情' : deliveryView || issueView ? '← 返回项目详情' : '← 返回项目星图';
  get('source-label').hidden = state.mode !== 'sample' && !evolutionMode;
  get('source-label').textContent = scaleMode ? '演示 · 20 个样本项目' : appearanceMode ? '演示 · 四个样本项目' : evolutionMode ? '演示 · 事件夹具' : '演示数据';
  get('new-issue').hidden = evolutionMode;
  panel.setAttribute('aria-label', deliveryView ? '交付详情' : issueView ? '需求详情' : '项目详情');
  get('space').dataset.mode = state.mode;
  get('space').dataset.view = focus ? 'project' : 'universe';
  get('space').classList.toggle('dense', state.projects.length > 5);
  state.currentDelivery = evolutionMode ? evolutionDemo[state.demoStep].evolution :
    deliveryView && project && !loopView ? selectedDelivery(project) : null;
  const selectedRun = loopView ? selectLoopRun(project, state.issueId, state.loopRunId) : null;
  const detail = selectedRun ? state.loopDetails[selectedRun.id] : null;
  state.currentLoop = selectedRun ? loopEvolution({ projectId: project.id, issueId: issue?.id, member: selectedRun, detail,
    healthy: state.connection === 'live', receivedAt: project.receivedAt, receipts: state.localPreviews,
    receiptsStale: state.evidenceError }, state.currentLoop) : null;
  if (observeDelivery && !evolutionMode && state.currentDelivery) recordObservation(state.currentDelivery);
  const sceneProjects = state.projects.map(item => {
    const formation = state.mode === 'live' ? projectFormation(item, state.connection === 'live', state.formations.get(item.id)) : null;
    if (formation) state.formations.set(item.id, formation);
    else state.formations.delete(item.id);
    const selectedEvolution = deliveryView && item.id === state.selected;
    const evolution = selectedEvolution ? (loopView ? state.currentLoop : state.currentDelivery) : formation;
    return { ...item, profile: state.mode === 'live' || appearanceMode || evolutionMode || scaleMode ? planetStyle(item.id) : 0,
      evolutionPending: selectedEvolution && !evolution, evolution };
  });
  scene?.update(sceneProjects);
  for (const [id, button] of tagCache) {
    button.hidden = focus;
    button.setAttribute('aria-current', String(id === state.active));
    const activity = activityTags.get(id);
    if (activity) activity.hidden = focus;
  }
  if (loopView && project) renderLoop(project, issue, selectedRun, detail);
  else if (deliveryView && project) renderDelivery(project, issue);
  else if (issueView && project) renderIssue(project, issue);
  else renderPanel(project);
  renderOrbit(focus && !deliveryView && !issueView ? project : null);
  if (scene?.selected !== state.selected) scene?.focus(state.selected);
  source?.watch(state.mode === 'live' ? project : null, !loopView && deliveryView ? state.deliveryId : null, issue?.id,
    selectedRun ? { id: selectedRun.id, follow: state.loopFollow } : null);
  if (updateUrl) {
    const url = new URL(location.href);
    if (state.selected) url.searchParams.set('project', state.selected);
    else url.searchParams.delete('project');
    if (state.issueId) url.searchParams.set('issue', state.issueId);
    else url.searchParams.delete('issue');
    if (state.deliveryId) url.searchParams.set('delivery', state.deliveryId);
    else url.searchParams.delete('delivery');
    if (state.turn) url.searchParams.set('turn', state.turn);
    else url.searchParams.delete('turn');
    if (loopView) url.searchParams.set('loop', state.loopRunId);
    else url.searchParams.delete('loop');
    if (loopView && state.loopFollow) url.searchParams.set('follow', 'loop');
    else url.searchParams.delete('follow');
    history.replaceState(null, '', url);
    if (focus && state.mode === 'live' && state.member != null) {
      try { localStorage.setItem(`nexus.last-project.${state.member}`, url.search); } catch { /* Storage is optional. */ }
    }
  }
}

function sessionForDelivery(project) {
  const session = project.sessions?.find(item => item.id === state.deliveryId);
  if (!state.issueId) return session;
  return project.issueThreads?.[state.issueId]?.sessions.some(item => item.id === state.deliveryId) ? session : null;
}

function selectedDelivery(project) {
  const session = sessionForDelivery(project);
  if (!session) return null;
  const meta = project.sessionFacts?.[session.id];
  const prior = state.currentDelivery;
  const generationId = state.turn || session.generationId;
  const healthy = state.connection === 'live' && Boolean(meta && !meta.stale);
  if (!meta) return null;
  const native = meta.generation?.id === generationId ? meta.generation : null;
  const reply = meta.replies?.find(item => item.generationId === generationId);
  const previews = state.localPreviews.filter(item => item.sessionId === session.id && item.generationId === generationId);
  const files = (meta.items || []).filter(item => item.generationId === generationId);
  const artifact = files.find(file => previews.some(item => item.artifactId === file.id)) || (files.length === 1 ? files[0] : null);
  const receipt = previews.find(item => item.artifactId === artifact?.id);
  const evidence = receipt && state.evidenceError ? { ...receipt, available: false } : receipt;
  const historical = generationId !== session.generationId;
  const runId = native?.workspaceRunId || evidence?.runId || (!historical ? session.workspaceRunId : null);
  const run = project.runs?.find(item => item.id === runId);
  const replyStatus = reply ? (reply.unfinished ? 'interrupted' : 'completed') : 'unknown';
  const generationStatus = native?.status || (historical ? replyStatus : session.generationStatus);
  const evolution = deliveryEvolution({ key: project.id + ':' + session.id, projectId: project.id,
    session: { ...session, generationId, generationStatus, workspaceRunId: runId },
    run: run && { ...run, projectId: project.id }, requested: Boolean(native?.startedAt || reply?.startedAt ||
      (!generationId && meta.requestedAt)), artifact, healthy, evidence, cancelRequested: native?.cancelRequested,
    sourceAt: native?.updatedAt || reply?.createdAt || session.updatedAt,
    receivedAt: native || reply || artifact ? meta.receivedAt : project.receivedAt,
    activity: { runId: run?.id, startedAt: native?.startedAt || reply?.startedAt, nativeStatus: generationStatus,
      nativeEvents: native?.events?.length ? native.events : reply?.activity || [] },
    attributionPending: Boolean(!artifact && (files.length > 1 || meta.items?.some(item => !item.generationId))) }, prior);
  return { ...evolution, files, request: reply?.request, historyView: historical, historyPartial: meta.partial,
    previewState: evidence?.previewStatus, evidenceFetched: state.evidenceLoaded, evidenceError: state.evidenceError };
}

function recordObservation(current) {
  const item = { generationId: current.generationId, sourceAt: current.sourceAt, receivedAt: current.receivedAt,
    displayedAt: new Date().toISOString(), status: current.status, stage: current.stage, target: current.target,
    artifactId: current.artifact?.id, verified: current.verified, available: current.available, ...current.activity };
  const last = state.observations.at(-1);
  if (last && ['generationId', 'status', 'nativeStatus', 'stage', 'artifactId', 'verified', 'available'].every(key => last[key] === item[key]) &&
      JSON.stringify(last.nativeEvents) === JSON.stringify(item.nativeEvents)) return;
  state.observations.push(item);
  if (state.observations.length > 160) state.observations.shift();
}

function installObservationRecorder() {
  if (!observeDelivery || !scene || typeof MediaRecorder === 'undefined') return;
  const button = action('开始现场录屏', start);
  document.querySelector('.render-controls').prepend(button);
  function start() {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { videoBitsPerSecond: 3000000 });
    const chunks = [];
    const onFrame = () => {
      const current = state.currentDelivery;
      ctx.fillStyle = '#0a101f';
      ctx.fillRect(0, 0, 1280, 720);
      ctx.drawImage(scene.canvas, 0, 48, 1280, 672);
      ctx.fillStyle = '#101a2e';
      ctx.fillRect(955, 48, 325, 672);
      ctx.font = '600 20px Microsoft YaHei UI, sans-serif';
      ctx.fillStyle = '#eef5ff';
      ctx.fillText('FDE Nexus · LoopForge 真实修改观察', 24, 31);
      ctx.font = '15px Microsoft YaHei UI, sans-serif';
      const lines = ['客户跟进清单 · 合成数据', '', current?.status || '等待读取交付事实',
        '交付 ' + (current?.generationId || '等待标识'), '',
        '原生事实 ' + (current?.sourceAt?.slice(11, 23) || '—') + ' UTC',
        'Nexus 接收 ' + (current?.receivedAt?.slice(11, 23) || '—') + ' UTC', '',
        '产物 ' + (current?.artifact?.name || '暂无本轮产物'),
        '独立验证 ' + (current?.verified ? '通过' : '待核验'),
        '预览 ' + (current?.available && !current?.stale ? '可访问' : '待核验'), '',
        ...state.observations.slice(-4).map(item => (item.displayedAt.slice(11,19) + '  ' + item.status))];
      lines.forEach((value, index) => ctx.fillText(value, 970, 95 + 29 * index, 295));
    };
    let lastFrame = 0;
    scene.onDraw = () => {
      const now = performance.now();
      if (now - lastFrame < 75) return;
      lastFrame = now;
      onFrame();
    };
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      scene.onDraw = null;
      stream.getTracks().forEach(track => track.stop());
      const uri = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      const link = element('a');
      link.href = uri;
      link.download = 'nexus-real-generation.webm';
      link.click();
      setTimeout(() => URL.revokeObjectURL(uri), 2000);
      button.textContent = '开始现场录屏';
      button.onclick = start;
    };
    onFrame();
    recorder.start(1000);
    button.textContent = '保存现场录屏';
    button.onclick = () => { onFrame(); recorder.stop(); };
  }
}

function openDelivery(project, session, turn = session.generationId || null, issueId = null) {
  clearLoop();
  state.selected = project.id;
  state.active = project.id;
  state.issueId = issueId;
  state.deliveryId = session.id;
  state.turn = turn;
  state.currentDelivery = null;
  dialog.close();
  panel.scrollTop = 0;
  updateSelection(true);
  refreshDeliveryEvidence();
  get('back').focus({ preventScroll: true });
}

function openIssue(project, issue) {
  clearLoop();
  state.selected = state.active = project.id;
  state.issueId = issue.id;
  state.deliveryId = state.turn = state.currentDelivery = null;
  dialog.close();
  panel.scrollTop = 0;
  updateSelection(true);
  get('back').focus({ preventScroll: true });
}

function openLoop(project, issue, run, follow = false) {
  state.selected = state.active = project.id;
  state.issueId = issue?.id || null;
  state.deliveryId = state.turn = state.currentDelivery = null;
  if (state.loopRunId !== run.id) state.currentLoop = null;
  if (state.loopRunId !== run.id || state.loopFollow !== follow) state.loopTransport = 'poll';
  state.loopRunId = run.id;
  state.loopFollow = follow;
  dialog.close();
  panel.scrollTop = 0;
  updateSelection(true);
  get('back').focus({ preventScroll: true });
}

function loopLink(project, issue, run, label = '查看该次 LOOP 演化') {
  const link = element('a', 'native-link', label);
  const params = new URLSearchParams({ project: project.id, loop: run.id });
  if (issue) params.set('issue', issue.id);
  link.href = '/?' + params;
  link.onclick = event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openLoop(project, issue, run);
  };
  return link;
}

const loopFormLabel = { unknown: '等待执行事实', submitted: '初始粒子', organizing: '流动粒子',
  planning: '定向粒子流', executing: '聚拢中的构筑粒子', artifact: '待验证球壳',
  verifying: '验证中的构筑粒子', verified: '验证通过的球壳', delivered: '稳定星球' };
const loopPhaseLabel = { clarify: '需求定型', design: '方案设计', implement: '开发实现', review: '评审',
  test: '测试验证', approval: '人工审批', release: '合并交付', deliver: '交付汇总' };
const loopNodeLabel = { pending: '未开始', running: '执行中', succeeded: '已完成', failed: '失败',
  waiting_approval: '待审批', waiting_human: '等待人工处理', skipped: '已跳过', cancelled: '已取消', paused: '已暂停' };
const loopEventLabel = { 'run.started': '运行已开始', 'run.resumed': '运行已恢复', 'run.succeeded': '运行已结束',
  'run.failed': '运行失败', 'node.started': '节点开始', 'node.succeeded': '节点完成', 'node.failed': '节点失败',
  'gate.waiting': '等待审批', 'gate.approved': '审批已通过', 'node.retry': '节点正在重试' };
const loopTransportLabel = { connecting: '正在连接推送 · 定时读取仍在运行', sse: '实时推送已连接',
  poll: '定时读取 · 推送未连接', settling: '运行已结束 · 正在核对产物和预览', ended: '运行已结束 · 定时核对结果' };

function renderLoop(project, issue, selectedRun, detail) {
  const current = state.currentLoop;
  const title = issue?.title || (selectedRun ? runTitle(selectedRun, project) : '运行不可见');
  const items = [panelHeading(title, current?.status || '当前无法核对该次 LOOP'),
    element('p', 'panel-note', [project.name, issue ? issueLabel(project, issue) :
      !state.issueId && selectedRun ? '未关联需求' : '需求关联待核对', state.loopRunId].filter(Boolean).join(' · '))];
  if (!current) {
    items.push(element('p', 'panel-note panel-alert', '无法核对该运行的归属或读取权限。'),
      linkRow(action('重新读取', () => source.rereadLoop())));
    setPanel(items);
    return;
  }
  const nativeRun = nativeLink('打开该次 LoopForge 运行', links.item('runs', selectedRun.id, project.id), current.nativeState === 'approval');
  const preview = current.preview;
  const previewStatus = { ready: '原生预览已就绪 · 可访问性待核实', missing: '未找到原生预览',
    forbidden: '无权读取', login: '登录后核对', unavailable: '暂时无法核对', conflict: '预览归属待核对' };
  items.push(element('p', 'panel-note', state.loopFollow ? '实时跟随此 Run' : '固定查看此 Run'),
    linkRow(nativeRun, action(state.loopFollow ? '固定查看此 Run' : '实时跟随此 Run', () =>
      openLoop(project, issue, selectedRun, !state.loopFollow)), action('重新读取', () => source.rereadLoop())));
  if (state.loopFollow && state.connection === 'live') {
    items.push(element('p', 'panel-note', loopTransportLabel[state.loopTransport]));
  } else if (!state.loopFollow) {
    items.push(element('p', 'panel-note', '定时更新这次运行'));
    if (detail?.run && newerRun(selectedRun, detail.run) === selectedRun) {
      items.push(element('p', 'panel-note', '正在核对更新 · 原生状态 ' + runLabel(selectedRun)));
    }
  }
  if (current.stale) items.push(element('p', 'panel-note panel-alert', '保留最后可见形态，等待重新同步。'));
  if (current.nativeState === 'approval') items.push(element('p', 'panel-note panel-alert', '构筑已停止，可在该次 LoopForge 运行处理审批。'));
  else if (current.blocked && !current.stale) items.push(element('p', 'panel-note', '构筑已停止，保留已观察到的结构。'));
  const nativeTests = current.workflowTests;
  const nativeApprovals = current.workflowApprovals;
  items.push(block('本次交付', facts([
    ['LOOP 执行', runLabel(current.run)],
    ...(nativeTests.length ? [['流程测试', nativeTests.every(node => node.status === 'succeeded' && node.decision === 'pass')
      ? '原生测试节点通过' : '查看测试节点状态']] : []),
    ...(nativeApprovals.length ? [['流程人工验收', nativeApprovals.every(node => node.status === 'succeeded')
      ? '原生审批节点已通过' : '查看审批节点状态']] : []),
    ['产物', current.artifacts.length ? `${current.artifacts.length} 份当前尝试产物` :
      current.reportedArtifacts ? '运行记录有产物，版本归属待核对' : '未见当前尝试产物'],
    ['独立验证', current.verified ? '通过' : current.verifying ? '进行中' :
      current.evidence?.verification === 'failed' ? '未通过' : '未见绑定到本轮产物的验证回执'],
    ['预览', ['file', 'source'].includes(current.kind) ? '本项交付无需网页预览' : current.available && !current.stale ? '可访问' :
      current.evidence?.href ? '同版本预览暂不可访问' : previewStatus[preview.state] ||
      (preview.value ? '原生状态 ' + preview.state : '未读取')],
    ['最终版本验收', current.accepted ? '已确认' : '未见绑定到最终产物的业务验收回执'],
  ])));
  if (current.deliverable && !current.stale) {
    const open = current.kind === 'web' ? nativeLink('打开已核验预览', current.evidence?.href || nativeRun.href, true) :
      nativeLink('在 LoopForge 获取已核验产物', nativeRun.href, true);
    open.id = 'delivery-result';
    items.push(linkRow(open));
  }
  if (preview.state === 'ready' && !current.stale) items.push(linkRow(nativeLink('在该次运行中查看预览', nativeRun.href)));
  if (current.nodes.length) items.push(block('本次执行节点', recordList(current.nodes, node => {
    const row = element('div', 'round-row');
    const nodeStatus = loopNodeLabel[node.status] || node.status || '状态未知';
    const decision = ({ pass: '通过', fail: '失败', human: '人工处理', rework: '返工' })[node.decision];
    const frozen = current.blocked && node.status === 'running';
    const semantic = loopPhaseLabel[node.semantic] || '阶段未识别';
    row.append(element('strong', '', node.name), element('small', '',
      [frozen ? '上次记录 · ' + nodeStatus : nodeStatus, semantic].join(' · ')));
    if (Number.isInteger(node.attempt) && node.attempt > 0) row.append(element('div', 'panel-note',
      `尝试 ${node.attempt}${decision ? ' · 原生门禁 ' + decision : ''}`));
    return row;
  }, Infinity)));
  if (current.artifacts.length) items.push(disclosure('本次运行产物', recordList(current.artifacts, item => {
    const label = element('p', 'panel-note', item.name || item.id);
    if (!issue || current.stale || current.nativeState !== 'succeeded' || !(current.identity.executionGeneration > 0)) return label;
    return linkRow(label, action('下载核验登记信息', () => downloadBinding({
      kind: 'loop', projectId: project.id, issueId: issue.id, runId: selectedRun.id,
      executionGeneration: current.identity.executionGeneration, nodeId: item.nodeId, attempt: item.attempt,
      artifactId: item.id, name: item.name, mimeType: item.mediaType, size: item.size, sha256: item.sha256,
    })));
  }, Infinity), linkRow(nativeRun.cloneNode(true))));
  items.push(disclosure('形态依据', facts([
    ['形态目标', loopFormLabel[current.stage]],
    ['阶段依据', current.phase.source === 'frozen-workflow-map' ? '冻结工作流节点映射' :
      current.phase.source === 'frozen-workflow-metadata' ? '冻结节点类型与阶段字段' : '阶段未识别'],
    ...(current.phase.active.length || current.phase.unknownActive ? [['活动阶段',
      [...current.phase.active.map(phase => loopPhaseLabel[phase] || phase),
        ...(current.phase.unknownActive ? ['有未识别节点'] : [])].join('、')]] : []),
    ['原生版本', current.identity.workflowVersion ?? '未读取'],
    ['工作流修订', current.identity.workflowRevision ?? '未读取'],
    ['Run 修订', current.run.revision ?? '未读取'],
    ['执行代次', current.run.executionGeneration ?? '未读取'],
    ['最近原生事件', current.latestEvent ?
      `${loopEventLabel[current.latestEvent.type] || current.latestEvent.type} · ${dischargeTime(current.latestEvent.createdAt)}` : '未读到事件'],
    ['原生更新', dischargeTime(current.sourceAt)],
    ['最近接收', dischargeTime(current.receivedAt)],
  ]), element('p', 'panel-note', '需求定型和方案设计显示粒子流，开发实现时粒子聚拢。交付汇总的本轮产物触发待验证球壳。')));
  if (!detail?.run && detail?.error) items.push(element('p', 'panel-note panel-alert', '原生运行详情暂未读到，当前仅展示运行列表已提供的事实。'));
  setPanel(items);
}

function showDemoResult() {
  displayDialog('演示交付物', [element('p', 'panel-note', '确定性事件夹具的成果入口。真实客户跟进清单保存在对应的 LoopForge 会话中。')]);
}

function nextDemo() {
  if (state.demoStep >= evolutionDemo.length - 1) return;
  state.demoStep++;
  const url = new URL(location.href);
  url.searchParams.set('step', state.demoStep);
  history.replaceState(null, '', url);
  updateSelection(false);
}

function renderDelivery(project, issue) {
  const current = state.currentDelivery;
  const session = sessionForDelivery(project);
  const fragments = [panelHeading(session?.title || project.name, current?.status || '正在核对交付事实')];
  if (session) {
    fragments.push(element('p', 'panel-note', project.name));
    const linked = issue || project.issues?.find(item => session.issueLink?.id === item.id && session.issueLink.state === 'linked');
    if (linked) fragments.push(linkRow(action(`${issueLabel(project, linked)} · ${linked.title}`, () => openIssue(project, linked))));
    else fragments.push(element('p', 'panel-note', sessionIssueText(project, session)));
  }
  if (!current && state.connection !== 'live' && !evolutionMode) {
    fragments.push(element('p', 'panel-note panel-alert', connectionLabels[state.connection]),
      linkRow(action('重新读取', () => source.refresh({ manual: true }))));
  }
  if (!current && state.connection === 'live' && !session && project.sessions) {
    const pending = issue && !project.issueThreads[issue.id]?.lookup;
    fragments.push(element('p', 'panel-note', pending ? '正在核对需求和会话关联。' : state.issueId
      ? '当前需求没有确认关联到该会话，或你没有访问权限。' : '当前项目没有这条可见会话。'));
  }
  if (current) {
    if (current.generationId) fragments.push(element('p', 'panel-note delivery-generation', '本轮 ' + current.generationId));
    if (!evolutionMode) {
      fragments.push(element('p', 'panel-note', current.historyView ? '历史查看' : state.turn ? '固定查看本轮' : '实时跟随此会话'));
      if (current.historyView) fragments.push(linkRow(action('查看当前交付', () => openDelivery(project, session, session.generationId, state.issueId))));
    }
    const steps = [
      [evolutionMode ? '需求进入' : '本轮输入', current.requested], [evolutionMode ? '实际执行' : '本轮生成', current.executed],
      ['产物已生成', Boolean(current.artifact)], ['独立验证', current.verified],
    ];
    const list = element('ol', 'evolution-steps');
    for (const [label, observed] of steps) {
      const item = element('li', observed ? 'observed' : '', label);
      item.append(element('small', '', observed ? '已记录' : '未见事实'));
      list.append(item);
    }
    fragments.push(block('本次交付', list));
    if (current.stale) fragments.push(element('p', 'panel-note panel-alert', '保留最后可见形态，等待重新同步。'));
    else if (current.problem) fragments.push(element('p', 'panel-note panel-alert', '已保留当前结构。'));
    else if (current.waiting && current.stage !== 'submitted') fragments.push(element('p', 'panel-note', '等待新的执行事实。'));
    fragments.push(block('交付条件', facts([
      ...(!evolutionMode ? [['会话回复', sessionLabel({ generationStatus: current.activity.nativeStatus })]] : []),
      ['产物', current.artifact?.name || (current.attributionPending ? '归属待核实' : '未发现本轮产物')],
      ['独立验证', current.verified ? '通过' : current.verifying ? '进行中' : current.evidence?.verification === 'failed' ? '未通过' : current.artifact ? '待验证' : '未记录'],
      ['预览', previewLabel(current)],
      ['应用业务验收', current.accepted ? '已确认' : '未确认'],
    ])));
  }
  if (evolutionMode) {
    const following = evolutionDemo[state.demoStep + 1];
    fragments.push(linkRow(following ? action(following.action, nextDemo, 'outline primary') :
      action('打开演示成果', showDemoResult, 'outline primary'), action('重播演示', () => location.assign('/?demo=evolution'))));
  } else if (session) {
    const scoped = (section, id) => links.item(section, id, project.id);
    const items = [];
    if (current?.available && !current.stale && current.evidence?.href) {
      const result = nativeLink(current.stage === 'delivered' && !current.problem ? '打开当前成果' : '打开产物预览', current.evidence.href, true);
      result.id = 'delivery-result';
      items.push(result);
    }
    items.push(nativeLink('继续协作 · Main Bot', scoped('collaboration', session.id)));
    if (current?.bound) items.push(nativeLink('查看工作区运行', scoped('runs', current.activity.runId)));
    fragments.push(linkRow(...items));
    if (current?.files?.length) fragments.push(disclosure('本轮原生产物', recordList(current.files, file => {
      const download = nativeLink('下载 ' + file.name, links.attachment(file.id));
      if (file.mimeType !== 'text/html' || !current.bound || current.stale) return download;
      const binding = { projectId: project.id, sessionId: session.id, generationId: current.generationId,
        runId: current.activity.runId, artifactId: file.id, name: file.name, mimeType: file.mimeType, size: file.size };
      return linkRow(download, action('下载核验登记信息', () => downloadBinding(binding)));
    })));
    if (current) fragments.push(deliveryBasis(current));
    const rounds = deliveryRoundRows(project, session, current?.generationId, state.issueId);
    if (rounds) fragments.push(rounds);
    if (state.turn) fragments.push(linkRow(action('实时跟随此会话', () => openDelivery(project, session, null, state.issueId))));
    else if (current?.generationId) fragments.push(linkRow(action('固定查看本轮', () => openDelivery(project, session, current.generationId, state.issueId))));
    if (observeDelivery && state.observations.length) {
      const log = element('details', 'panel-block');
      log.id = 'delivery-observations';
      log.dataset.records = JSON.stringify(state.observations);
      log.append(element('summary', '', '现场证据 · ' + state.observations.length),
        recordList(state.observations.slice(-5), entry => element('span', 'panel-note',
          [entry.generationId, entry.status, entry.receivedAt].filter(Boolean).join(' · '))));
      fragments.push(log);
    }
  }
  setPanel(fragments);
}

function previewLabel(current) {
  if (current.stale) return '待重新核对';
  if (current.available) return '可访问';
  if (!current.artifact) return current.attributionPending ? '附件归属待核实' : '暂无本轮预览';
  if (current.evidenceError) return '核验记录暂不可读';
  if (!current.evidenceFetched) return '正在核对本机预览';
  return ({ offline: '本机预览服务已停止或不可连接', 'digest-mismatch': '预览内容与已登记摘要不一致',
    unavailable: '本机预览未返回有效页面' })[current.previewState] || '可下载原生产物，尚未核验预览';
}

function dischargeTime(value) {
  const at = new Date(value || NaN);
  return Number.isFinite(at.getTime()) ? at.toLocaleString('zh-CN', { hour12: false }) : '未记录';
}

function deliveryBasis(current) {
  const recent = current.activity?.nativeEvents?.findLast(item => item.type === 'tool' || item.type === 'toolDone');
  const latest = current.artifact ? `原生回复发布 ${current.artifact.name}` : recent?.type === 'tool' ? `调用 ${recent.tool || '工具'}` :
    recent?.type === 'toolDone' ? (recent.failed ? '原生工具返回失败' : '原生工具已执行') :
      current.activity?.nativeStatus ? `原生生成：${sessionLabel({ generationStatus: current.activity.nativeStatus })}` : '暂无单独上报的原生事件';
  const shape = ({ submitted: '混沌云', executing: '骨架结构', artifact: '局部球壳', verified: '接近完整的球壳', delivered: '稳定星球' })[current.stage] || '等待实际依据';
  const request = current.request?.text;
  return disclosure('需求来源与状态依据', facts([
    ['最近原生事实', latest], ['原生时间', dischargeTime(current.artifact?.publishedAt || recent?.at || current.sourceAt)],
    ['最后同步', dischargeTime(current.receivedAt)], ['同步状态', current.stale ? '可能过期' : '已读取'],
    ['阶段目标', shape], ...(current.evidence?.verifiedAt ? [['独立验证时间', dischargeTime(current.evidence.verifiedAt)]] : []),
  ]), element('p', 'panel-note', current.stage === 'executing'
    ? '流束与涡旋是通往骨架的画面过渡。形成球壳和稳定星球还需收到同轮产物及验证事实。'
    : '形态过渡只表达已收到的事实。'), element('p', 'panel-note', request
    ? `${current.request.relation === 'conversation-order' ? '原生会话中该回复前的一条用户消息' : '本轮原生用户消息'}\n${request}`
    : '本轮请求内容暂无法可靠关联，请在原生会话查看。'));
}

function downloadBinding(binding) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(binding, null, 2) + '\n'], { type: 'application/json' }));
  const link = element('a');
  link.href = url;
  link.download = `nexus-binding-${binding.artifactId}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function deliveryLink(project, session, turn, label, issueId = null) {
  const link = element('a', 'native-link', label);
  const params = new URLSearchParams({ project: project.id, delivery: session.id });
  if (turn) params.set('turn', turn);
  if (issueId) params.set('issue', issueId);
  link.href = '/?' + params;
  link.onclick = event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openDelivery(project, session, turn, issueId);
  };
  return link;
}

function deliveryRoundRows(project, session, viewed, issueId = null) {
  const metadata = project.sessionFacts?.[session.id];
  const replies = (metadata?.replies || []).filter(reply => reply.generationId !== viewed && reply.generationId !== session.generationId).toReversed();
  if (!replies.length && !metadata?.partial) return null;
  const rows = recordList(replies, reply => {
    const names = metadata.items?.filter(item => item.generationId === reply.generationId).map(item => item.name).join('、');
    const label = (names || (reply.unfinished ? '生成中断' : '回复完成 · 无产物')) + ' · ' + reply.generationId;
    return deliveryLink(project, session, reply.generationId, label, issueId);
  }, 30);
  return disclosure('历史交付', rows, metadata.partial ? element('p', 'panel-note', '较早记录请在 LoopForge 原生会话查看。') : element('span', 'visually-hidden', '按原生回复顺序显示'));
}

function panelHeading(title, status) {
  const header = element('div', 'panel-heading');
  header.append(element('h2', 'panel-title', title));
  if (status) header.append(element('p', 'panel-status', status));
  return header;
}

function block(title, child) {
  const section = element('section', 'panel-block');
  if (title) section.append(element('h3', '', title));
  section.append(child);
  return section;
}

function disclosure(title, ...contents) {
  const details = element('details', 'panel-block');
  details.append(element('summary', '', title), ...contents);
  return details;
}

function facts(rows) {
  const list = element('dl', 'panel-kv');
  for (const [label, value] of rows) {
    const item = element('div');
    item.append(element('dt', '', label), element('dd', '', value));
    list.append(item);
  }
  return list;
}

function linkRow(...links) {
  const row = element('div', 'panel-links');
  row.append(...links);
  return row;
}

function sessionIssueText(project, session) {
  const link = session.issueLink;
  if (link?.state === 'linked') {
    const issue = project.issues?.find(item => item.id === link.id);
    if (issue) return `关联需求 ${issueLabel(project, issue)}`;
  }
  if (link?.state === 'conflict') return '需求关联冲突，待在 LoopForge 核对';
  if (link?.state === 'unavailable') return '关联需求当前不可见或未读取';
  return '尚未关联需求记录';
}

function conversationRow(project, session, issue = null) {
  const section = element('div', 'round-row');
  section.dataset.sessionId = session.id;
  section.append(element('strong', '', session.title || '未命名协作会话'), element('small', '', sessionLabel(session)));
  if (!issue) section.append(element('div', 'panel-note', sessionIssueText(project, session)));
  const actions = [deliveryLink(project, session, session.generationId,
    session.generationId ? '查看本轮演化' : '查看协作进度', issue?.id),
  nativeLink('继续协作 · Main Bot', links.item('collaboration', session.id, project.id))];
  const related = project.issues?.find(item => session.issueLink?.state === 'linked' && session.issueLink.id === item.id);
  if (!issue && related) actions.push(action('查看关联需求', () => openIssue(project, related)));
  section.append(linkRow(...actions));
  const history = deliveryRoundRows(project, session, session.generationId, issue?.id);
  if (history) section.append(history);
  return section;
}

function requirementRow(project, issue) {
  const thread = project.issueThreads?.[issue.id];
  const row = element('div', 'round-row');
  row.dataset.issueId = issue.id;
  row.append(element('strong', '', issue.title || '未命名需求'), element('small', '', issueStatus(issue)));
  const sessions = thread?.sessions.length ? `关联 ${thread.sessions.length} 个会话` :
    thread?.conflict ? '关联待核对' : '未见关联会话';
  const runs = thread?.runs?.length ? ` · ${thread.runs.length} 次 LOOP 运行` : '';
  row.append(element('div', 'panel-note', `${issueLabel(project, issue)} · 更新 ${dischargeTime(issue.updatedAt)} · ${sessions}${runs}`),
    linkRow(action(`查看 ${issueLabel(project, issue)}`, () => openIssue(project, issue))));
  return row;
}

function renderIssue(project, issue) {
  if (!issue) {
    setPanel([panelHeading('需求不可见', '该需求不在当前项目的可见记录中。')]);
    return;
  }
  const thread = project.issueThreads[issue.id];
  const fragments = [panelHeading(issue.title || '未命名需求', `需求状态 · ${issueStatus(issue)}`),
    element('p', 'panel-note', `${project.name} · ${issueLabel(project, issue)}`),
    element('p', 'panel-note', `更新 ${dischargeTime(issue.updatedAt)}`),
    linkRow(nativeLink('打开 LoopForge 需求', links.item('issues', issue.id, project.id)))];
  if (issue.description) fragments.push(disclosure('需求描述', element('p', 'panel-note', issue.description)));
  if (thread.sessions.length) fragments.push(block('关联协作会话', recordList(thread.sessions, item => conversationRow(project, item, issue), Infinity)));
  if (thread.conflict || thread.lookup === 'partial') {
    fragments.push(element('p', 'panel-note panel-alert', '会话关联存在冲突或记录不完整，请核对 LoopForge 需求中的会话。'));
  } else if (thread.lookup === 'forbidden' || thread.lookup === 'unavailable') {
    fragments.push(element('p', 'panel-note panel-alert', thread.lookup === 'forbidden' ? '无权读取原生关联会话。' : '暂时无法核对原生关联会话。'));
  } else if (!thread.sessions.length) {
    const checked = thread.lookup === 'ready' && state.connection === 'live';
    fragments.push(element('p', 'panel-note', checked ? '没有可见的关联协作会话。' : '正在核对可见的关联会话。'));
    if (checked) fragments.push(linkRow(nativeLink('围绕此需求新建会话 · Main Bot', links.issueConversation(project.id, issue.id), true)));
  }
  if (thread.runs?.length) {
    fragments.push(block('该需求的 LOOP 运行', recordList(thread.runs, run => {
      const row = element('div', 'round-row');
      const count = Number(run.artifactCount ?? run.artifacts?.length ?? run.artifacts) || 0;
      row.append(element('strong', '', run.workflowId || 'LOOP'), element('small', '', runLabel(run)),
        element('div', 'panel-note', `${run.id} · ${count ? `${count} 份运行产物` : '尚未发现运行产物'}`),
        linkRow(loopLink(project, issue, run), nativeLink(count ? '查看该次运行与成果' : '查看该次运行', links.item('runs', run.id, project.id))));
      return row;
    }, Infinity)));
  } else {
    fragments.push(element('p', 'panel-note', thread.runs ? '尚未发现关联的 LOOP 运行。' : '运行列表当前不可读。'));
  }
  setPanel(fragments);
}

function renderPanel(project) {
  const reconnect = action('重新读取', () => source.refresh({ manual: true }));
  if (!project) {
    const empty = state.mode === 'live' && state.connection === 'live';
    const title = empty ? '暂无可见项目' : connectionLabels[state.connection];
    const openNative = state.connection === 'login' ? nativeLink('登录 LoopForge', links.login) : nativeLink('打开 LoopForge', links.home);
    setPanel([panelHeading(title, state.exhausted ? '自动重连已停止，请重新读取。' : ''),
      linkRow(...(empty ? [nativeLink('在 LoopForge 创建项目', links.projects, true)] : []), openNative, reconnect)]);
    return;
  }
  const fragments = [panelHeading(project.name, state.mode === 'live' ? project.status : '')];
  if (state.mode === 'sample') {
    if (!state.selected) fragments.push(linkRow(action('查看项目', () => select(project.id), 'outline primary')));
    const real = element('a', 'native-link', '进入真实项目');
    real.href = '/';
    fragments.push(linkRow(real));
    if (appearanceMode) fragments.push(block('项目外观', facts(appearanceProjects.map(item =>
      [item.name, planetStyles[planetStyle(item.id)]]))));
    setPanel(fragments);
    return;
  }
  if (!state.selected) {
    const previous = recentSelection();
    setPanel([panelHeading('项目星图'), linkRow(action('选择项目', search, 'outline primary'),
      nativeLink('在 LoopForge 创建项目', links.projects)), ...(previous ? [linkRow(previous)] : [])]);
    return;
  }
  if (project.description) fragments.push(element('p', 'panel-note', project.description));
  const fields = { projects: '项目', issues: '需求', sessions: '会话', runs: '运行' };
  const count = (items, field) => state.forbidden?.includes(field) ? '无权限' : items?.length ?? '未读取';
  const timestamp = project.latestActivity && new Date(project.latestActivity).toLocaleString('zh-CN', { hour12: false });
  if (state.connection !== 'live') {
    const errors = state.errors?.map(key => fields[key]).filter(Boolean).join('、');
    fragments.push(element('p', 'panel-note panel-alert', (errors ? errors + '读取失败。' : '') + '已显示的记录可能过期。'));
    if (state.exhausted) fragments.push(element('p', 'panel-note panel-alert', '自动重连已停止，请重新读取。'));
  }
  if (state.lastSynced) {
    fragments.push(element('p', 'panel-note sync-time', '最近完整同步 ' + state.lastSynced.toLocaleTimeString('zh-CN', { hour12: false })));
  }
  const activity = block('交付活动', facts([
      ['活动需求', count(project.activeIssues, 'issues')], ['Main Bot 生成中', count(project.activeSessions, 'sessions')],
      ['未结束的 LOOP', count(project.activeRuns, 'runs')], ['待审批运行', count(project.approvals, 'runs')], ['当前异常', count(project.currentErrors, 'runs')],
      ['历史失败', count(project.failures, 'runs')], ['有产物的运行', count(project.artifactRefs, 'runs')],
      ['最近活动', timestamp || '暂无记录'],
    ]));
  const scoped = (section, id) => links.item(section, id, project.id);
  const resultRow = item => {
    const { file, run, issueId, archiveState, previewState, verification, accepted, failedNodes } = item;
    const issue = project.issues?.find(candidate => candidate.id === issueId);
    const workflow = run.workflowSnapshot || {};
    const origin = issue ? issueLabel(project, issue) :
      run.issueId || run.executionContext?.issueId ? '需求关联待核对' : '未关联需求';
    const status = { ready:'可下载', missing:'归档不存在', forbidden:'归档无权限', login:'需重新登录',
      expired:'归档已过期', mismatch:'归档摘要不符', unavailable:'归档读取失败' };
    const previews = { ready:'预览可用', missing:'预览不存在', expired:'预览已过期', forbidden:'预览无权限',
      login:'预览需重新登录', unavailable:'预览读取失败', mismatch:'预览与成果不一致', unverified:'预览待核对' };
    const current = !item.stale && state.connection === 'live';
    const row = element('div', 'round-row');
    row.append(element('strong', '', file.path || file.name || file.id),
      element('small', '', [item === project.defaultResult ? '默认展示' : null,
        current ? status[archiveState] || '归档未核验' : '上次核对 · 状态可能过期',
        ...(previewState === 'not-required' ? [] : [previews[previewState] || '预览状态未知']),
        verification === 'passed' ? '验证通过' : verification === 'failed' ? '验证失败' : '验证待核对',
        accepted ? '人工确认已通过' : '人工确认未核实'].filter(Boolean).join(' · ')),
      element('div', 'panel-note', [origin, run.id, workflow.version ? `流程 v${workflow.version}/r${workflow.revision}` : null,
        `执行代次 ${run.executionGeneration} · 产物尝试 ${file.attempt}`].filter(Boolean).join(' · ')),
      ...(failedNodes.length ? [element('p', 'panel-note panel-alert', '执行异常 · ' + failedNodes.map(n => n.name).join('、'))] : []),
      linkRow(
        ...(previewState === 'ready' && current ? [nativeLink('打开预览', scoped('runs', run.id))] : []),
        ...(archiveState === 'ready' && current ? [nativeLink(item.downloadId === file.id && item.kind === 'web' ? '打开归档 HTML' :
          item.kind === 'web' ? '下载完整站点' : '下载归档文件',
          new URL(`api/runs/${encodeURIComponent(run.id)}/artifacts/${encodeURIComponent(item.downloadId)}`, links.home).href)] : []),
        ...(previewState === 'ready' && current && item.downloadId === file.id ?
          [nativeLink('下载完整站点', new URL(`api/runs/${encodeURIComponent(run.id)}/preview/download`, links.home).href)] : []),
        ...(selectLoopRun(project, issue?.id, run.id) ? [loopLink(project, issue, run)] : []),
        nativeLink('查看原生运行', scoped('runs', run.id))));
    if (item.approvalScope) {
      const details = element('details', 'panel-note');
      details.append(element('summary', '', '确认范围'), element('p', '', item.approvalScope));
      row.append(details);
    }
    return row;
  };
  fragments.push(linkRow(action('提出需求', () => get('new-issue').click(), 'outline primary'), reconnect));
  if (project.resultScan?.total) {
    const { total, checked, unchecked } = project.resultScan;
    fragments.push(linkRow(element('span', 'panel-note', `可见运行 ${total} · 已核对 ${checked} · 未核对 ${unchecked}`),
      ...(unchecked ? [action('继续核对运行', () => source?.scanMoreResults())] : [])));
  }
  fragments.push(block('项目已核实成果', project.availableResults.length
    ? recordList(project.availableResults, item => {
      if (item.archiveState) return resultRow(item);
      const { receipt, session, file, stale, run, issueId } = item;
      if (run) {
        const issue = project.issues.find(item => item.id === issueId);
        const row = element('div', 'round-row');
        row.append(element('strong', '', file.name || file.id),
          element('small', '', stale || state.connection !== 'live' ? '上次已核实' : '验证通过'),
          linkRow(loopLink(project, issue, run, '查看本轮成果'),
            ...(!stale && state.connection === 'live' && receipt.href ? [nativeLink('打开成果', receipt.href)] : [])));
        return row;
      }
      const issue = project.issues?.find(item => session.issueLink?.state === 'linked' && session.issueLink.id === item.id);
      const row = element('div', 'round-row');
      row.append(element('strong', '', file.name || file.id), element('small', '', stale || state.connection !== 'live' ? '上次已核实' : '验证通过 · 预览可用'),
        element('div', 'panel-note', issue ? `${issueLabel(project, issue)} · ${issue.title}` : '协作会话 · 尚未确认关联需求'),
        linkRow(deliveryLink(project, session, receipt.generationId, '查看该轮成果', issue?.id),
          ...(!stale && state.connection === 'live' ? [nativeLink('打开成果', receipt.href)] : [])));
      return row;
    }, Infinity) : element('p', 'panel-note', project.outcome)));
  if (project.results?.some(item => !item.usable)) fragments.push(block('其他运行产物',
    recordList(project.results.filter(item => !item.usable), resultRow)));
  if (project.failedCurrent && !project.results?.some(item => item.run.id === project.failedCurrent.id)) {
    const run = project.failedCurrent;
    fragments.push(block('最新运行异常', linkRow(nativeLink(runTitle(run, project) + ' · ' + run.id, scoped('runs', run.id)))));
  }
  if (project.resultErrors?.length) {
    const messages = { missing:'原生记录不存在', forbidden:'没有读取权限', login:'需要重新登录',
      unavailable:'请求失败', conflict:'运行身份不符', lagging:'等待同步到同一运行修订' };
    fragments.push(block('成果核对异常', recordList(project.resultErrors, ({ run, error }) =>
      nativeLink(runTitle(run, project) + ' · ' + (messages[error] || '状态待核对'), scoped('runs', run.id)))));
  }
  if (project.activeRuns?.length) fragments.push(block('当前 LOOP 活动', recordList(project.activeRuns, run => {
    const issue = project.issues?.find(item => item.id === project.issueForRun[run.id]);
    const row = element('div', 'round-row');
    row.append(element('strong', '', issue?.title || runTitle(run, project)), element('small', '', runLabel(run)),
      element('div', 'panel-note', [issue && issueLabel(project, issue), run.id].filter(Boolean).join(' · ')),
      linkRow(selectLoopRun(project, issue?.id, run.id) ? loopLink(project, issue, run) : nativeLink('核对该次原生运行', scoped('runs', run.id))));
    return row;
  }, Infinity)));
  if (project.completedLoop && !project.defaultResult) {
    const run = project.completedLoop;
    const issue = project.issues.find(item => item.id === project.issueForRun[run.id]);
    const ending = project.completedDetail?.preview?.state === 'missing' ? '执行完成 · 暂无应用预览' : '执行完成 · 核对产物与预览';
    fragments.push(block('最近完成的 LOOP', linkRow(loopLink(project, issue, run, ending))));
  }
  fragments.push(block('需求', project.issues?.length ? recordList(project.issues, issue => requirementRow(project, issue), Infinity)
    : element('p', 'panel-note', project.issues ? '暂无可见需求记录。' : '需求列表当前不可读。')));
  if (project.sessions?.length) fragments.push(block('协作会话', recordList(project.sessions, session => conversationRow(project, session), Infinity)));
  else if (project.sessions?.length === 0) fragments.push(element('p', 'panel-note', '暂无可见的协作会话。'));
  const runLink = run => nativeLink(runTitle(run, project) + ' · ' + runLabel(run), scoped('runs', run.id));
  const unknownRuns = project.runs?.filter(run => runState(run) === 'unknown');
  if (project.artifactRefs?.length || project.sessionArtifacts?.length) {
    const files = project.sessionArtifacts || [];
    const runs = project.artifactRefs || [];
    fragments.push(block('项目已有产物', recordList([...files, ...runs], item => item.session ? artifactActions(item, scoped) : runLink(item))));
  }
  const extraPreviews = project.previewRefs?.filter(({ run }) => !project.results?.some(result => result.run.id === run.id));
  if (extraPreviews?.length) fragments.push(block('预览', recordList(extraPreviews, ({ run, preview, stale }) => {
    const ready = preview.status === 'ready' && !stale;
    return nativeLink((ready ? '预览已生成 · ' : '查看预览状态 · ') + runTitle(run, project), scoped('runs', run.id));
  })));
  if (unknownRuns?.length) fragments.push(block('状态待核对', recordList(unknownRuns, runLink)));
  if (project.currentErrors?.length) fragments.push(block('执行中的异常', recordList(project.currentErrors, runLink)));
  fragments.push(activity);
  fragments.push(block('LoopForge 原生页面', linkRow(nativeLink('需求看板', scoped('issues')), nativeLink('LOOP 模板', scoped('sops')),
    nativeLink('流程设计器', scoped('flow')), nativeLink('Main Bot', scoped('collaboration')), nativeLink('运行记录', scoped('runs')), reconnect)));
  setPanel(fragments);
}

function recentSelection() {
  if (state.member == null) return null;
  try {
    const params = new URLSearchParams(localStorage.getItem(`nexus.last-project.${state.member}`));
    const project = state.projects.find(item => item.id === params.get('project'));
    if (!project) return null;
    const session = project.sessions?.find(item => item.id === params.get('delivery'));
    const issue = project.issues?.find(item => item.id === params.get('issue'));
    const run = selectLoopRun(project, params.get('issue'), params.get('loop'));
    if (run) return loopLink(project, issue, run, `继续查看 · ${issue ? issueLabel(project, issue) : runTitle(run, project)}`);
    if (session) return deliveryLink(project, session, params.get('turn'), `继续查看 · ${project.name}`, issue?.id);
    if (issue) return action(`继续查看 · ${issueLabel(project, issue)}`, () => openIssue(project, issue));
    return action(`继续查看 · ${project.name}`, () => select(project.id));
  } catch { return null; }
}

function artifactActions(item, scoped) {
  const original = nativeLink(item.file.name + (item.stale ? ' · 待重新核对' : ' · 在会话中打开'), scoped('collaboration', item.session.id));
  if (!item.file.generationId || item.stale) return original;
  const project = state.projects.find(project => project.id === state.selected);
  return linkRow(nativeLink('下载 ' + item.file.name, links.attachment(item.file.id)),
    deliveryLink(project, item.session, item.file.generationId, '查看该轮演化'));
}

function runTitle(run, project) {
  return project.sessions?.find(session => session.workspaceRunId === run.id || session.runId === run.id)?.title || run.workflowId || run.id;
}

function setPanel(nodes) {
  const current = [...panel.children];
  const detailsKey = item => `${item.closest('.round-row')?.dataset.sessionId || ''}:${item.firstElementChild?.textContent}`;
  const open = new Set([...panel.querySelectorAll('details[open]')].map(detailsKey));
  for (const node of nodes) {
    const details = node.matches('details') ? [node] : [...node.querySelectorAll('details')];
    for (const item of details) item.open = open.has(detailsKey(item));
  }
  if (current.length === nodes.length && current.every((node, index) => {
    const next = nodes[index];
    if (!node.matches('.sync-time') || !next.matches('.sync-time')) return node.isEqualNode(next);
    node.textContent = next.textContent;
    return true;
  })) return;
  const focused = document.activeElement;
  const keepFocus = panel.contains(focused);
  const scroll = panel.scrollTop;
  panel.replaceChildren(...nodes);
  panel.scrollTop = scroll;
  if (keepFocus) {
    [...panel.querySelectorAll('a,button,summary')].find(item => item.href === focused.href && item.textContent === focused.textContent)
      ?.focus({ preventScroll: true });
  }
}

function displayDialog(title, content) {
  get('dialog-title').textContent = title;
  get('dialog-content').replaceChildren(...content);
  if (!dialog.open) dialog.showModal();
}

function recordList(items, build, limit = 15) {
  const list = element('ul', 'records');
  for (const item of items.slice(0, limit)) {
    const row = element('li');
    row.append(build(item));
    list.append(row);
  }
  return list;
}

function renderOrbit(project) {
  const orbit = get('orbit-labels');
  orbit.replaceChildren();
  if (!project || state.mode !== 'live') return;
  const scoped = (section, id) => links.item(section, id, project.id);
  const runs = { href: scoped('runs'), label: item => runTitle(item, project) + ' · ' + runLabel(item), detail: item => scoped('runs', item.id) };
  const sections = [
    { name: '需求', items: project.issues, color: '#79d8c2', action: issue => requirementRow(project, issue) },
    { name: '协作会话', items: project.sessions, color: '#92adff', action: session => conversationRow(project, session) },
    { name: 'LOOP 运行', items: project.runs?.filter(run => run.kind !== 'workspace'), color: '#baa1ff', ...runs },
    { name: '待人工确认', items: project.approvals, color: '#ffb46f', ...runs },
    { name: '交付产物', items: [...(project.sessionArtifacts || []), ...(project.artifactRefs || [])], color: '#75caff', ...runs,
      action: item => item.session ? artifactActions(item, scoped) : nativeLink(runs.label(item), runs.detail(item)) },
  ].filter(section => section.items?.length || (section.name === '需求' && project.sessions?.some(session => session.issueLink?.state === 'unlinked')));
  const available = (scene?.available || .68) * 100;
  const angles = [2.83, 1.97, 1.1, .19, -1.0];
  sections.forEach((section, i) => {
    const label = action(section.name + (section.items ? ' · ' + section.items.length : ''), () => {
      const content = section.items?.length ?
        [recordList(section.items, section.action || (item => nativeLink(section.label(item) || item.id, section.detail(item))), Infinity)] :
        [element('p', 'panel-note', project.issues ? '暂无可见需求记录。' : '需求列表当前不可读。')];
      const unlinked = project.sessions?.filter(session => session.issueLink?.state === 'unlinked') || [];
      if (section.name === '需求' && unlinked.length) content.push(block('尚未关联需求记录的协作',
        recordList(unlinked, session => conversationRow(project, session), Infinity)));
      displayDialog(section.name, content);
    }, 'orbit-tag');
    label.prepend(element('i', 'dot'));
    label.style.setProperty('--orbit-color', section.color);
    label.style.left = (available * (.50 + Math.cos(angles[i]) * .38)) + '%';
    label.style.top = (50 + Math.sin(angles[i]) * 24 - Math.cos(angles[i]) * 8) + '%';
    orbit.append(label);
  });
}

function search() {
  const field = element('input');
  field.type = 'search';
  field.placeholder = '按项目名称搜索';
  field.setAttribute('aria-label', field.placeholder);
  const results = element('div');
  field.oninput = () => {
    const items = state.projects.filter(project => project.name.toLowerCase().includes(field.value.trim().toLowerCase()));
    results.replaceChildren(items.length ? recordList(items,
      project => action(project.name, () => { dialog.close(); select(project.id); }), Infinity)
      : element('p', 'panel-note', '没有匹配的项目'));
  };
  field.oninput();
  displayDialog('搜索项目', [field, results]);
  field.focus();
}

get('search').onclick = search;
get('back').onclick = () => {
  if (!state.deliveryId && !state.loopRunId && !state.issueId) return select(null);
  if (!state.deliveryId && !state.loopRunId) state.issueId = null;
  clearLoop();
  state.deliveryId = null;
  state.turn = null;
  state.currentDelivery = null;
  updateSelection(true);
};
get('settings').href = links.settings;
get('new-issue').onclick = () => {
  const project = state.mode === 'live' && state.projects.find(item => item.id === state.selected);
  if (!project && state.mode === 'live' && state.projects.length) return search();
  const intakeLink = (label, href, primary = false) => {
    const link = nativeLink(label, href, primary);
    link.onclick = () => dialog.close();
    return link;
  };
  displayDialog('提出需求', [
    ...(project ? [element('p', 'panel-note', `项目：${project.name}`), element('p', 'panel-note', '在 LoopForge 新建需求后切回这里，从「需求」打开该条记录。已有需求请从其详情继续协作。')] : []),
    ...(state.connection === 'login' ? [linkRow(nativeLink('登录 LoopForge', links.login))] : []),
    linkRow(project ? intakeLink('前往 LoopForge 新建需求', links.item('issues', null, project.id), true) :
      nativeLink('在 LoopForge 创建或选择项目', links.projects, true)),
  ]);
};
get('inbox').onclick = () => {
  const items = state.mode === 'live' ? state.projects.filter(project => project.attention) : [];
  displayDialog('待处理提醒', [
    items.length ? recordList(items, project => action(project.name, () => { dialog.close(); select(project.id); }))
      : element('p', 'panel-note', state.mode === 'live' && state.connection === 'live' && state.projects.every(project => project.healthState === 'linked')
        ? '可读取的项目暂未发现待处理运行。' : '当前无法确认待处理事项。'),
    linkRow(nativeLink('查看 LoopForge 运行', links.runs)),
  ]);
};
window.addEventListener('keydown', event => {
  if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    search();
  } else if (event.key === 'Escape' && !dialog.open && !evolutionMode) get('back').click();
});

try {
  scene = new UniverseScene(get('universe'), get('space'), labelPosition, pickStar);
  get('space').dataset.webgl = 'ready';
} catch (error) {
  setRenderUnavailable(true);
  console.error(error);
}
get('motion').onclick = () => {
  state.motion = !state.motion;
  scene?.setPaused(state.motion);
  get('motion').textContent = state.motion ? '恢复' : '暂停';
  get('motion').setAttribute('aria-pressed', String(state.motion));
};
window.universeMetrics = () => scene?.metrics();
function setRenderUnavailable(unavailable) {
  get('space').dataset.webgl = unavailable ? 'unavailable' : 'ready';
  get('render-status').textContent = unavailable ? '三维画面不可用' : '';
  get('render-status').hidden = !unavailable;
  get('motion').hidden = unavailable;
}
window.addEventListener('universe:contextlost', () => setRenderUnavailable(true));
window.addEventListener('universe:contextrestored', () => setRenderUnavailable(false));
source = new LoopForgeSource((projects, { hasProjects, loopDetails, loopTransport }) =>
  showProjects(projects, hasProjects ? 'live' : 'loading', loopDetails, loopTransport), showConnection);
installObservationRecorder();
function refreshDeliveryEvidence() {
  if (state.evidenceRequest || Date.now() - (state.evidenceChecked || 0) < 7500) return;
  state.evidenceRequest = fetch('/local-preview.json', { cache: 'no-store', signal: AbortSignal.timeout(3500) })
    .then(response => { if (!response.ok) throw new Error('preview index unavailable'); return response.json(); })
    .then(preview => { state.localPreviews = Array.isArray(preview) ? preview : preview ? [preview] : []; state.evidenceError = false; })
    .catch(() => { state.evidenceError = true; })
    .finally(() => {
      state.evidenceLoaded = true;
      state.evidenceChecked = Date.now();
      state.evidenceRequest = null;
      source.setReceipts(state.localPreviews, state.evidenceError);
      updateSelection(false);
    });
}
if (evolutionMode) {
  for (const id of ['connection', 'search', 'inbox', 'settings']) get(id).hidden = true;
  state.mode = 'evolution';
  state.selected = demoProject.id;
  state.active = demoProject.id;
  showConnection({ state: 'sample' });
  showProjects([demoProject], 'evolution');
} else if (sampleMode || appearanceMode || scaleMode) {
  showConnection({ state: 'sample' });
  showProjects(scaleMode ? scaleProjects : appearanceMode ? appearanceProjects : samples, 'sample');
} else {
  renderPanel(null);
  source.refresh();
  refreshDeliveryEvidence();
  window.addEventListener('offline', () => source.offline());
  window.addEventListener('online', () => source.refresh({ manual: true }));
  window.addEventListener('pageshow', event => { if (event.persisted) source.refresh({ manual: true }); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      source.refresh({ manual: true });
      refreshDeliveryEvidence();
    }
  });
}
if (!globalThis.NEXUS_DEPLOYMENT?.external && location.port !== '4205') {
  const current = get('current-entry');
  current.href = `http://127.0.0.1:4205/${location.search}`;
  current.hidden = false;
}
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  source.destroy();
});
