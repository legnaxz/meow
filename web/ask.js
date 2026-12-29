import { act, h, rich } from './dom.js';

const drafts = new Map(); // 다른 탭에 다녀와도 고르던 답이 남는다

/** 프롬프트 마스터가 사장에게 묻는 것만 모은 카드. 고르거나 적어서 여기서 바로 답한다. */
export function askCard({ ask, say, send, retell }) {
  const { questions, guessed } = ask;
  if (!drafts.has(ask.id)) drafts.set(ask.id, questions.map(() => ({ picked: '', typed: '' })));
  const answers = drafts.get(ask.id);
  const free = !questions.length;
  if (free && !answers.length) answers.push({ picked: '', typed: '' });
  const answerOf = (a) => [a.picked, a.typed.trim()].filter(Boolean).join('. ');

  const submit = act(async () => {
    if (!answers.some(answerOf)) throw new Error('답을 고르거나 적어 주세요.');
    await send(free ? answerOf(answers[0]) : `물어본 것에 대한 답이다.\n\n${questions.map((q, i) => `${i + 1}. ${q.question}\n답: ${answerOf(answers[i]) || '아직 답하지 않음'}`).join('\n\n')}`);
    drafts.delete(ask.id);
  });
  const button = h('button.primary', { onclick: submit }, '답 보내기');

  const field = (a, label, choices) => h('textarea', {
    rows: 1, value: a.typed, 'aria-label': label, placeholder: choices ? '덧붙이거나 직접 적기…' : '답 적기…',
    oninput: (e) => { a.typed = e.target.value; },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!button.disabled) button.click(); } },
  });
  const item = (q, i) => {
    const a = answers[i];
    const chips = q.options.map((o) => h('button.choice', { 'aria-pressed': String(a.picked === o), onclick: () => { a.picked = a.picked === o ? '' : o; chips.forEach((c, n) => c.setAttribute('aria-pressed', String(q.options[n] === a.picked))); } }, o));
    return h('li', h('h3', q.question), chips.length > 0 && h('div.choices', { role: 'group', 'aria-label': q.question }, chips), field(a, `${q.question} 답`, chips.length > 0));
  };

  return h('section.ask', { 'aria-label': '사장에게 묻는 질문' },
    h('header', h('h2', free ? '프롬프트 마스터가 답을 기다립니다' : questions.length > 1 ? `답이 필요한 질문 ${questions.length}개` : '답이 필요한 질문'), h('small', '프롬프트 마스터가 물었습니다')),
    free ? [rich(say), field(answers[0], '답', false)] : h(`ol${questions.length > 1 ? '.many' : ''}`, questions.map(item)),
    h('footer',
      !free && say && h('details', h('summary', '왜 묻는지 보기'), rich(say)),
      guessed && h('button', { onclick: act(retell) }, '질문만 다시 정리시키기'), button));
}
