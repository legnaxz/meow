import net from 'node:net';

/** herdr 소켓: 줄바꿈으로 구분한 JSON, 요청 하나당 연결 하나. id는 문자열이어야 한다. */
export class Herdr {
  constructor(socketPath) {
    this.socketPath = socketPath;
    this.connected = false;
    this.snapshot = null;
    this.seq = 0;
  }

  request(method, params = {}, timeout = 4000) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let buffer = '';
      socket.setEncoding('utf8');
      socket.setTimeout(timeout, () => socket.destroy(new Error(`herdr 응답 없음: ${method}`)));
      socket.on('connect', () => socket.write(`${JSON.stringify({ id: `meow-${++this.seq}`, method, params })}\n`));
      socket.on('data', (chunk) => {
        buffer += chunk;
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        socket.destroy();
        try {
          const reply = JSON.parse(buffer.slice(0, end));
          if (reply.error) reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
          else resolve(reply.result);
        } catch (error) { reject(error); }
      });
      socket.on('error', reject);
      socket.on('close', () => reject(new Error(`herdr 연결이 끊겼습니다: ${method}`)));
    });
  }

  async refresh() {
    try {
      const { snapshot } = await this.request('session.snapshot');
      this.snapshot = snapshot;
      this.connected = true;
    } catch {
      this.connected = false;
      this.snapshot = null;
    }
    return this.connected;
  }

  workspaces() {
    if (!this.snapshot) return [];
    const { workspaces = [], tabs = [], panes = [], layouts = [] } = this.snapshot;
    const rects = new Map(layouts.flatMap((l) => l.panes.map((p) => [p.pane_id, p.rect])));
    const here = (p) => p.foreground_cwd || p.cwd || null; // 탭 안에서 cd로 옮겨 간 폴더
    return workspaces.map((w) => ({
      id: w.workspace_id,
      label: w.label,
      cwd: panes.find((p) => p.workspace_id === w.workspace_id && p.cwd)?.cwd || null,
      tabs: tabs.filter((t) => t.workspace_id === w.workspace_id).map((t) => ({
        id: t.tab_id,
        label: t.label,
        paneId: panes.find((p) => p.tab_id === t.tab_id)?.pane_id || null,
        cwd: panes.filter((p) => p.tab_id === t.tab_id).map(here).find(Boolean) || null,
        panes: panes.filter((p) => p.tab_id === t.tab_id).map((p) => ({ id: p.pane_id, cwd: here(p), label: p.label || null, agent: p.agent || null, session: p.agent_session || null, status: p.agent_status, rect: rects.get(p.pane_id) || null })),
      })),
    }));
  }

  async createWorkspace(label, cwd) {
    const r = await this.request('workspace.create', { label, cwd, focus: false });
    return { workspaceId: r.workspace.workspace_id, tabId: r.root_pane.tab_id, paneId: r.root_pane.pane_id };
  }

  async createTab(workspaceId, label, cwd) {
    const r = await this.request('tab.create', { workspace_id: workspaceId, label, cwd, focus: false });
    return { tabId: r.root_pane.tab_id, paneId: r.root_pane.pane_id };
  }

  renameWorkspace(id, label) { return this.request('workspace.rename', { workspace_id: id, label }); }
  renameTab(tabId, label) { return this.request('tab.rename', { tab_id: tabId, label }); }

  /** 셸만 떠 있는 빈 창일 때만 명령을 실행한다. 사용자가 쓰던 창에는 글자를 보내지 않는다. */
  async runInIdleShell(paneId, command) {
    for (let i = 0; i < 10; i++) {
      const { process_info: info } = await this.request('pane.process_info', { pane_id: paneId });
      const front = info?.foreground_processes || [];
      if (front.length && front.every((p) => p.pid === info.shell_pid)) {
        await this.request('pane.send_text', { pane_id: paneId, text: command });
        await this.request('pane.send_keys', { pane_id: paneId, keys: ['Enter'] });
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 300)); // 셸 설정 파일이 도는 중일 수 있다
    }
    return false;
  }

  /** herdr 사이드바에 부서 상태를 보여 준다. */
  report(paneId, state, message) {
    return this.request('pane.report_agent', { pane_id: paneId, source: 'custom:meow', agent: 'meow', state, message });
  }
}
