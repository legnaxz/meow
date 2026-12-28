import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Engines, agyPlan, claudePlan, codexPlan, parseAgy, parseCodex, parseCodexModels } from '../server/engines.mjs';
import { browse, places, search } from '../server/folders.mjs';
import { parseMaster } from '../server/harness.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { listSkills } from '../server/skills.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

async function setup(t, { delay = 10 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-'));
  const bin = path.join(dir, 'bin');
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(bin);
  fs.mkdirSync(cwd);
  fs.symlinkSync(path.join(here, 'fake-claude.mjs'), path.join(bin, 'claude'));
  fs.symlinkSync(path.join(here, 'fake-agy.mjs'), path.join(bin, 'agy'));
  const engines = new Engines({ PATH: `${bin}:${path.dirname(process.execPath)}`, stateDir: dir });
  Object.assign(engines.env, { FAKE_LOG: path.join(dir, 'log'), FAKE_DELAY: String(delay) });
  const options = { stateDir: dir, port: 0, herdrSocket: path.join(dir, 'none.sock'), token: 'a'.repeat(48), engines };
  let app = await startApp(options);
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${url}`, { method, headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const company = (await call('POST', '/api/companies', { name: '테스트 회사', cwd })).data.id;
  const dept = async (extra = {}) => (await call('POST', '/api/depts', { companyId: company, name: '출시팀', goal: '첫 화면 완성', roles: ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude' })), rules: [{ text: '한국어로 쓴다', on: true }], skills: {}, ...extra })).data.id;
  const until = async (id, check, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const { data } = await call('GET', `/api/depts/${id}`);
      if (check(data)) return data;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.fail('시간 안에 끝나지 않음');
  };
  const log = () => fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { dir, cwd, company, call, dept, until, log, get app() { return app; }, async restart() { await app.close(); app = await startApp(options); } };
}

const tasks = (d) => d.prompts.filter((p) => p.kind === 'task');

test('지시 하나가 마스터, 팀원, 검토를 거쳐 끝난다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const d = await s.until(id, (x) => x.status === 'done');
  assert.deepEqual(tasks(d).map((p) => p.status), Array(5).fill('done'));
  const [plan, , ui, code] = tasks(d);
  assert.ok(ui.startedAt >= plan.endedAt, '디자인은 기획이 끝난 뒤 시작');
  assert.match(code.sent, /디자인의 보고 T3 · 완료/);
  assert.equal(new Set(d.roles.map((r) => r.sessionId)).size, 6, '팀원마다 세션이 따로');
  assert.deepEqual(code.files, ['index.html']);
  assert.deepEqual(d.deliverables, ['index.html']);
  const file = await s.call('GET', `/api/depts/${id}/file?path=index.html`);
  assert.match(file.data.text, /안녕하세요/);
  assert.equal((await s.call('GET', `/api/depts/${id}/file?path=../log`)).status, 403);
});

test('하네스를 바꾸면 세션을 유지한 채 탭의 전원에게 적용된다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const other = await s.dept({ name: '다른 부서' });
  const before = await s.until(id, (x) => x.status === 'done');
  await s.call('POST', `/api/depts/${id}/harness`, { addRule: '존댓말만 쓴다', apply: 'next' });
  await s.call('POST', `/api/depts/${id}/command`, { text: '한 번 더' });
  const after = await s.until(id, (x) => x.status === 'done' && tasks(x).length === 10);
  assert.equal(after.harness.version, 2);
  assert.deepEqual(after.roles.map((r) => r.sessionId), before.roles.map((r) => r.sessionId));
  const second = s.log().filter((l) => l.resumed);
  for (const kind of ['master', 'planner', 'marketing', 'design', 'coder', 'builder']) {
    const role = after.roles.find((r) => r.kind === kind);
    const turn = second.find((l) => l.session === role.sessionId && l.system.includes('하네스 v2'));
    assert.ok(turn, `${kind}가 v2로 이어짐`);
    assert.match(turn.system, /존댓말만 쓴다/);
    assert.equal(turn.args[turn.args.indexOf('--system-prompt-snapshot') + 1], 'off');
  }
  const untouched = (await s.call('GET', `/api/depts/${other}`)).data;
  assert.equal(untouched.harness.version, 1);
  await s.call('POST', `/api/depts/${id}/rollback`, { version: 1 });
  const back = (await s.call('GET', `/api/depts/${id}`)).data;
  assert.equal(back.harness.version, 3);
  assert.equal(back.harness.rules.length, 1);
});

for (const apply of ['now', 'restart']) {
  test(`하던 일을 끊고 적용: ${apply}`, async (t) => {
    const s = await setup(t, { delay: 250 });
    const id = await s.dept({ start: true });
    const mid = await s.until(id, (x) => tasks(x).some((p) => p.to === 'planner' && p.status === 'running' && p.sessionId));
    const session = mid.roles.find((r) => r.id === 'planner').sessionId;
    await s.call('POST', `/api/depts/${id}/harness`, { addRule: '새 규칙', apply });
    const d = await s.until(id, (x) => tasks(x)[0]?.status === 'done');
    assert.equal(tasks(d)[0].harnessVersion, 2);
    assert.equal(tasks(d)[0].sessionId === session, apply === 'now');
    const end = await s.until(id, (x) => x.status === 'done');
    assert.equal(tasks(end).length, 5, '작업이 중복되지 않음');
  });
}

test('실패한 앞 작업은 뒤 작업을 막고 마스터가 보고받는다', async (t) => {
  const s = await setup(t);
  const id = await s.dept();
  await s.call('POST', `/api/depts/${id}/command`, { text: '실패시켜' });
  const d = await s.until(id, (x) => x.status === 'done');
  assert.deepEqual(tasks(d).map((p) => p.status), ['done', 'failed', 'done', 'cancelled', 'cancelled']);
  assert.match(d.prompts.find((p) => p.kind === 'review').sent, /마케팅의 보고 T2 · 실패/);
});

test('형식이 틀린 답은 한 번 다시 묻고, 끝없는 반복은 멈춘다', async (t) => {
  const s = await setup(t);
  const id = await s.dept();
  await s.call('POST', `/api/depts/${id}/command`, { text: '형식깨기' });
  assert.ok((await s.until(id, (x) => x.status === 'done')).prompts[0].result);
  const loop = await s.dept({ name: '반복' });
  await s.call('POST', `/api/depts/${loop}/command`, { text: '무한' });
  const d = await s.until(loop, (x) => x.status === 'paused');
  assert.match(d.pauseReason, /12번/);
  assert.equal(tasks(d).length, 12);
});

test('멈춤, 서버 재시작, 계속하기', async (t) => {
  const s = await setup(t, { delay: 200 });
  const id = await s.dept({ start: true });
  await s.until(id, (x) => tasks(x).some((p) => p.status === 'running'));
  await s.restart();
  const cut = (await s.call('GET', `/api/depts/${id}`)).data;
  assert.equal(cut.status, 'paused');
  assert.ok(!cut.prompts.some((p) => p.status === 'running'));
  await s.call('POST', `/api/depts/${id}/resume`);
  const d = await s.until(id, (x) => x.status === 'done');
  assert.equal(tasks(d).length, 5);
});

test('사라진 세션은 새 세션으로 다시 연다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const a = await s.until(id, (x) => x.status === 'done');
  await s.call('POST', `/api/depts/${id}/command`, { text: '세션없음' });
  const b = await s.until(id, (x) => x.status === 'done' && tasks(x).length === 10);
  assert.notEqual(a.roles[0].sessionId, b.roles[0].sessionId);
});

test('스킬 켜고 끄기', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const make = (dir, name) => { fs.mkdirSync(path.join(home, dir, name), { recursive: true }); fs.writeFileSync(path.join(home, dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: >\n  ${name} 설명\n---\n`); };
  make('.claude/skills', 'alpha');
  make('.claude/skills', 'beta');
  make('.agents/skills', 'gamma');
  make('.agents/skills', 'beta');
  const skills = listSkills(path.join(home, 'none'), home);
  assert.deepEqual(skills.map((x) => [x.name, x.defaultOn, x.description]), [['alpha', true, 'alpha 설명'], ['beta', true, 'beta 설명'], ['gamma', false, 'gamma 설명']]);
  const dept = { harness: { skills: { beta: false, gamma: true } } };
  const base = { dept, text: '', skills, buildSystem: ({ extraSkills = [] }) => extraSkills.map((e) => e.name).join() };
  const claude = claudePlan({ ...base, role: { perm: 'edit' }, help: '', pluginDir: path.join(home, 'plugin') });
  assert.deepEqual(JSON.parse(claude.args[claude.args.indexOf('--settings') + 1]).skillOverrides, { beta: 'off' });
  assert.ok(fs.existsSync(path.join(home, 'plugin/skills/gamma/SKILL.md')));
  const codex = codexPlan({ ...base, role: { perm: 'read' }, cwd: '/tmp' });
  assert.match(codex.input, /alpha/);
  assert.ok(codex.args.includes('sandbox_mode="read-only"'));
  fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ permissions: { allow: ['command(*)'], deny: ['command(rm)'] } }));
  const off = { ...base, dept: { harness: { skills: { gamma: false } } }, cwd: '/tmp', home };
  const agy = agyPlan({ ...off, role: { perm: 'read' } });
  const settings = JSON.parse(agy.args[agy.args.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions, { allow: [], ask: [], deny: ['command(rm)', `read_file(${path.join(home, '.agents/skills/gamma')})`] });
  assert.equal(settings.toolPermission, 'request-review');
});

