#!/usr/bin/env node
// 테스트용 가짜 aside. 받은 인자를 남기고, repl 코드를 가짜 페이지에서 실제로 돌린다.
import fs from 'node:fs';
import vm from 'node:vm';

const args = process.argv.slice(2);
if (process.env.FAKE_ASIDE_LOG) fs.appendFileSync(process.env.FAKE_ASIDE_LOG, `${JSON.stringify(args)}\n`);
if (args.join(' ') === 'host profiles --json') { console.log(JSON.stringify({ host: { id: 'local', name: '내 컴퓨터' }, profiles: [{ id: 'p1', name: '평소' }, { id: 'p2', name: '리서치' }] })); process.exit(0); }
if (args[0] !== '--profile' || args[2] !== 'repl') { console.error('unknown command'); process.exit(2); }
const openTab = async (url) => ({ evaluate: async (fn, arg) => vm.runInNewContext(`(${fn})(arg)`, {
  arg, location: { href: url.includes('moved') ? 'http://127.0.0.1/admin' : url },
  document: { title: '가짜 페이지', body: { innerText: '가'.repeat(25000) }, querySelectorAll: () => [{ href: 'https://example.com/next', innerText: ' 다음\n글 ' }] },
}) });
await vm.runInNewContext(`(async () => { ${args[3]} })()`, { openTab, closeTab: async () => console.log('closed'), console });
