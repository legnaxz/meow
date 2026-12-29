/**
 * 위에서 아래로 흐르는 그래프의 자리를 정한다. 화면과 무관한 계산만 한다.
 * 순서: 앞일을 받은 만큼 아랫줄로 내리고, 교차가 가장 적은 좌우 순서를 고른 뒤, 이어진 것끼리 세로로 맞춘다.
 * nodes: 둘째 줄부터 놓을 노드 id. links: {from, to}, 돌고 도는 연결은 없어야 한다. top: 첫 줄에 고정된 [{id, x}].
 */
export function layered({ nodes, links, top, width, gap, least, most }) {
  const known = new Set(nodes);
  const before = new Map(nodes.map((id) => [id, []]));
  for (const e of links) if (known.has(e.from) && known.has(e.to)) before.get(e.to).push(e);

  // 1. 몇째 줄인가
  const depth = new Map();
  const dig = (id) => {
    if (!depth.has(id)) depth.set(id, 1 + Math.max(0, ...before.get(id).map((e) => dig(e.from))));
    return depth.get(id);
  };
  nodes.forEach(dig);
  const rows = [top.map((t) => t.id)];
  for (const id of nodes) (rows[depth.get(id)] ||= []).push(id);
  const fits = Math.max(1, Math.floor((width + gap) / (least + gap)));
  for (let i = 1; i < rows.length; i++) if (rows[i].length > fits) rows.splice(i + 1, 0, rows[i].splice(fits));
  const rowOf = new Map(rows.flatMap((row, i) => row.map((id) => [id, i])));

  // 2. 줄을 건너뛰는 선은 지나는 줄마다 빈자리를 맡아 노드를 피해 간다. 같은 곳에서 나온 선은 한 길로 내려가다 갈라진다.
  const via = new Map();
  const up = new Map();
  const down = new Map();
  const tie = (a, b) => { if (down.get(a)?.includes(b)) return; down.set(a, [...(down.get(a) || []), b]); up.set(b, [...(up.get(b) || []), a]); };
  links.forEach((e) => {
    const a = rowOf.get(e.from);
    const b = rowOf.get(e.to);
    if (a === undefined || b === undefined) return;
    const stops = [];
    for (let i = a + 1; i < b; i++) { const id = `~${i}.${e.from}`; if (!rows[i].includes(id)) rows[i].push(id); stops.push(id); }
    via.set(e, stops);
    [e.from, ...stops, e.to].reduce((x, y) => { tie(x, y); return y; });
  });
  const empty = (id) => id.startsWith('~');

  // 3. 이웃의 평균 자리로 줄을 다시 세우기를 되풀이하고 교차가 가장 적은 것을 남긴다.
  const crossings = (all) => {
    let n = 0;
    for (let i = 1; i < all.length; i++) {
      const lines = all[i].flatMap((id, at) => (up.get(id) || []).map((from) => [all[i - 1].indexOf(from), at]));
      for (let a = 0; a < lines.length; a++) for (let b = a + 1; b < lines.length; b++) if ((lines[a][0] - lines[b][0]) * (lines[a][1] - lines[b][1]) < 0) n++;
    }
    return n;
  };
  let best = rows.map((r) => r.slice());
  let least_ = crossings(best);
  const now = rows.map((r) => r.slice());
  const sort = (i, near, from) => {
    const at = (id) => { const list = near.get(id) || []; return list.length ? list.reduce((s, x) => s + (from.indexOf(x) + 0.5) / from.length, 0) / list.length : (now[i].indexOf(id) + 0.5) / now[i].length; };
    const spot = new Map(now[i].map((id) => [id, at(id)]));
    now[i].sort((a, b) => spot.get(a) - spot.get(b));
  };
  for (let pass = 0; pass < 8 && least_; pass++) {
    for (let i = 1; i < now.length; i++) sort(i, up, now[i - 1]);
    const n = crossings(now);
    if (n < least_) { least_ = n; best = now.map((r) => r.slice()); }
    for (let i = now.length - 2; i > 0; i--) sort(i, down, now[i + 1]);
    const m = crossings(now);
    if (m < least_) { least_ = m; best = now.map((r) => r.slice()); }
  }

  // 4. 폭과 가로 자리. 이웃의 평균에 가깝게 두되 서로 겹치지 않고 화면을 벗어나지 않게 한다.
  const LANE = 14;
  const space = (a, b) => (empty(a) || empty(b) ? Math.min(gap, 10) : gap);
  const w = Math.max(Math.min(least, 96), Math.min(most, ...best.slice(1).map((row) => {
    const real = row.filter((id) => !empty(id)).length;
    return (width - row.slice(1).reduce((sum, id, i) => sum + space(row[i], id), 0) - LANE * (row.length - real)) / real;
  })));
  const half = (id) => (empty(id) ? LANE : w) / 2;
  const x = new Map(top.map((t) => [t.id, t.x]));
  const settle = (row, want) => {
    const step = (i) => half(row[i - 1]) + half(row[i]) + space(row[i - 1], row[i]);
    const right = [];
    const left = [];
    for (let i = 0; i < row.length; i++) right[i] = i ? Math.max(want[i], right[i - 1] + step(i)) : want[i];
    for (let i = row.length - 1; i >= 0; i--) left[i] = i < row.length - 1 ? Math.min(want[i], left[i + 1] - step(i + 1)) : want[i];
    const p = row.map((_, i) => (right[i] + left[i]) / 2);
    for (let i = 0; i < p.length; i++) p[i] = Math.max(p[i], i ? p[i - 1] + step(i) : half(row[i]));
    for (let i = p.length - 1; i >= 0; i--) p[i] = Math.min(p[i], i < p.length - 1 ? p[i + 1] - step(i + 1) : width - half(row[i]));
    row.forEach((id, i) => x.set(id, p[i]));
  };
  for (const row of best.slice(1)) settle(row, row.map(() => width / 2));
  const mean = (id, near) => {
    let sum = 0;
    let weight = 0;
    for (const n of near.get(id) || []) { const k = empty(n) ? 0.5 : 1; sum += x.get(n) * k; weight += k; }
    return weight ? sum / weight : null;
  };
  for (let pass = 0; pass < 24; pass++) {
    for (const row of best.slice(1)) {
      settle(row, row.map((id) => {
        const a = mean(id, up);
        const b = mean(id, down);
        return a === null ? b ?? x.get(id) : b === null ? a : (a + b) / 2;
      }));
    }
  }
  // 이웃끼리만 맞추면 전체가 한쪽으로 쏠릴 수 있으므로 통째로 가운데에 놓는다.
  const low = Math.min(...best.slice(1).flat().map((id) => x.get(id) - half(id)));
  const high = Math.max(...best.slice(1).flat().map((id) => x.get(id) + half(id)));
  for (const id of best.slice(1).flat()) x.set(id, x.get(id) + (width - low - high) / 2);
  return { rows: best.map((row) => row.filter((id) => !empty(id))), rowOf, x, via, w, crossings: least_ };
}
