import { h, STATUS } from './dom.js';
import { sheet } from './draw.js';

const LIVE = ['queued', 'running'];
const H = 76;

/** 평면도: 사장 → 프롬프트 마스터 → 팀원 세션. 지시선 하나가 실제로 오간 프롬프트다. */
export function renderGraph(dept, { selected, onSelect }) {
  const root = h('div.graph');
  const team = dept.roles.filter((r) => r.enabled && r.kind !== 'master');
  const lead = dept.roles.find((r) => r.kind === 'master');
  const nodes = [{ id: 'boss', name: '사장', boss: true }, { ...lead, lead: true }, ...team];
  const cards = new Map(nodes.map((n) => [n.id, card(n, dept, selected, onSelect)]));
  const kit = sheet();
  const labels = h('div');
  root.append(kit.root, ...cards.values(), labels);

  const edges = edgesOf(dept, lead, team);
  const links = edges.filter((e) => e.kind === 'after');
  const orders = dept.prompts.filter((p) => p.kind === 'order').length;
  const tasks = dept.prompts.filter((p) => p.kind === 'task' && !p.direct);
  const direct = edges.filter((e) => e.kind === 'direct');

  const layout = () => {
    const width = root.clientWidth;
    if (!width) return;
    const narrow = width < 660;
    const place = new Map();
    let height;
    if (narrow) {
      const gap = 44;
      nodes.forEach((n, i) => { const x = n.boss || n.lead ? 0 : 56; place.set(n.id, { x, y: 4 + i * (H + gap), w: width - x - (direct.length ? 20 : 0), h: H }); });
      height = nodes.length * (H + gap) - gap + 8;
    } else {
      const top = 62;
      const step = H + 22;
      const right = 26 + links.length * 9;
      const w = Math.min(240, width * 0.27);
      const bossW = Math.min(120, width * 0.13);
      const tall = Math.max(team.length * step - 22, 220);
      height = top + tall + (direct.length ? 34 : 14);
      const mid = top + tall / 2 - H / 2;
      place.set('boss', { x: 8, y: mid, w: bossW, h: H });
      place.set(lead.id, { x: bossW + 48, y: mid, w: w * 0.92, h: H });
      const first = top + (tall - (team.length * step - 22)) / 2;
      team.forEach((r, i) => place.set(r.id, { x: width - w - right, y: first + i * step, w, h: H }));
    }
    root.style.height = `${height}px`;
    for (const [id, p] of place) Object.assign(cards.get(id).style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px` });
    kit.root.setAttribute('viewBox', `0 0 ${width} ${height}`);
    kit.clear();
    labels.replaceChildren();

    const boss = place.get('boss');
    const chief = place.get(lead.id);
    const role = place.get(team[0]?.id);
    const center = (p) => p.x + p.w / 2;
    if (!narrow && role) {
      kit.line(0, chief.y + H / 2, chief.x + chief.w + 34, chief.y + H / 2, 'd-center');
      kit.line(center(role), 40, center(role), height, 'd-center');
      kit.dim(center(boss), center(chief), 22, [boss.y, chief.y], `지시 ${orders}`);
      kit.dim(center(chief), center(role), 22, [chief.y, role.y], `프롬프트 ${tasks.length} · 완료 ${tasks.filter((t) => t.status === 'done').length}`);
    }

    const draw = (edge, d) => kit.add('path', { d, class: `edge ${edge.state}`, 'marker-end': edge.state === 'unused' ? null : kit.arrowFor(edge.state) });
    const label = (edge, x, y, w) => {
      if (!edge.last) return;
      labels.append(h(`button.callout.${edge.state}`, {
        style: `left:${x}px;top:${y}px;max-width:${w}px`, title: edge.last.title,
        'aria-label': `${edge.label}: ${edge.last.title}, ${STATUS[edge.last.status]}`, onclick: () => onSelect({ node: edge.to, prompt: edge.last.id }),
      }, edge.last.no && h('i', edge.last.no), h('span', edge.last.title), edge.count > 1 && h('small', `총 ${edge.count}`)));
    };
    let lane = 0;
    for (const edge of edges) {
      const a = place.get(edge.from);
      const b = place.get(edge.to);
      if (!a || !b) continue;
      if (edge.kind === 'after') {
        if (narrow) continue;
        const x = a.x + a.w;
        const out = x + 16 + 9 * lane++;
        const y1 = a.y + H * 0.68;
        const y2 = b.y + H * 0.32;
        kit.add('circle', { cx: x, cy: y1, r: 2, class: 'd-solid' });
        draw(edge, `M${x},${y1} H${out} V${y2} H${b.x + b.w}`);
      } else if (edge.kind === 'direct') {
        // 마스터를 거치지 않은 선은 아래로 돌아 팀원의 아래쪽으로 들어간다.
        if (narrow) draw(edge, `M${a.x + a.w},${a.y + H / 2} H${width - 6} V${b.y + H * 0.7} H${b.x + b.w}`);
        else {
          const y = b.y + H * 0.82;
          draw(edge, `M${a.x + 14},${a.y + H} V${height - 8} H${b.x - 18} V${y} H${b.x}`);
          label(edge, place.get(lead.id).x + place.get(lead.id).w + 52, y + 13, b.x - place.get(lead.id).x - place.get(lead.id).w - 76);
        }
      } else if (narrow) {
        const y = edge.from === 'boss' ? b.y : b.y + H / 2;
        draw(edge, edge.from === 'boss' ? `M24,${a.y + H} V${y}` : `M24,${a.y + H} V${y} H${b.x}`);
        label(edge, (edge.from === 'boss' ? 0 : b.x) + 38, b.y - 7, b.w - 50);
      } else if (edge.from === 'boss') {
        draw(edge, `M${a.x + a.w},${a.y + H / 2} H${b.x}`);
        label(edge, a.x + (direct.length ? 24 : 0), a.y + H + 34, b.x + b.w - a.x - 24);
      } else {
        const x1 = a.x + a.w;
        const y1 = a.y + H / 2;
        const y2 = b.y + H / 2;
        const shoulder = x1 + 40;
        if (edge.last) kit.add('circle', { cx: x1, cy: y1, r: 2, class: 'd-solid' });
        draw(edge, `M${x1},${y1} L${shoulder},${y2} H${b.x}`);
        label(edge, shoulder + 4, y2 - 5, b.x - shoulder - 16);
      }
    }
  };
  new ResizeObserver(layout).observe(root);

  const key = (state, text) => h('span', h(`i.key.${state}`), text);
  return h('div.view', root, h('div.caption', h('b', '프롬프트 연결도'), h('div.keys', key('running', '진행 중'), key('queued', '대기'), key('done', '완료'), key('failed', '실패'), key('unused', '쓰지 않음'))));
}

function edgesOf(dept, lead, team) {
  const orders = dept.prompts.filter((p) => p.kind === 'order');
  const tasks = dept.prompts.filter((p) => p.kind === 'task' && !p.direct);
  const make = (from, to, list, label) => {
    const last = list.find((p) => p.status === 'running') || list.find((p) => p.status === 'queued') || list.at(-1);
    return { key: `${from}>${to}`, from, to, last, count: list.length, state: last?.status || 'unused', label };
  };
  const edges = [make('boss', lead.id, orders, '사장에서 프롬프트 마스터로')];
  for (const role of team) edges.push(make(lead.id, role.id, tasks.filter((p) => p.to === role.id), `프롬프트 마스터에서 ${role.name}(으)로`));
  for (const role of team) {
    const list = dept.prompts.filter((p) => p.direct && p.to === role.id);
    if (list.length) edges.push({ ...make('boss', role.id, list, `사장에서 ${role.name}(으)로 직접`), kind: 'direct' });
  }
  // 앞 팀원의 보고가 다음 팀원의 프롬프트에 들어간 경우
  const links = new Map();
  for (const task of tasks.slice(-20)) {
    for (const id of task.after) {
      const before = tasks.find((p) => p.id === id);
      if (before && before.to !== task.to) links.set(`${before.to}>${task.to}`, { key: `${before.to}>${task.to}`, kind: 'after', from: before.to, to: task.to, state: task.status });
    }
  }
  return [...links.values(), ...edges];
}

function card(n, dept, selected, onSelect) {
  if (n.boss) return h(`div.node.boss${dept.ask ? '.waiting' : ''}`, h('b', n.name), h('small', dept.ask ? '답할 차례' : `하네스 v${dept.harness.version}`));
  const mine = dept.prompts.filter((p) => p.to === n.id && ['task', 'order', 'review'].includes(p.kind));
  const last = mine.at(-1);
  const state = n.lead && dept.ask && !n.busy ? 'waiting' : n.busy ? 'running' : mine.some((p) => LIVE.includes(p.status)) ? 'queued' : last?.status || 'unused';
  const label = state === 'waiting' ? '답 기다림' : STATUS[state] || '시작 전';
  const stale = n.sessionId && n.harnessSeen !== dept.harness.version;
  return h(`button.node.k-${n.kind}.${state}${n.lead ? '.lead' : ''}${selected?.node === n.id ? '.picked' : ''}`, {
    onclick: () => onSelect({ node: n.id }), 'aria-label': `${n.name}, ${label}`,
  },
  h('span.top', h('i.mark'), h('b', n.name), h('em', label)),
  h('small', `${n.engine}${n.cwd ? ` · ${n.cwd.split('/').pop()}/` : ''}${n.model ? ` · ${n.model}` : ''}${n.effort ? ` · ${n.effort}` : ''}`),
  h('small', n.activity || (stale ? `다음 턴부터 하네스 v${dept.harness.version}` : n.sessionId ? `세션 ${n.sessionId.slice(0, 8)}` : '세션 없음')));
}
