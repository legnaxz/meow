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
out({ type: 'system', subtype: 'init', session_id: session, model: 'fake', skills: ['code-review', 'alpha'].filter((s) => JSON.parse(arg('--settings') || '{}').skillOverrides?.[s] !== 'off') });
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const tool = (name, input_) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: input_ }] } });
const block = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

const board = {
  now: '첫 화면의 범위를 정하는 중입니다.', done_when: ['첫 화면이 휴대폰과 PC에서 열린다', '가격과 배송 안내가 보인다'],
  steps: [{ title: '범위와 문구 정리', state: 'doing', note: '기획자와 마케팅이 함께 진행' }, { title: '시안 만들기', state: 'todo' }, { title: '구현과 실행 확인', state: 'todo' }],
  risks: [{ risk: '원두 가격이 아직 정해지지 않음', plan: '임시 가격으로 만들고 확정되면 바꿈' }],
};

let text;
if (isMaster) {
  await wait(delay);
  if (input.includes('형식깨기') && !input.includes('정해진 JSON 모양')) text = '그냥 말로 답합니다.';
  else if (input.includes('섞어서질문')) text = block({ say: '챔피언이 무엇인지는 이번에도 확인하지 못함. 리서처에게도 터미널이 없어 버튼을 누르지 못함.\n새로 알게 된 것: 같은 사이트에 내용이 다른 두 화면이 있음.\n- /en: 생일을 넣고 내 챔피언을 찾는 영어 화면임.\n- 첫 주소: 한국어 화면임. 초대 링크도 있음.\n전략서와 문구집은 이 답이 있어야 고칠 수 있음.\n챔피언이 무엇인지 알려 주시겠어요?', status: 'ask', tasks: [] });
  else if (input.includes('질문해')) text = block({ say: '조사는 끝났습니다. 시장과 예산에 따라 광고 계획이 달라집니다.', status: 'ask', questions: [{ question: '첫 시장은 어디로 할까요?', options: ['미국', '일본'] }, { question: '예산은 얼마인가요?', options: [] }], tasks: [] });
  else if (input.includes('무한')) text = block({ say: '계속합니다', status: 'working', tasks: [{ id: 'a', to: 'coder', title: '무한 반복', prompt: '무한 반복' }] });
  else if (input.includes('모두동시에')) text = block({ say: '나눠 맡깁니다', status: 'working', tasks: ['researcher', 'planner', 'marketing', 'design', 'coder', 'builder'].map((to) => ({ to, title: to, prompt: '각자 할 일' })) });
  else if (input.includes('[사장의 지시]')) {
    text = block({
      say: '기획과 디자인을 먼저 정리하고 구현으로 넘기겠습니다.', status: 'working', project: board,
      tasks: [
        { id: 'plan', to: 'planner', title: '화면 범위 정리', prompt: '첫 화면의 범위와 완료 기준을 정리하라.' },
        { id: 'copy', to: 'marketing', title: '첫 화면 문구', prompt: input.includes('실패시켜') ? '실패하기' : '첫 화면 문구를 써라.' },
        { id: 'ui', to: 'design', title: '첫 화면 시안', prompt: '첫 화면의 구조를 정하라.', after: ['plan'] },
        { id: 'code', to: 'coder', title: '첫 화면 구현', prompt: '첫 화면을 구현하라.', after: ['ui', 'copy'] },
        { id: 'build', to: 'builder', title: '빌드와 실행 확인', prompt: '빌드하고 실행을 확인하라.', after: ['code'] },
      ],
    });
  } else text = block({ say: '첫 화면이 완성되었습니다. **index.html**을 열어 확인해 주세요.', status: 'done', tasks: [], deliverables: ['index.html'], project: { now: '첫 화면을 만들고 실행까지 확인했습니다.', steps: board.steps.map((x) => ({ ...x, state: 'done' })), risks: [] } });
} else if (system.includes('팀 없이 혼자 끝까지')) {
  await wait(delay);
  tool('Skill', { skill: 'code-review' });
  if (input.includes('혼자실패')) { out({ type: 'result', is_error: true, result: '일부러 실패' }); process.exit(1); }
  text = input.includes('질문해') ? `두 가지 방법이 있습니다.\n\n\`\`\`questions\n${JSON.stringify([{ question: '어느 쪽으로 할까요?', options: ['짧게', '길게'] }])}\n\`\`\`` : '`git stash`는 아직 커밋하지 않은 변경을 잠시 치워 둡니다. 다시 꺼내려면 `git stash pop`을 씁니다.';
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
out({ type: 'result', usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 7 }, is_error: false, result: text });
