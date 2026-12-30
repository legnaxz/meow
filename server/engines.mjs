import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { secretFiles } from './config.mjs';
import { readJson, writeJson } from './store.mjs';
import { choicesFor, claudeSkillSetup, pathSkillSetup } from './skills.mjs';
import { BROWSER, READ_TOOL, browserServer, canBrowse, parseProfiles } from './aside.mjs';

const DATA = 'meow_data';
const DATA_TOOLS = `mcp__${DATA}`;

const WEB_TOOLS = ['WebSearch', 'WebFetch'];

export class Engines {
  constructor({ PATH, stateDir }) {
    this.stateDir = stateDir;
    this.builtin = readJson(path.join(stateDir, 'claude-skills.json'), []);
    this.env = cleanEnv({ ...process.env, PATH });
    this.found = {};
    this.models = {};
    this.aside = { bin: null, profiles: [] };
  }

  async detect() {
    this.stamp = this.files();
    this.aside.bin = which('aside', this.env.PATH);
    await Promise.all(Object.entries(ENGINES).map(async ([id, spec]) => {
      const bin = which(id, this.env.PATH);
      if (!bin) { this.found[id] = { ok: false }; return; }
      const [version, help] = await Promise.all([capture(bin, ['--version'], this.env), id === 'codex' ? '' : capture(bin, ['--help'], this.env, true)]);
      const problem = spec.check?.(help);
      this.found[id] = { ok: Boolean(version) && !problem, bin, version: version.trim().split('\n').pop(), help, problem };
    }));
    return this.list();
  }

  /** 설치된 CLI 파일의 위치와 바뀐 시각. CLI를 실행하지 않고도 새로 깔렸는지 안다. */
  files() {
    return [...Object.keys(ENGINES), 'aside'].map((name) => { const bin = which(name, this.env.PATH); return bin ? `${bin} ${fs.statSync(bin).mtimeMs}` : ''; }).join('\n');
  }

  /** 달라진 것이 있을 때만 다시 찾는다. 로그인해야 나오는 목록은 비어 있는 동안에만 다시 묻는다. */
  async refresh() {
    if (this.scan || Date.now() - (this.scanned || 0) < 5000) return false;
    const look = async () => {
      const before = JSON.stringify([this.list(), this.aside]);
      const fresh = this.files() !== this.stamp;
      if (fresh) await this.detect();
      if (fresh || this.aside.bin || this.list().some((e) => e.ok && !e.models.length)) await this.loadModels();
      return JSON.stringify([this.list(), this.aside]) !== before;
    };
    this.scan = look();
    try { return await this.scan; } finally { this.scan = null; this.scanned = Date.now(); }
  }

  /** 모델 목록은 로그인과 네트워크에 따라 느릴 수 있어 따로 읽는다. 실패하면 직접 입력만 남는다. */
  async loadModels() {
    const { bin } = this.aside;
    const profiles = bin ? capture(bin, ['host', 'profiles', '--json'], this.env).then(parseProfiles) : [];
    await Promise.all(Object.entries(ENGINES).map(async ([id, spec]) => {
      const engine = this.found[id];
      if (engine?.ok) this.models[id] = await spec.models((args) => capture(engine.bin, args, this.env)).catch(() => []);
    }));
    this.aside.profiles = await profiles;
    return this.list();
  }

  list() {
    return Object.entries(ENGINES).map(([id, spec]) => {
      const e = this.found[id] || {};
      return { id, label: spec.label, ok: Boolean(e.ok), version: e.version || null, problem: e.problem || null, efforts: spec.efforts, speeds: spec.speeds, speedNote: spec.speedNote, models: this.models[id] || [] };
    });
  }

  /** 세션이 알려 준 스킬 중 파일로 찾지 못한 것은 Claude Code에 원래 든 것이다. 끄면 알려 주지 않으므로 한 번 본 이름은 남긴다. */
  learn(names, known) {
    const fresh = names.filter((n) => typeof n === 'string' && !n.includes(':') && !known.includes(n) && !this.builtin.includes(n));
    if (!fresh.length) return;
    this.builtin.push(...fresh);
    writeJson(path.join(this.stateDir, 'claude-skills.json'), this.builtin);
  }

