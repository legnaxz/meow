// 작업: 부서가 받은 부탁 하나. 지시와 일감, 팀원의 대화, 현황, 한도, 사용량을 작업마다 따로 가진다.
// 부서에는 목표, 하네스, 팀 구성, 연결만 남는다.
import { newId } from './store.mjs';

const LIVE = new Set(['queued', 'running']);
/** 팀원의 설정이 아니라 대화에 딸린 값. 작업마다 다르므로 work.sessions에 둔다. */
const SESSION = ['sessionId', 'activeModel', 'loadedSkills', 'harnessSeen', 'activity', 'turns'];
/** 부서에 바로 쌓이던 때의 값 중 작업으로 옮길 것. */
const MOVED = ['prompts', 'seq', 'directSeq', 'round', 'paused', 'pauseReason', 'masterStatus', 'ask', 'project', 'deliverables', 'limits'];

export const titleOf = (text) => String(text || '').trim().split('\n')[0].slice(0, 60).trim() || '새 작업';

export function newWork(input = {}) {
  const now = Date.now();
  return {
    id: newId('w'), createdAt: now, at: now, title: '새 작업', prompts: [], seq: 0, directSeq: 0, round: 0, paused: false, pauseReason: '', masterStatus: 'idle',
    ask: null, project: null, deliverables: [], solo: null, limits: { rounds: 12 }, sessions: {}, usage: { input: 0, cached: 0, output: 0 }, ...input,
  };
}

/** 팀원에게 붙어 있던 대화를 떼어 낸다. 터미널에서 가져온 세션과 옛 부서를 옮길 때 쓴다. */
export function takeSession(role) {
  const session = {};
  for (const key of SESSION) { if (role[key]) session[key] = role[key]; delete role[key]; }
  return session;
}

/** 작업이 생기기 전에 저장한 부서를 작업 하나짜리 부서로 바꾼다. 이미 바꾼 부서는 그대로 둔다. */
export function upgrade(dept) {
  if (dept.works) return dept;
  const work = newWork({ createdAt: dept.createdAt, at: dept.prompts?.at(-1)?.at || dept.createdAt, title: titleOf(dept.goal) });
  delete work.ask; // 질문 칸이 없던 부서는 마지막 답에서 질문을 찾는다
  for (const key of MOVED) { if (dept[key] !== undefined) work[key] = dept[key]; delete dept[key]; }
  for (const role of dept.roles) work.sessions[role.id] = takeSession(role);
  dept.works = [work];
  return dept;
}

export const sessionOf = (work, roleId) => (work.sessions[roleId] ||= {});

/** 번호를 주지 않으면 가장 최근에 지시한 작업. */
export function workOf(dept, id) {
  if (id) return dept.works.find((w) => w.id === id) || null;
  return dept.works.reduce((a, b) => (b.at >= a.at ? b : a));
}

/** 사장이 이 작업에서 이야기하는 상대. 혼자 하는 작업이면 그 팀원, 아니면 PL/PM이다. */
export const leadOf = (dept, work) => dept.roles.find((r) => (work.solo ? r.id === work.solo : r.kind === 'master'));

export function statusOf(work) {
  if (work.paused) return 'paused';
  if (work.prompts.some((p) => LIVE.has(p.status))) return 'running';
  if (work.masterStatus === 'done') return 'done';
  if (work.masterStatus === 'ask' || work.masterStatus === 'working') return 'waiting';
  return 'idle';
}

/** 부서의 상태는 작업들 중 가장 먼저 알아야 할 것이다. */
export function deptStatus(dept) {
  const all = new Set(dept.works.map(statusOf));
  return ['running', 'paused', 'waiting', 'done'].find((s) => all.has(s)) || 'idle';
}

/** 부서와 작업 하나를 합쳐 화면에 보내는 모양. */
export function viewOf(dept, work, { askOf, busy }) {
  const { sessions, id, title, ...rest } = work;
  return {
    ...dept, ...rest, createdAt: dept.createdAt, work: id, title, status: statusOf(work), ask: askOf(work), lead: leadOf(dept, work).id,
    ended: dept.works.reduce((n, w) => n + w.prompts.filter((p) => p.endedAt).length, 0),
    works: dept.works.map((w) => ({ id: w.id, title: w.title, status: statusOf(w), asking: Boolean(askOf(w)) && !w.paused })),
    roles: dept.roles.map((r) => ({ sessionId: null, turns: 0, ...r, ...sessions[r.id], busy: busy(r) })),
  };
}
