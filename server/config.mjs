import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export function loadConfig(env = process.env) {
  // 플러그인으로 실행하든 직접 실행하든 같은 데이터를 보도록 위치를 고정한다.
  const stateDir = env.MEOW_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'meow');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  return {
    stateDir,
    host: env.MEOW_HOST || '127.0.0.1',
    port: Number(env.MEOW_PORT || 4777),
    parallel: Math.max(1, Math.floor(Number(env.MEOW_PARALLEL)) || 6),
    publicUrl: env.MEOW_PUBLIC_URL ? new URL(env.MEOW_PUBLIC_URL).origin : null,
    allowedHosts: (env.MEOW_ALLOWED_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean),
    herdrSocket: env.HERDR_SOCKET_PATH || path.join(os.homedir(), '.config', 'herdr', 'herdr.sock'),
    token: loadToken(stateDir),
  };
}

function loadToken(stateDir) {
  const file = path.join(stateDir, 'token');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch {}
  return renewToken(stateDir);
}

/** 접속 토큰을 새로 만든다. 앞의 접속 링크와 그 링크로 연 화면은 더 쓸 수 없다. */
export function renewToken(stateDir) {
  const file = path.join(stateDir, 'token');
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(`${file}.tmp`, token, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return token;
}

/** meow의 기록 폴더에서 팀원이 읽으면 안 되는 것. */
export const secretFiles = (stateDir) => [...['token', 'google.json', 'devices.json'].map((n) => path.join(stateDir, n)), path.join(stateDir, 'data-keys', '**')];

/** 파일이 폴더 안에 있는지. 대소문자나 한글 표기만 다른 경로, 심볼릭 링크로도 피할 수 없게 실제 폴더를 비교한다. */
export function within(file, dir) {
  let root;
  try { root = fs.statSync(dir, { bigint: true }); } catch { return false; }
  let at = path.resolve(file);
  try { at = fs.realpathSync(at); } catch {}
  for (;;) {
    try { const s = fs.statSync(at, { bigint: true }); if (s.dev === root.dev && s.ino === root.ino) return true; } catch {}
    if (path.dirname(at) === at) return false;
    at = path.dirname(at);
  }
}

/** 로그인 셸의 PATH. herdr나 launchd에서 시작하면 claude, codex가 PATH에 없는 경우가 많다. */
export function loginPath(env = process.env) {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '.local/bin', '.claude/local', '.bun/bin', '.volta/bin', '.npm-global/bin']
    .map((p) => (p.startsWith('/') ? p : path.join(os.homedir(), p)));
  const merge = (found) => [...new Set([...(found || '').split(':'), ...(env.PATH || '').split(':'), ...extra])].filter(Boolean).join(':');
  return new Promise((resolve) => {
    const child = execFile(env.SHELL || '/bin/sh', ['-lic', 'printf "<<PATH:%s:PATH>>" "$PATH"'], { timeout: 4000, env }, (_error, stdout) => {
      resolve(merge(/<<PATH:([\s\S]*):PATH>>/.exec(stdout || '')?.[1]));
    });
    child.stdin?.end();
  });
}

export function expandHome(p) {
  const value = String(p || '').trim();
  return value === '~' || value.startsWith('~/') ? path.join(os.homedir(), value.slice(1)) : value;
}
