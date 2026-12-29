#!/usr/bin/env node
// Vercel CLI 69.10의 답 모양을 흉내 낸다. 프로젝트와 부른 명령은 FAKE_LOG 폴더에 남는다.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const home = process.env.FAKE_LOG;
fs.mkdirSync(home, { recursive: true });
fs.appendFileSync(path.join(home, 'vercel.log'), `${JSON.stringify(args)}\n`);
const has = (name) => fs.existsSync(path.join(home, name));
const put = (name, text = '') => fs.writeFileSync(path.join(home, name), text);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const answer = (value, code = 0) => { console.log(JSON.stringify(value, null, 2)); process.exit(code); };
const project = option('--project');

if (args.includes('--help')) { console.log('  --dry   Inspect the detected framework preset'); process.exit(0); }
if (args[0] === 'login') {
  console.error('\n  Visit https://vercel.com/oauth/device?user_code=WXYZ-1234\n');
  while (!has('approve-vercel')) await new Promise((r) => setTimeout(r, 20));
  put('vercel-user');
  process.exit(0);
}
if (!has('vercel-user')) {
  if (args[0] === 'whoami') answer({ loggedIn: false, linkedProject: null }, 1);
  console.error('Error: No existing credentials found.');
  process.exit(1);
}
if (args[0] === 'whoami') answer({ team: null, username: 'nyang', teams: [{ id: 'team_1', slug: 'cats', name: '고양이 팀' }, ...(has('two-teams') ? [{ id: 'team_2', slug: 'dogs', name: '강아지 팀' }] : [])] });
if (args[0] === 'project') { put(`project-${args[2]}`); process.exit(0); }
if (args[0] === 'git' && args[1] === 'disconnect') process.exit(0);
if (!has(`project-${project}`)) answer({ status: 'error', reason: 'project_not_found', message: `Project "${project}" was not found in the current scope (cats).` }, 1);
if (args[0] === 'git') {
  if (has('app-installed')) process.exit(0);
  answer({ status: 'error', reason: 'api_error', message: 'Failed to connect.', userActionRequired: true, data: { remoteMessage: 'To link a GitHub repository, you need to install the GitHub integration first.', ctaUrl: 'https://github.com/apps/vercel' } }, 1);
}
if (args.includes('--dry')) {
  // 진짜처럼 .gitignore는 보지 않고 .vercelignore와 기본 목록만 뺀다.
  const out = ['.git', 'node_modules', '.gitignore', '.env.local', '.vercel', ...(fs.existsSync('.vercelignore') ? fs.readFileSync('.vercelignore', 'utf8').split('\n').filter(Boolean).map((l) => l.replace(/^\/|\/$/g, '')) : [])];
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir || '.', { withFileTypes: true })) { const p = dir ? `${dir}/${e.name}` : e.name; if (out.includes(p)) continue; if (e.isDirectory()) walk(p); else files.push({ path: p, size: fs.statSync(p).size }); } };
  walk('');
  const top = [...new Set(files.map((f) => f.path.split('/')[0]))];
  answer({ framework: { name: 'Other', slug: null }, fileCount: files.length, totalSize: files.reduce((n, f) => n + f.size, 0), directories: top.map((p) => ({ path: p, fileCount: files.filter((f) => f.path.split('/')[0] === p).length })), files });
}
if (has('break-build')) answer({ status: 'error', reason: 'deploy_failed', message: 'Command "npm run build" exited with 1' }, 1);
const real = args.includes('--prod') || !has('deployed');
put('deployed');
answer({ status: 'ok', deployment: { id: 'dpl_1', url: `https://${project}-abc.vercel.app`, ...(real ? { productionUrl: `https://${project}.vercel.app` } : {}), inspectorUrl: `https://vercel.com/cats/${project}/1`, readyState: 'READY', target: real ? 'production' : 'preview' } });
