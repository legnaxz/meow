import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agyPlan, claudePlan, codexPlan } from '../server/engines.mjs';
import { parseSolo } from '../server/harness.mjs';
import { setup, tasks } from './setup.mjs';

const view = async (s, dept, work) => (await s.call('GET', `/api/depts/${dept}?work=${work}`)).data;
const settle = async (s, dept, work, check = (d) => d.status !== 'running') => {
  for (const end = Date.now() + 8000; Date.now() < end;) {
    const d = await view(s, dept, work);
    if (check(d)) return d;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail('시간 안에 끝나지 않음');
};
const ask = async (s, text, company = s.company) => (await s.call('POST', `/api/companies/${company}/ask`, { text, engine: 'claude' })).data;

test('짧은 질문은 부서를 만들지 않고 한 턴으로 끝난다', async (t) => {
  const s = await setup(t);
  const { dept, work } = await ask(s, 'git stash가 뭐야?');
  const d = await settle(s, dept, work);
  assert.deepEqual([d.status, d.office, d.ask, d.prompts.length], ['done', true, null, 1]);
  assert.match(d.prompts[0].result, /git stash/);
  assert.equal(s.log().length, 1, 'PL/PM이나 다른 팀원을 부르지 않는다');
  assert.doesNotMatch(s.log()[0].system, /하나뿐인 목표|## 팀\n/);
  assert.equal((await s.call('GET', '/api/state')).data.companies[0].depts.filter((x) => !x.office).length, 0);

  // 이어 물으면 같은 대화, 새로 시키면 다른 대화
  await s.call('POST', `/api/depts/${dept}/command`, { work, text: '더 자세히' });
  await settle(s, dept, work, (x) => x.prompts.length === 2 && x.status === 'done');
  const other = await ask(s, '다른 질문');
  assert.equal(other.dept, dept);
  const o = await settle(s, dept, other.work);
  assert.deepEqual(s.log().map((l) => l.resumed), [false, true, false]);
  assert.notEqual(o.roles[0].sessionId, d.roles[0].sessionId);

  // 부서가 없으면 회사를 지울 때 함께 지운다
  assert.equal((await s.call('DELETE', `/api/companies/${s.company}`)).status, 200);
  assert.equal((await s.call('GET', `/api/depts/${dept}`)).status, 404);
});

test('사장실은 모든 회사의 질문과 멈춘 일을 모으고, 답하면 빠진다', async (t) => {
  const s = await setup(t);
  const other = path.join(s.dir, 'other');
  fs.mkdirSync(other);
  const second = (await s.call('POST', '/api/companies', { name: '둘째 회사', cwd: other })).data.id;
  const a = await ask(s, '질문해');
  const b = await ask(s, '혼자실패', second);
  const c = await s.dept({ goal: '질문해', start: true });
  await settle(s, a.dept, a.work);
  await settle(s, b.dept, b.work);
  await s.until(c, (d) => d.ask);
  const office = async () => (await s.call('GET', '/api/office')).data;
  let o = await office();
  assert.deepEqual(o.asks.map((x) => x.place).sort(), ['테스트 회사', '테스트 회사 · 출시팀']);
  assert.deepEqual(o.asks.find((x) => x.dept === a.dept).ask.questions, [{ question: '어느 쪽으로 할까요?', options: ['짧게', '길게'] }]);
  assert.deepEqual(o.stopped.map((x) => [x.company, x.work]), [[second, b.work]]);
  assert.match(o.stopped[0].reason, /일부러 실패/);
  assert.equal(s.log().find((l) => l.input.includes('혼자실패')).cwd, fs.realpathSync(other), '회사 폴더에서 일한다');
  await s.call('POST', `/api/depts/${a.dept}/command`, { work: a.work, text: '짧게' });
  await settle(s, a.dept, a.work, (d) => d.status === 'done');
  o = await office();
  assert.deepEqual([o.asks.length, o.recent[0].work], [1, a.work]);
});

test('부서의 작업도 팀원 한 명에게 맡기고, 나중에 PL/PM에게 넘길 수 있다', async (t) => {
  const s = await setup(t);
  const id = await s.dept();
  assert.equal((await s.call('POST', `/api/depts/${id}/works`, { text: '글', solo: 'master' })).status, 400);
  const { data: { id: work } } = await s.call('POST', `/api/depts/${id}/works`, { text: '소개 글 한 편', solo: 'marketing' });
  let d = await settle(s, id, work);
  assert.deepEqual([d.status, d.lead, d.prompts.map((p) => p.to)], ['done', 'marketing', ['marketing']]);
  assert.match(s.log()[0].system, /하나뿐인 목표\n첫 화면 완성/);
  await s.call('POST', `/api/depts/${id}/works/${work}/mode`, { solo: null });
  await s.call('POST', `/api/depts/${id}/command`, { work, text: '이제 팀이 나눠서 해' });
  d = await settle(s, id, work, (x) => x.status === 'done' && tasks(x).length === 5);
  const first = s.log().find((l) => l.isMaster);
  assert.match(first.input, /지금까지의 진행\]\n- 사장의 지시: 소개 글 한 편\n {2}마케팅의 답:/);
});

test('팀원이 고른 스킬만 남고, 부서에서 끈 스킬은 골라도 켜지지 않는다', () => {
  const home = fs.mkdtempSync('/tmp/meow-skill-');
  const skill = (key, native, more) => ({ key, name: key, description: '', path: `/s/${key}`, native, defaultOn: native.includes('claude'), ...more });
  const skills = [skill('write', ['claude']), skill('code', ['claude']), skill('gone', ['claude']), skill('shared', ['codex', 'agy']), skill('review', ['claude'], { path: null }), skill('p:x', ['claude'], { plugin: true })];
  const dept = { harness: { skills: { gone: false } } };
  const role = { kind: 'marketing', perm: 'edit', skills: ['write', 'gone'] };
  const plan = (run, r = role) => run({ dept, role: r, cwd: home, home, text: '', skills, help: '', pluginDir: `${home}/plugin`, buildSystem: (x) => JSON.stringify(x) });
  const settings = (p) => JSON.parse(p.args[p.args.indexOf('--settings') + 1]);
  const claude = settings(plan(claudePlan));
  assert.deepEqual(claude.skillOverrides, { code: 'off', gone: 'off', review: 'off' });
  assert.ok(claude.permissions.deny.includes('Skill(p:x)'));
  assert.deepEqual(settings(plan(claudePlan, { ...role, skills: null })).skillOverrides, { gone: 'off' });
  const codex = plan(codexPlan);
  assert.ok(codex.args.some((a) => a.includes('/s/shared/SKILL.md') && a.includes('enabled=false')));
  assert.deepEqual(JSON.parse(codex.input.split('\n')[1]).extraSkills.map((x) => x.key), ['write'], 'Claude에 원래 든 스킬은 다른 CLI에 알리지 않는다');
  assert.ok(settings(plan(agyPlan)).permissions.deny.includes('read_file(/s/shared)'));
  fs.rmSync(home, { recursive: true });
});

test('Claude에 원래 든 스킬을 배워 목록에 넣고, 쓴 횟수를 세고, 팀원별로 끈다', async (t) => {
  const s = await setup(t);
  const id = await s.dept();
  const run = async () => { const { data } = await s.call('POST', `/api/depts/${id}/works`, { text: '글', solo: 'marketing' }); return settle(s, id, data.id); };
  await run();
  const list = async () => (await s.call('GET', `/api/skills?dept=${id}`)).data.find((x) => x.key === 'code-review');
  assert.deepEqual([(await list()).sourceLabel, (await list()).used], ['Claude Code 기본', { marketing: 1 }]);
  assert.equal((await s.call('POST', `/api/depts/${id}/roles/marketing`, { skills: ['alpha'] })).status, 200);
  assert.deepEqual((await run()).roles.find((r) => r.id === 'marketing').loadedSkills, ['alpha']);
  await s.restart();
  assert.ok(await list(), '꺼서 보이지 않게 된 뒤에도 목록에 남는다');
  await s.call('POST', `/api/depts/${id}/roles/marketing`, { effort: 'low' });
  assert.deepEqual((await s.call('GET', `/api/depts/${id}`)).data.roles.find((r) => r.id === 'marketing').skills, ['alpha']);
});

test('바로 시킨 일은 탭 없이 보관되고, 되살리면 이미 있던 곳에 합쳐진다', async (t) => {
  const s = await setup(t, { herdr: true });
  const a = await ask(s, '첫 질문');
  const before = await settle(s, a.dept, a.work);
  const { data: { id: box } } = await s.call('POST', `/api/companies/${s.company}/archive`);
  const company = (await s.call('POST', '/api/companies', { name: '새 회사', cwd: s.cwd })).data.id;
  const b = await ask(s, '둘째 질문', company);
  await settle(s, b.dept, b.work);
  const tabs = () => s.app.herdr.workspaces().flatMap((x) => x.tabs).length;
  const had = tabs();
  const back = (await s.call('POST', `/api/archives/${box}/restore`, { target: company })).data;
  assert.ok(back.results.some((r) => r.ok && r.deptId === b.dept), JSON.stringify(back));
  assert.equal(tabs() - had, back.results.length - 1, '바로 시킨 일은 herdr 탭을 만들지 않는다');
  const d = await view(s, b.dept, a.work);
  assert.deepEqual([d.works.length, d.roles[0].sessionId], [2, before.roles[0].sessionId]);
});

test('혼자 한 답의 질문은 맨 끝의 블록에서만 떼어 낸다', () => {
  assert.deepEqual(parseSolo('답\n```questions\n[{"question":"무엇?","options":["가"]}]\n```\n'), { say: '답', questions: [{ question: '무엇?', options: ['가'] }] });
  for (const text of ['답\n```questions\n깨짐\n```', '왜 그럴까요?', '```questions\n["예시"]\n```\n이렇게 적습니다.']) assert.deepEqual(parseSolo(text), { say: text, questions: [] });
});
