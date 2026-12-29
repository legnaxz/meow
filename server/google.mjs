import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_FILE } from './data.mjs';
import { readJson, writeJson } from './store.mjs';

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER = 'application/vnd.google-apps.folder';
const NATIVE = 'application/vnd.google-apps.';
const OFFICE = 'application/vnd.openxmlformats-officedocument.';
/** 구글 문서는 파일이 아니라서 바꿔서 받는다. text는 읽을 때, file은 복사할 때. */
const EXPORTS = {
  document: { text: ['text/markdown', '.md'], file: [`${OFFICE}wordprocessingml.document`, '.docx'] },
  spreadsheet: { text: ['text/csv', '.csv'], file: [`${OFFICE}spreadsheetml.sheet`, '.xlsx'] },
  presentation: { text: ['text/plain', '.txt'], file: [`${OFFICE}presentationml.presentation`, '.pptx'] },
  drawing: { text: ['image/png', '.png'], file: ['image/png', '.png'] },
};

/** 구글 드라이브 읽기. 사용자가 구글 개인 모드에서 만든 데스크톱 앱용 OAuth 클라이언트로 이 컴퓨터에서 직접 로그인한다. */
export class Google {
  constructor({ stateDir, urls = {}, fetch: get = fetch, downloads = path.join(os.homedir(), 'Downloads'), openUrl = openBrowser }) {
    Object.assign(this, { downloads, openUrl, link: { state: 'idle' } });
    this.file = path.join(stateDir, 'google.json');
    this.urls = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke', api: 'https://www.googleapis.com/drive/v3/', ...urls };
    this.fetch = get;
    this.saved = readJson(this.file, {});
    this.access = null;
    this.waiting = null;
    this.cache = new Map();
  }

  get connected() { return Boolean(this.saved.refresh) && !this.saved.problem && !this.saved.off; }
  view() { return { connected: this.connected, account: this.saved.account || null, problem: this.saved.problem || null, client: Boolean(this.saved.clientId), expires: this.saved.expires || null, publish: this.page('auth/audience') }; }

  /** 이 클라이언트가 들어 있는 구글 클라우드 프로젝트의 화면. 클라이언트 ID의 앞자리가 프로젝트 번호다. */
  page(where) {
    const project = /^(\d+)-/.exec(this.saved.clientId || '')?.[1];
    return `https://console.cloud.google.com/${where}${project ? `${where.includes('?') ? '&' : '?'}project=${project}` : ''}`;
  }
  save() { writeJson(this.file, this.saved); }

  /**
   * 구글에서 연결 파일을 받는 동안 다운로드 폴더를 본다. 지금부터 새로 생긴 구글 클라이언트 파일만 읽고,
   * 찾으면 바로 로그인 화면을 띄운다. 전에 받아 둔 파일은 이름만 알려 주고, 사용자가 고를 때만 쓴다.
   */
  expect(redirect, { every = 1000, limit = 10 * 60_000 } = {}) {
    const link = this.link = { state: 'looking' };
    const since = Date.now();
    const look = async () => {
      if (this.link !== link || link.state !== 'looking') return;
      if (Date.now() - since > limit) { link.state = 'late'; return; }
      try {
        const files = await clientFiles(this.downloads);
        if (this.link !== link || link.state !== 'looking') return;
        const fresh = files.filter((f) => f.at >= since - 1000);
        const client = fresh.find((f) => f.clientId);
        link.web = fresh.length > 0 && !client;
        link.old = files.filter((f) => f.clientId && !fresh.includes(f)).slice(0, 3).map(({ name, project }) => ({ name, project }));
        if (client) { const url = this.begin(client, redirect); this.openUrl(url); return; }
      } catch { if (this.link === link) link.state = 'blocked'; return; } // 맥에서 다운로드 폴더 접근을 허용하지 않은 때
      setTimeout(look, every).unref();
    };
    look();
  }

  /** 전에 받아 둔 연결 파일로 로그인한다. */
  async use(name, redirect) {
    const client = (await clientFiles(this.downloads)).find((f) => f.name === name && f.clientId);
    if (!client) throw new Error('연결 파일을 찾지 못했습니다.');
    return this.begin(client, redirect);
  }

  forget() { this.link = { state: 'idle' }; }

