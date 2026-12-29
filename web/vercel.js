import { act, api, h, modal, time, toast } from './dom.js';
import { VERCEL_MODES, accountsView, choose, onlyTeam, slug, teamField } from './accounts.js';

let panel = null;

/** 부서의 결과물을 Vercel에 올리는 칸. */
export function vercelPanel(dept) {
  if (panel?.id !== dept.id) panel = build(dept);
  if (!panel.root.isConnected) panel.accounts.load(); // 닫아 둔 사이에 로그인이 끝났을 수 있다
  const stamp = JSON.stringify([dept.vercel, dept.git?.repo]);
  if (panel.stamp !== stamp) { panel.stamp = stamp; panel.dept = dept; panel.reset(); }
  return panel.root;
}

function build(first) {
  const { id } = first;
  const me = { id, dept: first };
  let form;
  let filled = false;
  const last = h('div');
  const fields = h('div');
  me.accounts = accountsView(() => first.cwd, () => {
    if (filled || me.dept.vercel) { draw(); return; }
    const found = me.accounts.info?.folder?.vercel; // 폴더가 이미 이어져 있으면 그 프로젝트를 권한다
    if (found) Object.assign(form, found);
    form.team ||= onlyTeam(me.accounts.info);
    draw();
  });
  me.reset = () => {
    const v = me.dept.vercel;
    form = { mode: v?.mode || 'off', project: v?.project || slug(me.dept.git?.repo?.split('/')[1]) || slug(me.dept.name) || 'meow-project', team: v?.team || onlyTeam(me.accounts.info) };
    filled = false;
    draw();
  };
  const save = act(async () => {
    await api('POST', `/api/depts/${id}/vercel`, form);
    toast(form.mode === 'off' ? '이제 Vercel에 올리지 않습니다.' : 'Vercel 설정을 저장했습니다.');
  });
  const button = h('button', { onclick: save }, '저장');
  const draw = () => {
    const v = me.dept.vercel;
    const edited = () => { button.disabled = form.mode === (v?.mode || 'off') && (form.mode === 'off' || (form.project === v.project && (form.team || null) === v.team && !v.problem)); };
    const change = (key, redraw) => (value) => { form[key] = value; filled = true; redraw ? draw() : edited(); };
    fields.replaceChildren(...[
      choose('올리는 방식', `vm-${id}`, VERCEL_MODES.map(([k, t, s]) => [k, t, k === 'push' && !me.dept.git?.repo ? 'GitHub 패널에서 저장소를 먼저 정해 주세요.' : s, k === 'push' && !me.dept.git?.repo]), form.mode, change('mode', true)),
      form.mode !== 'off' && h('label', 'Vercel 프로젝트 이름', h('input', { value: form.project, maxLength: 100, spellcheck: false, autocomplete: 'off', oninput: (e) => change('project')(e.target.value.trim()) })),
      form.mode !== 'off' && teamField(me.accounts.info, form.team, change('team')),
      h('div.actions.start', button),
    ].filter(Boolean));
    edited();
    last.replaceChildren(...[
      v?.problem && h('div.warn', h('p', v.problem.text), h('div.actions.start', v.problem.link && h('button', { onclick: () => window.open(v.problem.link, '_blank', 'noopener') }, '설치 화면 열기'), h('button', { onclick: act(() => api('POST', `/api/depts/${id}/vercel`, v)) }, '다시 잇기'))),
      v?.mode === 'push' && !v.problem && h('p.hint', `${me.dept.git?.repo}에 푸시하면 Vercel이 스스로 올립니다. 결과는 Vercel에서 볼 수 있습니다.`),
      v && result(v.last),
      v && h('div.actions.start', h('button.primary', { disabled: v.last?.state === 'running', onclick: act(() => confirmDeploy(id)) }, v.last?.state === 'running' ? '올리는 중' : '확인하고 올리기')),
    ].filter(Boolean));
  };
  me.root = h('div.connect', me.accounts.row('vercel'), last, fields);
  return me;
}

const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener' }, text);
const WHERE = { production: '정식 주소', preview: '미리보기 주소' };

function result(last) {
  if (!last) return null;
  if (last.state === 'running') return h('p', { role: 'status' }, '올리는 중입니다. 빌드가 있으면 몇 분 걸립니다.');
  if (last.state === 'failed') return h('p.problem', { role: 'status' }, `올리지 못했습니다: ${last.error} `, last.inspect && link(last.inspect, '빌드 기록 보기'));
  return h('p.deployed', { role: 'status' }, h('small', `${time(last.at)}에 올린 ${WHERE[last.target]}`), link(last.url, last.url.replace('https://', '')), last.inspect && h('small', link(last.inspect, 'Vercel에서 보기')));
}

const size = (n) => (n < 1024 ? `${n}B` : n < 1048576 ? `${Math.round(n / 1024)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/** 인터넷에 올리기 전에 무엇이 올라가는지 보고 정한다. */
async function confirmDeploy(id) {
  const found = await api('POST', `/api/depts/${id}/vercel/check`);
  const out = new Set(found.risks.map((r) => r.path));
  let target = 'preview';
  modal('Vercel에 올리기', (close) => {
    const go = h('button.primary', { onclick: act(async () => {
      await api('POST', `/api/depts/${id}/vercel/deploy`, { confirmed: true, target, exclude: [...out], allow: found.risks.map((r) => r.path).filter((p) => !out.has(p)) });
      close();
      toast('올리기 시작했습니다. 끝나면 주소가 나옵니다.');
    }) }, '올리기');
    return h('div.body.connect',
      h('p', h('b', found.project), found.team && ` (${found.team})`, found.made ? ' 프로젝트를 새로 만들었습니다. 아직 아무것도 올리지 않았습니다.' : ' 프로젝트에 올립니다.', found.framework && ` ${found.framework}로 빌드합니다.`),
      choose('올릴 곳', 'target', [['preview', '미리보기', '정식 주소는 그대로 둡니다.'], ['production', '정식 주소', '누구나 볼 수 있는 주소가 이 내용으로 바뀝니다.']], target, (v) => { target = v; }),
      h('p.hint', '새 프로젝트에 처음 올릴 때는 미리보기를 골라도 정식 주소에 올라갑니다.'),
      found.risks.length > 0 && h('fieldset.choose.risks', h('legend', '빼고 올릴 파일'),
        h('p.hint', '공개되면 곤란할 수 있어 골라 두었습니다. 고른 파일은 작업 폴더의 .vercelignore에 적혀 다음부터도 빠집니다.'),
        found.risks.map((r) => h('label.check', h('input', { type: 'checkbox', checked: true, onchange: (e) => { e.target.checked ? out.add(r.path) : out.delete(r.path); } }), h('span', h('b.mono', r.path), h('small', r.why))))),
      h('details', h('summary', `올라갈 파일 ${found.count}개, ${size(found.size)}${found.risks.length ? ' (뺄 파일 포함)' : ''}`), h('ul.tops', found.top.map((t) => h('li', h('span.mono', t.dir ? `${t.path}/` : t.path), t.dir && h('small', ` ${t.count}개`))))),
      h('div.actions', h('button', { onclick: close }, '취소'), go));
  });
}
