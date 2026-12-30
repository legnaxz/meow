import { openArchive, openArchives } from './archive.js';
import { askCard } from './ask.js';
import { openChat } from './chat.js';
import { dataPanel } from './data.js';
import { deviceButtons, devicesChanged } from './devices.js';
import { act, api, confirmBox, DEPT_STATUS, h, icon, keepFocus, menu, modal, time, toast } from './dom.js';
import { exploded } from './draw.js';
import { fileTree } from './files.js';
import { folderField } from './folders.js';
import { gitPanel } from './git.js';
import { renderGraph } from './graph.js';
import { officeView } from './office.js';
import { board, reports } from './report.js';
import { mark } from './marks.js';
import { vercelPanel } from './vercel.js';
import { openCompany, openWizard, roleControls, ruleEditor, skillPicker } from './wizard.js';

const $ = (id) => document.getElementById(id);
const ui = { company: localStorage.getItem('meow-company'), dept: localStorage.getItem('meow-dept'), panel: null, selected: null, chat: null, draft: null, apply: 'next', role: null, roleWas: '', home: localStorage.getItem('meow-home') !== 'off', skillOf: '', files: localStorage.getItem('meow-files') !== 'off' };
let state = null;
let dept = null;
let home = null; // 사장실 화면
let view = null; // 현재 부서 화면의 고정 요소들
let knownTabs = null;
const typed = new Map(); // 작업마다 쓰다 만 지시. 작업을 오가도 남는다
const works = {}; // 부서마다 보고 있는 작업. 정하지 않으면 가장 최근에 지시한 작업이 열린다
let drawnState = '';

const PANELS = { session: '세션', harness: '하네스', skill: '스킬', data: '데이터', links: '연결' };
const THEMES = { auto: '흑백 (자동)', ink: '흑백 어둡게', paper: '흑백 밝게', catppuccin: 'Catppuccin', 'tokyo-night': 'Tokyo Night', gruvbox: 'Gruvbox', 'catppuccin-latte': 'Catppuccin Latte (밝게)' };
const APPLY = {
  next: ['다음 턴부터', '하던 일은 그대로 끝내고, 세션을 유지한 채 다음 프롬프트부터 새 하네스를 씁니다.'],
  now: ['지금 바로', '하던 일을 끊고, 같은 세션에서 새 하네스로 이어서 합니다.'],
  restart: ['세션 재시작', '모든 세션을 비우고 새로 엽니다. 하던 일은 새 세션에서 다시 시작합니다.'],
};

// ── 불러오기 ───────────────────────────────

async function loadState() {
  state = Object.assign(state || {}, await api('GET', '/api/state')); // 열어 둔 마법사도 새 소식을 보게 같은 객체를 쓴다
  if (!state.companies.some((c) => c.id === ui.company)) ui.company = state.companies[0]?.id || null;
  const company = current();
  if (!company?.depts.some((d) => d.id === ui.dept)) { ui.dept = (company?.depts.find((d) => !d.office) || company?.depts[0])?.id || null; ui.draft = null; }
  localStorage.setItem('meow-home', ui.home ? 'on' : 'off');
  localStorage.setItem('meow-company', ui.company || '');
  localStorage.setItem('meow-dept', ui.dept || '');
  const seen = JSON.stringify([state, ui.company, ui.dept, ui.home]);
  if (seen !== drawnState) { drawnState = seen; keepFocus(() => { drawRail(); drawTabs(); }); } // 바뀐 것이 없으면 열어 둔 테마 목록 등을 건드리지 않는다
  noticeNewTabs();
  devicesChanged();
  const asking = state.companies.flatMap((c) => c.depts).filter((d) => d.asking).length;
  document.title = asking ? `(${asking}) 답 필요 · Meow` : 'Meow';
}

/** 사장실에는 부서가 열려 있지 않다. */
async function loadHome() {
  const data = await api('GET', '/api/office');
  if (!ui.home) return;
  dept = null;
  view = null;
  if (!home) {
    home = officeView({ state, wizard, refresh, open: goToWork, newCompany: () => openCompany({ herdr: state.herdr.connected, done: pickCompany }) });
    $('main').className = '';
    $('main').replaceChildren(home.root);
  }
  keepFocus(() => home.update(data));
}

