// 화면이 보낸 값을 확인하고 다듬는다. 잘못된 값은 HttpError로 알린다.
import fs from 'node:fs';
import path from 'node:path';
import { profileFrom } from './aside.mjs';
import { expandHome, within } from './config.mjs';
import { ENGINE_IDS } from './engines.mjs';
import { PERMS } from './roles.mjs';
import { newId } from './store.mjs';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const KEPT = new Set(); // 켜져 있는 meow의 기록 폴더. 토큰이 들어 있어 화면에서 열거나 작업 폴더로 쓸 수 없다.
const kept = (file) => [...KEPT].some((dir) => within(file, dir));
export const bad = (message) => new HttpError(400, message);

export function text(value, label, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw bad(`${label}을(를) 적어 주세요.`);
  if (clean.length > max) throw bad(`${label}이(가) 너무 깁니다. ${max}자까지 쓸 수 있습니다.`);
  return clean;
}

export function absolute(value) {
  const dir = expandHome(value);
  if (!path.isAbsolute(dir)) throw bad('폴더는 /나 ~로 시작하는 전체 경로로 적어 주세요.');
  return dir;
}

/** 심볼릭 링크를 따라가도 부서나 팀원의 작업 폴더 안인지 확인한다. 상대 경로는 부서 폴더 기준이다. */
export function insideOf(folders, value) {
  let file;
  try { file = fs.realpathSync(path.resolve(folders[0], value || '')); } catch { throw new HttpError(404, '파일이 없습니다.'); }
  const real = folders.map((f) => { try { return fs.realpathSync(f); } catch { return null; } }).filter(Boolean);
  if (!real.some((root) => file === root || file.startsWith(root + path.sep))) throw new HttpError(403, '작업 폴더 밖의 파일은 열 수 없습니다.');
  if (kept(file)) throw new HttpError(403, 'meow의 기록 폴더는 열 수 없습니다.');
  return { file };
}

export function folder(value, create = false) {
  const dir = absolute(value);
  if (kept(dir)) throw bad('meow의 기록 폴더는 쓸 수 없습니다. 접속 토큰이 들어 있습니다.');
  if (create) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw bad(`폴더가 없습니다: ${dir}`);
  return path.resolve(dir);
}

export const pickRole = ({ name, brief, engine, model, effort, speed, perm, enabled, cwd, browser, skills }) => ({ name, brief, engine, model, effort, speed, perm, enabled, cwd, browser, skills });

export function rolesFrom(input, whole = true) {
  if (!Array.isArray(input) || input.length > 20) throw bad('팀 구성이 올바르지 않습니다.');
  const used = new Set();
  const roles = input.map((r) => {
    const kind = /^[a-z]{1,20}$/.test(r.kind) ? r.kind : 'custom';
    let id = r.id && /^[a-z0-9_-]{1,30}$/.test(r.id) ? r.id : kind;
    for (let n = 2; used.has(id); n++) id = `${kind}${n}`;
    used.add(id);
    const model = String(r.model || '').trim();
    if (model && !/^[\w.:@/[\]-]{1,100}$/.test(model)) throw bad('모델 이름을 확인해 주세요.');
    const browser = kind === 'researcher' ? profileFrom(r.browser) : '';
    if (browser === null) throw bad('Aside 프로필을 확인해 주세요.');
    return {
      id, kind, model, browser,
      name: text(r.name, '팀원 이름', 40),
      brief: text(r.brief, '역할 설명', 4000),
      engine: ENGINE_IDS.includes(r.engine) ? r.engine : 'claude',
      effort: /^[a-z]{1,20}$/.test(r.effort) ? r.effort : '',
      speed: r.engine !== 'agy' && ['standard', 'fast'].includes(r.speed) ? r.speed : '',
      perm: PERMS[r.perm] ? r.perm : 'edit',
      enabled: kind === 'master' || r.enabled !== false,
      cwd: r.cwd && !r.paneId ? folder(r.cwd) : null, // 비어 있으면 부서 폴더
      skills: Array.isArray(r.skills) ? r.skills.filter((s) => typeof s === 'string').slice(0, 2000) : null, // 비어 있으면 부서에서 켠 스킬 모두
      sessionId: null, turns: 0,
    };
  });
  if (whole && roles.filter((r) => r.kind === 'master').length !== 1) throw bad('PL/PM은 한 명이어야 합니다.');
  if (whole && !roles.some((r) => r.kind !== 'master' && r.enabled)) throw bad('팀원을 한 명 이상 골라 주세요.');
  return roles;
}

export function rulesFrom(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 100).filter((r) => String(r?.text || '').trim()).map((r) => ({ id: r.id || newId('r'), text: String(r.text).trim().slice(0, 2000), on: r.on !== false }));
}

export const choicesFrom = (input) => Object.fromEntries(Object.entries(input && typeof input === 'object' ? input : {}).filter(([, v]) => typeof v === 'boolean').slice(0, 2000));
export const applyMode = (value) => (['next', 'now', 'restart'].includes(value) ? value : 'next');

/** 다른 모듈의 오류를 화면에 보여 줄 오류로 바꾼다. */
export const plainErrors = async (run) => { try { return await run(); } catch (error) { throw error instanceof HttpError ? error : bad(error.message); } };
