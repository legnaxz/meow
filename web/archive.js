import { act, api, confirmBox, h, modal, toast } from './dom.js';

const STATE = {
  ok: '그대로 있음', newer: '보관 뒤 대화가 더 이어짐', repair: '원본이 사라져 사본으로 되돌림', changed: '보관한 때와 내용이 다름, 지금 파일을 씀',
  lost: '세션 파일 없음, 새 세션으로 시작', unknown: '이 CLI의 파일은 확인할 수 없음, 번호로 이어 봄',
};
const when = (at) => new Date(at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** 보관하기 전에 무엇이 저장되고 무엇이 꺼지는지 보여 준다. */
export function openArchive(company, done) {
  modal(`"${company.name}" 보관`, (close) => {
    const list = h('div.saved', h('p.hint', '탭과 세션을 확인하는 중입니다.'));
    const go = h('button.primary', { disabled: true }, '보관하기');
    go.addEventListener('click', act(async () => {
      go.textContent = '보관하는 중';
      try { await api('POST', `/api/companies/${company.id}/archive`); } finally { go.textContent = '보관하기'; }
      close();
      toast(`"${company.name}"을 보관했습니다. 왼쪽 아래 보관함에서 되살릴 수 있습니다.`);
      done();
    }));
    api('GET', `/api/companies/${company.id}/archive`).then((tabs) => {
      go.disabled = !tabs.length;
      list.replaceChildren(...(tabs.length ? tabs.map((t) => h('div.savedtab',
        h('b', t.name), h('small', t.dept ? '부서' : '일반 탭', t.running && ' · 일하는 중'),
        t.sessions.map((s) => h('p', `${s.who} · ${s.agent} 세션 ${s.id.slice(0, 8)}`, !s.saved && h('em', ' 세션 파일을 찾지 못해 번호만 저장'))),
        t.lost.map((x) => h('p.mono', h('em', '되살릴 수 없음: '), x)))) : [h('p.hint', '보관할 탭이 없습니다.')]));
    }, (error) => { list.replaceChildren(h('p.warn', error.message)); });
    return h('div.body',
      h('p', '탭, 창 배치, 부서 기록, 세션을 저장하고 확인한 뒤 herdr 스페이스를 닫습니다. 작업 폴더의 파일은 건드리지 않습니다.'),
      list,
      h('p.hint', '하던 일은 멈춘 채 저장되고, 되살린 뒤 계속하기를 누르면 이어집니다. 터미널에서 돌던 다른 프로그램은 꺼집니다.'),
      h('div.actions', h('button', { onclick: close }, '취소'), go));
  });
}

export function openArchives({ state, id, done }) {
  modal('보관함', (close) => {
    const box = h('div.body');
    const fail = (error) => box.replaceChildren(h('p.warn', error.message), h('div.actions', h('button', { onclick: list }, '목록으로')));

    async function list() {
      state = await api('GET', '/api/state');
      box.replaceChildren(...(state.archives.length ? state.archives.map((a) => h('div.savedtab.row',
        h('div', h('b', a.name), h('small', a.broken ? '보관 파일을 읽을 수 없음' : `${when(a.at)} · 탭 ${a.tabs.length}: ${a.tabs.join(', ')}`)),
        h('div.actions',
          h('button', { onclick: () => confirmBox('보관 지우기', `"${a.name}"의 부서 기록과 세션 사본을 지웁니다. 되돌릴 수 없습니다. 작업 폴더의 파일은 그대로 남습니다.`, '지우기', async () => { await api('DELETE', `/api/archives/${a.id}`); await list(); }) }, '지우기'),
          !a.broken && h('button.primary', { onclick: act(() => open(a.id)) }, '열기')))) : [h('p.hint', '보관한 스페이스가 없습니다. 왼쪽 목록에서 스페이스를 오른쪽 클릭하면 보관할 수 있습니다.')]));
    }

    async function open(archiveId) {
      box.replaceChildren(h('p.hint', '저장한 내용을 검증하는 중입니다.'));
      const a = await api('GET', `/api/archives/${archiveId}`).catch((e) => { fail(e); });
      if (!a) return;
      const picked = new Set(a.tabs.filter((t) => !t.problem).map((t) => t.id));
      const target = h('select', { 'aria-label': '되살릴 곳', onchange: draw }, h('option', { value: '' }, `원래 스페이스 (${a.name})`), state.companies.filter((c) => c.id !== a.companyId).map((c) => h('option', { value: c.id }, `다른 스페이스로 옮기기: ${c.name}`)));
      const go = h('button.primary', { onclick: act(async () => {
        const moving = Boolean(target.value);
        go.textContent = '되살리는 중';
        const r = await api('POST', `/api/archives/${a.id}/restore`, { tabs: [...picked], target: target.value || null }).finally(draw);
        finish(r, moving);
      }) });
      function draw() { go.textContent = `탭 ${picked.size}개 ${target.value ? '옮기기' : '되살리기'}`; go.disabled = !picked.size; }
      draw();
      const good = a.tabs.every((t) => !t.problem && !t.missing.length && t.sessions.every((s) => s.cli && ['ok', 'newer'].includes(s.state)));
      box.replaceChildren(
        h('p', h('b', a.name), ` · ${when(a.at)}에 보관`),
        h('p.hint', good ? '검증 결과 탭과 세션이 모두 온전합니다.' : '검증에서 달라진 점을 아래에 적었습니다.'),
        ...a.tabs.map((t) => h('div.savedtab',
          h('label.check', h('input', { type: 'checkbox', checked: picked.has(t.id), disabled: Boolean(t.problem), onchange: (e) => { if (e.target.checked) picked.add(t.id); else picked.delete(t.id); draw(); } }), h('b', t.name), h('small', t.dept ? '부서' : '일반 탭')),
          h('small.mono', t.cwd),
          t.problem ? h('p', h('em', t.problem)) : t.missing.map((dir) => h('p', h('em', '없는 폴더: '), dir)),
          t.sessions.map((s) => h('p', `${s.who} · ${s.agent} ${s.id.slice(0, 8)} · `, h(['ok', 'newer'].includes(s.state) ? 'span' : 'em', STATE[s.state]), !s.cli && h('em', ' · CLI 없음'))))),
        h('label', '되살릴 곳', target),
        h('div.actions', h('button', { onclick: act(list) }, '목록으로'), go));
    }

    function finish(r, moving) {
      box.replaceChildren(
        ...r.results.map((t) => h('div.savedtab', h('b', `${t.name}: ${t.ok ? '확인됨' : '확인 필요'}`), t.sessions !== undefined && h('small', `이어진 세션 ${t.sessions}개`), t.notes.map((n) => h('p', n)))),
        r.left > 0 && h('p.hint', `남은 탭 ${r.left}개는 보관함에 그대로 있습니다.`) || '',
        h('div.actions', r.left > 0 && h('button', { onclick: act(list) }, '보관함으로'), h('button.primary', { onclick: () => { close(); } }, '닫기')));
      toast(moving ? '탭을 옮겼습니다.' : '스페이스를 되살렸습니다.');
      if (r.companyId) done(r.companyId, r.results.find((t) => t.deptId)?.deptId);
    }

    (id ? open(id) : list()).catch(fail);
    return box;
  }, { wide: true });
}
