import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Engines } from '../server/engines.mjs';
import { systemPrompt } from '../server/harness.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { Tailnet } from '../server/tailnet.mjs';
import { projectOk, risksIn } from '../server/vercel.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const until = async (check) => { for (let i = 0; i < 300; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } assert.fail('시간 안에 되지 않음'); };

async function meow(t, { login = true, tools = ['gh', 'vercel'] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'meow-p-')));
  const [state, bin, cwd, log, sys] = ['state', 'bin', 'work', 'log', 'sys'].map((n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; });
  for (const name of ['claude', ...tools]) fs.symlinkSync(path.join(here, `fake-${name}.mjs`), path.join(bin, name));
  // 이 컴퓨터에 진짜 gh나 vercel이 있어도 부르지 않는다
  for (const name of ['git', 'sh']) fs.symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), path.join(sys, name));
  fs.symlinkSync(process.execPath, path.join(sys, 'node'));
  const engines = new Engines({ PATH: `${bin}:${sys}`, stateDir: state });
  engines.env = Object.assign(engines.env, { FAKE_LOG: log });
  const flag = (name, on = true) => (on ? fs.writeFileSync(path.join(log, name), name === 'gh-user' ? 'nyang' : '') : fs.rmSync(path.join(log, name), { force: true }));
  if (login) { flag('gh-user'); flag('vercel-user'); }
  const token = crypto.randomBytes(24).toString('hex');
  const app = await startApp({ stateDir: state, port: 0, herdrSocket: path.join(root, 'none.sock'), token, engines, tailnet: new Tailnet({ bin: null }) });
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = async (method, url, body, as = token) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${url}`, { method, headers: { cookie: `meow=${as}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const company = (await call('POST', '/api/companies', { name: '회사', cwd })).data.id;
  const make = (more) => call('POST', '/api/depts', { companyId: company, name: '팀', goal: '목표', roles: ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude' })), rules: [], skills: {}, ...more });
  const said = (name) => { try { return fs.readFileSync(path.join(log, `${name}.log`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  const write = (file, text = 'x') => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); };
  const dept = async (id) => (await call('GET', `/api/depts/${id}`)).data;
  return { root, cwd, state, app, call, make, said, flag, write, dept };
}
const origin = (cwd) => execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' }).trim();
const site = { mode: 'button', project: 'shop', team: 'cats' };

test('로그인: 코드와 승인 주소를 보여 주고, 승인하면 계정이 나온다', async (t) => {
  const a = await meow(t, { login: false });
  const view = async () => (await a.call('GET', '/api/accounts')).data;
  assert.deepEqual([(await view()).github.account, (await view()).vercel.account], [null, null]);
  await a.call('POST', '/api/accounts/github/login', {});
  await a.call('POST', '/api/accounts/vercel/login', {});
  const waiting = await until(async () => { const v = await view(); return v.github.login.url && v.vercel.login.url && v; });
  assert.deepEqual(waiting.github.login, { state: 'waiting', url: 'https://github.com/login/device', code: 'AB12-CD34' });
  assert.equal(waiting.vercel.login.url, 'https://vercel.com/oauth/device?user_code=WXYZ-1234');
  a.flag('approve-gh');
  a.flag('approve-vercel');
  const done = await until(async () => { const v = await view(); return v.github.account && v.vercel.account && v; });
  assert.deepEqual([done.github.account, done.vercel.account, done.vercel.teams[0].slug], ['nyang', 'nyang', 'cats']);
  assert.ok(a.said('gh').some((c) => c.join(' ').startsWith('auth setup-git')));
  assert.equal((await a.call('POST', '/api/accounts/other/login', {})).status, 404);

  const { code } = (await a.call('POST', '/api/devices/code', { kind: 'browser' })).data;
  const res = await fetch(`http://127.0.0.1:${a.app.port}/api/pair`, { method: 'POST', body: JSON.stringify({ kind: 'browser', code, name: '폰' }) });
  const phone = /meow=([0-9a-f]+)/.exec(res.headers.get('set-cookie'))[1];
  assert.equal((await a.call('POST', '/api/accounts/github/login', {}, phone)).status, 403, '로그인은 원래 컴퓨터에서만');
});

test('로그인을 취소하면 기다리던 CLI가 꺼지고 다시 시작할 수 있다', async (t) => {
  const a = await meow(t, { login: false });
  const login = async () => (await a.call('GET', '/api/accounts')).data.github.login;
  await a.call('POST', '/api/accounts/github/login', {});
  await until(async () => (await login()).url);
  await a.call('DELETE', '/api/accounts/github/login');
  assert.equal((await login()).state, 'idle');
  await a.call('POST', '/api/accounts/github/login', {});
  assert.equal((await until(async () => { const l = await login(); return l.url && l; })).state, 'waiting');
});

test('CLI가 없고 설치할 수도 없으면 이유를 알린다', async (t) => {
  const a = await meow(t, { login: false, tools: [] });
  const view = (await a.call('GET', '/api/accounts')).data;
  assert.deepEqual([view.github.ready, view.github.canInstall, view.vercel.ready, view.vercel.canInstall], [false, false, false, false]);
  await a.call('POST', '/api/accounts/github/login', {});
  assert.match((await until(async () => { const l = (await a.call('GET', '/api/accounts')).data.github.login; return l.state === 'failed' && l; })).error, /cli\.github\.com/);
});

test('새 부서: 저장소를 비공개로 만들어 잇고, 파일은 올리지 않는다', async (t) => {
  const a = await meow(t);
  a.write('index.html');
  assert.match((await a.make({ github: { mode: 'new', repo: 'taken' } })).data.error, /이미 있습니다/);
  assert.equal((await a.call('GET', '/api/state')).data.companies[0].depts.length, 0, '저장소가 안 되면 부서도 만들지 않는다');
  const { data } = await a.make({ github: { mode: 'new', repo: 'cat-shop' } });
  assert.equal((await a.dept(data.id)).git.repo, 'nyang/cat-shop');
  assert.equal(origin(a.cwd), 'https://github.com/nyang/cat-shop.git');
  assert.deepEqual(a.said('gh').filter((c) => c[1] === 'create').at(-1), ['repo', 'create', 'nyang/cat-shop', '--private']);
  assert.match((await a.make({ github: { mode: 'new', repo: 'other' } })).data.error, /이미 nyang\/cat-shop에 연결/);
  assert.equal((await a.make({ github: { mode: 'new', repo: 'cat-shop' } })).status, 200, '다시 눌러도 또 만들지 않는다');
  assert.equal(a.said('gh').filter((c) => c[1] === 'create').length, 2);
  assert.equal((await a.call('GET', `/api/accounts?cwd=${encodeURIComponent(a.cwd)}`)).data.folder.remotes[0], 'nyang/cat-shop');
});

test('새 부서: 빈 폴더면 있는 저장소를 받고, 파일이 있으면 그대로 둔다', async (t) => {
  const a = await meow(t);
  const full = await a.make({ github: { mode: 'existing', repo: 'https://github.com/nyang/shop' } });
  assert.equal(origin(a.cwd), 'https://github.com/nyang/shop.git');
  assert.equal((await a.dept(full.data.id)).git.repo, 'nyang/shop');
  const other = path.join(a.root, 'full');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'a'), '');
  assert.equal((await a.make({ cwd: other, github: { mode: 'existing', repo: 'nyang/shop' } })).status, 200);
  assert.deepEqual(fs.readdirSync(other), ['a']);
});

test('Vercel: 확인한 파일만 올리고, 비밀 파일과 .gitignore 파일은 뺀다', async (t) => {
  const a = await meow(t);
  for (const f of ['index.html', '.env', 'notes/memo.txt', 'keep.txt']) a.write(f);
  a.write('.gitignore', 'notes/\nkeep.txt\n');
  execFileSync('git', ['init', '-q'], { cwd: a.cwd });
  const { id } = (await a.make({ vercel: site })).data;
  const url = `/api/depts/${id}/vercel`;
  assert.equal(a.said('vercel').some((c) => c[0] === 'deploy' && !c.includes('--help')), false, '부서를 만드는 것만으로는 아무것도 올리지 않는다');
  const seen = (await a.call('POST', `${url}/check`, {})).data;
  assert.equal(seen.made, true);
  assert.deepEqual(seen.risks.map((r) => r.path), ['.env', 'keep.txt', 'notes/']);
  assert.equal((await a.call('POST', `${url}/deploy`, {})).status, 400, '확인 없이는 올리지 않는다');
  const missed = await a.call('POST', `${url}/deploy`, { confirmed: true, exclude: ['notes/'], allow: ['keep.txt'] });
  assert.match(missed.data.error, /확인하지 않은 파일.*\.env/);
  assert.equal((await a.dept(id)).vercel.last, undefined);

  assert.equal((await a.call('POST', `${url}/deploy`, { confirmed: true, target: 'preview', exclude: ['.env', 'notes/'], allow: ['keep.txt'] })).status, 200);
  const last = await until(async () => { const v = (await a.dept(id)).vercel.last; return v?.state === 'done' && v; });
  assert.deepEqual([last.target, last.url], ['production', 'https://shop.vercel.app'], '새 프로젝트의 첫 배포는 정식 주소로 간다');
  assert.equal(fs.readFileSync(path.join(a.cwd, '.vercelignore'), 'utf8'), '/notes/\n/.env\n');
  const sent = () => a.said('vercel').filter((c) => c[0] === 'deploy' && !c.includes('--dry') && !c.includes('--help'));
  assert.deepEqual(sent()[0], ['deploy', '--json', '--yes', '--non-interactive', '--project', 'shop', '--scope', 'cats']);

  a.flag('break-build');
  await a.call('POST', `${url}/deploy`, { confirmed: true, target: 'production', exclude: [], allow: ['keep.txt'] });
  assert.match((await until(async () => { const v = (await a.dept(id)).vercel.last; return v.state === 'failed' && v; })).error, /npm run build/);
  assert.ok(sent()[1].includes('--prod'));
});

test('Vercel 자동 배포: 앱을 설치해야 하면 주소를 알리고, 끄면 연결도 끊는다', async (t) => {
  const a = await meow(t);
  assert.match((await a.make({ vercel: { ...site, mode: 'push' } })).data.error, /저장소를 먼저/);
  const { data } = await a.make({ github: { mode: 'existing', repo: 'nyang/shop' }, vercel: { ...site, mode: 'push' } });
  assert.match(data.problem, /Vercel 앱을 설치/);
  assert.equal((await a.dept(data.id)).vercel.problem.link, 'https://github.com/apps/vercel');
  a.flag('app-installed');
  await a.call('POST', `/api/depts/${data.id}/vercel`, { ...site, mode: 'push' });
  assert.equal((await a.dept(data.id)).vercel.problem, null);
  assert.equal((await a.call('POST', `/api/depts/${data.id}/git`, { repo: 'nyang/other' })).status, 400, '이어진 저장소는 자동 배포를 끄고 바꾼다');
  await a.call('POST', `/api/depts/${data.id}/vercel`, { mode: 'off' });
  assert.equal((await a.dept(data.id)).vercel, undefined);
  assert.deepEqual(a.said('vercel').filter((c) => c[1] === 'disconnect').at(-1).slice(0, 6), ['git', 'disconnect', '--project', 'shop', '--confirm-name', 'shop']);
});

test('올리면 곤란한 파일과 프로젝트 이름, 팀에게 알리는 말', () => {
  const files = ['.env', '.env.example', 'app/.env.production', 'data/a.csv', 'keys/server.pem', 'dist/a.js', 'dist/.env', 'monkey.js', '배포.md'];
  assert.deepEqual(risksIn(files, ['dist/', '배포.md', '없는파일'], true).map((r) => r.path), ['.env', 'app/.env.production', 'keys/server.pem', 'dist/.env', 'data/', 'dist/', '배포.md']);
  assert.deepEqual(risksIn(['data/a.csv'], [], false), []);
  for (const ok of ['shop', 'a.b_c-1']) assert.ok(projectOk(ok), ok);
  for (const no of ['', 'Shop', '-a', '--prod', 'a---b', '고양이', 'a b']) assert.ok(!projectOk(no), no);
  const dept = { name: 'd', goal: 'g', roles: [], harness: { version: 1, rules: [], skills: {} }, vercel: { mode: 'push', project: 'shop' } };
  assert.match(systemPrompt({ company: { name: 'c' }, dept, role: { name: 'r', brief: 'b', kind: 'coder' } }), /vercel 명령으로 배포하거나.*푸시 지시를 받았을 때만/);
});
