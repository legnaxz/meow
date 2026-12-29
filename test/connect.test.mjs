import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp } from '../server/app.mjs';
import { Devices, peerUrl } from '../server/devices.mjs';
import { Engines, agyPlan, claudePlan, codexPlan } from '../server/engines.mjs';
import { repoFrom, topo } from '../server/git.mjs';
import { ROLE_PRESETS } from '../server/roles.mjs';
import { Tailnet } from '../server/tailnet.mjs';
import { lanes } from '../web/git.js';

const here = path.dirname(fileURLToPath(import.meta.url));

async function meow(t, extra = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'meow-c-')));
  const [state, bin, cwd] = ['state', 'bin', 'work'].map((n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; });
  fs.symlinkSync(path.join(here, 'fake-claude.mjs'), path.join(bin, 'claude'));
  const engines = new Engines({ PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, stateDir: state });
  Object.assign(engines.env, { FAKE_LOG: path.join(root, 'log') });
  const token = crypto.randomBytes(24).toString('hex');
  const app = await startApp({ stateDir: state, port: 0, herdrSocket: path.join(root, 'none.sock'), token, engines, tailnet: new Tailnet({ bin: null }), ...extra });
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.port}`;
  const call = async (method, url, body, { as = token, headers = {} } = {}) => {
    const res = await fetch(base + url, { method, redirect: 'manual', headers: { ...(as ? { cookie: `meow=${as}` } : {}), 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null), cookie: /meow=([0-9a-f]+)/.exec(res.headers.get('set-cookie') || '')?.[1] };
  };
  const dept = async () => {
    const company = (await call('POST', '/api/companies', { name: '회사', cwd })).data.id;
    return (await call('POST', '/api/depts', { companyId: company, name: '팀', goal: '목표', roles: ROLE_PRESETS.map((r) => ({ ...r, engine: 'claude' })), rules: [], skills: {} })).data.id;
  };
  const allow = async (name, files, shared = false) => {
    const dir = path.join(root, name);
    for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); }
    const { key } = (await call('POST', '/api/data/local', { path: dir })).data;
    if (shared) await call('POST', `/api/data/${key}/share`, { shared: true });
    return { key, dir };
  };
  const info = async () => (await call('GET', '/api/devices')).data;
  return { root, state, cwd, app, base, call, dept, allow, info, token };
}

const until = async (check) => { for (let i = 0; i < 200; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } assert.fail('시간 안에 되지 않음'); };
const pairPhone = async (a, name = '내 폰') => { const { code } = (await a.call('POST', '/api/devices/code', { kind: 'browser' })).data; return (await a.call('POST', '/api/pair', { kind: 'browser', code, name }, { as: null })).cookie; };

test('휴대폰을 페어링하면 화면을 쓸 수 있고, 열어 둔 동안만 온라인이다', async (t) => {
  const a = await meow(t);
  assert.equal((await a.call('GET', '/api/state', null, { as: null })).status, 401);
  assert.equal((await fetch(`${a.base}/pair.html`)).status, 200);
  assert.equal((await fetch(`${a.base}/app.js`)).status, 401, '페어링 화면 말고는 열리지 않는다');
  const { code } = (await a.call('POST', '/api/devices/code', { kind: 'browser' })).data;
  assert.equal((await a.call('POST', '/api/pair', { kind: 'browser', code, name: 'x' }, { as: null, headers: { origin: 'https://evil.example' } })).status, 403);
  const made = await a.call('POST', '/api/pair', { kind: 'browser', code: code.toLowerCase().replace('-', ' '), name: '내\u202e 폰' }, { as: null });
  assert.equal(made.status, 200);
  assert.equal((await a.call('POST', '/api/pair', { kind: 'browser', code, name: '둘째' }, { as: null })).status, 400, '코드는 한 번만');
  const phone = made.cookie;
  assert.equal((await a.call('GET', '/api/state', null, { as: phone })).status, 200);
  assert.ok(!fs.readFileSync(path.join(a.state, 'devices.json'), 'utf8').includes(phone), '토큰은 지문만 남는다');
  assert.deepEqual((await a.info()).devices.map((d) => [d.name, d.online]), [['내 폰', false]]);

  const stop = new AbortController();
  await fetch(`${a.base}/api/events`, { headers: { cookie: `meow=${phone}` }, signal: stop.signal });
  assert.equal((await a.info()).devices[0].online, true);
  assert.deepEqual((await a.call('GET', '/api/state')).data.devices, { online: 1, total: 1 });
  stop.abort();
  await until(async () => !(await a.info()).devices[0].online);

  // 허용 목록과 페어링은 원래 컴퓨터에서만 바꾼다
  for (const [method, url, body] of [['POST', '/api/devices/code', {}], ['POST', '/api/data/local', { path: a.cwd }], ['POST', '/api/access', { open: true }], ['POST', '/api/google/connect', {}], ['POST', '/api/devices/connect', {}]]) assert.equal((await a.call(method, url, body, { as: phone })).status, 403, url);
  const other = await pairPhone(a, '다른 폰');
  const [first, second] = (await a.info()).devices;
  assert.equal((await a.call('DELETE', `/api/devices/${second.id}`, null, { as: phone })).status, 403, '남의 페어링은 못 끊는다');
  assert.equal((await a.call('DELETE', `/api/devices/${first.id}`)).status, 200);
  assert.equal((await a.call('GET', '/api/state', null, { as: phone })).status, 401, '끊으면 바로 막힌다');
  assert.equal((await a.call('GET', '/api/state', null, { as: other })).status, 200);
  assert.equal((await a.call('GET', '/peer/v1/hello', null, { as: null, headers: { authorization: `Bearer ${other}` } })).status, 401, '브라우저 토큰은 컴퓨터용 통로를 못 쓴다');
});

test('코드는 다섯 번 틀리거나 시간이 지나면 없어진다', () => {
  let now = 0;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-d-'));
  const d = new Devices({ stateDir, now: () => now });
  const claim = (code, kind = 'browser') => d.spend(code, kind);
  let { code } = d.issue('browser');
  for (let i = 0; i < 5; i++) assert.throws(() => claim('22222222'));
  assert.throws(() => claim(code), /쓸 수 있는 코드가 없습니다/);
  now += 61_000;
  ({ code } = d.issue('browser'));
  now += 10 * 60_000 + 1;
  assert.throws(() => claim(code), /쓸 수 있는 코드가 없습니다/);
  now += 61_000;
  ({ code } = d.issue('machine'));
  assert.throws(() => claim(code), /컴퓨터의 meow를 잇는 코드/);
  assert.doesNotThrow(() => claim(code, 'machine'));
  now += 61_000;
  for (let i = 0; i < 10; i++) assert.throws(() => claim('x'));
  assert.throws(() => claim(d.issue('browser').code), /너무 여러 번/);
  fs.rmSync(stateDir, { recursive: true });
  assert.equal(peerUrl('mac.tail1.ts.net:8477/x'), 'https://mac.tail1.ts.net:8477');
  assert.equal(peerUrl('http://100.101.1.2:4777'), 'http://100.101.1.2:4777');
  for (const no of ['http://192.168.0.3:4777', 'http://example.com', 'file:///etc', 'https://a:b@c.com', 'http://100.200.0.1.evil.com']) assert.throws(() => peerUrl(no), no);
});

test('컴퓨터 둘을 페어링하면 공유한 폴더만, 켜져 있을 때만 읽힌다', async (t) => {
  const a = await meow(t);
  const b = await meow(t);
  a.app.tailnet.info = { state: 'open', url: a.base };
  const open = await b.allow('자료', { '보고/가격.md': '사과 1000원', '.env': 'SECRET=1', '큰.bin': 'a\0b' }, true);
  await b.allow('비밀', { 'x.txt': '비밀' });
  fs.symlinkSync(path.join(b.root, '비밀'), path.join(open.dir, '몰래'));
  fs.symlinkSync(path.join(open.dir, '.env'), path.join(open.dir, 'env.txt'));
  const { code } = (await b.call('POST', '/api/devices/code', { kind: 'machine' })).data;
  assert.equal((await a.call('POST', '/api/devices/connect', { url: b.base, code })).status, 200);
  const [peer] = (await a.info()).devices;
  assert.equal(peer.online, true);
  assert.deepEqual(peer.shares.map((s) => s.name), ['자료']);
  await b.app.devices.pollAll();
  assert.deepEqual((await b.info()).devices.map((d) => [d.kind, d.online, d.reachable]), [['machine', true, true]], '한 번에 서로 이어진다');

  const { token } = a.app.devices.list[0];
  const raw = (url, method = 'GET') => fetch(b.base + url, { method, headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
  assert.equal(await raw('/api/state'), 401, '컴퓨터 토큰으로는 지시할 수 없다');
  assert.equal(await raw(`/peer/v1/files?share=${b.app.data.local[1].id}`), 404, '공유하지 않은 폴더');
  for (const p of ['../비밀/x.txt', '.env', 'env.txt', '몰래/x.txt', '/etc/passwd']) assert.equal(await raw(`/peer/v1/file?share=${open.key}&path=${encodeURIComponent(p)}`), 400, p);

  const id = await a.dept();
  const key = `${peer.id}/${open.key}`;
  assert.equal((await a.call('POST', `/api/depts/${id}/data`, { keys: ['s_0000'] })).status, 400);
  assert.equal((await a.call('POST', `/api/depts/${id}/data`, { keys: [key] })).status, 200);
  const dept = a.app.store.depts.get(id);
  const role = dept.roles.find((r) => r.kind === 'coder');
  const use = (tool, input, who = role) => a.app.data.tool(dept, who, a.cwd, tool, input);
  assert.match(await use('list_files', { source: '자료' }), /\[폴더\] 보고\n큰\.bin/);
  assert.doesNotMatch(await use('list_files', { source: key }), /env|몰래/);
  assert.match(await use('read_file', { source: key, path: '보고/가격.md' }), /사과 1000원/);
  assert.match(await use('find_files', { query: '가격' }), /보고\/가격\.md/);
  await assert.rejects(use('read_file', { source: key, path: '큰.bin' }), /copy_file/);
  assert.equal(await use('copy_file', { source: key, path: '보고/가격.md' }), '복사했습니다: data/가격.md');
  assert.equal(fs.readFileSync(path.join(a.cwd, 'data/가격.md'), 'utf8'), '사과 1000원');
  await assert.rejects(use('copy_file', { source: key, path: '보고/가격.md' }, { ...role, perm: 'read' }), /권한/);
  await assert.rejects(use('list_files', { source: 's_0000' }), /이 부서의 자료가 아닙니다/);

  await b.call('POST', `/api/data/${open.key}/share`, { shared: false });
  await assert.rejects(use('read_file', { source: key, path: '보고/가격.md' }), /공유하지 않는/, '공유를 끄면 바로 막힌다');
  await b.call('POST', `/api/data/${open.key}/share`, { shared: true });
  b.app.devices.fetch = () => Promise.reject(new Error('꺼짐'));
  const real = a.app.devices.fetch;
  a.app.devices.fetch = () => Promise.reject(new Error('꺼짐'));
  await a.app.devices.pollAll();
  assert.equal((await a.info()).devices[0].online, false);
  await assert.rejects(use('read_file', { source: key, path: '보고/가격.md' }), /오프라인/);
  a.app.devices.fetch = real;
  await a.app.devices.pollAll();
  await a.call('DELETE', `/api/devices/${peer.id}`);
  await until(async () => !(await b.info()).devices.length);
  assert.equal(await raw('/peer/v1/hello'), 401);
  assert.equal((await a.call('GET', `/api/depts/${id}`)).data.data[0].gone, true);
});

test('팀원 세션은 부서가 고른 자료만 도구로 읽는다', async (t) => {
  const a = await meow(t);
  const one = await a.allow('하나', { 'a.txt': '가나다' });
  await a.allow('둘', { 'b.txt': '라마바' });
  for (const no of [os.homedir(), '/', a.state, a.root]) assert.equal((await a.call('POST', '/api/data/local', { path: no })).status, 400, no);
  const id = await a.dept();
  await a.call('POST', `/api/depts/${id}/data`, { keys: [one.key] });
  await a.call('POST', `/api/depts/${id}/git`, { repo: 'https://github.com/legnaxz/meow.git', graph: true });
  await a.call('POST', `/api/depts/${id}/command`, { text: '시작' });
  const log = await until(() => { try { return fs.readFileSync(path.join(a.root, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return null; } });
  assert.match(log[0].system, new RegExp(`${one.key}: 하나 \\(이 컴퓨터\\)`));
  assert.match(log[0].system, /저장소는 legnaxz\/meow이다/);
  const { command, args } = JSON.parse(log[0].args[log[0].args.indexOf('--mcp-config') + 1]).mcpServers.meow_data;
  const { url, token } = JSON.parse(fs.readFileSync(args[1], 'utf8'));
  assert.equal(fs.statSync(args[1]).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(log[0].args).includes(token), '토큰은 명령줄에 나오지 않는다');
  const child = spawn(command, args);
  t.after(() => child.kill());
  const lines = [];
  child.stdout.on('data', (d) => lines.push(...String(d).trim().split('\n').map((l) => JSON.parse(l))));
  const requests = [{ method: 'initialize' }, { method: 'tools/list' }, { method: 'tools/call', params: { name: 'read_file', arguments: { source: one.key, path: 'a.txt' } } }, { method: 'tools/call', params: { name: 'list_files', arguments: { source: '둘' } } }];
  child.stdin.write(requests.map((r, i) => `${JSON.stringify({ jsonrpc: '2.0', id: i, ...r })}\n`).join(''));
  await until(() => lines.length === 4);
  const reply = (i) => lines.find((l) => l.id === i).result;
  assert.deepEqual(reply(1).tools.map((x) => x.name), ['list_files', 'find_files', 'read_file', 'copy_file']);
  assert.match(reply(2).content[0].text, /가나다/);
  assert.equal(reply(3).isError, true);
  assert.equal((await fetch(url.replace(/[^/]+$/, 'coder2'), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' })).status, 401, '다른 팀원의 이름으로는 못 쓴다');
  assert.equal((await fetch(`${a.base}/api/state`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
});

test('엔진마다 자료 도구를 붙이는 방식', () => {
  const base = { dept: { harness: { skills: {} } }, cwd: '/tmp', text: '', skills: [], buildSystem: () => '', help: '', home: '/none', pluginDir: path.join(os.tmpdir(), 'meow-none'), dataServer: { command: 'node', args: ['x'] }, sources: [{ type: 'local', path: '/자료' }, { type: 'drive' }] };
  const role = { kind: 'coder', perm: 'edit' };
  const claude = claudePlan({ ...base, role: { ...role, perm: 'read' } }).args;
  assert.match(claude[claude.indexOf('--allowedTools') + 1], /mcp__meow_data/);
  assert.ok(codexPlan({ ...base, role }).args.some((a) => a.startsWith('mcp_servers.meow_data={command="node",args=["x"]')));
  const agy = agyPlan({ ...base, role }).args;
  assert.deepEqual(JSON.parse(agy[agy.indexOf('--settings') + 1]).permissions.allow, ['read_file(/자료)']);
  assert.ok(!claudePlan({ ...base, dataServer: undefined, role }).args.includes('--mcp-config'));
});

test('구글 드라이브: 로그인, 허용한 폴더만 읽기, 만료', async (t) => {
  let grant = 0;
  let expired = false;
  let off = true;
  let challenge;
  const files = { root: [{ id: 'work', name: '업무', mimeType: 'application/vnd.google-apps.folder' }], work: [
    { id: 'doc1', name: '기획서', mimeType: 'application/vnd.google-apps.document' }, { id: 'f1', name: '메모.txt', mimeType: 'text/plain', size: '3' }, { id: 'f2', name: '메모.txt', mimeType: 'text/plain', size: '3' },
    { id: 'cut', name: '바로 가기', mimeType: 'application/vnd.google-apps.shortcut' }, { id: 'hid', name: '.env', mimeType: 'text/plain' }] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (value, status = 200) => { res.writeHead(status); res.end(typeof value === 'string' ? value : JSON.stringify(value)); };
    let body = '';
    for await (const c of req) body += c;
    const form = new URLSearchParams(body);
    if (url.pathname === '/token') {
      if (expired) return send({ error: 'invalid_grant' }, 400);
      if (form.get('grant_type') === 'authorization_code' && crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url') !== challenge) return send({ error: 'bad_verifier' }, 400);
      return send({ access_token: `t${++grant}`, refresh_token: 'r', expires_in: 3600, refresh_token_expires_in: 604799 });
    }
    if (!/^Bearer t/.test(req.headers.authorization || '')) return send({}, 401);
    if (off) return send({ error: { message: 'disabled', errors: [{ reason: 'accessNotConfigured' }] } }, 403);
    if (url.pathname === '/about') return send({ user: { emailAddress: 'me@example.com' } });
    if (url.pathname === '/files') { const id = /'([^']+)' in parents/.exec(url.searchParams.get('q'))[1]; return send({ files: files[id] || [] }); }
    if (url.pathname === '/files/doc1/export') return send(url.searchParams.get('mimeType') === 'text/markdown' ? '# 기획' : 'docx');
    return send('abc');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${server.address().port}/`;
  const a = await meow(t, { googleUrls: { auth: `${at}auth`, token: `${at}token`, revoke: `${at}revoke`, api: at } });
  assert.equal((await a.call('POST', '/api/google/connect', { clientId: 'wrong' })).status, 400);
  assert.equal((await a.call('POST', '/api/google/connect', {})).status, 400, '처음에는 연결 파일이 있어야 한다');
  const start = new URL((await a.call('POST', '/api/google/connect', { clientId: '1-a.apps.googleusercontent.com', clientSecret: 's' })).data.url);
  assert.match(start.searchParams.get('scope'), /drive\.readonly$/);
  challenge = start.searchParams.get('code_challenge');
  const back = (state) => fetch(`${a.base}/google/callback?${new URLSearchParams({ state, code: 'c' })}`).then((r) => r.text());
  assert.match(await back('틀림'), /만료/);
  // Drive API가 꺼져 있으면 그 프로젝트에서 켜는 화면으로 보내고, 켜지면 이어진다.
  const moved = await fetch(`${a.base}/google/callback?${new URLSearchParams({ state: start.searchParams.get('state'), code: 'c' })}`, { redirect: 'manual' });
  assert.equal(moved.headers.get('location'), 'https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com&project=1');
  assert.equal((await a.info()).google.connected, false);
  off = false;
  a.app.google.link.at = 0;
  assert.equal((await a.call('GET', '/api/google/link')).data.state, 'connected');
  assert.ok((await a.info()).google.expires > Date.now() + 6 * 86400_000);
  assert.match(await back(start.searchParams.get('state')), /만료/, 'state는 한 번만');
  assert.equal((await a.info()).google.account, 'me@example.com');
  assert.deepEqual((await a.call('GET', '/api/google/folders')).data, [{ id: 'work', name: '업무' }]);
  const { key } = (await a.call('POST', '/api/data/drive', { folder: 'work', name: '업무' })).data;
  const box = a.app.data.open(key);
  assert.deepEqual((await box.list('')).entries.map((e) => e.name), ['기획서', '메모.txt', '메모.txt (2)']);
  assert.equal(String((await box.read('기획서', 'text')).bytes), '# 기획');
  assert.equal((await box.read('기획서', 'file')).name, '기획서.docx');
  await assert.rejects(box.read('../x', 'text'));
  expired = true;
  a.app.google.access = null;
  await assert.rejects(box.read('메모.txt', 'text'), /다시 연결/);
  assert.equal((await a.info()).google.connected, false);
  // 한 번 준비하면 연결을 끊어도 다음에는 로그인만 한다.
  await a.call('POST', '/api/google/disconnect');
  assert.equal(new URL((await a.call('POST', '/api/google/connect', {})).data.url).searchParams.get('client_id'), '1-a.apps.googleusercontent.com');
});