  /** 구글 로그인 화면의 주소를 만든다. 돌아올 때 state가 맞아야 받는다. */
  begin({ clientId, clientSecret }, redirect) {
    if (clientId) {
      if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId.trim())) throw new Error('클라이언트 ID는 .apps.googleusercontent.com으로 끝나야 합니다.');
      this.saved = { ...this.saved, clientId: clientId.trim(), clientSecret: String(clientSecret || '').trim() };
      this.save();
    }
    if (!this.saved.clientId) throw new Error('구글 연결 파일을 먼저 골라 주세요.');
    const verifier = crypto.randomBytes(48).toString('base64url');
    this.waiting = { state: crypto.randomBytes(24).toString('hex'), verifier, redirect, until: Date.now() + 10 * 60_000 };
    const url = `${this.urls.auth}?${new URLSearchParams({
      client_id: this.saved.clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent',
      state: this.waiting.state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`;
    this.link = { state: 'login', url };
    return url;
  }

  async finish(query) {
    const w = this.waiting;
    if (!w || w.until < Date.now() || query.get('state') !== w.state) throw new Error('로그인 요청이 만료되었습니다. meow에서 다시 연결해 주세요.');
    this.waiting = null;
    if (query.get('error') || !query.get('code')) throw new Error('구글에서 허용하지 않아 연결하지 않았습니다.');
    const made = await this.token({ grant_type: 'authorization_code', code: query.get('code'), redirect_uri: w.redirect, code_verifier: w.verifier });
    if (!made.refresh_token) throw new Error('구글이 계속 쓸 수 있는 토큰을 주지 않았습니다. 다시 연결해 주세요.');
    if (made.scope && !made.scope.split(' ').includes(SCOPE)) throw new Error('드라이브 읽기를 허용해야 연결할 수 있습니다.');
    // 테스트 상태인 프로젝트는 로그인이 끝나는 때를 함께 알려 준다.
    const expires = made.refresh_token_expires_in ? Date.now() + made.refresh_token_expires_in * 1000 : undefined;
    this.saved = { ...this.saved, refresh: made.refresh_token, problem: undefined, off: undefined, expires };
    this.access = { token: made.access_token, until: Date.now() + (made.expires_in - 60) * 1000 };
    this.cache.clear();
    this.save();
    return this.settle();
  }

  /** 로그인한 뒤 드라이브가 실제로 열리는지 본다. Drive API가 꺼져 있으면 켜는 화면의 주소를 돌려준다. */
  async settle() {
    try { this.saved.account = (await this.get('about', { fields: 'user(emailAddress)' })).user?.emailAddress || null; } catch (error) {
      if (error.code !== 'off') throw error;
      this.saved.off = true;
      this.save();
      this.link = { state: 'enable', url: this.page('flows/enableapi?apiid=drive.googleapis.com'), at: Date.now() };
      return this.link.url;
    }
    this.saved.off = undefined;
    this.save();
    this.link = { state: 'connected', expires: this.saved.expires };
    return null;
  }

  /** 화면이 연결을 기다리며 묻는다. API를 켜는 중이면 켜졌는지 다시 본다. */
  async progress() {
    if (this.link.state === 'enable' && Date.now() - this.link.at > 3000) { this.link.at = Date.now(); await this.settle().catch(() => {}); }
    return this.link;
  }

  async disconnect() {
    const { refresh } = this.saved;
    this.saved = { clientId: this.saved.clientId, clientSecret: this.saved.clientSecret };
    this.access = null;
    this.cache.clear();
    this.save();
    if (refresh) await this.fetch(this.urls.revoke, { method: 'POST', body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(8000) }).catch(() => {});
  }

  async token(fields) {
    const { clientId, clientSecret } = this.saved;
    const res = await this.fetch(this.urls.token, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), ...fields }), signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`구글 로그인에 실패했습니다: ${data.error_description || data.error || res.status}`), { code: data.error });
    return data;
  }

  async bearer() {
    if (!this.saved.refresh) throw new Error('구글 드라이브가 연결되어 있지 않습니다.');
    if (this.access?.until > Date.now()) return this.access.token;
    try {
      const made = await this.token({ grant_type: 'refresh_token', refresh_token: this.saved.refresh });
      this.access = { token: made.access_token, until: Date.now() + (made.expires_in - 60) * 1000 };
    } catch (error) {
      if (error.code !== 'invalid_grant') throw error;
      this.saved.problem = '구글 로그인이 만료되었습니다. 다시 연결해 주세요.';
      this.save();
      throw new Error(this.saved.problem);
    }
    return this.access.token;
  }

  async get(route, query, raw = false) {
    const res = await this.fetch(`${this.urls.api}${route}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${await this.bearer()}` }, signal: AbortSignal.timeout(raw ? 120000 : 20000) });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.error?.errors?.some((e) => e.reason === 'accessNotConfigured')) throw Object.assign(new Error('구글 프로젝트에서 Google Drive API가 꺼져 있습니다. 구글을 다시 연결해 주세요.'), { code: 'off' });
      throw new Error(`구글 드라이브가 거절했습니다: ${data.error?.message || res.status}`);
    }
    if (!raw) return res.json();
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) { size += chunk.length; if (size > MAX_FILE) throw new Error('파일이 너무 큽니다.'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }

  /** 폴더 하나의 자식. 바로 가기는 허용한 폴더 밖으로 나갈 수 있어 뺀다. */
  async children(id, only = '') {
    const key = `${id} ${only}`;
    const hit = this.cache.get(key);
    if (hit?.until > Date.now()) return hit.files;
    const files = [];
    let pageToken;
    do {
      const page = await this.get('files', { q: `'${id}' in parents and trashed = false${only}`, fields: 'nextPageToken,files(id,name,mimeType,size)', orderBy: 'folder,name', pageSize: '500', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}) });
      files.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken && files.length < 2000);
    const used = new Set();
    const named = files.filter((f) => f.mimeType !== `${NATIVE}shortcut`).map((f) => {
      const base = f.name.replace(/[/\\\u0000-\u001f]/g, '_');
      let name = base;
      for (let n = 2; used.has(name); n++) name = `${base} (${n})`; // 드라이브는 같은 이름을 여러 개 둘 수 있다
      used.add(name);
      return { id: f.id, name, mimeType: f.mimeType, folder: f.mimeType === FOLDER, size: Number(f.size) || 0 };
    }).filter((f) => f.name && !f.name.startsWith('.'));
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(key, { until: Date.now() + 60_000, files: named });
    return named;
  }

  async folders(id = 'root') { return (await this.children(id, ` and mimeType = '${FOLDER}'`)).map(({ id: at, name }) => ({ id: at, name })); }

  /** 이름을 한 단계씩 따라간다. 그래서 허용한 폴더 밖의 파일은 가리킬 수 없다. */
  async walk(root, at) {
    let here = { id: root, folder: true };
    for (const name of at) {
      const next = here.folder && (await this.children(here.id)).find((f) => f.name === name || f.name.normalize('NFC') === name.normalize('NFC'));
      if (!next) throw new Error('파일이나 폴더가 없습니다.');
      here = next;
    }
    return here;
  }

  async list(root, at) {
    const dir = await this.walk(root, at);
    if (!dir.folder) throw new Error('폴더가 아닙니다.');
    const all = await this.children(dir.id);
    return { entries: all.slice(0, 1000).map(({ name, folder, size }) => ({ name, folder, size })), cut: all.length > 1000 };
  }

  async read(root, at, how = 'file') {
    const file = await this.walk(root, at);
    if (file.folder) throw new Error('파일이 아닙니다.');
    if (!file.mimeType.startsWith(NATIVE)) return { bytes: await this.get(`files/${file.id}`, { alt: 'media', supportsAllDrives: 'true' }, true), name: file.name };
    const as = EXPORTS[file.mimeType.slice(NATIVE.length)]?.[how];
    if (!as) throw new Error('이 종류의 구글 문서는 읽을 수 없습니다.');
    return { bytes: await this.get(`files/${file.id}/export`, { mimeType: as[0] }, true), name: file.name + as[1] };
  }

}

/** 다운로드 폴더에 있는 구글 클라이언트 파일. 새것부터. 데스크톱 앱용이 아니면 clientId가 없다. */
async function clientFiles(dir) {
  const out = [];
  for (const name of await fs.readdir(dir)) {
    if (!/^client_secret.*\.json$/i.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > 20_000) continue;
      const { installed, web } = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!installed?.client_id && !web) continue;
      out.push({ name, at: Math.max(stat.mtimeMs, stat.birthtimeMs), project: String(installed?.project_id || ''), clientId: installed?.client_id, clientSecret: installed?.client_secret });
    } catch { /* 아직 다 받지 못했거나 다른 파일이다 */ }
  }
  return out.sort((x, y) => y.at - x.at);
}

function openBrowser(url) {
  const opener = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
  opener.on('error', () => {}); // 열지 못하면 화면의 로그인 버튼을 쓴다
  opener.unref();
}
