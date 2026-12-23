# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.5.0` 기반 `v0.6.0` Prompt Remix Phase 1~3 완료)
- **현재 단계:** **프롬프트 리믹스(Prompt Remix) 확장팩 Phase 1~3 구현 완료** → 다음 단계: **`v0.6.0` 버전 업 및 릴리스 패키징(`release:pack`)**

## 방금 끝난 일 (`Prompt Remix Phase 3`)
- **`↗ 새 탭 넓게 보기(remix.html)` 풀사이즈 워크스페이스 (`src/remix-page/*`, `src/sidepanel/remix/remix-panel.ts`, `remix-panel.css`):**
  - 사이드패널 리믹스 툴바에 `↗ 넓게` 버튼 추가 → `chrome.tabs.create({ url: chrome.runtime.getURL('remix/remix.html') })` 및 사이드패널 `?open=vlm` VLM 설정 딥링크 연동.
  - `RemixPanelController`에 `layoutMode: 'workspace'` 추가: 1180px+ 3컬럼(좌: 재료 카드 + 레퍼런스 이미지 / 중: 리믹스 설정 + 결과 + 칩 드로어 / 우: 상시 펼침 분기 히스토리 트리 + 상세 Diff), 820~1179px 2컬럼(좌: 재료·레퍼런스·히스토리 / 우: 설정·결과), < 820px 1컬럼 반응형 레이아웃.
  - `src/remix/sync-bus.ts`(`BroadcastChannel`) + `chrome.storage.onChanged`(`REMIX_PREFS`·`REMIX_RECIPES`·`REMIX_REF_IMAGES`·`VLM_SETTINGS`·`VLM_SECRETS`·`SETTINGS`)로 사이드패널 ↔ 새 탭 간 동일 IndexedDB·설정 실시간 공유 및 미저장 수동 편집 초안(`resultDirty`) 보호.
  - `scripts/build.mjs`에 `remix/remix.html`·`remix/remix.js` 엔트리 추가(`dist/models/` 보존), `scripts/package-release.mjs` 필수 진입점 검증 추가.
- **`npm.cmd run build:remix-core` 독립 ESM + `.d.ts` 번들 추출 (`scripts/build-remix-core.mjs`, `tsconfig.remix-core.json`):**
  - `src/remix-core/`의 DOM 타입 의존 제거(`RemixAbortSignalLike`, 순수 복사)로 `lib: ["ES2022"], types: []` Zero-DOM/Zero-Chrome 컴파일 강제 및 `dist-remix-core/`(`index.js`, `index.d.ts`, `package.json`, `README.md`) 출력.
- **검증:** `tests/remix-phase3.test.ts` 5건(워크스페이스 3컬럼·`↗ 넓게` 버튼·다중 창 실시간 동기화·초안 보호·`dist-remix-core/index.js` 실제 동적 import 스모크) 포함 전체 **17개 파일 125/125 PASS** · `typecheck` · `build:remix-core` · `build` PASS · 4종 미리보기 캡처(420×860 사이드패널 · 1440px 3컬럼 고급/심플 · 960px 2컬럼) 시각 확인 완료.

## 바로 할 다음 작업 (우선순위 순)
1. **v0.6.0 릴리스 패키징:**
   - `package.json`, `manifest.json`, `src/shared/constants.ts`(`APP_VERSION_FALLBACK`)를 `0.6.0`으로 갱신.
   - `npm.cmd run release:pack -- --notes "..."`으로 배포 ZIP·`latest.json`·`.sha256` 생성 및 검증.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 로컬 경로·사내 정보·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `docs/prompt-remix-design.md` — 프롬프트 리믹스 확장팩 확정 설계서
- `README.md` — 포터블 설치·빌드·릴리스 패키징 절차
