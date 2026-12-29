import { accountsView } from './accounts.js';
import { act, api, h, icon, modal, toast } from './dom.js';

let panel = null;

/** 부서의 GitHub 저장소와 커밋 그래프. 그래프는 켰을 때만 읽는다. */
export function gitPanel(dept) {
  if (panel?.id !== dept.id) { panel = build(dept.id); panel.begin(dept); }
  if (!panel.root.isConnected) panel.accounts.load();
  const stamp = JSON.stringify([dept.git, dept.cwd]);
  const work = dept.prompts.filter((p) => p.endedAt).length; // 팀이 일을 끝내면 커밋이 생겼을 수 있다
  if (panel.stamp !== stamp || panel.work !== work) { Object.assign(panel, { stamp, work, dept }); panel.load(); }
  return panel.root;
}

function build(id) {
  let account;
  const accounts = accountsView(() => '', (info) => { if (info && info.github.account !== account) { account = info.github.account; me.names(); } });
  const names = h('datalist', { id: 'repos' });
  const repo = h('input', { placeholder: '소유자/이름 또는 GitHub 주소', spellcheck: false, autocomplete: 'off', 'aria-label': 'GitHub 저장소' });
  repo.setAttribute('list', 'repos');
  const hint = h('div');
  const graph = h('div.commits');
  const on = h('input', { type: 'checkbox', onchange: act(() => api('POST', `/api/depts/${id}/git`, { graph: on.checked })) });
  const save = async (value) => { await api('POST', `/api/depts/${id}/git`, { repo: value }); toast(value ? '이 부서의 저장소를 정했습니다.' : '저장소 설정을 지웠습니다.'); };
  const me = {
    id, accounts,
    root: h('div.connect', accounts.row('github'),
      h('form', { onsubmit: (e) => { e.preventDefault(); act(() => save(repo.value))(); } }, h('label', 'GitHub 저장소', h('span.pick', repo, h('button', '저장'))), names),
      hint, h('label.check.toggle', on, '커밋 그래프 보기'), graph),
    begin(dept) { repo.value = dept.git?.repo || ''; },
    names() { api('GET', '/api/repos').then((r) => names.replaceChildren(...r.map((value) => h('option', { value }))), () => {}); },
    async load() {
      const mine = (me.run = (me.run || 0) + 1);
      on.checked = Boolean(me.dept.git?.graph);
      if (document.activeElement !== repo) repo.value = me.dept.git?.repo || '';
      if (!on.checked) graph.replaceChildren();
      try {
        const info = await api('GET', `/api/depts/${id}/git`);
        if (mine !== me.run) return;
        const found = info.remotes[0];
        const linked = info.repo && info.remotes.some((r) => r.toLowerCase() === info.repo.toLowerCase());
        hint.replaceChildren(h('p.hint', !info.local ? '작업 폴더가 git 저장소가 아닙니다.' : linked ? `작업 폴더가 이 저장소에 연결되어 있습니다.` : found ? `작업 폴더는 ${found}에 연결되어 있습니다.` : '작업 폴더의 git 저장소는 GitHub에 연결되어 있지 않습니다.', ' '),
          found && !linked ? h('button', { onclick: act(async () => { repo.value = found; await save(found); }) }, `${found} 쓰기`) : '');
        if (!on.checked) return;
        if (!graph.children.length) graph.replaceChildren(h('p.hint', '커밋을 읽는 중입니다.'));
        const view = await api('GET', `/api/depts/${id}/commits`);
        if (mine === me.run) draw(view);
      } catch (error) { if (mine === me.run) graph.replaceChildren(h('p.problem', error.message)); }
    },
  };
  function draw(view) {
    if (view.from === 'none') { graph.replaceChildren(h('p.hint', '저장소를 정하면 커밋 그래프가 나옵니다.')); return; }
    const fresh = act(async () => { if (view.from === 'local') await api('POST', `/api/depts/${id}/fetch`); await me.load(); });
    graph.replaceChildren(
      h('div.line', h('small', [view.from === 'local' ? '작업 폴더' : 'GitHub', view.branch, view.changed ? `커밋 안 한 파일 ${view.changed}개` : ''].filter(Boolean).join(' · ')),
        h('span', h('button.icon', { onclick: fresh, 'aria-label': '새 커밋 받기', title: '새 커밋 받기' }, icon('refresh')), h('button', { onclick: () => modal(`커밋 그래프${view.repo ? ` · ${view.repo}` : ''}`, () => h('div.body.connect', rows(view)), { wide: true }) }, '크게 보기'))),
      rows(view));
  }
  return me;
}