async function loadDept() {
  if (ui.home) { await loadHome(); return; }
  const id = ui.dept;
  const work = works[id];
  let next = id ? await api('GET', `/api/depts/${id}${work ? `?work=${work}` : ''}`).catch(() => null) : null;
  if (id && work && !next) next = await api('GET', `/api/depts/${id}`).catch(() => null); // 다른 화면에서 지운 작업
  if (id !== ui.dept || work !== works[id]) return;
  dept = next;
  if (dept) works[id] = dept.work;
  if (!dept) ui.chat?.close();
  keepFocus(drawMain);
  ui.chat?.update(dept);
}

const refresh = async () => { await loadState(); await loadDept(); };
const current = () => state.companies.find((c) => c.id === ui.company);

const failed = (error) => toast(error.message, { error: true });
const pickHome = () => leave(() => { ui.home = true; reset(); refresh().catch(failed); });
const goToWork = (w) => { ui.home = false; ui.company = w.company; ui.dept = w.dept; works[w.dept] = w.work; reset(); refresh().catch(failed); };
const pickCompany = (id) => leave(() => { ui.home = false; ui.company = id; ui.dept = null; reset(); refresh().catch(failed); });
const pickDept = (id) => leave(() => { ui.home = false; ui.dept = id; reset(); refresh().catch(failed); });
const pickWork = (id) => leave(() => { works[dept.id] = id; reset(); loadDept().catch(failed); });
/** 고치다 만 하네스, 스킬, 팀원 설정이 있으면 버려도 되는지 먼저 묻는다. */
function leave(go) {
  if (!ui.draft && !(ui.role && JSON.stringify(ui.role) !== ui.roleWas)) { go(); return; }
  confirmBox('저장하지 않은 변경', '고친 내용을 아직 적용하지 않았습니다. 지금 나가면 사라집니다.', '버리고 나가기', () => { ui.draft = null; ui.role = null; go(); });
}
function reset() { ui.chat?.close(); ui.selected = null; ui.draft = null; ui.role = null; ui.skillOf = ''; view = null; home = null; }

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

const teams = (c) => c.depts.filter((d) => !d.office);
function drawRail() {
  const rail = $('rail');
  if (!rail.children.length) rail.append(h('div.brand', 'Meow'), h('button.to-office', { 'data-k': 'office', onclick: pickHome }), h('nav'), h('button.rail-more', { 'aria-expanded': 'false', onclick: () => toggleRail(!railOpen) }, '메뉴'), h('div.rail-rest'));
  const waiting = state.companies.flatMap((c) => c.depts).filter((d) => d.asking).length;
  const on = (c) => !ui.home && c.id === ui.company;
  const door = rail.querySelector('.to-office');
  door.classList.toggle('on', ui.home);
  door.setAttribute('aria-current', ui.home ? 'page' : 'false');
  door.replaceChildren(h('b', '사장실'), waiting ? h('strong', '답 필요') : '');
  rail.querySelector('nav').replaceChildren(...state.companies.map((c) => h(`div.company${on(c) ? '.on' : ''}`, { oncontextmenu: (e) => companyMenu(e, c) }, h('button.pickco', { 'data-k': `co-${c.id}`, 'aria-current': on(c) ? 'true' : null, onclick: () => pickCompany(c.id) },
    h('b', c.name), h('small', teams(c).length ? `부서 ${teams(c).length}` : '부서 없음', c.depts.some((d) => d.status === 'running') && ' · 진행 중', c.depts.some((d) => d.asking) && h('strong', ' · 답 필요'))), h('button.more', { 'data-k': `more-${c.id}`, 'aria-label': `${c.name} 메뉴`, 'aria-haspopup': 'menu', onclick: (e) => companyMenu(e, c) }, icon('more')))));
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

const goTo = (company, id) => { ui.home = false; ui.company = company; ui.dept = id || null; reset(); refresh().catch(failed); };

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
    !c.linked && !teams(c).length && ['목록에서 지우기', () => removeCompany(c)],
  ]);
}

