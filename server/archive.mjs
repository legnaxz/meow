import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newId } from './store.mjs';
import { statusOf, upgrade } from './works.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const quote = (s) => (/^[\w./:=@-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
const SHELL = /^-?(ba|z|fi|da|k|tc|c)?sh$|^(nu|pwsh|xonsh|elvish)$/;

/** 터미널에서 열려 있던 에이전트를 같은 대화로 다시 여는 명령. herdr가 알려 주는 세션 번호를 쓴다. */
const RESUME = {
  claude: ['claude', '--resume'], codex: ['codex', 'resume'], agy: ['agy', '--conversation'],
  droid: ['droid', '--resume'], devin: ['devin', '--resume'], hermes: ['hermes', '--resume'], qwen: ['qwen', '--resume'], grok: ['grok', '--resume'],
  qodercli: ['qodercli', '--resume'], cursor: ['cursor-agent', '--resume'], kimi: ['kimi', '--session'], opencode: ['opencode', '--session'],
  kilo: ['kilo', '--session'], pi: ['pi', '--session'], mastracode: ['mastracode', '--thread'],
};

/**
 * 보관함. archives/<id>/archive.json에 탭과 부서를, sessions/ 아래에 CLI 세션 파일의 사본을 둔다.
 * 원래 자리의 세션 파일은 건드리지 않는다. 사본은 CLI가 오래된 세션을 지웠을 때 되돌려 놓는 데 쓴다.
 */
export class Archives {
  constructor({ stateDir, store, herdr, orchestrator, engines, syncHerdr }) {
    Object.assign(this, { store, herdr, orchestrator, engines, syncHerdr });
    this.dir = path.join(stateDir, 'archives');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.busy = new Set();
    this.restoredTabs = new Set(); // 되살린 탭은 새 탭 마법사를 띄우지 않는다
    this.index = fs.readdirSync(this.dir).map((id) => { try { return this.brief(this.read(id)); } catch { return isDir(path.join(this.dir, id)) ? { id, name: id, at: 0, tabs: [], broken: true } : null; } }).filter(Boolean);
  }

  list() { return this.index.slice().sort((a, b) => b.at - a.at); }
  brief(a) { return { id: a.id, name: a.company.name, at: a.at, tabs: a.tabs.map((t) => t.name) }; }

