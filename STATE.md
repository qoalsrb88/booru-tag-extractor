# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.5.0` 기반 `v0.6.0` Prompt Remix Phase 1~2 통합 완료)
- **현재 단계:** **프롬프트 리믹스(Prompt Remix) 확장팩 Phase 2 완료 및 `main` 통합** → 다음 세션에서 **Phase 3 (`↗ 새 탭 넓게 보기 remix.html` + `build:remix-core` 독립 ESM 번들 추출)** 또는 `v0.6.0` 릴리스 패키징 착수 대기 (상세 인계: `.local/handoff.md`)

## 방금 끝난 일 (`Prompt Remix Phase 2`, 모드 B 3계열 교차 검수 2회 완료)
- **멀티 레퍼런스 이미지 & 카드 이미지 참조 (`src/remix/reference-image.ts`, `src/sidepanel/remix/remix-panel.ts`):**
  - 파일 선택·드래그&드롭·클립보드(`Ctrl+V`) 첨부, `prepareImageForVlm(..., 768)` 사전 디코딩 검증·압축 및 IndexedDB `assets` 저장, 고급 모드 역할 라벨(`자유 참조`·`스타일·색감`·`의상·재질`·`포즈·구도`·`배경·분위기`), 카드별 `🖼️ 참조 ON/OFF` 토글 및 **합산 최대 6장 가드**.
  - 리믹스 탭 드롭·붙여넣기 시 `main.ts` 전역 태그 추출 핸들러와의 충돌 차단, IndexedDB 메모리 폴백·일시 조회 오류 시 기존 레퍼런스 메타 영구 삭제 방어.
- **3안 동시 생성 비교 & 결과 칩 개별 ON/OFF (`src/remix-core/slots.ts`, `history-tree.ts`, `engine.ts`):**
  - 고급 모드 `1안 | 3안 동시 비교(보수·균형·파격)` 토글 및 결과 카드 상단 3안 세그먼트 탭 전환(`getVariantGroupNodes`).
  - 결과 칩 개별 ON/OFF 드로어(`toggleOutputItemDisabled` / `resetOutputDisabledItems`), 출력 프로필(`tags-only` / `natural-prose`)과 칩·승격 동작 일치(`getEffectiveOutputItems`), 커밋된 수동 편집본(`manualOverride`) 칩 토글 시 원본 보존 `'칩 편집'` 자식 분기 생성, `editDraftSeq` 기반 저장 대기 초안 보호.
- **고급 히스토리 상세 Diff & 커스텀 레시피 관리 (`src/remix-core/presets.ts`, `src/remix/prefs-storage.ts`):**
  - 히스토리 행 `+N -M ▾` 상세 Diff 패널(`disabledItemIds` 반영 활성 항목 비교) 및 3안 배지 표시.
  - 고급 모드 커스텀 레시피 `+ 현재 설정 저장`·덮어쓰기·삭제 및 JSON 내보내기/가져오기(`importRecipesJsonWithReport`, 최대 200건 + 초과/무효 안내), Web Locks(`navigator.locks`) 기반 다중 창 직렬화 및 `chrome.storage.onChanged` 실시간 동기화.
- **검증:** 모드 B 1차(Codex 7건 + Claude `cc1` 7건 → 통합 9건 전수 반영) + 2차 증분(Codex 5건 전수 반영) · `typecheck` · `vitest` 16개 파일 120/120 PASS · `build` PASS · 420×860/2450 4종 데모 캡처 시각 확인 완료.

## 바로 할 다음 작업 (우선순위 순)
1. **Prompt Remix Phase 3 (`.local/handoff.md` 기준):**
   - `↗ 새 탭 넓게 보기(remix.html)` 풀사이즈 2~3컬럼 워크스페이스(동일 IndexedDB 실시간 공유).
   - `npm.cmd run build:remix-core` 독립 ESM + `.d.ts` 번들 출력 스크립트 추가.
2. **v0.6.0 릴리스 패키징:** 버전 업(`package.json`·`manifest.json`·`APP_VERSION_FALLBACK`) 후 `npm.cmd run release:pack`으로 배포 ZIP·`latest.json`·`.sha256` 생성.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 로컬 경로·사내 정보·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `docs/prompt-remix-design.md` — 프롬프트 리믹스 확장팩 확정 설계서
- `.local/handoff.md` — Phase 2 → Phase 3 세션 인계서 (git 미추적)
