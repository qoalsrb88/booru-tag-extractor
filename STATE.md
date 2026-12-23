# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.5.0` 정식 배포 완료)
- **현재 단계:** `v0.5.0` 포터블 릴리스 패키징·GitHub Releases 게시 완료 및 작업 트리 클린

## 방금 끝난 일 (`v0.5.0`)
- **`모델 · 설정` 탭 4단 서브탭 재구성 (`src/sidepanel/model-subtabs.ts`, `src/sidepanel/*`, `tests/model-subtabs.test.ts`):**
  - `#panel-model` 상단 고정 4단 서브탭(`AI 모델` · `VLM` · `태그·화면` · `연동·정보`) + 독립 스크롤 본문(`#model-subtab-body`)으로 재편하고 카드 번호 접두사(`1.`~`8.`) 제거.
  - `로컬 커스텀 모델(.onnx/.csv)` 기본 접힘 아코디언화, VLM 설정을 `VLM 연결 설정` / `V5 보강 생성 옵션` 2카드로 분리.
  - 외부 딥링크 3종(`openVlmSettingsSection`, `#btn-update-badge`, AI 모델 미로드 배너) 서브탭 자동 점프·하이라이트 및 서브탭 상태 도트(WD14·VLM·업데이트) 실시간 연동.
- **UI 타이포그래피·한/영 대조·V5 고도화 (직전 `84ad9d9` 포함 `v0.5.0` 동봉):**
  - `Pretendard` 5단계 폰트 토큰(`--t-micro`~`--t-lg`) + 전체 UI 85~125% / 복사 프롬프트 UI 연동·독립 0.5px 스텝퍼.
  - `EN | 한·영 | 한글` 3단 표시 전환 + 하단 고정 1줄 영↔한 호버 대조 바.
  - V5 개별 문장 가중치 드로어·프리셋, 줄바꿈 정책(`가중치별 / 줄마다 / 붙임`), 주요 섹션 접기/펼치기(`uiFold`), V5 한글 번역 동시 수신(`includeKo`).
- **검증 및 릴리스:** `typecheck` · `vitest` 14개 파일 97/97 PASS · `release:pack` (`booru-tag-extractor-v0.5.0.zip`, `latest.json`, `.sha256`) · 420×860 5종 데모 캡처 시각 확인(125% 확대 포함) · GitHub Releases `v0.5.0` 게시 완료.

## 바로 할 다음 작업 (우선순위 순)
1. 필요 시 2단계 확장(Gelbooru 커스텀 프리셋/고정 필터 · VLM 멀티캐릭터 분리 뷰) 검토.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 경로·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `README.md` — 포터블 설치·업데이트·릴리스 절차
