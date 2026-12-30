import fs from 'node:fs';
import path from 'node:path';
import { newId } from './store.mjs';
import { deptStatus, leadOf, newWork, sessionOf, statusOf, takeSession, titleOf } from './works.mjs';
import { guessQuestions, parseMaster, parseSolo, rulesText, systemPrompt } from './harness.mjs';
import { listSkills } from './skills.mjs';

const MAX_LOG = 300;
const LIVE = new Set(['queued', 'running']);

/**
 * 부서에는 작업이 여러 개 있고, 작업 하나는 프롬프트(연결선)들의 목록이다.
 *  order   사장 → PL/PM      task   PL/PM → 팀원 (result가 보고)
 *  review  팀 → PL/PM        harness 사장 → 전원
 * PL/PM이 올린 완료 기준, 단계, 위험은 work.project에 남는다.
 * 상태가 바뀔 때마다 pump()가 다음에 할 일을 정한다.
 */
export class Orchestrator {
  constructor({ store, engines, emit, skillsFor = listSkills, dataFor = () => null, parallel = 6 }) {
    this.store = store;
    this.engines = engines;
    this.emit = emit;
    this.skillsFor = skillsFor;
    this.dataFor = dataFor;
    this.parallel = parallel; // meow 전체에서 함께 일하는 팀원 수. 작업이 여러 개여도 넘지 않는다.
    this.running = new Map(); // 부서, 작업, 팀원 → { handle, why, lead }
    this.frozen = new Set(); // 보관하는 중이라 새 일을 시작하지 않는 부서
    for (const dept of store.depts.values()) this.recover(dept);
  }

  /** 서버가 꺼질 때 돌던 일감은 대기로 돌리고, 사장이 계속을 누를 때까지 멈춰 둔다. */
  recover(dept) {
    for (const work of dept.works) {
      let cut = false;
      for (const p of work.prompts) if (p.status === 'running') { p.status = 'queued'; p.cut = true; cut = true; }
      if (cut || work.prompts.some((p) => p.status === 'queued')) { work.paused = true; work.pauseReason = '서버가 다시 시작되어 멈춰 있습니다.'; }
    }
    this.touch(dept);
  }

  createDept(input) {
    const now = Date.now();
    const dept = {
      id: newId('dept'), createdAt: now, history: [], herdrTabId: null, ...input,
      harness: { version: 1, at: now, rules: [], skills: {}, ...input.harness },
    };
    // 바로 시킨 일을 담는 부서는 첫 일을 받으면서 작업이 생긴다.
    dept.works = dept.office ? [] : [newWork({ title: titleOf(dept.goal), sessions: Object.fromEntries(dept.roles.map((r) => [r.id, takeSession(r)])) })];
    this.snapshotHarness(dept, '처음 세팅');
    this.store.depts.set(dept.id, dept);
    this.touch(dept);
    return dept;
  }

  touch(dept) {
    dept.status = deptStatus(dept);
    this.store.saveDept(dept);
    this.emit(dept);
  }

  add(work, fields) {
    const prompt = { id: newId('p'), at: Date.now(), status: 'queued', log: [], files: [], after: [], ...fields };
    work.prompts.push(prompt);
    return prompt;
  }

  // ── 사장이 하는 일 ─────────────────────────────

  /** 새 부탁을 새 작업으로 받는다. 다른 작업의 대화와 섞이지 않는다. */
  startWork(dept, text, solo = null) {
    const work = newWork({ title: titleOf(text), solo });
    dept.works.push(work);
    this.command(dept, work, text);
    return work;
  }

  /** 진행 방식을 바꾼다. 새로 맡는 쪽은 새 대화로 시작하고, 지금까지의 진행을 요약해 받는다. */
  setMode(dept, work, solo) {
    if (statusOf(work) === 'running' || this.isRunning(dept, work)) throw new Error('진행 중인 작업입니다. 멈춘 뒤에 바꿔 주세요.');
    if (work.prompts.some((p) => LIVE.has(p.status))) throw new Error('아직 끝나지 않은 일이 있습니다. 끝나거나 취소한 뒤에 바꿔 주세요.');
    work.solo = solo;
    sessionOf(work, leadOf(dept, work).id).sessionId = null;
    this.touch(dept);
  }

