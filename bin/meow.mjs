#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, renewToken } from '../server/config.mjs';

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`Node 20 이상이 필요합니다. 지금은 ${process.version}입니다.`);
  process.exit(1);
}

const config = loadConfig();
const base = `http://127.0.0.1:${config.port}`;
const link = `${base}/?token=${config.token}`;
const logFile = path.join(config.stateDir, 'server.log');

async function health() {
  try {
    const res = await fetch(`${base}/api/health`, { headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

async function start() {
  if (await health()) return console.log('이미 켜져 있습니다.');
  const log = fs.openSync(logFile, 'a', 0o600);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], { detached: true, stdio: ['ignore', log, log] });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (await health()) return console.log('서버를 켰습니다.');
    if (child.exitCode !== null) break;
  }
  console.error(`서버가 켜지지 않았습니다. 기록: ${logFile}`);
  process.exit(1);
}

const commands = {
  async run() {
    const { startApp } = await import('../server/app.mjs');
    const app = await startApp();
    console.log(`Meow가 ${base} 에서 실행 중입니다.`);
    let closing = false;
    const stop = async () => { if (closing) return; closing = true; await app.close(); process.exit(0); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  },
  start,
  async stop() {
    const alive = await health();
    if (!alive) return console.log('꺼져 있습니다.');
    process.kill(alive.pid, 'SIGTERM');
    for (let i = 0; i < 40 && await health(); i++) await new Promise((resolve) => setTimeout(resolve, 200)); // 세션을 정리할 시간
    if (await health()) { console.error(`서버가 아직 꺼지지 않았습니다. 기록: ${logFile}`); process.exit(1); }
    console.log('서버를 껐습니다.');
  },
  async open() {
    await start();
    console.log(`접속 링크 (다른 사람에게 보내지 마세요): ${link}`);
    if (process.env.MEOW_NO_BROWSER) return;
    const opener = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [link], { detached: true, stdio: 'ignore' });
    opener.on('error', () => {});
    opener.unref();
  },
  /** 다른 기기를 붙일 코드. 컴퓨터끼리 이을 때는 meow pair computer */
  async pair() {
    await start();
    const ask = async (method, route, body) => {
      const res = await fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      return data;
    };
    const kind = process.argv[3] === 'computer' ? 'machine' : 'browser';
    const { access } = await ask('GET', '/api/devices?fresh=1');
    const made = await ask('POST', '/api/devices/code', { kind });
    console.log(`페어링 코드: ${made.code} (10분 동안, 기기 하나)`);
    if (access.url) console.log(`주소: ${access.url}${kind === 'browser' ? '/pair.html' : ''}`);
    else console.log(`다른 기기의 접속이 닫혀 있습니다. ${base} 의 기기 창에서 접속을 열어 주세요.`);
  },
  /** 접속 링크를 새로 만든다. 앞의 링크와 그 링크로 연 화면은 더 쓸 수 없다. */
  async token() {
    if (await health()) {
      const res = await fetch(`${base}/api/token`, { method: 'POST', headers: { authorization: `Bearer ${config.token}` } });
      if (!res.ok) throw new Error((await res.json()).error);
    } else renewToken(config.stateDir);
    console.log(`새 접속 링크 (다른 사람에게 보내지 마세요): ${base}/?token=${loadConfig().token}`);
  },
  async status() { console.log((await health()) ? `켜져 있습니다: ${base}` : '꺼져 있습니다.'); },
};

const command = commands[process.argv[2] || 'open'];
if (!command) {
  console.error('사용법: meow [open|start|stop|status|run|pair|token]');
  process.exit(1);
}
await command();
