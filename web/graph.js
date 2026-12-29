import { h, STATUS, time } from './dom.js';
import { sheet } from './draw.js';
import { engineName, mark } from './marks.js';

const LIVE = ['queued', 'running'];
const GAP = 16;
const CARD = 208; // 팀원 카드의 가장 좁은 폭
const H = 84; // 카드 높이. 이름 줄과 마지막 프롬프트 한 줄만 담는다
const TONES = ['direct', 'done', 'cancelled', 'failed', 'queued', 'running', 'unused']; // 상태마다 제 길로 다녀 색이 다른 선이 겹치지 않는다
const RANK = ['unused', 'cancelled', 'done', 'failed', 'queued', 'running']; // 뒤에 있을수록 위에 그린다

let watch; // 그래프는 자주 새로 그리므로, 앞 그래프의 크기 감시를 끊고 하나만 둔다

/** 조직도: 사장과 하네스가 프롬프트 마스터로, 마스터가 팀원으로 이어진다. 선 하나가 실제로 오간 프롬프트다. */
export function renderGraph(dept, { selected, onSelect, onHarness }) {
  const root = h('div.graph', { role: 'group', 'aria-label': '프롬프트 연결도' });
  const lead = dept.roles.find((r) => r.kind === 'master');
  const team = dept.roles.filter((r) => r.enabled && r.kind !== 'master');
  const edges = edgesOf(dept, lead, team).sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state));
  const links = edges.filter((e) => e.kind === 'after');
  const open = (id, prompt) => onSelect({ node: id, prompt });
  const cards = new Map([['boss', bossCard(dept, lead, open)], ['harness', harnessCard(dept, onHarness)],
    ...[lead, ...team].map((r) => [r.id, roleCard(r, dept, selected, open)])]);
  const kit = sheet();
  kit.root.setAttribute('class', 'lines');
  root.append(kit.root, ...cards.values());

  // 가리킨 노드와 바로 이어진 것만 또렷하게 남긴다.
  const focus = (id) => {
    root.classList.toggle('focus', Boolean(id));
    const near = new Set([id]);
    for (const e of [...edges, { from: 'harness', to: lead.id }]) if (e.from === id || e.to === id) near.add(e.from).add(e.to);
    for (const [key, card] of cards) card.classList.toggle('near', near.has(key));
    for (const line of kit.root.querySelectorAll('.edge')) line.classList.toggle('near', line.dataset.from === id || line.dataset.to === id);
  };
  for (const [id, card] of cards) {
    card.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') focus(id); });
    card.addEventListener('pointerleave', () => focus(null));
  }

  const layout = () => {
    const pane = root.parentElement;
    const width = pane?.clientWidth;
    if (!width) return;
    const plan = width < 520 ? stacked(width, dept, lead, team, edges) : chart(width, lead, team, links.length, edges);
    root.style.width = `${plan.width}px`;
    root.style.height = `${plan.height}px`;
    for (const [id, p] of plan.place) {
      Object.assign(cards.get(id).style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px` });
    }
    for (const [id, p] of plan.place) cards.get(id).classList.toggle('tiny', p.h < H);
    kit.root.setAttribute('viewBox', `0 0 ${plan.width} ${plan.height}`);
    kit.clear();
    const draw = (from, to, state, points, kind = '') => points && kit.add('path', {
      d: path(points), class: `edge ${state} ${kind}`, 'data-from': from, 'data-to': to, 'marker-end': state === 'unused' ? null : kit.arrowFor(state),
    });
    draw('harness', lead.id, 'unused', plan.route({ from: 'harness', to: lead.id }));
    for (const e of edges) draw(e.from, e.to, e.state, plan.route(e), e.kind);
  };
  watch?.disconnect();
  const mine = watch = new ResizeObserver(layout);
  requestAnimationFrame(() => { if (mine === watch && root.parentElement) mine.observe(root.parentElement); });
  return root;
}

/** 넓은 화면: 위에 사장, 마스터, 하네스를 두고 팀원을 아래 줄에 채운다. */
function chart(full, lead, team, links, edges) {
  const n = Math.max(team.length, 1);
  const most = Math.max(1, Math.floor((full + GAP) / (CARD + GAP)));
  const cols = Math.ceil(n / Math.ceil(n / most));
  const rows = Math.ceil(n / cols);
  const w = Math.min(360, (full - GAP * (cols - 1)) / cols);
  const width = Math.min(full, Math.max(cols * (w + GAP) - GAP, 960));
  const lanes = Math.min(links, 5);
  const under = lanes ? 8 + lanes * 6 : 0;
  const between = 52 + under;

  const place = new Map();
  const narrow = width < 640; // 셋을 한 줄에 놓을 수 없으면 마스터를 다음 줄로 내린다
  const chief = Math.min(340, width * (narrow ? 0.6 : 0.38));
  const side = narrow ? (width - GAP) / 2 : Math.min(248, width * 0.26);
  const span = Math.min(112, (width - chief) / 2 - side);
  const x0 = (width - chief) / 2;
  const y0 = narrow ? 1 + 58 + 24 : 1;
  place.set('boss', { x: narrow ? 0 : x0 - span - side, y: 1, w: side, h: narrow ? 58 : H });
  place.set(lead.id, { x: x0, y: y0, w: chief, h: H });
  place.set('harness', { x: narrow ? side + GAP : x0 + chief + span, y: 1, w: side, h: narrow ? 58 : H });
  const tracks = lanesOf(edges);
  const fan = 6 * (tracks.length - 1);
  const top = (row) => y0 + H + 46 + fan + row * (H + between);
  const left = (row, count) => (width - (count * (w + GAP) - GAP)) / 2;
  team.forEach((r, i) => {
    const row = Math.floor(i / cols);
    const count = Math.min(cols, n - row * cols);
    place.set(r.id, { x: left(row, count) + (i % cols) * (w + GAP), y: top(row), w, h: H, row });
  });
  // 아랫줄로 가는 선은 윗줄 카드 사이의 틈 가운데 중앙에 가장 가까운 곳으로 내려간다.
  const gutter = left(0, cols) + Math.ceil(cols / 2) * (w + GAP) - GAP / 2;
  const mid = (p) => p.x + p.w / 2;
  let lane = 0;

  const route = (e) => {
    const a = place.get(e.from);
    const b = place.get(e.to);
    if (!a || !b) return null;
    if (narrow && b === place.get(lead.id)) { const x = e.from === 'boss' ? b.x + 40 : b.x + b.w - 40; return [[x, a.y + a.h], [x, b.y]]; }
    if (e.from === 'harness') return [[a.x, a.y + a.h / 2], [b.x + b.w, a.y + a.h / 2]];
    if (e.from === 'boss' && !e.kind) return [[a.x + a.w, a.y + a.h / 2], [b.x, a.y + a.h / 2]];
    if (e.kind === 'after') {
      const k = lane++ % 5;
      const y = 8 + 6 * k;
      const ya = a.y + a.h + y;
      const yb = b.y + b.h + y;
      const x1 = a.x + a.w * 0.74 + k * 6;
      const x2 = b.x + b.w * 0.26 - k * 6;
      if (a.row === b.row) return [[x1, a.y + a.h], [x1, ya], [x2, ya], [x2, b.y + b.h]];
      if (b.row === a.row + 1) return [[x1, a.y + a.h], [x1, ya], [x1 - a.x + b.x, ya], [x1 - a.x + b.x, b.y]]; // 바로 아랫줄은 위로 들어간다
      return [[x1, a.y + a.h], [x1, ya], [gutter, ya], [gutter, yb], [x2, yb], [x2, b.y + b.h]];
    }
    const direct = e.kind === 'direct';
    const k = tracks.indexOf(laneOf(e));
    const off = k - (tracks.length - 1) / 2;
    const x1 = direct ? (narrow ? x0 / 2 : mid(a)) : mid(a) + off * 6;
    const gut = gutter + off * Math.min(4, 10 / Math.max(1, tracks.length - 1));
    const bus = y0 + H + 18 + k * 6;
    const near = b.y - 18 - fan + k * 6;
    let x2 = direct ? b.x + 28 : mid(b);
    if (!b.row && Math.abs(x1 - x2) < 20) x2 = x1; // 바로 아래 팀원에게는 꺾지 않고 내린다
    return [[x1, a.y + a.h], [x1, bus], ...(b.row ? [[gut, bus], [gut, near]] : []), [x2, b.row ? near : bus], [x2, b.y]];
  };
  return { width, height: top(rows - 1) + H + under + 1, place, route };
}

/** 좁은 화면: 왼쪽 줄기에서 가지가 뻗는 목록. 아직 안 쓴 팀원은 짧게 접는다. */
function stacked(width, dept, lead, team, edges) {
  const place = new Map();
  const half = (width - 12) / 2;
  place.set('boss', { x: 0, y: 1, w: half, h: 58 });
  place.set('harness', { x: half + 12, y: 1, w: half, h: 58 });
  place.set(lead.id, { x: 0, y: 75, w: width, h: H });
  const lanes = lanesOf(edges);
  const indent = Math.max(28, 18 + lanes.length * 5);
  let y = 75 + H + 12;
  // 지금 일하는 팀원을 먼저, 아직 시작하지 않은 팀원을 마지막에 둔다.
  const used = (r) => dept.prompts.some((p) => p.to === r.id);
  const order = (r) => (r.busy ? 0 : used(r) ? 1 : 2);
  for (const r of team.slice().sort((a, b) => order(a) - order(b))) {
    const height = used(r) ? H : 58;
    place.set(r.id, { x: indent, y, w: width - indent, h: height });
    y += height + 8;
  }
  const route = (e) => {
    const a = place.get(e.from);
    const b = place.get(e.to);
    if (!a || !b || e.kind === 'after') return null;
    if (b === place.get(lead.id)) return [[a.x + a.w / 2, a.y + a.h], [a.x + a.w / 2, b.y]];
    const x = 6 + lanes.indexOf(laneOf(e)) * 5;
    const at = b.y + 28 + (e.kind === 'direct' ? 14 : 0);
    return [[x, a.y + a.h], [x, at], [b.x, at]];
  };
  return { width, height: y - 7, place, route };
}

const laneOf = (e) => (e.kind === 'direct' ? 'direct' : e.state);
const lanesOf = (edges) => TONES.filter((tone) => edges.some((e) => e.kind !== 'after' && (e.from !== 'boss' || e.kind) && laneOf(e) === tone));

/** 꺾인 선의 모서리를 둥글린다. */
function path(points) {
  const p = points.filter((q, i) => !i || q[0] !== points[i - 1][0] || q[1] !== points[i - 1][1]);
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [a, b, c] = [p[i - 1], p[i], p[i + 1]];
    const toward = (q) => { const len = Math.hypot(q[0] - b[0], q[1] - b[1]); const r = Math.min(8, len / 2); return [b[0] + ((q[0] - b[0]) * r) / len, b[1] + ((q[1] - b[1]) * r) / len]; };
    d += ` L${toward(a)} Q${b} ${toward(c)}`;
  }
  return `${d} L${p.at(-1)}`;
}

const pickLast = (list) => list.find((p) => p.status === 'running') || list.find((p) => p.status === 'queued') || list.at(-1);

function edgesOf(dept, lead, team) {
  const orders = dept.prompts.filter((p) => p.kind === 'order' && !p.direct);
  const tasks = dept.prompts.filter((p) => p.kind === 'task' && !p.direct);
  const make = (from, to, list) => ({ from, to, state: pickLast(list)?.status || 'unused' });
  const edges = [make('boss', lead.id, orders)];
  for (const role of team) edges.push(make(lead.id, role.id, tasks.filter((p) => p.to === role.id)));
  for (const role of team) {
    const list = dept.prompts.filter((p) => p.direct && p.to === role.id);
    if (list.length) edges.push({ ...make('boss', role.id, list), kind: 'direct' });
  }
  // 앞 팀원의 보고가 다음 팀원의 프롬프트에 들어간 경우
  const links = new Map();
  for (const task of tasks.slice(-20)) {
    for (const id of task.after) {
      const before = tasks.find((p) => p.id === id);
      if (before && before.to !== task.to) links.set(`${before.to}>${task.to}`, { kind: 'after', from: before.to, to: task.to, state: task.status });
    }
  }
  return [...links.values(), ...edges];
}

/** 보고를 카드에 넣을 한 줄 글로 줄인다. */
export const brief = (text) => String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s*(?:#{1,6}|[-*]|\d+\.)\s+/gm, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);

const callout = (p, onclick) => h(`button.callout.${p.status}`, { onclick, title: p.title }, p.no && h('i', p.no), h('span', p.title));

function ticks(list) {
  const label = `완료 ${list.filter((p) => p.status === 'done').length}/${list.length}`;
  return h('span.ticks', { role: 'img', 'aria-label': label, title: label }, list.slice(-6).map((p) => h(`i.${p.status}`)));
}

function bossCard(dept, lead, open) {
  const orders = dept.prompts.filter((p) => p.from === 'boss' && ['order', 'task'].includes(p.kind));
  const last = orders.at(-1);
  return h(`div.node.boss${dept.ask ? '.waiting' : ''}`,
    h('div.top', mark('boss'), h('div.name', h('b', '사장'), h('small', dept.ask ? '답할 차례' : `지시 ${orders.length}건`))),
    h('div.line2', last && callout(last, () => open(last.to === lead.id || !last.direct ? lead.id : last.to, last.id))));
}

function harnessCard(dept, onHarness) {
  const rules = dept.harness.rules.filter((r) => r.on).length;
  const team = dept.roles.filter((r) => r.enabled);
  const late = team.filter((r) => r.sessionId && r.harnessSeen !== dept.harness.version).length;
  return h('div.node.harness',
    h('div.top', mark('harness'), h('div.name', h('button.hit', { onclick: onHarness }, h('b', `하네스 v${dept.harness.version}`)), h('small', rules ? `규칙 ${rules}개 적용 중` : '규칙 없음'))),
    h('div.line2', h('p.did', late ? `${late}명은 다음 턴부터 이 버전을 따릅니다.` : rules ? '이 탭의 모든 세션이 이 규칙을 따릅니다.' : '규칙을 더하면 이 탭의 모든 세션이 따릅니다.')));
}

function roleCard(r, dept, selected, open) {
  const lead = r.kind === 'master';
  const mine = dept.prompts.filter((p) => p.to === r.id && ['task', 'order', 'review'].includes(p.kind));
  const last = pickLast(mine);
  const state = lead && dept.ask && !r.busy ? 'waiting' : r.busy ? 'running' : mine.some((p) => LIVE.includes(p.status)) ? 'queued' : last?.status || 'unused';
  const label = state === 'waiting' ? '답 기다림' : STATUS[state] || '시작 전';
  return h(`div.node.k-${r.kind}.${state}${lead ? '.lead' : ''}${selected?.node === r.id ? '.picked' : ''}`,
    h('div.top', mark(r.engine),
      h('div.name', h('button.hit', { onclick: () => open(r.id), 'aria-label': `${r.name}, ${engineName(r.engine)}, ${label}` }, h('b', r.name)),
        h('small', { title: r.cwd || null }, [engineName(r.engine), r.model || r.activeModel, r.effort, r.cwd && `${r.cwd.split('/').pop()}/`].filter(Boolean).join(' · '))),
      h('em', label)),
    h('div.line2', last ? [callout(last, () => open(r.id, last.id)), ticks(mine)] : h('p.did', r.brief)));
}

/** 그래프 아래의 최근 작업. 카드에서 뺀 진행 내용과 보고를 한 줄씩 보여 준다. */
export function recentList(dept, onSelect) {
  const list = dept.prompts.filter((p) => ['order', 'task', 'review'].includes(p.kind)).slice(-40).reverse();
  if (!list.length) return '';
  return h('section.recent', { 'aria-label': '최근 작업' }, h('h2', '최근 작업'), h('div.rows', { tabIndex: 0 }, list.map((p) => {
    const to = dept.roles.find((r) => r.id === p.to);
    const did = p.status === 'running' ? to?.activity || '프롬프트를 읽고 있습니다.' : brief(p.error || p.result);
    return h(`button.job.${p.status}`, { onclick: () => onSelect({ node: p.to, prompt: p.id }) },
      to && mark(to.engine, true), h('b', to?.name || p.to), h('span', p.no && h('i', p.no), p.title, did && h('small', did)), h('em', STATUS[p.status]), h('time', time(p.startedAt || p.at)));
  })));
}