  /** 턴 하나를 실행한다. onEvent는 session, activity, file, usage 이벤트를 받는다. */
  run({ dept, work, role, cwd, text, skills, buildSystem, dataServer, sources, onEvent }) {
    const engine = this.found[role.engine];
    if (!engine?.ok) {
      const label = ENGINES[role.engine]?.label || role.engine;
      return { stop() {}, done: Promise.resolve({ ok: false, error: engine?.problem || `${label} CLI를 찾지 못했습니다. 설치하고 로그인한 뒤 이 화면으로 돌아와 다시 시켜 주세요.` }) };
    }
    const plan = ENGINES[role.engine].plan({ dept, role, cwd, text, skills, buildSystem, dataServer, sources, secrets: secretFiles(this.stateDir), help: engine.help, asideBin: this.aside.bin, pluginDir: path.join(this.stateDir, 'plugins', dept.id, `${work.id}-${role.id}`) });
    return launch(engine.bin, plan, cwd, this.env, onEvent);
  }
}

export function claudePlan({ dept, role, text, skills, buildSystem, help, pluginDir, asideBin, dataServer, secrets = [] }) {
  const setup = claudeSkillSetup(skills, choicesFor(skills, dept.harness.skills, role.skills), pluginDir);
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  // 새 세션 번호는 직접 정한다. 환경에 다른 세션 정보가 남아 있어도 팀원끼리 섞이지 않는다.
  args.push(...(role.sessionId ? ['--resume', role.sessionId] : ['--session-id', crypto.randomUUID()]));
  if (role.model) args.push('--model', role.model);
  args.push('--append-system-prompt', buildSystem({}));
  // 이 옵션이 없으면 이어 가는 세션은 처음 기록한 시스템 프롬프트를 계속 써서, 바뀐 하네스가 무시된다.
  if (help.includes('--system-prompt-snapshot')) args.push('--system-prompt-snapshot', 'off');
  if (help.includes('--permission-prompts')) args.push('--permission-prompts', 'none');
  if (role.effort) args.push('--effort', role.effort);
  const speed = role.speed ? { fastMode: role.speed === 'fast' } : {};
  args.push('--settings', JSON.stringify({ ...speed, skillOverrides: setup.overrides, permissions: { deny: [...setup.deny, ...secrets.map((f) => `Read(/${f})`)] } }));
  if (setup.pluginDir) args.push('--plugin-dir', setup.pluginDir);
  const own = ['Skill', ...WEB_TOOLS];
  const servers = {};
  if (canBrowse(role)) { own.push(READ_TOOL); servers[BROWSER] = browserServer(role, asideBin); }
  if (dataServer) { own.push(DATA_TOOLS); servers[DATA] = dataServer; }
  if (Object.keys(servers).length) args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
  if (role.perm === 'read') {
    args.push('--tools', ['Read', 'Grep', 'Glob', 'Skill', ...WEB_TOOLS].join(','), '--allowedTools', own.join(','));
  } else {
    const allowed = [...own, ...(role.perm === 'exec' ? ['Bash'] : [])];
    args.push('--permission-mode', 'acceptEdits', '--allowedTools', allowed.join(','));
    if (role.perm === 'edit') args.push('--disallowedTools', 'Bash');
  }
  return { args, input: text, parse: parseClaude };
}

export function codexPlan({ dept, role, cwd, text, skills, buildSystem, asideBin, dataServer }) {
  const setup = pathSkillSetup('codex', skills, choicesFor(skills, dept.harness.skills, role.skills));
  const sandbox = role.perm === 'read' ? 'read-only' : 'workspace-write';
  const args = ['exec'];
  if (role.sessionId) args.push('resume');
  args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"');
  if (role.perm === 'exec') args.push('-c', 'sandbox_workspace_write.network_access=true');
  if (role.kind === 'researcher') args.push('-c', 'web_search="live"');
  for (const [name, server] of [[BROWSER, canBrowse(role) && browserServer(role, asideBin)], [DATA, dataServer]]) {
    if (server) args.push('-c', `mcp_servers.${name}={command=${JSON.stringify(server.command)},args=${JSON.stringify(server.args)},tool_timeout_sec=150,default_tools_approval_mode="approve"}`);
  }
  if (setup.blocked.length) args.push('-c', `skills.config=[${setup.blocked.map((s) => `{path=${JSON.stringify(path.join(s.path, 'SKILL.md'))},enabled=false}`).join(',')}]`);
  if (role.model) args.push('-m', role.model);
  if (role.effort) args.push('-c', `model_reasoning_effort="${role.effort}"`);
  if (role.speed) args.push('-c', `service_tier="${role.speed === 'fast' ? 'fast' : 'default'}"`);
  if (role.sessionId) args.push(role.sessionId); else args.push('-C', cwd);
  args.push('-');
  return { args, input: withHarness(buildSystem({ extraSkills: setup.extra }), text), parse: parseCodex };
}

