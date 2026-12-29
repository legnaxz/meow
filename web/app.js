import { openArchive, openArchives } from './archive.js';
import { askCard } from './ask.js';
import { openChat } from './chat.js';
import { dataPanel } from './data.js';
import { deviceButtons, devicesChanged } from './devices.js';
import { act, api, confirmBox, DEPT_STATUS, h, icon, keepFocus, menu, modal, rich, STATUS, time, toast } from './dom.js';
import { exploded } from './draw.js';
import { fileTree } from './files.js';
import { folderField } from './folders.js';
import { gitPanel } from './git.js';
import { recentList, renderGraph } from './graph.js';
import { mark } from './marks.js';
import { openCompany, openWizard, roleControls, ruleEditor, skillPicker } from './wizard.js';

const $ = (id) => document.getElementById(id);
const ui = { company: localStorage.getItem('meow-company'), dept: localStorage.getItem('meow-dept'), panel: null, selected: null, chat: null, open: new Set(), draft: null, apply: 'next', role: null, roleWas: '', to: '', files: localStorage.getItem('meow-files') !== 'off' };
let state = null;
let dept = null;
let view = null; // 현재 부서 화면의 고정 요소들
let knownTabs = null;
let drawnState = '';

const PANELS = { flow: '흐름', session: '세션', harness: '하네스', skill: '스킬', output: '산출물', data: '데이터', git: 'GitHub' };
const THEMES = { auto: '흑백 (자동)', ink: '흑백 어둡게', paper: '흑백 밝게', catppuccin: 'Catppuccin', 'tokyo-night': 'Tokyo Night', gruvbox: 'Gruvbox', 'catppuccin-latte': 'Catppuccin Latte (밝게)' };
const APPLY = {
  next: ['다음 턴부터', '하던 일은 그대로 끝내고, 세션을 유지한 채 다음 프롬프트부터 새 하네스를 씁니다.'],
  now: ['지금 바로', '하던 일을 끊고, 같은 세션에서 새 하네스로 이어서 합니다.'],
  restart: ['세션 재시작', '모든 세션을 비우고 새로 엽니다. 하던 일은 새 세션에서 다시 시작합니다.'],
};

// ── 불러오기 ───────────────────────────────

async function loadState() {
  state = await api('GET', '/api/state');
  if (!state.companies.some((c) => c.id === ui.company)) ui.company = state.companies[0]?.id || null;
  const company = current();
  if (!company?.depts.some((d) => d.id === ui.dept)) { ui.dept = company?.depts[0]?.id || null; ui.draft = null; }
  localStorage.setItem('meow-company', ui.company || '');
  localStorage.setItem('meow-dept', ui.dept || '');
  const seen = JSON.stringify([state, ui.company, ui.dept]);
  if (seen !== drawnState) { drawnState = seen; keepFocus(() => { drawRail(); drawTabs(); }); } // 바뀐 것이 없으면 열어 둔 테마 목록 등을 건드리지 않는다
  noticeNewTabs();
  devicesChanged();
  const asking = state.companies.flatMap((c) => c.depts).filter((d) => d.asking).length;
  document.title = asking ? `(${asking}) 답 필요 · Meow` : 'Meow';
}

async function loadDept() {
  const id = ui.dept;
  const next = id ? await api('GET', `/api/depts/${id}`).catch(() => null) : null;
  if (id !== ui.dept) return;
  dept = next;
  if (!dept) ui.chat?.close();
  keepFocus(drawMain);
  ui.chat?.update(dept);
}

const refresh = async () => { await loadState(); await loadDept(); };
const current = () => state.companies.find((c) => c.id === ui.company);

const failed = (error) => toast(error.message, { error: true });
const pickCompany = (id) => leave(() => { ui.company = id; ui.dept = null; reset(); refresh().catch(failed); });
const pickDept = (id) => leave(() => { ui.dept = id; reset(); refresh().catch(failed); });
/** 고치다 만 하네스, 스킬, 팀원 설정이 있으면 버려도 되는지 먼저 묻는다. */
function leave(go) {
  if (!ui.draft && !(ui.role && JSON.stringify(ui.role) !== ui.roleWas)) { go(); return; }
  confirmBox('저장하지 않은 변경', '고친 내용을 아직 적용하지 않았습니다. 지금 나가면 사라집니다.', '버리고 나가기', () => { ui.draft = null; ui.role = null; go(); });
}
function reset() { ui.chat?.close(); ui.selected = null; ui.open.clear(); ui.draft = null; ui.role = null; ui.to = ''; view = null; }

