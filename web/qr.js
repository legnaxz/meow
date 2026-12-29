/** 주소를 QR 코드로 그린다. 바이트 모드, 오류 정정 M, 6판까지. 더 길면 null. */
const TOTAL = [26, 44, 70, 100, 134, 172];
const EC = [10, 16, 26, 18, 24, 16];
const BLOCKS = [1, 1, 1, 2, 2, 4];

const EXP = [];
const LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function remainder(data, degree) {
  let gen = [1];
  for (let i = 0; i < degree; i++) { const next = [...gen, 0]; gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); }); gen = next; }
  const rest = Array(degree).fill(0);
  for (const byte of data) { const f = byte ^ rest.shift(); rest.push(0); for (let i = 0; i < degree; i++) rest[i] ^= mul(gen[i + 1], f); }
  return rest;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const v = TOTAL.findIndex((t, i) => t - EC[i] * BLOCKS[i] >= bytes.length + 2);
  if (v < 0) return null;
  const room = TOTAL[v] - EC[v] * BLOCKS[v];
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, room * 8 - bits.length));
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join('').padEnd(8, '0'), 2));
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);
  const size = room / BLOCKS[v]; // 6판까지 M은 블록 크기가 모두 같다
  const blocks = Array.from({ length: BLOCKS[v] }, (_, i) => data.slice(i * size, (i + 1) * size));
  const checks = blocks.map((b) => remainder(b, EC[v]));
  const words = [];
  for (let i = 0; i < size; i++) for (const b of blocks) words.push(b[i]);
  for (let i = 0; i < EC[v]; i++) for (const c of checks) words.push(c[i]);

  const n = 21 + v * 4;
  const grid = Array.from({ length: n }, () => Array(n).fill(null));
  const square = (cx, cy, r, ring) => { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (grid[cy + y]?.[cx + x] !== undefined) grid[cy + y][cx + x] = ring(Math.max(Math.abs(x), Math.abs(y))); };
  for (const [x, y] of [[3, 3], [n - 4, 3], [3, n - 4]]) square(x, y, 4, (d) => Number(d !== 2 && d !== 4));
  if (v) square(n - 7, n - 7, 2, (d) => Number(d !== 1));
  for (let i = 8; i < n - 8; i++) { grid[6][i] = Number(i % 2 === 0); grid[i][6] = Number(i % 2 === 0); }
  const spots = [];
  for (let i = 0; i < 15; i++) {
    const a = i < 6 ? [8, i] : i < 8 ? [8, i + 1] : i === 8 ? [7, 8] : [14 - i, 8];
    const b = i < 8 ? [n - 1 - i, 8] : [8, n - 15 + i];
    spots.push([a, b]);
    for (const [x, y] of [a, b]) grid[y][x] = 0;
  }
  grid[n - 8][8] = 1;
  const free = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (const x of [right, right - 1]) { const y = up ? n - 1 - i : i; if (grid[y][x] === null) free.push([x, y]); }
  }
  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3), (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2];
  let best = null;
  MASKS.forEach((mask, id) => {
    const g = grid.map((row) => row.slice());
    free.forEach(([x, y], i) => { g[y][x] = (((words[i >> 3] ?? 0) >> (7 - (i % 8))) & 1) ^ Number(mask(x, y) === 0); });
    let rest = id; // M의 표시는 00
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const format = ((id << 10) | rest) ^ 0x5412;
    spots.forEach((pair, i) => { for (const [x, y] of pair) g[y][x] = (format >> i) & 1; });
    const score = penalty(g);
    if (!best || score < best.score) best = { g, score };
  });
  return best.g;
}

function penalty(g) {
  let score = 0;
  let dark = 0;
  for (const rows of [g, g[0].map((_, x) => g.map((row) => row[x]))]) for (const row of rows) {
    for (const run of row.join('').match(/0+|1+/g)) if (run.length > 4) score += run.length - 2;
    score += 40 * (row.join('').match(/(?=00001011101|10111010000)/g) || []).length;
  }
  for (let y = 0; y < g.length; y++) for (let x = 0; x < g.length; x++) {
    dark += g[y][x];
    if (x && y && g[y][x] === g[y - 1][x] && g[y][x] === g[y][x - 1] && g[y][x] === g[y - 1][x - 1]) score += 3;
  }
  return score + 10 * Math.floor(Math.abs((dark * 20) / g.length ** 2 - 10));
}

export function qrSvg(text, label) {
  const g = qrMatrix(text);
  if (!g) return null;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `-4 -4 ${g.length + 8} ${g.length + 8}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', g.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join(''));
  svg.append(path);
  return svg;
}