/** agy: 지시는 표준 입력의 stream-json으로 보낸다. 명령줄 길이 제한이 없고 프로세스 목록에도 남지 않는다. */
export function agyPlan({ dept, role, cwd, text, skills, buildSystem, sources = [], secrets = [], home = os.homedir() }) {
  const setup = pathSkillSetup('agy', skills, choicesFor(skills, dept.harness.skills, role.skills));
  // --settings의 permissions는 사용자가 저장한 전역 규칙을 통째로 대신하므로, 막아 둔 규칙은 옮겨 담는다.
  const saved = readAgyPermissions(home);
  const permissions = { allow: [], ask: saved.ask, deny: [...saved.deny, ...setup.blocked.map((s) => `read_file(${s.path})`), ...secrets.map((f) => `read_file(${f.replace(/\/\*\*$/, '')})`)] };
  const settings = { artifactReviewPolicy: 'always-proceed', toolPermission: role.perm === 'exec' ? 'always-proceed' : 'request-review', permissions };
  if (role.perm === 'read') settings.agentMode = '';
  if (role.perm === 'edit') permissions.deny.push('command(*)');
  if (role.kind === 'researcher') permissions.allow.push('read_url(*)');
  for (const s of sources) if (s.type === 'local') permissions.allow.push(`read_file(${s.path})`);
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--add-dir', cwd];
  if (role.perm !== 'read') args.push('--mode', 'accept-edits');
  if (role.sessionId) args.push('--conversation', role.sessionId);
  if (role.model) args.push('--model', role.model);
  if (role.effort) args.push('--effort', role.effort);
  args.push('--settings', JSON.stringify(settings));
  const content = withHarness(buildSystem({ extraSkills: setup.extra, blockedSkills: setup.blocked }), text);
  return { args, input: `${JSON.stringify({ event: 'user', message: { content } })}\n`, parse: parseAgy, holdInput: true };
}

const withHarness = (system, text) => `<부서_하네스>\n${system}\n</부서_하네스>\n\n${text}`;

function readAgyPermissions(home) {
  try {
    const { permissions = {} } = JSON.parse(fs.readFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), 'utf8'));
    return { ask: permissions.ask || [], deny: permissions.deny || [] };
  } catch { return { ask: [], deny: [] }; }
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** CLI마다 고를 수 있는 것. 비워 두면 아무 옵션도 넘기지 않아 그 CLI의 기본값을 쓴다. */
const ENGINES = {
  claude: {
    label: 'Claude Code', plan: claudePlan, efforts: LEVELS, speeds: ['standard', 'fast'],
    speedNote: '빠르게는 요금제와 별도로 사용량 크레딧이 듭니다. 기본 모델에서 켜면 Opus 5.5로 실행될 수 있습니다.',
    // Claude Code에는 모델 목록 명령이 없어 공식 별칭을 쓴다. 별칭은 늘 최신 모델을 가리킨다.
    models: async () => [
      { id: 'opus', label: 'Opus (최신)', efforts: LEVELS, fast: false },
      { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: LEVELS, fast: true },
      { id: 'sonnet', label: 'Sonnet (최신)', efforts: LEVELS, fast: false },
      { id: 'haiku', label: 'Haiku (최신)', efforts: LEVELS, fast: false },
      { id: 'fable', label: 'Fable (최신)', efforts: LEVELS, fast: true },
    ],
  },
  codex: {
    label: 'Codex', plan: codexPlan, efforts: [...LEVELS, 'ultra'], speeds: ['standard', 'fast'],
    speedNote: '빠르게는 사용량을 더 많이 씁니다.',
    models: async (run) => parseCodexModels(await run(['debug', 'models'])),
  },
  agy: {
    label: 'Antigravity', plan: agyPlan, efforts: LEVELS, speeds: [],
    speedNote: 'agy에는 속도 옵션이 없습니다. Flash나 Helium처럼 빠른 모델을 고르세요.',
    check: (help) => (help && !(help.includes('--settings') && help.includes('--input-format')) ? 'agy가 오래된 버전입니다. agy update를 실행한 뒤 이 화면으로 돌아와 주세요.' : null),
    models: async (run) => parseAgyModels(await run(['models'])),
  },
};
export const ENGINE_IDS = Object.keys(ENGINES);

export function parseCodexModels(text) {
  const start = text.indexOf('{');
  if (start < 0) return [];
  return (JSON.parse(text.slice(start)).models || []).filter((m) => m.visibility === 'list').map((m) => ({
    id: m.slug, label: m.display_name || m.slug,
    // persistent는 하루 종일 도는 방식이라 턴 단위로 일하는 부서에는 맞지 않는다.
    efforts: (m.supported_reasoning_levels || []).map((l) => l.effort).filter((e) => e !== 'persistent'),
    fast: (m.service_tiers || []).some((t) => t.id === 'priority') || (m.additional_speed_tiers || []).includes('fast'),
  }));
}