test('구글 드라이브: 새로 받은 연결 파일만 찾아 로그인 화면을 연다', async (t) => {
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-d-'));
  t.after(() => fs.rmSync(downloads, { recursive: true, force: true }));
  const put = (name, id, key = 'installed') => fs.writeFileSync(path.join(downloads, name), JSON.stringify({ [key]: { client_id: `${id}.apps.googleusercontent.com`, client_secret: 's' } }));
  put('client_secret_old.json', '1-old');
  fs.utimesSync(path.join(downloads, 'client_secret_old.json'), 1, 1);
  await new Promise((r) => setTimeout(r, 1100));
  const opened = [];
  const a = await meow(t, { google: { downloads, openUrl: (url) => opened.push(new URL(url)) } });
  const state = async () => (await a.call('GET', '/api/google/link')).data.state;
  assert.equal((await a.call('POST', '/api/google/expect', {}, { as: await pairPhone(a) })).status, 403);
  await a.call('POST', '/api/google/expect');
  put('other.json', '2-x');
  put('client_secret_web.json', '3-web', 'web');
  fs.writeFileSync(path.join(downloads, 'client_secret_half.json'), '{"inst');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(await state(), 'looking');
  const seen = (await a.call('GET', '/api/google/link')).data;
  assert.deepEqual([seen.web, seen.old.map((f) => f.name)], [true, ['client_secret_old.json']]);
  assert.equal(new URL((await a.call('POST', '/api/google/use', { name: 'client_secret_old.json' })).data.url).searchParams.get('client_id'), '1-old.apps.googleusercontent.com');
  assert.equal((await a.call('POST', '/api/google/use', { name: '../token' })).status, 400);
  await a.call('POST', '/api/google/expect');
  put('client_secret_new.json', '4-new');
  await until(async () => await state() === 'login');
  assert.deepEqual(opened.map((u) => u.searchParams.get('client_id')), ['4-new.apps.googleusercontent.com']);
  assert.equal((await a.info()).google.client, true);
  a.app.google.downloads = path.join(downloads, '없음');
  await a.call('POST', '/api/google/expect');
  await until(async () => await state() === 'blocked');
  await a.call('DELETE', '/api/google/expect');
  assert.equal(await state(), 'idle');
});

