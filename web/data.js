import { act, api, h, toast } from './dom.js';
import { addFolder, connectGoogle, openDevices, pickDrive } from './devices.js';

let panel = null; // 한 부서의 화면을 계속 쓴다. 새 소식마다 다시 만들면 고르던 자리가 사라진다.

/** 부서가 읽을 자료를 고르는 칸. */
export function dataPanel(dept, state) {
  if (panel?.id !== dept.id) panel = build(dept.id);
  const stamp = JSON.stringify([dept.data, state.devices]);
  if (panel.stamp !== stamp) { panel.stamp = stamp; panel.dept = dept; panel.load(); }
  return panel.root;
}

function build(id) {
  const list = h('div', h('p.hint', '불러오는 중입니다.'));
  const me = { id, root: h('div.connect', h('p.hint', '고른 자료를 이 탭의 모든 세션이 다음 턴부터 읽을 수 있습니다. 읽기만 하고 원본은 고치지 않습니다.'), list) };
  const save = async (keys) => { await api('POST', `/api/depts/${id}/data`, { keys }); };
  const add = async (key) => { await save([...me.dept.data.map((d) => d.key), key]); toast('이 부서의 자료에 넣었습니다.'); };
  me.load = async () => {
    let info;
    try { info = await api('GET', '/api/devices'); } catch (error) { list.replaceChildren(h('p.problem', error.message)); return; }
    const on = new Set(me.dept.data.map((d) => d.key));
    const all = [...info.sources, ...me.dept.data.filter((d) => d.gone)];
    const group = (type, title, empty, ...buttons) => {
      const rows = all.filter((s) => s.type === type);
      return h('section', h('h3', title),
        rows.map((s) => h('label.source-pick', h('input', { type: 'checkbox', checked: on.has(s.key), onchange: act(async (e) => {
          e.target.checked ? on.add(s.key) : on.delete(s.key);
          try { await save([...on]); } catch (error) { me.load(); throw error; }
        }) }), h('span', h('b', s.name), h('small', s.gone ? '허용 목록에서 빠졌습니다' : [type === 'device' && s.where, type === 'local' && s.path, !s.online && (type === 'device' ? '오프라인' : '지금은 쓸 수 없음')].filter(Boolean).join(' · '))))),
        !rows.length && h('p.hint', empty), h('div.actions.start', buttons));
    };
    list.replaceChildren(
      group('local', '이 컴퓨터', '허용한 폴더가 없습니다.', info.me.owner && h('button', { onclick: () => addFolder(me.dept.cwd, add) }, '폴더 추가')),
      group('drive', '구글 드라이브', info.google.connected ? '허용한 폴더가 없습니다.' : '구글 드라이브가 연결되어 있지 않습니다.', info.me.owner && h('button', { onclick: () => (info.google.connected ? pickDrive(add) : connectGoogle(info.google, add, me.load)) }, info.google.connected ? '드라이브 폴더 추가' : '구글 연결하기')),
      group('device', '페어링된 컴퓨터', '다른 컴퓨터가 공유한 폴더가 없습니다.', h('button', { onclick: openDevices }, '기기 보기')));
  };
  return me;
}
