import { act, api, h, modal } from './dom.js';

const short = (p, home) => (p === home ? '~' : p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

/** 경로 입력칸과 찾기 버튼. 직접 적어도 되고 골라도 된다. */
export function folderField({ value = '', placeholder, required, start, onchange }) {
  const input = h('input', { value, placeholder, required, spellcheck: false, autocomplete: 'off', oninput: () => onchange?.(input.value, false) });
  const button = h('button', { type: 'button', onclick: () => pickFolder(input.value.trim() || start, (path) => { input.value = path; onchange?.(path, true); }) }, '폴더 찾기');
  return { input, node: h('span.pick', input, button) };
}

export function pickFolder(start, done) {
  modal('작업 폴더 찾기', (close) => {
    let view = null;
    let run = 0;
    let timer;
    const query = h('input', { type: 'search', placeholder: '폴더 이름으로 검색', 'aria-label': '폴더 이름으로 검색', oninput: () => { clearTimeout(timer); timer = setTimeout(find, 250); } });
    const hidden = h('input', { type: 'checkbox', onchange: () => go(view.path) });
    const shortcuts = h('nav.places', { 'aria-label': '바로 가기' });
    const crumbs = h('nav.crumbs', { 'aria-label': '현재 위치' });
    const list = h('div.folders');
    const status = h('p.hint', { role: 'status' });
    const chosen = h('p.mono');
    const choose = h('button.primary', { onclick: () => { close(); done(view.path); } }, '이 폴더 선택');
    const name = h('input', { placeholder: '새 폴더 이름', 'aria-label': '새 폴더 이름', maxLength: 200 });
    const make = h('form.make', { onsubmit: (e) => { e.preventDefault(); act(async () => { const r = await api('POST', '/api/folders', { parent: view.path, name: name.value }); name.value = ''; await go(r.path); })(); } }, name, h('button', '만들기'));

    const row = (f, where) => h('button.folder', { onclick: act(() => go(f.path)) }, h('b', f.name), f.git && h('i', 'git'), where && h('small', where));

    async function go(path) {
      clearTimeout(timer);
      const mine = ++run;
      const next = await api('GET', `/api/folders?path=${encodeURIComponent(path || '')}${hidden.checked ? '&hidden=1' : ''}`);
      if (mine !== run) return;
      view = next;
      query.value = '';
      const inside = view.path === view.home || view.path.startsWith(`${view.home}/`);
      const base = inside ? view.home : '/';
      let at = inside ? view.home : '';
      crumbs.replaceChildren(
        ...(inside ? [] : [h('button', { onclick: act(() => go('/')) }, '/')]),
        ...(inside ? [h('button', { onclick: act(() => go(base)) }, '~')] : []),
        ...view.path.slice(base.length).split('/').filter(Boolean).map((part) => { at += `/${part}`; const to = at; return h('button', { onclick: act(() => go(to)) }, part.normalize('NFC')); }));
      crumbs.lastChild.setAttribute('aria-current', 'location');
      crumbs.scrollLeft = crumbs.scrollWidth;
      list.replaceChildren(...(view.parent ? [h('button.folder.up', { onclick: act(() => go(view.parent)) }, '상위 폴더')] : []), ...view.entries.map((f) => row(f)));
      list.scrollTop = 0;
      status.textContent = view.problem || (view.entries.length ? '' : '하위 폴더가 없습니다.');
      chosen.textContent = short(view.path, view.home);
      choose.disabled = Boolean(view.problem);
    }

    async function find() {
      const q = query.value.trim();
      if (!view) return;
      if (!q) { go(view.path).catch((e) => { status.textContent = e.message; }); return; }
      const mine = ++run;
      choose.disabled = true; // 결과에서 하나를 열어야 무엇을 고르는지 분명하다.
      chosen.textContent = '';
      // 홈 안에서는 홈 전체를, 밖에서는 지금 폴더 아래를 찾는다.
      const root = view.path.startsWith(`${view.home}/`) || view.path === view.home ? view.home : view.path;
      status.textContent = `${short(root, view.home)} 아래에서 찾는 중입니다.`;
      try {
        const r = await api('GET', `/api/folders/search?q=${encodeURIComponent(q)}&root=${encodeURIComponent(root)}`);
        if (mine !== run) return;
        list.replaceChildren(...r.entries.map((f) => row(f, short(f.path.slice(0, f.path.lastIndexOf('/')) || '/', view.home))));
        list.scrollTop = 0;
        status.textContent = `${short(root, view.home)} 아래에서 ${r.entries.length ? `${r.entries.length}개를 찾았습니다.` : '찾지 못했습니다.'}${r.cut ? ' 폴더가 많아 일부만 찾았습니다. 이름을 더 적거나 가까운 폴더로 들어가 보세요.' : ''}`;
      } catch (error) { if (mine === run) status.textContent = error.message; }
    }

    api('GET', '/api/folders/places').then((r) => shortcuts.replaceChildren(...r.map((p) => h(`button${p.used ? '.used' : ''}`, { title: p.path, onclick: act(() => go(p.path)) }, p.label))), () => {});
    choose.disabled = true;
    go(start).catch((e) => { status.textContent = e.message; });
    return h('div.finder',
      h('div.body', query, shortcuts, crumbs, list, status),
      h('div.under', h('label.check', hidden, '숨긴 폴더 보기'), make),
      h('div.actions', chosen, h('button', { onclick: close }, '취소'), choose));
  }, { wide: true });
}
