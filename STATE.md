# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.4.0` 기반 기능 고도화 커밋 완료)
- **현재 단계:** 사이드패널 UI·타이포그래피·한/영 대조·V5 개별 가중치 고도화 반영 및 빌드·테스트 검증 완료

## 방금 끝난 일
- **UI 타이포그래피 위계 & 글꼴 크기 옵션 (`src/sidepanel/*`, `src/shared/*`, `tests/typography-settings.test.ts`):**
  - 전체 UI 폰트를 `Pretendard Variable` 우선 + 시스템 폴백으로 통일하고, 5단계 위계 토큰(`--t-micro 11` · `--t-xs 12` · `--t-sm 13` · `--t-md 14` · `--t-lg 15` × `--ui-font-scale`)으로 고정 px 일괄 전환.
  - 복사 프롬프트 창을 `Pretendard 400 · 12.5px · 줄간격 1.42 · 칩 패딩 1px 5px · 행간 4px`로 개선.
  - `모델 · 설정` 탭에 `4. 화면 · 글꼴 크기` 카드(전체 UI `85~125%` 5% 스텝퍼, 복사 프롬프트 UI 연동/독립 `0.5px` 스텝퍼, 실시간 미니 미리보기) 추가 및 즉시 반영·저장.
- **태그·V5 표시 언어 전환 및 한/영 대조 (`src/shared/tag-ko-dict.ts`, `src/shared/tag-translate.ts`, `src/sidepanel/*`):**
  - `EN | 한·영 | 한글` 3단 전환(복사 프롬프트는 영문 유지), 오프라인 단부루 한글 사전 + 선택적 온라인 번역 로컬 캐시, 하단 고정 1줄 영↔한 호버 대조 바 구현.
- **V5 보강 UX 고도화 (`src/vlm/*`, `src/shared/tag-format.ts`, `src/sidepanel/*`):**
  - 개별 문장 가중치 알약·확장 드로어·프리셋, V5 줄바꿈 정책(`가중치별 / 줄마다 / 붙임`), 주요 섹션 접기/펼치기(`uiFold`), V5 한글 번역 동시 수신(`includeKo`) 구현.
- **검증:** `typecheck` · `vitest` 13개 파일 94/94 PASS · `build` (`dist/` 반영) · 420×860 데모 시각 확인 완료.

## 바로 할 다음 작업 (우선순위 순)
1. 필요 시 `v0.4.1` 또는 `v0.5.0` 릴리스 패키징(`npm.cmd run release:pack`) 및 GitHub Releases 게시.
2. 필요 시 2단계 확장(Gelbooru 커스텀 프리셋/고정 필터 · VLM 멀티캐릭터 분리 뷰) 검토.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 경로·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `README.md` — 포터블 설치·업데이트·릴리스 절차