/** 부서가 없는 회사만 지울 수 있다. 폴더는 그대로 남으므로, 바로 시킨 일의 기록이 없으면 묻지 않는다. */
const removeCompany = (c) => (c.depts.length ? confirmBox('회사 지우기', `"${c.name}"에서 바로 시킨 일 ${c.depts[0].works}건의 기록도 지웁니다. 되돌릴 수 없습니다. 폴더의 파일은 그대로 남습니다.`, '지우기', () => dropCompany(c)) : dropCompany(c));
const dropCompany = act(async (c) => { await api('DELETE', `/api/companies/${c.id}`); await refresh(); toast(`"${c.name}"을 목록에서 지웠습니다. 폴더의 파일은 그대로 있습니다.`); });

function drawTabs() {
  const company = current();
  if (ui.home) { $('tabs').replaceChildren(h('b.where', '사장실')); return; }
  if (!company) { $('tabs').replaceChildren(); return; }
  $('tabs').replaceChildren(
    h('nav',
      [...company.depts].sort((a, b) => b.office - a.office).map((d) => h(`button.tab.${d.asking ? 'waiting' : d.status}${d.id === ui.dept ? '.on' : ''}`, { 'data-k': `tab-${d.id}`, 'aria-current': d.id === ui.dept ? 'page' : null, onclick: () => pickDept(d.id) }, h('b', d.name), h('small.state', d.asking ? '답 필요' : DEPT_STATUS[d.status]))),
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
      h('p', company ? '부서 하나가 목표 하나를 맡습니다. PL/PM이 프로젝트를 이끌고 사장에게 보고합니다.' : '회사 하나가 작업 폴더 하나를 맡습니다. herdr가 켜져 있으면 스페이스가 여기에 나타납니다.'),
      h('button.primary', { onclick: () => (company ? wizard(company) : openCompany({ herdr: state.herdr.connected, done: pickCompany })) }, company ? '새 부서' : '새 회사'),
      company && !company.linked && h('button', { onclick: () => removeCompany(company) }, '이 회사 지우기')));
    return;
  }
  if (view?.id !== dept.id || view.work !== dept.work) buildView(main);
  drawHead();
  drawWorks();
  drawFiles();
  view.stage.classList.toggle('solo', Boolean(dept.solo));
  if (!dept.solo) { drawBoard(); drawGraph(); }
  drawPanel();
}

