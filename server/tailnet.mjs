import { execFile } from 'node:child_process';
import fs from 'node:fs';

const DOOR = 8477; // 443은 collie 같은 다른 도구가 쓰고 있을 수 있어 비켜 간다
const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/** 이 컴퓨터를 다른 기기에서 여는 주소. Tailscale 안에서만 열리고 인터넷에는 공개되지 않는다. */
export class Tailnet {
  constructor({ PATH = process.env.PATH, publicUrl = null, bin } = {}) {
    this.env = { ...process.env, PATH };
    this.bin = bin === undefined ? null : bin;
    this.search = bin === undefined ? PATH : null;
    this.publicUrl = publicUrl; // MEOW_PUBLIC_URL을 정했으면 Tailscale을 보지 않는다
    this.info = { state: 'unknown', url: publicUrl };
  }

  run(args, timeout = 6000) {
    return new Promise((resolve) => {
      const child = execFile(this.bin, args, { env: this.env, timeout }, (error, stdout, stderr) => resolve({ ok: !error, stdout, said: `${stderr}${stdout}`.trim() }));
      child.stdin?.end();
    });
  }

  async refresh(port) {
    if (this.publicUrl) return (this.info = { state: 'open', url: this.publicUrl, fixed: true });
    if (this.search) this.bin = this.search.split(':').map((d) => `${d}/tailscale`).find((f) => fs.existsSync(f)) || (fs.existsSync(APP) ? APP : null);
    if (!this.bin) return (this.info = { state: 'missing', url: null });
    const status = parse((await this.run(['status', '--json'])).stdout);
    const host = String(status?.Self?.DNSName || '').replace(/\.$/, '');
    if (status?.BackendState !== 'Running' || !host) return (this.info = { state: 'off', url: null });
    const serve = parse((await this.run(['serve', 'status', '--json'])).stdout) || {};
    const ours = Object.entries(serve.Web || {}).find(([, site]) => site?.Handlers?.['/']?.Proxy === `http://127.0.0.1:${port}`);
    if (ours) {
      const [name, at] = [ours[0].replace(/:\d+$/, ''), /:(\d+)$/.exec(ours[0])?.[1]];
      const secure = serve.TCP?.[at]?.HTTPS !== false && !serve.TCP?.[at]?.HTTP;
      return (this.info = { state: 'open', url: `${secure ? 'https' : 'http'}://${name}${at === (secure ? '443' : '80') ? '' : `:${at}`}`, host: name, ours: at === String(DOOR) });
    }
    return (this.info = { state: status.CertDomains?.length ? 'closed' : 'no-https', url: null, taken: Boolean(serve.TCP?.[DOOR]) });
  }

  async open(port) {
    const now = await this.refresh(port);
    if (now.state === 'open') return now;
    if (now.state === 'missing') throw new Error('Tailscale이 없습니다. 먼저 설치하고 로그인해 주세요.');
    if (now.state === 'off') throw new Error('Tailscale이 꺼져 있거나 로그인되어 있지 않습니다.');
    if (now.state === 'no-https') throw new Error('Tailscale 관리 화면의 DNS에서 HTTPS Certificates를 켜야 합니다.');
    if (now.taken) throw new Error(`Tailscale의 ${DOOR} 포트를 이미 다른 서비스가 쓰고 있습니다.`);
    const made = await this.run(['serve', '--bg', `--https=${DOOR}`, `http://127.0.0.1:${port}`], 20000);
    const after = await this.refresh(port);
    if (after.state !== 'open') throw new Error(`Tailscale에서 열지 못했습니다: ${made.said.slice(-400) || '알 수 없는 오류'}`);
    return after;
  }

  /** 우리가 연 포트만 닫는다. */
  async close(port) {
    if (!(await this.refresh(port)).ours) throw new Error('meow가 연 접속이 아니어서 닫지 않았습니다. tailscale serve status에서 확인해 주세요.');
    const done = await this.run(['serve', `--https=${DOOR}`, 'off'], 20000);
    if ((await this.refresh(port)).state === 'open') throw new Error(`닫지 못했습니다: ${done.said.slice(-400)}`);
    return this.info;
  }
}

function parse(text) { try { return JSON.parse(text); } catch { return null; } }