test('agy 팀원과 모델, effort, 속도', async (t) => {
  const s = await setup(t);
  const pick = { planner: { engine: 'agy', model: 'gemini-4-neon', effort: 'xhigh' }, coder: { model: 'claude-opus-5-5', effort: 'max', speed: 'fast' } };
  const id = await s.dept({ start: true, roles: ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude', ...pick[r.kind] })) });
  const d = await s.until(id, (x) => x.status === 'done');
  const [plan] = tasks(d);
  assert.equal(plan.result, '범위를 정리했습니다.');
  assert.deepEqual(plan.files, ['plan.md']);
  assert.equal(plan.log.filter((l) => l.kind === 'tool').length, 1);
  const flag = (l, name) => l.args[l.args.indexOf(name) + 1];
  const agy = s.log().find((l) => l.engine === 'agy');
  assert.deepEqual([flag(agy, '--model'), flag(agy, '--effort')], ['gemini-4-neon', 'xhigh']);
  assert.match(agy.input, /하네스 v1/);
  const coder = s.log().find((l) => l.args.includes('claude-opus-5-5'));
  assert.equal(flag(coder, '--effort'), 'max');
  assert.equal(JSON.parse(flag(coder, '--settings')).fastMode, true);
  const master = s.log().find((l) => l.isMaster);
  assert.ok(!master.args.includes('--model') && !master.args.includes('--effort'), '기본값이면 옵션을 넘기지 않음');
  assert.ok(!('fastMode' in JSON.parse(flag(master, '--settings'))));
  await s.call('POST', `/api/depts/${id}/command`, { text: '다시' });
  const again = await s.until(id, (x) => x.status === 'done' && tasks(x).length === 10);
  assert.equal(tasks(again)[5].sessionId, plan.sessionId, 'agy 대화가 이어짐');
  const { data } = await s.call('GET', '/api/state');
  assert.deepEqual(data.engines.find((e) => e.id === 'agy').models, [
    { id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'xhigh'], fast: false },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator', efforts: [], fast: false },
  ]);
});

test('작업 폴더 탐색, 검색, 만들기', async (t) => {
  const { dir, call, cwd } = await setup(t);
  const home = path.join(dir, 'home');
  const add = (p) => fs.mkdirSync(path.join(home, p), { recursive: true });
  ['고양이 상점/.git', '.secret', 'dev/shop/node_modules/shop-lib', 'dev/Shop-Admin', 'Library/shop', 'Documents/.git'].forEach(add);
  add('작업/고양이'.normalize('NFD'));
  fs.writeFileSync(path.join(home, 'shop.txt'), '');
  fs.symlinkSync(cwd, path.join(home, 'link'));

  const top = await browse(home, { home });
  assert.deepEqual(top.entries.map((e) => e.name).sort(), ['Documents', 'Library', 'dev', 'link', '고양이 상점', '작업'].sort());
  assert.equal(top.entries.find((e) => e.name === '고양이 상점').git, true);
  assert.equal(top.entries.find((e) => e.name === 'Documents').git, false, '허락이 필요한 폴더는 미리 열지 않는다');
  assert.ok((await browse(home, { home, hidden: true })).entries.some((e) => e.name === '.secret'));
  assert.equal((await browse(path.join(home, 'dev/없는/폴더'), { home })).path, path.join(home, 'dev'));

  assert.deepEqual((await search('SHOP', home, { home })).entries.map((e) => path.relative(home, e.path)), ['dev/shop', 'dev/Shop-Admin']);
  assert.equal((await search('고양이', home, { home })).entries.length, 2, '풀어 쓴 한글 이름도 찾는다');
  assert.equal((await search('shop', home, { home, limit: 1 })).cut, true);
  assert.deepEqual(places([{ label: '회사', path: cwd }, { label: '부서', path: cwd }, { label: '없음', path: null }], home).map((p) => p.label), ['홈', '회사', 'Documents', 'dev']);

  const made = await call('POST', '/api/folders', { parent: home, name: '새 폴더' });
  assert.equal(made.data.path, path.join(home, '새 폴더'));
  for (const name of ['새 폴더', '../밖', '..', '']) assert.equal((await call('POST', '/api/folders', { parent: home, name })).status, 400);
  assert.equal((await call('GET', `/api/folders?path=${encodeURIComponent('dev')}`)).status, 400);
  assert.equal((await call('GET', `/api/folders?path=${encodeURIComponent(home)}`, null, { authorization: '' })).status, 401);
  assert.equal((await call('GET', `/api/folders/search?q=admin&root=${encodeURIComponent(home)}`)).data.entries[0].name, 'Shop-Admin');
  fs.mkdirSync(path.join(home, 'dev/shop/.claude/skills/only-here'), { recursive: true });
  fs.writeFileSync(path.join(home, 'dev/shop/.claude/skills/only-here/SKILL.md'), '---\nname: only-here\ndescription: x\n---\n');
  assert.ok((await call('GET', `/api/skills?cwd=${encodeURIComponent(path.join(home, 'dev/shop'))}`)).data.some((s) => s.name === 'only-here'));
});

test('접속 토큰, 다른 사이트, 다른 주소를 막는다', async (t) => {
  const s = await setup(t);
  assert.equal((await fetch(`http://127.0.0.1:${s.app.port}/api/state`)).status, 401);
  assert.equal((await s.call('POST', '/api/companies', { name: 'x', cwd: s.cwd }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.call('POST', '/api/companies', { name: 'x', cwd: '/no/such/place' })).status, 400);
});

test('마스터 답과 CLI 출력 해석', () => {
  const failed = { text: '', result: null };
  parseAgy({ event: 'result', result: { status: 'ERROR', error: '할당량 초과' } }, failed, () => {});
  assert.equal(failed.error, '할당량 초과');
  assert.deepEqual(parseCodexModels('WARNING: x\n{"models":[{"slug":"a","display_name":"A","visibility":"list","supported_reasoning_levels":[{"effort":"low"},{"effort":"persistent"}],"service_tiers":[{"id":"priority"}]},{"slug":"b","visibility":"hide"}]}'), [{ id: 'a', label: 'A', efforts: ['low'], fast: true }]);
  assert.equal(parseMaster('안녕'), null);
  const plan = parseMaster('설명\n```json\n{"say":"예","tasks":[{"to":"coder","prompt":"```js\\n1\\n```"}]}\n```');
  assert.equal(plan.tasks.length, 1);
  const state = { text: '' };
  const seen = [];
  for (const e of [{ type: 'thread.started', thread_id: 'x' }, { type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.txt' }] } }, { type: 'item.completed', item: { type: 'agent_message', text: '끝' } }, { type: 'turn.completed' }]) parseCodex(e, state, (x) => seen.push(x.type));
  assert.equal(state.text, '끝');
  assert.deepEqual(seen, ['session', 'activity', 'file', 'activity']);
});
