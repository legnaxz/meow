import { act, api, h, icon } from './dom.js';

const opened = new Map(); // 부서 → 펼친 폴더

/** 작업 폴더를 나무 모양으로 보여 주는 세로 칸. 폴더는 펼칠 때 읽는다. */
export function fileTree(deptId, { onFile, onHide }) {
  let base = ''; // 부서 폴더는 빈 문자열, 폴더가 다른 팀원은 전체 경로
  const open = opened.get(deptId) || new Set(['']);
  opened.set(deptId, open);
  const dirs = new Map();
  let changed = new Map();
  let stamp = '';
  const tree = h('div.tree', { role: 'tree', 'aria-label': '작업 폴더' });
  const hidden = h('input', { type: 'checkbox', onchange: () => load() });
  const pick = h('select', { 'aria-label': '작업 폴더 고르기', hidden: true, onchange: () => { base = pick.value; open.add(base); load(); } });
  const root = h('aside.files-pane', { 'aria-label': '파일 탐색기' },
    h('header', h('b', '파일'), h('button.icon', { onclick: act(load), 'aria-label': '파일 다시 읽기', title: '다시 읽기' }, icon('refresh')), h('button.icon', { onclick: onHide, 'aria-label': '파일 탐색기 숨기기', title: '숨기기' }, icon('close'))),
    pick, tree, h('label.check', hidden, '숨긴 파일 보기'));

  const read = async (path) => { dirs.set(path, await api('GET', `/api/depts/${deptId}/files?path=${encodeURIComponent(path)}${hidden.checked ? '&hidden=1' : ''}`)); };
  async function load() {
    await Promise.all([...open].map((path) => read(path).catch((error) => { if (path !== base) { open.delete(path); dirs.delete(path); } else dirs.set(path, { entries: [], error: error.message }); })));
    draw();
  }

  function draw() {
    const top = tree.scrollTop;
    const focused = tree.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    const rows = [];
    const level = (path, depth) => {
      const dir = dirs.get(path);
      if (!dir) return;
      if (dir.error) rows.push(h('p.hint', dir.error));
      if (!dir.entries.length && !dir.error) rows.push(h('p.hint', { style: `padding-left:${12 + depth * 14}px` }, '비어 있음'));
      for (const e of dir.entries) {
        const isOpen = open.has(e.path);
        const mark = e.folder ? !isOpen && [...changed.keys()].some((f) => f.startsWith(`${e.path}/`)) : changed.has(e.path);
        const row = h(`button${e.folder ? '.dir' : ''}`, {
          role: 'treeitem', 'aria-level': String(depth + 1), 'aria-expanded': e.folder ? String(isOpen) : null, style: `padding-left:${12 + depth * 14}px`,
          title: changed.has(e.path) ? `${e.path} · ${changed.get(e.path)}이(가) 바꿈` : e.path,
          onclick: act(async () => {
            if (!e.folder) return onFile(e.path);
            if (isOpen) open.delete(e.path); else { await read(e.path); open.add(e.path); }
            draw();
          }),
        }, h('span', e.folder ? (isOpen ? '▾ ' : '▸ ') : '', e.name), mark && h('i', { title: '팀이 바꾼 파일' }));
        row.dataset.path = e.path;
        rows.push(row);
        if (e.folder && isOpen) level(e.path, depth + 1);
      }
      if (dir.cut) rows.push(h('p.hint', '앞의 1,000개만 보여 줍니다.'));
    };
    level(base, 0);
    tree.replaceChildren(...rows);
    tree.scrollTop = top;
    if (focused) [...tree.children].find((n) => n.dataset.path === focused)?.focus();
  }

  return {
    root,
    /** 팀이 파일을 바꿨거나 작업이 끝났으면 다시 읽는다. */
    update(dept) {
      changed = new Map();
      for (const p of dept.prompts) for (const f of p.files) changed.set(f, dept.roles.find((r) => r.id === p.to)?.name || p.to);
      const roots = dept.roots.map((path, i) => [i ? path : '', `${path.split('/').pop()} · ${i ? dept.roles.filter((r) => r.cwd === path).map((r) => r.name).join(', ') : '부서 폴더'}`]);
      if (!roots.some(([path]) => path === base)) base = '';
      pick.replaceChildren(...roots.map(([path, label]) => h('option', { value: path, selected: path === base }, label)));
      pick.hidden = roots.length < 2;
      const next = `${dept.roots.join('\n')} ${dept.prompts.filter((p) => p.endedAt).length} ${[...changed.keys()].join('\n')}`;
      if (next !== stamp) { stamp = next; load(); }
    },
  };
}
