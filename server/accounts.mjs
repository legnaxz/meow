// GitHub와 Vercel 계정. 로그인은 이 컴퓨터의 gh와 vercel CLI가 맡고 토큰도 거기에만 있다. meow는 계정 이름만 읽는다.
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { which } from './engines.mjs';

const LIMIT = 15 * 60_000;
const plain = (text) => String(text).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]/g, '');

export class Accounts {
  constructor({ env, stateDir }) {
    this.env = { ...env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
    this.tools = path.join(stateDir, 'tools');
    this.jobs = {}; // github, vercel → 진행 중이거나 막 끝난 로그인
    this.seen = {};
    this.usable = {}; // vercel 실행 파일 → 쓸 수 있는 버전인지
  }

  run(bin, args, { cwd, timeout = 30000 } = {}) {
    return new Promise((resolve) => {
      const child = execFile(bin, args, { cwd, env: this.env, timeout, maxBuffer: 50_000_000 }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr: plain(stderr).trim(), missing: error?.code === 'ENOENT', late: Boolean(error?.killed) }));
      child.stdin?.end();
    });
  }

  gh() { return which('gh', this.env.PATH); }

  /** 설치된 vercel이 오래되어 미리 보기가 안 되면 meow 폴더에 받은 것을 쓴다. */
  async vercel() {
    for (const bin of [which('vercel', this.env.PATH), which('vercel', path.join(this.tools, 'node_modules', '.bin'))]) {
      if (!bin) continue;
      if (!this.usable[bin]) { const r = await this.run(bin, ['deploy', '--help']); this.usable[bin] = /--dry\b/.test(r.stdout + r.stderr); }
      if (this.usable[bin]) return bin;
    }
    return null;
  }

  /** 계정 상태. CLI를 부르면 느리므로 30초 동안은 앞에서 읽은 것을 쓴다. */
  async view(fresh = false) {
    const [github, vercel] = await Promise.all(['github', 'vercel'].map((kind) => {
      const old = this.seen[kind];
      if (!fresh && old && Date.now() - old.at < 30_000) return old.value;
      const value = this[`${kind}Account`]();
      this.seen[kind] = { at: Date.now(), value };
      return value;
    }));
    const job = (kind) => { const { child, ...rest } = this.jobs[kind] || { state: 'idle' }; return rest; };
    return { github: { ...github, login: job('github') }, vercel: { ...vercel, login: job('vercel') } };
  }

  async githubAccount() {
    const bin = this.gh();
    if (!bin) return { ready: false, account: null, canInstall: Boolean(which('brew', this.env.PATH)) };
    const r = await this.run(bin, ['api', 'user', '--jq', '.login']);
    const account = r.ok ? r.stdout.trim() : null;
    return { ready: true, account, problem: r.ok || /auth login|401|not logged/i.test(r.stderr) ? null : 'GitHub에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' };
  }

  async vercelAccount() {
    const bin = await this.vercel();
    if (!bin) return { ready: false, account: null, teams: [], canInstall: Boolean(which('npm', this.env.PATH)) };
    const r = await this.run(bin, ['whoami', '--json', '--non-interactive']);
    const who = parse(r.stdout);
    if (r.ok && who?.username) return { ready: true, account: who.username, teams: (who.teams || []).map((t) => ({ slug: t.slug, name: t.name || t.slug, id: t.id })), team: who.team?.slug || null };
    return { ready: true, account: null, teams: [], problem: who?.loggedIn === false || /log(ged)? ?in|token|credentials/i.test(`${r.stdout}${r.stderr}`) ? null : 'Vercel에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' };
  }

  /** 필요하면 CLI를 받고, 이어서 로그인한다. 사람은 브라우저에서 승인만 한다. */
  async login(kind) {
    if (['installing', 'waiting'].includes(this.jobs[kind]?.state)) return;
    const job = this.jobs[kind] = { state: 'installing' };
    const set = (change) => { if (this.jobs[kind] === job) Object.assign(job, change); };
    try {
      let bin = kind === 'github' ? this.gh() : await this.vercel();
      if (!bin) {
        const tool = which(kind === 'github' ? 'brew' : 'npm', this.env.PATH);
        if (!tool) throw new Error(kind === 'github' ? 'GitHub CLI(gh)를 설치한 뒤 다시 눌러 주세요: https://cli.github.com' : 'npm을 찾지 못했습니다. Vercel CLI를 설치한 뒤 다시 눌러 주세요.');
        const r = await this.follow(job, tool, kind === 'github' ? ['install', 'gh'] : ['install', '--prefix', this.tools, '--no-audit', '--no-fund', 'vercel@latest']);
        if (this.jobs[kind] !== job) return;
        bin = kind === 'github' ? this.gh() : await this.vercel();
        if (!bin) throw new Error(`${kind === 'github' ? 'GitHub CLI' : 'Vercel CLI'}를 설치하지 못했습니다: ${last(r.said)}`);
      }
      set({ state: 'waiting' });
      const r = await this.follow(job, bin, kind === 'github' ? ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'] : ['login'], (said) => {
        const code = kind === 'github' && /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(said)?.[1];
        const url = kind === 'github' ? code && 'https://github.com/login/device' : /https:\/\/vercel\.com\/\S+/.exec(said)?.[0];
        if (url && !job.url) set({ url, code: code || null });
      });
      if (this.jobs[kind] !== job) return;
      if (!r.ok) throw new Error(r.late ? '시간이 지나 로그인을 멈췄습니다. 다시 눌러 주세요.' : `로그인하지 못했습니다: ${last(r.said)}`);
      if (kind === 'github') await this.run(bin, ['auth', 'setup-git', '--hostname', 'github.com']); // 이 계정으로 git push가 되게 한다
      delete this.seen[kind];
      set({ state: 'done', url: null, code: null });
    } catch (error) { delete this.seen[kind]; set({ state: 'failed', url: null, code: null, error: error.message }); }
  }

  cancel(kind) {
    const job = this.jobs[kind];
    delete this.jobs[kind];
    job?.child?.kill();
  }

  stop() { for (const kind of Object.keys(this.jobs)) this.jobs[kind].child?.kill(); }

  /** 오래 걸리는 명령을 돌리며 나온 말을 읽는다. */
  follow(job, bin, args, hear = () => {}) {
    return new Promise((resolve) => {
      let said = '';
      let late = false;
      const child = job.child = spawn(bin, args, { env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => { late = true; child.kill(); }, LIMIT);
      for (const out of [child.stdout, child.stderr]) out.on('data', (chunk) => { said = (said + plain(chunk)).slice(-20000); hear(said); });
      child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, said: error.message, late }); });
      child.on('close', (code) => { clearTimeout(timer); delete job.child; resolve({ ok: code === 0, said, late }); });
    });
  }
}

export function parse(text) { try { return JSON.parse(text); } catch { return null; } }
const last = (said) => said.trim().split('\n').filter((l) => l.trim()).pop()?.trim().slice(0, 300) || '이유를 알 수 없습니다.';