/** "gemini-4-neon-high   Gemini Neon (High)" 줄들을 모델 하나와 effort 목록으로 묶는다. */
export function parseAgyModels(text) {
  const models = new Map();
  for (const line of text.split('\n')) {
    const row = /^\s*(?:[*>]\s*)?([a-z0-9][\w.:/-]*-[\w.:/-]*)(?:\s{2,}|\t)(\S.*)$/i.exec(line);
    if (!row) continue;
    const [, slug, label] = row;
    const level = /^(.*)-(low|medium|high|xhigh|max)$/.exec(slug);
    const id = level ? level[1] : slug;
    const model = models.get(id) || { id, label: label.replace(/\s*\((?:x?high|low|medium|max)\)\s*$/i, '').trim(), efforts: [], fast: false };
    if (level) model.efforts.push(level[2]);
    models.set(id, model);
  }
  return [...models.values()].map((m) => ({ ...m, efforts: LEVELS.filter((l) => m.efforts.includes(l)) }));
}

function launch(bin, plan, cwd, env, onEvent) {
  const child = spawn(bin, plan.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let stopped = false;
  const done = new Promise((resolve) => {
    const state = { text: '', result: null, error: null };
    let buffer = '';
    let stderr = '';
    const line = (raw) => {
      if (!raw.trim()) return;
      let event;
      try { event = JSON.parse(raw); } catch { return; }
      plan.parse(event, state, onEvent);
      if (plan.holdInput && state.ended && !closing) {
        child.stdin.end();
        closing = setTimeout(() => kill('SIGTERM'), 15000);
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(line);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    // holdInput: 턴이 끝나기 전에 입력을 닫으면 중단으로 볼 수 있어, 결과를 받은 뒤 닫는다.
    if (plan.holdInput) child.stdin.write(plan.input); else child.stdin.end(plan.input);
    let closing;
    child.on('error', (error) => resolve({ ok: false, error: error.message }));
    child.on('close', (code) => {
      line(buffer);
      clearTimeout(closing);
      if (stopped) return resolve({ ok: false, stopped: true });
      const text = state.result ?? state.text;
      if (state.error || (code !== 0 && !state.ended)) return resolve({ ok: false, text, error: state.error || stderr.trim() || `CLI가 코드 ${code}로 끝났습니다.` });
      resolve({ ok: true, text });
    });
  });
  const kill = (signal) => { try { process.kill(-child.pid, signal); return true; } catch { return false; } };
  let ended = false;
  let deadline = Infinity;
  done.then(() => { ended = true; });
  return {
    done,
    /** 끝내 달라고 하고, grace가 지나도 남은 것은 강제로 끝낸다. CLI가 띄운 프로세스까지 함께 다룬다. */
    stop(grace = 5000) {
      if (ended || !child.pid) return;
      deadline = Math.min(deadline, Date.now() + grace); // 서버를 끌 때는 앞서 준 시간을 줄일 수 있다
      if (stopped) return;
      stopped = true;
      kill('SIGTERM');
      const watch = setInterval(() => {
        if (kill(0)) { if (Date.now() >= deadline) kill('SIGKILL'); return; }
        clearInterval(watch);
        // 묶음을 벗어난 프로세스가 출력을 붙잡고 있어도 턴은 끝낸다.
        child.stdout.destroy();
        child.stderr.destroy();
      }, 50);
    },
  };
}

export function parseClaude(event, state, onEvent) {
  if (event.session_id && event.type === 'system' && event.subtype === 'init') {
    onEvent({ type: 'session', id: event.session_id, model: event.model, skills: event.skills });
  }
  if (event.type === 'assistant' && !event.parent_tool_use_id) {
    for (const block of event.message?.content || []) {
      if (block.type === 'text' && block.text.trim()) {
        state.text = block.text;
        onEvent({ type: 'activity', kind: 'text', text: block.text });
      }
      if (block.type === 'tool_use') {
        const i = block.input || {};
        const detail = i.command || i.file_path || i.notebook_path || i.pattern || i.skill || i.url || i.query || i.path || i.description || '';
        onEvent({ type: 'activity', kind: block.name === 'Skill' ? 'used-skill' : 'tool', text: `${block.name === READ_TOOL ? '브라우저' : block.name.startsWith(DATA_TOOLS) ? '자료' : block.name} ${detail}`.trim() });
        if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(block.name)) onEvent({ type: 'file', path: i.file_path || i.notebook_path });
      }
    }
  }
  if (event.type === 'result') {
    const u = event.usage; // 이어 가는 세션에서도 usage는 이번 턴의 값이다. total_cost_usd는 세션 전체의 누적이라 쓰지 않는다.
    if (u) onEvent({ type: 'usage', input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens, output: u.output_tokens });
    if (event.is_error) state.error = event.result || (event.errors || []).join('\n') || event.subtype;
    else state.result = event.result;
  }
}

export function parseCodex(event, state, onEvent) {
  if (event.type === 'thread.started') onEvent({ type: 'session', id: event.thread_id });
  if (event.type === 'item.completed' || event.type === 'item.started') {
    const item = event.item || {};
    const ended = event.type === 'item.completed';
    if (item.type === 'agent_message' && ended) {
      state.text = item.text;
      onEvent({ type: 'activity', kind: 'text', text: item.text });
    }
    if (item.type === 'command_execution' && !ended) onEvent({ type: 'activity', kind: /\/SKILL\.md/.test(item.command) ? 'used-skill' : 'tool', text: `명령 ${item.command}` });
    if (item.type === 'mcp_tool_call' && !ended) onEvent({ type: 'activity', kind: 'tool', text: `${item.server === BROWSER ? '브라우저' : item.server === DATA ? '자료' : item.tool} ${item.arguments?.url || item.arguments?.path || item.arguments?.query || ''}`.trim() });
    if (item.type === 'web_search' && ended) onEvent({ type: 'activity', kind: 'tool', text: `검색 ${item.query || ''}` });
    if (item.type === 'file_change' && ended) {
      for (const change of item.changes || []) {
        onEvent({ type: 'activity', kind: 'tool', text: `파일 ${change.path}` });
        onEvent({ type: 'file', path: change.path });
      }
    }
  }
  if (event.type === 'turn.completed') {
    state.error = null;
    const u = event.usage; // input_tokens에는 캐시에서 읽은 것도 들어 있다
    if (u) onEvent({ type: 'usage', input: Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0)), cached: u.cached_input_tokens, output: u.output_tokens });
  }
  if (event.type === 'turn.failed') state.error = event.error?.message || '턴이 실패했습니다.';
  if (event.type === 'error') state.error = event.message;
}

