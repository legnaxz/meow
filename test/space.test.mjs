import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { treeOf } from '../server/archive.mjs';
import { setup } from './setup.mjs';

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
