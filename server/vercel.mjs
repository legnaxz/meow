// 부서의 결과물을 Vercel에 올린다. 올리는 일은 사장이 화면에서 파일을 확인하고 누를 때만 하고, 로그인은 vercel CLI의 것을 쓴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from './accounts.mjs';

export const MODES = ['off', 'button', 'push'];
const SECRET = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|\.npmrc|\.netrc|id_(rsa|ed25519|ecdsa)|credentials\.json|service-account[^/]*\.json|[^/]+\.(pem|key|p12|pfx))$/i;

export const projectOk = (name) => /^[a-z0-9][a-z0-9._-]{0,99}$/.test(name) && !name.includes('---');

export class Vercel {
  constructor({ accounts, git, store, touch }) {
    Object.assign(this, { accounts, git, store, touch, children: new Set() });
    for (const dept of store.depts.values()) if (dept.vercel?.last?.state === 'running') dept.vercel.last = { ...dept.vercel.last, state: 'failed', error: 'meow가 꺼져서 결과를 확인하지 못했습니다. Vercel에서 확인해 주세요.' };
  }

  async cli(args, { team, cwd, timeout }) {
    const bin = await this.accounts.vercel();
    if (!bin) throw new Error('Vercel에 먼저 로그인해 주세요.');
    const r = await this.accounts.run(bin, [...args, '--non-interactive', ...(team ? ['--scope', team] : [])], { cwd, timeout });
    return { ...r, value: parse(r.stdout) || parse(r.stderr) };
  }

  /** 폴더가 이미 이어져 있는 Vercel 프로젝트. */
  linked(cwd) {
    try {
      const { projectName, projectId, orgId } = JSON.parse(fs.readFileSync(path.join(cwd, '.vercel', 'project.json'), 'utf8'));
      return projectId ? { project: String(projectName || projectId), org: orgId || null } : null;
    } catch { return null; }
  }

  async create({ project, team }) {
    const r = await this.cli(['project', 'create', project], { team });
    if (!r.ok) throw new Error(`Vercel 프로젝트를 만들지 못했습니다: ${why(r)}`);
  }

  /** 무엇이 올라갈지 미리 본다. Vercel CLI는 .gitignore를 따르지 않으므로 빼야 할 것을 따로 골라낸다. */
  async check(cwd, { project, team }, { copied = false } = {}) {
    const look = () => this.cli(['deploy', '--dry', '--json', '--yes', '--project', project], { team, cwd, timeout: 120_000 });
    let r = await look();
    const made = missing(r);
    if (made) { await this.create({ project, team }); r = await look(); }
    if (!r.ok || !Array.isArray(r.value?.files)) throw new Error(`올릴 파일을 확인하지 못했습니다: ${why(r)}`);
    const files = r.value.files.map((f) => f.path);
    return {
      made, project, team: team || null, count: r.value.fileCount ?? files.length, size: r.value.totalSize || 0, framework: r.value.framework?.slug ? r.value.framework.name : null,
      top: (r.value.directories || []).slice(0, 40).map((d) => ({ path: d.path, count: d.fileCount, dir: files.some((f) => f.startsWith(`${d.path}/`)) })),
      risks: risksIn(files, await this.git.ignored(cwd), copied),
    };
  }

  /** 뺄 파일은 작업 폴더의 .vercelignore에 적는다. 그 뒤 한 번 더 확인해서, 사장이 보지 못한 위험한 파일이 생겼으면 올리지 않는다. */
  async deploy(dept, cwd, { target, exclude, allow }) {
    const { project, team } = dept.vercel;
    if (dept.vercel.last?.state === 'running') throw new Error('이미 올리는 중입니다.');
    const before = dept.vercel.last;
    dept.vercel.last = { state: 'running', target, at: Date.now() };
    this.touch(dept);
    try {
      if (exclude.length) skip(cwd, exclude);
      const now = await this.check(cwd, dept.vercel, { copied: Boolean(dept.data?.length) });
      const fresh = now.risks.filter((r) => !allow.includes(r.path));
      if (fresh.length) throw new Error(`확인하지 않은 파일이 있어 올리지 않았습니다. 다시 확인해 주세요: ${fresh.slice(0, 3).map((r) => r.path).join(', ')}`);
    } catch (error) { dept.vercel.last = before; this.touch(dept); throw error; }
    this.send(dept, cwd, { project, team, target }).then((last) => {
      if (this.store.depts.get(dept.id) !== dept || !dept.vercel) return;
      dept.vercel.last = { ...last, target: last.target || target, at: Date.now() };
      this.touch(dept);
    });
  }

