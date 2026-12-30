// 부서, 지시, 하네스, 팀원
import { applyMode, bad, choicesFrom, folder, pickRole, plainErrors, rolesFrom, rulesFrom, text } from '../input.mjs';
import { askOf, master } from '../orchestrator.mjs';
import { ROLE_PRESETS } from '../roles.mjs';
import { newId } from '../store.mjs';
import { leadOf, sessionOf, takeSession, viewOf } from '../works.mjs';
import { repoChoice, vercelChoice } from './accounts.mjs';

export default (ctx) => {
  const { config, store, herdr, orchestrator, data, sync, broadcast, companyOf, deptOf, workIn, cwdOf, rootsOf, dropDept, git, vercel, accounts } = ctx;

  // 이름을 비워 두면 목표의 첫 줄에서 딴다.
  const nameFrom = (goal) => goal.split('\n')[0].replace(/[.!?\s]+$/, '').slice(0, 24).trim() || '새 부서';
  const ownFolder = (role, base) => { if (role.cwd === base) role.cwd = null; };

  /** 혼자 맡을 팀원. PL/PM은 직접 만들지 않으므로 고를 수 없다. */
  const soloFrom = (dept, id) => {
    if (!id) { if (dept.office) throw bad('팀이 없는 곳입니다.'); return null; }
    const role = dept.roles.find((r) => r.id === id && r.kind !== 'master');
    if (!role?.enabled) throw bad('혼자 맡을 팀원을 찾지 못했습니다.');
    return role.id;
  };

  return {
    'POST /api/depts': async (_, body) => {
      const company = companyOf(body.companyId);
      const goal = text(body.goal, '목표', 8000);
      const name = String(body.name || '').trim() ? text(body.name, '부서 이름', 80) : nameFrom(goal);
      const roles = rolesFrom(body.roles);
      // 이미 있던 탭을 세팅하면서 폴더를 따로 정하지 않았으면 그 탭이 있던 폴더를 쓴다.
      const tabCwd = body.herdrTabId && herdr.workspaces().flatMap((s) => s.tabs).find((t) => t.id === String(body.herdrTabId))?.cwd;
      let cwd = body.cwd ? folder(body.cwd, body.createFolder) : body.cwd === undefined && tabCwd ? folder(tabCwd) : null;
      if (cwd === company.cwd) cwd = null;
      if (!cwd) folder(company.cwd);
      const repo = await plainErrors(() => repoChoice(body.github, accounts));
      // 마법사에서 저장소를 정하지 않았으면 작업 폴더에 이미 이어진 저장소를 쓴다. 팀은 저장소가 있어야 푸시 규칙을 받는다.
      const found = body.github ? null : (await git.info(cwd || company.cwd)).remotes[0];
      const publish = vercelChoice(body.vercel, repo?.repo);
      const imported = (Array.isArray(body.roles) ? body.roles : []).map((r, i) => (r.paneId && roles[i].enabled ? [roles[i], String(r.paneId)] : null)).filter(Boolean);
      for (const [role, pane] of imported) sync.adopt(role, pane, String(body.herdrTabId));
      const kept = roles.filter((r, i) => r.enabled || !body.roles[i].paneId); // 고르지 않은 터미널 세션은 팀에 넣지 않는다
      for (const role of kept) ownFolder(role, cwd || company.cwd);
      // 저장소를 만들거나 받지 못하면 부서를 만들기 전에 알려서 마법사에서 고칠 수 있게 한다.
      if (repo) await plainErrors(() => git.start(cwd || company.cwd, repo));
      if (publish?.mode === 'push') publish.problem = await vercel.connect(publish, repo.repo).then(() => null, (error) => ({ text: error.message, link: error.link || null }));
      let tabId = null;
      if (herdr.connected && company.herdrId) {
        if (body.herdrTabId) {
          tabId = String(body.herdrTabId);
          if ([...store.depts.values()].some((d) => d.herdrTabId === tabId)) throw bad('이미 부서가 있는 탭입니다.');
          await herdr.renameTab(tabId, name);
        } else {
          ({ tabId } = await herdr.createTab(company.herdrId, name, cwd || company.cwd));
        }
      }
      if (company.auto) { delete company.auto; store.saveCompanies(); }
      const dept = orchestrator.createDept({
        companyId: company.id, name, goal, cwd, roles: kept, git: repo || found ? { repo: repo?.repo || found } : undefined, vercel: publish || undefined, herdrTabId: tabId,
        harness: { rules: rulesFrom(body.rules), skills: choicesFrom(body.skills) },
      });
      await Promise.all(imported.map(([, pane]) => sync.quitPane(pane)));
      await sync.run();
      if (body.start) orchestrator.command(dept, dept.works[0], `목표를 이루기 위한 일을 시작해라.\n\n목표: ${goal}`);
      broadcast({ type: 'state' });
      return { id: dept.id, problem: publish?.problem?.text || null };
    },

    // 부서와 작업 하나를 합쳐 보낸다. 작업을 고르지 않으면 가장 최근에 지시한 작업이다.
    'GET /api/depts/:id': ({ id }, _, query) => {
      const dept = deptOf(id);
      const work = workIn(dept, query.get('work'));
      return { ...viewOf(dept, work, { askOf, busy: (r) => orchestrator.isRunning(dept, work, r) }), data: data.of(dept), cwd: cwdOf(dept), roots: rootsOf(dept), openSessions: sync.openSessions(sync.allPanes().filter((p) => p.tabId === dept.herdrTabId)) };
    },

    'POST /api/depts/:id/works': ({ id }, body) => ({ id: orchestrator.startWork(deptOf(id), text(body.text, '할 일', 50000), soloFrom(deptOf(id), body.solo)).id }),
    'POST /api/depts/:id/works/:work/mode': ({ id, work }, body) => plainErrors(() => orchestrator.setMode(deptOf(id), workIn(deptOf(id), work), soloFrom(deptOf(id), body.solo))),
    'DELETE /api/depts/:id/works/:work': ({ id, work }) => plainErrors(() => orchestrator.removeWork(deptOf(id), workIn(deptOf(id), work))),

    'DELETE /api/depts/:id': ({ id }) => { dropDept(deptOf(id)); broadcast({ type: 'state' }); },

    'POST /api/depts/:id/command': ({ id }, body) => {
      const dept = deptOf(id);
      const words = text(body.text, '지시', 50000);
      const role = body.to ? dept.roles.find((r) => r.id === body.to) : null;
      if (body.to && !role) throw bad('팀원을 찾지 못했습니다.');
      if (role && !role.enabled) throw bad('팀에서 빠져 있는 팀원입니다.');
      const work = workIn(dept, body.work);
      const lead = leadOf(dept, work);
      const other = role && role.kind !== 'master' && role !== lead;
      if (!other && !lead.enabled) throw bad(`${lead.name}은(는) 팀에서 빠져 있습니다. 세션에서 다시 넣거나 진행 방식을 바꿔 주세요.`);
      return { id: (other ? orchestrator.direct(dept, work, role, words) : orchestrator.command(dept, work, words)).id };
    },

    // 기본 팀원 하나를 더하거나, 부서 탭의 터미널에 열려 있는 세션을 팀원으로 가져온다.
    'POST /api/depts/:id/roles': async ({ id }, body) => {
      const dept = deptOf(id);
      if (dept.roles.length >= 20) throw bad('팀원은 20명까지입니다.');
      if (dept.office) throw bad('팀이 없는 곳입니다.');
      if (body.preset) {
        const preset = ROLE_PRESETS.find((r) => r.kind === body.preset && !r.required);
        if (!preset || dept.roles.some((r) => r.kind === preset.kind)) throw bad('더할 수 없는 팀원입니다.');
        const free = dept.roles.some((r) => r.id === preset.kind) ? newId('m') : preset.kind;
        const [added] = rolesFrom([{ ...preset, id: free, engine: master(dept).engine }], false);
        takeSession(added);
        dept.roles.push(added);
        orchestrator.touch(dept);
        return { id: added.id };
      }
      const work = workIn(dept, body.work);
      const [role] = rolesFrom([{ ...body, kind: 'custom', id: newId('m') }], false);
      sync.adopt(role, String(body.paneId), dept.herdrTabId);
      ownFolder(role, cwdOf(dept));
      work.sessions[role.id] = takeSession(role);
      dept.roles.push(role);
      orchestrator.touch(dept);
      await sync.quitPane(String(body.paneId));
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

    'POST /api/depts/:id/pause': ({ id }, body) => orchestrator.pause(deptOf(id), workIn(deptOf(id), body.work)),
    'POST /api/depts/:id/resume': ({ id }, body) => orchestrator.resume(deptOf(id), workIn(deptOf(id), body.work)),

    'POST /api/depts/:id/cancel': ({ id }, body) => {
      const dept = deptOf(id);
      const work = workIn(dept, body.work);
      const prompt = work.prompts.find((p) => p.id === body.promptId);
      if (!prompt) throw bad('일감을 찾지 못했습니다.');
      orchestrator.cancel(dept, work, prompt);
    },

    'POST /api/depts/:id/roles/:role': ({ id, role: roleId }, body) => {
      const dept = deptOf(id);
      const role = dept.roles.find((r) => r.id === roleId);
      if (!role) throw bad('팀원을 찾지 못했습니다.');
      const [next] = rolesFrom([{ ...role, ...body, id: role.id, kind: role.kind }], false);
      ownFolder(next, cwdOf(dept));
      if (next.engine !== role.engine || (next.cwd || null) !== (role.cwd || null)) { for (const work of dept.works) Object.assign(sessionOf(work, role.id), { sessionId: null, activeModel: null, loadedSkills: null }); } // 다른 CLI나 다른 폴더의 세션은 이어 갈 수 없다.
      if (!next.enabled && dept.works.some((w) => w.prompts.some((p) => p.to === role.id && ['queued', 'running'].includes(p.status)))) throw bad('일감이 남아 있는 팀원은 뺄 수 없습니다.');
      Object.assign(role, pickRole(next));
      orchestrator.touch(dept);
    },

    'POST /api/depts/:id/roles/:role/restart': ({ id, role: roleId }, body) => {
      const dept = deptOf(id);
      const role = dept.roles.find((r) => r.id === roleId);
      if (!role) throw bad('팀원을 찾지 못했습니다.');
      orchestrator.restartRole(dept, workIn(dept, body.work), role);
    },
  };
};
