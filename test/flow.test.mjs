import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Engines, agyPlan, claudePlan, codexPlan, parseAgy, parseCodex, parseCodexModels } from '../server/engines.mjs';
import { treeOf } from '../server/archive.mjs';
import { browse, places, search } from '../server/folders.mjs';
import { guessQuestions, parseMaster, projectFrom } from '../server/harness.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { fakeHerdr } from './fake-herdr.mjs';
import { listSkills } from '../server/skills.mjs';
import { parseProfiles } from '../server/aside.mjs';
import { systemPrompt } from '../server/harness.mjs';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));

async function setup(t, { delay = 10, herdr = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-'));
  const desk = herdr ? await fakeHerdr(path.join(dir, 'none.sock')) : null;
  if (desk) t.after(() => desk.close());
  const bin = path.join(dir, 'bin');
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(path.join(dir, 'state'));
  fs.mkdirSync(bin);
  fs.mkdirSync(cwd);
  fs.symlinkSync(path.join(here, 'fake-claude.mjs'), path.join(bin, 'claude'));
  fs.symlinkSync(path.join(here, 'fake-agy.mjs'), path.join(bin, 'agy'));
  fs.symlinkSync(path.join(here, 'fake-aside.mjs'), path.join(bin, 'aside'));
  const engines = new Engines({ PATH: `${bin}:${path.dirname(process.execPath)}`, stateDir: path.join(dir, 'state') });
  Object.assign(engines.env, { FAKE_LOG: path.join(dir, 'log'), FAKE_DELAY: String(delay), CLAUDE_CONFIG_DIR: path.join(dir, 'claude') });
  const options = { stateDir: path.join(dir, 'state'), port: 0, herdrSocket: path.join(dir, 'none.sock'), token: 'a'.repeat(48), engines };
  if (desk) options.stopProcess = (pid) => { for (const p of desk.panes) if (p.front?.pid === pid) p.front = null; };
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
  return { dir, desk, cwd, company, call, dept, until, log, get app() { return app; }, async restart() { await app.close(); app = await startApp(options); } };
}

const tasks = (d) => d.prompts.filter((p) => p.kind === 'task');

test('지시 하나가 PL/PM, 팀원, 검토를 거쳐 끝난다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const d = await s.until(id, (x) => x.status === 'done');
  assert.deepEqual(tasks(d).map((p) => p.status), Array(5).fill('done'));
  const [plan, , ui, code] = tasks(d);
  assert.ok(ui.startedAt >= plan.endedAt, '디자인은 기획이 끝난 뒤 시작');
  assert.match(code.sent, /디자인의 보고 T3 · 완료/);
  assert.equal(new Set(d.roles.map((r) => r.sessionId)).size, 7, '팀원마다 세션이 따로');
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

test('실패한 앞 작업은 뒤 작업을 막고 PL/PM이 보고받는다', async (t) => {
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

test('팀원 번호가 같은 두 부서가 서로 막지 않는다', async (t) => {
  const { call, dept, until, app } = await setup(t, { delay: 300 });
  const [a, b] = [await dept({ name: 'A' }), await dept({ name: 'B' })];
  await call('POST', `/api/depts/${a}/command`, { text: '시작' });
  await call('POST', `/api/depts/${b}/command`, { text: '시작' });
  assert.ok(app.orchestrator.isRunning(app.store.depts.get(a)) && app.orchestrator.isRunning(app.store.depts.get(b)));
  await call('POST', `/api/depts/${a}/pause`);
  await until(b, (d) => d.status === 'done');
  assert.equal((await call('GET', `/api/depts/${a}`)).data.status, 'paused');
});

test('있던 탭을 부서로 만들면 그 탭의 폴더를 따른다', async (t) => {
  const { dir, desk, call, app, dept } = await setup(t, { herdr: true });
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  const company = app.store.companies[0];
  const { tab, pane } = desk.tab(company.herdrId, '기존 탭', company.cwd);
  desk.get(pane).foreground_cwd = other; // 탭 안에서 cd
  await app.syncHerdr();
  const shown = (await call('GET', '/api/state')).data.companies[0].newTabs.find((x) => x.id === tab);
  assert.equal(shown.cwd, other);
  const id = await dept({ herdrTabId: tab, name: '기존 탭' });
  assert.equal((await call('GET', `/api/depts/${id}`)).data.cwd, other);
  const { tab: second } = desk.tab(company.herdrId, '회사 폴더로', other);
  await app.syncHerdr();
  assert.equal((await call('GET', `/api/depts/${await dept({ herdrTabId: second, cwd: '' })}`)).data.cwd, company.cwd, '일부러 비우면 회사 폴더');
});

test('스페이스 보관, 검증, 되살리기, 일부 탭 옮기기', async (t) => {
  const { dir, desk, cwd, company, call, dept, until, log, app } = await setup(t, { herdr: true });
  const id = await dept();
  await call('POST', `/api/depts/${id}/command`, { text: '시작' });
  const before = await until(id, (d) => d.status === 'done');
  const sessions = before.roles.map((r) => r.sessionId);
  // 부서가 아닌 탭: 창 셋, 하나는 Claude 세션, 하나는 되살릴 수 없는 프로그램
  const space = app.store.companies[0].herdrId;
  const extra = desk.tab(space, '터미널', cwd);
  const right = desk.get(extra.pane);
  right.rect = { x: 0, y: 0, width: 30, height: 40 };
  const p2 = desk.get(desk.pane(space, extra.tab, dir, { x: 30, y: 0, width: 70, height: 10 }));
  p2.agent = 'claude';
  p2.agent_session = { source: 'herdr:claude', agent: 'claude', kind: 'id', value: 'term-session-1' };
  p2.front = { pid: 9, name: 'claude', argv: ['claude'], cmdline: 'claude' };
  desk.get(desk.pane(space, extra.tab, cwd, { x: 30, y: 10, width: 70, height: 30 })).front = { pid: 8, name: 'node', argv: ['node'], cmdline: 'npm run dev' };
  const files = path.join(dir, 'claude', 'projects', 'x');
  fs.mkdirSync(path.join(files, 'term-session-1/subagents'), { recursive: true });
  fs.writeFileSync(path.join(files, 'term-session-1.jsonl'), '{"a":1}\n');
  fs.writeFileSync(path.join(files, 'term-session-1/subagents/s.jsonl'), '{}\n');

  const plan = (await call('GET', `/api/companies/${company}/archive`)).data;
  assert.deepEqual(plan.find((x) => x.name === '터미널').lost, ['npm run dev']);
  assert.ok(plan.flatMap((x) => x.sessions).every((s) => s.saved));
  const made = await call('POST', `/api/companies/${company}/archive`);
  assert.equal(made.status, 200, made.data.error);
  let state = (await call('GET', '/api/state')).data;
  assert.deepEqual([state.companies.length, desk.spaces.length, state.archives.length], [0, 0, 1]);

  // 세션 하나는 지워지고, 하나는 잘리고, 하나는 보관 뒤에 이어졌다
  const find = (s) => fs.readdirSync(path.join(dir, 'claude/projects'), { recursive: true }).map((f) => path.join(dir, 'claude/projects', f)).find((f) => f.endsWith(`${s}.jsonl`));
  const [gone, cut, more] = sessions.filter(Boolean).map(find); // 일이 없던 리서처는 세션이 없다
  const original = fs.readFileSync(gone, 'utf8');
  fs.rmSync(gone);
  fs.writeFileSync(cut, '');
  fs.appendFileSync(more, '{"b":2}\n');
  const view = (await call('GET', `/api/archives/${made.data.id}`)).data;
  const team = view.tabs.find((x) => x.dept);
  assert.deepEqual(team.sessions.slice(0, 4).map((s) => s.state), ['repair', 'repair', 'newer', 'ok']);

  // 일부 탭만 다른 스페이스로
  const otherCwd = path.join(dir, 'other');
  fs.mkdirSync(otherCwd);
  const target = (await call('POST', '/api/companies', { name: '다른 회사', cwd: otherCwd })).data.id;
  const moved = (await call('POST', `/api/archives/${made.data.id}/restore`, { tabs: [team.id], target })).data;
  assert.deepEqual([moved.results[0].ok, moved.left], [true, 2]);
  assert.equal(fs.readFileSync(gone, 'utf8'), original);
  const after = (await call('GET', `/api/depts/${id}`)).data;
  assert.deepEqual([after.companyId, after.cwd, after.roles.map((r) => r.sessionId)], [target, cwd, sessions]);
  await call('POST', `/api/depts/${id}/command`, { text: '이어서' });
  await until(id, (d) => d.status === 'done' && d.prompts.length > before.prompts.length + 2);
  assert.ok(log().some((l) => l.resumed && l.session === sessions[0] && l.input.includes('이어서')));

  // 나머지는 원래 스페이스로
  const back = (await call('POST', `/api/archives/${made.data.id}/restore`, {})).data;
  assert.ok(back.results.every((r) => r.ok), JSON.stringify(back));
  state = (await call('GET', '/api/state')).data;
  assert.equal(state.archives.length, 0);
  assert.equal(state.companies.find((c) => c.id === company).name, '테스트 회사');
  assert.ok(state.companies.find((c) => c.id === company).newTabs.every((x) => x.restored));
  const tab = desk.tabs.find((x) => x.label === '터미널');
  const panes = desk.panes.filter((p) => p.tab_id === tab.tab_id);
  assert.deepEqual(panes.map((p) => [p.rect.x, p.rect.y, p.rect.width]).sort(), [[0, 0, 30], [30, 0, 70], [30, 10, 70]].sort());
  assert.equal(panes.find((p) => p.front?.name === 'claude').cwd, dir);
  assert.ok(desk.sent.some((s) => s.text === 'claude --resume term-session-1'));
});

test('보관 파일이 바뀌었거나 폴더가 없으면 되살리지 않는다', async (t) => {
  const { dir, cwd, company, call, dept } = await setup(t);
  await dept();
  const { id } = (await call('POST', `/api/companies/${company}/archive`)).data;
  fs.renameSync(cwd, `${cwd}-moved`);
  const none = (await call('POST', `/api/archives/${id}/restore`, {})).data;
  assert.deepEqual([none.results[0].ok, none.left], [false, 1]);
  fs.renameSync(`${cwd}-moved`, cwd);
  const file = path.join(dir, 'state', 'archives', id, 'archive.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, good.replace('출시팀', '바꾼팀'));
  assert.equal((await call('POST', `/api/archives/${id}/restore`, {})).status, 400);
  fs.writeFileSync(file, good);
  assert.equal((await call('POST', `/api/archives/${id}/restore`, {})).data.results[0].ok, true);
  assert.deepEqual(treeOf([{ x: 0, y: 0, width: 50, height: 10 }, { x: 50, y: 0, width: 50, height: 10 }]), { dir: 'right', ratio: 0.5, a: 0, b: 1 });
});

test('파일 탐색기는 작업 폴더 안만 보여 준다', async (t) => {
  const { dir, cwd, call, dept } = await setup(t);
  const id = await dept();
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.mkdirSync(path.join(cwd, '.git'));
  for (const f of ['b.md', '.env', 'src/a.js']) fs.writeFileSync(path.join(cwd, f), 'x');
  fs.symlinkSync(dir, path.join(cwd, 'up'));
  const list = async (q) => call('GET', `/api/depts/${id}/files?${q}`);
  assert.deepEqual((await list('path=')).data.entries.map((e) => e.name), ['src', 'up', 'b.md']);
  assert.ok((await list('path=&hidden=1')).data.entries.some((e) => e.name === '.env'));
  assert.deepEqual((await list('path=src')).data.entries, [{ name: 'a.js', path: 'src/a.js', folder: false }]);
  assert.equal((await list('path=up')).status, 403);
  assert.equal((await list(`path=${encodeURIComponent('../')}`)).status, 403);
});

test('사장이 팀원에게 직접 시킨 일은 PL/PM을 거치지 않고, 다음 턴에 PL/PM이 안다', async (t) => {
  const { call, dept, until, log } = await setup(t);
  const id = await dept();
  const sent = await call('POST', `/api/depts/${id}/command`, { text: '제목 글자를 키워라', to: 'coder' });
  assert.equal(sent.status, 200);
  const d = await until(id, (x) => x.prompts[0].status === 'done');
  assert.deepEqual([d.prompts.length, d.prompts[0].no, d.prompts[0].from, d.prompts[0].to], [1, 'D1', 'boss', 'coder']);
  assert.ok(log()[0].input.includes('[사장의 직접 지시 D1]\n제목 글자를 키워라'));
  assert.equal(log().some((l) => l.isMaster), false);
  await call('POST', `/api/depts/${id}/command`, { text: '이제 전체를 진행해', to: 'master' });
  await until(id, (x) => x.status === 'done');
  assert.ok(log().find((l) => l.isMaster).input.includes('사장이 코더에게 직접 시킨 일 D1'));
  assert.equal((await call('POST', `/api/depts/${id}/command`, { text: 'x', to: '없음' })).status, 400);
});

test('폴더가 다른 터미널 세션들을 팀원으로 가져와 각자 폴더에서 이어 간다', async (t) => {
  const { dir, desk, cwd, call, dept, until, log, app } = await setup(t, { herdr: true });
  const space = app.store.companies[0].herdrId;
  const [one, two] = ['one', 'two'].map((n) => { const p = path.join(dir, n); fs.mkdirSync(p); return p; });
  fs.writeFileSync(path.join(two, 'note.md'), 'hi');
  const { tab, pane } = desk.tab(space, '작업', cwd);
  const open = (id, folder, value, status = 'idle') => Object.assign(desk.get(id), { cwd: folder, foreground_cwd: folder, agent: 'claude', agent_status: status, agent_session: { source: 'herdr:claude', agent: 'claude', kind: 'id', value }, front: { pid: 100 + desk.n, name: 'claude', argv: ['claude'], cmdline: 'claude' } });
  open(pane, one, 'session-one');
  const p2 = desk.pane(space, tab, two, { x: 50, y: 0, width: 50, height: 40 });
  open(p2, two, 'session-two', 'working');
  await app.syncHerdr();
  const listed = (await call('GET', '/api/state')).data.companies[0].newTabs.find((x) => x.id === tab).sessions;
  assert.deepEqual(listed.map((s) => [s.cwd, Boolean(s.problem)]), [[one, false], [two, true]]);
  const roles = [...ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude' })), { kind: 'custom', id: 'open1', name: '하나', brief: '이어서', paneId: pane }];
  assert.equal((await call('POST', '/api/depts', { companyId: app.store.companies[0].id, name: 'x', goal: 'x', herdrTabId: tab, roles: [...roles, { kind: 'custom', name: '둘', brief: 'x', paneId: p2 }] })).status, 400, '일하는 중인 세션은 가져오지 않는다');
  const id = await dept({ herdrTabId: tab, cwd, roles });
  assert.ok(!desk.get(pane).front || desk.get(pane).front.argv.includes('watch'), '터미널 쪽은 끈다');
  assert.equal(desk.get(p2).front.name, 'claude');

  desk.get(p2).agent_status = 'done';
  await app.syncHerdr();
  let d = (await call('GET', `/api/depts/${id}`)).data;
  assert.equal(d.openSessions.length, 1);
  const added = (await call('POST', `/api/depts/${id}/roles`, { paneId: p2, name: '둘', brief: '이어서', perm: 'edit' })).data.id;
  await call('POST', `/api/depts/${id}/command`, { text: '계속', to: 'open1' });
  await call('POST', `/api/depts/${id}/command`, { text: '계속', to: added });
  d = await until(id, (x) => x.prompts.length === 2 && x.prompts.every((p) => p.status === 'done'));
  assert.deepEqual(log().map((l) => [l.cwd, l.session, l.resumed]).sort(), [[one, 'session-one', true], [two, 'session-two', true]]);
  assert.deepEqual(d.roots, [cwd, one, two]);
  assert.deepEqual((await call('GET', `/api/depts/${id}/files?path=${encodeURIComponent(two)}`)).data.entries.map((e) => e.path), [path.join(two, 'note.md')]);
  assert.equal((await call('GET', `/api/depts/${id}/file?path=${encodeURIComponent(path.join(two, 'note.md'))}`)).data.text, 'hi');
  assert.equal((await call('GET', `/api/depts/${id}/files?path=${encodeURIComponent(dir)}`)).status, 403);

  const { id: box } = (await call('POST', `/api/companies/${app.store.companies[0].id}/archive`)).data;
  assert.ok((await call('POST', `/api/archives/${box}/restore`, {})).data.results.every((r) => r.ok));
  d = (await call('GET', `/api/depts/${id}`)).data;
  assert.deepEqual(d.roles.filter((r) => r.cwd).map((r) => [r.cwd, r.sessionId]), [[one, 'session-one'], [two, 'session-two']]);
  await call('POST', `/api/depts/${id}/roles/${added}`, { cwd: '' });
  assert.equal((await call('GET', `/api/depts/${id}`)).data.roles.find((r) => r.id === added).sessionId, null, '폴더를 바꾸면 새 세션');
});

test('접속 토큰, 다른 사이트, 다른 주소를 막는다', async (t) => {
  const s = await setup(t);
  assert.equal((await fetch(`http://127.0.0.1:${s.app.port}/api/state`)).status, 401);
  assert.equal((await s.call('POST', '/api/companies', { name: 'x', cwd: s.cwd }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.call('POST', '/api/companies', { name: 'x', cwd: '/no/such/place' })).status, 400);
});

test('PL/PM 답과 CLI 출력 해석', () => {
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

test('리서처는 고른 프로필로 읽기만 하는 브라우저를 쓴다', async (t) => {
  const s = await setup(t);
  await s.call('POST', '/api/engines');
  assert.deepEqual((await s.call('GET', '/api/state')).data.aside, { ok: true, profiles: [{ id: 'p1', label: '평소' }, { id: 'p2', label: '리서치' }] });
  const id = await s.dept({ roles: ROLE_PRESETS.filter((r) => r.kind !== 'researcher').map((r) => ({ ...r, engine: 'claude' })) });
  assert.equal((await s.call('POST', `/api/depts/${id}/roles`, { preset: 'researcher' })).data.id, 'researcher');
  assert.equal((await s.call('POST', `/api/depts/${id}/roles`, { preset: 'researcher' })).status, 400);
  assert.equal((await s.call('POST', `/api/depts/${id}/roles`, { preset: 'master' })).status, 400);
  assert.equal((await s.call('POST', `/api/depts/${id}/roles/researcher`, { browser: '--host' })).status, 400);
  const ask = async (text) => {
    await s.call('POST', `/api/depts/${id}/command`, { to: 'researcher', text });
    await s.until(id, (x) => x.prompts.some((p) => p.text === text && p.status === 'done'));
    return s.log().findLast((l) => l.input.includes(text));
  };
  const off = await ask('웹 검색만');
  assert.ok(!off.args.includes('--mcp-config'));
  assert.match(off.system, /외부 브라우저는 연결되어 있지 않다/);
  await s.call('POST', `/api/depts/${id}/roles/researcher`, { browser: 'p2' });
  await s.call('POST', `/api/depts/${id}/roles/coder`, { browser: 'p2' });
  const on = await ask('브라우저까지');
  const { command, args } = JSON.parse(on.args[on.args.indexOf('--mcp-config') + 1]).mcpServers.meow_browser;
  assert.deepEqual(args.slice(1), [path.join(s.dir, 'bin/aside'), 'p2']);
  assert.match(on.args[on.args.indexOf('--allowedTools') + 1], /mcp__meow_browser__read_page/);
  assert.equal(on.args[on.args.indexOf('--disallowedTools') + 1], 'Bash');
  assert.equal((await s.call('GET', `/api/depts/${id}`)).data.roles.find((r) => r.id === 'coder').browser, '');

  const log = path.join(s.dir, 'aside-log');
  const rpc = (requests) => new Promise((resolve) => {
    const child = spawn(command, args, { env: { ...process.env, FAKE_ASIDE_LOG: log }, stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      replies.push(...lines.map((l) => JSON.parse(l)));
      if (replies.length === requests.length) { child.stdin.end(); resolve(replies.sort((a, b) => a.id - b.id)); }
    });
    requests.forEach((r, i) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, ...r })}\n`));
  });
  const read = (url, extra) => ({ method: 'tools/call', params: { name: 'read_page', arguments: { url, ...extra } } });
  const blocked = ['file:///etc/passwd', 'http://localhost:4777/', 'http://127.1/', 'http://[::1]/', 'http://192.168.0.1/', 'http://2130706433/', 'javascript:alert(1)', 'https://me:pw@example.com/'];
  const [hello, list, page, next, moved, other, ...no] = await rpc([
    { method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { method: 'tools/list' },
    read('https://example.com/"+process.exit()+"'), read('https://example.com/a', { offset: 20000 }), read('https://example.com/moved'),
    { method: 'tools/call', params: { name: 'exec', arguments: {} } }, ...blocked.map((u) => read(u)),
  ]);
  assert.equal(hello.result.serverInfo.name, 'meow-browser');
  assert.deepEqual(list.result.tools.map((x) => x.name), ['read_page']);
  assert.match(page.result.content[0].text, /글자: 0~20000 \/ 25000 \(이어 읽으려면 offset 20000\)[\s\S]*- 다음 글: https:\/\/example\.com\/next/);
  assert.match(next.result.content[0].text, /글자: 20000~25000 \/ 25000\n/);
  assert.ok(moved.result.isError && !moved.result.content[0].text.includes('가가'));
  assert.ok(other.error);
  assert.ok(no.length === blocked.length && no.every((r) => r.result.isError));
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 3, '막은 주소는 브라우저를 열지 않는다');
  assert.ok(calls.every((c) => c[0] === '--profile' && c[1] === 'p2' && c[2] === 'repl'));
});

test('리서처의 Codex와 agy 인자, 프로필 목록 해석', () => {
  const base = { dept: { harness: { skills: {} } }, cwd: '/tmp', text: '', skills: [], buildSystem: () => '', asideBin: '/x/aside', home: '/none' };
  const role = { kind: 'researcher', perm: 'edit', browser: '리서치 "1"' };
  const codex = codexPlan({ ...base, role }).args;
  assert.ok(codex.includes('web_search="live"'));
  assert.ok(codex.some((a) => a.startsWith('mcp_servers.meow_browser=') && a.includes('"리서치 \\"1\\""')));
  assert.ok(!codexPlan({ ...base, role: { ...role, kind: 'coder' } }).args.some((a) => a.includes('mcp_servers')));
  const agy = agyPlan({ ...base, role: { ...role, engine: 'agy' } }).args;
  assert.ok(!agy.some((a) => a.includes('meow_browser')));
  const system = systemPrompt({ company: { name: 'a', cwd: '/' }, dept: { name: 'b', goal: 'c', roles: [], harness: { version: 1, rules: [] } }, role: { ...role, engine: 'agy' } });
  assert.match(system, /외부 브라우저는 연결되어 있지 않다/);
  assert.deepEqual(parseProfiles('[{"profileId":"Default"}]'), [{ id: 'Default', label: 'Default' }]);
  assert.deepEqual(parseProfiles('error: not logged in'), []);
});

test('PL/PM의 질문은 따로 모이고, 답하면 사라진다', async (t) => {
  const s = await setup(t);
  const id = await s.dept();
  const ask = async (text) => { await s.call('POST', `/api/depts/${id}/command`, { text }); return s.until(id, (x) => x.status === 'waiting' && x.ask); };
  const made = await ask('질문해');
  assert.deepEqual(made.ask.questions, [{ question: '첫 시장은 어디로 할까요?', options: ['미국', '일본'] }, { question: '예산은 얼마인가요?', options: [] }]);
  assert.equal((await s.call('GET', '/api/state')).data.companies[0].depts[0].asking, true);
  const loose = await ask('섞어서질문');
  assert.deepEqual(loose.ask.questions.map((q) => q.question), ['챔피언이 무엇인지 알려 주시겠어요?']);
  assert.equal(loose.ask.guessed, true);
  // 질문 칸이 생기기 전에 저장된 부서
  delete s.app.store.depts.get(id).ask;
  assert.equal((await s.call('GET', `/api/depts/${id}`)).data.ask.questions.length, 1);
  await s.call('POST', `/api/depts/${id}/command`, { text: '미국으로 해' });
  assert.equal((await s.call('GET', `/api/depts/${id}`)).data.ask, null);
  assert.equal((await s.until(id, (x) => x.status === 'done')).ask, null);
});

test('질문 해석', () => {
  assert.deepEqual(guessQuestions('보고입니다. 링크는 https://a.b/?x=1 입니다.\n- **어디로 갈까요?** 정해 주세요.\n2. 언제 할까?'), [{ question: '어디로 갈까요?', options: [] }, { question: '언제 할까?', options: [] }]);
  assert.deepEqual(parseMaster('{"say":"x","status":"ask","questions":["하나?",{"question":"둘?","options":["a","a",3]},{"options":["b"]}]}').questions, [{ question: '하나?', options: [] }, { question: '둘?', options: ['a'] }]);
});

test('PL/PM이 프로젝트의 계획, 진행, 위험을 이끌고 새 목표에 맞춘다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const early = await s.until(id, (x) => x.project);
  assert.deepEqual(early.project.steps.map((x) => x.state), ['doing', 'todo', 'todo']);
  assert.equal(early.project.risks.length, 1);
  const end = await s.until(id, (x) => x.status === 'done');
  assert.deepEqual(end.project.steps.map((x) => x.state), ['done', 'done', 'done']);
  assert.deepEqual(end.project.risks, [], '사라진 위험은 지운다');
  assert.equal(end.project.doneWhen.length, 2, '적지 않은 칸은 남는다');
  assert.deepEqual(end.prompts.filter((p) => p.outcome).map((p) => p.outcome), ['working', 'done']);
  const lead = () => s.log().filter((l) => l.isMaster);
  assert.match(lead()[0].input, /현황판\] 아직 비어 있다/);
  assert.doesNotMatch(lead()[1].input, /현황판/, '이어지는 세션에는 되풀이하지 않는다');
  await s.call('POST', `/api/depts/${id}/harness`, { goal: '두 번째 화면까지 완성' });
  assert.equal((await s.call('GET', `/api/depts/${id}`)).data.project.stale, true);
  await s.call('POST', `/api/depts/${id}/command`, { text: '이어서 해' });
  await s.until(id, (x) => x.status === 'done' && tasks(x).length === 10 && !x.project.stale);
  assert.match(lead()[2].input, /목표를 바꿨다[\s\S]*첫 화면이 휴대폰과 PC에서 열린다/);
});

test('예전 부서의 프롬프트 마스터는 PL/PM으로 이어진다', async (t) => {
  const s = await setup(t);
  const [plain, named] = [await s.dept({ start: true }), await s.dept({ name: '이름을 고친 부서' })];
  await s.until(plain, (x) => x.status === 'done');
  const old = (id, name, brief) => {
    const dept = s.app.store.depts.get(id);
    delete dept.led;
    delete dept.project;
    Object.assign(dept.roles[0], { name, brief });
    s.app.store.saveDept(dept);
  };
  old(plain, '프롬프트 마스터', '사장의 지시를 해석해 팀원별 프롬프트로 쪼개고, 보고를 검토해 목표에 닿을 때까지 다음 지시를 내린다. 직접 만들지 않고 팀원에게 맡긴다.');
  old(named, '김 실장', '내가 정한 일');
  await s.restart();
  const lead = async (id) => (await s.call('GET', `/api/depts/${id}`)).data.roles[0];
  const first = await lead(plain);
  assert.deepEqual([first.name, first.brief], [ROLE_PRESETS[0].name, ROLE_PRESETS[0].brief]);
  assert.deepEqual([(await lead(named)).name, (await lead(named)).brief], ['김 실장', '내가 정한 일']);
  await s.call('POST', `/api/depts/${plain}/command`, { text: '이어서 해' });
  await s.until(plain, (x) => x.project);
  const turn = s.log().filter((l) => l.isMaster).at(-1);
  assert.equal(turn.session, first.sessionId, '세션이 끊기지 않는다');
  assert.match(turn.system, /PL이자 PM으로서/);
  assert.match(turn.input, /현황판\] 아직 비어 있다/);
  // 옛 이름으로 다시 고치면 그 뒤로는 바꾸지 않는다
  await s.call('POST', `/api/depts/${plain}/roles/master`, { name: '프롬프트 마스터' });
  await s.restart();
  assert.equal((await lead(plain)).name, '프롬프트 마스터');
});

test('현황판 해석', () => {
  assert.equal(projectFrom(undefined), null);
  assert.equal(projectFrom({ now: '', steps: [], done_when: 'x', risks: [{}] }), null);
  assert.deepEqual(projectFrom({ now: ' 진행 ', steps: [{ title: '가', state: '이상함' }, { state: 'done' }, null], risks: ['비용'] }), { now: '진행', steps: [{ title: '가', state: 'todo', note: '' }], risks: [{ risk: '비용', plan: '' }] });
  assert.deepEqual(projectFrom({ risks: [] }), { risks: [] });
});