export function parseAgy(event, state, onEvent) {
  if (event.event === 'init') onEvent({ type: 'session', id: event.conversation_id });
  if (event.event === 'step_update') {
    const step = event.step_update || {};
    if (step.step_type === 'agent_response') {
      if (step.step_index !== state.step) { state.step = step.step_index; state.text = ''; }
      state.text += step.text_delta || '';
      if (step.state === 'DONE' && state.text.trim()) onEvent({ type: 'activity', kind: 'text', text: state.text });
    }
    if (step.step_type === 'tool' && step.step_index !== state.tool) {
      state.tool = step.step_index;
      const name = step.tool_name || step.tool_info?.name || '도구';
      const p = step.tool_info?.parameters || {};
      const file = p.TargetFile || p.Path || p.AbsolutePath || p.path || p.file_path;
      const detail = p.CommandLine || p.command || file || p.Query || p.query || p.Url || '';
      onEvent({ type: 'activity', kind: /\/SKILL\.md$/.test(file || '') ? 'used-skill' : 'tool', text: `${name} ${detail}`.trim() });
      if (file && /write|replace|edit|create/.test(name)) onEvent({ type: 'file', path: file });
    }
  }
  if (event.event === 'result') {
    const r = event.result || {};
    state.ended = true;
    if (r.status !== 'SUCCESS' || r.finished_reason) state.error = r.error?.message || r.error || r.finished_reason || r.status || '알 수 없는 오류';
    else state.result = r.response || state.text;
    if (r.denied_actions?.length && state.result !== null) {
      state.result += `\n\n권한이 없어 하지 못한 동작: ${r.denied_actions.map((d) => (typeof d === 'string' ? d : JSON.stringify(d))).join(', ').slice(0, 1000)}`;
    }
  }
}

/** 다른 Claude 세션이나 herdr 창 안에서 서버를 켰을 때 그 정체성이 팀원 세션에 새지 않게 한다. */
function cleanEnv(env) {
  const drop = /^(CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|CHILD|EXECPATH)|CODEX_THREAD|HERDR_|MEOW_)/;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !drop.test(key)));
}

export function which(name, PATH) {
  for (const dir of PATH.split(':')) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return null;
}

function capture(bin, args, env, all = false) {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { env, timeout: 20000, maxBuffer: 20_000_000 }, (error, stdout, stderr) => resolve(all ? stdout + stderr : error ? '' : stdout));
    child.stdin?.end();
  });
}
