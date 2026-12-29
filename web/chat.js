import { act, api, elapsed, h, icon, rich, STATUS, time } from './dom.js';
import { engineName, mark } from './marks.js';

const SHOWN = 30;
const LONG = 700;
const drafts = new Map(); // 닫아도 쓰던 글이 남는다

/** 그래프에서 노드를 누르면 뜨는 세션 창. 위는 그 세션이 받은 프롬프트와 한 일, 아래는 입력창이다. */
export function openChat({ dept: first, id, prompt, fileButton, onSettings, onClose }) {
  let dept = first;
  let all = false;
  let drawn = '';
  const draftKey = `${dept.id}/${id}`;
  const role = () => dept.roles.find((r) => r.id === id);
  const who = (from) => ({ boss: '사장', team: '팀 보고' })[from] || dept.roles.find((r) => r.id === from)?.name || from;

  const head = h('header');
  const log = h('div.term', { tabIndex: 0, role: 'log', 'aria-label': '세션 기록' });
  const input = h('textarea', { rows: 2, value: drafts.get(draftKey) || '', 'aria-label': '이 세션에 보낼 말', oninput: () => drafts.set(draftKey, input.value) });
  const note = h('p.hint');
  const sending = act(async () => {
    const text = input.value;
    if (!text.trim()) return;
    await api('POST', `/api/depts/${dept.id}/command`, { text, to: role().kind === 'master' ? undefined : id });
    if (input.value === text) { input.value = ''; drafts.delete(draftKey); }
    log.scrollTop = log.scrollHeight;
    input.focus();
  });
  const send = h('button.primary', { onclick: sending }, '보내기');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) send.click(); } });

  const box = h(`dialog.chat.k-${role().kind}`, { 'aria-label': `${role().name} 세션` }, head, log, h('footer', h('div.prompt', h('span', { 'aria-hidden': 'true' }, '❯'), input, send), note));
  const close = () => { document.body.append(document.getElementById('toast')); box.close(); box.remove(); onClose(); };
  box.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  // 글을 끌어 고르다 밖에서 놓은 것은 닫기로 보지 않는다.
  let outside = false;
  box.addEventListener('pointerdown', (e) => { outside = e.target === box; });
  box.addEventListener('click', (e) => { if (e.target === box && outside) close(); });

  const settings = h('button', { onclick: () => { close(); onSettings(id); } }, '세션 설정');
  const shut = h('button.icon', { onclick: close, 'aria-label': '닫기' }, icon('close'));
  const title = h('div.who');
  head.append(title, settings, shut);

  function draw() {
    const r = role();
    if (!r) { close(); return; }
    title.replaceChildren(mark(r.engine), h('h2', r.name), h(`em.${r.busy ? 'running' : 'idle'}`, r.busy ? '진행 중' : r.sessionId ? '쉬는 중' : '시작 전'),
      h('small.mono', [engineName(r.engine), r.model || r.activeModel, r.effort, r.sessionId && `세션 ${r.sessionId.slice(0, 8)}`].filter(Boolean).join(' · ')));
    input.placeholder = r.kind === 'master' ? '프롬프트 마스터에게 지시하기' : `${r.name}에게 직접 지시하기`;
    note.textContent = r.busy ? '지금 하는 일이 끝나면 이어서 처리합니다.' : dept.paused ? '부서가 멈춰 있습니다. 보내면 다시 움직입니다.' : r.kind === 'master' ? 'Enter로 보내고 Shift+Enter로 줄을 바꿉니다.' : 'Enter로 보냅니다. 결과는 프롬프트 마스터도 다음 턴에 압니다.';
    const list = dept.prompts.filter((p) => p.to === id && ['order', 'task', 'review'].includes(p.kind));
    const next = JSON.stringify([all, r.name, r.busy, dept.ask, list]);
    if (next === drawn) return; // 고른 글자와 펼친 글을 지키려고 바뀐 때만 다시 그린다
    drawn = next;
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const top = log.scrollTop;
    const open = new Set([...log.querySelectorAll('details[open]')].map((d) => d.dataset.id));
    const from = all ? 0 : Math.max(0, Math.min(list.length - SHOWN, prompt ? list.findIndex((p) => p.id === prompt) : Infinity));
    log.replaceChildren(
      ...(from > 0 ? [h('button', { onclick: () => { all = true; draw(); } }, `이전 ${from}건 보기`)] : []),
      ...(list.length ? [] : [h('p.hint', `아직 받은 프롬프트가 없습니다. ${r.brief}`)]),
      ...list.slice(from).map((p) => turn(p, r, open)));
    log.scrollTop = stick ? log.scrollHeight : top;
  }

  function turn(p, r, open) {
    const full = p.sent && p.sent !== p.text ? p.sent : '';
    const fold = (name, label, text) => h('details', { 'data-id': `${p.id}${name}`, open: open.has(`${p.id}${name}`) }, h('summary', label), h('pre', text));
    const steps = p.log.filter((l) => l.kind !== 'text' || (r.kind !== 'master' && l.text.trim() !== (p.result || '').trim()));
    return h(`section.turn.${p.status}`, { 'data-id': p.id },
      h(`div.in${p.from === 'boss' ? '.boss' : ''}`,
        h('small', h('b', who(p.from)), p.no && ` ${p.no}`, ` · ${time(p.at)}`, h('em', STATUS[p.status])),
        p.text.length > LONG ? [h('p', p.title), fold('t', '지시 전문', p.text)] : h('p.text', p.text),
        full && fold('s', '세션에 실제로 보낸 글', full)),
      steps.length > 0 && h('div.steps-log', steps.slice(-60).map((l) => h(`div.${l.kind}`, h('i', { 'aria-hidden': 'true' }, l.kind === 'text' ? '●' : l.kind === 'used-skill' ? '✦' : '$'), h('span', l.text.length > 600 ? `${l.text.slice(0, 600)}…` : l.text)))),
      p.result && h('div.out', rich(p.result)),
      r.kind === 'master' && dept.ask?.id === p.id && dept.ask.questions.length > 0 && h('div.asked', h('b', '사장에게 묻는 질문'), dept.ask.questions.map((q) => h('p', q.question))),
      p.error && h('pre.err', p.error),
      p.files.length > 0 && h('div.files', p.files.map((f) => fileButton(f))),
      p.status === 'running' && h('div.live', h('i', { 'aria-hidden': 'true' }), h('span', '일하는 중 · ', elapsed(p.startedAt || p.at))),
      p.kind === 'task' && ['queued', 'running'].includes(p.status) && h('button', { onclick: act(() => api('POST', `/api/depts/${dept.id}/cancel`, { promptId: p.id })) }, '이 작업 취소'));
  }

  document.body.append(box);
  box.showModal();
  draw();
  const target = prompt && log.querySelector(`[data-id="${prompt}"]`);
  if (target) { target.classList.add('here'); target.scrollIntoView({ block: 'start' }); } else log.scrollTop = log.scrollHeight;
  input.focus();
  return { id, close, update(next) { dept = next; draw(); } };
}
