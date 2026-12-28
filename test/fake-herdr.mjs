// 테스트용 가짜 herdr. 실제 소켓과 같은 요청 이름과 답 모양을 쓴다.
import net from 'node:net';

export async function fakeHerdr(socketPath) {
  const h = { spaces: [], tabs: [], panes: [], sent: [], n: 0 };
  h.space = (label, cwd) => { const id = `w${++h.n}`; h.spaces.push({ workspace_id: id, label }); return { id, ...h.tab(id, '1', cwd) }; };
  h.tab = (space, label, cwd) => { const tab = `${space}:t${++h.n}`; h.tabs.push({ tab_id: tab, workspace_id: space, label }); return { tab, pane: h.pane(space, tab, cwd, { x: 0, y: 0, width: 100, height: 40 }) }; };
  h.pane = (space, tab, cwd, rect) => { const id = `${space}:p${++h.n}`; h.panes.push({ pane_id: id, workspace_id: space, tab_id: tab, cwd, foreground_cwd: cwd, agent_status: 'unknown', rect, front: null }); return id; };
  const get = (id) => h.panes.find((p) => p.pane_id === id);
  const made = (p) => ({ workspace: { workspace_id: p.workspace_id }, root_pane: { pane_id: p.pane_id, tab_id: p.tab_id } });
  const methods = {
    'session.snapshot': () => ({ snapshot: { workspaces: h.spaces, tabs: h.tabs, panes: h.panes, layouts: h.tabs.map((t) => ({ tab_id: t.tab_id, panes: h.panes.filter((p) => p.tab_id === t.tab_id).map((p) => ({ pane_id: p.pane_id, rect: p.rect })) })) } }),
    'workspace.create': ({ label, cwd }) => made(get(h.space(label, cwd).pane)),
    'workspace.rename': ({ workspace_id: id, label }) => { h.spaces.find((s) => s.workspace_id === id).label = label; return {}; },
    'workspace.close': ({ workspace_id: id }) => { for (const k of ['spaces', 'tabs', 'panes']) h[k] = h[k].filter((x) => x.workspace_id !== id); return {}; },
    'tab.create': ({ workspace_id: id, label, cwd }) => made(get(h.tab(id, label, cwd).pane)),
    'tab.rename': ({ tab_id: id, label }) => { h.tabs.find((t) => t.tab_id === id).label = label; return {}; },
    'pane.split': ({ target_pane_id: id, direction, ratio, cwd }) => {
      const p = get(id);
      const [at, size] = direction === 'right' ? ['x', 'width'] : ['y', 'height'];
      const first = Math.round(p.rect[size] * ratio);
      const rect = { ...p.rect, [at]: p.rect[at] + first, [size]: p.rect[size] - first };
      p.rect = { ...p.rect, [size]: first };
      return { pane: { pane_id: h.pane(p.workspace_id, p.tab_id, cwd, rect) } };
    },
    'pane.process_info': ({ pane_id: id }) => ({ process_info: { shell_pid: 1, foreground_processes: [get(id).front || { pid: 1, name: 'zsh', argv: ['zsh'], cmdline: 'zsh' }] } }),
    'pane.send_text': ({ pane_id: id, text }) => { h.sent.push({ id, text }); const argv = text.split(' '); get(id).front = { pid: 2, name: argv[0], argv, cmdline: text }; return {}; },
    'pane.send_keys': () => ({}),
    'pane.report_agent': () => ({}),
  };
  const server = net.createServer((socket) => socket.once('data', (data) => {
    const { id, method, params } = JSON.parse(data);
    try { socket.end(`${JSON.stringify({ id, result: methods[method](params) })}\n`); } catch (error) { socket.end(`${JSON.stringify({ id, error: { code: 'bad', message: `${method}: ${error.message}` } })}\n`); }
  }));
  await new Promise((resolve) => server.listen(socketPath, resolve));
  h.close = () => server.close();
  h.get = get;
  return h;
}