/** herdr에서 새로 연 탭을 발견하면 세팅 마법사를 띄운다. */
function noticeNewTabs() {
  const tabs = state.companies.flatMap((c) => c.newTabs.filter((t) => !t.restored).map((t) => ({ company: c.id, id: t.id })));
  const ids = new Set(tabs.map((t) => t.id));
  if (knownTabs && state.herdr.connected) {
    const fresh = tabs.find((t) => !knownTabs.has(t.id));
    // 이 화면에서 부서를 만드는 도중에도 잠깐 새 탭으로 보이므로 조금 기다렸다 확인한다.
    if (fresh) setTimeout(() => {
      const company = state.companies.find((c) => c.id === fresh.company);
      const tab = company?.newTabs.find((t) => t.id === fresh.id);
      if (tab && !document.querySelector('dialog[open]') && !typing()) wizard(company, tab);
    }, 2500);
  }
  if (state.herdr.connected) knownTabs = new Set([...(knownTabs || []), ...ids]);
}
const typing = () => ['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName) && document.activeElement.value;

function wizard(company, tab) {
  openWizard({ state, company, tab, done: (id) => { ui.company = company.id; pickDept(id); } });
}

// ── 회사와 탭 ──────────────────────────────

function drawRail() {
  const rail = $('rail');
  if (!rail.children.length) rail.append(h('div.brand', 'Meow'), h('nav'), h('button.rail-more', { 'aria-expanded': 'false', onclick: () => toggleRail(!railOpen) }, '메뉴'), h('div.rail-rest'));
  rail.querySelector('nav').replaceChildren(...state.companies.map((c) => h(`div.company${c.id === ui.company ? '.on' : ''}`, { oncontextmenu: (e) => companyMenu(e, c) }, h('button.pickco', { 'data-k': `co-${c.id}`, 'aria-current': c.id === ui.company ? 'true' : null, onclick: () => pickCompany(c.id) },
    h('b', c.name), h('small', c.depts.length ? `부서 ${c.depts.length}` : '부서 없음', c.depts.some((d) => d.status === 'running') && ' · 진행 중', c.depts.some((d) => d.asking) && h('strong', ' · 답 필요'))), h('button.more', { 'data-k': `more-${c.id}`, 'aria-label': `${c.name} 메뉴`, 'aria-haspopup': 'menu', onclick: (e) => companyMenu(e, c) }, icon('more')))));
  // 진행 상황은 자주 바뀐다. 그때마다 새로 그리면 펼쳐 둔 테마 목록이 닫히므로 이 칸의 내용이 바뀔 때만 그린다.
  const rest = rail.querySelector('.rail-rest');
  const key = JSON.stringify([state.herdr, state.engines, state.devices, state.archives]);
  if (rest.dataset.key === key) return;
  rest.dataset.key = key;
  rest.replaceChildren(
    h('button.new', { 'data-k': 'new', onclick: () => openCompany({ herdr: state.herdr.connected, done: pickCompany }) }, '새 회사'),
    state.archives.length > 0 ? h('button.new.box', { 'data-k': 'archives', onclick: () => openArchives({ state, done: goTo }) }, `보관함 ${state.archives.length}`) : '',
    h('div.foot',
      deviceButtons(state),
      h(`small.${state.herdr.connected ? 'ok' : 'no'}`, state.herdr.connected ? 'herdr 연결됨' : 'herdr 연결 안 됨'),
      state.engines.map((e) => h(`small.${e.ok ? 'ok' : 'no'}`, { title: e.problem || `사용 가능 ${e.version || ''}` }, mark(e.id, true), `${e.label} ${e.ok ? '' : e.problem ? '업데이트 필요' : '없음'}`)),
      h('button', { 'data-k': 'rescan', onclick: act(async () => { await api('POST', '/api/engines'); toast('CLI와 모델 목록을 다시 읽었습니다.'); }) }, 'CLI 다시 찾기'),
      h('select', { 'data-k': 'theme', 'aria-label': '테마', onchange: (e) => meowTheme(e.target.value) },
        Object.entries(THEMES).map(([id, label]) => h('option', { value: id, selected: meowTheme() === id }, label)))));
}

/** 좁은 화면에서는 회사 목록 말고는 메뉴 하나에 모은다. 넓은 화면에서는 늘 펼쳐져 있다. */
let railOpen = false;
function toggleRail(on) {
  railOpen = on;
  $('rail').querySelector('.rail-rest')?.classList.toggle('open', on);
  $('rail').querySelector('.rail-more')?.setAttribute('aria-expanded', String(on));
}
addEventListener('click', (e) => { if (railOpen && (!e.target.closest('.rail-rest, .rail-more') || e.target.closest('.rail-rest button'))) toggleRail(false); });
addEventListener('keydown', (e) => { if (railOpen && e.key === 'Escape') { toggleRail(false); $('rail').querySelector('.rail-more').focus(); } });

const goTo = (company, id) => { ui.company = company; ui.dept = id || null; reset(); refresh().catch(failed); };

function companyMenu(event, c) {
  menu(event, [
    ['새 부서', () => { if (ui.company !== c.id) pickCompany(c.id); wizard(c); }],
    ['이름 바꾸기', () => modal('이름 바꾸기', (close) => {
      const name = h('input', { value: c.name, required: true, maxLength: 80, 'aria-label': '회사 이름' });
      return h('form.body', { onsubmit: (e) => { e.preventDefault(); act(async () => { await api('POST', `/api/companies/${c.id}`, { name: name.value }); close(); await refresh(); })(); } }, name, h('div.actions', h('button.primary', '바꾸기')));
    })],
    c.cwd && ['폴더 경로 복사', act(async () => { await navigator.clipboard.writeText(c.cwd); toast('폴더 경로를 복사했습니다.'); })],
    ['보관하기', () => openArchive(c, () => { reset(); refresh().catch(failed); })],
    state.archives.length > 0 && ['보관함 열기', () => openArchives({ state, done: goTo })],
    !c.linked && !c.depts.length && ['목록에서 지우기', () => removeCompany(c)],
  ]);
}

const removeCompany = (c) => confirmBox('회사 지우기', `"${c.name}"을 목록에서 지웁니다. 폴더의 파일은 그대로 남습니다.`, '지우기', async () => { await api('DELETE', `/api/companies/${c.id}`); await refresh(); });

function drawTabs() {
  const company = current();
  if (!company) { $('tabs').replaceChildren(); return; }
  $('tabs').replaceChildren(
    h('nav',
      company.depts.map((d) => h(`button.tab.${d.asking ? 'waiting' : d.status}${d.id === ui.dept ? '.on' : ''}`, { 'data-k': `tab-${d.id}`, 'aria-current': d.id === ui.dept ? 'page' : null, onclick: () => pickDept(d.id) }, h('b', d.name), h('small.state', d.asking ? '답 필요' : DEPT_STATUS[d.status]))),
      company.newTabs.map((t) => h('button.tab.blank', { onclick: () => wizard(company, t) }, h('b', t.label), h('small', '세팅하기'))),
      h('button.tab.add', { onclick: () => wizard(company) }, h('b', '새 부서'))));
}

// ── 부서 화면 ──────────────────────────────

function drawMain() {
  const main = $('main');
  if (!dept) {
    view = null;
    const company = current();
    main.replaceChildren(h('div.empty',
      h('h1', company ? `${company.name}에 부서를 만드세요` : '회사를 만드세요'),
      h('p', company ? '부서 하나가 목표 하나를 맡습니다. 프롬프트 마스터가 팀을 지휘합니다.' : '회사 하나가 작업 폴더 하나를 맡습니다. herdr가 켜져 있으면 스페이스가 여기에 나타납니다.'),
      h('button.primary', { onclick: () => (company ? wizard(company) : openCompany({ herdr: state.herdr.connected, done: pickCompany })) }, company ? '새 부서' : '새 회사'),
      company && !company.linked && h('button', { onclick: () => removeCompany(company) }, '이 회사 지우기')));
    return;
  }
  if (view?.id !== dept.id) buildView(main);
  drawHead();
  drawFiles();
  drawTo();
  const at = view.graph.querySelector('.rows')?.scrollTop || 0;
  view.graph.replaceChildren(renderGraph(dept, { selected: ui.selected, onSelect: openSession, onHarness: () => showPanel('harness') }), recentList(dept, openSession));
  if (at) view.graph.querySelector('.rows').scrollTop = at;
  drawPanel();
}

function buildView(main) {
  const input = h('textarea', { rows: 1, placeholder: '프롬프트 마스터에게 지시하기', 'aria-label': '지시' });
  const send = act(async () => {
    if (!input.value.trim()) return;
    await api('POST', `/api/depts/${dept.id}/command`, { text: input.value, to: ui.to || undefined });
    input.value = '';
  });
  const rule = act(async () => {
    if (!input.value.trim()) return;
    const r = await api('POST', `/api/depts/${dept.id}/harness`, { addRule: input.value, note: `규칙 추가: ${input.value.trim().slice(0, 200)}`, apply: 'next' });
    input.value = '';
    toast(`하네스 v${r.version}: 이 탭의 모든 세션이 다음 턴부터 따릅니다.`);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  const to = h('select', { 'aria-label': '지시받을 팀원', onchange: () => { ui.to = to.value; drawTo(); } });
  const sendButton = h('button.primary', { onclick: send }, '지시 보내기');
  view = { id: dept.id, input, to, sendButton, head: h('div.head'), say: h('div.talk'), graph: h('div.plan'), panelHead: h('header.phead'), panel: h('div.pbody'), strip: h('nav.strip', { 'aria-label': '부서 패널' }), files: h('div.side') };
  view.side = h('section.panel', { 'aria-label': '부서 패널 내용' }, view.panelHead, view.panel);
  main.replaceChildren(view.files,
    h('section.stage', view.head, h('div.work', view.say, view.graph,
      h('div.composer', input, h('kbd', { title: '/ 키를 누르면 여기로 옵니다', 'aria-hidden': 'true' }, '/'), h('div', h('label.to', '받는 사람', to), h('button.rule-all', { onclick: rule, 'aria-label': '이 탭 전체 규칙으로' }, h('span', '이 탭 전체 '), '규칙으로'), sendButton)))),
    view.side, view.strip);
}

/** 지시를 받을 사람. 기본은 프롬프트 마스터이다. */
function drawTo() {
  const team = dept.roles.filter((r) => r.enabled);
  if (!team.some((r) => r.id === ui.to && r.kind !== 'master')) ui.to = '';
  const options = team.map((r) => [r.kind === 'master' ? '' : r.id, r.name]);
  if (view.to.dataset.options !== JSON.stringify(options)) { view.to.dataset.options = JSON.stringify(options); view.to.replaceChildren(...options.map(([value, label]) => h('option', { value }, label))); }
  view.to.value = ui.to;
  const name = team.find((r) => r.id === ui.to)?.name;
  view.input.placeholder = name ? `${name}에게 직접 지시하기` : '프롬프트 마스터에게 지시하기';
  view.sendButton.textContent = name ? '직접 보내기' : '지시 보내기';
}

const tight = matchMedia('(min-width: 1081px) and (max-width: 2000px)');
tight.addEventListener('change', () => { if (view) drawFiles(); });
function drawFiles() {
  const show = (on) => { ui.files = on; localStorage.setItem('meow-files', on ? 'on' : 'off'); drawFiles(); view.files.querySelector('button')?.focus(); };
  const room = ui.files && !(ui.panel && tight.matches); // 자리가 모자라면 오른쪽 패널을 연 동안 접어 그래프의 폭을 지킨다
  $('main').classList.toggle('with-files', room);
  if (!room) {
    view.tree = null;
    if (!view.files.querySelector('.files-tab')) view.files.replaceChildren(h('button.files-tab', { onclick: () => { if (tight.matches && ui.panel) showPanel(null); show(true); }, 'aria-label': '파일 탐색기 열기' }, '파일'));
    return;
  }
  if (!view.tree) { view.tree = fileTree(dept.id, { onFile: openFile, onHide: () => show(false) }); view.files.replaceChildren(view.tree.root); }
  view.tree.update(dept);
}

function drawHead() {
  const tasks = dept.prompts.filter((p) => p.kind === 'task');
  const team = dept.roles.filter((r) => r.enabled);
  const asking = dept.ask && !dept.paused;
  view.head.replaceChildren(
    h('div.title', h('h1', dept.name), h(`span.chip.${asking ? 'waiting' : dept.status}`, asking ? '답 필요' : DEPT_STATUS[dept.status])),
    h('div.tools',
      dept.status === 'running' && h('button', { onclick: act(() => api('POST', `/api/depts/${dept.id}/pause`)) }, '멈추기'),
      dept.paused && h('button.primary', { onclick: act(() => api('POST', `/api/depts/${dept.id}/resume`)) }, '계속하기'),
      h('button.icon', { 'aria-label': '부서 메뉴', 'aria-haspopup': 'menu', onclick: (e) => menu(e, [['부서 지우기', removeDept]]) }, icon('more'))),
    h('p.goal', { title: dept.goal }, dept.goal),
    h('p.facts', `작업 ${tasks.filter((t) => t.status === 'done').length}/${tasks.length} 완료`, h('span', `세션 ${team.filter((r) => r.sessionId).length}/${team.length}`), h('span', `하네스 v${dept.harness.version}`), h('span', `연속 진행 ${dept.round}/${dept.limits.rounds}`)));
  view.head.parentElement.classList.toggle('asking', Boolean(asking));
  drawSay(asking);
}

const removeDept = () => confirmBox('부서 지우기', `"${dept.name}"의 대화 기록과 하네스를 지웁니다. 되돌릴 수 없습니다. 작업 폴더의 파일과 herdr 탭은 그대로 남습니다. 기록을 남겨 두려면 회사 메뉴의 보관하기를 쓰세요.`, '지우기', async () => { await api('DELETE', `/api/depts/${dept.id}`); ui.dept = null; reset(); await refresh(); });

/** 마스터가 사장에게 하는 말. 물어본 것이 있으면 질문 카드가 이 자리를 차지한다. */
function drawSay(asking) {
  const talk = dept.prompts.filter((p) => ['order', 'review'].includes(p.kind));
  const last = talk.filter((p) => p.result).at(-1);
  const key = JSON.stringify([dept.paused && dept.pauseReason, asking && dept.ask, dept.status === 'waiting', talk.slice(-8).map((p) => [p.id, p.result])]);
  if (view.say.dataset.key === key) return; // 답을 쓰는 중에 새 소식이 와도 지워지지 않게
  view.say.dataset.key = key;
  const command = (text) => api('POST', `/api/depts/${dept.id}/command`, { text });
  view.say.replaceChildren(...[
    dept.paused && h('div.say.stop', h('b', '멈춤'), h('p', dept.pauseReason)),
    asking ? askCard({
      ask: dept.ask, say: last?.result, send: command,
      retell: () => command('방금 나에게 물어본 것만 questions에 다시 정리해라. 내가 보고를 읽지 않았다고 생각하고 쉬운 말로 쓰고, 고를 수 있는 답을 함께 적어라. 새 작업은 시키지 마라.'),
    }) : report(talk, last),
  ].filter(Boolean));
  if (!asking) requestAnimationFrame(() => { view.say.scrollTop = view.say.scrollHeight; });
}

/** 넓은 화면에서는 앞서 주고받은 말도 함께 보이고, 좁은 화면에서는 마지막 답만 보인다. */
function report(talk, last) {
  const mine = (p) => p.kind === 'order' && h('p.mine', p.text);
  if (!last) return h('div.say', h('b', '프롬프트 마스터'), h('p.hint', dept.prompts.length ? '첫 지시를 처리하고 있습니다. 답이 오면 여기에 나옵니다.' : '첫 지시를 보내면 답이 여기에 나옵니다.'));
  const body = rich(last.result);
  const at = talk.indexOf(last);
  const before = [...talk.slice(Math.max(0, at - 6), at).map((p) => [mine(p), p.result && rich(p.result)]), mine(last)].flat().filter(Boolean);
  const after = talk.slice(at + 1).map(mine).filter(Boolean);
  const more = h('button.link', { hidden: true, 'aria-expanded': 'false', onclick: () => { const open = box.classList.toggle('open'); more.textContent = open ? '접기' : '전체 보기'; more.setAttribute('aria-expanded', String(open)); } }, '전체 보기');
  const box = h('div.say', h('b', '프롬프트 마스터'), before.length > 0 && h('div.past', before), body, more, after.length > 0 && h('div.past', after), dept.status === 'waiting' && h('p.hint', '물어본 것은 없습니다. 이어서 할 일을 지시해 주세요.'));
  new ResizeObserver(() => {
    if (box.classList.contains('open')) return;
    const long = body.scrollHeight > body.clientHeight + 4;
    more.hidden = !long;
    box.classList.toggle('long', long);
  }).observe(body);
  return box;
}

/** 노드나 선을 누르면 그 세션의 대화와 입력창을 띄운다. */
function openSession({ node, prompt }) {
  ui.chat?.close();
  ui.chat = openChat({
    dept, id: node, prompt, fileButton,
    onClose: () => { ui.chat = null; },
    onSettings: (id) => { ui.selected = { node: id }; showPanel('session'); },
  });
}

/** 오른쪽 패널은 평소에 접혀 있다. 같은 이름을 다시 누르면 접힌다. */
function showPanel(id) { leave(() => openPanel(id)); }
function openPanel(id) {
  ui.panel = id;
  ui.draft = null;
  ui.role = null;
  if (id !== 'session') ui.selected = null;
  drawMain();
}

function drawPanel() {
  $('main').classList.toggle('with-panel', Boolean(ui.panel));
  view.strip.replaceChildren(...Object.entries(PANELS).map(([id, label]) => h(`button${ui.panel === id ? '.on' : ''}`, {
    'data-k': `panel-${id}`, 'aria-expanded': String(ui.panel === id), onclick: () => keepFocus(() => showPanel(ui.panel === id ? null : id)),
  }, label)));
  view.side.hidden = !ui.panel;
  if (!ui.panel) { view.panel.replaceChildren(); view.panel.dataset.panel = ''; return; }
  // 고치는 중인 내용은 새 소식이 와도 다시 그리지 않는다.
  const editing = (ui.draft || ui.role) && view.panel.dataset.panel === ui.panel;
  if (editing) return;
  const top = view.panel.dataset.panel === ui.panel ? view.panel.scrollTop : 0;
  view.panelHead.replaceChildren(h('b', PANELS[ui.panel]), ui.panel === 'session' && ui.selected?.node ? h('button', { onclick: () => { ui.selected = null; drawMain(); } }, '모든 세션 보기') : '', h('button.icon', { 'aria-label': '패널 숨기기', onclick: () => showPanel(null) }, icon('close')));
  view.panel.dataset.panel = ui.panel;
  view.panel.replaceChildren(...[{ flow, session, harness, skill, output, data: () => dataPanel(dept, state), git: () => gitPanel(dept) }[ui.panel]()].flat().filter(Boolean));
  view.panel.scrollTop = top;
}

const nameOf = (id) => ({ boss: '사장', team: '팀', all: '전원' })[id] || dept.roles.find((r) => r.id === id)?.name || id;

function flow() {
  const list = dept.prompts.slice().reverse();
  return [
    !list.length && h('p.hint', '아직 오간 프롬프트가 없습니다. 아래에서 첫 지시를 보내 보세요.'),
    ...list.map(entry),
  ];
}

function entry(p) {
  if (p.kind === 'harness') return h('div.entry.rulebar', h('b', p.title), h('span', `${p.text} · ${APPLY[p.apply][0]}`), h('small', time(p.at)));
  const box = h(`details.entry.${p.status}`, { open: ui.open.has(p.id), ontoggle: (e) => { if (e.target !== box) return; if (box.open) ui.open.add(p.id); else ui.open.delete(p.id); } },
    h('summary', { 'data-k': `flow-${p.id}` }, h('span.route', `${nameOf(p.from)} → ${nameOf(p.to)}`), h('em', STATUS[p.status]), h('b', p.no ? `${p.no} ${p.title}` : p.title),
      h('small.mono', time(p.startedAt || p.at), p.sessionId && ` · 세션 ${p.sessionId.slice(0, 8)}`, p.harnessVersion && ` · 하네스 v${p.harnessVersion}`)));
  if (!ui.open.has(p.id)) { box.addEventListener('toggle', () => { if (box.open && box.children.length === 1) fill(); }); return box; }
  fill();
  return box;

  function fill() {
    box.append(h('div.detail',
      h('h3', '보낸 프롬프트'), h('pre', p.sent || p.text),
      p.after.length > 0 && h('p.hint', `함께 전달된 보고: ${p.after.map((id) => { const a = dept.prompts.find((x) => x.id === id); return a ? `${a.no} ${nameOf(a.to)}` : ''; }).join(', ')}`),
      p.log.length > 0 && h('h3', '세션에서 한 일'),
      p.log.length > 0 && h('div.log', p.log.slice(-60).map((l) => h(`div.${l.kind}`, h('small', time(l.at)), h('span', l.text.length > 400 ? `${l.text.slice(0, 400)}…` : l.text)))),
      p.result && [h('h3', p.kind === 'task' ? '보고' : '답'), rich(p.result)],
      p.error && [h('h3', '오류'), h('pre', p.error)],
      p.files.length > 0 && [h('h3', '바꾼 파일'), h('div.files', p.files.map(fileButton))],
      p.kind === 'task' && ['queued', 'running'].includes(p.status) && h('button', { onclick: act(() => api('POST', `/api/depts/${dept.id}/cancel`, { promptId: p.id })) }, '이 작업 취소')));
  }
}

const engineOf = (r) => state.engines.find((e) => e.id === r.engine) || state.engines[0];

function session() {
  const picked = ui.selected?.node;
  const more = picked ? [] : dept.openSessions.map((s) => h('div.entry', h('b', s.name || `${s.agent} 터미널 세션`), h('p.mono.hint', s.cwd),
    s.problem ? h('p.hint', s.problem) : [h('p.hint', '가져오면 같은 대화를 여기서 이어 가고, 터미널에 떠 있는 쪽은 꺼집니다.'), h('div.actions', h('button', { onclick: act(async () => {
      await api('POST', `/api/depts/${dept.id}/roles`, { paneId: s.paneId, name: s.name || `${s.cwd.split('/').pop()} 세션`.slice(0, 40), brief: '이 터미널에서 하던 일을 이어서 맡는다.', perm: 'edit' });
      await loadDept();
    }) }, '팀원으로 가져오기'))]));
  return [...dept.roles.filter((r) => !picked || r.id === picked).map((r) => {
    const edit = () => {
      ui.role = { ...r, cwd: r.cwd || '' };
      const box = h('div.entry', h('b', r.name), h('label', '이름', h('input', { value: r.name, oninput: (e) => { ui.role.name = e.target.value; } })),
        h('label', '맡은 일', h('textarea', { rows: 4, value: r.brief, oninput: (e) => { ui.role.brief = e.target.value; } })), roleControls(state, ui.role),
        h('label', '따로 쓸 작업 폴더', folderField({ value: ui.role.cwd, placeholder: `${dept.cwd} (부서 폴더)`, start: dept.cwd, onchange: (path) => { ui.role.cwd = path.trim(); } }).node),
        r.kind !== 'master' && h('label.check', h('input', { type: 'checkbox', checked: r.enabled, onchange: (e) => { ui.role.enabled = e.target.checked; } }), '팀에 포함'),
        h('p.hint', '다음 턴부터 적용됩니다. 엔진이나 폴더를 바꾸면 새 세션으로 시작합니다.'),
        h('div.actions', h('button', { onclick: () => { ui.role = null; drawMain(); } }, '취소'), h('button.primary', {
          onclick: act(async () => { const { name, brief, engine, model, effort, speed, perm, enabled, cwd, browser } = ui.role; await api('POST', `/api/depts/${dept.id}/roles/${r.id}`, { name, brief, engine, model, effort, speed, perm, enabled, cwd, browser }); ui.role = null; await loadDept(); }),
        }, '저장')));
      ui.roleWas = JSON.stringify(ui.role);
      view.panel.replaceChildren(box);
    };
    const row = (k, v) => [h('dt', k), h('dd', v)];
    const loaded = r.loadedSkills?.length > 0;
    return h(`div.entry${r.enabled ? '' : '.off'}`,
      h('div.line', mark(r.engine, true), h(`b.k-${r.kind}`, r.name), h('em', r.busy ? '진행 중' : r.enabled ? '쉬는 중' : '빠짐')),
      h('p', r.brief),
      h('dl', row('세션', h('span.mono', r.sessionId || '아직 없음')), row('작업 폴더', h('span.mono', r.cwd || dept.cwd)), row('엔진', engineOf(r).label), row('모델', r.model || (r.activeModel ? `기본값 (${r.activeModel})` : '기본값')), row('effort', r.effort || '기본값'), row('속도', { standard: '표준', fast: '빠르게' }[r.speed] || (engineOf(r).speeds.length ? '기본값' : '옵션 없음')), row('권한', state.presets.perms[r.perm]),
        r.kind === 'researcher' && row('외부 브라우저', !r.browser ? '쓰지 않음' : r.engine === 'agy' ? 'agy에서는 쓸 수 없음' : `Aside ${state.aside.profiles.find((p) => p.id === r.browser)?.label || r.browser}`),
        row('하네스', r.harnessSeen ? `v${r.harnessSeen}${r.harnessSeen !== dept.harness.version ? ` (다음 턴에 v${dept.harness.version})` : ''}` : `다음 턴에 v${dept.harness.version}`), row('턴', String(r.turns || 0)),
        loaded && row('불러온 스킬', h('details', h('summary', `${r.loadedSkills.length}개`), r.loadedSkills.join(', ')))),
      h('div.actions',
        r.sessionId && h('button', { onclick: act(async () => { await navigator.clipboard.writeText({ claude: 'claude --resume', codex: 'codex resume', agy: 'agy --conversation' }[r.engine] + ` ${r.sessionId}`); toast('터미널에서 이어 볼 명령을 복사했습니다.'); }) }, '이어 보기 명령 복사'),
        h('button', { onclick: act(async () => { await api('POST', `/api/depts/${dept.id}/roles/${r.id}/restart`); toast(`${r.name}은(는) 새 세션으로 시작합니다.`); }) }, '세션 재시작'),
        h('button', { onclick: edit }, '고치기')));
  }), ...more, !picked && addRoles()];
}

/** 이미 만든 부서에 아직 없는 기본 팀원을 더한다. */
function addRoles() {
  const missing = state.presets.roles.filter((p) => !p.required && !dept.roles.some((r) => r.kind === p.kind));
  return missing.length > 0 && h('div.entry', h('b', '팀원 추가'), h('p.hint', '프롬프트 마스터의 다음 턴부터 일을 맡길 수 있습니다.'), h('div.actions', missing.map((p) => h('button', {
    onclick: act(async () => { const { id } = await api('POST', `/api/depts/${dept.id}/roles`, { preset: p.kind }); ui.selected = { node: id }; await loadDept(); }),
  }, p.name))));
}

function applyBar(save) {
  const box = h('fieldset.apply', h('legend', '언제 적용할까요'));
  const note = h('p.hint', APPLY[ui.apply][1]);
  for (const [id, [label]] of Object.entries(APPLY)) box.append(h('label.check', h('input', { type: 'radio', name: 'apply', checked: ui.apply === id, onchange: () => { ui.apply = id; note.textContent = APPLY[id][1]; } }), label));
  box.append(note, h('button.primary', { onclick: act(async () => { const r = await save(ui.apply); ui.draft = null; toast(`하네스 v${r.version}을 이 탭 전체에 적용했습니다.`); await loadDept(); }) }, '이 탭 전체에 적용'));
  return box;
}

function harness() {
  const draft = { goal: dept.goal, rules: structuredClone(dept.harness.rules) };
  const dirty = () => { ui.draft = draft; };
  const on = dept.harness.rules.filter((r) => r.on).length;
  const skills = Object.values(dept.harness.skills);
  const past = dept.history.slice(0, -1).reverse();
  return [
    h('figure', exploded([
      ['목표', '부서에 하나', 'hatched'],
      ['규칙', `${on}개 적용 중`],
      ['스킬', skills.length ? `켬 ${skills.filter(Boolean).length} · 끔 ${skills.filter((v) => !v).length}` : '기본 선택'],
      ['역할', `팀원 ${dept.roles.filter((r) => r.enabled).length}명`],
      ['프롬프트', `지금까지 ${dept.prompts.filter((p) => p.kind === 'task').length}건`, 'slot'],
    ]), h('figcaption', `하네스 v${dept.harness.version} 분해도. 아래층부터 순서대로 모든 세션에 들어갑니다.`)),
    h('label', '목표', h('textarea', { rows: 4, value: draft.goal, oninput: (e) => { draft.goal = e.target.value; dirty(); } })),
    h('h3', '규칙'), ruleEditor(draft.rules, dirty),
    applyBar((apply) => api('POST', `/api/depts/${dept.id}/harness`, { goal: draft.goal, rules: draft.rules, note: '규칙과 목표 수정', apply })),
    past.length > 0 && h('h3', '이전 버전'),
    ...past.map((v) => h('div.version', h('b', `v${v.version}`), h('span', v.note), h('small', time(v.at)), h('button', {
      onclick: act(async () => { const r = await api('POST', `/api/depts/${dept.id}/rollback`, { version: v.version, apply: ui.apply }); ui.draft = null; toast(`v${v.version} 내용으로 하네스 v${r.version}을 만들었습니다.`); await loadDept(); }),
    }, '되돌리기'))),
  ];
}

const skillCache = new Map();
function skill() {
  const id = dept.id;
  const choices = { ...dept.harness.skills };
  const list = h('div');
  const fill = () => {
    const skills = skillCache.get(id);
    list.replaceChildren(skillPicker(skills, choices, () => { ui.draft = { choices }; }));
  };
  if (skillCache.has(id)) fill(); else list.textContent = '스킬을 찾는 중입니다.';
  if (!skillCache.has(id)) api('GET', `/api/skills?dept=${id}`).then((s) => { skillCache.set(id, s); if (!ui.draft) fill(); }, (e) => { list.textContent = e.message; });
  return [
    h('p.hint', '켜고 끈 결과는 이 탭의 세션에만 적용됩니다. 다른 탭과 원래 스킬 파일은 바뀌지 않습니다.'),
    applyBar((apply) => {
      const names = (skillCache.get(id) || []).filter((s) => (choices[s.key] ?? s.defaultOn) !== (dept.harness.skills[s.key] ?? s.defaultOn)).map((s) => `${s.name} ${(choices[s.key] ?? s.defaultOn) ? '켬' : '끔'}`);
      if (!names.length) throw new Error('바꾼 스킬이 없습니다.');
      return api('POST', `/api/depts/${id}/harness`, { skills: choices, note: `스킬: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` 외 ${names.length - 6}개` : ''}`, apply });
    }),
    list,
    h('button', { onclick: () => { skillCache.delete(id); ui.draft = null; drawPanel(); } }, '스킬 다시 찾기'),
  ];
}

function output() {
  const by = new Map();
  for (const p of dept.prompts) for (const f of p.files) by.set(f, nameOf(p.to));
  const rest = [...by.keys()].filter((f) => !dept.deliverables.includes(f)).reverse();
  return [
    h('p.mono.hint', dept.cwd),
    !by.size && !dept.deliverables.length && h('p.hint', '아직 만들어진 파일이 없습니다.'),
    dept.deliverables.length > 0 && h('h3', '마스터가 고른 산출물'), h('div.files', dept.deliverables.map(fileButton)),
    rest.length > 0 && h('h3', '바뀐 파일'), h('div.files', rest.map((f) => fileButton(f, by.get(f)))),
  ];
}

async function openFile(file) {
  const r = await api('GET', `/api/depts/${dept.id}/file?path=${encodeURIComponent(file)}`);
  modal(file, () => h('div.body', r.binary ? h('p', `미리 볼 수 없는 파일입니다 (${r.size.toLocaleString()}바이트).`) : [r.cut && h('p.hint', '앞부분만 보여 줍니다.'), h('pre.source', r.text)]), { wide: true });
}

function fileButton(file, who) {
  return h('button.file', { onclick: act(() => openFile(file)) }, h('span', file), typeof who === 'string' && h('small', who));
}

// ── 시작 ───────────────────────────────────

let pending = { state: false, dept: false };
let timer = null;
function schedule(kind) {
  pending[kind] = true;
  if (timer) return;
  timer = setTimeout(async () => {
    const jobs = pending;
    pending = { state: false, dept: false };
    try { if (jobs.state) await loadState(); if (jobs.dept || (jobs.state && ui.dept !== dept?.id)) await loadDept(); } catch (error) { if (!dropped) failed(error); }
    timer = null;
    if (pending.state || pending.dept) schedule(pending.state ? 'state' : 'dept');
  }, 200);
}

let dropped = false;
/** 끊긴 동안에는 화면이 옛 상태이므로 다시 이어질 때까지 알린다. */
function offline(on) {
  dropped = on;
  document.body.classList.toggle('offline', on);
  $('link').textContent = on ? '서버와 연결이 끊겨 화면이 멈춰 있습니다. 다시 연결하는 중입니다.' : '';
}
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented || !view || document.querySelector('dialog[open], .menu') || e.target.closest('input, textarea, select')) return;
  if (e.key === '/') { e.preventDefault(); view.input.focus(); }
  if (e.key === 'Escape' && ui.panel && !railOpen) showPanel(null);
});
function listen() {
  const events = new EventSource('/api/events');
  events.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'dept') { schedule('state'); if (message.id === ui.dept) schedule('dept'); } else schedule('state');
  };
  events.onopen = () => { if (dropped) { offline(false); toast('다시 연결했습니다.'); refresh().catch(() => {}); } };
  events.onerror = () => {
    offline(true);
    // 401 같은 답을 받으면 브라우저가 스스로 다시 잇지 않는다. 접속 토큰이 바뀌는 순간에 생긴다.
    if (events.readyState === EventSource.CLOSED) setTimeout(listen, 3000);
  };
}
listen();

refresh().catch(failed);
