#!/usr/bin/env node
// 테스트용: 종료 신호를 무시하고, 똑같이 고집스러운 자식까지 띄우는 가짜 claude.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.0.0 (fake)'); process.exit(0); }
if (args.includes('--help')) process.exit(0);
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setTimeout(() => {}, 60000)"], { stdio: ['ignore', 'pipe', 'inherit'] });
child.stdout.once('data', () => fs.writeFileSync(process.env.FAKE_PIDS, JSON.stringify([process.pid, child.pid])));
setTimeout(() => {}, 60000);