  /** 읽을 때마다 저장한 내용의 지문을 다시 계산해 비교한다. */
  read(id) {
    if (!/^ar_[0-9a-f]+$/.test(id)) throw new Error('보관한 스페이스를 찾지 못했습니다.');
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(this.dir, id, 'archive.json'), 'utf8')); } catch { throw new Error('보관 파일을 읽지 못했습니다.'); }
    if (typeof raw.body !== 'string' || sha(raw.body) !== raw.digest) throw new Error('보관 파일이 저장한 때와 다릅니다. 되살리지 않고 그대로 두었습니다.');
    const a = JSON.parse(raw.body);
    for (const tab of a.tabs) if (tab.dept) upgrade(tab.dept); // 작업이 생기기 전에 보관한 부서
    return a;
  }

  write(a) {
    const file = path.join(this.dir, a.id, 'archive.json');
    const body = JSON.stringify(a);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ digest: sha(body), body }), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    this.read(a.id);
    this.index = [...this.index.filter((x) => x.id !== a.id), this.brief(a)];
  }

  remove(id) {
    if (!this.index.some((a) => a.id === id)) throw new Error('보관한 스페이스를 찾지 못했습니다.');
    if (this.busy.has(id)) throw new Error('지금 되살리는 중입니다.');
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    this.index = this.index.filter((a) => a.id !== id);
  }

  async lock(id, run) {
    if (this.busy.has(id)) throw new Error('이미 처리하는 중입니다. 잠시 기다려 주세요.');
    this.busy.add(id);
    try { return await run(); } finally { this.busy.delete(id); }
  }

  // ── 보관 ──────────────────────────────────────

  /** 회사의 탭, 창 배치, 부서, 세션을 모은다. 보관하기 전 미리 보기에도 쓴다. */
  async collect(company) {
    if (company.herdrId && !this.herdr.connected) throw new Error('herdr가 꺼져 있어 탭을 저장할 수 없습니다. herdr를 켠 뒤 다시 해 주세요.');
    if (company.herdrId) await this.herdr.refresh();
    const space = this.herdr.workspaces().find((s) => s.id === company.herdrId);
    const depts = this.store.deptsOf(company.id);
    const tabs = [];
    for (const tab of space?.tabs || []) {
      const dept = depts.find((d) => d.herdrTabId === tab.id) || null;
      const panes = [];
      for (const pane of tab.panes) {
        const info = await this.herdr.request('pane.process_info', { pane_id: pane.id }).then((r) => r.process_info, () => null);
        const front = (info?.foreground_processes || []).filter((p) => p.pid !== info.shell_pid && !SHELL.test(path.basename(p.name || '')));
        const session = RESUME[pane.session?.agent] && !/[\u0000-\u001f]/.test(pane.session.value) ? pane.session : null;
        panes.push({ cwd: pane.cwd, label: pane.label, session, agent: pane.agent, program: session ? null : front[0]?.cmdline?.slice(0, 200) || null, working: pane.status === 'working' });
      }
      tabs.push({ id: newId('t'), name: tab.label, cwd: dept ? dept.cwd || company.cwd : tab.cwd || company.cwd, dept, panes, layout: treeOf(tab.panes.map((p) => p.rect)) });
    }
    for (const dept of depts) if (!tabs.some((t) => t.dept === dept)) tabs.push({ id: newId('t'), name: dept.name, cwd: dept.cwd || company.cwd, dept, panes: [], layout: null });
    for (const tab of tabs) tab.sessions = sessionsOf(tab);
    return { tabs, linked: Boolean(space) };
  }

  async preview(company) {
    const { tabs } = await this.collect(company);
    const found = await this.locate(tabs.flatMap((t) => t.sessions));
    return tabs.map((t) => ({
      name: t.name, dept: Boolean(t.dept), running: t.dept?.status === 'running' || t.panes.some((p) => p.working),
      sessions: t.sessions.map((s) => ({ who: s.who, agent: s.agent, id: s.id, saved: Boolean(found.get(s)?.length) })),
      lost: t.panes.flatMap((p) => (p.agent && !p.session ? [`${p.agent}: 세션 번호를 알 수 없음`] : p.program ? [p.program] : [])),
    }));
  }

  archive(company) {
    return this.lock(company.id, async () => {
      if (company.herdrId && !this.herdr.connected) throw new Error('herdr가 꺼져 있어 탭을 저장할 수 없습니다. herdr를 켠 뒤 다시 해 주세요.');
      const depts = this.store.deptsOf(company.id);
      const stopped = depts.flatMap((d) => d.works.filter((w) => statusOf(w) === 'running').map((w) => [d, w]));
      const id = newId('ar');
      for (const d of depts) this.orchestrator.frozen.add(d.id);
      let closed = false;
      try {
        for (const [d, w] of stopped) this.orchestrator.pause(d, w, '보관하면서 멈췄습니다.');
        for (let i = 0; depts.some((d) => this.orchestrator.isRunning(d)); i++) {
          if (i > 200) throw new Error('일하던 세션이 멈추지 않아 보관하지 않았습니다. 잠시 뒤 다시 해 주세요.');
          await wait(100);
        }
        const { tabs, linked } = await this.collect(company);
        if (!tabs.length) throw new Error('보관할 탭이 없습니다.');
        const a = { v: 1, id, at: Date.now(), company: { id: company.id, name: company.name, cwd: company.cwd, linked }, tabs };
        await this.copySessions(a);
        this.write(a);
        const bad = (await this.check(a)).flatMap((t) => t.sessions).filter((s) => s.copy === 'bad');
        if (bad.length) throw new Error('세션 사본이 원본과 달라 보관하지 않았습니다. 다시 해 주세요.');
        if (linked) {
          await this.herdr.request('workspace.close', { workspace_id: company.herdrId }).catch((error) => {
            throw new Error(error.code === 'workspace_group_close_required' ? '연결된 git worktree 스페이스가 있어 닫을 수 없습니다. 그 스페이스를 먼저 닫아 주세요.' : `herdr 스페이스를 닫지 못했습니다: ${error.message}`);
          });
          closed = true;
          // 터미널의 에이전트가 닫히면서 마지막으로 쓴 내용까지 담는다. 실패해도 앞에서 확인한 사본이 남는다.
          await wait(400);
          try { await this.copySessions(a); this.write(a); } catch (error) { console.error(`보관 사본 갱신: ${error.message}`); }
        }
        for (const d of depts) this.store.removeDept(d.id);
        this.store.companies = this.store.companies.filter((c) => c !== company);
        this.store.saveCompanies();
        return { id };
      } catch (error) {
        if (!closed) {
          fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
          this.index = this.index.filter((x) => x.id !== id);
          for (const d of depts) this.orchestrator.frozen.delete(d.id);
          for (const [d, w] of stopped) this.orchestrator.resume(d, w);
        }
        throw error;
      } finally {
        for (const d of depts) this.orchestrator.frozen.delete(d.id);
        await this.syncHerdr();
      }
    });
  }

  // ── 세션 파일 ─────────────────────────────────

  /** 세션 번호로 CLI가 저장한 대화 파일을 찾는다. 세션 → 파일 목록. */
  async locate(sessions) {
    const env = this.engines.env || process.env;
    const home = env.HOME || os.homedir();
    const out = new Map();
    const of = (agent) => sessions.filter((s) => s.agent === agent && /^[\w-]{6,200}$/.test(s.id));
    const claude = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
    if (of('claude').length) for (const dir of await names(claude)) for (const s of of('claude')) {
      const file = path.join(claude, dir, `${s.id}.jsonl`);
      if (fs.existsSync(file)) out.set(s, [file, ...await walk(path.join(claude, dir, s.id))]);
    }
    const codexHome = env.CODEX_HOME || path.join(home, '.codex');
    const codex = of('codex').length ? [...await walk(path.join(codexHome, 'sessions')), ...await walk(path.join(codexHome, 'archived_sessions'))] : [];
    for (const s of of('codex')) { const files = codex.filter((f) => path.basename(f).includes(s.id)); if (files.length) out.set(s, files); }
    const agy = path.join(home, '.gemini', 'antigravity-cli', 'conversations');
    const talks = of('agy').length ? await names(agy) : [];
    for (const s of of('agy')) {
      const files = [];
      for (const name of talks.filter((n) => n === s.id || n.startsWith(`${s.id}.`))) files.push(...(isDir(path.join(agy, name)) ? await walk(path.join(agy, name)) : [path.join(agy, name)]));
      if (files.length) out.set(s, files);
    }
    for (const s of sessions) if (s.kind === 'path' && path.isAbsolute(s.id) && fs.existsSync(s.id)) out.set(s, [s.id]);
    return out;
  }

  async copySessions(a) {
    const sessions = a.tabs.flatMap((t) => t.sessions);
    const found = await this.locate(sessions);
    const root = path.join(this.dir, a.id, 'sessions');
    let n = 0;
    for (const s of sessions) {
      const files = [];
      for (const from of found.get(s) || []) {
        const copy = `${s.agent.replace(/\W/g, '')}-${n++}`;
        await fsp.mkdir(root, { recursive: true, mode: 0o700 });
        await fsp.copyFile(from, path.join(root, `${copy}.tmp`));
        await fsp.rename(path.join(root, `${copy}.tmp`), path.join(root, copy));
        await fsp.chmod(path.join(root, copy), 0o600);
        const { size, digest } = await fingerprint(path.join(root, copy));
        files.push({ path: from, copy, size, digest });
      }
      s.files = files;
    }
  }

  // ── 검증 ──────────────────────────────────────

  /**
   * 되살리기 전 검증. 세션마다:
   *  ok 원본이 그대로 있음 / newer 보관 뒤 대화가 이어짐 / repair 원본이 없거나 잘려 사본으로 되돌림
   *  changed 내용이 달라졌지만 원본을 존중 / lost 원본도 사본도 없음 / unknown 파일 위치를 모르는 CLI
   */
  async check(a) {
    const report = [];
    for (const tab of a.tabs) {
      const sessions = [];
      for (const s of tab.sessions) {
        const files = [];
        let copy = 'ok';
        for (const f of s.files || []) {
          const saved = await fingerprint(path.join(this.dir, a.id, 'sessions', f.copy)).catch(() => null);
          const good = saved?.digest === f.digest;
          if (!good) copy = 'bad';
          files.push({ ...f, state: await compare(f, good) });
        }
        const order = ['lost', 'changed', 'repair', 'newer', 'ok'];
        const state = files.length ? order.find((o) => files.some((f) => f.state === o)) : (await this.locate([s])).has(s) ? 'ok' : ['claude', 'codex', 'agy'].includes(s.agent) ? 'lost' : 'unknown';
        const engine = this.engines.list().find((e) => e.id === s.agent);
        sessions.push({ who: s.who, agent: s.agent, id: s.id, state, copy, files, cli: !engine || engine.ok });
      }
      const missing = [...new Set([tab.cwd, ...tab.panes.map((p) => p.cwd), ...(tab.dept?.roles || []).map((r) => r.cwd)])].filter((dir) => dir && !isDir(dir));
      report.push({
        id: tab.id, name: tab.name, cwd: tab.cwd, dept: Boolean(tab.dept), sessions, missing,
        problem: !tab.cwd || !isDir(tab.cwd) ? '작업 폴더가 없어 되살릴 수 없습니다.' : null,
      });
    }
    return report;
  }

  async view(id) {
    const a = this.read(id);
    const tabs = (await this.check(a)).map((t) => ({ ...t, sessions: t.sessions.map(({ files, copy, ...s }) => s) }));
    return { ...this.brief(a), cwd: a.company.cwd, companyId: a.company.id, linked: a.company.linked, tabs };
  }

  // ── 되살리기와 옮기기 ─────────────────────────

  /** target이 없으면 원래 스페이스를 다시 만들고, 있으면 고른 탭을 그 회사로 옮긴다. 되살린 탭만 보관함에서 뺀다. */
  restore(id, { tabs: picked, target = null } = {}) {
    return this.lock(id, async () => {
      const a = this.read(id);
      const report = await this.check(a);
      const todo = a.tabs.filter((t) => !picked || picked.includes(t.id));
      if (!todo.length) throw new Error('되살릴 탭을 골라 주세요.');
      const linked = target ? Boolean(target.herdrId) : a.company.linked;
      if (linked && !this.herdr.connected) throw new Error('herdr가 꺼져 있습니다. 켠 뒤 다시 해 주세요.');
      const results = [];
      const usable = todo.filter((tab) => {
        const { problem } = report.find((r) => r.id === tab.id);
        if (problem) results.push({ name: tab.name, ok: false, notes: [problem] });
        return !problem;
      });
      if (!usable.length) return { results, left: a.tabs.length, companyId: null };

      let company = target || this.store.company(a.company.id);
      let root = null;
      if (!company) {
        company = { id: a.company.id, createdAt: Date.now(), name: a.company.name, cwd: a.company.cwd };
        if (linked) {
          const made = await this.herdr.createWorkspace(company.name, usable[0].cwd);
          company.herdrId = made.workspaceId;
          root = made;
        }
        // 스페이스를 만드는 사이 동기화가 먼저 등록한 빈 회사는 이 회사로 바꾼다.
        this.store.companies = this.store.companies.filter((c) => !company.herdrId || c.herdrId !== company.herdrId);
        this.store.companies.push(company);
        this.store.saveCompanies();
      }
      if (company.auto) { delete company.auto; this.store.saveCompanies(); }

      const made = [];
      for (const tab of usable) {
        const notes = [];
        const office = tab.dept?.office && this.store.deptsOf(company.id).find((d) => sameOffice(d, tab.dept, (d.cwd || company.cwd) === tab.cwd)); // 이미 있으면 그쪽에 합친다
        const deptId = office ? office.id : tab.dept && (this.store.depts.has(tab.dept.id) ? newId('dept') : tab.dept.id);
        try {
          const states = report.find((r) => r.id === tab.id).sessions;
          for (const s of states) {
            if (s.state === 'repair') { await this.repair(a, s); notes.push(`${s.who}: 사라진 세션 파일을 사본으로 되돌림`); }
            if (s.state === 'lost') notes.push(`${s.who}: 세션 파일이 없어 새 세션으로 시작`);
            if (!s.cli) notes.push(`${s.who}: ${s.agent} CLI를 찾지 못함`);
          }
          const lost = new Set(states.filter((s) => s.state === 'lost').map((s) => s.id));
          let place = null;
          if (company.herdrId && !tab.dept?.office) {
            place = root || await this.herdr.createTab(company.herdrId, tab.name, tab.panes[0]?.cwd && isDir(tab.panes[0].cwd) ? tab.panes[0].cwd : tab.cwd);
            this.restoredTabs.add(place.tabId);
            if (root) { await this.herdr.renameTab(root.tabId, tab.name); root = null; }
          }
          const paneIds = place ? await this.rebuild(place.paneId, tab) : [];
          if (tab.dept) {
            const dept = { ...tab.dept, id: deptId, companyId: company.id, cwd: tab.cwd === company.cwd ? null : tab.cwd, herdrTabId: place?.tabId || null };
            for (const { session } of talksOf(dept)) if (lost.has(session.sessionId)) session.sessionId = null;
            if (office) mergeOffice(office, dept); else this.store.depts.set(dept.id, dept);
            this.orchestrator.touch(office || dept);
            this.store.flush(dept.id);
          }
          made.push({ tab, place, paneIds, deptId, lost, notes });
          a.tabs = a.tabs.filter((t) => t !== tab);
          this.write(a); // 도중에 꺼져도 같은 탭이 두 번 생기지 않게 탭마다 저장한다
        } catch (error) {
          results.push({ name: tab.name, ok: false, notes: [...notes, error.message] });
        }
      }
      await this.syncHerdr();
      results.push(...await Promise.all(made.map((m) => this.wake(m))));
      if (!a.tabs.length) { fs.rmSync(path.join(this.dir, id), { recursive: true, force: true }); this.index = this.index.filter((x) => x.id !== id); }
      return { results, left: a.tabs.length, companyId: company.id };
    });
  }

  async repair(a, session) {
    for (const f of session.files.filter((x) => x.state === 'repair')) {
      await fsp.mkdir(path.dirname(f.path), { recursive: true });
      if (fs.existsSync(f.path)) await fsp.rename(f.path, `${f.path}.before-restore-${Date.now()}`);
      await fsp.copyFile(path.join(this.dir, a.id, 'sessions', f.copy), f.path, fs.constants.COPYFILE_EXCL);
      if ((await fingerprint(f.path)).digest !== f.digest) throw new Error('세션 파일을 되돌리지 못했습니다.');
    }
  }

  /** 저장한 배치대로 창을 나눈다. 창 번호를 저장한 순서대로 돌려준다. */
  async rebuild(first, tab) {
    const ids = [];
    const leaf = (node) => (typeof node === 'number' ? node : leaf(node.a));
    const cwdOf = (i) => (tab.panes[i]?.cwd && isDir(tab.panes[i].cwd) ? tab.panes[i].cwd : tab.cwd);
    const grow = async (pane, node) => {
      if (typeof node === 'number') { ids[node] = pane; return; }
      const r = await this.herdr.request('pane.split', { target_pane_id: pane, direction: node.dir, ratio: node.ratio, cwd: cwdOf(leaf(node.b)), focus: false });
      await grow(pane, node.a);
      await grow(r.pane.pane_id, node.b);
    };
    await grow(first, tab.layout ?? 0);
    return ids;
  }

  /** 터미널의 에이전트를 다시 열고, 탭과 세션이 실제로 살아났는지 확인한다. */
  async wake({ tab, place, paneIds, deptId, lost, notes }) {
    let ok = true;
    const dept = deptId && this.store.depts.get(deptId);
    await Promise.all(tab.panes.map(async (pane, i) => {
      if (!pane.session || !paneIds[i] || lost.has(pane.session.value)) return;
      const command = [...RESUME[pane.session.agent], pane.session.value].map(quote).join(' ');
      try {
        if (!await this.herdr.runInIdleShell(paneIds[i], command)) throw new Error();
        await wait(2500); // 세션 번호가 틀리면 CLI가 곧바로 꺼진다
        const { process_info: info } = await this.herdr.request('pane.process_info', { pane_id: paneIds[i] });
        if (!(info?.foreground_processes || []).some((p) => p.pid !== info.shell_pid)) throw new Error();
      } catch { ok = false; notes.push(`터미널에서 ${command} 실행을 확인해 주세요`); }
    }));
    if (place && !this.herdr.workspaces().some((s) => s.tabs.some((t) => t.id === place.tabId))) { ok = false; notes.push('herdr에서 탭을 찾지 못했습니다.'); }
    if (dept) for (const { work, role, session } of talksOf(tab.dept)) {
      if (!session.sessionId || lost.has(session.sessionId)) continue;
      if (dept.works.find((w) => w.id === work.id)?.sessions[role.id]?.sessionId !== session.sessionId) { ok = false; notes.push(`${role.name}: 세션이 이어지지 않았습니다.`); }
    }
    return { name: tab.name, ok, deptId, sessions: tab.sessions.filter((s) => !lost.has(s.id)).length, notes };
  }
}

