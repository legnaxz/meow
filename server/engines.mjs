import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { claudeSkillSetup, codexSkillSetup } from './skills.mjs';

const WEB_TOOLS = ['WebSearch', 'WebFetch'];

export class Engines {
  constructor({ PATH, stateDir }) {
    this.stateDir = stateDir;
    this.env = cleanEnv({ ...process.env, PATH });
    this.found = {};
  }

  async detect() {
    for (const name of ['claude', 'codex']) {
      const bin = which(name, this.env.PATH);
      if (!bin) { this.found[name] = { ok: false }; continue; }
      const version = await capture(bin, ['--version'], this.env);
      const help = name === 'claude' ? await capture(bin, ['--help'], this.env) : '';
      this.found[name] = { ok: Boolean(version), bin, version: version.trim().split('\n').pop(), help };
    }
    return this.list();
  }

  list() {
    return Object.entries(this.found).map(([id, e]) => ({ id, ok: e.ok, version: e.version || null }));
  }

  /** 턴 하나를 실행한다. onEvent는 session, activity, file 이벤트를 받는다. */
  run({ dept, role, cwd, text, skills, buildSystem, onEvent }) {
    const engine = this.found[role.engine];
    if (!engine?.ok) {
      return { stop() {}, done: Promise.resolve({ ok: false, error: `${role.engine} CLI를 찾지 못했습니다. 설치하고 로그인한 뒤 서버를 다시 시작해 주세요.` }) };
    }
    const plan = role.engine === 'codex'
      ? codexPlan({ dept, role, cwd, text, skills, buildSystem })
      : claudePlan({ dept, role, text, skills, buildSystem, help: engine.help, pluginDir: path.join(this.stateDir, 'plugins', dept.id, role.id) });
    return launch(engine.bin, plan, cwd, this.env, onEvent);
  }
}

export function claudePlan({ dept, role, text, skills, buildSystem, help, pluginDir }) {
  const setup = claudeSkillSetup(skills, dept.harness.skills, pluginDir);
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  // 새 세션 번호는 직접 정한다. 환경에 다른 세션 정보가 남아 있어도 팀원끼리 섞이지 않는다.
  args.push(...(role.sessionId ? ['--resume', role.sessionId] : ['--session-id', crypto.randomUUID()]));
  if (role.model) args.push('--model', role.model);
  args.push('--append-system-prompt', buildSystem([]));
  // 이 옵션이 없으면 이어 가는 세션은 처음 기록한 시스템 프롬프트를 계속 써서, 바뀐 하네스가 무시된다.
  if (help.includes('--system-prompt-snapshot')) args.push('--system-prompt-snapshot', 'off');
  if (help.includes('--permission-prompts')) args.push('--permission-prompts', 'none');
  args.push('--settings', JSON.stringify({ skillOverrides: setup.overrides, permissions: { deny: setup.deny } }));
  if (setup.pluginDir) args.push('--plugin-dir', setup.pluginDir);
  if (role.perm === 'read') {
    args.push('--tools', ['Read', 'Grep', 'Glob', 'Skill', ...WEB_TOOLS].join(','), '--allowedTools', ['Skill', ...WEB_TOOLS].join(','));
  } else {
    const allowed = ['Skill', ...WEB_TOOLS, ...(role.perm === 'exec' ? ['Bash'] : [])];
    args.push('--permission-mode', 'acceptEdits', '--allowedTools', allowed.join(','));
    if (role.perm === 'edit') args.push('--disallowedTools', 'Bash');
  }
  return { args, input: text, parse: parseClaude };
}

export function codexPlan({ dept, role, cwd, text, skills, buildSystem }) {
  const setup = codexSkillSetup(skills, dept.harness.skills);
  const sandbox = role.perm === 'read' ? 'read-only' : 'workspace-write';
  const args = ['exec'];
  if (role.sessionId) args.push('resume');
  args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"');
  if (role.perm === 'exec') args.push('-c', 'sandbox_workspace_write.network_access=true');
  if (setup.disabled.length) args.push('-c', `skills.config=[${setup.disabled.map((p) => `{path=${JSON.stringify(p)},enabled=false}`).join(',')}]`);
  if (role.model) args.push('-m', role.model);
  if (role.sessionId) args.push(role.sessionId); else args.push('-C', cwd);
  args.push('-');
  return { args, input: `<부서_하네스>\n${buildSystem(setup.extra)}\n</부서_하네스>\n\n${text}`, parse: parseCodex };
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
    child.stdin.end(plan.input);
    child.on('error', (error) => resolve({ ok: false, error: error.message }));
    child.on('close', (code) => {
      line(buffer);
      if (stopped) return resolve({ ok: false, stopped: true });
      const text = state.result ?? state.text;
      if (state.error || code !== 0) return resolve({ ok: false, text, error: state.error || stderr.trim() || `CLI가 코드 ${code}로 끝났습니다.` });
      resolve({ ok: true, text });
    });
  });
  const kill = (signal) => { try { process.kill(-child.pid, signal); } catch {} };
  return {
    done,
    stop() {
      if (stopped || child.exitCode !== null) return;
      stopped = true;
      kill('SIGTERM');
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) kill('SIGKILL'); }, 5000).unref();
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
        const detail = i.command || i.file_path || i.notebook_path || i.pattern || i.skill || i.url || i.query || i.description || '';
        onEvent({ type: 'activity', kind: block.name === 'Skill' ? 'used-skill' : 'tool', text: `${block.name} ${detail}`.trim() });
        if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(block.name)) onEvent({ type: 'file', path: i.file_path || i.notebook_path });
      }
    }
  }
  if (event.type === 'result') {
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
    if (item.type === 'command_execution' && !ended) onEvent({ type: 'activity', kind: 'tool', text: `명령 ${item.command}` });
    if (item.type === 'web_search' && ended) onEvent({ type: 'activity', kind: 'tool', text: `검색 ${item.query || ''}` });
    if (item.type === 'file_change' && ended) {
      for (const change of item.changes || []) {
        onEvent({ type: 'activity', kind: 'tool', text: `파일 ${change.path}` });
        onEvent({ type: 'file', path: change.path });
      }
    }
  }
  if (event.type === 'turn.completed') state.error = null;
  if (event.type === 'turn.failed') state.error = event.error?.message || '턴이 실패했습니다.';
  if (event.type === 'error') state.error = event.message;
}

/** 다른 Claude 세션이나 herdr 창 안에서 서버를 켰을 때 그 정체성이 팀원 세션에 새지 않게 한다. */
function cleanEnv(env) {
  const drop = /^(CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|CHILD|EXECPATH)|CODEX_THREAD|HERDR_|MEOW_)/;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !drop.test(key)));
}

function which(name, PATH) {
  for (const dir of PATH.split(':')) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return null;
}

function capture(bin, args, env) {
  return new Promise((resolve) => execFile(bin, args, { env, timeout: 15000 }, (error, stdout) => resolve(error ? '' : stdout)));
}
