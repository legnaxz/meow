// 누가 부르는지 가린다: 접속 링크로 연 주인, 페어링한 기기, 자료를 읽는 팀원 세션.
import crypto from 'node:crypto';

export const OWNER_ONLY = 'meow가 켜져 있는 컴퓨터에서 접속 링크로 연 화면에서만 할 수 있습니다.';
// 페어링하기 전에도 열리는 화면. 여기에는 회사나 부서의 내용이 없다.
export const OPEN_FILES = new Set(['/pair.html', '/pair.js', '/style.css', '/connect.css', '/theme.js', '/fonts/PretendardVariable.woff2']);

export function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export class Access {
  constructor({ config, devices, tailnet }) {
    Object.assign(this, { config, devices, tailnet });
    this.secret = crypto.randomBytes(32);
    this.hosts = new Set(['127.0.0.1', 'localhost', '[::1]', ...config.allowedHosts]);
  }

  /** 이 컴퓨터에서 연 주소인가. 아니면 다른 기기가 Tailscale 주소로 연 것이다. */
  isHere(req) { return this.hosts.has(hostName(req)); }

  canServe(req) { return this.isHere(req) || Boolean(this.tailnet.info.url && hostName(req) === new URL(this.tailnet.info.url).hostname); }

  isOwner(token) { return same(token || '', this.config.token); }

  /** 쿠키나 Bearer 토큰으로 주인 또는 기기를 찾는다. */
  who(req) {
    const token = /(?:^|;\s*)meow=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] || bearerOf(req);
    const owner = this.isOwner(token);
    return { owner, device: owner ? null : this.devices.who(token) };
  }

  cookie(req, token) { return `meow=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${/^https/.test(req.headers['x-forwarded-proto'] || '') ? '; Secure' : ''}`; }

  dataKey(dept, role) { return crypto.createHmac('sha256', this.secret).update(`data ${dept} ${role}`).digest('hex'); }
}

export const bearerOf = (req) => /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
const hostName = (req) => String(req.headers.host || '').replace(/:\d+$/, '');