test('커밋 그래프: 작업 폴더의 브랜치와 병합', async (t) => {
  const a = await meow(t);
  const id = await a.dept();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=나', '-c', 'user.email=me@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: a.cwd, stdio: 'pipe' });
  assert.equal((await a.call('GET', `/api/depts/${id}/git`)).data.local, false);
  git('init', '-q', '-b', 'main');
  assert.deepEqual((await a.call('GET', `/api/depts/${id}/commits`)).data.commits, [], '커밋이 없는 저장소');
  git('commit', '-q', '--allow-empty', '-m', '처음');
  git('checkout', '-q', '-b', '작업');
  git('commit', '-q', '--allow-empty', '-m', '곁가지');
  git('checkout', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', '본줄기');
  git('merge', '-q', '--no-ff', '작업', '-m', '병합');
  git('remote', 'add', 'origin', 'git@github.com:legnaxz/meow.git');
  fs.writeFileSync(path.join(a.cwd, 'x'), '');
  assert.deepEqual((await a.call('GET', `/api/depts/${id}/git`)).data.remotes, ['legnaxz/meow']);
  await a.call('POST', `/api/depts/${id}/git`, { repo: 'legnaxz/meow' });
  const view = (await a.call('GET', `/api/depts/${id}/commits`)).data;
  assert.equal(view.from, 'local');
  assert.equal(view.changed, 1);
  assert.equal(view.commits.length, 4);
  assert.deepEqual(view.commits[0].refs, [{ name: 'main', head: true }]);
  assert.equal(view.commits[0].parents.length, 2);
  const { lines, width } = lanes(view.commits);
  assert.equal(width, 2);
  assert.deepEqual(lines[0].down, [0, 1]);
  assert.deepEqual(lines[3].up, [0, 1], '두 줄이 처음 커밋에서 다시 만난다');
  assert.equal((await a.call('POST', `/api/depts/${id}/git`, { repo: '그냥 글자' })).status, 400);
  const remote = { 'repos/o/r': { default_branch: 'main' }, 'repos/o/r/branches?per_page=100': [{ name: 'dev', commit: { sha: 'c' } }, { name: 'main', commit: { sha: 'b' } }] };
  const commit = (sha, parent, day) => ({ sha, parents: parent ? [{ sha: parent }] : [], commit: { message: `${sha}\n본문`, author: { name: 'x' }, committer: { date: `2026-01-0${day}` } } });
  const { Git } = await import('../server/git.mjs');
  const g = new Git(process.env);
  g.gh = async (route) => remote[route] || [commit('b', 'a', 2), commit('a', null, 1), ...(route.includes('dev') ? [commit('c', 'a', 3)] : [])];
  const far = await g.graph(a.cwd, 'o/r');
  assert.deepEqual([far.from, ...far.commits.map((c) => `${c.id}${c.refs.map((r) => r.name)}`)], ['github', 'cdev', 'bmain', 'a']);
});

