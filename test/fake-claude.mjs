#!/usr/bin/env node
// 테스트용 가짜 claude. 실제 CLI와 같은 stream-json을 내고, 받은 인자를 FAKE_LOG에 남긴다.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.0.0 (fake)'); process.exit(0); }
if (args.includes('--help')) { console.log('--system-prompt-snapshot --permission-prompts'); process.exit(0); }
const arg = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const input = fs.readFileSync(0, 'utf8');
const system = arg('--append-system-prompt') || '';
const session = arg('--resume') || arg('--session-id');
const isMaster = system.includes('너는 이 부서를 지휘한다');
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ args, cwd: process.cwd(), input, system, session, isMaster, resumed: Boolean(arg('--resume')) })}\n`);
const out = (event) => console.log(JSON.stringify(event));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const delay = Number(process.env.FAKE_DELAY || 10);

if (input.includes('세션없음') && arg('--resume')) { console.error('No conversation found with session ID'); process.exit(1); }
if (process.env.CLAUDE_CONFIG_DIR) {
  const dir = `${process.env.CLAUDE_CONFIG_DIR}/projects/${process.cwd().replace(/[^a-zA-Z0-9]/g, '-')}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(`${dir}/${session}.jsonl`, `${JSON.stringify({ sessionId: session, input: input.slice(0, 80) })}\n`);
}
out({ type: 'system', subtype: 'init', session_id: session, model: 'fake', skills: [] });
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const tool = (name, input_) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: input_ }] } });
const block = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

let text;
if (isMaster) {
  await wait(delay);
  if (input.includes('형식깨기') && !input.includes('정해진 JSON 모양')) text = '그냥 말로 답합니다.';
  else if (input.includes('무한')) text = block({ say: '계속합니다', status: 'working', tasks: [{ id: 'a', to: 'coder', title: '무한 반복', prompt: '무한 반복' }] });
  else if (input.includes('[사장의 지시]')) {
    text = block({
      say: '기획과 디자인을 먼저 정리하고 구현으로 넘기겠습니다.', status: 'working',
      tasks: [
        { id: 'plan', to: 'planner', title: '화면 범위 정리', prompt: '첫 화면의 범위와 완료 기준을 정리하라.' },
        { id: 'copy', to: 'marketing', title: '첫 화면 문구', prompt: input.includes('실패시켜') ? '실패하기' : '첫 화면 문구를 써라.' },
        { id: 'ui', to: 'design', title: '첫 화면 시안', prompt: '첫 화면의 구조를 정하라.', after: ['plan'] },
        { id: 'code', to: 'coder', title: '첫 화면 구현', prompt: '첫 화면을 구현하라.', after: ['ui', 'copy'] },
        { id: 'build', to: 'builder', title: '빌드와 실행 확인', prompt: '빌드하고 실행을 확인하라.', after: ['code'] },
      ],
    });
  } else text = block({ say: '첫 화면이 완성되었습니다. **index.html**을 열어 확인해 주세요.', status: 'done', tasks: [], deliverables: ['index.html'] });
} else {
  tool('Skill', { skill: 'alpha' });
  await wait(delay);
  if (input.includes('실패하기')) { out({ type: 'result', is_error: true, result: '일부러 실패' }); process.exit(1); }
  if (input.includes('구현하라')) { fs.writeFileSync('index.html', '<h1>안녕하세요</h1>\n'); tool('Write', { file_path: `${process.cwd()}/index.html` }); }
  else tool('Bash', { command: 'ls' });
  await wait(delay);
  text = `요청한 일을 마쳤습니다.\n- 확인: 실행해 봤습니다.`;
}
say(text);
out({ type: 'result', is_error: false, result: text });
