import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseAgy, parseCodex, parseCodexModels } from '../server/engines.mjs';
import { guessQuestions, parseMaster, projectFrom } from '../server/harness.mjs';
import { setup, tasks } from './setup.mjs';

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
  delete s.app.store.depts.get(id).works[0].ask;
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

test('현황판 해석', () => {
  assert.equal(projectFrom(undefined), null);
  assert.equal(projectFrom({ now: '', steps: [], done_when: 'x', risks: [{}] }), null);
  assert.deepEqual(projectFrom({ now: ' 진행 ', steps: [{ title: '가', state: '이상함' }, { state: 'done' }, null], risks: ['비용'] }), { now: '진행', steps: [{ title: '가', state: 'todo', note: '' }], risks: [{ risk: '비용', plan: '' }] });
  assert.deepEqual(projectFrom({ risks: [] }), { risks: [] });
});

test('서로 상관없는 일은 팀원 수만큼 동시에 하고, 한 팀원은 한 번에 하나만 한다', async (t) => {
  const s = await setup(t, { delay: 300 });
  const id = await s.dept();
  await s.call('POST', `/api/depts/${id}/command`, { text: '모두동시에' });
  await s.until(id, (x) => tasks(x).filter((p) => p.status === 'running').length === 6);
  await s.call('POST', `/api/depts/${id}/command`, { text: '하나 더', to: 'coder' });
  const d = (await s.call('GET', `/api/depts/${id}`)).data;
  assert.equal(tasks(d).find((p) => p.direct).status, 'queued', '코더가 하던 일을 끝낸 뒤 시작한다');
  await s.until(id, (x) => tasks(x).length === 7 && tasks(x).every((p) => p.status === 'done'));
});

test('목표만 적어도 부서가 만들어지고, 작업 폴더에 이어진 저장소를 쓴다', async (t) => {
  const s = await setup(t);
  const view = async (extra) => (await s.call('GET', `/api/depts/${await s.dept({ name: '', goal: '고양이 상점 첫 화면을 완성한다.\n휴대폰에서도 열려야 한다.', ...extra })}`)).data;
  assert.equal((await view()).name, '고양이 상점 첫 화면을 완성한다');
  assert.equal((await view()).git, undefined, '저장소가 아닌 폴더');
  fs.symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(s.dir, 'bin/git'));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/cats/shop.git']]) execFileSync('git', args, { cwd: s.cwd });
  assert.deepEqual((await view()).git, { repo: 'cats/shop' });
  assert.equal((await view({ github: { mode: 'off' } })).git, undefined, '쓰지 않음을 고르면 따른다');
  assert.equal((await s.call('POST', '/api/depts', { companyId: s.company, goal: ' ', roles: [] })).status, 400);
});
