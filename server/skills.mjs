import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 스킬 출처. native는 그 폴더를 스스로 읽는 CLI 목록이다.
 * 이름이 겹치면 앞에 있는 출처가 이긴다.
 */
function sources(cwd, home) {
  return [
    { id: 'project', label: '프로젝트', dir: path.join(cwd, '.claude/skills'), native: ['claude'], on: true },
    { id: 'user', label: 'Claude 개인', dir: path.join(home, '.claude/skills'), native: ['claude'], on: true },
    { id: 'project-agents', label: '프로젝트 공용', dir: path.join(cwd, '.agents/skills'), native: ['codex', 'agy'], on: false },
    { id: 'agents', label: '공용', dir: path.join(home, '.agents/skills'), native: ['codex', 'agy'], on: false },
    { id: 'codex', label: 'Codex 개인', dir: path.join(home, '.codex/skills'), native: ['codex'], on: false },
    { id: 'agy-config', label: 'Antigravity 개인', dir: path.join(home, '.gemini/config/skills'), native: ['agy'], on: false },
    { id: 'agy', label: 'Antigravity CLI', dir: path.join(home, '.gemini/antigravity-cli/skills'), native: ['agy'], on: false },
  ];
}

export function listSkills(cwd, home = os.homedir()) {
  const found = new Map();
  for (const source of sources(cwd, home)) {
    for (const skill of readSkillDir(source.dir)) {
      if (found.has(skill.name)) continue;
      found.set(skill.name, { ...skill, key: skill.name, source: source.id, sourceLabel: source.label, native: source.native, defaultOn: source.on });
    }
  }
  for (const plugin of installedPlugins(home, cwd)) {
    for (const skill of readSkillDir(path.join(plugin.path, 'skills'))) {
      const key = `${plugin.name}:${skill.name}`;
      if (found.has(key)) continue;
      found.set(key, { ...skill, name: key, key, source: 'plugin', sourceLabel: `플러그인 ${plugin.name}`, native: ['claude'], plugin: true, defaultOn: true });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function readSkillDir(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const skills = [];
  for (const folder of names) {
    if (folder.startsWith('.')) continue;
    const skillDir = path.join(dir, folder);
    let text;
    try { text = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8').slice(0, 8000); } catch { continue; }
    skills.push({ name: folder, description: frontmatter(text, 'description'), path: skillDir });
  }
  return skills;
}

function frontmatter(text, key) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!head) return '';
  const lines = head.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at < 0) return '';
  let value = lines[at].slice(key.length + 1).trim();
  if (value === '' || /^[|>][+-]?$/.test(value)) {
    value = '';
    for (const line of lines.slice(at + 1)) {
      if (!/^\s+\S/.test(line)) break;
      value += `${line.trim()} `;
    }
  }
  return value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2').slice(0, 400);
}

function installedPlugins(home, cwd) {
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(home, '.claude/plugins/installed_plugins.json'), 'utf8')); } catch { return []; }
  const plugins = [];
  for (const [id, value] of Object.entries(data.plugins || {})) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!entry?.installPath) continue;
      if (entry.projectPath && entry.projectPath !== cwd) continue;
      plugins.push({ name: id.split('@')[0], path: entry.installPath });
      break;
    }
  }
  return plugins;
}

/** Claude Code에 원래 들어 있는 스킬. 파일이 없어 세션이 알려 준 이름으로만 안다. */
export const withBuiltin = (skills, names = []) => [...skills, ...names.filter((n) => !skills.some((s) => s.key === n)).map((name) => ({ name, key: name, description: '', path: null, source: 'builtin', sourceLabel: 'Claude Code 기본', native: ['claude'], defaultOn: true }))];

/** 부서의 선택을 팀원 한 명의 선택으로 좁힌다. 부서에서 끈 스킬은 팀원이 골라도 켜지지 않는다. */
export const choicesFor = (skills, choices = {}, only = null) => (only ? Object.fromEntries(skills.map((s) => [s.key, isOn(s, choices) && only.includes(s.key)])) : choices);

/** 세션 기록 한 줄에서 쓴 스킬의 이름을 찾는다. Claude는 이름으로 부르고 Codex와 agy는 SKILL.md를 읽는다. */
export function usedSkill(line) {
  if (line.kind !== 'used-skill') return null;
  return /([^/\s'"]+)\/SKILL\.md/.exec(line.text)?.[1] || /^Skill \/?(\S+)/.exec(line.text)?.[1]?.replace(/^company:/, '') || null;
}

/** 이 부서의 팀원이 스킬을 쓴 횟수. 스킬 이름 → 팀원 → 횟수. */
export function skillUse(dept) {
  const use = {};
  for (const work of dept.works) for (const p of work.prompts) for (const line of p.log) {
    const name = usedSkill(line);
    if (name) { use[name] ||= {}; use[name][p.to] = (use[name][p.to] || 0) + 1; }
  }
  return use;
}

export const isOn = (skill, choices = {}) => choices[skill.key] ?? skill.defaultOn;

/** 탭의 스킬 선택을 Claude Code 실행 인자로 바꾼다. 재시작 없이 다음 턴의 프로세스부터 바로 먹는다. */
export function claudeSkillSetup(skills, choices, pluginDir) {
  const overrides = {};
  const deny = [];
  const extra = [];
  for (const skill of skills) {
    const on = isOn(skill, choices);
    if (!skill.native.includes('claude')) { if (on) extra.push(skill); }
    else if (!on && skill.plugin) deny.push(`Skill(${skill.name})`);
    else if (!on) overrides[skill.name] = 'off';
  }
  fs.rmSync(pluginDir, { recursive: true, force: true });
  if (extra.length) {
    fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'company', version: '1.0.0', description: '이 부서에 추가로 켠 스킬' }));
    for (const skill of extra) fs.cpSync(skill.path, path.join(pluginDir, 'skills', path.basename(skill.path)), { recursive: true, dereference: true });
  }
  return { overrides, deny, pluginDir: extra.length ? pluginDir : null };
}

/** Codex와 agy는 자기 폴더의 스킬만 읽는다. blocked는 막을 것, extra는 경로를 알려 줄 것이다. */
export function pathSkillSetup(engine, skills, choices) {
  const own = (s) => s.native.includes(engine);
  return {
    blocked: skills.filter((s) => own(s) && !isOn(s, choices)),
    extra: skills.filter((s) => s.path && !own(s) && isOn(s, choices)),
  };
}