  removeWork(dept, work) {
    if (dept.works.length < 2) throw new Error('작업이 하나뿐인 부서에서는 지울 수 없습니다.');
    if (statusOf(work) === 'running' || this.isRunning(dept, work)) throw new Error('진행 중인 작업입니다. 멈춘 뒤에 지워 주세요.');
    dept.works = dept.works.filter((w) => w !== work);
    this.touch(dept);
  }

  command(dept, work, text) {
    const prompt = this.add(work, { kind: 'order', from: 'boss', to: leadOf(dept, work).id, title: titleOf(text), text });
    work.ask = null;
    this.resume(dept, work);
    return prompt;
  }

  /** 사장이 PL/PM을 거치지 않고 팀원에게 바로 시킨다. 결과는 PL/PM의 다음 턴에 함께 알린다. */
  direct(dept, work, role, text) {
    work.directSeq = (work.directSeq || 0) + 1;
    const task = this.add(work, { kind: 'task', direct: true, no: `D${work.directSeq}`, from: 'boss', to: role.id, title: titleOf(text), text });
    this.resume(dept, work);
    return task;
  }

  /** apply: next 다음 턴부터 / now 지금 끊고 이어서 / restart 새 세션으로 다시 */
  setHarness(dept, change, apply = 'next') {
    const before = dept.harness;
    dept.harness = { ...before, ...pick(change, ['rules', 'skills']), version: before.version + 1, at: Date.now() };
    if (change.goal && change.goal !== dept.goal) {
      dept.goal = change.goal;
      for (const work of dept.works) if (work.project) work.project.stale = true; // 계획은 다음 턴에 PL/PM이 새 목표에 맞춘다
    }
    const note = change.note || '하네스 변경';
    this.snapshotHarness(dept, note);
if (apply === 'restart') for (const work of dept.works) for (const session of Object.values(work.sessions)) session.sessionId = null;
    if (apply !== 'next') for (const work of dept.works) this.interrupt(dept, work, 'requeue');
    this.touch(dept);
    for (const work of dept.works) this.pump(dept, work);
  }

  rollback(dept, version, apply) {
    const old = dept.history.find((h) => h.version === version);
    if (!old) throw new Error('그 버전을 찾지 못했습니다.');
    this.setHarness(dept, { rules: old.rules, skills: old.skills, goal: old.goal, note: `v${version}으로 되돌림` }, apply);
  }

  snapshotHarness(dept, note) {
    const { version, at, rules, skills } = dept.harness;
    dept.history.push(structuredClone({ version, at, rules, skills, goal: dept.goal, note }));
    if (dept.history.length > 50) dept.history.shift();
  }

  pause(dept, work, reason = '사장이 멈췄습니다.') {
    work.paused = true;
    work.pauseReason = reason;
    this.interrupt(dept, work, 'requeue');
    this.touch(dept);
  }

  resume(dept, work) {
    work.paused = false;
    work.pauseReason = '';
    work.round = 0;
    work.at = Date.now();
    this.pump(dept, work);
  }

  /** 세션을 버리고 새로 시작한다. 하던 일이 있으면 새 세션에서 처음부터 다시 한다. */
  restartRole(dept, work, role) {
    sessionOf(work, role.id).sessionId = null;
    const run = this.running.get(keyOf(dept, work, role.id));
    if (run) { run.why = 'requeue'; run.handle.stop(); }
    this.touch(dept);
  }

  cancel(dept, work, prompt) {
    if (!LIVE.has(prompt.status) || prompt.kind !== 'task') return;
    const run = this.running.get(keyOf(dept, work, prompt.to));
    if (run && prompt.status === 'running') { run.why = 'cancel'; run.handle.stop(); return; }
    prompt.status = 'cancelled';
    prompt.endedAt = Date.now();
    this.touch(dept);
    this.pump(dept, work);
  }