function buildView(main) {
  const slot = `${dept.id}/${dept.work}`;
  const input = h('textarea', { rows: 1, value: typed.get(slot) || '', 'aria-label': '지시', oninput: () => typed.set(slot, input.value) });
  const clear = () => { input.value = ''; typed.delete(slot); };
  const send = act(async () => {
    if (!input.value.trim()) return;
    await api('POST', `/api/depts/${dept.id}/command`, { work: dept.work, text: input.value });
    clear();
  });
  const rule = act(async () => {
    if (!input.value.trim()) return;
    const r = await api('POST', `/api/depts/${dept.id}/harness`, { addRule: input.value, note: `규칙 추가: ${input.value.trim().slice(0, 200)}`, apply: 'next' });
    clear();
    toast(`하네스 v${r.version}: 이 탭의 모든 세션이 다음 턴부터 따릅니다.`);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  const sendButton = h('button.primary', { onclick: send }, '지시 보내기');
  view = { id: dept.id, work: dept.work, input, head: h('div.head'), works: h('nav.works', { 'aria-label': '작업' }), say: h('div.talk'), board: h('section.board', { 'aria-label': '작업 현황' }), graph: h('div.map'), panelHead: h('header.phead'), panel: h('div.pbody'), strip: h('nav.strip', { 'aria-label': '부서 패널' }), files: h('div.side') };
  view.side = h('section.panel', { 'aria-label': '부서 패널 내용' }, view.panelHead, view.panel);
  view.stage = h('section.stage', view.head, view.works, h('div.work', view.say, h('div.plan', { tabIndex: 0, role: 'region', 'aria-label': '작업 현황과 조직도' }, view.board, h('section.org', h('header', h('h2', '조직도'), h('small', '세션을 누르면 바로 지시할 수 있습니다')), view.graph)),
      h('div.composer', input, h('kbd', { title: '/ 키를 누르면 여기로 옵니다', 'aria-hidden': 'true' }, '/'), h('div', h('button.rule-all', { onclick: rule, 'aria-label': '이 탭 전체 규칙으로' }, h('span', '이 탭 전체 '), '규칙으로'), sendButton))));
  main.replaceChildren(view.files, view.stage, view.side, view.strip);
}

const leadOf = () => dept.roles.find((r) => r.id === dept.lead);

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
  const asking = dept.ask && !dept.paused;
  view.head.replaceChildren(
    h('div.title', h('h1', dept.name), h(`span.chip.${asking ? 'waiting' : dept.status}`, asking ? '답 필요' : DEPT_STATUS[dept.status])),
    h('div.tools',
      dept.status === 'running' && h('button', { onclick: act(() => api('POST', `/api/depts/${dept.id}/pause`, { work: dept.work })) }, '멈추기'),
      dept.paused && h('button.primary', { onclick: act(() => api('POST', `/api/depts/${dept.id}/resume`, { work: dept.work })) }, '계속하기'),
      dept.solo && h('button', { onclick: () => openSession({ node: dept.lead }) }, '과정 보기'),
      h('button.icon', { 'aria-label': '부서 메뉴', 'aria-haspopup': 'menu', onclick: (e) => menu(e, [!dept.office && dept.status !== 'running' && ['진행 방식 바꾸기', changeMode], dept.works.length > 1 && dept.status !== 'running' && ['이 작업 지우기', removeWork], [dept.office ? '바로 시킨 일 모두 지우기' : '부서 지우기', removeDept]]) }, icon('more'))),
    h('p.goal', { title: dept.goal || dept.cwd }, dept.office ? `${current().name}의 폴더에서 혼자 합니다` : dept.goal),
    h('p.facts', dept.solo ? `${leadOf().name} 혼자` : `일감 ${tasks.filter((t) => t.status === 'done').length}/${tasks.length} 완료`, usage()));
  view.input.placeholder = `${leadOf().name}에게 지시하거나 물어보기`;
  view.head.parentElement.classList.toggle('asking', Boolean(asking));
  drawSay(asking);
}

/** 이 작업에 쓴 토큰. 캐시에서 다시 읽은 것은 값이 훨씬 싸서 따로 알려 준다. */
function usage() {
  const { input, cached, output } = dept.usage;
  if (!input && !output) return '';
  const n = (x) => (x < 10000 ? x.toLocaleString() : `${(x / 10000).toFixed(x < 1000000 ? 1 : 0)}만`);
  const missing = dept.roles.some((r) => r.engine === 'agy' && r.turns);
  return h('span', { title: `보낸 글 ${n(input)}, 받은 글 ${n(output)}, 캐시에서 다시 읽음 ${n(cached)}. 중간에 끊은 턴${missing ? '과 Antigravity' : ''}의 사용량은 들어 있지 않습니다.` }, `토큰 ${n(input + output)}`);
}

/** 이 부서의 작업들. 작업마다 대화와 보고가 따로다. */
function drawWorks() {
  view.works.replaceChildren(
    h('button.job-new', { 'data-k': 'work-new', onclick: newWork }, '새 작업'),
    ...dept.works.slice().reverse().map((w) => h(`button.job-tab.${w.asking ? 'waiting' : w.status}${w.id === dept.work ? '.on' : ''}`, { 'data-k': `work-${w.id}`, title: w.title, 'aria-current': w.id === dept.work ? 'true' : null, onclick: () => { if (w.id !== dept.work) pickWork(w.id); } },
      h('b', w.title), h('small.state', w.asking ? '답 필요' : DEPT_STATUS[w.status]))));
}

/** 이 작업을 누가 맡을지. 빈 값은 PL/PM이 팀에 나눠 맡기는 지휘 방식이다. */
function modePicker(value = '') {
  const lead = dept.roles.find((r) => r.kind === 'master');
  const select = h('select', { onchange: () => note() },
    dept.office ? state.engines.filter((e) => e.ok || e.id === leadOf().engine).map((e) => h('option', { value: e.id, selected: e.id === leadOf().engine }, e.label))
      : [h('option', { value: '' }, `지휘: ${lead.name}이 팀에 나눠 맡김`), ...dept.roles.filter((r) => r.enabled && r.kind !== 'master').map((r) => h('option', { value: r.id, selected: r.id === value }, `혼자: ${r.name}`))]);
  const hint = h('p.hint');
  const note = () => { hint.textContent = dept.office ? '새 대화로 시작하고, 진행 중인 다른 일은 계속됩니다.' : select.value ? '한 명이 처음부터 끝까지 하고 바로 답합니다. 짧은 질문이나 글 한 편처럼 이어지는 일에 맞고, 토큰을 덜 씁니다.' : '계획을 세워 여러 팀원에게 맡기고 결과를 확인합니다. 해 보며 정해야 하는 큰 일에 맞습니다.'; };
  note();
  return { select, node: h('div', h('label', dept.office ? '맡을 AI' : '진행 방식', select), hint) };
}

function newWork() {
  const { id, office } = dept;
  const company = ui.company;
  const mode = modePicker();
  modal('새 작업', (close) => {
    const text = h('textarea', { rows: 5, required: true, maxLength: 50000, 'aria-label': '할 일', placeholder: '할 일을 적어 주세요. 첫 줄이 작업의 이름이 됩니다.' });
    return h('form.body', { onsubmit: (e) => { e.preventDefault(); act(async () => {
      const made = office ? (await api('POST', `/api/companies/${company}/ask`, { text: text.value, engine: mode.select.value })).work
        : (await api('POST', `/api/depts/${id}/works`, { text: text.value, solo: mode.select.value || null })).id;
      close();
      if (ui.dept === id && !ui.home) pickWork(made);
    })(); } }, h('label', '할 일', text), mode.node, h('div.actions', h('button.primary', '시작하기')));
  });
}

function changeMode() {
  const { id, work, solo } = dept;
  const mode = modePicker(solo || '');
  modal('진행 방식 바꾸기', (close) => h('form.body', { onsubmit: (e) => { e.preventDefault(); act(async () => {
    if ((mode.select.value || null) !== solo) await api('POST', `/api/depts/${id}/works/${work}/mode`, { solo: mode.select.value || null });
    close();
    if (ui.dept === id) { view = null; await loadDept(); }
  })(); } }, mode.node, h('p.hint', '다음 지시부터 바뀝니다. 새로 맡는 쪽은 지금까지의 진행을 요약해 받고 새 대화로 시작합니다.'), h('div.actions', h('button.primary', '바꾸기'))));
}

const removeWork = () => confirmBox('작업 지우기', `"${dept.title}"의 지시, 보고, 대화 기록을 목록에서 지웁니다. 되돌릴 수 없습니다. 작업 폴더의 파일은 그대로 남습니다.`, '지우기', async () => { const { id, work } = dept; await api('DELETE', `/api/depts/${id}/works/${work}`); delete works[id]; reset(); await refresh(); });

const removeDept = () => confirmBox(dept.office ? '기록 지우기' : '부서 지우기', `"${dept.name}"의 대화 기록과 하네스를 지웁니다. 되돌릴 수 없습니다. 작업 폴더의 파일과 herdr 탭은 그대로 남습니다. 기록을 남겨 두려면 회사 메뉴의 보관하기를 쓰세요.`, '지우기', async () => { await api('DELETE', `/api/depts/${dept.id}`); ui.dept = null; reset(); await refresh(); });

/** 사장에게 묻는 질문과 보고. 질문이 있으면 맨 위에 온다. */
const openReports = new Set();
function drawSay(asking) {
  const lead = leadOf();
  const talk = dept.prompts.filter((p) => ['order', 'review'].includes(p.kind));
  const last = talk.filter((p) => p.result).at(-1);
  const key = JSON.stringify([dept.paused && dept.pauseReason, dept.ask, Boolean(asking), dept.status === 'waiting', lead.name, dept.solo && lead.activity, talk.map((p) => [p.id, p.status, p.result])]);
  if (view.say.dataset.key === key) return; // 답을 쓰는 중에 새 소식이 와도 지워지지 않게
  view.say.dataset.key = key;
  const { id, work } = dept;
  const command = (text) => api('POST', `/api/depts/${id}/command`, { work, text });
  view.say.replaceChildren(...[
    dept.paused && h('div.say.stop', h('b', '멈춤'), h('p', dept.pauseReason)),
    asking && askCard({
      ask: dept.ask, lead: lead.name, send: command,
      retell: () => command('방금 나에게 물어본 것만 questions에 다시 정리해라. 내가 보고를 읽지 않았다고 생각하고 쉬운 말로 쓰고, 고를 수 있는 답을 함께 적어라. 새 작업은 시키지 마라.'),
    }),
    ...reports(dept, { lead, open: openReports, fileButton }),
  ].filter(Boolean));
  if (view.lastReport !== last?.id) { view.lastReport = last?.id; view.say.scrollTop = 0; }
}

function drawBoard() {
  const key = JSON.stringify([dept.project, dept.deliverables, dept.status, dept.paused, leadOf().name]);
  if (view.board.dataset.key === key) return;
  view.board.dataset.key = key;
  view.board.replaceChildren(...board(dept, {
    lead: leadOf(), fileButton,
    onRequest: () => api('POST', `/api/depts/${dept.id}/command`, { work: dept.work, text: '지금까지의 진행을 살펴 작업 현황을 정리해 보고해라. 새 작업은 시키지 마라.' }),
  }).flat(Infinity).filter(Boolean));
}

function drawGraph() {
  // 새로 그리는 동안 높이가 줄어 보던 자리가 튀지 않게 한다.
  view.graph.style.minHeight = `${view.graph.offsetHeight}px`;
  view.graph.replaceChildren(renderGraph(dept, { selected: ui.selected, onSelect: openSession, onHarness: () => showPanel('harness') }));
  requestAnimationFrame(() => requestAnimationFrame(() => { if (view) view.graph.style.minHeight = ''; }));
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
  ui.skillOf = '';
  if (id === 'skill') skillCache.delete(dept.id); // 열 때마다 새로 찾는다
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
  const next = [{ session, harness, skill, data: () => dataPanel(dept, state), links: linksPanel }[ui.panel]()].flat().filter(Boolean);
  if (next.length !== view.panel.children.length || next.some((n, i) => n !== view.panel.children[i])) view.panel.replaceChildren(...next); // 같은 칸을 떼었다 붙이면 쓰던 자리를 잃는다
  view.panel.scrollTop = top;
}

/** 저장소와 올릴 곳을 한 칸에서 정한다. */
let links = null;
function linksPanel() {
  const [git, vercel] = [gitPanel(dept), vercelPanel(dept)];
  if (links?.git !== git) links = { git, root: h('div', h('section.linkup', h('h3', 'GitHub'), git), h('section.linkup', h('h3', 'Vercel'), vercel)) };
  return links.root;
}

const engineOf = (r) => state.engines.find((e) => e.id === r.engine) || state.engines[0];

function session() {
  const picked = ui.selected?.node;
  const more = picked ? [] : dept.openSessions.map((s) => h('div.entry', h('b', s.name || `${s.agent} 터미널 세션`), h('p.mono.hint', s.cwd),
    s.problem ? h('p.hint', s.problem) : [h('p.hint', '가져오면 같은 대화를 여기서 이어 가고, 터미널에 떠 있는 쪽은 꺼집니다.'), h('div.actions', h('button', { onclick: act(async () => {
      await api('POST', `/api/depts/${dept.id}/roles`, { work: dept.work, paneId: s.paneId, name: s.name || `${s.cwd.split('/').pop()} 세션`.slice(0, 40), brief: '이 터미널에서 하던 일을 이어서 맡는다.', perm: 'edit' });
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
        row('하네스', r.harnessSeen ? `v${r.harnessSeen}${r.harnessSeen !== dept.harness.version ? ` (다음 턴에 v${dept.harness.version})` : ''}` : `다음 턴에 v${dept.harness.version}`), row('턴', String(r.turns || 0)), row('쓸 스킬', h('button.link', { onclick: () => { showPanel('skill'); ui.skillOf = r.id; drawMain(); } }, r.skills ? `고른 ${r.skills.length}개만` : '부서에서 켠 것 모두')),
        loaded && row('불러온 스킬', h('details', h('summary', `${r.loadedSkills.length}개`), r.loadedSkills.join(', ')))),
      h('div.actions',
        r.sessionId && h('button', { onclick: act(async () => { await navigator.clipboard.writeText({ claude: 'claude --resume', codex: 'codex resume', agy: 'agy --conversation' }[r.engine] + ` ${r.sessionId}`); toast('터미널에서 이어 볼 명령을 복사했습니다.'); }) }, '이어 보기 명령 복사'),
        h('button', { onclick: act(async () => { await api('POST', `/api/depts/${dept.id}/roles/${r.id}/restart`, { work: dept.work }); toast(`${r.name}은(는) 새 세션으로 시작합니다.`); }) }, '세션 재시작'),
        h('button', { onclick: edit }, '고치기')));
  }), ...more, !picked && addRoles()];
}

/** 이미 만든 부서에 아직 없는 기본 팀원을 더한다. */
function addRoles() {
  if (dept.office) return false;
  const missing = state.presets.roles.filter((p) => !p.required && !dept.roles.some((r) => r.kind === p.kind));
  return missing.length > 0 && h('div.entry', h('b', '팀원 추가'), h('p.hint', 'PL/PM의 다음 턴부터 일을 맡길 수 있습니다.'), h('div.actions', missing.map((p) => h('button', {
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
      ...(dept.office ? [] : [['목표', '부서에 하나', 'hatched']]),
      ['규칙', `${on}개 적용 중`],
      ['스킬', skills.length ? `켬 ${skills.filter(Boolean).length} · 끔 ${skills.filter((v) => !v).length}` : '기본 선택'],
      ['역할', `팀원 ${dept.roles.filter((r) => r.enabled).length}명`],
      ['프롬프트', `이 작업에서 ${dept.prompts.filter((p) => p.kind === (dept.solo ? 'order' : 'task')).length}건`, 'slot'],
    ]), h('figcaption', `하네스 v${dept.harness.version} 분해도. 아래층부터 순서대로 모든 세션에 들어갑니다.`)),
    !dept.office && h('label', '목표', h('textarea', { rows: 4, value: draft.goal, oninput: (e) => { draft.goal = e.target.value; dirty(); } })),
    h('h3', '규칙'), ruleEditor(draft.rules, dirty),
    applyBar((apply) => api('POST', `/api/depts/${dept.id}/harness`, { goal: dept.office ? undefined : draft.goal, rules: draft.rules, note: dept.office ? '규칙 수정' : '규칙과 목표 수정', apply })),
    past.length > 0 && h('h3', '이전 버전'),
    ...past.map((v) => h('div.version', h('b', `v${v.version}`), h('span', v.note), h('small', time(v.at)), h('button', {
      onclick: act(async () => { const r = await api('POST', `/api/depts/${dept.id}/rollback`, { version: v.version, apply: ui.apply }); ui.draft = null; toast(`v${v.version} 내용으로 하네스 v${r.version}을 만들었습니다.`); await loadDept(); }),
    }, '되돌리기'))),
  ];
}

const skillCache = new Map();
function skill() {
  const id = dept.id;
  const whose = h('select', { 'data-k': 'skill-of', onchange: (e) => { const to = e.target.value; e.target.value = ui.skillOf; leave(() => { ui.skillOf = to; drawMain(); }); } },
    h('option', { value: '', selected: !ui.skillOf }, dept.office ? '모두' : '부서 전체'), dept.roles.filter((r) => r.enabled).map((r) => h('option', { value: r.id, selected: r.id === ui.skillOf }, r.name)));
  return [h('label', '누구의 스킬', whose), ...(ui.skillOf ? roleSkill(dept.roles.find((r) => r.id === ui.skillOf)) : deptSkill())];
}

/** 끈 스킬이 정말 막히는지는 CLI마다 다르다. */
const SKILL_LIMIT = {
  claude: 'Claude Code에서는 고르지 않은 스킬이 세션에서 빠집니다. 플러그인 스킬은 이름은 보이지만 쓸 수 없습니다.',
  codex: 'Codex에서는 고르지 않은 스킬이 꺼집니다. 명령으로 파일을 직접 읽는 것까지 막지는 못합니다.',
  agy: 'Antigravity에는 스킬을 끄는 기능이 없어 폴더 읽기를 막고 쓰지 말라고 지시합니다. 명령을 실행하는 팀원은 막지 못할 수 있습니다.',
};

/** 팀원 한 명이 쓸 스킬. 부서에서 켠 것 안에서만 고른다. */
function roleSkill(role) {
  const id = dept.id;
  const list = h('div');
  let only = role.skills && new Set(role.skills);
  const save = h('button.primary', { onclick: act(async () => {
    await api('POST', `/api/depts/${id}/roles/${role.id}`, { skills: only && [...only] });
    ui.draft = null;
    toast(`${role.name}의 스킬을 바꿨습니다. 다음 턴부터 적용됩니다.`);
    await loadDept();
  }) }, '저장');
  const fill = () => {
    const allowed = skillCache.get(id).filter((s) => dept.harness.skills[s.key] ?? s.defaultOn);
    const mine = (s) => (s.used || {})[role.id] || 0;
    const change = (next) => { only = next; ui.draft = { skills: true }; draw(); };
    const draw = () => {
      const choices = Object.fromEntries(allowed.map((s) => [s.key, only ? only.has(s.key) : true]));
      const used = allowed.filter(mine);
      list.replaceChildren(
        h('label.check', h('input', { type: 'radio', name: 'whose', checked: !only, onchange: () => change(null) }), '부서에서 켠 스킬 모두'),
        h('label.check', h('input', { type: 'radio', name: 'whose', checked: Boolean(only), onchange: () => change(new Set(used.map((s) => s.key))) }), '고른 것만'),
        h('p.hint', only ? SKILL_LIMIT[role.engine] : `필요한 것만 남기면 스킬 설명이 줄어 알맞은 스킬을 고르기 쉬워집니다. ${used.length ? `고른 것만을 누르면 지금까지 쓴 ${used.length}개부터 골라집니다.` : '아직 이 팀원이 쓴 스킬은 없습니다.'}`),
        only ? skillPicker(allowed.map((s) => ({ ...s, note: mine(s) ? `${mine(s)}번 씀` : '' })), choices, () => { only = new Set(allowed.filter((s) => choices[s.key] ?? s.defaultOn).map((s) => s.key)); ui.draft = { skills: true }; }) : '');
    };
    draw();
  };
  loadSkills(id, list, fill);
  return [h('p.hint', '부서에서 끈 스킬은 여기에 나오지 않습니다. 이미 대화에 들어간 내용까지 빼려면 세션을 재시작하세요.'), list, h('div.actions', save)];
}

function loadSkills(id, list, fill) {
  if (skillCache.has(id)) { fill(); return; }
  list.textContent = '스킬을 찾는 중입니다.';
  api('GET', `/api/skills?dept=${id}`).then((s) => { skillCache.set(id, s); if (!ui.draft) fill(); }, (e) => { list.textContent = e.message; });
}

function deptSkill() {
  const id = dept.id;
  const choices = { ...dept.harness.skills };
  const list = h('div');
  const fill = () => {
    const skills = skillCache.get(id);
    list.replaceChildren(skillPicker(skills, choices, () => { ui.draft = { choices }; }));
  };
  loadSkills(id, list, fill);
  return [
    h('p.hint', '팀원 한 명에게만 줄이려면 위에서 팀원을 고르세요. 켜고 끈 결과는 이 탭의 세션에만 적용됩니다. 다른 탭과 원래 스킬 파일은 바뀌지 않습니다.'),
    applyBar((apply) => {
      const names = (skillCache.get(id) || []).filter((s) => (choices[s.key] ?? s.defaultOn) !== (dept.harness.skills[s.key] ?? s.defaultOn)).map((s) => `${s.name} ${(choices[s.key] ?? s.defaultOn) ? '켬' : '끔'}`);
      if (!names.length) throw new Error('바꾼 스킬이 없습니다.');
      return api('POST', `/api/depts/${id}/harness`, { skills: choices, note: `스킬: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` 외 ${names.length - 6}개` : ''}`, apply });
    }),
    list,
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
    try { if (jobs.state) await loadState(); if (jobs.dept || (jobs.state && (ui.home || ui.dept !== dept?.id))) await loadDept(); } catch (error) { if (!dropped) failed(error); }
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
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented || !(view || home) || document.querySelector('dialog[open], .menu') || e.target.closest('input, textarea, select')) return;
  if (e.key === '/') { e.preventDefault(); (view || home).input.focus(); }
  if (e.key === 'Escape' && view && ui.panel && !railOpen) showPanel(null);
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
// 터미널에서 CLI를 설치하거나 로그인하고 돌아오면 다시 찾는다. 바뀐 것이 있을 때만 화면이 바뀐다.
addEventListener('focus', () => { api('POST', '/api/engines').catch(() => {}); });

refresh().catch(failed);
