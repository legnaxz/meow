import { askCard } from './ask.js';
import { act, api, DEPT_STATUS, h, time } from './dom.js';

let typed = ''; // 다른 화면에 다녀와도 쓰던 글이 남는다

/** 사장실. 한 줄로 바로 시키고, 모든 회사에서 올라온 결재할 것을 한곳에서 처리한다. */
export function officeView({ state, open, refresh, wizard, newCompany }) {
  const input = h('textarea', { rows: 2, value: typed, maxLength: 50000, 'aria-label': '시킬 일', placeholder: '짧은 질문이나 혼자 할 만한 일을 적어 주세요', oninput: () => { typed = input.value; } });
  const company = h('select', { 'aria-label': '회사', onchange: () => localStorage.setItem('meow-ask-company', company.value) });
  const engine = h('select', { 'aria-label': 'AI', onchange: () => localStorage.setItem('meow-ask-engine', engine.value) });
  const send = h('button.primary', { onclick: act(async () => {
    if (!input.value.trim()) { input.focus(); return; }
    const made = await api('POST', `/api/companies/${company.value}/ask`, { text: input.value, engine: engine.value });
    typed = input.value = '';
    open({ company: company.value, ...made });
  }) }, '시키기');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) send.click(); } });
  const hint = h('p.hint');
  const first = h('div.start');
  const lists = { asks: h('section'), stopped: h('section'), recent: h('section') };
  const root = h('section.office', h('div.inner', h('h1', '무엇을 시킬까요?'), first, lists.asks, lists.stopped, lists.recent));

  const fill = (select, items, saved) => {
    const key = JSON.stringify(items);
    if (select.dataset.key === key) return;
    select.dataset.key = key;
    const now = select.value || saved;
    select.replaceChildren(...items.map(([value, label]) => h('option', { value, selected: value === now }, label)));
  };
  const once = (box, key, draw) => { const k = JSON.stringify(key); if (box.dataset.key !== k) { box.dataset.key = k; box.replaceChildren(...draw().filter(Boolean)); } };
  const row = (w, note) => h('button.job-row', { 'data-k': `row-${w.work}`, onclick: () => open(w) }, h('b', w.title), h('small', w.place), note);

  return {
    root, input,
    update(data) {
      const ready = state.engines.filter((e) => e.ok);
      once(first, [state.companies.length > 0, ready.length > 0], () => (state.companies.length
        ? [h('div.composer', input, h('div', company, engine, send)), hint]
        : [h('p', '회사 하나가 작업 폴더 하나를 맡습니다. 회사를 만들면 여기서 바로 일을 시킬 수 있습니다.'), h('button.primary', { onclick: newCompany }, '새 회사')]));
      fill(company, state.companies.map((c) => [c.id, c.name]), localStorage.getItem('meow-ask-company'));
      fill(engine, (ready.length ? ready : state.engines).map((e) => [e.id, e.label]), localStorage.getItem('meow-ask-engine'));
      hint.replaceChildren(ready.length ? 'AI 하나가 그 회사의 폴더에서 혼자 합니다. 여럿이 나눠 할 일이면 ' : 'Claude Code, Codex, Antigravity 중 하나를 설치하고 로그인해야 합니다. ', ready.length ? h('button.link', { onclick: () => wizard(state.companies.find((c) => c.id === company.value)) }, '부서를 만드세요') : '');
      once(lists.asks, data.asks.map((w) => [w.work, w.ask, w.title, w.place]), () => (data.asks.length ? [h('h2', `답할 것 ${data.asks.length}`), ...data.asks.map((w) => h('div.asked-by',
        h('button.link', { 'data-k': `ask-${w.work}`, onclick: () => open(w) }, h('b', w.title), h('small', w.place)),
        askCard({ ask: w.ask, lead: w.lead, send: async (text) => { await api('POST', `/api/depts/${w.dept}/command`, { work: w.work, text }); await refresh(); },
          retell: () => api('POST', `/api/depts/${w.dept}/command`, { work: w.work, text: '방금 나에게 물어본 것만 questions에 다시 정리해라. 내가 보고를 읽지 않았다고 생각하고 쉬운 말로 쓰고, 고를 수 있는 답을 함께 적어라. 새 작업은 시키지 마라.' }) })))] : []));
      once(lists.stopped, data.stopped.map((w) => [w.work, w.title, w.place, w.reason]), () => (data.stopped.length ? [h('h2', `멈춘 작업 ${data.stopped.length}`), ...data.stopped.map((w) => h('div.stopped', row(w, h('p', w.reason)),
        h('button', { onclick: act(async () => { await api('POST', `/api/depts/${w.dept}/resume`, { work: w.work }); await refresh(); }) }, '계속하기')))] : []));
      once(lists.recent, data.recent, () => (data.recent.length ? [h('h2', '최근 작업'), ...data.recent.map((w) => row(w, [h(`em.state.${w.status}`, DEPT_STATUS[w.status]), h('time', time(w.at))]))] : []));
    },
  };
}
