// 부품을 만들어 잇고, 켜고 끈다. 주소별 일은 routes/, 접속 확인은 access.mjs와 http.mjs, herdr와 맞추는 일은 sync.mjs에 있다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Access } from './access.mjs';
import { Accounts } from './accounts.mjs';
import { Archives } from './archive.mjs';
import { loadConfig, loginPath } from './config.mjs';
import { Data } from './data.mjs';
import { Devices } from './devices.mjs';
import { Engines } from './engines.mjs';
import { Git } from './git.mjs';
import { Google } from './google.mjs';
import { Herdr } from './herdr.mjs';
import { createServer } from './http.mjs';
import { HttpError, KEPT } from './input.mjs';
import { Orchestrator } from './orchestrator.mjs';
import accountsAndVercel from './routes/accounts.mjs';
import companies from './routes/companies.mjs';
import depts from './routes/depts.mjs';
import devicesAndData from './routes/devices.mjs';
import files from './routes/files.mjs';
import gitRoutes from './routes/git.mjs';
import { listSkills, withBuiltin } from './skills.mjs';
import { Store } from './store.mjs';
import { Sync } from './sync.mjs';
import { Tailnet } from './tailnet.mjs';
import { workOf } from './works.mjs';
import { Vercel } from './vercel.mjs';

const DATA_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data-mcp.mjs');

export async function startApp(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  KEPT.add(config.stateDir);
  const skillsFor = (cwd) => withBuiltin(listSkills(cwd), engines.builtin);
  const engines = overrides.engines || new Engines({ PATH: await loginPath(), stateDir: config.stateDir });
  await engines.detect?.();
  const store = new Store(config.stateDir);
  const herdr = new Herdr(config.herdrSocket);
  const clients = new Set();
  const broadcast = (message) => { for (const res of clients) res.write(`data: ${JSON.stringify(message)}\n\n`); };
  const changed = () => broadcast({ type: 'state' });
  const devices = new Devices({ stateDir: config.stateDir, onChange: changed });
  const google = new Google({ stateDir: config.stateDir, urls: config.googleUrls, ...config.google });
  const data = new Data({ stateDir: config.stateDir, devices, google });
  const tailnet = config.tailnet || new Tailnet({ PATH: engines.env?.PATH, publicUrl: config.publicUrl });
  const git = new Git(engines.env || process.env);
  const accounts = new Accounts({ env: engines.env || process.env, stateDir: config.stateDir });
  const access = new Access({ config, devices, tailnet });
  const sync = new Sync({ config, store, herdr, broadcast, touch: (dept) => orchestrator.touch(dept) });
  const orchestrator = new Orchestrator({ store, engines, dataFor, skillsFor, parallel: config.parallel, emit: (dept) => broadcast({ type: 'dept', id: dept.id }) });
  const vercel = new Vercel({ accounts, git, store, touch: (dept) => orchestrator.touch(dept) });
  const archives = new Archives({ stateDir: config.stateDir, store, herdr, orchestrator, engines, syncHerdr: () => sync.run() });

  const deptOf = (id) => { const d = store.depts.get(id); if (!d) throw new HttpError(404, '부서를 찾지 못했습니다.'); return d; };
  const companyOf = (id) => { const c = store.company(id); if (!c) throw new HttpError(404, '회사를 찾지 못했습니다.'); return c; };
  const workIn = (dept, id) => { const w = workOf(dept, id ? String(id) : null); if (!w) throw new HttpError(404, '작업을 찾지 못했습니다.'); return w; };
  const cwdOf = (dept) => dept.cwd || companyOf(dept.companyId).cwd;
  const rootsOf = (dept) => [...new Set([cwdOf(dept), ...dept.roles.map((r) => r.cwd).filter(Boolean)])];

  /** 부서의 기록을 지운다. 작업 폴더와 herdr 탭은 그대로 둔다. */
  const dropDept = (dept) => {
    for (const work of dept.works) { work.paused = true; orchestrator.interrupt(dept, work, 'cancel'); }
    store.removeDept(dept.id);
    fs.rmSync(path.join(config.stateDir, 'plugins', dept.id), { recursive: true, force: true });
    for (const role of dept.roles) fs.rmSync(path.join(config.stateDir, 'data-keys', `${dept.id}-${role.id}.json`), { force: true });
  };

  // 주소를 맡은 파일들이 함께 쓰는 것. port는 서버가 켜진 뒤에 정해지므로 ctx.port로 읽는다.
  const ctx = { port: config.port, config, engines, store, herdr, clients, broadcast, devices, google, data, tailnet, git, accounts, vercel, access, sync, orchestrator, archives, deptOf, workIn, companyOf, cwdOf, rootsOf, dropDept, skillsFor };
  const server = createServer(ctx, Object.assign({}, ...[companies, depts, devicesAndData, files, gitRoutes, accountsAndVercel].map((routes) => routes(ctx))));

  /** 이 팀원이 이 부서의 자료만 읽을 수 있는 토큰을 파일로 건넨다. */
  function dataFor(dept, role) {
    const sources = data.of(dept).filter((s) => !s.gone);
    if (!sources.length) return null;
    const dir = path.join(config.stateDir, 'data-keys');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${dept.id}-${role.id}.json`);
    const host = ['0.0.0.0', '::', '127.0.0.1', 'localhost'].includes(config.host) ? '127.0.0.1' : config.host;
    fs.writeFileSync(file, JSON.stringify({ url: `http://${host}:${ctx.port}/data/v1/${dept.id}/${role.id}`, token: access.dataKey(dept.id, role.id) }), { mode: 0o600 });
    return { sources, server: { command: process.execPath, args: [DATA_MCP, file] } };
  }

  // ── 켜기 ─────────────────────────────────────────

  const report = (error) => console.error(error);
  engines.loadModels?.().then(changed, report);
  await sync.run();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
  const { port } = server.address();
  ctx.port = port;
  tailnet.refresh(port).then(changed, report);
  devices.pollAll().catch(report);

  let lastOnline = '';
  const peers = setInterval(() => {
    devices.pollAll().catch(report);
    const online = JSON.stringify(devices.view().map((d) => d.online)); // 소식이 끊긴 기기는 시간이 지나면 오프라인이 된다
    if (online !== lastOnline) { lastOnline = online; changed(); }
  }, 20000);
  const doors = setInterval(() => { tailnet.refresh(port).catch(report); }, 300000);
  const beat = setInterval(() => { for (const res of clients) res.write(': \n\n'); }, 25000);
  let timer;
  const loop = async () => { try { await sync.run(); } catch (error) { report(error); } timer = setTimeout(loop, 2000); };
  timer = setTimeout(loop, 2000);

  return {
    port, config, store, orchestrator, herdr, syncHerdr: () => sync.run(), devices, data, google, tailnet,
    async close() {
      KEPT.delete(config.stateDir);
      clearTimeout(timer);
      for (const each of [beat, peers, doors]) clearInterval(each);
      accounts.stop();
      vercel.stop();
      await orchestrator.stopAll();
      store.flushAll();
      for (const res of clients) res.end();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
