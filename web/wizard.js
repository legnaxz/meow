import { act, api, h, modal } from './dom.js';

const STEPS = ['목표', '팀', '하네스', '스킬'];

export function openCompany({ herdr, done }) {
  modal('새 회사', (close) => {
    const name = h('input', { required: true, maxLength: 80, placeholder: '예: 고양이 상점' });
    const cwd = h('input', { required: true, placeholder: '~/projects/shop', spellcheck: false });
    const make = h('input', { type: 'checkbox', checked: true });
    const submit = h('button.primary', '회사 만들기');
    return h('form.body', {
      onsubmit: async (event) => {
        event.preventDefault();
        await act(async () => { const r = await api('POST', '/api/companies', { name: name.value, cwd: cwd.value, createFolder: make.checked }); close(); done(r.id); })({ currentTarget: submit });
      },
    },
    h('label', '회사 이름', name), h('label', '작업 폴더', cwd), h('label.check', make, '폴더가 없으면 만들기'),
    h('p.hint', herdr ? 'herdr에도 같은 이름의 스페이스가 생깁니다.' : 'herdr와 연결되어 있지 않아 이 화면에만 만들어집니다.'),
    h('div.actions', submit));
  });
}

/** 새 탭 세팅 마법사. tab이 있으면 herdr에서 먼저 만들어진 탭을 부서로 세팅한다. */
export function openWizard({ state, company, tab, done }) {
  const ready = state.engines.filter((e) => e.ok).map((e) => e.id);
  const first = ready[0] || 'claude';
  const draft = {
    name: tab && !/^\d+$/.test(tab.label) ? tab.label : '', goal: '', cwd: '', start: true,
    roles: state.presets.roles.map((r) => ({ ...r, id: r.kind, engine: first, model: '', enabled: true })),
    rules: state.presets.rules.map((text) => ({ text, on: true })),
    skills: {},
  };
  let step = 0;
  let skills = null;

  return modal(tab ? `"${tab.label}" 탭 세팅` : '새 부서', (close) => {
    const box = h('div.wizard');
    const show = () => {
      const page = [goal, team, rules, skill][step]();
      const nextButton = h('button.primary', {
        onclick: act(async () => {
          if (step === 0 && !draft.name.trim()) throw new Error('부서 이름을 적어 주세요.');
          if (step === 0 && !draft.goal.trim()) throw new Error('목표를 적어 주세요.');
          if (step === 1 && !draft.roles.some((r) => r.kind !== 'master' && r.enabled)) throw new Error('팀원을 한 명 이상 골라 주세요.');
          if (step < 3) { step += 1; show(); return; }
          const r = await api('POST', '/api/depts', { ...draft, companyId: company.id, herdrTabId: tab?.id, createFolder: true });
          close();
          done(r.id);
        }),
      }, step < 3 ? '다음' : draft.start ? '만들고 시작' : '부서 만들기');
      box.replaceChildren(
        h('ol.steps', STEPS.map((s, i) => h(`li${i === step ? '.on' : i < step ? '.past' : ''}`, { 'aria-current': i === step ? 'step' : null }, `${i + 1} ${s}`))),
        h('div.body', page),
        h('div.actions', step > 0 && h('button', { onclick: () => { step -= 1; show(); } }, '이전'), nextButton),
      );
      box.querySelector('input,textarea')?.focus();
    };

    const bind = (object, key) => ({ value: object[key], oninput: (e) => { object[key] = e.target.value; } });

    const goal = () => [
      h('label', '부서 이름', h('input', { ...bind(draft, 'name'), maxLength: 80, placeholder: '예: 출시 TF' })),
      h('label', '이 부서의 목표 하나', h('textarea', { ...bind(draft, 'goal'), rows: 5, placeholder: '무엇이 되면 끝인지 적어 주세요.' })),
      h('label', '작업 폴더', h('input', { ...bind(draft, 'cwd'), placeholder: `${company.cwd} (회사 폴더)`, spellcheck: false })),
      h('p.hint', '비워 두면 회사 폴더를 함께 씁니다. 다른 부서와 같은 파일을 고칠 수 있다면 폴더를 나누세요.'),
    ];

    const team = () => [
      !ready.length && h('p.warn', 'Claude Code나 Codex를 찾지 못했습니다. 부서는 만들 수 있지만 설치하고 로그인해야 일을 시작합니다.'),
      draft.roles.map((r) => roleRow(r)),
      h('button', { onclick: () => { draft.roles.push({ kind: 'custom', id: `custom${Date.now() % 1e6}`, name: '새 팀원', brief: '맡을 일을 적어 주세요.', perm: 'edit', engine: first, model: '', enabled: true }); show(); } }, '팀원 추가'),
    ];

    const roleRow = (r) => h(`fieldset.role${r.enabled ? '' : '.off'}`,
      h('div.line',
        h('label.check', h('input', { type: 'checkbox', checked: r.enabled, disabled: r.required, onchange: (e) => { r.enabled = e.target.checked; show(); } }), h('b', r.name)),
        r.enabled && roleControls(state, r)),
      r.enabled && h('details', h('summary', '맡은 일'), r.kind === 'custom' && h('input', { ...bind(r, 'name'), maxLength: 40, 'aria-label': '팀원 이름' }), h('textarea', { ...bind(r, 'brief'), rows: 3, 'aria-label': `${r.name}이 맡은 일` })));

    const rules = () => [
      h('p.hint', '여기 적은 규칙은 이 탭의 모든 세션에 들어갑니다. 만든 뒤에도 언제든 바꿀 수 있습니다.'),
      ruleEditor(draft.rules),
    ];

    const skill = () => {
      const list = h('div', '스킬을 찾는 중입니다.');
      const fill = () => list.replaceChildren(skillPicker(skills, draft.skills));
      if (skills) fill();
      else api('GET', `/api/skills?company=${company.id}`).then((r) => { skills = r; fill(); }, (e) => { list.textContent = e.message; });
      return [
        h('label.check', h('input', { type: 'checkbox', checked: draft.start, onchange: (e) => { draft.start = e.target.checked; show(); } }), '만들자마자 목표를 프롬프트 마스터에게 전달'),
        list,
      ];
    };
    show();
    return box;
  }, { wide: true });
}

