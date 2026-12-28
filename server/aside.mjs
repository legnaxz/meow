import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'browse.mjs');
export const BROWSER = 'meow_browser';
export const READ_TOOL = `mcp__${BROWSER}__read_page`;

/** agy는 세션 하나에만 도구를 붙이는 방법이 없어 외부 브라우저를 쓰지 못한다. */
export const canBrowse = (role) => role.kind === 'researcher' && Boolean(role.browser) && role.engine !== 'agy';

/** 리서처에게만 붙는 읽기 전용 도구. 셸이나 `aside exec`는 열어 주지 않는다. */
export const browserServer = (role, bin) => ({ command: process.execPath, args: [SERVER, bin || 'aside', role.browser] });

export function profileFrom(value) {
  const id = String(value || '').trim();
  return id.length <= 100 && !id.startsWith('-') && !/[\u0000-\u001f]/.test(id) ? id : null;
}

/** `aside host profiles --json`의 출력. 정확한 모양이 문서에 없어 번호와 이름으로 보이는 값만 고른다. */
export function parseProfiles(text) {
  let data;
  try { data = JSON.parse(text.slice(text.search(/[[{]/))); } catch { return []; }
  const lists = [];
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value.profiles)) lists.push(value.profiles);
    Object.values(value).forEach(walk);
  };
  walk(data);
  const rows = lists.length ? lists.flat() : Array.isArray(data) ? data : [];
  const found = new Map();
  for (const row of rows) {
    const id = profileFrom(typeof row === 'string' ? row : row?.profileId ?? row?.profile_id ?? row?.id);
    if (id) found.set(id, { id, label: String(row.name || row.label || row.displayName || id).slice(0, 80) });
  }
  return [...found.values()];
}
