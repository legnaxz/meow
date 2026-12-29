#!/usr/bin/env node
// gh 2.89의 말을 흉내 낸다. 로그인 상태와 부른 명령은 FAKE_LOG 폴더에 남는다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const home = process.env.FAKE_LOG;
fs.mkdirSync(home, { recursive: true });
fs.appendFileSync(path.join(home, 'gh.log'), `${JSON.stringify(args)}\n`);
const file = path.join(home, 'gh-user');
const user = fs.existsSync(file) && fs.readFileSync(file, 'utf8');
const die = (message) => { console.error(message); process.exit(1); };
const has = (name) => fs.existsSync(path.join(home, name));

if (args[0] === 'auth' && args[1] === 'login') {
  console.error('\n! First copy your one-time code: AB12-CD34');
  console.error('Open this URL to continue in your web browser: https://github.com/login/device');
  while (!has('approve-gh')) await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file, 'nyang');
  console.error('✓ Authentication complete.\n✓ Logged in as nyang');
} else if (args[0] === 'auth') { /* setup-git */
} else if (!user) die('To get started with GitHub CLI, please run:  gh auth login');
else if (args[1] === 'user') console.log(user);
else if (args[0] === 'api') console.log(JSON.stringify([{ full_name: `${user}/shop` }, { full_name: `${user}/taken` }]));
else if (args[1] === 'create') { if (args[2].endsWith('/taken')) die('GraphQL: Name already exists on this account (createRepository)'); console.log(`https://github.com/${args[2]}`); }
else if (args[1] === 'clone') { execFileSync('git', ['init', '-q', args[3]]); execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${args[2]}.git`], { cwd: args[3] }); }
else die('unknown command');
