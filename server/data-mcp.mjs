#!/usr/bin/env node
// 팀원 세션에 붙는 MCP 서버. 사장이 이 부서에 고른 자료만 meow 서버를 거쳐 읽는다.
// 실행: node data-mcp.mjs <접속 정보 파일>. 토큰이 프로세스 목록에 보이지 않게 파일로 받는다.
import fs from 'node:fs';
import readline from 'node:readline';

const { url, token } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const source = { type: 'string', description: '자료의 번호. 하네스의 데이터 영역에 적혀 있다.' };
const file = { type: 'string', description: '자료 폴더 안의 상대 경로' };
const tool = (name, title, description, properties, required, readOnlyHint = true) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: false }, _meta: { 'anthropic/alwaysLoad': true },
});
const TOOLS = [
  tool('list_files', '자료 목록', '자료 폴더 하나의 파일과 하위 폴더를 본다.', { source, path: { ...file, description: '볼 하위 폴더. 비우면 맨 위' } }, ['source']),
  tool('find_files', '자료 찾기', '파일 이름으로 찾는다. source를 비우면 이 부서의 모든 자료에서 찾는다.', { query: { type: 'string' }, source }, ['query']),
  tool('read_file', '자료 읽기', '글로 된 파일을 읽는다. 구글 문서와 시트도 글로 바꿔 읽는다. 시트는 첫 장만 나온다. 긴 글은 offset으로 이어 읽는다.', { source, path: file, offset: { type: 'integer', minimum: 0 } }, ['source', 'path']),
  tool('copy_file', '자료 복사', '자료 파일을 작업 폴더의 data/에 복사한다. PDF, 이미지, 엑셀처럼 글로 읽을 수 없는 파일에 쓴다. 원본은 바뀌지 않는다.', { source, path: file }, ['source', 'path'], false),
];

async function answer({ method, params = {} }) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'meow-data', version: '1.0.0' } };
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call' && TOOLS.some((t) => t.name === params.name)) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ tool: params.name, input: params.arguments || {} }) });
      const data = await res.json();
      return { content: [{ type: 'text', text: res.ok ? data.text : data.error }], isError: !res.ok };
    } catch { return { content: [{ type: 'text', text: 'meow 서버에 연결하지 못했습니다.' }], isError: true }; }
  }
  throw Object.assign(new Error('지원하지 않는 요청입니다.'), { code: -32601 });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message?.id === undefined || !message.method) return;
  let reply;
  try { reply = { result: await answer(message) }; } catch (error) { reply = { error: { code: error.code || -32603, message: error.message } }; }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply })}\n`);
});
