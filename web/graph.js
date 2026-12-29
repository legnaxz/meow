import { elapsed, h, STATUS, time } from './dom.js';
import { sheet } from './draw.js';
import { layered } from './layout.js';
import { engineName, mark } from './marks.js';

const LIVE = ['queued', 'running'];
const H = 52; // 노드 높이
const RANK = ['unused', 'cancelled', 'done', 'failed', 'queued', 'running']; // 뒤에 있을수록 위에 그린다

let watch; // 그래프는 자주 새로 그리므로, 앞 그래프의 크기 감시를 끊고 하나만 둔다

/**
 * 일이 흘러간 모양을 그린다. 사장에서 마스터로, 마스터에서 첫 팀원으로, 보고를 이어받은 팀원으로 내려간다.
 * 팀원마다 지금 맡은 일로 이어진 선만 남긴다. 지난 일은 최근 작업과 세션 창에 있다.
 */
export function renderGraph(dept, { selected, onSelect, onHarness }) {
  const root = h('div.graph', { role: 'group', 'aria-label': '프롬프트 연결도' });
  const lead = dept.roles.find((r) => r.kind === 'master');
  const all = dept.roles.filter((r) => r.enabled && r.kind !== 'master');
  const team = all.filter((r) => dept.prompts.some((p) => p.to === r.id));
  const rest = all.filter((r) => !team.includes(r));
  const edges = edgesOf(dept, lead, team).sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state));
  const open = (id) => onSelect({ node: id });
  const nodes = new Map([['boss', bossNode(dept, lead, open)], ['harness', harnessNode(dept, onHarness)],
    ...[lead, ...all].map((r) => [r.id, roleNode(r, dept, selected, open)])]);
  const kit = sheet();
  kit.root.setAttribute('class', 'lines');
  const idle = rest.length > 0 && h('p.idle-label', '아직 일을 맡지 않은 팀원');
  root.append(kit.root, ...nodes.values(), idle || '');

  // 가리킨 노드와 바로 이어진 것만 또렷하게 남긴다.
  const focus = (id) => {
    root.classList.toggle('focus', Boolean(id));
    const near = new Set([id]);
    for (const e of [...edges, { from: 'harness', to: lead.id }]) if (e.from === id || e.to === id) near.add(e.from).add(e.to);
    for (const [key, node] of nodes) node.classList.toggle('near', near.has(key));
    for (const line of kit.root.querySelectorAll('.edge')) line.classList.toggle('near', line.dataset.from === id || line.dataset.to === id);
  };
  for (const [id, node] of nodes) {
    node.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') focus(id); });
    node.addEventListener('pointerleave', () => focus(null));
  }

  const layout = () => {
    const width = Math.min(root.parentElement?.clientWidth || 0, 960);
    if (!width) return;
    const small = width < 520;
    const gap = small ? 10 : 16;
    const lane = small ? 36 : 48; // 줄 사이에 선이 지나는 높이
    const side = small ? 84 : Math.min(184, width * 0.25);
    const chief = Math.min(236, width - 2 * (side + (small ? 16 : 40)));
    const at = [{ id: 'boss', x: side / 2 }, { id: lead.id, x: width / 2 }, { id: 'harness', x: width - side / 2 }];
    const plan = layered({ nodes: team.map((r) => r.id), links: edges.filter((e) => e.from !== 'boss' || e.to !== lead.id), top: at, width, gap, least: small ? 104 : 96, most: 208 });
    const y = (row) => 1 + row * (H + lane);
    const put = (id, x, w, row) => {
      Object.assign(nodes.get(id).style, { left: `${x - w / 2}px`, top: `${row}px`, width: `${w}px`, height: `${H}px` });
      nodes.get(id).classList.toggle('tiny', w < 148);
    };
    put('boss', at[0].x, side, y(0));
    put(lead.id, at[1].x, chief, y(0));
    put('harness', at[2].x, side, y(0));
    plan.rows.forEach((row, i) => { if (i) for (const id of row) put(id, plan.x.get(id), plan.w, y(i)); });

    let height = y(plan.rows.length - 1) + H;
    if (idle) {
      idle.style.top = `${height + 20}px`;
      height += 48;
      const w = small ? 104 : Math.min(148, (width - 16 * 3) / 4);
      const per = Math.max(1, Math.floor((width + 12) / (w + 12)));
      rest.forEach((r, i) => {
        const row = Math.floor(i / per);
        const count = Math.min(per, rest.length - row * per);
        put(r.id, width / 2 + ((i % per) - (count - 1) / 2) * (w + 12), w, height + row * (H + 10));
      });
      height += Math.ceil(rest.length / per) * (H + 10) - 10;
    }
    root.style.width = `${width}px`;
    root.style.height = `${height + 2}px`;
    kit.root.setAttribute('viewBox', `0 0 ${width} ${height + 2}`);
    kit.clear();
    const draw = (from, to, state, d, kind = '') => kit.add('path', { d, class: `edge ${state} ${kind}`, 'data-from': from, 'data-to': to, 'marker-end': state === 'unused' ? null : kit.arrowFor(state) });
    const mid = y(0) + H / 2;
    draw('harness', lead.id, 'unused', `M${at[2].x - side / 2},${mid} H${at[1].x + chief / 2}`);
    for (const e of edges) {
      if (e.from === 'boss' && e.to === lead.id) { draw(e.from, e.to, e.state, `M${at[0].x + side / 2},${mid} H${at[1].x - chief / 2 - 2}`); continue; }
      const a = plan.rowOf.get(e.from);
      const b = plan.rowOf.get(e.to);
      const stops = plan.via.get(e);
      let x = plan.x.get(e.from);
      let d = `M${x},${y(a) + H}`;
      [...stops, e.to].forEach((id, n) => {
        const to = plan.x.get(id);
        const [y1, y2] = [y(a + n) + H, y(a + n + 1) - (id === e.to ? 2 : 0)];
        d += ` C${x},${y1 + lane * 0.6} ${to},${y2 - lane * 0.6} ${to},${y2}`;
        if (id !== e.to) d += ` V${y2 + H}`;
        x = to;
      });
      draw(e.from, e.to, e.state, d, e.kind);
    }
  };
  watch?.disconnect();
  const mine = watch = new ResizeObserver(layout);
  requestAnimationFrame(() => { if (mine === watch && root.parentElement) mine.observe(root.parentElement); });
  return root;
}

