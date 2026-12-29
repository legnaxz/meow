const $ = (id) => document.getElementById(id);
const agent = navigator.userAgent;
const kind = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh/, navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']].find(([re]) => re.test(agent))?.[1] || '기기';
const browser = [[/Edg\//, 'Edge'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']].find(([re]) => re.test(agent))?.[1];
$('name').value = browser ? `${kind} ${browser}` : kind;
// 코드는 주소의 # 뒤에 있어 서버 기록에 남지 않는다. 읽은 뒤 주소창에서도 지운다.
$('code').value = decodeURIComponent(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
($('code').value ? $('go') : $('code')).focus();

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('go').disabled = true;
  $('note').textContent = '';
  try {
    const res = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'browser', code: $('code').value, name: $('name').value }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    location.replace('/');
  } catch (error) { $('note').textContent = error instanceof TypeError ? 'meow에 연결하지 못했습니다. 원래 컴퓨터가 켜져 있는지 확인해 주세요.' : error.message; $('go').disabled = false; }
});
