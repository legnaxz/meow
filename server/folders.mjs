import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHome } from './config.mjs';

// 이 폴더들은 macOS가 안을 볼 때마다 허락을 묻는다. 사용자가 직접 들어가기 전에는 안을 건드리지 않는다.
const GUARDED = new Set(['Library', 'Pictures', 'Music', 'Movies', 'Photos Library.photoslibrary']);
const ASKS = new Set([...GUARDED, 'Desktop', 'Documents', 'Downloads']);
const SKIP = /^(\.|node_modules$|bower_components$|__pycache__$|venv$|vendor$|dist$|build$|target$|Pods$)|\.(app|photoslibrary|bundle|framework|xcodeproj)$/;
const USUAL = ['Desktop', 'Documents', 'Downloads', 'Projects', 'projects', 'Developer', 'dev', 'code', 'workspace', 'src', 'repos'];

// macOS는 한글 파일 이름을 자모로 풀어 저장하기도 해서 모아쓴 꼴로 맞춰 비교한다.
const plain = (s) => s.normalize('NFC').toLowerCase();
const order = new Intl.Collator('ko', { numeric: true }); // localeCompare는 부를 때마다 규칙을 새로 만들어 느리다
export const byName = (a, b) => order.compare(a.name, b.name);

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const entry = (dir, name, home) => ({ name: name.normalize('NFC'), path: path.join(dir, name), git: !(dir === home && ASKS.has(name)) && existsSync(path.join(dir, name, '.git')) });

/** 폴더 하나의 하위 폴더. 없는 경로면 있는 상위 폴더까지 올라간다. */
export async function browse(value, { hidden = false, home = os.homedir() } = {}) {
  let dir = path.resolve(expandHome(value) || home);
  while (!isDir(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const view = { path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), home, entries: [], problem: null };
  let items;
  try { items = await fs.readdir(dir, { withFileTypes: true }); } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    view.problem = '이 폴더를 볼 권한이 없습니다. 맥이라면 시스템 설정의 개인정보 보호 및 보안에서 터미널 앱의 폴더 접근을 허용해 주세요.';
    return view;
  }
  view.entries = items
    .filter((d) => (hidden || !d.name.startsWith('.')) && (d.isDirectory() || (d.isSymbolicLink() && isDir(path.join(dir, d.name)))))
    .map((d) => entry(dir, d.name, home)).sort(byName);
  return view;
}

/** 이름으로 찾기. 가까운 폴더부터 훑고, 시간이나 개수 한도에 닿으면 찾은 데까지 돌려준다. */
export async function search(query, value, { home = os.homedir(), ms = 3000, limit = 60, depth = 7 } = {}) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const root = path.resolve(expandHome(value) || home);
  if (!words.length) return { root, entries: [], cut: false };
  const until = Date.now() + ms;
  const found = [];
  let level = [root];
  let cut = false;
  for (let d = 0; level.length && d < depth && !cut; d++) {
    const next = [];
    for (let i = 0; i < level.length && !cut; i += 32) {
      // 허락 창이 떠 있으면 읽기가 끝나지 않을 수 있으므로 남은 시간만 기다린다.
      const batch = Promise.all(level.slice(i, i + 32).map(async (dir) => [dir, await fs.readdir(dir, { withFileTypes: true }).catch(() => [])]));
      let timer;
      const read = await Promise.race([batch, new Promise((r) => { timer = setTimeout(r, Math.max(0, until - Date.now()), null); })]);
      clearTimeout(timer);
      if (!read) { cut = true; break; }
      for (const [dir, items] of read) for (const item of items) {
        if (!item.isDirectory() || SKIP.test(item.name) || (dir === home && GUARDED.has(item.name))) continue;
        const name = plain(item.name);
        if (words.every((w) => name.includes(w))) found.push({ dir, name: item.name, rank: name === words.join(' ') ? 0 : name.startsWith(words[0]) ? 1 : 2, depth: d });
        next.push(path.join(dir, item.name));
      }
      if (found.length >= limit * 4) cut = true;
    }
    level = next;
  }
  found.sort((a, b) => a.rank - b.rank || a.depth - b.depth || byName(a, b));
  return { root, entries: found.slice(0, limit).map((f) => entry(f.dir, f.name, home)), cut: cut || found.length > limit };
}

/** 바로 가기: 홈, 이미 쓰는 폴더, 흔히 쓰는 프로젝트 폴더. */
export function places(used, home = os.homedir()) {
  const seen = new Set();
  // 대소문자를 가리지 않는 디스크에서는 Projects와 projects가 같은 폴더다.
  const fresh = (p) => { if (!isDir(p)) return false; const { dev, ino } = statSync(p); const id = `${dev}:${ino}`; return !seen.has(id) && seen.add(id); };
  return [
    { label: '홈', path: home },
    ...used.map((u) => ({ label: u.label, path: u.path, used: true })),
    ...USUAL.map((name) => ({ label: name, path: path.join(home, name) })),
  ].filter((p) => p.path && fresh(p.path));
}

export async function create(parent, name) {
  const clean = String(name || '').trim();
  if (!clean || clean === '.' || clean === '..' || /[/\\\0]/.test(clean) || clean.length > 200) throw new Error('폴더 이름을 확인해 주세요.');
  const dir = path.join(path.resolve(expandHome(parent)), clean);
  try { await fs.mkdir(dir); } catch (error) {
    throw new Error({ EEXIST: '같은 이름이 이미 있습니다.', EACCES: '이 위치에는 폴더를 만들 권한이 없습니다.', EPERM: '이 위치에는 폴더를 만들 권한이 없습니다.' }[error.code] || error.message);
  }
  return dir;
}