test('저장소 이름과 커밋 순서', () => {
  for (const ok of ['legnaxz/meow', 'https://github.com/legnaxz/meow', 'https://github.com/legnaxz/meow.git', 'git@github.com:legnaxz/meow.git', 'ssh://git@github.com/legnaxz/meow.git', 'https://token@github.com/legnaxz/meow.git']) assert.equal(repoFrom(ok), 'legnaxz/meow', ok);
  for (const no of ['https://gitlab.com/a/b', 'a/..', '-x/y', 'a/b/c', 'a/b?x']) assert.equal(repoFrom(no), null, no);
  assert.deepEqual(topo([{ id: 'a', parents: [], at: 9 }, { id: 'b', parents: ['a'], at: 1 }]).map((c) => c.id), ['b', 'a']);
});

test('Tailscale: 다른 서비스의 포트를 덮어쓰지 않고, 우리가 연 것만 닫는다', async () => {
  const net = new Tailnet({ bin: '/x/tailscale' });
  const calls = [];
  let serve = { TCP: { 443: { HTTPS: true } }, Web: { 'mac.t.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } } };
  let status = { BackendState: 'Running', Self: { DNSName: 'mac.t.ts.net.' }, CertDomains: ['mac.t.ts.net'] };
  net.run = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'status') return { ok: true, stdout: JSON.stringify(status), said: '' };
    if (args[1] === 'status') return { ok: true, stdout: JSON.stringify(serve), said: '' };
    if (args.at(-1) === 'off') { delete serve.Web['mac.t.ts.net:8477']; delete serve.TCP[8477]; } else { serve.TCP[8477] = { HTTPS: true }; serve.Web['mac.t.ts.net:8477'] = { Handlers: { '/': { Proxy: args.at(-1) } } }; }
    return { ok: true, stdout: '', said: '' };
  };
  assert.equal((await net.refresh(4777)).state, 'closed');
  assert.equal((await net.open(4777)).url, 'https://mac.t.ts.net:8477');
  assert.ok(calls.includes('serve --bg --https=8477 http://127.0.0.1:4777'));
  assert.equal((await net.close(4777)).state, 'closed');
  serve.TCP[8477] = { HTTPS: true };
  await assert.rejects(net.open(4777), /다른 서비스/);
  serve = {};
  status = { ...status, CertDomains: null };
  await assert.rejects(net.open(4777), /HTTPS/);
});