export function roleControls(state, r) {
  const select = (key, options, label) => h('select', { 'aria-label': `${r.name} ${label}`, onchange: (e) => { r[key] = e.target.value; } }, options.map(([v, t]) => h('option', { value: v, selected: r[key] === v }, t)));
  return h('div.controls',
    select('engine', state.engines.map((e) => [e.id, `${e.id === 'claude' ? 'Claude Code' : 'Codex'}${e.ok ? '' : ' (없음)'}`]), '엔진'),
    h('input.model', { value: r.model || '', placeholder: '모델 (기본값)', 'aria-label': `${r.name} 모델`, spellcheck: false, oninput: (e) => { r.model = e.target.value; } }),
    select('perm', Object.entries(state.presets.perms), '권한'));
}

export function ruleEditor(rules, changed = () => {}) {
  const box = h('div.rules');
  const draw = (focusLast) => {
    box.replaceChildren(
      ...rules.map((r, i) => h(`div.rule${r.on ? '' : '.off'}`,
        h('input', { type: 'checkbox', checked: r.on, 'aria-label': '규칙 사용', onchange: (e) => { r.on = e.target.checked; changed(); draw(); } }),
        h('textarea', { value: r.text, rows: 1, 'aria-label': `규칙 ${i + 1}`, oninput: (e) => { r.text = e.target.value; changed(); } }),
        h('button.icon', { 'aria-label': '규칙 지우기', onclick: () => { rules.splice(i, 1); changed(); draw(); } }, '✕'))),
      h('button', { onclick: () => { rules.push({ text: '', on: true }); changed(); draw(true); } }, '규칙 추가'));
    if (focusLast) [...box.querySelectorAll('textarea')].pop()?.focus();
  };
  draw();
  return box;
}

export function skillPicker(skills, choices, changed = () => {}) {
  if (!skills.length) return h('p.hint', '찾은 스킬이 없습니다. ~/.claude/skills, ~/.agents/skills, ~/.codex/skills와 작업 폴더를 살펴봤습니다.');
  const isOn = (s) => choices[s.key] ?? s.defaultOn;
  const set = (s, on) => { if (on === s.defaultOn) delete choices[s.key]; else choices[s.key] = on; };
  const list = h('div.skills');
  const count = h('span.hint');
  let query = '';
  const shown = () => skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(query));
  const tally = () => { count.textContent = `${skills.length}개 중 ${skills.filter(isOn).length}개 켜짐`; };
  const draw = () => {
    list.replaceChildren(...shown().map((s) => h('label.skill',
      h('input', { type: 'checkbox', checked: isOn(s), onchange: (e) => { set(s, e.target.checked); changed(); tally(); } }),
      h('span', h('b', s.name), h('small', s.sourceLabel), h('p', s.description)))));
    tally();
  };
  const all = (on) => () => { shown().forEach((s) => set(s, on)); changed(); draw(); };
  draw();
  return h('div', h('div.line', h('input', { type: 'search', placeholder: '스킬 찾기', 'aria-label': '스킬 찾기', oninput: (e) => { query = e.target.value.toLowerCase(); draw(); } }), h('button', { onclick: all(true) }, '모두 켜기'), h('button', { onclick: all(false) }, '모두 끄기')), count, list);
}
