# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.6.0` 릴리스 패키징 완료)
- **현재 단계:** **Prompt Remix 확장팩 Phase 1~3 및 `v0.6.0` 릴리스 패키지 생성 완료** → 필요 시 `gh release create v0.6.0`으로 GitHub Releases 게시 대기

## 방금 끝난 일 (`Prompt Remix Phase 3` & `v0.6.0` 패키징)
- **`↗ 새 탭 넓게 보기(remix.html)` 풀사이즈 워크스페이스 (`src/remix-page/*`, `src/sidepanel/remix/remix-panel.ts`, `remix-panel.css`):**
  - 사이드패널 리믹스 툴바 `↗ 넓게` 버튼 → `remix/remix.html` 새 탭 오픈 및 `?open=vlm` VLM 설정 딥링크 연동.
  - 1180px+ 3컬럼(좌: 재료+레퍼런스 / 중: 설정+결과+칩 드로어 / 우: 상시 펼침 분기 히스토리 트리+Diff), 820~1179px 2컬럼, < 820px 1컬럼 반응형 레이아웃.
  - `src/remix/sync-bus.ts`(`BroadcastChannel`) + `chrome.storage.onChanged`로 사이드패널 ↔ 새 탭 간 동일 IndexedDB·설정 실시간 공유 및 미저장 편집 초안 보호.
- **`npm.cmd run build:remix-core` 독립 ESM + `.d.ts` 번들 추출 (`scripts/build-remix-core.mjs`, `tsconfig.remix-core.json`):**
  - `lib: ["ES2022"], types: []` Zero-DOM/Zero-Chrome 컴파일 강제 및 `dist-remix-core/`(`index.js`, `index.d.ts`, `package.json`, `README.md`) 출력.
- **`v0.6.0` 버전 업 및 릴리스 패키징 (`release/`):**
  - `package.json`, `manifest.json`, `src/shared/constants.ts`(`APP_VERSION_FALLBACK`), `src/sidepanel/sidepanel.html`, `scripts/build-remix-core.mjs`, `README.md` 갱신.
  - `npm.cmd run release:pack` 통과: `booru-tag-extractor-v0.6.0.zip`, `booru-tag-extractor-latest.zip`, `latest.json`, `.sha256` 생성 (`remix/remix.html`·`remix/remix.js` 진입점 및 TagPack/코어 SHA-256 무결성 확인).
- **검증:** `typecheck` · `build:remix-core` · `vitest` **17개 파일 125/125 PASS** · `build` · `release:pack` · 4종 미리보기 캡처 시각 확인 완료.

## 바로 할 다음 작업 (우선순위 순)
1. **GitHub Releases 게시 (선택):** `release/` 산출물을 `gh release create v0.6.0 ...`으로 업로드.
2. **사용자 피드백 반영 및 후속 고도화 (`v0.6.x`).**

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 로컬 경로·사내 정보·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `docs/prompt-remix-design.md` — 프롬프트 리믹스 확장팩 확정 설계서
- `README.md` — 포터블 설치·빌드·릴리스 패키징 절차
