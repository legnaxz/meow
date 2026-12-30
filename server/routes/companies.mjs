// 회사, 보관함, 전체 상태
import { bad, folder, plainErrors, rolesFrom, rulesFrom, text } from '../input.mjs';
import { ENGINE_IDS } from '../engines.mjs';
import { askOf } from '../orchestrator.mjs';
import { PERMS, ROLE_PRESETS, RULE_PRESETS, SOLO } from '../roles.mjs';
import { newId } from '../store.mjs';
import { leadOf, statusOf, takeSession } from '../works.mjs';

export default (ctx) => {
  const { store, herdr, engines, devices, archives, sync, broadcast, companyOf, orchestrator, dropDept } = ctx;

  // 화면에 보내는 모양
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
          depts: depts.map((d) => ({ id: d.id, name: d.name, office: Boolean(d.office), status: d.status, goal: d.goal, asking: d.works.some((w) => !w.paused && askOf(w)), works: d.works.length })),
          newTabs: (space?.tabs || []).filter((t) => !depts.some((d) => d.herdrTabId === t.id)).map((t) => ({ id: t.id, label: t.label, cwd: t.cwd, restored: archives.restoredTabs.has(t.id), sessions: sync.openSessions(t.panes) })),
        };
      }),
    };
  }

  /** 사장실: 모든 회사의 작업을 한데 모아 사장이 답할 것, 멈춘 것, 최근에 시킨 것으로 나눈다. */
  function officeView() {
    const all = [...store.depts.values()].flatMap((dept) => dept.works.filter((w) => w.prompts.length).map((work) => {
      const company = store.company(dept.companyId);
      const ask = work.paused ? null : askOf(work);
      return { company: company.id, dept: dept.id, work: work.id, title: work.title, place: dept.office ? company.name : `${company.name} · ${dept.name}`, lead: leadOf(dept, work).name, at: work.at, status: statusOf(work), ask, reason: work.pauseReason };
    })).sort((a, b) => b.at - a.at);
    return {
      asks: all.filter((w) => w.ask), stopped: all.filter((w) => w.status === 'paused').map(({ ask, ...w }) => w),
      recent: all.filter((w) => !w.ask && w.status !== 'paused').slice(0, 12).map(({ ask, reason, ...w }) => w),
    };
  }

  /** 회사마다 바로 시킨 일을 담는 곳 하나. 처음 시킬 때 생기고 부서 탭이나 herdr 탭은 만들지 않는다. */
  function officeOf(company) {
    return store.deptsOf(company.id).find((d) => d.office && !d.cwd)
      || orchestrator.createDept({ office: true, companyId: company.id, name: '바로 시킨 일', goal: '', cwd: null, roles: [], harness: { rules: rulesFrom(RULE_PRESETS.map((t) => ({ text: t }))) } });
  }

  return {
    'GET /api/office': () => officeView(),
    'POST /api/companies/:id/ask': ({ id }, body) => {
      const company = companyOf(id);
      const words = text(body.text, '할 일', 50000);
      if (!ENGINE_IDS.includes(body.engine)) throw bad('어느 AI에게 맡길지 골라 주세요.');
      folder(company.cwd);
      const dept = officeOf(company);
      let role = dept.roles.find((r) => r.engine === body.engine);
      if (!role) {
        const free = dept.roles.some((r) => r.id === body.engine) ? newId('m') : body.engine;
        [role] = rolesFrom([{ ...SOLO, id: free, engine: body.engine, name: engines.list().find((e) => e.id === body.engine)?.label || body.engine }], false);
        takeSession(role);
        dept.roles.push(role);
      }
      if (company.auto) { delete company.auto; store.saveCompanies(); }
      const work = orchestrator.startWork(dept, words, role.id);
      broadcast({ type: 'state' });
      return { dept: dept.id, work: work.id };
    },

    'GET /api/state': () => stateView(),

    // 화면으로 돌아올 때마다 부른다. 새로 설치하거나 로그인한 CLI가 있을 때만 알린다.
    'POST /api/engines': async () => { if (await engines.refresh?.()) broadcast({ type: 'state' }); },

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
      await sync.run();
      broadcast({ type: 'state' });
      return { id: (existing || company).id };
    },

    'POST /api/companies/:id': async ({ id }, body) => {
      const company = companyOf(id);
      const name = text(body.name, '회사 이름', 80);
      if (company.herdrId && herdr.connected) await herdr.renameWorkspace(company.herdrId, name);
      company.name = name;
      store.saveCompanies();
      await sync.run();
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
      if (store.deptsOf(id).some((d) => !d.office)) throw bad('부서가 남아 있는 회사는 지울 수 없습니다.');
      if (herdr.workspaces().some((s) => s.id === company.herdrId)) throw bad('herdr 스페이스와 연결된 회사입니다. herdr에서 스페이스를 닫으면 사라집니다.');
      for (const dept of store.deptsOf(id)) dropDept(dept);
      store.companies = store.companies.filter((c) => c !== company);
      store.saveCompanies();
      broadcast({ type: 'state' });
    },
  };
};
