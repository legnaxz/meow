import { act, api, h } from './dom.js';

const NAMES = { github: 'GitHub', vercel: 'Vercel' };

/** GitHub와 Vercel의 로그인 상태를 함께 읽어 여러 칸에 보여 준다. 로그인하는 동안에만 자주 묻는다. */
export function accountsView(cwd, changed = () => {}) {
  const me = { info: null, error: null, alive: true, rows: [] };
  let timer;
  me.load = async (fresh = false) => {
    clearTimeout(timer);
    const mine = (me.run = (me.run || 0) + 1);
    const query = new URLSearchParams({ ...(cwd() ? { cwd: cwd() } : {}), ...(fresh ? { fresh: 1 } : {}) });
    try { const info = await api('GET', `/api/accounts?${query}`); if (mine !== me.run) return; me.info = info; me.error = null; } catch (error) { if (mine !== me.run) return; me.error = error.message; }
    for (const row of me.rows) row();
    changed(me.info);
    const going = me.info && Object.keys(NAMES).some((k) => ['installing', 'waiting'].includes(me.info[k].login.state));
    if (going && me.rows.length && me.alive) timer = setTimeout(() => (me.rows.some((r) => r.node.isConnected) ? me.load() : 0), 1200);
  };
  me.row = (kind) => {
    const node = h('div.account', { role: 'status' });
    let drawn = '';
    const draw = () => {
      const key = JSON.stringify([me.error, me.info?.[kind], me.info?.owner]);
      if (key === drawn) return;
      drawn = key;
      node.replaceChildren(...[body(kind, me)].flat().filter(Boolean));
    };
    draw.node = node;
    me.rows.push(draw);
    draw();
    return node;
  };
  return me;
}

function body(kind, me) {
  const name = NAMES[kind];
  if (me.error) return [h('span.problem', me.error), h('button', { onclick: act(() => me.load(true)) }, '다시 확인')];
  if (!me.info) return h('span.hint', `${name} 계정을 확인하는 중입니다.`);
  const { ready, account, canInstall, problem, login } = me.info[kind];
  if (login.state === 'installing') return h('span', ready ? `${name}에 연결하는 중입니다.` : `${name} 연결에 필요한 프로그램을 받는 중입니다. 몇 분 걸릴 수 있습니다.`);
  if (login.state === 'waiting') {
    const cancel = h('button', { onclick: act(async () => { await api('DELETE', `/api/accounts/${kind}/login`); await me.load(); }) }, '취소');
    if (!login.url) return [h('span', `${name} 로그인 화면을 준비하는 중입니다.`), cancel];
    const open = h('button.primary', { onclick: () => { if (login.code) navigator.clipboard?.writeText(login.code).catch(() => {}); window.open(login.url, '_blank', 'noopener'); } }, login.code ? '코드 복사하고 GitHub 열기' : 'Vercel 승인 화면 열기');
    return [h('span', login.code ? ['GitHub에 이 코드를 붙여 넣고 승인해 주세요. ', h('b.code', login.code)] : '열린 Vercel 화면에서 승인해 주세요. GitHub 계정으로 로그인해도 됩니다. 화면이 안 열렸으면 오른쪽을 누르세요.'), open, cancel];
  }
  if (account) return h('span', h('i.dot.on'), h('b', account), ` 계정으로 ${name}에 로그인되어 있습니다.`);
  const why = login.state === 'failed' ? login.error : problem;
  const start = act(async () => { await api('POST', `/api/accounts/${kind}/login`); await me.load(); });
  return [
    h(`span${why ? '.problem' : ''}`, why || (ready ? `${name}에 로그인되어 있지 않습니다.` : canInstall ? `누르면 ${name} CLI를 설치하고 로그인까지 이어집니다.` : `${name} CLI를 설치해야 합니다.`)),
    !me.info.owner ? h('span.hint', 'meow가 켜져 있는 컴퓨터에서 로그인할 수 있습니다.')
      : !ready && !canInstall ? [h('a', { href: kind === 'github' ? 'https://cli.github.com' : 'https://vercel.com/docs/cli', target: '_blank', rel: 'noopener' }, '설치 안내'), h('button', { onclick: act(() => me.load(true)) }, '다시 확인')]
        : [h('button.primary', { onclick: start }, `${name} 로그인`), why && h('button', { onclick: act(() => me.load(true)) }, '다시 확인')],
  ].flat().filter(Boolean);
}

/** 이름이 붙은 라디오 묶음. */
export function choose(label, name, options, value, onchange) {
  return h('fieldset.choose', h('legend', label), options.filter(Boolean).map(([id, text, hint, off]) => h('label.check', h('input', { type: 'radio', name, value: id, checked: id === value, disabled: Boolean(off), onchange: () => onchange(id) }), h('span', text, hint && h('small', hint)))));
}

export const slug = (text) => String(text || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export const VERCEL_MODES = [
  ['off', '올리지 않음'],
  ['button', '내가 확인하고 누를 때만', '올라갈 파일을 보고 직접 누릅니다.'],
  ['push', 'GitHub에 푸시할 때마다 자동으로', '확인 없이 바로 인터넷에 올라갑니다.'],
];

export function teamField(info, value, onchange) {
  const teams = info?.vercel.teams || [];
  if (teams.length < 2) return null;
  return h('label', 'Vercel 팀', h('select', { onchange: (e) => onchange(e.target.value) }, h('option', { value: '', selected: !value }, '팀을 골라 주세요'), teams.map((t) => h('option', { value: t.slug, selected: t.slug === value }, t.name))));
}
export const onlyTeam = (info) => (info?.vercel.teams.length === 1 ? info.vercel.teams[0].slug : '');
