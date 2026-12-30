// herdr와 맞추기: 스페이스는 회사, 탭은 부서. 터미널에 열려 있던 세션을 가져오는 일도 여기서 한다.
import { ENGINE_IDS } from './engines.mjs';
import { bad, folder } from './input.mjs';
import { newId } from './store.mjs';

export class Sync {
  constructor({ config, store, herdr, broadcast, touch }) {
    Object.assign(this, { config, store, herdr, broadcast, touch });
    this.lastView = '';
  }

  relink(space, spaces) {
    const same = this.store.companies.filter((c) => c.herdrId && !spaces.some((s) => s.id === c.herdrId) && c.name === space.label);
    return same.find((c) => c.cwd === space.cwd) || (same.length === 1 ? same[0] : null); // 탭에서 cd를 했으면 폴더는 다를 수 있다
  }

  /** herdr의 지금 모습을 읽어 회사와 부서에 옮긴다. */
  async run() {
    await this.herdr.refresh();
    const spaces = this.herdr.workspaces();
    let changed = false;
    for (const space of spaces) {
      let company = this.store.companies.find((c) => c.herdrId === space.id)
        // herdr가 다시 켜지며 번호가 바뀐 스페이스는 이름과 폴더로 다시 잇는다.
        || this.relink(space, spaces);
      if (!company) {
        company = { id: newId('co'), createdAt: Date.now(), name: space.label, cwd: space.cwd, auto: true };
        this.store.companies.push(company);
      }
      if (company.herdrId !== space.id || company.name !== space.label) { company.herdrId = space.id; company.name = space.label; changed = true; }
      for (const dept of this.store.deptsOf(company.id)) {
        const tab = space.tabs.find((t) => t.id === dept.herdrTabId)
          || (dept.herdrTabId && space.tabs.find((t) => t.label === dept.name && !this.store.deptsOf(company.id).some((d) => d !== dept && d.herdrTabId === t.id)));
        if (tab && (dept.herdrTabId !== tab.id || dept.name !== tab.label)) { Object.assign(dept, { herdrTabId: tab.id, name: tab.label }); this.touch(dept); }
      }
    }
    if (this.herdr.connected) {
      const keep = this.store.companies.filter((c) => !c.auto || spaces.some((s) => s.id === c.herdrId) || this.store.deptsOf(c.id).length);
      if (keep.length !== this.store.companies.length) { this.store.companies = keep; changed = true; }
    }
    if (changed) this.store.saveCompanies();
    const view = JSON.stringify([this.herdr.connected, spaces]);
    if (view !== this.lastView) { this.lastView = view; this.broadcast({ type: 'state' }); }
  }

  // ── 터미널에 열려 있던 세션을 팀원으로 가져오기 ────────

  allPanes() { return this.herdr.workspaces().flatMap((s) => s.tabs).flatMap((t) => t.panes.map((p) => ({ ...p, tabId: t.id }))); }

  taken(id) { return [...this.store.depts.values()].some((d) => d.works.some((w) => Object.values(w.sessions).some((x) => x.sessionId === id))); }

  openSessions(panes) {
    return panes.filter((p) => (p.agent || p.session) && p.agent !== 'meow' && !this.taken(p.session?.value)).map((p) => ({
      paneId: p.id, agent: p.session?.agent || p.agent, name: p.label, cwd: p.cwd, session: p.session?.value?.slice(0, 8) || null,
      problem: !p.session ? '세션 번호를 알 수 없음' : !ENGINE_IDS.includes(p.session.agent) || p.session.kind !== 'id' ? '가져올 수 없는 CLI' : ['working', 'blocked'].includes(p.status) ? '일하는 중이라 끝난 뒤에 가져올 수 있음' : null,
    }));
  }

  /** 세션 번호와 폴더는 화면이 보낸 값이 아니라 herdr가 알려 준 값을 쓴다. */
  adopt(role, paneId, tabId) {
    const pane = this.allPanes().find((p) => p.id === paneId && p.tabId === tabId);
    const [found] = pane ? this.openSessions([pane]) : [];
    if (!found) throw bad('가져올 세션을 찾지 못했습니다.');
    if (found.problem) throw bad(`${role.name}: ${found.problem}`);
    Object.assign(role, { engine: pane.session.agent, sessionId: pane.session.value, cwd: folder(pane.cwd) });
  }

  /** 같은 대화를 두 곳에서 쓰면 기록이 갈라지므로, 가져온 세션의 터미널 쪽은 끈다. 셸과 창은 남는다. */
  async quitPane(paneId) {
    const front = async () => {
      const { process_info: info } = await this.herdr.request('pane.process_info', { pane_id: paneId });
      return (info?.foreground_processes || []).filter((p) => p.pid > 1 && p.pid !== info.shell_pid);
    };
    try {
      for (const p of await front()) (this.config.stopProcess || ((pid) => process.kill(pid, 'SIGTERM')))(p.pid);
      for (let i = 0; i < 20 && (await front()).length; i++) await new Promise((r) => setTimeout(r, 150));
    } catch (error) { console.error(`터미널 세션 끄기: ${error.message}`); }
  }
}