  async send(dept, cwd, { project, team, target }) {
    const bin = await this.accounts.vercel();
    if (!bin) return { state: 'failed', error: 'Vercel CLI를 찾지 못했습니다.' };
    const args = ['deploy', '--json', '--yes', '--non-interactive', '--project', project, ...(team ? ['--scope', team] : []), ...(target === 'production' ? ['--prod'] : [])];
    return new Promise((resolve) => {
      let out = '';
      let err = '';
      const child = spawn(bin, args, { cwd, env: this.accounts.env, stdio: ['ignore', 'pipe', 'pipe'] });
      this.children.add(child);
      const timer = setTimeout(() => child.kill(), 30 * 60_000);
      child.stdout.on('data', (c) => { out += c; });
      child.stderr.on('data', (c) => { err = (err + c).slice(-20000); });
      const finish = (ok) => {
        clearTimeout(timer);
        this.children.delete(child);
        const value = parse(out);
        const d = value?.deployment;
        if (ok && d?.url) resolve({ state: 'done', target: d.target === 'production' ? 'production' : 'preview', url: https(d.target === 'production' && d.productionUrl) || https(d.url), inspect: https(d.inspectorUrl) });
        else resolve({ state: 'failed', error: why({ value, stderr: err }), inspect: https(d?.inspectorUrl) });
      };
      child.on('error', () => finish(false));
      child.on('close', (code) => finish(code === 0));
    });
  }

  /** GitHub에 푸시할 때마다 Vercel이 스스로 올리게 잇는다. 막히면 사람이 눌러야 할 주소를 함께 알린다. */
  async connect({ project, team }, repo) {
    const link = () => this.cli(['git', 'connect', `https://github.com/${repo}`, '--project', project, '--yes'], { team, timeout: 60_000 });
    let r = await link();
    if (missing(r)) { await this.create({ project, team }); r = await link(); }
    if (r.ok) return;
    const { ctaUrl, remoteMessage } = r.value?.data || {};
    const error = new Error(/install/i.test(remoteMessage || '') ? 'Vercel이 이 저장소를 읽을 수 있게 GitHub에 Vercel 앱을 설치해 주세요.' : `저장소를 Vercel에 잇지 못했습니다: ${remoteMessage || why(r)}`);
    error.link = https(ctaUrl);
    throw error;
  }

  async disconnect({ project, team }) {
    const r = await this.cli(['git', 'disconnect', '--project', project, '--confirm-name', project], { team, timeout: 60_000 });
    if (!r.ok && !missing(r) && !/no git|not connected/i.test(why(r))) throw new Error(`자동 배포를 끊지 못했습니다: ${why(r)}`);
  }

  stop() { for (const child of this.children) child.kill(); }
}

/** 공개되면 곤란할 수 있는 파일. git이 무시하는 폴더는 폴더째로 묶는다. */
export function risksIn(files, ignored, copied) {
  const out = [];
  const covered = (f) => out.some((r) => (r.path.endsWith('/') ? f.startsWith(r.path) : f === r.path));
  for (const file of files) if (SECRET.test(file) && !covered(file)) out.push({ path: file, why: '비밀번호나 키가 들어 있을 수 있음' });
  if (copied && files.some((f) => f.startsWith('data/'))) out.push({ path: 'data/', why: '데이터 영역에서 복사한 자료' });
  for (const p of ignored) if (!covered(p) && files.some((f) => (p.endsWith('/') ? f.startsWith(p) : f === p))) out.push({ path: p, why: '.gitignore에 있는 파일' });
  return out;
}

function skip(cwd, paths) {
  const file = path.join(cwd, '.vercelignore');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const lines = paths.map((p) => `/${p.replace(/[\\*?[\]!#]/g, '\\$&').replace(/ $/, '\\ ')}`).filter((l) => !text.split('\n').includes(l));
  if (lines.length) fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`);
}

const missing = (r) => !r.ok && (r.value?.reason === 'project_not_found' || /project\b.*\bnot found/i.test(`${r.value?.message || ''} ${r.stderr}`));
const https = (url) => (/^https:\/\//.test(url || '') ? url : null);
function why({ value, stderr = '', late }) {
  if (late) return '시간이 너무 오래 걸렸습니다.';
  if (value?.reason === 'missing_scope') return 'Vercel 팀을 골라 주세요.';
  if (value?.reason === 'login_required' || /No existing credentials|token is not valid/i.test(stderr)) return 'Vercel에 먼저 로그인해 주세요.';
  const line = stderr.split('\n').find((l) => /^Error:/.test(l.trim()))?.trim().slice(7);
  const said = value?.message && !value.message.includes('[object') ? value.message : line;
  return String(said || line || '이유를 알 수 없습니다.').slice(0, 300);
}
