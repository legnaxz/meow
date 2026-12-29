import { execFile } from 'node:child_process';
import fs from 'node:fs';

const FORMAT = '%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1e';
const LIMIT = 200;

/** 저장소 이름만 남긴다. 주소를 그대로 붙여 넣어도 된다. */
export function repoFrom(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const m = /^(?:(?:https?:\/\/)?(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/.exec(raw);
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : null;
}

/** 읽기만 하는 git과 gh. 저장소 설정에 든 명령이 함께 돌지 않게 끈다. */
export class Git {
  constructor(env) {
    this.env = { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', LC_ALL: 'C.UTF-8' };
  }

  run(bin, args, cwd, timeout = 15000) {
    return new Promise((resolve) => {
      const child = execFile(bin, args, { cwd, env: this.env, timeout, maxBuffer: 20_000_000 }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr: stderr.trim(), missing: error?.code === 'ENOENT' }));
      child.stdin?.end();
    });
  }

  git(cwd, args, timeout) { return this.run('git', ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args], cwd, timeout); }

  /** 이 폴더가 저장소인지, GitHub의 어느 저장소와 이어져 있는지. */
  async info(cwd) {
    const top = await this.git(cwd, ['rev-parse', '--show-toplevel']);
    if (!top.ok) return { local: false, remotes: [] };
    const remotes = [...new Set((await this.git(cwd, ['remote', '-v'])).stdout.split('\n').map((l) => l.split(/\s+/)).filter((r) => r[1]).sort((a, b) => (b[0] === 'origin') - (a[0] === 'origin')).map((r) => repoFrom(r[1])).filter(Boolean))];
    const branch = (await this.git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim() || null;
    const changed = (await this.git(cwd, ['status', '--porcelain', '--untracked-files=normal'])).stdout.split('\n').filter(Boolean).length;
    return { local: true, remotes, branch, changed };
  }

  /** 커밋 그래프. 작업 폴더가 그 저장소면 아직 올리지 않은 커밋까지, 아니면 GitHub에 있는 것을 보여 준다. */
  async graph(cwd, repo) {
    const info = await this.info(cwd);
    if (info.local && (!repo || info.remotes.some((r) => same(r, repo)))) {
      const has = (await this.git(cwd, ['rev-parse', '-q', '--verify', 'HEAD'])).ok;
      const log = await this.git(cwd, ['log', '--topo-order', `-n${LIMIT + 1}`, `--format=${FORMAT}`, '--decorate=short', '--branches', '--remotes', '--tags', ...(has ? ['HEAD'] : []), '--']);
      if (!log.ok) throw new Error(`커밋을 읽지 못했습니다: ${log.stderr.slice(0, 300)}`);
      const commits = log.stdout.split('\x1e').map((r) => r.replace(/^\n/, '').split('\x1f')).filter((r) => r.length === 6).map(([id, parents, author, at, refs, title]) => ({
        id, parents: parents ? parents.split(' ') : [], author, at: Number(at) * 1000, title: title.slice(0, 200),
        refs: refs.split(', ').filter((r) => r && !r.endsWith('/HEAD')).flatMap((r) => (r.startsWith('HEAD -> ') ? [{ name: r.slice(8), head: true }] : r === 'HEAD' ? [{ name: 'HEAD', head: true }] : r.startsWith('tag: ') ? [{ name: r.slice(5), tag: true }] : [{ name: r }])),
      }));
      return { from: 'local', repo: repo || info.remotes[0] || null, branch: info.branch, changed: info.changed, commits: commits.slice(0, LIMIT), cut: commits.length > LIMIT };
    }
    if (!repo) return { from: 'none', commits: [] };
    return this.remote(repo);
  }

  async gh(route) {
    const r = await this.run('gh', ['api', route], undefined, 20000);
    if (r.missing) throw new Error('작업 폴더가 이 저장소의 사본이 아니어서 GitHub에서 읽어야 합니다. GitHub CLI(gh)를 설치하고 gh auth login으로 로그인해 주세요.');
    if (!r.ok) throw new Error(/404/.test(r.stderr) ? '저장소를 찾지 못했습니다. 이름과 gh 로그인 계정의 권한을 확인해 주세요.' : `GitHub에서 읽지 못했습니다: ${r.stderr.split('\n')[0].slice(0, 200)}`);
    return JSON.parse(r.stdout);
  }

  async remote(repo) {
    const [about, branches] = await Promise.all([this.gh(`repos/${repo}`), this.gh(`repos/${repo}/branches?per_page=100`)]);
    const main = about.default_branch;
    const picked = branches.sort((a, b) => (b.name === main) - (a.name === main)).slice(0, 8);
    const found = new Map();
    for (const list of await Promise.all(picked.map((b) => this.gh(`repos/${repo}/commits?sha=${encodeURIComponent(b.name)}&per_page=100`)))) for (const c of list) {
      found.set(c.sha, { id: c.sha, parents: c.parents.map((p) => p.sha), author: c.commit.author?.name || '', at: Date.parse(c.commit.committer?.date || c.commit.author?.date) || 0, title: c.commit.message.split('\n')[0].slice(0, 200), refs: [] });
    }
    for (const b of picked) found.get(b.commit.sha)?.refs.push({ name: b.name, head: b.name === main });
    const commits = topo([...found.values()]);
    return { from: 'github', repo, branch: main, changed: 0, commits: commits.slice(0, LIMIT), cut: commits.length >= 100, more: branches.length > picked.length };
  }

  async fetch(cwd) {
    if (!(await this.info(cwd)).local) return;
    const r = await this.git(cwd, ['fetch', '--all', '--prune', '--quiet'], 60000);
    if (!r.ok) throw new Error(`새 커밋을 받지 못했습니다: ${r.stderr.split('\n')[0].slice(0, 300)}`);
  }

  /** git이 무시하는 파일과 폴더(끝이 /). 저장소가 아니면 빈 목록. */
  async ignored(cwd) { return (await this.git(cwd, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'])).stdout.split('\0').filter(Boolean); }

  /** 부서를 시작할 때 저장소를 잇는다. 새로 만들면 작업 폴더에 연결만 하고 파일은 올리지 않는다. 빈 폴더에 있던 저장소를 고르면 받아 온다. */
  async start(cwd, { create, repo, open }) {
    const info = await this.info(cwd);
    if (info.remotes.some((r) => same(r, repo))) return; // 다시 눌렀거나 이미 이어진 폴더
    if (!create) {
      if (info.local || fs.readdirSync(cwd).length) return;
      const r = await this.run('gh', ['repo', 'clone', repo, cwd], undefined, 600_000);
      if (!r.ok) throw new Error(`저장소를 받지 못했습니다: ${said(r)}`);
      return;
    }
    if (info.remotes.length) throw new Error(`작업 폴더는 이미 ${info.remotes[0]}에 연결되어 있습니다. 그 저장소를 쓰거나 다른 폴더를 골라 주세요.`);
    if (info.local) {
      const top = (await this.git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim();
      if (fs.realpathSync(top) !== fs.realpathSync(cwd)) throw new Error(`작업 폴더가 다른 git 저장소(${top}) 안에 있습니다. 다른 폴더를 골라 주세요.`);
      if ((await this.git(cwd, ['remote'])).stdout.split('\n').includes('origin')) throw new Error('작업 폴더가 GitHub가 아닌 저장소에 연결되어 있습니다.');
    }
    const made = await this.run('gh', ['repo', 'create', repo, open ? '--public' : '--private'], undefined, 60_000);
    if (!made.ok) throw new Error(/already exists/i.test(made.stderr) ? `${repo} 저장소가 이미 있습니다. 있는 저장소로 고르거나 이름을 바꿔 주세요.` : `저장소를 만들지 못했습니다: ${said(made)}`);
    if (!info.local) await this.git(cwd, ['init', '-q', '-b', 'main']);
    const linked = await this.git(cwd, ['remote', 'add', 'origin', `https://github.com/${repo}.git`]);
    if (!linked.ok) throw new Error(`저장소는 만들었지만 작업 폴더에 잇지 못했습니다: ${said(linked)}`);
  }

  /** 고르기 쉽게 내 저장소를 최근 순으로. gh가 없으면 빈 목록. */
  async repos() { try { return (await this.gh('user/repos?per_page=100&sort=pushed')).map((r) => r.full_name); } catch { return []; } }
}

const said = (r) => (r.missing ? 'GitHub에 먼저 로그인해 주세요.' : r.stderr.split('\n')[0].slice(0, 300) || '이유를 알 수 없습니다.');
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** 자식이 늘 부모보다 앞에 오게 하고, 그 안에서는 최근 것부터. */
export function topo(commits) {
  const waiting = new Map(commits.map((c) => [c.id, 0]));
  const byId = new Map(commits.map((c) => [c.id, c]));
  for (const c of commits) for (const p of c.parents) if (waiting.has(p)) waiting.set(p, waiting.get(p) + 1);
  const ready = commits.filter((c) => !waiting.get(c.id));
  const out = [];
  while (ready.length) {
    ready.sort((a, b) => a.at - b.at);
    const c = ready.pop();
    out.push(c);
    for (const p of c.parents) if (waiting.has(p)) { waiting.set(p, waiting.get(p) - 1); if (!waiting.get(p)) ready.push(byId.get(p)); }
  }
  return out;
}
