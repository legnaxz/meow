import { h, STATUS } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const LIVE = ['queued', 'running'];

/** 사장 → 프롬프트 마스터 → 팀원 세션. 선 하나가 실제로 오간 프롬프트다. */
export function renderGraph(dept, { selected, onSelect }) {
  const root = h('div.graph');
  const team = dept.roles.filter((r) => r.enabled && r.kind !== 'master');
  const lead = dept.roles.find((r) => r.kind === 'master');
  const nodes = [{ id: 'boss', name: '사장', boss: true }, { ...lead, lead: true }, ...team];
  const cards = new Map(nodes.map((n) => [n.id, card(n, dept, selected, onSelect)]));
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const chips = h('div');
  root.append(svg, ...cards.values(), chips);

  const layout = () => {
    const width = root.clientWidth;
    if (!width) return;
    const narrow = width < 720;
    const place = new Map();
    const H = 76;
    let height;
    if (narrow) {
      const gap = 40;
      nodes.forEach((n, i) => place.set(n.id, { x: n.boss || n.lead ? 0 : 56, y: 8 + i * (H + gap), w: width - (n.boss || n.lead ? 0 : 56), h: H }));
      height = nodes.length * (H + gap);
    } else {
      const w = Math.min(230, width * 0.25);
      const bossW = Math.min(130, width * 0.14);
      const step = H + 20;
      height = Math.max(340, team.length * step + 16);
      const mid = height / 2 - H / 2;
      place.set('boss', { x: 0, y: mid, w: bossW, h: H });
      place.set(lead.id, { x: bossW + 36, y: mid, w: w * 0.92, h: H });
      const top = (height - (team.length * step - 20)) / 2;
      team.forEach((r, i) => place.set(r.id, { x: width - w - 50, y: top + i * step, w, h: H }));
    }
    root.style.height = `${height}px`;
    for (const [id, p] of place) Object.assign(cards.get(id).style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px` });
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.replaceChildren();
    chips.replaceChildren();
    const draw = (edge, d, at) => {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', `edge ${edge.state}${selected?.edge === edge.key ? ' picked' : ''}`);
      svg.append(path);
      if (edge.last && at) {
        chips.append(h(`button.chip.${edge.state}${at.fixed ? '' : '.one'}`, {
          style: `left:${at.x}px;top:${at.y}px;${at.fixed ? '' : 'max-'}width:${at.max}px`, title: edge.last.title,
          'aria-label': `${edge.label}: ${edge.last.title}, ${STATUS[edge.last.status]}`, onclick: () => onSelect({ edge: edge.key }),
        }, h('span', edge.last.no ? `${edge.last.no} ${edge.last.title}` : edge.last.title), edge.count > 1 && h('i', `${edge.count}`)));
      }
    };
    for (const edge of edgesOf(dept, lead, team)) {
      const a = place.get(edge.from);
      const b = place.get(edge.to);
      if (!a || !b) continue;
      if (edge.kind === 'after') {
        const x = a.x + a.w;
        const y1 = a.y + a.h * 0.62;
        const y2 = b.y + b.h * 0.38;
        const bend = narrow ? 0 : Math.min(48, 20 + Math.abs(y2 - y1) * 0.08);
        if (!narrow) draw(edge, `M${x},${y1} C${x + bend},${y1} ${x + bend},${y2} ${x + 2},${y2}`);
      } else if (narrow) {
        if (edge.from === 'boss') draw(edge, `M24,${a.y + a.h} V${b.y}`, { x: 40, y: (a.y + a.h + b.y) / 2, max: b.w - 60 });
        else draw(edge, `M24,${a.y + a.h} V${b.y + b.h / 2} H${b.x}`, { x: b.x + 8, y: b.y - 20, max: b.w - 20 });
      } else {
        const x1 = a.x + a.w;
        const y1 = a.y + a.h / 2;
        const y2 = b.y + b.h / 2;
        const half = (b.x - x1) / 2;
        const d = `M${x1},${y1} C${x1 + half},${y1} ${x1 + half},${y2} ${b.x},${y2}`;
        const max = edge.from === 'boss' ? b.x + b.w : Math.min(240, (b.x - x1) * 0.78);
        draw(edge, d, edge.from === 'boss' ? { x: 0, y: a.y - 20, max } : { x: b.x - max - 14, y: y2, max, fixed: true });
      }
    }
  };
  new ResizeObserver(layout).observe(root);
  return root;
}

function edgesOf(dept, lead, team) {
  const orders = dept.prompts.filter((p) => p.kind === 'order');
  const tasks = dept.prompts.filter((p) => p.kind === 'task');
  const make = (from, to, list, label) => {
    const last = list.find((p) => p.status === 'running') || list.find((p) => p.status === 'queued') || list.at(-1);
    return { key: `${from}>${to}`, from, to, last, count: list.length, state: last?.status || 'unused', label };
  };
  const edges = [make('boss', lead.id, orders, '사장에서 프롬프트 마스터로')];
  for (const role of team) edges.push(make(lead.id, role.id, tasks.filter((p) => p.to === role.id), `프롬프트 마스터에서 ${role.name}(으)로`));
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
  if (n.boss) return h('div.node.boss', h('b', n.name), h('small', dept.paused ? '멈춤' : `하네스 v${dept.harness.version}`));
  const mine = dept.prompts.filter((p) => p.to === n.id && ['task', 'order', 'review'].includes(p.kind));
  const last = mine.at(-1);
  const state = n.busy ? 'running' : mine.some((p) => LIVE.includes(p.status)) ? 'queued' : last?.status || 'unused';
  const stale = n.sessionId && n.harnessSeen !== dept.harness.version;
  return h(`button.node.${state}${n.lead ? '.lead' : ''}${selected?.node === n.id ? '.picked' : ''}`, {
    onclick: () => onSelect({ node: n.id }), 'aria-label': `${n.name}, ${STATUS[state] || '아직 시작 전'}`,
  },
  h('span.top', h('b', n.name), h('em', STATUS[state] || '시작 전')),
  h('small.mono', n.sessionId ? `세션 ${n.sessionId.slice(0, 8)}` : '세션 없음', ` · ${n.engine}`),
  h('small.now', n.activity || (stale ? `다음 턴부터 하네스 v${dept.harness.version}` : '')));
}
