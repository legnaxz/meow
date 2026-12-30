import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { parseCodex } from '../server/engines.mjs';
import { setup, tasks } from './setup.mjs';

const read = async (s, id, work) => (await s.call('GET', `/api/depts/${id}${work ? `?work=${work}` : ''}`)).data;
const until = async (s, id, work, check) => {
  for (const end = Date.now() + 8000; Date.now() < end;) {
    const d = await read(s, id, work);
    if (check(d)) return d;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail('시간 안에 끝나지 않음');
};

test('한 부서의 두 작업이 함께 돌고 대화, 보고, 멈춤이 섞이지 않는다', async (t) => {
  const s = await setup(t, { delay: 150 });
  const id = await s.dept({ start: true });
  const first = (await read(s, id)).work;
  const second = (await s.call('POST', `/api/depts/${id}/works`, { text: '소개 글 쓰기\n짧게' })).data.id;
  assert.equal((await read(s, id)).work, second, '고르지 않으면 최근에 지시한 작업');
  await until(s, id, second, (d) => tasks(d).some((p) => p.status === 'running'));
  await s.call('POST', `/api/depts/${id}/pause`, { work: first });
  const b = await until(s, id, second, (d) => d.status === 'done');
  const a = await read(s, id, first);
  assert.deepEqual([a.status, b.title, tasks(b).length], ['paused', '소개 글 쓰기', 5]);
  assert.deepEqual(b.works.map((w) => [w.id, w.status]), [[first, 'paused'], [second, 'done']]);
  const ids = (d) => d.roles.map((r) => r.sessionId).filter(Boolean);
  assert.ok(ids(b).length >= 6 && !ids(a).some((x) => ids(b).includes(x)), '같은 팀원도 작업마다 대화가 따로');
  const opening = s.log().find((l) => l.isMaster && l.input.includes('소개 글 쓰기'));
  assert.match(opening.input, /이 부서의 다른 작업\]\n- 첫 화면 완성 \(지금 진행 중\)/);
  assert.match(opening.system, /지금 맡은 작업\n소개 글 쓰기/);

  await s.call('POST', `/api/depts/${id}/command`, { work: first, text: '이어서 해' });
  await until(s, id, first, (d) => d.status === 'done');
  assert.equal(tasks(await read(s, id, second)).length, 5, '다른 작업에는 쌓이지 않는다');

  // 하네스는 부서 전체에 적용된다
  await s.call('POST', `/api/depts/${id}/harness`, { addRule: '새 규칙', apply: 'restart' });
  for (const w of [first, second]) assert.deepEqual(ids(await read(s, id, w)), []);

  assert.equal((await s.call('DELETE', `/api/depts/${id}/works/${first}`)).status, 200);
  assert.equal((await s.call('GET', `/api/depts/${id}?work=${first}`)).status, 404);
  assert.equal((await s.call('DELETE', `/api/depts/${id}/works/${second}`)).status, 400, '마지막 작업은 남긴다');
});

test('작업이 여러 개여도 함께 일하는 팀원은 전체 한도를 넘지 않고, 모두 끝난다', async (t) => {
  const s = await setup(t, { delay: 60 });
  s.app.orchestrator.parallel = 2;
  const id = await s.dept();
  const works = [(await read(s, id)).work];
  await s.call('POST', `/api/depts/${id}/command`, { work: works[0], text: '모두동시에' });
  works.push((await s.call('POST', `/api/depts/${id}/works`, { text: '모두동시에' })).data.id);
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, s.app.orchestrator.busyWorkers()); }, 3);
  t.after(() => clearInterval(watch));
  for (const w of works) assert.equal(tasks(await until(s, id, w, (d) => d.status === 'done')).length, 6);
  assert.equal(most, 2);
});

/** 작업이 생기기 전의 모양으로 되돌린다. */
function old(dept) {
  const { works: [{ id, createdAt, at, title, sessions, usage, ...work }], ...rest } = dept;
  return { ...rest, ...work, roles: rest.roles.map((r) => ({ ...r, sessionId: null, turns: 0, ...sessions[r.id] })) };
}

test('작업이 생기기 전의 부서는 작업 하나로 옮겨져 같은 대화로 이어진다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const before = await s.until(id, (d) => d.status === 'done');
  await s.restart();
  const file = path.join(s.dir, 'state', 'depts', `${id}.json`);
  const was = JSON.stringify(old(JSON.parse(fs.readFileSync(file, 'utf8'))));
  s.app.store.depts.clear();
  s.app.store.pending.clear();
  fs.writeFileSync(file, was);
  await s.restart();
  const d = await read(s, id);
  assert.deepEqual([d.works.length, d.title, d.status], [1, '첫 화면 완성', 'done']);
  assert.deepEqual(d.prompts, before.prompts);
  assert.deepEqual(d.project, before.project);
  assert.deepEqual(d.roles.map((r) => r.sessionId), before.roles.map((r) => r.sessionId));
  assert.equal(fs.readFileSync(path.join(s.dir, 'state', 'depts-before-works', `${id}.json`), 'utf8'), was, '옮기기 전 사본');
  await s.call('POST', `/api/depts/${id}/command`, { text: '이어서' });
  await s.until(id, (x) => x.status === 'done' && tasks(x).length === 10);
  assert.ok(s.log().some((l) => l.resumed && l.session === before.roles[0].sessionId && l.input.includes('이어서')));
});

test('사용량은 작업마다 쌓이고, 캐시에서 읽은 것은 따로 센다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const d = await s.until(id, (x) => x.status === 'done');
  const turns = d.roles.reduce((n, r) => n + (r.turns || 0), 0);
  assert.deepEqual(d.usage, { input: 15 * turns, cached: 100 * turns, output: 7 * turns });
  const seen = [];
  parseCodex({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 9 } }, {}, (e) => seen.push(e));
  assert.deepEqual(seen, [{ type: 'usage', input: 20, cached: 80, output: 9 }]);
});

test('보관함은 작업마다의 대화를 모두 담고, 작업이 생기기 전에 보관한 것도 되살린다', async (t) => {
  const s = await setup(t);
  const id = await s.dept({ start: true });
  const first = await s.until(id, (d) => d.status === 'done');
  const { data: { id: second } } = await s.call('POST', `/api/depts/${id}/works`, { text: '둘째 일' });
  const later = await until(s, id, second, (d) => d.status === 'done');
  const { data: { id: box } } = await s.call('POST', `/api/companies/${s.company}/archive`);
  const [tab] = (await s.call('GET', `/api/archives/${box}`)).data.tabs;
  assert.ok(tab.sessions.some((x) => x.id === later.roles[0].sessionId && x.who === 'PL/PM (둘째 일)' && x.state === 'ok'));
  // 첫 작업만 있던 옛 모양으로 바꿔 놓는다
  const file = path.join(s.dir, 'state', 'archives', box, 'archive.json');
  const a = JSON.parse(JSON.parse(fs.readFileSync(file, 'utf8')).body);
  a.tabs[0].dept = old(a.tabs[0].dept);
  const body = JSON.stringify(a);
  fs.writeFileSync(file, JSON.stringify({ digest: crypto.createHash('sha256').update(body).digest('hex'), body }));
  const back = (await s.call('POST', `/api/archives/${box}/restore`, {})).data;
  assert.ok(back.results[0].ok, JSON.stringify(back));
  const d = await read(s, id);
  assert.deepEqual([d.works.length, d.roles.map((r) => r.sessionId)], [1, first.roles.map((r) => r.sessionId)]);
});