test('기록 폴더는 작업 폴더로도 화면으로도 열리지 않고, 접속 토큰을 새로 만들 수 있다', async (t) => {
  const a = await meow(t);
  const id = await a.dept();
  const phone = await pairPhone(a);
  const sneaky = path.join(a.root, '링크');
  fs.symlinkSync(a.state, sneaky);
  for (const cwd of [a.state, path.join(a.state, 'depts'), sneaky]) assert.equal((await a.call('POST', `/api/depts/${id}/roles/coder`, { cwd }, { as: phone })).status, 400, cwd);
  // 홈처럼 기록 폴더를 품은 폴더는 쓸 수 있어도 그 안의 기록은 열리지 않는다
  fs.writeFileSync(path.join(a.state, 'token'), a.token);
  assert.equal((await a.call('POST', `/api/depts/${id}/roles/coder`, { cwd: a.root }, { as: phone })).status, 200);
  for (const [route, p] of [['file', 'state/token'], ['files', 'state'], ['file', '링크/token']]) assert.equal((await a.call('GET', `/api/depts/${id}/${route}?path=${encodeURIComponent(path.join(a.root, p))}`, null, { as: phone })).status, 403, p);
  assert.equal((await a.call('GET', `/api/depts/${id}/files?path=${encodeURIComponent(a.root)}`, null, { as: phone })).status, 200);

  assert.equal((await a.call('POST', '/api/token', {}, { as: phone })).status, 403);
  const { cookie } = await a.call('POST', '/api/token', {});
  assert.equal(fs.readFileSync(path.join(a.state, 'token'), 'utf8'), cookie);
  assert.equal((await a.call('GET', '/api/state')).status, 401, '앞의 토큰은 바로 막힌다');
  assert.equal((await a.call('GET', '/api/state', null, { as: cookie })).status, 200);
  assert.equal((await a.call('GET', '/api/state', null, { as: phone })).status, 200, '페어링은 그대로다');
  const plan = claudePlan({ dept: { harness: { skills: {} } }, role: { kind: 'coder', perm: 'read' }, text: '', skills: [], buildSystem: () => '', help: '', pluginDir: path.join(a.root, 'p'), secrets: ['/s/token'] }).args;
  assert.deepEqual(JSON.parse(plan[plan.indexOf('--settings') + 1]).permissions.deny, ['Read(//s/token)']);
});

