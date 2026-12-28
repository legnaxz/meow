#!/usr/bin/env node
// 테스트용 가짜 agy. 문서에 나온 stream-json 이벤트를 내고, 입력이 결과보다 먼저 닫히면 실패한다.
import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline';

const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.6.3'); process.exit(0); }
if (args[0] === '--help') { console.error('--settings --input-format'); process.exit(0); }
if (args[0] === 'models') { console.log('gemini-4-neon-low           Gemini Neon (Low)\ngemini-4-neon-xhigh         Gemini Neon (XHigh)\ngemini-pro-orchestrator     Orchestrator'); process.exit(0); }
const arg = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const id = arg('--conversation') || crypto.randomUUID();
const out = (event) => console.log(JSON.stringify(event));
let ended = false;
const input = readline.createInterface({ input: process.stdin });
input.on('close', () => process.exit(ended ? 0 : 1));
input.once('line', (line) => {
  const { event, message } = JSON.parse(line);
  if (event !== 'user') process.exit(1);
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ engine: 'agy', args, input: message.content, session: id })}\n`);
  out({ event: 'init', conversation_id: id, init: { cwd: process.cwd(), tools: [], permission_mode: 'accept-edits' } });
  const step = (step_index, state, rest) => out({ event: 'step_update', step_update: { conversation_id: id, step_index, state, ...rest } });
  const tool = { step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: `${process.cwd()}/plan.md` } } };
  setTimeout(() => {
    fs.writeFileSync('plan.md', '# 범위\n');
    step(1, 'ACTIVE', tool);
    step(1, 'DONE', tool);
    step(2, 'ACTIVE', { step_type: 'agent_response', text_delta: '범위를 ' });
    step(2, 'DONE', { step_type: 'agent_response', text_delta: '정리했습니다.' });
    ended = true;
    out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: '범위를 정리했습니다.', num_turns: 1 } });
  }, Number(process.env.FAKE_DELAY || 10));
});
