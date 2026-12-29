import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from './store.mjs';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTWXYZ'; // 0과 O, 1과 I처럼 헷갈리는 글자는 뺐다
const CODE_MS = 10 * 60_000;
const SEEN_MS = 70_000;
const TRIES = 5;

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');
const clean = (code) => String(code || '').toUpperCase().replace(new RegExp(`[^${ALPHABET}]`, 'g'), '');
export const nameFrom = (value) => String(value || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);

/**
 * 페어링된 기기. devices.json에는 토큰의 지문만 남긴다.
 *  browser  이 meow의 화면을 여는 휴대폰이나 다른 브라우저
 *  machine  meow가 켜져 있는 다른 컴퓨터. 서로 허용한 폴더만 읽는다. 상대에게 보낼 토큰(token)은 그대로 둔다.
 */
export class Devices {
  constructor({ stateDir, onChange = () => {}, now = Date.now, fetch: get = fetch }) {
    this.file = path.join(stateDir, 'devices.json');
    this.now = now;
    this.fetch = get;
    this.onChange = onChange;
    const saved = readJson(this.file, {});
    this.me = saved.me || { id: `m_${crypto.randomBytes(8).toString('hex')}`, name: nameFrom(os.hostname().replace(/\.(local|lan)$/, '')) || '이 컴퓨터' };
    this.list = Array.isArray(saved.devices) ? saved.devices : [];
    this.pending = null;
    this.live = new Map(); // 기기 → 열어 둔 화면 수
    this.peers = new Map(); // 컴퓨터 → 마지막으로 물어본 결과 { ok, shares, problem }
    this.claims = [];
    if (!saved.me) this.save();
  }

  save() { writeJson(this.file, { me: this.me, devices: this.list }); }
  find(id) { return this.list.find((d) => d.id === id); }

  rename(id, value) {
    const name = nameFrom(value);
    if (!name) throw new Error('기기 이름을 적어 주세요.');
    const target = id === this.me.id ? this.me : this.find(id);
    if (!target) throw new Error('기기를 찾지 못했습니다.');
    target.name = name;
    this.save();
  }

  // ── 페어링 코드 ─────────────────────────────────

