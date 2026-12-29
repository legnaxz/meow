import { act, api, confirmBox, h, icon, menu, modal, toast } from './dom.js';
import { pickFolder } from './folders.js';
import { qrSvg } from './qr.js';

let open = null; // 지금 열린 창 { kind, box, draw }
let info = null;

const load = async (fresh) => { info = await api('GET', `/api/devices${fresh ? '?fresh=1' : ''}`); return info; };
const KIND = { browser: '휴대폰·브라우저', machine: '컴퓨터' };

/** 왼쪽 아래에 놓는 버튼 두 개. */
export const deviceButtons = (state) => [
  h('button', { 'data-k': 'devices', onclick: openDevices }, state.devices.total ? `기기 ${state.devices.online}/${state.devices.total} 온라인` : '기기 추가'),
  h('button', { 'data-k': 'data', onclick: openData }, '데이터 영역'),
];

/** 서버에서 새 소식이 왔을 때 열린 창을 다시 그린다. */
export function devicesChanged() {
  if (open?.box.isConnected) load().then(() => open?.draw(), () => {});
}

function show(kind, title, render) {
  const body = h('div.body.connect', { 'aria-live': 'off' }, h('p.hint', '불러오는 중입니다.'));
  const box = modal(title, () => body, { wide: true });
  open = { kind, box, draw: () => body.replaceChildren(...render().flat(Infinity).filter(Boolean)) };
  const mine = open;
  const fail = (error) => { if (mine.box.isConnected && !info) body.replaceChildren(h('p.problem', error.message)); };
  load().then(mine.draw, fail).then(() => load(true)).then(() => { if (mine.box.isConnected) mine.draw(); }, fail);
}

const again = async () => { await load(); open?.draw(); };
const ago = (at) => {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? '방금 전' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
};
const dot = (on) => h(`i.dot${on ? '.on' : ''}`, { 'aria-hidden': 'true' });
const localOnly = () => !info.me.owner && h('p.hint', '기기와 폴더를 더하거나 빼는 일은 meow가 켜져 있는 컴퓨터에서만 할 수 있습니다.');

// ── 기기 ───────────────────────────────────

export function openDevices() {
  show('devices', '기기', () => [
    localOnly(),
    access(),
    h('h3', '페어링된 기기'),
    h('div.rows',
      h('div.row', dot(true), h('div', h('b', info.me.name), h('small', info.me.owner ? '이 컴퓨터' : 'meow가 켜져 있는 컴퓨터')), h('em.on', '온라인'), info.me.owner && more([['이름 바꾸기', () => rename(info.me)]], info.me.name)),
      info.devices.map((d) => h('div.row', dot(d.online),
        h('div', h('b', d.name), h('small', `${KIND[d.kind]}${d.id === info.me.device ? ' · 지금 이 기기' : ''}${d.kind === 'machine' && d.reachable ? ` · 공유 폴더 ${d.shares.length}개` : ''}`),
          d.problem && h('small.problem', d.problem),
          d.kind === 'machine' && !d.reachable && h('small', '그 컴퓨터가 다른 기기의 접속을 열지 않아 폴더는 볼 수 없습니다. 접속을 연 뒤 다시 페어링하세요.')),
        h(d.online ? 'em.on' : 'em', d.online ? '온라인' : `오프라인 · ${ago(d.lastSeenAt)}`),
        (info.me.owner || d.id === info.me.device) && more([info.me.owner && ['이름 바꾸기', () => rename(d)], ['페어링 끊기', () => unpair(d)]], d.name)))),
    !info.devices.length && h('p.hint', '아직 페어링한 기기가 없습니다.'),
    info.me.owner && h('div.actions.start',
      h('button.primary', { onclick: act(() => invite('browser')) }, '휴대폰·브라우저 추가'),
      h('button', { onclick: () => addMachine() }, '컴퓨터 추가'),
      h('button', { onclick: renewLink }, '접속 링크 새로 만들기')),
  ]);
}