/** 부서의 대화 전부: 작업마다 팀원 순서대로. */
const talksOf = (dept) => dept.works.flatMap((work) => dept.roles.filter((r) => work.sessions[r.id]).map((role) => ({ work, role, session: work.sessions[role.id] })));

function sessionsOf(tab) {
  const many = tab.dept?.works.length > 1;
  const team = (tab.dept ? talksOf(tab.dept) : []).filter((t) => t.session.sessionId).map(({ work, role, session }) => ({ agent: role.engine, id: session.sessionId, who: many ? `${role.name} (${work.title})` : role.name }));
  const open = tab.panes.filter((p) => p.session).map((p) => ({ agent: p.session.agent, id: p.session.value, kind: p.session.kind, who: '터미널' }));
  return [...team, ...open];
}

/** 창들의 자리에서 나눈 순서를 되짚는다. 숫자는 창 순서, 객체는 나눔 하나다. */
export function treeOf(rects) {
  if (!rects.length || rects.some((r) => !r)) return rects.length ? chain(rects.length) : null;
  const split = (list) => {
    if (list.length === 1) return list[0];
    for (const [dir, at, size] of [['right', 'x', 'width'], ['down', 'y', 'height']]) {
      const start = Math.min(...list.map((i) => rects[i][at]));
      const end = Math.max(...list.map((i) => rects[i][at] + rects[i][size]));
      for (const cut of [...new Set(list.map((i) => rects[i][at]))].filter((c) => c > start).sort((a, b) => a - b)) {
        const a = list.filter((i) => rects[i][at] + rects[i][size] <= cut);
        const b = list.filter((i) => rects[i][at] >= cut);
        if (a.length && b.length && a.length + b.length === list.length) return { dir, ratio: Math.round(((cut - start) / (end - start)) * 1000) / 1000, a: split(a), b: split(b) };
      }
    }
    return null;
  };
  const tree = split(rects.map((_, i) => i));
  return tree === null || JSON.stringify(tree).includes('null') ? chain(rects.length) : tree;
}
// 자리를 읽지 못하면 나란히 나눈다.
const chain = (n, from = 0) => (from === n - 1 ? from : { dir: 'right', ratio: Math.round(1000 / (n - from)) / 1000, a: from, b: chain(n, from + 1) });

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const names = (dir) => fsp.readdir(dir).catch(() => []);
async function walk(dir) {
  const items = await fsp.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return items.filter((d) => d.isFile()).map((d) => path.join(d.parentPath || d.path, d.name));
}

