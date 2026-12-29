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
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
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