const pickLast = (list) => list.find((p) => p.status === 'running') || list.find((p) => p.status === 'queued') || list.at(-1);
const WORK = ['order', 'task', 'review'];
const lastOf = (dept, id) => pickLast(dept.prompts.filter((p) => p.to === id && WORK.includes(p.kind)));

/** 팀원마다 지금 맡은 일이 어디서 왔는지. 보고를 이어받았으면 그 팀원에게서, 아니면 시킨 사람에게서 온다. */
function edgesOf(dept, lead, team) {
  const orders = dept.prompts.filter((p) => p.kind === 'order' && !p.direct);
  const edges = [{ from: 'boss', to: lead.id, state: pickLast(orders)?.status || 'unused' }];
  for (const role of team) {
    const last = lastOf(dept, role.id);
    if (!last) continue;
    if (last.direct) { edges.push({ from: 'boss', to: role.id, state: last.status, kind: 'direct' }); continue; }
    // 넘겨준 팀원이 그 뒤에 새 일을 받았으면 지난 연결이다. 늘 먼저 받은 일에서 나중 일로만 이어져 선이 거꾸로 돌지 않는다.
    const at = (id) => dept.prompts.indexOf(lastOf(dept, id));
    const givers = new Set((last.after || []).map((id) => dept.prompts.find((p) => p.id === id)?.to).filter((id) => team.some((r) => r.id === id) && at(id) < at(role.id)));
    if (!givers.size) edges.push({ from: lead.id, to: role.id, state: last.status });
    for (const from of givers) edges.push({ from, to: role.id, state: last.status, kind: 'after' });
  }
  return edges;
}

