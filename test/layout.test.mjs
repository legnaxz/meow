import assert from 'node:assert/strict';
import test from 'node:test';
import { layered } from '../web/layout.js';

const run = (nodes, pairs, width = 660, least = 148) => {
  const links = pairs.map(([from, to]) => ({ from, to }));
  const top = [{ id: 'boss', x: 80 }, { id: 'lead', x: width / 2 }, { id: 'harness', x: width - 80 }];
  const plan = layered({ nodes, links, top, width, gap: 24, least, most: 208 });
  for (const row of plan.rows.slice(1)) {
    row.forEach((id, i) => {
      const x = plan.x.get(id);
      assert.ok(x - plan.w / 2 >= -0.5 && x + plan.w / 2 <= width + 0.5, `${id}이(가) 화면 안에 있다`);
      if (i) assert.ok(x - plan.x.get(row[i - 1]) >= plan.w, `${id}이(가) 옆과 겹치지 않는다`);
    });
  }
  return plan;
};

test('보고를 이어받은 팀원은 아랫줄에 놓이고 선이 엇갈리지 않는다', () => {
  const plan = run(['plan', 'copy', 'ui', 'code', 'build'], [['lead', 'plan'], ['lead', 'copy'], ['plan', 'ui'], ['ui', 'code'], ['copy', 'code'], ['code', 'build']]);
  assert.deepEqual(['plan', 'copy', 'ui', 'code', 'build'].map((id) => plan.rowOf.get(id)), [1, 1, 2, 3, 4]);
  assert.equal(plan.crossings, 0);
});

test('순서를 바꾸면 없앨 수 있는 교차는 없앤다', () => {
  assert.equal(run(['a', 'b', 'c', 'd'], [['lead', 'a'], ['lead', 'b'], ['a', 'd'], ['b', 'c']]).crossings, 0);
});

test('한 줄에 못 들어가면 다음 줄로 넘긴다', () => {
  const many = Array.from({ length: 9 }, (_, i) => `r${i}`);
  const plan = run(many, many.map((id) => ['lead', id]), 358, 104);
  assert.equal(plan.rows.flat().length, 12);
});
