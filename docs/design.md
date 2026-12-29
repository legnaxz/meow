# 화면 기준

화면을 고칠 때 지키는 비율과 색의 기준이다. 근거가 있는 것과 직접 정한 것을 나누어 적는다.

## 자료에서 가져온 기준

| 기준 | 적용 | 근거 |
| --- | --- | --- |
| 화면이 복잡할수록 첫인상 평가가 떨어지고, 색의 많고 적음은 영향이 더 작다 | 떠 있던 상자 테두리를 없애고 칸을 선 하나로 나눔. 색은 상태와 AI 표시에만 씀 | [Reinecke 외, CHI 2013](https://wildlab.cs.washington.edu/Publications_files/Reinecke_CHI2013.pdf) |
| 황금비 선호는 모바일 기기 모양에서만 나타났고 웹 페이지에서는 나타나지 않았다 | 황금비를 화면 분할에 쓰지 않음 | [Tractinsky 외, AMCIS 2013](https://core.ac.uk/download/301360227.pdf) |
| 넓은 화면은 주 영역 70%, 보조 영역 30%. 좁은 화면은 아래로 쌓음 | 그래프 7 : 대화 3. 답이 필요할 때는 3 : 2 | [Android canonical layouts](https://developer.android.com/develop/adaptive-apps/guides/canonical-layouts) |
| 엄지로 누르는 단일 목표는 9.2mm면 충분하다 | 모바일 버튼 44~56px, 세션 카드 70px 이상. 버튼은 이 권장보다 작고, 자주 누르는 카드가 넘는다 | [Parhi 외, MobileHCI 2006](https://www.microsoft.com/en-us/research/?p=155150) |
| 밝은 화면과 어두운 화면의 눈 피로 차이는 뚜렷하지 않았다 (태블릿, 30명) | 한쪽을 강요하지 않고 기기 설정을 따름 | [IJERPH 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC12027292/) |
| 검은 바탕에서 빨간 글자가 가장 피로했고 노란 글자가 가장 덜했다 | 긴 글은 무채색. 빨강은 실패 표시에만 쓰고 채도를 낮춤 | [Sensors 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11175232/) |

## 직접 정한 기준

- 글자: 12, 13, 15, 18, 22px. 한 단계가 약 1.2배이고 본문은 15px이다.
- 여백: 4의 배수를 기본으로 한다. 화면 여백 24px, 카드 사이 16px, 모바일 여백 16px.
- 칸: 회사와 파일 224px, 접힌 탭 48px, 머리줄 56px.
- 세션 카드: 폭 224~360px. 팀원 수에 맞춰 줄을 나누고, 높이가 남으면 카드가 늘어난다.
- 움직임: 진행 중인 선이 흐르고, 진행 중이거나 답을 기다리는 카드의 테두리만 천천히 밝아진다. 기기에서 움직임을 줄이면 멈춘다.
- 글자와 배경의 명암비는 모든 테마에서 4.5:1 이상이다.