/** 보고를 카드에 넣을 한 줄 글로 줄인다. */
export const brief = (text) => String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s*(?:#{1,6}|[-*]|\d+\.)\s+/gm, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);

const node = (spec, art, onclick, { key, name, note, label, title }) => h(spec, { title },
  art, h('div.name', h('button.hit', { onclick, 'data-k': key, 'aria-label': label }, h('b', name)), h('small', note)));

function bossNode(dept, lead, open) {
  const orders = dept.prompts.filter((p) => p.from === 'boss' && ['order', 'task'].includes(p.kind));
  const last = orders.at(-1);
  return node(`div.node.boss${dept.ask ? '.waiting' : ''}`, mark('boss'), () => open(last?.direct ? last.to : lead.id),
    { key: 'boss', name: '사장', note: dept.ask ? '답할 차례' : `지시 ${orders.length}건`, title: last?.title });
}

function harnessNode(dept, onHarness) {
  const rules = dept.harness.rules.filter((r) => r.on).length;
  const late = dept.roles.filter((r) => r.enabled && r.sessionId && r.harnessSeen !== dept.harness.version).length;
  return node('div.node.harness', mark('harness'), onHarness,
    { key: 'harness', name: `하네스 v${dept.harness.version}`, note: rules ? `규칙 ${rules}개` : '규칙 없음', title: late ? `${late}명은 다음 턴부터 이 버전을 따릅니다.` : '이 탭의 모든 세션이 따릅니다.' });
}

function roleNode(r, dept, selected, open) {
  const lead = r.kind === 'master';
  const last = lastOf(dept, r.id);
  const state = lead && dept.ask && !r.busy ? 'waiting' : r.busy ? 'running' : last?.status || 'unused';
  const label = state === 'waiting' ? '답 기다림' : STATUS[state] || '시작 전';
  const model = [engineName(r.engine), r.model || r.activeModel, r.effort, r.cwd && `${r.cwd.split('/').pop()}/`].filter(Boolean).join(' · ');
  return node(`div.node.k-${r.kind}.${state}${lead ? '.lead' : ''}${selected?.node === r.id ? '.picked' : ''}`, mark(r.engine), () => open(r.id), {
    key: `node-${r.id}`, name: r.name, label: `${r.name}, ${engineName(r.engine)}, ${label}${last ? `, ${last.title}` : ''}`,
    note: [h('em', label), last && h('span', last.title)], title: `${model}\n${last ? `${last.no ? `${last.no} ` : ''}${last.title}` : r.brief}`,
  });
}

/** 그래프 아래의 최근 작업. 카드에서 뺀 진행 내용과 보고를 한 줄씩 보여 준다. */
export function recentList(dept, onSelect) {
  const list = dept.prompts.filter((p) => ['order', 'task', 'review'].includes(p.kind)).slice(-40).reverse();
  if (!list.length) return '';
  return h('section.recent', { 'aria-label': '최근 작업' }, h('h2', '최근 작업'), h('div.rows', { tabIndex: 0 }, list.map((p) => {
    const to = dept.roles.find((r) => r.id === p.to);
    const did = p.status === 'running' ? to?.activity || '프롬프트를 읽고 있습니다.' : brief(p.error || p.result);
    return h(`button.job.${p.status}`, { 'data-k': `job-${p.id}`, onclick: () => onSelect({ node: p.to, prompt: p.id }) },
      to && mark(to.engine, true), h('b', to?.name || p.to), h('span', p.no && h('i', p.no), p.title, did && h('small', did)), h('em', STATUS[p.status]), p.status === 'running' ? elapsed(p.startedAt || p.at) : h('time', time(p.startedAt || p.at)));
  })));
}