async function fingerprint(file, limit = Infinity) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  if (limit > 0) for await (const chunk of fs.createReadStream(file, { end: limit - 1 })) { hash.update(chunk); size += chunk.length; }
  return { size, digest: hash.digest('hex') };
}

/** 대화 기록(.jsonl)은 뒤에 덧붙기만 하므로, 저장한 길이까지의 내용이 같은지 본다. */
async function compare(f, good) {
  let now;
  try { now = (await fsp.stat(f.path)).size; } catch { return good ? 'repair' : 'lost'; }
  if (now < f.size && f.path.endsWith('.jsonl')) return good ? 'repair' : 'changed';
  const same = (await fingerprint(f.path, f.size)).digest === f.digest;
  if (!same) return f.path.endsWith('.jsonl') ? 'changed' : 'newer';
  return now === f.size ? 'ok' : 'newer';
}

/** 바로 시킨 일은 회사마다 한 곳에 모은다. 하네스와 담당 설정은 이미 있던 쪽을 따르고, 겹치지 않는 담당만 더한다. */
const sameOffice = (into, from, sameFolder) => into.office && sameFolder && from.roles.every((r) => into.roles.every((x) => x.id !== r.id || (x.engine === r.engine && (x.cwd || null) === (r.cwd || null)))); // 폴더나 CLI가 다르면 대화를 이어 갈 수 없다
function mergeOffice(into, from) {
  for (const role of from.roles) if (!into.roles.some((r) => r.id === role.id)) into.roles.push(role);
  into.works = [...from.works.filter((w) => !into.works.some((x) => x.id === w.id)), ...into.works].sort((a, b) => a.createdAt - b.createdAt);
}
