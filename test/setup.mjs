// 여러 시험이 함께 쓰는 준비: 가짜 CLI와 herdr로 서버를 하나 켠다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Engines } from '../server/engines.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { fakeHerdr } from './fake-herdr.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));

export async function setup(t, { delay = 10, herdr = false } = {}) {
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
  return { dir, desk, engines, cwd, company, call, dept, until, log, get app() { return app; }, async restart() { await app.close(); app = await startApp(options); } };
}

export const tasks = (d) => d.prompts.filter((p) => p.kind === 'task');
