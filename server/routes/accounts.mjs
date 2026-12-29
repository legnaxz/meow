// GitHub와 Vercel 계정, 부서의 결과물을 Vercel에 올리기
import { HttpError, absolute, bad, plainErrors } from '../input.mjs';
import { repoFrom } from '../git.mjs';
import { MODES, projectOk } from '../vercel.mjs';

/** 마법사에서 고른 저장소. 이름만 적으면 로그인한 계정의 저장소로 본다. */
export async function repoChoice(input, accounts) {
  if (!['existing', 'new'].includes(input?.mode)) return null;
  const raw = String(input.repo || '').trim();
  const { account } = raw.includes('/') && input.mode === 'existing' ? {} : (await accounts.view()).github;
  if (input.mode === 'new' && !account) throw bad('저장소를 만들려면 GitHub에 먼저 로그인해 주세요.');
  const repo = repoFrom(raw && !raw.includes('/') && account ? `${account}/${raw}` : raw);
  if (!repo) throw bad('저장소 이름을 확인해 주세요. 영문, 숫자, -, _, .만 쓸 수 있습니다.');
  return { create: input.mode === 'new', repo, open: input.open === true };
}

export function vercelChoice(input, repo) {
  const mode = MODES.includes(input?.mode) ? input.mode : 'off';
  if (mode === 'off') return null;
  const project = String(input.project || '').trim();
  if (!projectOk(project)) throw bad('Vercel 프로젝트 이름은 영문 소문자, 숫자, -, _, .로 100자까지 적어 주세요.');
  const team = String(input.team || '').trim();
  if (team && !/^[\w-]{1,100}$/.test(team)) throw bad('Vercel 팀을 확인해 주세요.');
  if (mode === 'push' && !repo) throw bad('푸시할 때마다 올리려면 GitHub 저장소를 먼저 정해 주세요.');
  return { mode, project, team: team || null };
}

const kindOf = (kind) => { if (!['github', 'vercel'].includes(kind)) throw new HttpError(404, '없는 계정입니다.'); return kind; };
const paths = (list) => (Array.isArray(list) ? list : []).filter((p) => typeof p === 'string' && p && p.length < 1000 && !/[\r\n\0]/.test(p)).slice(0, 2000);

export default (ctx) => {
  const { accounts, vercel, git, orchestrator, deptOf, cwdOf } = ctx;
  const busy = new Set();

  return {
    // cwd를 주면 그 폴더가 이미 이어져 있는 저장소와 Vercel 프로젝트도 알려 준다.
    'GET /api/accounts': async (_, __, query, me) => {
      const view = await accounts.view(query.has('fresh'));
      const cwd = query.get('cwd') ? absolute(query.get('cwd')) : null;
      const linked = cwd && vercel.linked(cwd);
      return {
        ...view, owner: me.owner,
        folder: cwd ? { ...await git.info(cwd), vercel: linked ? { project: linked.project, team: view.vercel.teams.find((t) => t.id === linked.org)?.slug || '' } : null } : null,
      };
    },
    'OWNER POST /api/accounts/:kind/login': ({ kind }) => { accounts.login(kindOf(kind)); },
    'OWNER DELETE /api/accounts/:kind/login': ({ kind }) => accounts.cancel(kindOf(kind)),

    'POST /api/depts/:id/vercel': ({ id }, body) => plainErrors(async () => {
      const dept = deptOf(id);
      const next = vercelChoice(body, dept.git?.repo);
      const old = dept.vercel;
      if (busy.has(id) || old?.last?.state === 'running') throw bad('올리는 중에는 바꿀 수 없습니다.');
      busy.add(id);
      try {
        const same = old && next && old.project === next.project && old.team === next.team;
        // 자동 배포를 끄거나 프로젝트를 바꾸면 앞의 연결을 실제로 끊는다. 화면에서만 꺼지면 계속 공개된다.
        if (old?.mode === 'push' && !(same && next.mode === 'push')) await vercel.disconnect(old);
        if (next && same) next.last = old.last;
        if (next?.mode === 'push') next.problem = await vercel.connect(next, dept.git.repo).then(() => null, (error) => ({ text: error.message, link: error.link || null }));
        dept.vercel = next || undefined;
        orchestrator.touch(dept);
      } finally { busy.delete(id); }
    }),
    'POST /api/depts/:id/vercel/check': ({ id }) => plainErrors(() => {
      const dept = deptOf(id);
      if (!dept.vercel) throw bad('Vercel에 올리도록 먼저 설정해 주세요.');
      return vercel.check(cwdOf(dept), dept.vercel, { copied: Boolean(dept.data?.length) });
    }),
    // 사장이 확인 화면에서 누를 때만 온다. exclude는 뺄 파일, allow는 보고도 올리기로 한 파일이다.
    'POST /api/depts/:id/vercel/deploy': ({ id }, body) => plainErrors(async () => {
      const dept = deptOf(id);
      if (!dept.vercel) throw bad('Vercel에 올리도록 먼저 설정해 주세요.');
      if (body.confirmed !== true) throw bad('올릴 파일을 먼저 확인해 주세요.');
      await vercel.deploy(dept, cwdOf(dept), { target: body.target === 'production' ? 'production' : 'preview', exclude: paths(body.exclude), allow: paths(body.allow) });
    }),
  };
};