  /** 코드 하나로 한 기기만 붙는다. 새로 만들면 앞의 코드는 못 쓴다. */
  issue(kind) {
    const code = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    this.pending = { kind: kind === 'machine' ? 'machine' : 'browser', digest: hash(code), until: this.now() + CODE_MS, tries: TRIES };
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, kind: this.pending.kind, until: this.pending.until };
  }

  cancel() { this.pending = null; }

  spend(code, kind) {
    const now = this.now();
    this.claims = this.claims.filter((at) => now - at < 60_000);
    if (this.claims.length >= 10) throw new Error('너무 여러 번 시도했습니다. 1분 뒤에 다시 해 주세요.');
    this.claims.push(now);
    const p = this.pending;
    if (!p || p.until < now) { this.pending = null; throw new Error('쓸 수 있는 코드가 없습니다. 원래 컴퓨터에서 새 코드를 만들어 주세요.'); }
    if (hash(clean(code)) !== p.digest) {
      p.tries -= 1;
      if (p.tries <= 0) this.pending = null;
      throw new Error(p.tries > 0 ? `코드가 맞지 않습니다. ${p.tries}번 더 해 볼 수 있습니다.` : '코드를 여러 번 틀려 없앴습니다. 새 코드를 만들어 주세요.');
    }
    if (p.kind !== kind) throw new Error(p.kind === 'machine' ? '이 코드는 다른 컴퓨터의 meow를 잇는 코드입니다. 휴대폰이나 브라우저용 코드를 만들어 주세요.' : '이 코드는 휴대폰이나 브라우저용입니다. 컴퓨터용 코드를 만들어 주세요.');
    this.pending = null;
  }

  claimBrowser({ code, name }) {
    this.spend(code, 'browser');
    const token = newToken();
    const device = { id: `b_${crypto.randomBytes(8).toString('hex')}`, kind: 'browser', name: nameFrom(name) || '이름 없는 기기', tokenHash: hash(token), createdAt: this.now(), lastSeenAt: this.now() };
    this.add(device);
    return { token, device };
  }

  /** 다른 컴퓨터가 우리 코드를 냈다. 토큰을 서로 하나씩 갖는다. */
  claimMachine({ code, id, name, url, token: outbound }) {
    if (!/^m_[0-9a-f]{16}$/.test(id) || (outbound && !/^[0-9a-f]{64}$/.test(outbound))) throw new Error('기기 정보가 올바르지 않습니다.');
    if (id === this.me.id) throw new Error('자기 자신과는 페어링할 수 없습니다.');
    const address = url ? peerUrl(url) : null;
    this.spend(code, 'machine');
    const token = newToken();
    this.add({ id, kind: 'machine', name: nameFrom(name) || '다른 컴퓨터', tokenHash: hash(token), url: address, token: address ? outbound : null, createdAt: this.now(), lastSeenAt: this.now() });
    return { id: this.me.id, name: this.me.name, token };
  }

  /** 다른 컴퓨터에서 만든 코드로 이 컴퓨터를 잇는다. */
  async connect({ url, code, publicUrl }) {
    const address = peerUrl(url);
    const inbound = newToken();
    const made = await this.ask(address, '/api/pair', { method: 'POST', body: { kind: 'machine', code, id: this.me.id, name: this.me.name, url: publicUrl || null, token: inbound } });
    if (!/^m_[0-9a-f]{16}$/.test(made.id) || !/^[0-9a-f]{64}$/.test(made.token)) throw new Error('그 주소의 meow가 알 수 없는 답을 보냈습니다. 두 컴퓨터의 meow를 모두 업데이트해 주세요.');
    if (made.id === this.me.id) throw new Error('자기 자신과는 페어링할 수 없습니다.');
    const device = { id: made.id, kind: 'machine', name: nameFrom(made.name) || '다른 컴퓨터', tokenHash: hash(inbound), url: address, token: made.token, createdAt: this.now(), lastSeenAt: this.now() };
    this.add(device);
    await this.poll(device);
    return device;
  }

  add(device) {
    this.list = [...this.list.filter((d) => d.id !== device.id), device];
    this.save();
    this.onChange();
  }

  remove(id, { tell = true } = {}) {
    const device = this.find(id);
    if (!device) throw new Error('기기를 찾지 못했습니다.');
    this.list = this.list.filter((d) => d !== device);
    this.peers.delete(id);
    this.save();
    this.onChange();
    if (tell && device.token) this.ask(device.url, '/peer/v1/link', { method: 'DELETE', token: device.token }).catch(() => {}); // 꺼져 있으면 상대 목록에는 오프라인으로 남는다
    return device;
  }

  // ── 확인과 온라인 표시 ─────────────────────────

  who(token) {
    if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
    const digest = Buffer.from(hash(token));
    return this.list.find((d) => { const b = Buffer.from(String(d.tokenHash)); return b.length === digest.length && crypto.timingSafeEqual(b, digest); }) || null;
  }

  seen(device) {
    const before = device.lastSeenAt || 0;
    device.lastSeenAt = this.now();
    if (device.lastSeenAt - before > 30_000) { this.save(); this.onChange(); }
  }

  opened(id, step) {
    const before = this.live.get(id) || 0;
    const n = Math.max(0, before + step);
    this.live.set(id, n);
    const device = this.find(id);
    if (!device || Boolean(before) === Boolean(n)) return;
    device.lastSeenAt = this.now();
    this.save();
    this.onChange();
  }

  online(d) {
    if (d.kind === 'browser') return (this.live.get(d.id) || 0) > 0;
    return d.token ? Boolean(this.peers.get(d.id)?.ok) : this.now() - (d.lastSeenAt || 0) < SEEN_MS;
  }

  view() {
    return this.list.slice().sort((a, b) => a.createdAt - b.createdAt).map((d) => {
      const peer = this.peers.get(d.id);
      return { id: d.id, kind: d.kind, name: d.name, online: this.online(d), createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, url: d.url || null, shares: d.shares || [], reachable: d.kind === 'machine' && Boolean(d.token), problem: peer?.ok === false ? peer.problem : null };
    });
  }

  // ── 다른 컴퓨터에 묻기 ──────────────────────────

  async ask(base, route, { method = 'GET', body, token, raw = false, ms = 8000, max = 0 } = {}) {
    let res;
    try {
      res = await this.fetch(new URL(route, base), {
        method, redirect: 'error', signal: AbortSignal.timeout(ms),
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body),
      });
    } catch (error) { throw Object.assign(new Error(error.name === 'TimeoutError' ? '그 컴퓨터가 답하지 않습니다.' : '그 컴퓨터에 연결하지 못했습니다. 주소와 전원을 확인해 주세요.'), { offline: true }); }
    const gone = () => Object.assign(new Error('그 컴퓨터의 meow가 꺼져 있거나 답하지 않습니다.'), { offline: true });
    if (res.status >= 502 && res.status <= 504) { await res.body?.cancel().catch(() => {}); throw gone(); } // Tailscale은 열려 있고 meow만 꺼졌을 때
    if (raw && res.ok) return { bytes: await readUpTo(res, max), headers: res.headers };
    let data;
    try { data = JSON.parse(String(await readUpTo(res, 5_000_000)) || '{}'); } catch { throw gone(); }
    if (!res.ok) throw Object.assign(new Error(data.error || `그 컴퓨터가 거절했습니다 (${res.status}).`), { status: res.status });
    return data;
  }

  /** 페어링된 컴퓨터 하나에 묻는다. */
  peer(id, route, options) {
    const device = this.find(id);
    if (!device) throw new Error('페어링이 끊긴 컴퓨터입니다.');
    if (!device.token) throw new Error(`${device.name}은(는) 다른 기기의 접속을 열지 않아 폴더를 볼 수 없습니다.`);
    return this.ask(device.url, route, { ...options, token: device.token });
  }

  async poll(device) {
    const before = JSON.stringify([this.peers.get(device.id), device.shares, device.name]);
    try {
      const hello = await this.peer(device.id, '/peer/v1/hello', { ms: 5000 });
      this.peers.set(device.id, { ok: true });
      device.shares = (Array.isArray(hello.shares) ? hello.shares : []).filter((s) => /^s_[0-9a-f]+$/.test(s?.id)).slice(0, 200).map((s) => ({ id: s.id, name: nameFrom(s.name) }));
      device.name = nameFrom(hello.name) || device.name;
      device.lastSeenAt = this.now();
    } catch (error) {
      this.peers.set(device.id, { ok: false, problem: error.status === 401 ? '상대 컴퓨터에서 페어링을 끊었습니다.' : error.offline ? null : error.message });
    }
    if (this.find(device.id) && before !== JSON.stringify([this.peers.get(device.id), device.shares, device.name])) { this.save(); this.onChange(); }
  }

  pollAll() { return Promise.all(this.list.filter((d) => d.kind === 'machine' && d.token).map((d) => this.poll(d))); }
}

async function readUpTo(res, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body || []) {
    size += chunk.length;
    if (size > max) throw new Error('파일이 너무 큽니다.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 토큰이 평문으로 나가지 않게 https만 받는다. 이 컴퓨터와 Tailscale 안의 주소는 http도 된다. */
export function peerUrl(value) {
  const raw = String(value || '').trim();
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { throw new Error('주소를 확인해 주세요. 예: https://내맥.tailnet.ts.net:8477'); }
  const host = url.hostname;
  const safe = host === 'localhost' || host === '[::1]' || host.endsWith('.ts.net') || (net.isIPv4(host) && /^(127\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host));
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && safe))) throw new Error('https로 시작하는 주소를 적어 주세요.');
  return url.origin;
}
