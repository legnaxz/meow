/** 도면 그리기 도구. 치수선, 지시선, 중심선은 dimensional-drawing의 표기법을 따른다. */
const SVG = 'http://www.w3.org/2000/svg';
let serial = 0;

export function sheet() {
  const root = document.createElementNS(SVG, 'svg');
  root.setAttribute('aria-hidden', 'true');
  const n = ++serial;
  const add = (tag, attrs, parent = root) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) node.setAttribute(key, value);
    parent.append(node);
    return node;
  };
  const arrow = `url(#arrow${n})`;
  const kit = {
    arrowFor: (state) => `url(#arrow${n}-${state})`,
    root, add, arrow, hatch: `url(#hatch${n})`,
    clear() {
      root.replaceChildren();
      const defs = add('defs', {});
      for (const state of ['', '-queued', '-running', '-done', '-failed', '-cancelled']) {
        const marker = add('marker', { id: `arrow${n}${state}`, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' }, defs);
        add('path', { d: 'M0,1.7 L10,5 L0,8.3 z', class: `d-solid s${state}` }, marker);
      }
      const pattern = add('pattern', { id: `hatch${n}`, width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
      add('line', { x1: 0, y1: 0, x2: 0, y2: 5, class: 'd-hatch' }, pattern);
    },
    line: (x1, y1, x2, y2, cls) => add('line', { x1, y1, x2, y2, class: cls }),
    text(x, y, value, cls = 'd-text', anchor = 'middle') {
      const node = add('text', { x, y, class: cls, 'text-anchor': anchor });
      node.textContent = value;
      return node;
    },
    /** 가로 치수선. from은 연장선이 시작하는 높이. */
    dim(x1, x2, y, from, label) {
      for (const [x, start] of [[x1, from[0]], [x2, from[1]]]) kit.line(x, start - 5, x, y - 5, 'd-ext');
      add('line', { x1, y1: y, x2, y2: y, class: 'd-dim', 'marker-start': arrow, 'marker-end': arrow });
      kit.text((x1 + x2) / 2, y - 6, label);
    },
  };
  kit.clear();
  return kit;
}

/** 하네스를 이루는 층을 비스듬히 쌓아 보여 주는 분해도. */
export function exploded(layers) {
  const kit = sheet();
  const W = 340;
  const step = 46;
  const H = (layers.length - 1) * step + 60;
  kit.root.setAttribute('viewBox', `40 0 ${W - 40} ${H}`);
  kit.root.setAttribute('class', 'exploded');
  const corners = (y) => [[176, y + 26], [212, y], [330, y + 20], [294, y + 46]];
  const y = (i) => 6 + (layers.length - 1 - i) * step;
  for (const c of [0, 2]) kit.line(corners(0)[c][0], corners(y(layers.length - 1))[c][1], corners(0)[c][0], corners(y(0))[c][1], 'd-center');
  layers.forEach(([name, note, style], i) => {
    const points = corners(y(i));
    kit.add('polygon', { points: points.map((p) => p.join()).join(' '), class: `d-layer ${style || ''}` });
    if (style === 'hatched') kit.add('polygon', { points: points.map((p) => p.join()).join(' '), fill: kit.hatch });
    const [px, py] = points[0];
    kit.add('circle', { cx: px, cy: py, r: 2, class: 'd-solid' });
    kit.line(px, py, 156, py, 'd-dim');
    kit.text(150, py - 1, `L${i}  ${name}`, 'd-label', 'end');
    kit.text(150, py + 14, note, 'd-note', 'end');
  });
  return kit.root;
}