const more = (items, name) => h('button.icon', { 'aria-label': `${name} 메뉴`, 'aria-haspopup': 'menu', onclick: (e) => popup(e, items) }, icon('more'));
/** 메뉴는 문서에 붙으므로, 창 위에 보이도록 열린 창 안으로 옮긴다. */
function popup(event, items) {
  menu(event, items);
  const box = [...document.querySelectorAll('.menu')].pop();
  open.box.append(box);
  box.firstChild.focus();
}

function access() {
  const a = info.access;
  const say = {
    open: ['다른 기기에서 여는 주소', h('p.mono', h('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.url)), a.fixed ? null : h('p.hint', '같은 Tailscale 계정의 기기에서만 열립니다. 인터넷에는 공개되지 않습니다.')],
    closed: ['다른 기기의 접속이 닫혀 있습니다', h('p.hint', '열면 같은 Tailscale 계정의 기기에서 이 meow에 들어올 수 있습니다. 들어와도 페어링하기 전에는 아무것도 볼 수 없습니다.')],
    'no-https': ['Tailscale에서 HTTPS를 켜야 합니다', h('p.hint', h('a', { href: 'https://login.tailscale.com/admin/dns', target: '_blank', rel: 'noopener' }, 'Tailscale 관리 화면의 DNS'), '에서 HTTPS Certificates를 켠 뒤 이 창을 다시 열어 주세요.')],
    off: ['Tailscale이 꺼져 있습니다', h('p.hint', 'Tailscale을 켜고 로그인한 뒤 이 창을 다시 열어 주세요.')],
    missing: ['Tailscale이 필요합니다', h('p.hint', '다른 기기에서 안전하게 열려면 이 컴퓨터와 그 기기에 ', h('a', { href: 'https://tailscale.com/download', target: '_blank', rel: 'noopener' }, 'Tailscale'), '을 설치하고 같은 계정으로 로그인해 주세요.')],
    unknown: ['접속 상태를 확인하는 중입니다'],
  }[a.state];
  return h('section.access', h('div', h('b', say[0]), say.slice(1)),
    info.me.owner && a.state === 'closed' && h('button.primary', { onclick: act(async () => { await api('POST', '/api/access', { open: true }); await again(); }) }, '접속 열기'),
    info.me.owner && a.state === 'open' && a.ours && h('button', { onclick: act(async () => { await api('POST', '/api/access', { open: false }); await again(); }) }, '접속 닫기'));
}

function rename(d) {
  modal('기기 이름 바꾸기', (close) => {
    const name = h('input', { value: d.name, required: true, maxLength: 48, 'aria-label': '기기 이름' });
    return h('form.body', { onsubmit: (e) => { e.preventDefault(); act(async () => { await api('POST', `/api/devices/${d.id}`, { name: name.value }); close(); await again(); })(); } }, name, h('div.actions', h('button.primary', '바꾸기')));
  });
}

const renew = () => api('POST', '/api/token');
const renewLink = () => confirmBox('접속 링크 새로 만들기', '앞의 접속 링크는 더 쓸 수 없고, 그 링크로 연 다른 화면은 닫힙니다. 이 화면과 페어링된 기기는 그대로 쓸 수 있습니다.', '새로 만들기', async () => { await renew(); toast('접속 링크를 새로 만들었습니다.'); });

function unpair(d) {
  const self = d.id === info.me.device;
  const lost = h('input', { type: 'checkbox', checked: true });
  const box = confirmBox('페어링 끊기', self ? '이 기기에서 meow를 더 볼 수 없습니다. 다시 쓰려면 새 코드가 필요합니다.' : `"${d.name}"에서 meow에 더 들어올 수 없습니다.${d.kind === 'machine' ? ' 그 컴퓨터의 폴더를 쓰던 부서도 더 읽을 수 없습니다.' : ''}`, '끊기', async () => {
    await api('DELETE', `/api/devices/${d.id}`);
    if (self) return location.reload();
    if (lost.isConnected && lost.checked) await renew();
    await again();
  });
  if (!self) box.querySelector('.actions').before(h('p', { style: 'margin-top:10px' }, '잃어버린 기기는 Tailscale에 로그인된 채일 수 있으니 ', h('a', { href: 'https://login.tailscale.com/admin/machines', target: '_blank', rel: 'noreferrer', style: 'color:var(--blue)' }, 'Tailscale 기기 목록'), '에서도 지우세요.'));
  // 지시할 수 있던 기기는 셸을 쓰는 팀원을 통해 접속 링크를 알아냈을 수도 있다.
  if (d.kind === 'browser' && !self) box.querySelector('.actions').before(h('label.check', { style: 'margin-top:14px' }, lost, '접속 링크도 새로 만들기'));
}

async function invite(kind) {
  const made = await api('POST', '/api/devices/code', { kind });
  const before = new Map(info.devices.map((d) => [d.id, d.createdAt]));
  const link = made.url && `${made.url}/pair.html#${made.code}`;
  const left = h('span');
  const box = modal(kind === 'browser' ? '휴대폰·브라우저 추가' : '이 컴퓨터의 코드', (close) => h('div.body.invite',
    kind === 'browser' && link && qrSvg(link, '페어링 화면을 여는 QR 코드'),
    h('div',
      h('p', kind === 'machine' ? '다른 컴퓨터의 meow에서 기기, 컴퓨터 추가, 코드 입력하기를 차례로 누르고 아래 두 가지를 적으세요.' : link ? '새 기기의 카메라로 QR을 찍거나, 주소를 열고 코드를 적으세요.' : '이 컴퓨터의 다른 브라우저에서 아래 주소를 열고 코드를 적으세요. 휴대폰에서 열려면 먼저 기기 창에서 접속을 열어야 합니다.'),
      h('dl', h('dt', '주소'), h('dd.mono', made.url ? made.url + (kind === 'browser' ? '/pair.html' : '') : kind === 'browser' ? `${location.origin}/pair.html` : '접속이 닫혀 있습니다. 기기 창에서 먼저 열어 주세요.'), h('dt', '코드'), h('dd.code', made.code)),
      h('p.hint', left, ' 기기 하나를 붙이면 코드는 없어집니다.'),
      kind === 'browser' && link && h('p.hint', 'iPhone에서 홈 화면에 추가해 쓰려면, 추가한 뒤 그 아이콘으로 열어 코드를 적으세요. Safari와 저장 공간이 달라 따로 페어링해야 합니다.'),
      h('div.actions', h('button', { onclick: act(async () => { close(); await api('DELETE', '/api/devices/code'); }) }, '취소')))));
  const tick = async () => {
    if (!box.isConnected) return;
    const joined = info.devices.find((d) => !before.has(d.id) || d.createdAt !== before.get(d.id));
    if (joined) { document.body.append(document.getElementById('toast')); box.close(); box.remove(); toast(`${joined.name}을(를) 페어링했습니다.`); return; }
    const s = Math.max(0, Math.round((made.until - Date.now()) / 1000));
    left.textContent = s ? `${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, '0')}초 동안 쓸 수 있습니다.` : '시간이 지났습니다. 새 코드를 만들어 주세요.';
    setTimeout(tick, 1000);
  };
  tick();
}

function addMachine() {
  modal('컴퓨터 추가', (close) => {
    const url = h('input', { required: true, placeholder: 'https://다른컴퓨터.tailnet.ts.net:8477', spellcheck: false, autocomplete: 'off' });
    const code = h('input', { required: true, placeholder: 'ABCD-2345', maxLength: 12, spellcheck: false, autocomplete: 'off' });
    return h('div.body',
      h('p', '두 컴퓨터에 모두 meow가 켜져 있어야 합니다. 페어링하면 서로 공유하기로 한 폴더만 읽을 수 있습니다. 지시를 내리거나 파일을 고칠 수는 없습니다.'),
      h('h3', '코드 입력하기'),
      h('form', { onsubmit: (e) => { e.preventDefault(); const go = e.target.querySelector('button'); go.disabled = true; act(async () => { try { await api('POST', '/api/devices/connect', { url: url.value, code: code.value }); close(); await again(); toast('컴퓨터를 페어링했습니다.'); } finally { go.disabled = false; } })(); } },
        h('label', '다른 컴퓨터의 주소', url), h('label', '다른 컴퓨터에 나온 코드', code), h('div.actions', h('button.primary', '페어링'))),
      h('h3', '또는 이 컴퓨터에서 코드 만들기'),
      h('div.actions.start', h('button', { onclick: act(async () => { await invite('machine'); close(); }) }, '코드 만들기')));
  });
}

// ── 데이터 영역 ─────────────────────────────

export function openData() {
  show('data', '데이터 영역', () => {
    const of = (type) => info.sources.filter((s) => s.type === type);
    const machines = info.devices.filter((d) => d.kind === 'machine');
    const g = info.google;
    return [
      h('p.hint', '여기에 허용한 폴더만 부서에서 고를 수 있습니다. 부서는 읽기만 하며, 점으로 시작하는 숨긴 파일은 보이지 않습니다.'),
      localOnly(),
      h('section', h('h3', '이 컴퓨터'),
        h('div.rows', of('local').map((s) => h('div.row', dot(s.online), h('div', h('b', s.name), h('small.mono', s.path), !s.online && h('small.problem', '폴더를 찾을 수 없습니다.')),
          h('label.check', h('input', { type: 'checkbox', checked: s.shared, disabled: !info.me.owner, onchange: act(async (e) => { await api('POST', `/api/data/${s.key}/share`, { shared: e.target.checked }); }) }), '다른 컴퓨터와 공유'), drop(s)))),
        info.me.owner && h('div.actions.start', h('button', { onclick: () => addFolder() }, '폴더 허용하기'))),
      h('section', h('h3', '구글 드라이브'),
        h('p.hint', g.problem ? h('span.problem', g.problem) : g.connected ? `${g.account || '구글 계정'}에 연결되어 있습니다.` : '연결되어 있지 않습니다.'),
        g.connected && g.expires && h('p.hint', `${new Date(g.expires).toLocaleDateString('ko', { month: 'long', day: 'numeric' })}에 로그인이 끝납니다. 구글 프로젝트가 테스트 상태라 7일마다 다시 로그인해야 합니다. `, h('a', { href: g.publish, target: '_blank', rel: 'noopener' }, '앱 게시하기')),
        h('div.rows', of('drive').map((s) => h('div.row', dot(s.online), h('div', h('b', s.name)), h(s.online ? 'em.on' : 'em', s.online ? '연결됨' : '끊김'), drop(s)))),
        info.me.owner && h('div.actions.start',
          g.connected && h('button', { onclick: () => pickDrive() }, '드라이브 폴더 허용하기'),
          !g.connected && h('button', { onclick: () => connectGoogle(g) }, '구글 연결하기'),
          g.client && h('button', { onclick: () => setupGoogle() }, '다른 계정 쓰기'),
          (g.connected || g.problem) && h('button', { onclick: act(async () => { await api('POST', '/api/google/disconnect'); await again(); }) }, '연결 끊기')),
        info.me.owner && g.folders.length > 0 && h('p.hint', '구글 드라이브 앱이 깔려 있어 로그인 없이도 고를 수 있습니다. 이때 구글 문서와 시트의 내용은 읽지 못합니다. ', g.folders.map((f) => h('button.link', { onclick: () => addFolder(f.path) }, `${f.account} 폴더에서 고르기`)))),
      h('section', h('h3', '페어링된 컴퓨터'),
        !machines.length && h('p.hint', '페어링된 컴퓨터가 없습니다. 기기 창에서 컴퓨터를 추가하면 그 컴퓨터가 공유한 폴더가 여기에 나옵니다.'),
        h('div.rows', machines.map((d) => h('div.row', dot(d.online), h('div', h('b', d.name), h('small', d.shares.length ? d.shares.map((s) => s.name).join(', ') : '공유한 폴더가 없습니다. 그 컴퓨터의 데이터 영역에서 공유를 켜 주세요.')), h(d.online ? 'em.on' : 'em', d.online ? '온라인' : '오프라인'))))),
    ];
  });
}

const drop = (s) => info.me.owner && h('button.icon', { 'aria-label': `${s.name} 허용 취소`, title: '허용 취소', onclick: () => confirmBox('허용 취소', `"${s.name}"을 데이터 영역에서 뺍니다. 이 폴더를 고른 부서도 더 읽을 수 없습니다. 파일은 그대로 남습니다.`, '빼기', async () => { await api('DELETE', `/api/data/${s.key}`); await again(); }) }, icon('close'));

/** 폴더 하나를 골라 허용 목록에 넣는다. 부서 화면에서도 쓴다. */
export function addFolder(start = '', done) {
  pickFolder(start, act(async (path) => { const { key } = await api('POST', '/api/data/local', { path }); if (open?.box.isConnected) await again(); await done?.(key); }));
}

export function pickDrive(done) {
  modal('드라이브 폴더 허용하기', (close) => {
    const at = [{ id: 'root', name: '내 드라이브' }];
    const crumbs = h('nav.crumbs', { 'aria-label': '현재 위치' });
    const list = h('div.folders');
    const status = h('p.hint', { role: 'status' });
    const choose = h('button.primary', { onclick: act(async () => { const here = at.at(-1); const { key } = await api('POST', '/api/data/drive', { folder: here.id, name: here.name }); close(); if (open?.box.isConnected) await again(); await done?.(key); }) }, '이 폴더 허용');
    async function go() {
      const here = at.at(-1);
      choose.disabled = here.id === 'root';
      status.textContent = '읽는 중입니다.';
      crumbs.replaceChildren(...at.map((f, i) => h('button', { onclick: () => { at.length = i + 1; go(); }, 'aria-current': i === at.length - 1 ? 'location' : null }, f.name)));
      try {
        const rows = await api('GET', `/api/google/folders?id=${encodeURIComponent(here.id)}`);
        if (at.at(-1) !== here) return;
        list.replaceChildren(...rows.map((f) => h('button.folder', { onclick: () => { at.push(f); go(); } }, h('b', f.name))));
        status.textContent = rows.length ? (here.id === 'root' ? '허용할 폴더로 들어가 주세요. 드라이브 전체는 허용할 수 없습니다.' : '') : '하위 폴더가 없습니다.';
      } catch (error) { status.textContent = error.message; }
    }
    go();
    return h('div.finder', h('div.body', crumbs, list, status), h('div.actions', h('p'), h('button', { onclick: close }, '취소'), choose));
  }, { wide: true });
}

// 이미 있는 구글 프로젝트에 클라이언트를 만드는 화면. 프로젝트는 구글 화면 위쪽에서 고른다.
const CREATE = 'https://console.cloud.google.com/auth/clients/create';
// 프로젝트가 없을 때. 구글이 안내하는 개인 모드 주소 그대로라 드라이브 말고 다른 Workspace API도 켜진다.
const PERSONAL = 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true';
const fail = (error) => toast(error.message, { error: true });

/** 누르면 바로 구글이 열린다. 한 번 등록한 뒤로는 로그인 화면이고, 처음에는 클라이언트를 만드는 화면이다. */
export function connectGoogle(google, done, changed = () => {}) {
  const next = () => { changed(); pickDrive(done); };
  if (google.client) loginGoogle().then(() => linked(() => true)).then((ok) => ok && next(), fail);
  else setupGoogle(next);
}

async function loginGoogle(client = {}) {
  const tab = window.open('', '_blank'); // 누른 순간에 열어야 팝업으로 막히지 않는다
  try {
    const { url } = await api('POST', '/api/google/connect', client);
    if (tab) tab.location = url; else location.href = url;
  } catch (error) { tab?.close(); throw error; }
}

/** 구글에서 로그인을 마칠 때까지 기다린다. */
async function linked(alive, seen = () => {}) {
  for (const until = Date.now() + 20 * 60_000; Date.now() < until && alive();) {
    const link = await api('GET', '/api/google/link').catch(() => null);
    if (!alive() || link?.state === 'idle') return false;
    if (link?.state === 'connected') { if (open?.box.isConnected) await again(); toast(link.expires ? '연결했습니다. 구글 프로젝트가 테스트 상태라 7일마다 다시 로그인해야 합니다.' : '구글 드라이브를 연결했습니다. 쓸 폴더를 골라 주세요.'); return true; }
    if (link) seen(link);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** 계정마다 처음 한 번. 구글이 준 파일은 meow가 다운로드 폴더에서 찾아 로그인으로 잇는다. */
function setupGoogle(next = () => pickDrive()) {
  window.open(CREATE, '_blank', 'noopener');
  const guide = h('div', { role: 'status' });
  let state = '';
  let gone = false;
  const file = h('input', { type: 'file', accept: '.json,application/json', onchange: act(async () => {
    const got = await file.files[0]?.text().then(JSON.parse).catch(() => null);
    if (!got?.installed?.client_id) throw new Error('구글 연결 파일이 아닙니다. 유형을 데스크톱 앱으로 만든 뒤 받은 JSON 파일을 골라 주세요.');
    await api('POST', '/api/google/connect', { clientId: got.installed.client_id, clientSecret: got.installed.client_secret });
  }) });
  const pick = (why) => h('label', why, file);
  const out = (href, label) => h('a', { href, target: '_blank', rel: 'noopener' }, label);
  const go = (url, label) => h('div.actions.start', h('button', { onclick: () => window.open(url, '_blank', 'noopener') }, label));
  const draw = (link) => {
    const now = JSON.stringify([link.state, link.web, link.old]);
    if (now === state) return;
    state = now;
    guide.replaceChildren(...[
      link.state === 'login' && [h('p', '구글 로그인 화면에서 드라이브 읽기를 허용해 주세요.'), go(link.url, '로그인 화면 열기'),
        h('p.hint', '액세스가 차단되었다고 나오면 ', out('https://console.cloud.google.com/auth/audience', '대상'), '의 테스트 사용자에 내 이메일을 넣고 다시 로그인하세요.')],
      link.state === 'enable' && [h('p', '구글 화면에서 Google Drive API를 켜 주세요. 켜지면 저절로 이어지며 몇 분 걸릴 수 있습니다.'), go(link.url, 'API 켜는 화면 열기')],
      !['login', 'enable'].includes(link.state) && [
        h('p', '열린 구글 화면에서 쓰던 프로젝트를 고르고, 유형을 데스크톱 앱으로 만든 뒤 JSON을 다운로드하세요. 로그인 화면이 저절로 열립니다. 처음 한 번만 합니다.'),
        link.web && h('p.problem', '방금 받은 파일은 데스크톱 앱용이 아닙니다. 유형을 데스크톱 앱으로 골라 다시 만들어 주세요.'),
        link.old?.length > 0 && [h('p.hint', '전에 받아 둔 파일이 있으면 새로 만들지 않아도 됩니다.'), h('div.actions.start', link.old.map((f) => h('button', { title: f.name, onclick: () => {
          const tab = window.open('', '_blank');
          api('POST', '/api/google/use', { name: f.name }).then(({ url }) => { if (tab) tab.location = url; }, (error) => { tab?.close(); fail(error); });
        } }, `${f.project || f.name}로 로그인`)))],
        link.state !== 'looking' ? pick(link.state === 'late' ? '받은 파일을 찾지 못했습니다. 직접 골라 주세요.' : '다운로드 폴더를 볼 수 없습니다. 받은 파일을 직접 골라 주세요.')
          : h('details', h('summary', '넘어가지 않나요?'), pick('받은 JSON 파일')),
        h('p.hint', out(CREATE, '구글 화면 다시 열기'), ' · ', out(PERSONAL, '프로젝트가 없어요')),
      ],
    ].flat(3).filter(Boolean));
  };
  draw({ state: 'looking' });
  const box = modal('구글 연결', () => h('div.body.guide', guide));
  const alive = () => box.isConnected;
  box.addEventListener('close', () => { if (!gone) api('DELETE', '/api/google/expect').catch(() => {}); });
  api('POST', '/api/google/expect').then(() => linked(alive, draw)).then((ok) => {
    if (!ok) return;
    gone = true;
    document.body.append(document.getElementById('toast'));
    box.close(); box.remove();
    next();
  }).catch(fail);
}