  interrupt(dept, work, why) {
    for (const role of dept.roles) {
      const run = this.running.get(keyOf(dept, work, role.id));
      if (run) { run.why = why; run.handle.stop(); }
    }
  }

  /** 작업이나 팀원을 주지 않으면 부서 전체에서 찾는다. */
  isRunning(dept, work, role) {
    return (work ? [work] : dept.works).some((w) => (role ? [role] : dept.roles).some((r) => this.running.has(keyOf(dept, w, r.id))));
  }

  /** 서버를 끌 때: 하던 일을 대기로 돌리고, 세션들이 멈출 때까지 기다린다. 멈추지 않는 세션은 2.5초 뒤에 강제로 끝낸다. */
  async stopAll() {
    this.closing = true;
    for (const run of this.running.values()) { run.why = 'requeue'; run.handle?.stop(2500); }
    for (let i = 0; i < 100 && this.running.size; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  // ── 진행 ──────────────────────────────────────

  pump(dept, work) {
    if (this.closing || work.paused || this.frozen.has(dept.id) || !this.store.depts.has(dept.id)) return this.touch(dept);
    this.settleBlocked(work);
    const lead = leadOf(dept, work);
    const tasks = work.prompts.filter((p) => p.kind === 'task');
    if (!this.running.has(keyOf(dept, work, lead.id))) {
      const orders = work.prompts.filter((p) => p.kind === 'order' && p.status === 'queued');
      const reports = tasks.filter((p) => !LIVE.has(p.status) && !p.reported);
      const busy = tasks.some((p) => LIVE.has(p.status) && !p.direct);
      // 직접 시킨 일의 보고만으로는 PL/PM을 깨우지 않는다.
      if (work.solo) { if (orders.length) this.soloTurn(dept, work, lead, orders, reports); }
      else if (orders.length || (reports.some((p) => !p.direct) && !busy)) {
        if (work.round >= work.limits.rounds) {
          work.paused = true;
          work.pauseReason = `지시 없이 ${work.limits.rounds}번 연속으로 진행해 멈췄습니다.`;
          return this.touch(dept);
        }
        this.masterTurn(dept, work, lead, orders, reports);
      }
    }
    // 사장이 직접 시킨 일이 먼저이고, 전체 한도도 기다리지 않는다. 한 작업 안에서 팀원 한 명은 한 번에 하나만 한다.
    for (const task of [...tasks.filter((p) => p.direct), ...tasks.filter((p) => !p.direct)]) {
      if (task.status !== 'queued' || this.running.has(keyOf(dept, work, task.to))) continue;
      if (!task.direct && this.busyWorkers() >= this.parallel) break;
      if (task.after.every((id) => find(work, id)?.status === 'done')) this.workerTurn(dept, work, task);
    }
    this.touch(dept);
  }

  busyWorkers() { return [...this.running.values()].filter((run) => !run.lead).length; }

  /** 자리가 나면 먼저 기다린 일감부터 시작한다. 한 작업이 자리를 계속 차지하지 않게 한다. */
  next(dept, work) {
    const waiting = [];
    for (const d of this.store.depts.values()) for (const w of d.works) {
      const task = !w.paused && w.prompts.find((p) => p.kind === 'task' && p.status === 'queued');
      if (task) waiting.push({ d, w, at: task.at });
    }
    for (const { d, w } of waiting.sort((a, b) => a.at - b.at)) this.pump(d, w);
    this.pump(dept, work);
  }

  /** 앞 일감이 실패하거나 취소되면 뒤 일감은 시작하지 않고 PL/PM에게 알린다. */
  settleBlocked(work) {
    for (let changed = true; changed;) {
      changed = false;
      for (const p of work.prompts) {
        if (p.kind !== 'task' || p.status !== 'queued') continue;
        const blocker = p.after.map((id) => find(work, id)).find((a) => !a || ['failed', 'cancelled'].includes(a.status));
        if (blocker === undefined) continue;
        Object.assign(p, { status: 'cancelled', endedAt: Date.now(), error: `앞 일감 ${blocker?.no || ''}이 끝나지 못해 시작하지 않았습니다.` });
        changed = true;
      }
    }
  }

  async masterTurn(dept, work, lead, orders, reports) {
    work.round += 1;
    const review = reports.length
      ? this.add(work, { kind: 'review', from: 'team', to: lead.id, title: `보고 ${reports.length}건 검토`, text: reports.map((r) => `${r.no} ${r.title}`).join('\n') })
      : null;
    const prompts = [...orders, review].filter(Boolean);
    const main = prompts[0];
    const running = work.prompts.filter((p) => p.kind === 'task' && LIVE.has(p.status));
    const parts = [];
    const fresh = !sessionOf(work, lead.id).sessionId;
    if (fresh) parts.push(digest(dept, work, reports, lead));
    parts.push(boardText(work, fresh), othersText(dept, work, fresh));
    for (const o of orders) parts.push(`[사장의 지시]\n${o.text}`);
    for (const r of reports) parts.push(reportText(dept, r));
    if (running.length) parts.push(`[아직 진행 중]\n${running.map((p) => `${p.no} ${nameOf(dept, p.to)}: ${p.title}`).join('\n')}`);
    let outcome = await this.turn(dept, work, lead, prompts, parts.filter(Boolean).join('\n\n'));
    if (outcome.stopped) {
      if (review) work.prompts.splice(work.prompts.indexOf(review), 1);
      return this.pump(dept, work);
    }
    let plan = outcome.ok ? parseMaster(outcome.text) : null;
    if (outcome.ok && !plan) {
      outcome = await this.turn(dept, work, lead, prompts, '방금 답이 정해진 JSON 모양이 아니었다. 같은 내용을 JSON 코드 블록 하나로만 다시 답하라.');
      if (outcome.stopped) {
        if (review) work.prompts.splice(work.prompts.indexOf(review), 1);
        return this.pump(dept, work);
      }
      plan = outcome.ok ? parseMaster(outcome.text) || { say: outcome.text, status: 'ask', questions: [], tasks: [], cancel: [], deliverables: [] } : null;
    }
    if (!plan) {
      // 지시와 보고를 대기로 돌려 두고, 사장이 계속을 누르면 다시 보낸다.
      if (review) work.prompts.splice(work.prompts.indexOf(review), 1);
      for (const o of orders) Object.assign(o, { status: 'queued', error: outcome.error });
      work.paused = true;
      work.pauseReason = `${lead.name}의 답을 받지 못했습니다: ${outcome.error}`;
      return this.touch(dept);
    }
    for (const p of prompts) Object.assign(p, { status: 'done', endedAt: Date.now(), result: p === main ? plan.say : '', error: undefined });
    for (const r of reports) r.reported = true;
    this.applyPlan(dept, work, plan, main);
    this.pump(dept, work);
  }

  /** 혼자 하는 작업의 한 턴. 답이 그대로 사장에게 간다. */
  async soloTurn(dept, work, lead, orders, reports) {
    const main = orders[0];
    const parts = [othersText(dept, work, false), ...reports.map((r) => reportText(dept, r)), ...orders.map((o) => `[사장의 지시]\n${o.text}`)];
    if (!sessionOf(work, lead.id).sessionId) parts.unshift(digest(dept, work, reports, lead));
    else if (main.cut) parts.unshift('[이어서] 하던 일이 중간에 끊겼다. 이미 한 부분을 확인하고 남은 일을 끝내라.');
    const outcome = await this.turn(dept, work, lead, orders, parts.filter(Boolean).join('\n\n'));
    if (outcome.stopped) return this.pump(dept, work);
    if (!outcome.ok) {
      for (const o of orders) Object.assign(o, { status: 'queued', error: outcome.error });
      work.paused = true;
      work.pauseReason = `${lead.name}의 답을 받지 못했습니다: ${outcome.error}`;
      return this.touch(dept);
    }
    const { say, questions } = parseSolo(outcome.text || '');
    work.masterStatus = questions.length ? 'ask' : 'done';
    for (const o of orders) Object.assign(o, { status: 'done', endedAt: Date.now(), result: o === main ? say : '', error: undefined });
    main.outcome = work.masterStatus;
    work.ask = questions.length ? { id: main.id, questions } : null;
    for (const r of reports) r.reported = true;
    for (const file of main.files) if (!work.deliverables.includes(file)) work.deliverables.push(file);
    this.pump(dept, work);
  }

  applyPlan(dept, work, plan, parent) {
    work.masterStatus = plan.status;
    parent.outcome = plan.status;
    if (plan.project) work.project = { ...work.project, ...plan.project, stale: false, at: Date.now() };
    work.ask = plan.questions.length ? { id: parent.id, questions: plan.questions } : plan.status === 'ask' ? { id: parent.id, questions: guessQuestions(plan.say), guessed: true } : null;
    for (const file of plan.deliverables) if (!work.deliverables.includes(file)) work.deliverables.push(file);
    for (const id of plan.cancel) { const p = find(work, id); if (p && !p.direct) this.cancel(dept, work, p); }
    const created = plan.tasks.map((t) => {
      const role = roleFor(dept, t.to);
      const task = this.add(work, { kind: 'task', no: `T${++work.seq}`, ref: t.ref, from: parent.to, to: role?.id || t.to, title: t.title, text: t.prompt, parent: parent.id });
      if (!role) Object.assign(task, { status: 'failed', error: `"${t.to}"라는 팀원이 없습니다.`, endedAt: Date.now() });
      return task;
    });
    created.forEach((task, i) => {
      task.after = plan.tasks[i].after
        .map((ref) => created.find((c) => c !== task && c.ref === ref) || find(work, ref))
        .filter((p) => p && p !== task).map((p) => p.id);
    });
    breakCycles(created);
  }

  async workerTurn(dept, work, task) {
    const role = dept.roles.find((r) => r.id === task.to);
    const parts = [];
    if (task.cut && sessionOf(work, role.id).sessionId) parts.push('[이어서] 하던 일이 중간에 끊겼다. 이미 한 부분을 확인하고 남은 일을 끝내라.');
    parts.push(task.direct ? `[사장의 직접 지시 ${task.no}]\n${task.text}` : `[PL/PM의 지시 ${task.no}] ${task.title}\n${task.text}`);
    for (const id of task.after) parts.push(reportText(dept, find(work, id)));
    const outcome = await this.turn(dept, work, role, [task], parts.join('\n\n'));
    if (outcome.stopped) {
      if (outcome.why === 'cancel') Object.assign(task, { status: 'cancelled', endedAt: Date.now() });
      return this.next(dept, work);
    }
    Object.assign(task, { status: outcome.ok ? 'done' : 'failed', result: outcome.text || '', error: outcome.ok ? undefined : outcome.error, endedAt: Date.now() });
    this.next(dept, work);
  }

  /** 세션 하나에 메시지 하나를 보내고 끝까지 기다린다. */
  async turn(dept, work, role, prompts, text) {
    const main = prompts[0];
    const company = this.store.company(dept.companyId);
    const base = dept.cwd || company.cwd;
    const cwd = role.cwd || base;
    const session = sessionOf(work, role.id);
    const slot = { handle: null, why: null, lead: role.id === leadOf(dept, work).id };
    this.running.set(keyOf(dept, work, role.id), slot);
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      const version = dept.harness.version;
      const resumed = session.sessionId;
      const changed = resumed && session.harnessSeen !== version;
      const body = changed ? `[하네스가 v${version}으로 바뀜. 이전 규칙 대신 아래를 따른다]\n${rulesText(dept.harness).join('\n')}\n\n${text}` : text;
      for (const p of prompts) Object.assign(p, { status: 'running', startedAt: Date.now(), harnessVersion: version, sessionId: resumed || null, sent: body });
      this.touch(dept);
      try {
        if (!fs.existsSync(cwd)) throw new Error(`작업 폴더가 없습니다: ${cwd}`);
        const data = this.dataFor(dept, role);
        slot.handle = this.engines.run({
          dept, work, role: { ...role, sessionId: session.sessionId }, cwd, text: body, dataServer: data?.server, sources: data?.sources, skills: this.skillsFor(cwd),
          buildSystem: (skillNotes) => systemPrompt({ company, dept, work, role, sources: data?.sources, ...skillNotes }),
          onEvent: (event) => this.onEvent(dept, work, role, prompts, { base, cwd }, event, slot),
        });
      } catch (error) {
        result = { ok: false, error: error.message };
        break;
      }
      session.harnessSeen = version;
      result = await slot.handle.done;
      if (result.stopped || result.ok || !resumed || !/no conversation found|(session|conversation).*not found|no rollout found|thread.*not found/i.test(result.error || '')) break;
      // 이어 갈 세션이 지워졌으면 새 세션으로 한 번만 다시 시도한다.
      session.sessionId = null;
    }
    this.running.delete(keyOf(dept, work, role.id));
    session.activity = '';
    session.turns = (session.turns || 0) + 1;
    if (result.stopped) {
      if (slot.why !== 'cancel') for (const p of prompts) { p.status = 'queued'; p.cut = true; }
      return { ...result, why: slot.why };
    }
    if (!result.ok) main.error = result.error;
    return result;
  }

  onEvent(dept, work, role, prompts, { base, cwd }, event, slot) {
    const main = prompts[0];
    const session = sessionOf(work, role.id);
    if (event.type === 'session') {
      if (slot.why) return; // 재시작으로 버린 세션이 되살아나지 않게
      session.sessionId = event.id;
      if (event.model) session.activeModel = event.model;
      if (event.skills) {
        session.loadedSkills = event.skills;
        this.engines.learn?.(event.skills, this.skillsFor(cwd).map((s) => s.key));
      }
      for (const p of prompts) p.sessionId = event.id;
    }
    if (event.type === 'activity') {
      session.activity = event.text.split('\n')[0].slice(0, 140);
      main.log.push({ at: Date.now(), kind: event.kind, text: event.text.slice(0, 2000) });
      if (main.log.length > MAX_LOG) main.log.shift();
    }
    if (event.type === 'usage') for (const key of ['input', 'cached', 'output']) work.usage[key] += event[key] || 0;
    if (event.type === 'file' && event.path) {
      // 부서 폴더 안이면 상대 경로, 폴더가 다른 팀원의 파일이면 전체 경로로 남긴다.
      const full = path.resolve(cwd, event.path);
      const inside = path.relative(base, full);
      const file = inside.startsWith('..') || path.isAbsolute(inside) ? full : inside;
      if (!main.files.includes(file)) main.files.push(file);
    }
    this.touch(dept);
  }
}

const keyOf = (dept, work, roleId) => `${dept.id}/${work.id}/${roleId}`;
export const master = (dept) => dept.roles.find((r) => r.kind === 'master');
const find = (work, id) => work.prompts.find((p) => p.id === id || (p.no && p.no === id));
const nameOf = (dept, id) => dept.roles.find((r) => r.id === id)?.name || id;
const pick = (object, keys) => Object.fromEntries(keys.filter((k) => object[k] !== undefined).map((k) => [k, object[k]]));

function roleFor(dept, to) {
  const team = dept.roles.filter((r) => r.enabled && r.kind !== 'master');
  return team.find((r) => r.id === to) || team.find((r) => r.name === to) || team.find((r) => r.kind === to);
}

function breakCycles(tasks) {
  const seen = new Map();
  const visit = (task) => {
    seen.set(task.id, 'open');
    task.after = task.after.filter((id) => {
      const next = tasks.find((t) => t.id === id);
      if (!next) return true;
      if (seen.get(id) === 'open') return false;
      if (!seen.has(id)) visit(next);
      return true;
    });
    seen.set(task.id, 'closed');
  };
  for (const task of tasks) if (!seen.has(task.id)) visit(task);
}

function reportText(dept, p) {
  const state = { done: '완료', failed: '실패', cancelled: '취소' }[p.status] || p.status;
  const lines = [`[${p.direct ? `사장이 ${nameOf(dept, p.to)}에게 직접 시킨 일` : `${nameOf(dept, p.to)}의 보고`} ${p.no} · ${state}] ${p.title}`];
  if (p.direct) lines.push(`사장의 지시: ${p.text.slice(0, 2000)}`);
  if (p.result) lines.push(p.result.slice(0, 12000));
  if (p.error) lines.push(`오류: ${p.error}`);
  if (p.files.length) lines.push(`바뀐 파일: ${p.files.join(', ')}`);
  return lines.join('\n');
}

/** PL/PM이 현황판을 이어서 쓰게 한다. 새 세션이거나, 아직 비었거나, 목표가 바뀐 때에만 알려 준다. */
function boardText(work, fresh) {
  const { project } = work;
  if (!project) return '[현황판] 아직 비어 있다. 지금까지의 진행을 바탕으로 이번 답의 project를 모두 채워라.';
  const stale = project.stale && '사장이 부서의 목표를 바꿨다. 완료 기준, 단계, 위험을 새 목표에 맞춰 다시 적어라.';
  if (!fresh && !stale) return '';
  const { now = '', doneWhen = [], steps = [], risks = [] } = project;
  return ['[현황판]', stale, JSON.stringify({ now, done_when: doneWhen, steps, risks })].filter(Boolean).join('\n');
}

/** 새 세션으로 시작한 PL/PM이나 혼자 맡은 팀원에게 지금까지의 진행을 요약해 준다. */
function digest(dept, work, skip, lead) {
  const past = work.prompts.filter((p) => (p.kind === 'task' || p.kind === 'order') && !LIVE.has(p.status) && !skip.includes(p)).slice(-12);
  if (!past.length) return '';
  return `[지금까지의 진행]\n${past.map((p) => (p.kind === 'order'
    ? `- 사장의 지시: ${p.text.slice(0, 400)}${p.result ? `\n  ${p.to === lead.id ? '네' : `${nameOf(dept, p.to)}의`} 답: ${p.result.slice(0, 300)}` : ''}`
    : `- ${p.no} ${nameOf(dept, p.to)} (${p.status}): ${p.title}. ${(p.result || p.error || '').slice(0, 400)}`)).join('\n')}`;
}

/** 같은 부서의 다른 작업. 처음에는 지난 결과까지, 그 뒤에는 함께 진행 중인 것만 알려 준다. 작업 폴더를 함께 쓰기 때문이다. */
function othersText(dept, work, fresh) {
  const others = dept.works.filter((w) => w !== work && w.prompts.length && (fresh || statusOf(w) === 'running')).slice(-8);
  if (!others.length) return '';
  const lines = others.map((w) => {
    const live = statusOf(w) === 'running';
    const files = [...new Set(w.prompts.flatMap((p) => p.files))].slice(-15);
    return `- ${w.title} (${live ? '지금 진행 중' : '지금은 멈춰 있거나 끝남'})${w.project?.now ? `: ${w.project.now}` : ''}${files.length ? `\n  바꾼 파일: ${files.join(', ')}` : ''}`;
  });
  return `[이 부서의 다른 작업]\n${lines.join('\n')}\n참고만 하고 대신 하지 않는다. 작업 폴더를 함께 쓰므로 진행 중인 작업이 바꾸는 파일은 건드리지 않게 맡기고, 꼭 겹쳐야 하면 사장에게 순서를 묻는다.`;
}

/** 사장이 아직 답하지 않은 질문. ask 칸이 생기기 전에 저장된 것은 마지막 답에서 찾는다. */
export function askOf(work) {
  if (work.ask !== undefined || work.masterStatus !== 'ask') return work.ask || null;
  const last = work.prompts.filter((p) => ['order', 'review'].includes(p.kind) && p.result).at(-1);
  return last ? { id: last.id, questions: guessQuestions(last.result), guessed: true } : null;
}
