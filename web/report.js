import { act, brief, elapsed, h, rich, time } from './dom.js';

const OUTCOME = { working: '중간 보고', done: '완료 보고', ask: '질문' };
const PAST = 30;

const badge = (p, dept) => !(dept.solo && p.outcome === 'done') && OUTCOME[p.outcome] && h(`em.${dept.ask?.id === p.id ? 'waiting' : p.outcome === 'done' ? 'done' : 'idle'}`, OUTCOME[p.outcome]);
const mine = (p) => p.kind === 'order' && h('div.mine', h('small', '내 지시'), h('p', p.text));

/** 메인 화면의 보고. 새 보고가 맨 위에 있고, 지난 보고는 한 줄로 접혀 있다. */
export function reports(dept, { lead, open, fileButton }) {
  const talk = dept.prompts.filter((p) => ['order', 'review'].includes(p.kind)).reverse();
  const done = talk.filter((p) => p.result);
  const [last, ...past] = done;
  const sent = talk.filter((p) => p.kind === 'order' && !p.result && ['queued', 'running'].includes(p.status));
  return [
    ...sent.map((p) => h('div.sent', h('small', `내 지시 · ${dept.paused ? '멈춰 있음' : p.status === 'running' ? (dept.solo ? '일하는 중' : '계획을 세우는 중') : '차례를 기다리는 중'}`, p.status === 'running' && [' · ', elapsed(p.startedAt || p.at)]), h('p', p.text), dept.solo && p.status === 'running' && lead.activity && h('small.doing', lead.activity))),
    last ? latest(last, dept, fileButton) : !sent.length && h('article.say', h('header', h('h2', dept.solo ? '답' : '보고')), h('p.hint', dept.solo ? '아직 답이 없습니다.' : '아직 보고가 없습니다. 아래에서 첫 지시를 보내면 계획과 결과가 여기에 올라옵니다.')),
    past.length > 0 && h('section.past', h('h2', dept.solo ? '지난 답' : '지난 보고'), past.slice(0, PAST).map((p) => {
      const box = h('details', { open: open.has(p.id), ontoggle: () => { if (box.open) open.add(p.id); else open.delete(p.id); } },
        h('summary', { 'data-k': `report-${p.id}` }, h('time', time(p.endedAt || p.at)), h('span', brief(p.result)), badge(p, dept)), mine(p), rich(p.result));
      return box;
    }), past.length > PAST && h('p.hint', `더 오래된 보고 ${past.length - PAST}건은 ${dept.solo ? '위의 과정 보기를' : `조직도에서 ${lead.name} 세션을`} 누르면 볼 수 있습니다.`)),
  ].filter(Boolean);
}

/** 넓은 화면에서는 전부, 좁은 화면에서는 앞부분만 보이고 펼칠 수 있다. */
function latest(p, dept, fileButton) {
  const body = rich(p.result);
  const more = h('button.link', { hidden: true, 'data-k': 'report-more', 'aria-expanded': 'false', onclick: () => { const on = box.classList.toggle('open'); more.textContent = on ? '접기' : '전체 보기'; more.setAttribute('aria-expanded', String(on)); } }, '전체 보기');
  const box = h('article.say', h('header', h('h2', dept.solo ? '최근 답' : '최근 보고'), badge(p, dept), h('time', time(p.endedAt || p.at))), body, more, dept.solo && p.files.length > 0 && h('div.files', p.files.map((f) => fileButton(f))), mine(p),
    dept.status === 'waiting' && !dept.ask && h('p.hint', '물어본 것은 없습니다. 이어서 할 일을 지시해 주세요.'));
  new ResizeObserver(() => {
    if (box.classList.contains('open')) return;
    const long = body.scrollHeight > body.clientHeight + 4;
    more.hidden = !long;
    box.classList.toggle('long', long);
  }).observe(body);
  return box;
}

const STEP = { todo: '예정', doing: '진행 중', done: '완료' };

/** PL/PM이 이끄는 프로젝트의 현황판: 단계, 완료 기준, 위험, 결과물. */
export function board(dept, { lead, fileButton, onRequest }) {
  const project = dept.project;
  const files = dept.deliverables;
  const results = files.length > 0 && [h('h3', '결과물'), h('div.files', files.slice(-5).reverse().map((f) => fileButton(f))), files.length > 5 && h('details', h('summary', `이전 결과물 ${files.length - 5}개`), h('div.files', files.slice(0, -5).reverse().map((f) => fileButton(f))))];
  if (!project) {
    const quiet = !dept.paused && dept.status !== 'running' && dept.prompts.some((p) => p.kind === 'order');
    return [h('header', h('h2', '작업 현황')),
      h('p.hint', `${lead.name}의 다음 보고부터 단계, 완료 기준, 위험이 여기에 정리됩니다.`),
      quiet && h('button', { onclick: act(onRequest) }, '지금 정리해 달라고 하기'), results];
  }
  const { now, doneWhen = [], steps = [], risks = [] } = project;
  const passed = steps.filter((s) => s.state === 'done').length;
  return [
    h('header', h('h2', '작업 현황'), steps.length > 0 && h('small', `${steps.length}단계 중 ${passed}단계 완료`)),
    project.stale && h('p.stale', `부서의 목표가 바뀌었습니다. ${lead.name}의 다음 보고에서 계획을 맞춥니다.`),
    now && h('p.now', now),
    steps.length > 0 && h('ol.steps-of', { 'aria-label': '단계' }, steps.map((s) => h(`li.${s.state}`, h('b', s.title), h('em', STEP[s.state]), s.note && h('small', s.note)))),
    risks.length > 0 && [h('h3', `위험 ${risks.length}`), h('ul.risks', risks.map((r) => h('li', h('b', r.risk), r.plan && h('small', r.plan))))],
    doneWhen.length > 0 && [h('h3', '완료 기준'), h('ul.goals', doneWhen.map((x) => h('li', x)))],
    results,
  ];
}