function rows(view) {
  if (!view.commits.length) return h('p.hint', '아직 커밋이 없습니다.');
  const { lines, width } = lanes(view.commits);
  return h('div', h('ol.graphlog', view.commits.map((c, i) => h('li', { title: `${c.id.slice(0, 10)} · ${c.author} · ${new Date(c.at).toLocaleString('ko-KR')}` }, svg(lines[i], width),
    h('div', h('p', c.refs.map((r) => h(`span.ref${r.head ? '.head' : ''}${r.tag ? '.tag' : ''}`, r.name)), h('span', c.title)), h('small', `${c.author} · ${when(c.at)} · `, h('span.mono', c.id.slice(0, 7))))))),
  view.more && h('p.hint', '브랜치가 많아 8개만 보여 줍니다.'), view.cut && h('p.hint', `최근 커밋 ${view.commits.length}개만 보여 줍니다.`));
}

const when = (at) => new Date(at).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' }) + (new Date(at).getFullYear() === new Date().getFullYear() ? '' : ` ${new Date(at).getFullYear()}`);

/** 커밋마다 세로줄 자리를 정한다. 자식이 부모보다 앞에 있는 순서여야 한다. */
export function lanes(commits) {
  let open = []; // 자리마다 다음에 나올 커밋
  let width = 1;
  const lines = commits.map((c) => {
    const before = open.slice();
    let at = before.indexOf(c.id);
    const fresh = at < 0;
    if (fresh) { at = before.findIndex((x) => !x); if (at < 0) at = before.length; }
    const after = before.map((x) => (x === c.id ? null : x));
    const down = [];
    c.parents.forEach((p, i) => {
      let k = i === 0 ? at : after.indexOf(p); // 첫 부모는 같은 줄로 곧게 내려간다
      if (i === 0) after[at] = p;
      if (k < 0) { k = after.findIndex((x, j) => !x && j !== at && !before[j]); if (k < 0) k = Math.max(after.length, at + 1); after[k] = p; }
      down.push(k);
    });
    for (let i = 0; i < after.length; i++) after[i] = after[i] || null;
    while (after.length && !after.at(-1)) after.pop();
    open = after;
    width = Math.max(width, before.length, after.length, at + 1);
    return { at, up: before.flatMap((x, j) => (x === c.id ? [j] : [])), pass: before.flatMap((x, j) => (x && x !== c.id ? [j] : [])), down, merge: c.parents.length > 1 };
  });
  return { lines, width };
}

const NS = 'http://www.w3.org/2000/svg';
function svg({ at, up, pass, down, merge }, width) {
  const gap = Math.min(14, 96 / width);
  const x = (lane) => gap * (lane + 0.5) + 2;
  const H = 46;
  const make = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const root = make('svg', { width: gap * width + 4, height: H, viewBox: `0 0 ${gap * width + 4} ${H}`, 'aria-hidden': 'true' });
  const line = (from, y1, to, y2, lane) => root.append(make('path', { d: from === to ? `M${x(from)} ${y1}V${y2}` : `M${x(from)} ${y1}C${x(from)} ${(y1 + y2) / 2} ${x(to)} ${(y1 + y2) / 2} ${x(to)} ${y2}`, class: `lane l${lane % 6}` }));
  for (const j of pass) line(j, 0, j, H, j);
  for (const j of up) line(j, 0, at, H / 2, j);
  for (const j of down) line(at, H / 2, j, H, j === at ? at : j);
  root.append(make('circle', { cx: x(at), cy: H / 2, r: Math.min(4.5, gap / 2.4), class: `spot l${at % 6}${merge ? ' merge' : ''}` }));
  return root;
}