test('자료 하나가 안 되어도 나머지는 찾고, 502는 오프라인으로 본다', async (t) => {
  const a = await meow(t);
  const one = await a.allow('하나', { '메모.txt': 'x' });
  const door = http.createServer((_, res) => { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<html>bad gateway</html>'); });
  await new Promise((r) => door.listen(0, '127.0.0.1', r));
  t.after(() => door.close());
  const url = `http://127.0.0.1:${door.address().port}`;
  const peer = { id: 'm_0123456789abcdef', kind: 'machine', name: '맥북', url, token: 'c'.repeat(64), tokenHash: 'x', createdAt: 0, lastSeenAt: 0, shares: [{ id: 's_1', name: '둘' }] };
  a.app.devices.list.push(peer);
  assert.match((await a.call('POST', '/api/devices/connect', { url, code: 'ABCD2345' })).data.error, /꺼져 있거나/);
  a.app.devices.peers.set(peer.id, { ok: true }); // 방금까지 온라인이던 컴퓨터
  const role = { perm: 'edit' };
  const use = (keys) => a.app.data.tool({ data: keys.map((key) => ({ key, name: '둘', type: 'device', where: '맥북' })) }, role, a.cwd, 'find_files', { query: '메모' });
  assert.match(await use([`${peer.id}/s_1`, one.key]), /메모\.txt[\s\S]*둘: 찾아보지 못했습니다/);
  await assert.rejects(use([`${peer.id}/s_1`]), /찾아볼 수 있는 자료가 없습니다/);
  await a.app.devices.poll(peer);
  const view = (await a.info()).devices[0];
  assert.deepEqual([view.online, view.problem], [false, null]);
  await assert.rejects(use([`${peer.id}/s_1`]), /지금 쓸 수 없어/);
  assert.match(await use([one.key]), /메모\.txt$/);
});
