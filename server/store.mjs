import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { upgrade } from './works.mjs';

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;

const MAX_PROMPTS = 600;

/** 회사 목록은 companies.json, 부서는 depts/<id>.json 한 파일씩 저장한다. */
export class Store {
  constructor(stateDir) {
    this.dir = stateDir;
    this.deptDir = path.join(stateDir, 'depts');
    fs.mkdirSync(this.deptDir, { recursive: true, mode: 0o700 });
    this.companies = readJson(path.join(stateDir, 'companies.json'), []);
    this.depts = new Map();
    for (const file of fs.readdirSync(this.deptDir)) {
      if (!file.endsWith('.json')) continue;
      const dept = readJson(path.join(this.deptDir, file), null);
      if (!dept?.id) continue;
      if (!dept.works) this.keepOld(file);
      this.depts.set(dept.id, upgrade(dept));
    }
    this.pending = new Map();
  }

  /** 작업이 생기기 전의 부서 파일은 모양을 바꾸기 전에 사본을 남긴다. 옛 meow로 돌아갈 때 쓴다. */
  keepOld(file) {
    const dir = path.join(this.dir, 'depts-before-works');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(path.join(dir, file))) fs.copyFileSync(path.join(this.deptDir, file), path.join(dir, file));
  }

  company(id) { return this.companies.find((c) => c.id === id); }
  deptsOf(companyId) { return [...this.depts.values()].filter((d) => d.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt); }

  saveCompanies() { writeJson(path.join(this.dir, 'companies.json'), this.companies); }

  /** 에이전트 출력마다 불리므로 잠깐 모아서 쓴다. */
  saveDept(dept) {
    for (const { prompts } of dept.works) if (prompts.length > MAX_PROMPTS) prompts.splice(0, prompts.length - MAX_PROMPTS);
    if (this.pending.has(dept.id)) return;
    this.pending.set(dept.id, setTimeout(() => this.flush(dept.id), 250));
  }

  flush(id) {
    clearTimeout(this.pending.get(id));
    this.pending.delete(id);
    const dept = this.depts.get(id);
    if (dept) writeJson(path.join(this.deptDir, `${id}.json`), dept);
  }

  flushAll() { for (const id of [...this.pending.keys()]) this.flush(id); }

  removeDept(id) {
    clearTimeout(this.pending.get(id));
    this.pending.delete(id);
    this.depts.delete(id);
    fs.rmSync(path.join(this.deptDir, `${id}.json`), { force: true });
  }
}

export function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch {
    // 깨진 파일을 덮어쓰지 않도록 옆으로 치워 둔다.
    fs.renameSync(file, `${file}.broken-${Date.now()}`);
    return fallback;
  }
}

export function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
