import { act, api, h, icon, modal } from './dom.js';
import { folderField } from './folders.js';
import { mark } from './marks.js';

const STEPS = ['목표', '팀', '하네스', '스킬'];

export function openCompany({ herdr, done }) {
  modal('새 회사', (close) => {
    const name = h('input', { required: true, maxLength: 80, placeholder: '예: 고양이 상점' });
    // 이름을 아직 안 적었으면 고른 폴더 이름을 넣어 준다.
    const cwd = folderField({ required: true, placeholder: '~/projects/shop', onchange: (path, picked) => { if (picked && !name.value.trim()) name.value = path.split('/').pop().normalize('NFC').slice(0, 80); } });
    const make = h('input', { type: 'checkbox', checked: true });
    const submit = h('button.primary', '회사 만들기');
    return h('form.body', {
      onsubmit: async (event) => {
        event.preventDefault();
        await act(async () => { const r = await api('POST', '/api/companies', { name: name.value, cwd: cwd.input.value, createFolder: make.checked }); close(); done(r.id); })({ currentTarget: submit });
      },
    },
    h('label', '회사 이름', name), h('label', '작업 폴더', cwd.node), h('label.check', make, '폴더가 없으면 만들기'),
    h('p.hint', herdr ? 'herdr에도 같은 이름의 스페이스가 생깁니다.' : 'herdr와 연결되어 있지 않아 이 화면에만 만들어집니다.'),
    h('div.actions', submit));
  });
}

