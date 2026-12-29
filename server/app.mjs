import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Archives } from './archive.mjs';
import { Data, driveFolders, listLocal, readLocal } from './data.mjs';
import { Devices } from './devices.mjs';
import { Git, repoFrom } from './git.mjs';
import { Google } from './google.mjs';
import { Tailnet } from './tailnet.mjs';
import { expandHome, loadConfig, loginPath, renewToken, within } from './config.mjs';
import { ENGINE_IDS, Engines } from './engines.mjs';
import * as folders from './folders.mjs';
import { Herdr } from './herdr.mjs';
import { Orchestrator, askOf, master } from './orchestrator.mjs';
import { profileFrom } from './aside.mjs';
import { PERMS, ROLE_PRESETS, RULE_PRESETS } from './roles.mjs';
import { listSkills } from './skills.mjs';
import { Store, newId } from './store.mjs';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const CLI = path.join(WEB, '..', 'bin', 'meow.mjs');
const DATA_MCP = path.join(WEB, '..', 'server', 'data-mcp.mjs');
// 페어링하기 전에도 열리는 화면. 여기에는 회사나 부서의 내용이 없다.
const OPEN_FILES = new Set(['/pair.html', '/pair.js', '/style.css', '/connect.css', '/theme.js', '/fonts/PretendardVariable.woff2']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const HERDR_STATE = { running: 'working', waiting: 'blocked', paused: 'blocked', done: 'idle', idle: 'idle' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const OWNER_ONLY = 'meow가 켜져 있는 컴퓨터에서 접속 링크로 연 화면에서만 할 수 있습니다.';
const KEPT = new Set(); // 켜져 있는 meow의 기록 폴더. 토큰이 들어 있어 화면에서 열거나 작업 폴더로 쓸 수 없다.
const kept = (file) => [...KEPT].some((dir) => within(file, dir));
const bad = (message) => new HttpError(400, message);

export async function startApp(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  KEPT.add(config.stateDir);
  const secret = crypto.randomBytes(32);
  const engines = overrides.engines || new Engines({ PATH: await loginPath(), stateDir: config.stateDir });
  await engines.detect?.();
  const store = new Store(config.stateDir);
  const herdr = new Herdr(config.herdrSocket);
  const clients = new Set();
  const reported = new Map();
  const broadcast = (message) => { for (const res of clients) res.write(`data: ${JSON.stringify(message)}\n\n`); };
  const emit = (dept) => { broadcast({ type: 'dept', id: dept.id }); reportHerdr(dept); };
  const devices = new Devices({ stateDir: config.stateDir, onChange: () => broadcast({ type: 'state' }) });
  const google = new Google({ stateDir: config.stateDir, urls: config.googleUrls });
  const data = new Data({ stateDir: config.stateDir, devices, google });
  const tailnet = config.tailnet || new Tailnet({ PATH: engines.env?.PATH, publicUrl: config.publicUrl });
  const git = new Git(engines.env || process.env);
  const orchestrator = new Orchestrator({ store, engines, emit, dataFor });
  let port = config.port;

  // ── 부서가 고른 자료를 팀원 세션에 잇기 ───────────────

  const dataKey = (dept, role) => crypto.createHmac('sha256', secret).update(`data ${dept} ${role}`).digest('hex');

  /** 이 팀원이 이 부서의 자료만 읽을 수 있는 토큰을 파일로 건넨다. */
  function dataFor(dept, role) {
    const sources = data.of(dept).filter((s) => !s.gone);
    if (!sources.length) return null;
    const dir = path.join(config.stateDir, 'data-keys');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${dept.id}-${role.id}.json`);
    const host = ['0.0.0.0', '::', '127.0.0.1', 'localhost'].includes(config.host) ? '127.0.0.1' : config.host;
    fs.writeFileSync(file, JSON.stringify({ url: `http://${host}:${port}/data/v1/${dept.id}/${role.id}`, token: dataKey(dept.id, role.id) }), { mode: 0o600 });
    return { sources, server: { command: process.execPath, args: [DATA_MCP, file] } };
  }

  // ── herdr 동기화: 스페이스는 회사, 탭은 부서 ──────────

  function reportHerdr(dept) {
    if (!herdr.connected || !dept.herdrPaneId) return;
    const state = HERDR_STATE[dept.status] || 'idle';
    const key = `${dept.herdrPaneId} ${state}`;
    if (reported.get(dept.id) === key) return;
    reported.set(dept.id, key);
    herdr.report(dept.herdrPaneId, state, dept.pauseReason || (state === 'blocked' && askOf(dept)?.questions[0]?.question.slice(0, 80)) || dept.goal.slice(0, 80)).catch(() => reported.delete(dept.id));
  }

  // herdr는 셸만 떠 있는 창의 상태 보고를 곧 지운다. 탭에 작은 상황판을 띄워 두면 상태가 유지된다.
  function openBoard(dept) {
    if (!dept.herdrPaneId || config.board === false) return;
    const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
    herdr.runInIdleShell(dept.herdrPaneId, `env MEOW_STATE_DIR=${quote(config.stateDir)} MEOW_PORT=${config.port} ${quote(process.execPath)} ${quote(CLI)} watch ${dept.id}`)
      .then(() => reported.delete(dept.id), (error) => console.error(`herdr 상황판: ${error.message}`));
  }

  function relink(space, spaces) {
    const same = store.companies.filter((c) => c.herdrId && !spaces.some((s) => s.id === c.herdrId) && c.name === space.label);
    return same.find((c) => c.cwd === space.cwd) || (same.length === 1 ? same[0] : null); // 탭에서 cd를 했으면 폴더는 다를 수 있다
  }

  let lastView = '';
  async function syncHerdr() {
    const was = herdr.connected;
    await herdr.refresh();
    if (herdr.connected && !was) reported.clear();
    const spaces = herdr.workspaces();
    let changed = false;
    for (const space of spaces) {
      let company = store.companies.find((c) => c.herdrId === space.id)
        // herdr가 다시 켜지며 번호가 바뀐 스페이스는 이름과 폴더로 다시 잇는다.
        || relink(space, spaces);
      if (!company) {
        company = { id: newId('co'), createdAt: Date.now(), name: space.label, cwd: space.cwd, auto: true };
        store.companies.push(company);
      }
      if (company.herdrId !== space.id || company.name !== space.label) { company.herdrId = space.id; company.name = space.label; changed = true; }
      for (const dept of store.deptsOf(company.id)) {
        const tab = space.tabs.find((t) => t.id === dept.herdrTabId)
          || (dept.herdrTabId && space.tabs.find((t) => t.label === dept.name && !store.deptsOf(company.id).some((d) => d !== dept && d.herdrTabId === t.id)));
        const next = tab ? { herdrTabId: tab.id, herdrPaneId: tab.paneId } : { herdrPaneId: null };
        if (tab && tab.label !== dept.name) next.name = tab.label;
        if (Object.entries(next).some(([k, v]) => dept[k] !== v)) { Object.assign(dept, next); orchestrator.touch(dept); }
        reportHerdr(dept);
      }
    }
    if (herdr.connected) {
      const keep = store.companies.filter((c) => !c.auto || spaces.some((s) => s.id === c.herdrId) || store.deptsOf(c.id).length);
      if (keep.length !== store.companies.length) { store.companies = keep; changed = true; }
    }
    if (changed) store.saveCompanies();
    const view = JSON.stringify([herdr.connected, spaces]);
    if (view !== lastView) { lastView = view; broadcast({ type: 'state' }); }
  }

  const archives = new Archives({ stateDir: config.stateDir, store, herdr, orchestrator, engines, syncHerdr, openBoard });
  const plainErrors = async (run) => { try { return await run(); } catch (error) { throw error instanceof HttpError ? error : bad(error.message); } };

  // ── 화면에 보내는 모양 ──────────────────────────────

  function stateView() {
    const spaces = herdr.workspaces();
    return {
      herdr: { connected: herdr.connected },
      engines: engines.list(),
      aside: { ok: Boolean(engines.aside?.bin), profiles: engines.aside?.profiles || [] },
      devices: { online: devices.view().filter((d) => d.online).length, total: devices.list.length },
      presets: { roles: ROLE_PRESETS, rules: RULE_PRESETS, perms: PERMS },
      archives: archives.list(),
      companies: store.companies.map((c) => {
        const depts = store.deptsOf(c.id);
        const space = spaces.find((s) => s.id === c.herdrId);
        return {
          id: c.id, name: c.name, cwd: c.cwd, linked: Boolean(space),
          depts: depts.map((d) => ({ id: d.id, name: d.name, status: d.status, goal: d.goal, asking: Boolean(askOf(d)) })),
          newTabs: (space?.tabs || []).filter((t) => !depts.some((d) => d.herdrTabId === t.id)).map((t) => ({ id: t.id, label: t.label, cwd: t.cwd, restored: archives.restoredTabs.has(t.id), sessions: openSessions(t.panes) })),
        };
      }),
    };
  }

  const deptOf = (id) => { const d = store.depts.get(id); if (!d) throw new HttpError(404, '부서를 찾지 못했습니다.'); return d; };
  const companyOf = (id) => { const c = store.company(id); if (!c) throw new HttpError(404, '회사를 찾지 못했습니다.'); return c; };
  // ── 터미널에 열려 있던 세션을 팀원으로 가져오기 ────────

  const allPanes = () => herdr.workspaces().flatMap((s) => s.tabs).flatMap((t) => t.panes.map((p) => ({ ...p, tabId: t.id })));
  const taken = (id) => [...store.depts.values()].some((d) => d.roles.some((r) => r.sessionId === id));

  function openSessions(panes) {
    return panes.filter((p) => (p.agent || p.session) && p.agent !== 'meow' && !taken(p.session?.value)).map((p) => ({
      paneId: p.id, agent: p.session?.agent || p.agent, name: p.label, cwd: p.cwd, session: p.session?.value?.slice(0, 8) || null,
      problem: !p.session ? '세션 번호를 알 수 없음' : !ENGINE_IDS.includes(p.session.agent) || p.session.kind !== 'id' ? '가져올 수 없는 CLI' : ['working', 'blocked'].includes(p.status) ? '일하는 중이라 끝난 뒤에 가져올 수 있음' : null,
    }));
  }

  /** 세션 번호와 폴더는 화면이 보낸 값이 아니라 herdr가 알려 준 값을 쓴다. */
  function adopt(role, paneId, tabId) {
    const pane = allPanes().find((p) => p.id === paneId && p.tabId === tabId);
    const [found] = pane ? openSessions([pane]) : [];
    if (!found) throw bad('가져올 세션을 찾지 못했습니다.');
    if (found.problem) throw bad(`${role.name}: ${found.problem}`);
    Object.assign(role, { engine: pane.session.agent, sessionId: pane.session.value, cwd: folder(pane.cwd) });
  }

  /** 같은 대화를 두 곳에서 쓰면 기록이 갈라지므로, 가져온 세션의 터미널 쪽은 끈다. 셸과 창은 남는다. */
  async function quitPane(paneId) {
    const front = async () => {
      const { process_info: info } = await herdr.request('pane.process_info', { pane_id: paneId });
      return (info?.foreground_processes || []).filter((p) => p.pid > 1 && p.pid !== info.shell_pid);
    };
    try {
      for (const p of await front()) (config.stopProcess || ((pid) => process.kill(pid, 'SIGTERM')))(p.pid);
      for (let i = 0; i < 20 && (await front()).length; i++) await new Promise((r) => setTimeout(r, 150));
    } catch (error) { console.error(`터미널 세션 끄기: ${error.message}`); }
  }

  const cwdOf = (dept) => dept.cwd || companyOf(dept.companyId).cwd;

  const rootsOf = (dept) => [...new Set([cwdOf(dept), ...dept.roles.map((r) => r.cwd).filter(Boolean)])];
  const ownFolder = (role, base) => { if (role.cwd === base) role.cwd = null; };

  const routes = {
    'GET /api/state': () => stateView(),

    // CLI를 새로 설치하거나 로그인한 뒤 서버를 끄지 않고 다시 찾는다.
    'POST /api/engines': async () => { await engines.detect(); await engines.loadModels(); broadcast({ type: 'state' }); },

    'POST /api/companies': async (_, body) => {
      const name = text(body.name, '회사 이름', 80);
      const cwd = folder(body.cwd, body.createFolder);
      const company = { id: newId('co'), createdAt: Date.now(), name, cwd };
      if (herdr.connected) {
        const made = await herdr.createWorkspace(name, cwd);
        company.herdrId = made.workspaceId;
      }
      // 스페이스를 만드는 사이 동기화가 먼저 등록했으면 그 항목을 쓴다.
      const existing = company.herdrId && store.companies.find((c) => c.herdrId === company.herdrId);
      if (existing) delete existing.auto; else store.companies.push(company);
      store.saveCompanies();
      await syncHerdr();
      broadcast({ type: 'state' });
      return { id: (existing || company).id };
    },

    'POST /api/companies/:id': async ({ id }, body) => {
      const company = companyOf(id);
      const name = text(body.name, '회사 이름', 80);
      if (company.herdrId && herdr.connected) await herdr.renameWorkspace(company.herdrId, name);
      company.name = name;
      store.saveCompanies();
      await syncHerdr();
      broadcast({ type: 'state' });
    },

    'GET /api/companies/:id/archive': ({ id }) => plainErrors(() => archives.preview(companyOf(id))),
    'POST /api/companies/:id/archive': ({ id }) => plainErrors(async () => { const r = await archives.archive(companyOf(id)); broadcast({ type: 'state' }); return r; }),
    'GET /api/archives/:id': ({ id }) => plainErrors(() => archives.view(id)),
    'DELETE /api/archives/:id': ({ id }) => plainErrors(() => { archives.remove(id); broadcast({ type: 'state' }); }),
    'POST /api/archives/:id/restore': ({ id }, body) => plainErrors(async () => {
      try { return await archives.restore(id, { tabs: Array.isArray(body.tabs) ? body.tabs.map(String) : undefined, target: body.target ? companyOf(body.target) : null }); }
      finally { broadcast({ type: 'state' }); }
    }),

    'DELETE /api/companies/:id': ({ id }) => {
      const company = companyOf(id);
      if (store.deptsOf(id).length) throw bad('부서가 남아 있는 회사는 지울 수 없습니다.');
      if (herdr.workspaces().some((s) => s.id === company.herdrId)) throw bad('herdr 스페이스와 연결된 회사입니다. herdr에서 스페이스를 닫으면 사라집니다.');
      store.companies = store.companies.filter((c) => c !== company);
      store.saveCompanies();
      broadcast({ type: 'state' });
    },

    'POST /api/depts': async (_, body) => {
      const company = companyOf(body.companyId);
      const name = text(body.name, '부서 이름', 80);
      const goal = text(body.goal, '목표', 8000);
      const roles = rolesFrom(body.roles);
      // 이미 있던 탭을 세팅하면서 폴더를 따로 정하지 않았으면 그 탭이 있던 폴더를 쓴다.
      const tabCwd = body.herdrTabId && herdr.workspaces().flatMap((s) => s.tabs).find((t) => t.id === String(body.herdrTabId))?.cwd;
      let cwd = body.cwd ? folder(body.cwd, body.createFolder) : body.cwd === undefined && tabCwd ? folder(tabCwd) : null;
      if (cwd === company.cwd) cwd = null;
      if (!cwd) folder(company.cwd);
      const imported = (Array.isArray(body.roles) ? body.roles : []).map((r, i) => (r.paneId && roles[i].enabled ? [roles[i], String(r.paneId)] : null)).filter(Boolean);
      for (const [role, pane] of imported) adopt(role, pane, String(body.herdrTabId));
      const kept = roles.filter((r, i) => r.enabled || !body.roles[i].paneId); // 고르지 않은 터미널 세션은 팀에 넣지 않는다
      for (const role of kept) ownFolder(role, cwd || company.cwd);
      let tabId = null;
      let paneId = null;
      if (herdr.connected && company.herdrId) {
        if (body.herdrTabId) {
          tabId = String(body.herdrTabId);
          if ([...store.depts.values()].some((d) => d.herdrTabId === tabId)) throw bad('이미 부서가 있는 탭입니다.');
          paneId = herdr.workspaces().flatMap((s) => s.tabs).find((t) => t.id === tabId)?.paneId || null;
          await herdr.renameTab(tabId, name);
        } else {
          ({ tabId, paneId } = await herdr.createTab(company.herdrId, name, cwd || company.cwd));
        }
      }
      if (company.auto) { delete company.auto; store.saveCompanies(); }
      const dept = orchestrator.createDept({
        companyId: company.id, name, goal, cwd, roles: kept, herdrTabId: tabId, herdrPaneId: paneId,
        harness: { rules: rulesFrom(body.rules), skills: choicesFrom(body.skills) },
      });
      await Promise.all(imported.map(([, pane]) => quitPane(pane)));
      openBoard(dept);
      await syncHerdr();
      if (body.start) orchestrator.command(dept, `목표를 이루기 위한 일을 시작해라.\n\n목표: ${goal}`);
      broadcast({ type: 'state' });
      return { id: dept.id };
    },

    'GET /api/depts/:id': ({ id }) => {
      const dept = deptOf(id);
      return { ...dept, ask: askOf(dept), data: data.of(dept), cwd: cwdOf(dept), roots: rootsOf(dept), openSessions: openSessions(allPanes().filter((p) => p.tabId === dept.herdrTabId)), roles: dept.roles.map((r) => ({ ...r, busy: orchestrator.isRunning(dept, r) })) };
    },

    'DELETE /api/depts/:id': async ({ id }) => {
      const dept = deptOf(id);
      dept.paused = true;
      orchestrator.interrupt(dept, 'cancel');
      store.removeDept(id);
      fs.rmSync(path.join(config.stateDir, 'plugins', id), { recursive: true, force: true });
      for (const role of dept.roles) fs.rmSync(path.join(config.stateDir, 'data-keys', `${id}-${role.id}.json`), { force: true });
      broadcast({ type: 'state' });
    },

    'POST /api/depts/:id/command': ({ id }, body) => {
      const dept = deptOf(id);
      const words = text(body.text, '지시', 50000);
      const role = body.to ? dept.roles.find((r) => r.id === body.to) : null;
      if (body.to && !role) throw bad('팀원을 찾지 못했습니다.');
      if (role && !role.enabled) throw bad('팀에서 빠져 있는 팀원입니다.');
      return { id: (role && role.kind !== 'master' ? orchestrator.direct(dept, role, words) : orchestrator.command(dept, words)).id };
    },

    // 기본 팀원 하나를 더하거나, 부서 탭의 터미널에 열려 있는 세션을 팀원으로 가져온다.
    'POST /api/depts/:id/roles': async ({ id }, body) => {
      const dept = deptOf(id);
      if (dept.roles.length >= 20) throw bad('팀원은 20명까지입니다.');
      if (body.preset) {
        const preset = ROLE_PRESETS.find((r) => r.kind === body.preset && !r.required);
        if (!preset || dept.roles.some((r) => r.kind === preset.kind)) throw bad('더할 수 없는 팀원입니다.');
        const free = dept.roles.some((r) => r.id === preset.kind) ? newId('m') : preset.kind;
        const [added] = rolesFrom([{ ...preset, id: free, engine: master(dept).engine }], false);
        dept.roles.push(added);
        orchestrator.touch(dept);
        return { id: added.id };
      }
      const [role] = rolesFrom([{ ...body, kind: 'custom', id: newId('m') }], false);
      adopt(role, String(body.paneId), dept.herdrTabId);
      ownFolder(role, cwdOf(dept));
      dept.roles.push(role);
      orchestrator.touch(dept);
      await quitPane(String(body.paneId));
      if (body.paneId === dept.herdrPaneId) openBoard(dept);
      return { id: role.id };
    },

    'POST /api/depts/:id/harness': ({ id }, body) => {
      const dept = deptOf(id);
      const change = {};
      if (body.addRule) change.rules = [...dept.harness.rules, { id: newId('r'), text: text(body.addRule, '규칙', 2000), on: true }];
      if (body.rules) change.rules = rulesFrom(body.rules);
      if (body.skills) change.skills = choicesFrom(body.skills);
      if (body.goal !== undefined) change.goal = text(body.goal, '목표', 8000);
      if (!Object.keys(change).length) throw bad('바꿀 내용이 없습니다.');
      change.note = body.note ? text(body.note, '메모', 300) : undefined;
      orchestrator.setHarness(dept, change, applyMode(body.apply));
      return { version: dept.harness.version };
    },

    'POST /api/depts/:id/rollback': ({ id }, body) => {
      const dept = deptOf(id);
      orchestrator.rollback(dept, Number(body.version), applyMode(body.apply));
      return { version: dept.harness.version };
    },

    'POST /api/depts/:id/pause': ({ id }) => orchestrator.pause(deptOf(id)),
    'POST /api/depts/:id/resume': ({ id }) => orchestrator.resume(deptOf(id)),

    'POST /api/depts/:id/cancel': ({ id }, body) => {
      const dept = deptOf(id);
      const prompt = dept.prompts.find((p) => p.id === body.promptId);
      if (!prompt) throw bad('작업을 찾지 못했습니다.');
      orchestrator.cancel(dept, prompt);
    },

    'POST /api/depts/:id/roles/:role': ({ id, role: roleId }, body) => {
      const dept = deptOf(id);
      const role = dept.roles.find((r) => r.id === roleId);
      if (!role) throw bad('팀원을 찾지 못했습니다.');
      const [next] = rolesFrom([{ ...role, ...body, id: role.id, kind: role.kind }], false);
      ownFolder(next, cwdOf(dept));
      if (next.engine !== role.engine || (next.cwd || null) !== (role.cwd || null)) { role.sessionId = null; role.activeModel = null; role.loadedSkills = null; } // 다른 CLI나 다른 폴더의 세션은 이어 갈 수 없다.
      if (!next.enabled && dept.prompts.some((p) => p.to === role.id && ['queued', 'running'].includes(p.status))) throw bad('작업이 남아 있는 팀원은 뺄 수 없습니다.');
      Object.assign(role, pickRole(next));
      orchestrator.touch(dept);
    },

    'POST /api/depts/:id/roles/:role/restart': ({ id, role: roleId }) => {
      const dept = deptOf(id);
      const role = dept.roles.find((r) => r.id === roleId);
      if (!role) throw bad('팀원을 찾지 못했습니다.');
      orchestrator.restartRole(dept, role);
    },

    // ── 기기와 데이터 영역 ─────────────────────────

    'GET /api/devices': async (_, __, query, me) => {
      if (query.has('fresh')) await Promise.all([tailnet.refresh(port), devices.pollAll()]);
      return {
        me: { ...devices.me, owner: me.owner, device: me.device?.id || null }, access: tailnet.info, devices: devices.view(), sources: data.sources(),
        google: { ...google.view(), folders: me.owner ? driveFolders() : [] },
        pending: devices.pending && me.owner ? { kind: devices.pending.kind, until: devices.pending.until } : null,
      };
    },
    'OWNER POST /api/devices/code': (_, body) => ({ ...devices.issue(body.kind), url: tailnet.info.url }),
    'OWNER DELETE /api/devices/code': () => devices.cancel(),
    'OWNER POST /api/devices/connect': (_, body) => plainErrors(async () => ({ id: (await devices.connect({ url: text(body.url, '주소', 300), code: text(body.code, '코드', 40), publicUrl: tailnet.info.url })).id })),
    'OWNER POST /api/devices/:id': ({ id }, body) => plainErrors(() => { devices.rename(id, body.name); broadcast({ type: 'state' }); }),
    'DELETE /api/devices/:id': ({ id }, _, __, me) => plainErrors(() => {
      if (!me.owner && me.device.id !== id) throw new HttpError(403, OWNER_ONLY);
      devices.remove(id);
      for (const res of clients) if (res.deviceId === id) res.end();
    }),
    // 잃어버린 기기가 접속 링크까지 알아냈을 수 있을 때 쓴다. 부른 화면에는 새 쿠키를 준다.
    'OWNER POST /api/token': (_, __, ___, me) => {
      config.token = renewToken(config.stateDir);
      me.renew(config.token);
      for (const res of clients) if (!res.deviceId) res.end();
      return { ok: true };
    },
    'OWNER POST /api/access': (_, body) => plainErrors(() => (body.open === false ? tailnet.close(port) : tailnet.open(port))),

    'OWNER POST /api/data/local': (_, body) => plainErrors(() => { const s = data.addLocal(folder(body.path), body.name); broadcast({ type: 'state' }); return { key: s.id }; }),
    'OWNER POST /api/data/drive': (_, body) => plainErrors(() => { const s = data.addDrive(String(body.folder || ''), body.name); broadcast({ type: 'state' }); return { key: s.id }; }),
    'OWNER POST /api/data/:id/share': ({ id }, body) => plainErrors(() => { data.share(id, body.shared === true); broadcast({ type: 'state' }); }),
    'OWNER DELETE /api/data/:id': ({ id }) => plainErrors(() => { data.remove(id); broadcast({ type: 'state' }); }),

    'OWNER POST /api/google/connect': (_, body) => plainErrors(() => ({ url: google.begin(body, `http://127.0.0.1:${port}/google/callback`) })),
    'OWNER POST /api/google/disconnect': async () => { await google.disconnect(); broadcast({ type: 'state' }); },
    'OWNER GET /api/google/folders': (_, __, query) => plainErrors(() => { const id = query.get('id') || 'root'; if (!/^[\w-]{4,200}$/.test(id)) throw bad('폴더가 올바르지 않습니다.'); return google.folders(id); }),

    'POST /api/depts/:id/data': ({ id }, body) => {
      const dept = deptOf(id);
      const known = new Map([...data.of(dept), ...data.sources()].map((s) => [s.key, s]));
      if (!Array.isArray(body.keys) || body.keys.length > 50 || body.keys.some((k) => !known.has(k))) throw bad('허용 목록에 있는 자료만 고를 수 있습니다.');
      dept.data = [...new Set(body.keys)].map((k) => { const { key, type, name, where } = known.get(k); return { key, type, name, where }; });
      orchestrator.touch(dept);
    },

    'GET /api/repos': () => git.repos(),
    'POST /api/depts/:id/git': ({ id }, body) => {
      const dept = deptOf(id);
      const next = { ...dept.git };
      if (body.repo !== undefined) { next.repo = repoFrom(body.repo); if (next.repo === null) throw bad('저장소는 소유자/이름이나 GitHub 주소로 적어 주세요.'); }
      if (body.graph !== undefined) next.graph = body.graph === true;
      dept.git = next;
      orchestrator.touch(dept);
    },
    'GET /api/depts/:id/git': async ({ id }) => ({ ...await git.info(cwdOf(deptOf(id))), ...deptOf(id).git }),
    'GET /api/depts/:id/commits': ({ id }) => plainErrors(() => git.graph(cwdOf(deptOf(id)), deptOf(id).git?.repo)),
    'POST /api/depts/:id/fetch': ({ id }) => plainErrors(() => git.fetch(cwdOf(deptOf(id)))),

    'GET /api/folders': (_, __, query) => folders.browse(query.get('path') ? absolute(query.get('path')) : '', { hidden: query.has('hidden') }),
    'GET /api/folders/search': (_, __, query) => folders.search(String(query.get('q') || '').slice(0, 200), query.get('root') ? absolute(query.get('root')) : ''),
    'GET /api/folders/places': () => folders.places([
      ...store.companies.map((c) => ({ label: c.name, path: c.cwd })),
      ...[...store.depts.values()].filter((d) => d.cwd).map((d) => ({ label: d.name, path: d.cwd })),
    ]),
    'POST /api/folders': async (_, body) => {
      try { return { path: await folders.create(absolute(body.parent), body.name) }; } catch (error) { throw bad(error.message); }
    },

    'GET /api/skills': (_, __, query) => {
      const folders = query.get('dept') ? rootsOf(deptOf(query.get('dept'))) : [query.get('cwd') ? absolute(query.get('cwd')) : companyOf(query.get('company')).cwd, ...query.getAll('also').map(absolute)];
      const all = new Map(folders.flatMap((cwd) => listSkills(cwd)).reverse().map((s) => [s.key, s])); // 이름이 같으면 부서 폴더의 것을 보여 준다
      return [...all.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ key, name, description, sourceLabel, defaultOn }) => ({ key, name, description, sourceLabel, defaultOn }));
    },

    'GET /api/depts/:id/files': ({ id }, _, query) => {
      const { file: dir } = insideOf(rootsOf(deptOf(id)), query.get('path'));
      if (!fs.statSync(dir).isDirectory()) throw bad('폴더가 아닙니다.');
      const items = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.name !== '.git' && d.name !== '.DS_Store' && (query.has('hidden') || !d.name.startsWith('.')))
        .map((d) => {
          let folder = d.isDirectory();
          if (d.isSymbolicLink()) try { folder = fs.statSync(path.join(dir, d.name)).isDirectory(); } catch {}
          return { name: d.name.normalize('NFC'), path: path.join(query.get('path') || '', d.name), folder };
        })
        .sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name, 'ko', { numeric: true }));
      return { entries: items.slice(0, 1000), cut: items.length > 1000 };
    },

    'GET /api/depts/:id/file': ({ id }, _, query) => {
      const { file } = insideOf(rootsOf(deptOf(id)), query.get('path'));
      const stat = fs.statSync(file);
      if (!stat.isFile()) throw bad('파일이 아닙니다.');
      const bytes = Buffer.alloc(Math.min(stat.size, 400_000));
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, bytes, 0, bytes.length, 0); } finally { fs.closeSync(fd); }
      if (bytes.includes(0)) return { path: query.get('path'), binary: true, size: stat.size };
      return { path: query.get('path'), text: bytes.toString('utf8'), cut: stat.size > bytes.length, size: stat.size };
    },
  };
  const table = Object.entries(routes).map(([key, run]) => {
    const owner = key.startsWith('OWNER ');
    const [method, pattern] = key.replace('OWNER ', '').split(' ');
    return { method, owner, parts: pattern.split('/'), run };
  });

  // ── HTTP ─────────────────────────────────────────

  const hosts = new Set(['127.0.0.1', 'localhost', '[::1]', ...config.allowedHosts]);
  const hostName = (value) => String(value || '').replace(/:\d+$/, '');

  const canServe = (host) => hosts.has(host) || (tailnet.info.url && host === new URL(tailnet.info.url).hostname);
  const cookieFor = (req, token) => `meow=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${/^https/.test(req.headers['x-forwarded-proto'] || '') ? '; Secure' : ''}`;

  /** 페어링된 컴퓨터가 부르는 곳. 공유한 폴더의 목록과 파일만 읽을 수 있다. */
  async function peerRoute(req, res, url, json, bearer) {
    const device = devices.who(bearer);
    if (device?.kind !== 'machine') return json(401, { error: '페어링이 끊어졌습니다.' });
    devices.seen(device);
    const call = `${req.method} ${url.pathname}`;
    if (call === 'GET /peer/v1/hello') return json(200, { id: devices.me.id, name: devices.me.name, shares: data.shares() });
    if (call === 'DELETE /peer/v1/link') return json(200, void devices.remove(device.id, { tell: false }));
    const share = data.local.find((s) => s.shared && s.id === url.searchParams.get('share'));
    if (!share) return json(404, { error: '공유하지 않는 폴더입니다.' });
    try {
      if (call === 'GET /peer/v1/files') return json(200, listLocal(share.path, url.searchParams.get('path')));
      if (call === 'GET /peer/v1/file') {
        const { bytes } = readLocal(share.path, url.searchParams.get('path'));
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'no-store', 'content-length': bytes.length });
        return res.end(bytes);
      }
    } catch (error) { return json(400, { error: error.code ? '파일을 읽지 못했습니다.' : error.message }); }
    return json(404, { error: '없는 주소입니다.' });
  }

  /** 이 부서의 팀원 세션이 자료를 읽는 곳. */
  async function dataRoute(req, url, json, bearer) {
    const [, , , deptId, roleId, rest] = url.pathname.split('/');
    if (req.method !== 'POST' || rest !== undefined || !same(bearer || '', dataKey(deptId, roleId))) return json(401, { error: '이 자료를 읽을 권한이 없습니다.' });
    const dept = store.depts.get(deptId);
    const role = dept?.roles.find((r) => r.id === roleId && r.enabled);
    if (!role) return json(404, { error: '부서나 팀원이 없습니다.' });
    const body = await readBody(req);
    try { return json(200, { text: await data.tool(dept, role, role.cwd || cwdOf(dept), String(body.tool), body.input || {}) }); } catch (error) { return json(400, { error: error.code ? '자료를 읽지 못했습니다.' : error.message }); }
  }

  const server = http.createServer(async (req, res) => {
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value ?? { ok: true })); };
    try {
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
      // 이 서버는 명령을 실행할 수 있다. 다른 웹사이트가 브라우저를 통해 부르지 못하게 막는다.
      if (!canServe(hostName(req.headers.host))) return json(403, { error: '허용되지 않은 주소입니다.' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(403, { error: '다른 사이트의 요청은 받지 않습니다.' });

      if (url.pathname === '/' && url.searchParams.has('token')) {
        if (!same(url.searchParams.get('token'), config.token)) return json(401, { error: '접속 링크가 올바르지 않습니다.' });
        res.writeHead(302, { location: '/', 'set-cookie': cookieFor(req, config.token) });
        return res.end();
      }
      const cookie = /(?:^|;\s*)meow=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1];
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      if (url.pathname.startsWith('/peer/v1/')) return await peerRoute(req, res, url, json, bearer);
      if (url.pathname.startsWith('/data/v1/')) return await dataRoute(req, url, json, bearer);
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        const body = await readBody(req);
        try {
          if (body.kind === 'machine') return json(200, devices.claimMachine(body));
          const { token } = devices.claimBrowser(body);
          res.setHeader('set-cookie', cookieFor(req, token));
          return json(200);
        } catch (error) { return json(400, { error: error.message }); }
      }
      // 구글에서 돌아오는 주소. 다른 사이트를 거쳐 오므로 쿠키 대신 한 번만 쓰는 state로 확인한다.
      if (req.method === 'GET' && url.pathname === '/google/callback') {
        let message = '구글 드라이브를 연결했습니다. 이 창을 닫고 meow로 돌아가세요.';
        try { await google.finish(url.searchParams); broadcast({ type: 'state' }); } catch (error) { message = error.message; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(`<!doctype html><meta charset="utf-8"><title>Meow</title><p style="font:16px/1.6 sans-serif;margin:20vh auto;max-width:28em">${message.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>`);
      }
      const owner = same(cookie || bearer || '', config.token);
      const device = owner ? null : devices.who(cookie || bearer);
      if (!owner && device?.kind !== 'browser' && !(req.method === 'GET' && OPEN_FILES.has(url.pathname))) {
        // 다른 기기에서 처음 열었으면 페어링 화면으로 보낸다.
        if (url.pathname === '/' && !hosts.has(hostName(req.headers.host))) { res.writeHead(302, { location: '/pair.html' }); return res.end(); }
        if (url.pathname.startsWith('/api/')) return json(401, { error: '접속 링크로 다시 열어 주세요.' });
        res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><title>Meow</title><p style="font:16px/1.6 sans-serif;margin:20vh auto;max-width:28em">herdr에서 "Meow 웹 화면 열기"를 실행하거나, meow 폴더에서 <code>scripts/meow.sh open</code>을 실행해 접속해 주세요.</p>');
      }

      if (url.pathname === '/api/health') return json(200, { ok: true, pid: process.pid });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 1500\n\n');
        clients.add(res);
        res.deviceId = device?.id;
        if (device) devices.opened(device.id, 1);
        req.on('close', () => { clients.delete(res); if (device) devices.opened(device.id, -1); });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const parts = url.pathname.split('/');
        for (const route of table) {
          const params = route.method === req.method && match(route.parts, parts);
          if (params && req.method !== 'GET' && orchestrator.frozen.has(params.id)) return json(409, { error: '지금 보관하는 중인 부서입니다.' });
          if (params && route.owner && !owner) return json(403, { error: OWNER_ONLY });
          if (params) return json(200, await route.run(params, req.method === 'GET' ? {} : await readBody(req), url.searchParams, { owner, device, renew: (token) => res.setHeader('set-cookie', cookieFor(req, token)) }));
        }
        return json(404, { error: '없는 주소입니다.' });
      }
      const file = path.join(WEB, path.normalize(url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(404, { error: '없는 파일입니다.' });
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': file.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache' });
      fs.createReadStream(file).pipe(res);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      if (!res.headersSent) json(error.status || 500, { error: error.message });
      else res.end();
    }
  });

  engines.loadModels?.().then(() => broadcast({ type: 'state' }), (error) => console.error(error));
  await syncHerdr();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
  port = server.address().port;
  tailnet.refresh(port).then(() => broadcast({ type: 'state' }), (error) => console.error(error));
  devices.pollAll().catch((error) => console.error(error));
  const peers = setInterval(() => {
    devices.pollAll().catch((error) => console.error(error));
    const online = JSON.stringify(devices.view().map((d) => d.online)); // 소식이 끊긴 기기는 시간이 지나면 오프라인이 된다
    if (online !== lastOnline) { lastOnline = online; broadcast({ type: 'state' }); }
  }, 20000);
  const doors = setInterval(() => { tailnet.refresh(port).catch((error) => console.error(error)); }, 300000);
  let lastOnline = '';
  let timer;
  const loop = async () => { try { await syncHerdr(); } catch (error) { console.error(error); } timer = setTimeout(loop, 2000); };
  timer = setTimeout(loop, 2000);
  const beat = setInterval(() => { for (const res of clients) res.write(': \n\n'); }, 25000);

  return {
    port: server.address().port, config, store, orchestrator, herdr, syncHerdr, devices, data, google, tailnet,
    async close() {
      KEPT.delete(config.stateDir);
      clearTimeout(timer);
      clearInterval(beat);
      clearInterval(peers);
      clearInterval(doors);
      await orchestrator.stopAll();
      store.flushAll();
      for (const res of clients) res.end();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// ── 입력 확인 ────────────────────────────────────────

function text(value, label, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw bad(`${label}을(를) 적어 주세요.`);
  if (clean.length > max) throw bad(`${label}이(가) 너무 깁니다. ${max}자까지 쓸 수 있습니다.`);
  return clean;
}

function absolute(value) {
  const dir = expandHome(value);
  if (!path.isAbsolute(dir)) throw bad('폴더는 /나 ~로 시작하는 전체 경로로 적어 주세요.');
  return dir;
}

/** 심볼릭 링크를 따라가도 부서나 팀원의 작업 폴더 안인지 확인한다. 상대 경로는 부서 폴더 기준이다. */
function insideOf(folders, value) {
  let file;
  try { file = fs.realpathSync(path.resolve(folders[0], value || '')); } catch { throw new HttpError(404, '파일이 없습니다.'); }
  const real = folders.map((f) => { try { return fs.realpathSync(f); } catch { return null; } }).filter(Boolean);
  if (!real.some((root) => file === root || file.startsWith(root + path.sep))) throw new HttpError(403, '작업 폴더 밖의 파일은 열 수 없습니다.');
  if (kept(file)) throw new HttpError(403, 'meow의 기록 폴더는 열 수 없습니다.');
  return { file };
}

function folder(value, create = false) {
  const dir = absolute(value);
  if (kept(dir)) throw bad('meow의 기록 폴더는 쓸 수 없습니다. 접속 토큰이 들어 있습니다.');
  if (create) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw bad(`폴더가 없습니다: ${dir}`);
  return path.resolve(dir);
}

const pickRole = ({ name, brief, engine, model, effort, speed, perm, enabled, cwd, browser }) => ({ name, brief, engine, model, effort, speed, perm, enabled, cwd, browser });

function rolesFrom(input, whole = true) {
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
      sessionId: null, turns: 0,
    };
  });
  if (whole && roles.filter((r) => r.kind === 'master').length !== 1) throw bad('프롬프트 마스터는 한 명이어야 합니다.');
  if (whole && !roles.some((r) => r.kind !== 'master' && r.enabled)) throw bad('팀원을 한 명 이상 골라 주세요.');
  return roles;
}

function rulesFrom(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 100).filter((r) => String(r?.text || '').trim()).map((r) => ({ id: r.id || newId('r'), text: String(r.text).trim().slice(0, 2000), on: r.on !== false }));
}

const choicesFrom = (input) => Object.fromEntries(Object.entries(input && typeof input === 'object' ? input : {}).filter(([, v]) => typeof v === 'boolean').slice(0, 2000));
const applyMode = (value) => (['next', 'now', 'restart'].includes(value) ? value : 'next');

function match(pattern, parts) {
  if (pattern.length !== parts.length) return null;
  const params = {};
  for (let i = 0; i < parts.length; i++) {
    if (pattern[i].startsWith(':')) params[pattern[i].slice(1)] = decodeURIComponent(parts[i]);
    else if (pattern[i] !== parts[i]) return null;
  }
  return params;
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, '내용이 너무 큽니다.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; } catch { throw bad('요청을 읽지 못했습니다.'); }
}

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
