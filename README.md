# Meow

[herdr](https://herdr.dev) 스페이스를 회사로, 탭을 부서로 운영하는 웹 모듈입니다. 사장은 프롬프트 마스터에게만 지시하고, 프롬프트 마스터가 기획자, 마케팅, 디자인, 코더, 빌더 세션에 프롬프트를 나눠 보냅니다.

![부서 화면](docs/screen.png)

## 시작하기

Node 20 이상과, 로그인한 Claude Code, Codex, Antigravity(`agy`) 중 하나 이상이 필요합니다. 설치할 패키지와 빌드 단계는 없습니다.

```bash
git clone https://github.com/legnaxz/meow
herdr plugin link ./meow
herdr plugin action invoke legnaxz.meow.open
```

herdr 없이 쓰려면 `scripts/meow.sh open`을 실행합니다. 끄는 명령은 `scripts/meow.sh stop`입니다.

## 쓰는 법

| 개념 | herdr | 하는 일 |
| --- | --- | --- |
| 회사 | 스페이스 | 작업 폴더 하나를 맡습니다. |
| 부서 | 탭 | 목표 하나와 하네스 하나를 가집니다. |
| 팀원 | 없음 | 저마다 따로 이어지는 Claude Code, Codex, Antigravity 세션입니다. |

- **세팅 마법사**: 웹에서 새 부서를 만들거나, 웹 화면을 열어 둔 채 herdr에서 새 탭을 열면 나타납니다. 목표, 팀, 하네스, 스킬 순서로 정합니다.
- **작업 폴더 찾기**: 회사나 부서를 만들 때 **폴더 찾기**를 누르면 폴더를 열어 보거나 이름으로 검색하고, 새 폴더도 만들 수 있습니다. 검색은 홈 폴더 아래에서 하며 `node_modules`, 숨긴 폴더, `Library`, 사진, 음악, 동영상 폴더는 건너뜁니다.
- **연결 그래프**: 선 하나가 실제로 오간 프롬프트입니다. 굵은 파선이 흐르면 진행 중, 가는 점선이면 대기입니다. 누르면 보낸 프롬프트 전문, 세션 번호, 한 일, 보고가 나옵니다. 오른쪽에서 꺾이는 선은 한 팀원의 보고가 다른 팀원에게 전달된 경우입니다.
- **하네스**: 목표와 규칙, 스킬 선택을 합친 것입니다. 바꾸면 버전이 올라가고 그 탭의 모든 세션에만 적용됩니다. 이전 버전으로 되돌릴 수 있습니다.

### 엔진, 모델, effort, 속도

팀원마다 마법사와 세션 화면에서 고릅니다. 기본값으로 두면 아무 옵션도 넘기지 않아 각 CLI에 설정된 모델과 effort를 그대로 씁니다.

| | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| 모델 목록 | 최신 별칭과 Opus 5.5 | 설치된 CLI가 알려 주는 목록 | `agy models` 결과 |
| effort | low, medium, high, xhigh, max | 모델이 지원하는 단계 | 모델이 지원하는 단계 |
| 속도 | 표준, 빠르게 | 표준, 빠르게 | 옵션 없음 |

목록에 없는 모델은 직접 입력합니다. CLI를 새로 설치하거나 로그인했다면 **CLI 다시 찾기**를 누르세요.

Claude의 빠르게는 요금제와 별도로 사용량 크레딧이 들고, Opus 5.5와 Fable에서만 됩니다. 기본 모델에서 켜면 Opus 5.5로 실행될 수 있습니다. Codex의 빠르게는 사용량을 더 많이 씁니다.

agy에는 세션별로 스킬을 끄는 기능이 없습니다. 끈 스킬은 폴더 읽기를 막고 쓰지 말라고 지시하는 방식으로 뺍니다.

### 적용 시점

하네스와 스킬을 적용하는 시점은 세 가지입니다.

| 선택 | 하던 일 | 세션 |
| --- | --- | --- |
| 다음 턴부터 | 그대로 끝냄 | 유지 |
| 지금 바로 | 끊고 이어서 함 | 유지 |
| 세션 재시작 | 새 세션에서 다시 함 | 새로 시작 |

이미 대화에 들어간 스킬 내용은 세션을 유지하는 한 문맥에 남습니다. 완전히 빼려면 세션 재시작을 고르세요.

사장의 새 지시 없이 프롬프트 마스터가 12번 연속으로 움직이면 스스로 멈춥니다. 동시에 일하는 팀원은 3명까지입니다.

## 권한과 보안

- 서버는 이 컴퓨터(`127.0.0.1:4777`)에서만 열리고, 접속 링크의 토큰이 있어야 쓸 수 있습니다. 링크를 가진 사람은 이 컴퓨터에서 명령을 실행할 수 있으니 공유하지 마세요.
- **파일 수정과 명령 실행** 권한을 가진 팀원은 확인 없이 셸 명령을 실행합니다. 코더와 빌더의 기본값이며, 마법사와 세션 화면에서 바꿀 수 있습니다.
- 권한이 필요한 다른 동작은 묻지 않고 거절됩니다.

## 설정

| 환경 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `MEOW_PORT` | `4777` | 포트 |
| `MEOW_HOST` | `127.0.0.1` | 여는 주소 |
| `MEOW_ALLOWED_HOSTS` | 없음 | 접속을 허용할 다른 호스트 이름, 쉼표로 구분 |
| `MEOW_STATE_DIR` | `~/.local/state/meow` | 회사, 부서, 기록을 두는 폴더 |

## 개발

```bash
npm run dev   # 앞에서 실행
npm test      # 가짜 CLI로 전체 흐름 검사
```

| 파일 | 맡은 일 |
| --- | --- |
| `server/orchestrator.mjs` | 지시, 작업, 보고의 순서와 하네스 적용 |
| `server/harness.mjs` | 세션에 넣는 하네스 글과 프롬프트 마스터의 답 형식 |
| `server/engines.mjs` | Claude Code, Codex, Antigravity 실행 |
| `server/skills.mjs` | 스킬 찾기, 켜고 끄기 |
| `server/folders.mjs` | 작업 폴더 탐색과 검색 |
| `server/herdr.mjs` | herdr 소켓 |
| `web/` | 화면 |

글꼴은 [Pretendard](https://github.com/orioncactus/pretendard)이며 SIL Open Font License 1.1로 포함했습니다. 구조는 [Collie](https://github.com/AltanS/collie)를 참고했고 코드는 가져오지 않았습니다. 화면의 도면 표현은 [dimensional-drawing](https://github.com/enesozturk/dimensional-drawing)을 참고해 새로 그렸습니다.