/** 새 탭 세팅 마법사. tab이 있으면 herdr에서 먼저 만들어진 탭을 부서로 세팅한다. */
export function openWizard({ state, company, tab, done }) {
  const ready = state.engines.filter((e) => e.ok).map((e) => e.id);
  const first = ready[0] || 'claude';
  const draft = {
    name: tab && !/^\d+$/.test(tab.label) ? tab.label : '', goal: '', start: true,
    cwd: tab?.cwd && tab.cwd !== company.cwd ? tab.cwd : '', // 있던 탭이면 그 탭의 폴더에서 이어서 일한다
    roles: [
      ...state.presets.roles.map((r) => ({ ...r, id: r.kind, engine: first, model: '', effort: '', speed: '', enabled: true })),
      ...(tab?.sessions || []).filter((s) => !s.problem).map((s, i) => ({
        kind: 'custom', id: `open${i + 1}`, name: s.name || `${s.cwd.split('/').pop()} 세션`.slice(0, 40), brief: '이 터미널에서 하던 일을 이어서 맡는다.',
        engine: s.agent, model: '', effort: '', speed: '', perm: 'edit', enabled: true, paneId: s.paneId, open: s,
      })),
    ],
    rules: state.presets.rules.map((text) => ({ text, on: true })),
    skills: {},
  };
  const every = { name: '전체', engine: first, model: '', effort: '', speed: '' };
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
      const at = box.dataset.step === String(step) ? box.querySelector('.body')?.scrollTop : 0;
      const moved = box.dataset.step !== String(step);
      box.dataset.step = step;
      box.replaceChildren(
        h('ol.steps', STEPS.map((s, i) => h(`li${i === step ? '.on' : i < step ? '.past' : ''}`, { 'aria-current': i === step ? 'step' : null }, `${i + 1} ${s}`))),
        h('div.body', page),
        h('div.actions', step > 0 && h('button', { onclick: () => { step -= 1; show(); } }, '이전'), nextButton),
      );
      if (moved) box.querySelector('.body input, .body textarea, .body select')?.focus();
      box.querySelector('.body').scrollTop = at || 0;
    };

    const bind = (object, key) => ({ value: object[key], oninput: (e) => { object[key] = e.target.value; } });

    const goal = () => [
      h('label', '부서 이름', h('input', { ...bind(draft, 'name'), maxLength: 80, placeholder: '예: 출시 TF' })),
      h('label', '이 부서의 목표 하나', h('textarea', { ...bind(draft, 'goal'), rows: 5, placeholder: '무엇이 되면 끝인지 적어 주세요.' })),
      h('label', '작업 폴더', folderField({ value: draft.cwd, placeholder: `${company.cwd || '~'} (회사 폴더)`, start: company.cwd, onchange: (path) => { draft.cwd = path; skills = null; } }).node),
      h('p.hint', '비워 두면 회사 폴더를 함께 씁니다. 다른 부서와 같은 파일을 고칠 수 있다면 폴더를 나누세요.'),
    ];

    const team = () => [
      !ready.length && h('p.warn', 'Claude Code, Codex, Antigravity를 찾지 못했습니다. 부서는 만들 수 있지만 설치하고 로그인해야 일을 시작합니다.'),
      h('div.role.every', h('b', '모두 한 번에'), roleControls(state, every, () => {
        for (const r of draft.roles.filter((x) => !x.open)) { const { engine, model, effort, speed } = every; Object.assign(r, { engine, model, effort, speed }); }
        show();
      }, { perm: false })),
      draft.roles.filter((r) => !r.open).map((r) => roleRow(r)),
      tab?.sessions?.length > 0 && [
        h('h3', '이 탭에 열려 있던 세션'),
        h('p.hint', '고른 세션은 지금 폴더와 대화 그대로 팀원이 됩니다. 같은 대화가 두 곳에서 갈라지지 않도록 터미널에 떠 있는 쪽은 꺼집니다.'),
        draft.roles.filter((r) => r.open).map((r) => roleRow(r)),
        tab.sessions.filter((s) => s.problem).map((s) => h('p.hint', `${s.agent} (${s.cwd}): ${s.problem}`)),
      ],
      h('p.hint', '기본값으로 두면 각 CLI에 설정된 모델과 effort를 그대로 씁니다.'),
      h('button', { onclick: () => { draft.roles.push({ kind: 'custom', id: `custom${Date.now() % 1e6}`, name: '새 팀원', brief: '맡을 일을 적어 주세요.', perm: 'edit', engine: first, model: '', effort: '', speed: '', enabled: true }); show(); } }, '팀원 추가'),
    ];

    const badge = (r) => { r.badge = h('span.badge', mark(r.engine, true)); return r.badge; };
    const roleRow = (r) => h(`fieldset.role${r.enabled ? '' : '.off'}`,
      h('label.check', h('input', { type: 'checkbox', checked: r.enabled, disabled: r.required, onchange: (e) => { r.enabled = e.target.checked; show(); } }), h('b', r.name), badge(r)),
      r.open && h('p.mono.hint', `${r.engine} 세션 ${r.open.session} · ${r.open.cwd}`),
      r.enabled && roleControls(state, r, () => r.badge?.replaceChildren(mark(r.engine, true)), { engine: !r.open }),
      r.enabled && h('details', h('summary', r.open ? '이름과 맡은 일' : '맡은 일과 폴더'), r.kind === 'custom' && h('input', { ...bind(r, 'name'), maxLength: 40, 'aria-label': '팀원 이름' }), h('textarea', { ...bind(r, 'brief'), rows: 3, 'aria-label': `${r.name}이 맡은 일` }),
        !r.open && r.kind !== 'master' && h('label', '따로 쓸 작업 폴더', folderField({ value: r.cwd || '', placeholder: '비워 두면 부서 폴더', start: draft.cwd || company.cwd, onchange: (path) => { r.cwd = path.trim(); skills = null; } }).node)));

    const rules = () => [
      h('p.hint', '여기 적은 규칙은 이 탭의 모든 세션에 들어갑니다. 만든 뒤에도 언제든 바꿀 수 있습니다.'),
      ruleEditor(draft.rules),
    ];

    const skill = () => {
      const list = h('div', '스킬을 찾는 중입니다.');
      const fill = () => list.replaceChildren(skillPicker(skills, draft.skills));
      if (skills) fill();
      else api('GET', `/api/skills?company=${company.id}&cwd=${encodeURIComponent(draft.cwd.trim())}${draft.roles.filter((r) => r.enabled && (r.open?.cwd || r.cwd)).map((r) => `&also=${encodeURIComponent(r.open?.cwd || r.cwd)}`).join('')}`).then((r) => { skills = r; fill(); }, (e) => { list.textContent = e.message; });
      return [
        h('label.check', h('input', { type: 'checkbox', checked: draft.start, onchange: (e) => { draft.start = e.target.checked; show(); } }), '만들자마자 목표를 프롬프트 마스터에게 전달'),
        list,
      ];
    };
    show();
    return box;
  }, { wide: true });
}

