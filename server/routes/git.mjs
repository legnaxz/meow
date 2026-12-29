// 부서의 GitHub 저장소와 커밋 그래프
import { repoFrom } from '../git.mjs';
import { bad, plainErrors } from '../input.mjs';

export default (ctx) => {
  const { orchestrator, git, deptOf, cwdOf } = ctx;

  return {
    'GET /api/repos': () => git.repos(),
    'POST /api/depts/:id/git': ({ id }, body) => {
      const dept = deptOf(id);
      const next = { ...dept.git };
      if (body.repo !== undefined) { next.repo = repoFrom(body.repo); if (next.repo === null) throw bad('저장소는 소유자/이름이나 GitHub 주소로 적어 주세요.'); if (dept.vercel?.mode === 'push' && next.repo !== dept.git?.repo) throw bad('이 저장소는 Vercel 자동 배포에 이어져 있습니다. Vercel에서 올리는 방식을 먼저 바꿔 주세요.'); }
      if (body.graph !== undefined) next.graph = body.graph === true;
      dept.git = next;
      orchestrator.touch(dept);
    },
    'GET /api/depts/:id/git': async ({ id }) => ({ ...await git.info(cwdOf(deptOf(id))), ...deptOf(id).git }),
    'GET /api/depts/:id/commits': ({ id }) => plainErrors(() => git.graph(cwdOf(deptOf(id)), deptOf(id).git?.repo)),
    'POST /api/depts/:id/fetch': ({ id }) => plainErrors(() => git.fetch(cwdOf(deptOf(id)))),
  };
};
