import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, tasks } from './setup.mjs';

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
