// 요청을 받아 확인하고 알맞은 곳으로 보낸다. 실제 일은 routes/에 있다.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPEN_FILES, OWNER_ONLY, bearerOf, same } from './access.mjs';
import { listLocal, readLocal } from './data.mjs';
import { HttpError, bad } from './input.mjs';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

export function createServer(ctx, routes) {
  const { config, store, orchestrator, devices, data, google, access, clients, broadcast, cwdOf } = ctx;
  const table = Object.entries(routes).map(([key, run]) => {
    const owner = key.startsWith('OWNER ');
    const [method, pattern] = key.replace('OWNER ', '').split(' ');
    return { method, owner, parts: pattern.split('/'), run };
  });

  /** 페어링된 컴퓨터가 부르는 곳. 공유한 폴더의 목록과 파일만 읽을 수 있다. */
  async function peerRoute(req, res, url, json, bearer) {
    const device = devices.who(bearer);
    if (device?.kind !== 'machine') return json(401, { error: '페어링이 끊어졌습니다.' });
    devices.seen(device);
    const call = `${req.method} ${url.pathname}`;
    if (call === 'GET /peer/v1/hello') return json(200, { id: devices.me.id, name: devices.me.name, shares: data.shares() });
    if (call === 'DELETE /peer/v1/link') return json(200, void devices.remove(device.id, { tell: false }));
    const share = data.local.find((s) => s.shared && s.id === url.searchParams.get('share'));
    if (!share) return json(404, { error: '공유하지 않는 폴더입니다.' });
    try {
      if (call === 'GET /peer/v1/files') return json(200, listLocal(share.path, url.searchParams.get('path')));
      if (call === 'GET /peer/v1/file') {
        const { bytes } = readLocal(share.path, url.searchParams.get('path'));
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'no-store', 'content-length': bytes.length });
        return res.end(bytes);
      }
    } catch (error) { return json(400, { error: error.code ? '파일을 읽지 못했습니다.' : error.message }); }
    return json(404, { error: '없는 주소입니다.' });
  }

  /** 이 부서의 팀원 세션이 자료를 읽는 곳. */
  async function dataRoute(req, url, json, bearer) {
    const [, , , deptId, roleId, rest] = url.pathname.split('/');
    if (req.method !== 'POST' || rest !== undefined || !same(bearer || '', access.dataKey(deptId, roleId))) return json(401, { error: '이 자료를 읽을 권한이 없습니다.' });
    const dept = store.depts.get(deptId);
    const role = dept?.roles.find((r) => r.id === roleId && r.enabled);
    if (!role) return json(404, { error: '부서나 팀원이 없습니다.' });
    const body = await readBody(req);
    try { return json(200, { text: await data.tool(dept, role, role.cwd || cwdOf(dept), String(body.tool), body.input || {}) }); } catch (error) { return json(400, { error: error.code ? '자료를 읽지 못했습니다.' : error.message }); }
  }

  return http.createServer(async (req, res) => {
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value ?? { ok: true })); };
    try {
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
      // 이 서버는 명령을 실행할 수 있다. 다른 웹사이트가 브라우저를 통해 부르지 못하게 막는다.
      if (!access.canServe(req)) return json(403, { error: '허용되지 않은 주소입니다.' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(403, { error: '다른 사이트의 요청은 받지 않습니다.' });

      if (url.pathname === '/' && url.searchParams.has('token')) {
        if (!access.isOwner(url.searchParams.get('token'))) return json(401, { error: '접속 링크가 올바르지 않습니다.' });
        res.writeHead(302, { location: '/', 'set-cookie': access.cookie(req, config.token) });
        return res.end();
      }
      const bearer = bearerOf(req);
      if (url.pathname.startsWith('/peer/v1/')) return await peerRoute(req, res, url, json, bearer);
      if (url.pathname.startsWith('/data/v1/')) return await dataRoute(req, url, json, bearer);
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        const body = await readBody(req);
        try {
          if (body.kind === 'machine') return json(200, devices.claimMachine(body));
          const { token } = devices.claimBrowser(body);
          res.setHeader('set-cookie', access.cookie(req, token));
          return json(200);
        } catch (error) { return json(400, { error: error.message }); }
      }
      // 구글에서 돌아오는 주소. 다른 사이트를 거쳐 오므로 쿠키 대신 한 번만 쓰는 state로 확인한다.
      if (req.method === 'GET' && url.pathname === '/google/callback') {
        let message = '구글 드라이브를 연결했습니다. 이 창을 닫고 meow로 돌아가세요.';
        try {
          const enable = await google.finish(url.searchParams);
          broadcast({ type: 'state' });
          if (enable) { res.writeHead(302, { location: enable, 'cache-control': 'no-store' }); return res.end(); }
        } catch (error) { message = error.message; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(`<!doctype html><meta charset="utf-8"><title>Meow</title><p style="font:16px/1.6 sans-serif;margin:20vh auto;max-width:28em">${message.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}<br><a href="/">meow 열기</a></p>`);
      }
      const { owner, device } = access.who(req);
      if (!owner && device?.kind !== 'browser' && !(req.method === 'GET' && OPEN_FILES.has(url.pathname))) {
        // 다른 기기에서 처음 열었으면 페어링 화면으로 보낸다.
        if (url.pathname === '/' && !access.isHere(req)) { res.writeHead(302, { location: '/pair.html' }); return res.end(); }
        if (url.pathname.startsWith('/api/')) return json(401, { error: '접속 링크로 다시 열어 주세요.' });
        res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><title>Meow</title><p style="font:16px/1.6 sans-serif;margin:20vh auto;max-width:28em">herdr에서 "Meow 웹 화면 열기"를 실행하거나, meow 폴더에서 <code>scripts/meow.sh open</code>을 실행해 접속해 주세요.</p>');
      }

      if (url.pathname === '/api/health') return json(200, { ok: true, pid: process.pid });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 1500\n\n');
        clients.add(res);
        res.deviceId = device?.id;
        if (device) devices.opened(device.id, 1);
        req.on('close', () => { clients.delete(res); if (device) devices.opened(device.id, -1); });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const parts = url.pathname.split('/');
        for (const route of table) {
          const params = route.method === req.method && match(route.parts, parts);
          if (params && req.method !== 'GET' && orchestrator.frozen.has(params.id)) return json(409, { error: '지금 보관하는 중인 부서입니다.' });
          if (params && route.owner && !owner) return json(403, { error: OWNER_ONLY });
          if (params) return json(200, await route.run(params, req.method === 'GET' ? {} : await readBody(req), url.searchParams, { owner, device, renew: (token) => res.setHeader('set-cookie', access.cookie(req, token)) }));
        }
        return json(404, { error: '없는 주소입니다.' });
      }
      const file = path.join(WEB, path.normalize(url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(404, { error: '없는 파일입니다.' });
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': file.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache' });
      fs.createReadStream(file).pipe(res);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      if (!res.headersSent) json(error.status || 500, { error: error.message });
      else res.end();
    }
  });
}

function match(pattern, parts) {
  if (pattern.length !== parts.length) return null;
  const params = {};
  for (let i = 0; i < parts.length; i++) {
    if (pattern[i].startsWith(':')) params[pattern[i].slice(1)] = decodeURIComponent(parts[i]);
    else if (pattern[i] !== parts[i]) return null;
  }
  return params;
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, '내용이 너무 큽니다.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; } catch { throw bad('요청을 읽지 못했습니다.'); }
}
