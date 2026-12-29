import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Engines } from '../server/engines.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const alive = (pid) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(fs.existsSync(`/proc/${pid}/status`) ? fs.readFileSync(`/proc/${pid}/status`, 'utf8') : ''); } catch { return false; } };

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-'));
  for (const name of ['bin', 'work', 'state']) fs.mkdirSync(path.join(dir, name));
  fs.symlinkSync(path.join(here, 'stubborn.mjs'), path.join(dir, 'bin', 'claude'));
  const stateDir = path.join(dir, 'state');
  const pids = path.join(dir, 'pids');
  const engines = new Engines({ PATH: `${path.join(dir, 'bin')}:${path.dirname(process.execPath)}`, stateDir });
  Object.assign(engines.env, { FAKE_PIDS: pids });
  const app = await startApp({ stateDir, port: 0, herdrSocket: path.join(dir, 'none.sock'), token: 'a'.repeat(48), engines });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  t.after(async () => { await close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, url, body) => (await fetch(`http://127.0.0.1:${app.port}${url}`, { method, headers: { authorization: `Bearer ${'a'.repeat(48)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const company = await call('POST', '/api/companies', { name: '시험', cwd: path.join(dir, 'work') });
  const dept = (start) => call('POST', '/api/depts', { companyId: company.id, name: '부서', goal: '시험', start, roles: ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude' })), rules: [], skills: {} });
  return { dir, pids, call, close, dept };
}

test('서버를 끄면 종료 신호를 무시하는 세션과 그 자식도 남지 않는다', async (t) => {
  const s = await setup(t);
  await s.dept(true);
  for (let i = 0; i < 200 && !fs.existsSync(s.pids); i++) await new Promise((r) => setTimeout(r, 25));
  const pids = JSON.parse(fs.readFileSync(s.pids, 'utf8'));
  t.after(() => pids.filter(alive).forEach((pid) => process.kill(pid, 'SIGKILL')));
  assert.deepEqual(pids.map(alive), [true, true]);
  const from = Date.now();
  await s.close();
  assert.deepEqual(pids.map(alive), [false, false]);
  assert.ok(Date.now() - from < 5000, '서버는 5초 안에 꺼진다');
});

test('파일이 많은 폴더도 이름 순서대로 앞부분을 보여 준다', async (t) => {
  const s = await setup(t);
  const { id } = await s.dept(false);
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(s.dir, 'work', `파일${i}.txt`), '');
  fs.mkdirSync(path.join(s.dir, 'work', '하위'));
  const r = await s.call('GET', `/api/depts/${id}/files?path=`);
  assert.deepEqual([r.cut, r.entries.length, ...r.entries.slice(0, 4).map((e) => e.name)], [true, 1000, '하위', '파일0.txt', '파일1.txt', '파일2.txt']);
});
