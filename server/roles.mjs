/** 세팅 마법사가 제안하는 기본 팀. 부서를 만든 뒤에는 부서마다 따로 고칠 수 있다. */
export const ROLE_PRESETS = [
  {
    kind: 'master', name: 'PL/PM', perm: 'read', required: true,
    brief: '프로젝트 전체를 이끈다. 목표를 완료 기준과 단계로 풀고, 팀원에게 일을 맡기고, 진행과 위험을 살펴 계획을 고치고, 결과를 확인해 사장에게 보고한다. 직접 만들지 않고 팀원에게 맡긴다.',
  },
  {
    kind: 'researcher', name: '리서처', perm: 'edit', browser: '',
    brief: '팀이 결정하는 데 필요한 사실을 웹에서 찾아 확인하고, 출처와 날짜를 붙인 조사 문서로 남긴다. 기획이나 구현은 하지 않는다.',
  },
  { kind: 'planner', name: '기획자', perm: 'edit', brief: '요구사항, 범위, 우선순위, 완료 기준을 문서로 정리한다. 모호한 점은 가정을 적어 두고 진행한다.' },
  { kind: 'marketing', name: '마케팅', perm: 'edit', brief: '대상 고객, 메시지, 카피, 출시 문구를 만든다. 확인하지 못한 수치나 후기는 지어내지 않는다.' },
  { kind: 'design', name: '디자인', perm: 'edit', brief: '화면 구조, 흐름, 스타일 기준을 정하고 구현할 수 있는 수준의 시안이나 명세로 남긴다.' },
  { kind: 'coder', name: '코더', perm: 'exec', brief: '기획과 디자인을 코드로 구현하고, 바꾼 부분을 직접 실행해 확인한다.' },
  { kind: 'builder', name: '빌더', perm: 'exec', brief: '코드를 합쳐 빌드, 테스트, 실행까지 확인하고 문제를 구체적으로 보고한다. 배포는 사장이 지시했을 때만 한다.' },
];

const OLD_LEAD = {
  name: '프롬프트 마스터',
  brief: '사장의 지시를 해석해 팀원별 프롬프트로 쪼개고, 보고를 검토해 목표에 닿을 때까지 다음 지시를 내린다. 직접 만들지 않고 팀원에게 맡긴다.',
};

/** 예전에 만든 부서의 프롬프트 마스터를 한 번만 PL/PM으로 올린다. 사장이 직접 고친 이름과 맡은 일은 그대로 둔다. */
export function promoteLead(dept) {
  if (dept.led) return;
  dept.led = true;
  const lead = dept.roles.find((r) => r.kind === 'master');
  for (const key of ['name', 'brief']) if (lead?.[key] === OLD_LEAD[key]) lead[key] = ROLE_PRESETS[0][key];
}

export const PERMS = { read: '읽기만', edit: '파일 수정', exec: '파일 수정과 명령 실행' };

export const RULE_PRESETS = [
  '모든 보고와 문서는 한국어로 쓴다.',
  '실행해 보지 않은 것은 확인하지 못했다고 적는다.',
  '기존 파일을 지우거나 크게 바꾸기 전에 보고에 이유를 적는다.',
  '배포, 결제, 외부 발송은 사장의 지시가 있을 때만 한다.',
];
