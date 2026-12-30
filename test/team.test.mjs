import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyPlan, claudePlan, codexPlan } from '../server/engines.mjs';
import { browse, places, search } from '../server/folders.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { listSkills } from '../server/skills.mjs';
import { parseProfiles } from '../server/aside.mjs';
import { systemPrompt } from '../server/harness.mjs';
import { spawn } from 'node:child_process';
import { here, setup, tasks } from './setup.mjs';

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
  assert.ok(!desk.get(pane).front, '터미널 쪽은 끈다');
  assert.equal(desk.get(p2).front.name, 'claude');
  assert.deepEqual(desk.sent, [], '부서를 만들어도 터미널에 글자를 보내지 않는다');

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

test('리서처는 고른 프로필로 읽기만 하는 브라우저를 쓴다', async (t) => {
  const s = await setup(t);
  await s.engines.loadModels();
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

test('새로 설치한 CLI는 화면으로 돌아오면 저절로 찾고, 달라진 것이 없으면 조용하다', async (t) => {
  const s = await setup(t);
  const { engines } = s;
  const again = () => { engines.scanned = 0; return engines.refresh(); };
  await engines.loadModels();
  assert.equal(await again(), false);
  assert.equal(engines.list().find((e) => e.id === 'codex').ok, false);
  fs.writeFileSync(path.join(s.dir, 'bin/codex'), '#!/bin/sh\n[ "$1" = --version ] && echo 1.0 || echo \'{"models":[{"slug":"m1","visibility":"list"}]}\'\n', { mode: 0o755 });
  assert.equal(await engines.refresh(), false, '방금 살폈으면 다시 살피지 않는다');
  engines.scanned = 0;
  assert.equal((await s.call('POST', '/api/engines')).status, 200);
  const codex = (await s.call('GET', '/api/state')).data.engines.find((e) => e.id === 'codex');
  assert.deepEqual([codex.ok, codex.models.map((m) => m.id)], [true, ['m1']]);
  assert.equal(await again(), false);
});