/** 엔진, 모델, effort, 속도, 권한. 고른 엔진과 모델이 지원하는 것만 보여 준다. */
export function roleControls(state, r, changed = () => {}, { perm = true, engine: choose = true } = {}) {
  const box = h('div.controls');
  let typing = false;
  let naming = false;
  const field = (label, control) => h('label.field', h('span', label), control);
  const select = (key, options, label, after = () => {}) => h('select', {
    'aria-label': `${r.name} ${label}`, disabled: options.length < 2,
    onchange: (e) => { after(e.target.value); if (e.target.value !== '\u0000') r[key] = e.target.value; draw(); changed(); },
  }, options.map(([v, t]) => h('option', { value: v, selected: (r[key] || '') === v }, t)));
  const draw = () => {
    const engine = state.engines.find((e) => e.id === r.engine) || state.engines[0];
    const model = engine.models.find((m) => m.id === r.model);
    const custom = typing || (r.model && !model);
    const efforts = model?.efforts.length ? model.efforts : engine.efforts;
    if (r.effort && !efforts.includes(r.effort)) r.effort = '';
    const speeds = model && !model.fast ? engine.speeds.filter((s) => s !== 'fast') : engine.speeds;
    if (r.speed && !speeds.includes(r.speed)) r.speed = '';
    const typed = h('input', { value: r.model || '', placeholder: '모델 이름', 'aria-label': `${r.name} 모델 이름`, spellcheck: false, onchange: (e) => { r.model = e.target.value.trim(); typing = false; draw(); changed(); } });
    box.replaceChildren(
      ...(choose ? [field('엔진', select('engine', state.engines.map((e) => [e.id, `${e.label}${e.ok ? '' : ' (없음)'}`]), '엔진', () => { r.model = ''; r.effort = ''; r.speed = ''; typing = false; }))] : []),
      field('모델', custom
        ? h('span.typed', typed, h('button.icon', { 'aria-label': '모델 목록으로', onclick: () => { r.model = ''; typing = false; draw(); changed(); } }, icon('close')))
        : select('model', [['', '기본값'], ...engine.models.map((m) => [m.id, m.label]), ['\u0000', '직접 입력']], '모델', (v) => { typing = v === '\u0000'; })),
      field('effort', select('effort', [['', '기본값'], ...efforts.map((e) => [e, e])], 'effort')),
      field('속도', select('speed', [['', engine.speeds.length ? '기본값' : '옵션 없음'], ...speeds.map((s) => [s, { standard: '표준', fast: '빠르게' }[s]])], '속도')),
      ...(perm ? [field('권한', select('perm', Object.entries(state.presets.perms), '권한'))] : []),
      ...(r.kind === 'researcher' ? browserFields(engine) : []),
      ...(engine.problem ? [h('p.hint', engine.problem)] : []),
      ...(r.speed === 'fast' || (!engine.speeds.length && r.model) ? [h('p.hint', engine.speedNote)] : []));
    if (typing) typed.focus();
  };
  // 리서처만 외부 브라우저를 쓴다. 쓰지 않음이면 웹 검색만 한다.
  const browserFields = (engine) => {
    if (engine.id === 'agy') return [h('p.hint', '외부 브라우저는 Claude Code와 Codex에서만 붙일 수 있습니다. agy는 웹 검색만 씁니다.')];
    const { ok, profiles } = state.aside;
    const custom = naming || (r.browser && !profiles.some((p) => p.id === r.browser));
    const typed = h('input', { value: r.browser || '', placeholder: '프로필 번호', 'aria-label': `${r.name} Aside 프로필 번호`, spellcheck: false, onchange: (e) => { r.browser = e.target.value.trim(); naming = false; draw(); changed(); } });
    return [
      field('외부 브라우저', custom
        ? h('span.typed', typed, h('button.icon', { 'aria-label': '프로필 목록으로', onclick: () => { r.browser = ''; naming = false; draw(); changed(); } }, icon('close')))
        : select('browser', [['', '쓰지 않음'], ...profiles.map((p) => [p.id, `Aside ${p.label}`]), ['\u0000', '직접 입력']], '외부 브라우저', (v) => { naming = v === '\u0000'; })),
      h('p.hint', ok ? '' : 'Aside CLI를 찾지 못했습니다. ', h('a', { href: 'https://docs.aside.com/help/developers', target: '_blank', rel: 'noreferrer' }, 'Aside 설치 안내'),
        '. 평소 쓰는 프로필 대신 리서치용 프로필을 새로 만들고, 조사에 필요한 사이트만 로그인하세요. 리서처는 그 프로필로 페이지를 읽기만 합니다.'),
    ];
  };
  draw();
  return box;
}

export function ruleEditor(rules, changed = () => {}) {
  const box = h('div.rules');
  const draw = (focusLast) => {
    box.replaceChildren(
      ...rules.map((r, i) => h(`div.rule${r.on ? '' : '.off'}`,
        h('input', { type: 'checkbox', checked: r.on, 'aria-label': '규칙 사용', onchange: (e) => { r.on = e.target.checked; changed(); draw(); } }),
        h('textarea', { value: r.text, rows: 1, 'aria-label': `규칙 ${i + 1}`, oninput: (e) => { r.text = e.target.value; changed(); } }),
        h('button.icon', { 'aria-label': '규칙 지우기', onclick: () => { rules.splice(i, 1); changed(); draw(); } }, icon('close')))),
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
