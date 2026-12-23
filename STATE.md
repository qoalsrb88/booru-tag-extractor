# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-23 · **브랜치/버전:** `main` (`v0.5.0` 기반 `v0.6.0-alpha` Prompt Remix Phase 1 통합 완료)
- **현재 단계:** **프롬프트 리믹스(Prompt Remix) 확장팩 Phase 1 완료 및 `main` 통합** → 다음 세션에서 **Phase 2 (멀티 레퍼런스 이미지 첨부 · 3안 동시 비교 · 칩 개별 토글 · 커스텀 프리셋 관리)** 착수 대기 (상세 인계: `.local/handoff.md`)

## 방금 끝난 일 (`Prompt Remix Phase 1`, 모드 B 3계열 교차 검수 2회 완료)
- **확정 설계서 ([docs/prompt-remix-design.md](docs/prompt-remix-design.md)):** 9개 핵심 의사결정(420px 사이드패널 `심플 ↔ 고급` 2모드, 텍스트 기본 전송 + 카드별 이미지 참조 ON, 최대 6장·768px 압축, NAI V5 하이브리드 기본, 공용 재료 보관함 + 다중 루트 분기 포레스트, Zero-DOM 순수 TS `src/remix-core/`) 정본화.
- **VLM 멀티모달 전송 일반화 (`src/vlm/providers.ts`):** `callVlmMultimodal`(0~N장 이미지·커스텀 온도·JSON 스키마) 추출, 기존 `callVlmVision` 100% 하위 호환 유지.
- **순수 TS 리믹스 코어 (`src/remix-core/*`):** Zero DOM / Zero Chrome API 무의존성 모듈(`types`, `slots`, `prompt-compiler`, `history-tree`, `presets`, `engine`, `README.md`) — 4단계 창의성 스펙트럼(`strict 0.25` → `balanced 0.55` → `creative 0.80` → `avantgarde 1.00`), 역할별 슬롯 추출, 하이브리드 수동 편집 자연어 보존(`parseEditedPromptWithBaseline`), 다중 루트 분기 포레스트, 내장 레시피 5종 + JSON Export/Import.
- **확장 어댑터 & 사이드패널 UI (`src/remix/*`, `src/sidepanel/remix/*`, `src/sidepanel/main.ts`, `src/sidepanel/sidepanel.html`):**
  - IndexedDB 단일 트랜잭션 원자 저장(`saveCardWithAssets`) 및 폴백 경고, `태그 결과` → `+ 리믹스` 원클릭 전송, 상단 `리믹스` 탭(설정 ON/OFF 토글), 심플/고급 2모드 UI, 노드별 미저장 초안 보존·분기(Fork)·재료 카드 재귀 승격.
- **검증:** 모드 B 1차(Codex 7건 + Claude `cc1` 7건 → 통합 10건 전수 반영) + 2차 증분(Codex 치명/높음 0건 + 중간 5·낮음 1건 전수 반영) · `typecheck` · `vitest` 15개 파일 111/111 PASS · `build` PASS · 420×860 4종 데모 캡처(`tags`, `remix simple`, `remix advanced`, `125%`) 시각 확인 완료.

## 바로 할 다음 작업 (우선순위 순)
1. **Prompt Remix Phase 2 (`.local/handoff.md` 기준 새 세션 착수):**
   - 레퍼런스 이미지 N장 첨부(드롭·붙여넣기·파일 선택, 최대 6장, 768px 압축, 고급 역할 라벨) + 카드별 `🖼️ 이미지 참조 ON` 토글.
   - 3안 동시 생성(보수/균형/파격 탭 비교) + 결과 태그·자연어 칩 개별 ON/OFF 드로어.
   - 고급 모드 노드 간 상세 Diff 미리보기 + 커스텀 레시피 프리셋 저장·수정·삭제 및 JSON Export/Import UI.
2. **Prompt Remix Phase 3:** `↗ 새 탭 넓게 보기(remix.html)` 풀사이즈 워크스페이스 + `build:remix-core` 독립 번들 추출.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 로컬 경로·사내 정보·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `docs/prompt-remix-design.md` — 프롬프트 리믹스 확장팩 확정 설계서
- `.local/handoff.md` — Phase 1 → Phase 2 세션 인계서 (git 미추적)
