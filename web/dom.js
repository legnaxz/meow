/** h('div.name', { onclick, title }, ...children). 문자열은 항상 텍스트로 들어간다. */
export function h(spec, props, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { children.unshift(props); props = null; }
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else if (value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const ICONS = { close: 'M4 4l8 8M12 4l-8 8', more: 'M3 8h.01M8 8h.01M13 8h.01', refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2v3h-3' };
/** 한 벌의 선 아이콘. 이름은 버튼의 aria-label이 맡는다. */
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `ico i-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export async function api(method, url, body) {
  let res;
  try { res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); } catch { throw new Error('서버에 연결하지 못했습니다. 컴퓨터에서 meow가 켜져 있는지 확인하고 다시 해 주세요.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청을 처리하지 못했습니다. 다시 해 보고, 계속되면 meow를 껐다 켜 주세요. (${res.status})`);
  return data;
}

let toastTimer;
/** 짧은 알림. 오류는 읽기 전에 사라지지 않도록 닫을 때까지 둔다. */
export function toast(message, { error = false } = {}) {
  const box = document.getElementById('toast');
  // showModal로 연 창 위에도 보이도록 가장 위 창 안으로 옮긴다.
  ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(box);
  const hide = () => box.classList.remove('on');
  box.setAttribute('role', error ? 'alert' : 'status');
  box.classList.toggle('error', error);
  box.replaceChildren(h('span', message), error ? h('button.icon', { onclick: hide, 'aria-label': '알림 닫기' }, icon('close')) : '');
  box.classList.add('on');
  clearTimeout(toastTimer);
  if (!error) toastTimer = setTimeout(hide, 4500);
}

/** 버튼 동작을 감싸 오류를 보여 주고 두 번 눌리지 않게 한다. */
export const act = (fn) => async (event) => {
  const button = event?.currentTarget;
  const real = button instanceof HTMLButtonElement;
  if (real) button.disabled = true;
  const slow = setTimeout(() => { if (real) button.setAttribute('aria-busy', 'true'); }, 400); // 금방 끝나는 일에는 표시하지 않는다
  try { await fn(event); } catch (error) { toast(error.message, { error: true }); }
  finally { clearTimeout(slow); if (real) { button.disabled = false; button.removeAttribute('aria-busy'); } }
};

export function modal(title, content, { wide = false } = {}) {
  const box = h(`dialog${wide ? '.wide' : ''}`, { 'aria-label': title });
  const close = () => { document.body.append(document.getElementById('toast')); box.close(); box.remove(); };
  box.append(h('header', h('h2', title), h('button.icon', { onclick: close, 'aria-label': '닫기' }, icon('close'))), content(close));
  box.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  document.body.append(box);
  box.showModal();
  return box;
}

export function confirmBox(title, message, label, run) {
  return modal(title, (close) => h('div.body', h('p', message), h('div.actions', h('button', { onclick: close }, '취소'), h('button.danger', { onclick: act(async () => { await run(); close(); }) }, label))));
}

/** 보고를 한 줄 글로 줄인다. */
export const brief = (text) => String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s*(?:#{1,6}|[-*]|\d+\.)\s+/gm, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);

/** 보고서에 자주 나오는 마크다운만 그린다: 제목, 목록, 코드, 굵게. */
export function rich(text) {
  const out = h('div.rich');
  const parts = String(text || '').split(/```[^\n]*\n([\s\S]*?)(?:```|$)/);
  parts.forEach((part, i) => {
    if (i % 2) { out.append(h('pre', part.replace(/\n$/, ''))); return; }
    for (const line of part.split('\n')) {
      if (!line.trim()) continue;
      const heading = /^#{1,6}\s+(.*)/.exec(line);
      const item = /^(\s*)(?:[-*]|\d+\.)\s+(.*)/.exec(line);
      if (heading) out.append(h('h4', inline(heading[1])));
      else if (item) out.append(h('div.li', { style: `margin-left:${Math.min(item[1].length, 8) * 6}px` }, inline(item[2])));
      else out.append(h('p', inline(line)));
    }
  });
  return out;
}

function inline(text) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((s) => {
    if (/^`.+`$/.test(s)) return h('code', s.slice(1, -1));
    if (/^\*\*.+\*\*$/.test(s)) return h('b', s.slice(2, -2));
    return s;
  });
}

export const time = (at) => (at ? new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }) : '');
/** 얼마나 오래 하고 있는지. data-since를 단 글자는 저절로 갱신된다. */
const span = (at) => { const m = Math.floor((Date.now() - new Date(Number(at) || at)) / 60000); return m < 1 ? '방금 시작' : m < 60 ? `${m}분째` : `${Math.floor(m / 60)}시간째`; };
let ticking;
export function elapsed(at) {
  ticking ||= setInterval(() => { for (const node of document.querySelectorAll('[data-since]')) node.textContent = span(node.dataset.since); }, 20000);
  return h('time', { 'data-since': at }, span(at));
}

/** 화면을 새로 그려도 키보드로 보고 있던 자리를 지킨다. data-k가 같은 것을 다시 찾는다. */
export function keepFocus(draw) {
  const key = document.activeElement?.dataset?.k;
  draw();
  if (key && document.activeElement === document.body) document.querySelector(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
export const STATUS = { queued: '대기', running: '진행 중', done: '완료', failed: '실패', cancelled: '취소' };
export const DEPT_STATUS = { idle: '대기', running: '진행 중', waiting: '지시 기다림', done: '완료', paused: '멈춤' };

/** 오른쪽 클릭 메뉴. items는 [글자, 동작] 목록이고 빈 항목은 건너뛴다. */
let closeMenu = null;
export function menu(event, items) {
  event.preventDefault();
  event.stopPropagation();
  closeMenu?.();
  const back = document.activeElement;
  const box = h('div.menu', { role: 'menu' }, items.filter(Boolean).map(([label, run]) => h('button', { role: 'menuitem', onclick: () => { close(); run(); } }, label)));
  const close = () => { closeMenu = null; box.remove(); removeEventListener('pointerdown', outside, true); removeEventListener('blur', close); removeEventListener('resize', close); };
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  box.addEventListener('contextmenu', (e) => e.preventDefault());
  box.addEventListener('keydown', (e) => {
    const all = [...box.children];
    const at = all.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(); back?.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); all[(at + 1) % all.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); all[(at - 1 + all.length) % all.length].focus(); }
  });
  document.body.append(box);
  // 키보드나 ⋯ 버튼으로 열면 누른 자리가 없으므로 그 항목 아래에 연다.
  const from = event.currentTarget.getBoundingClientRect();
  const x = event.type === 'contextmenu' && event.clientX ? event.clientX : from.left;
  const y = event.type === 'contextmenu' && event.clientY ? event.clientY : from.bottom;
  box.style.left = `${Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8))}px`;
  box.firstChild.focus();
  addEventListener('pointerdown', outside, true);
  addEventListener('blur', close);
  addEventListener('resize', close);
  closeMenu = close;
}
