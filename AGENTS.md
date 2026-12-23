# booru-tag-extractor — 에이전트 기준 문서 (Hot Memory 정본)

> 이 파일은 모든 에이전트가 따르는 **유일한 루트 지침**이다(`CLAUDE.md`·`GEMINI.md`는 `@AGENTS.md` 포인터). **200줄 이내**로 유지하며 세부 문서는 필요할 때만 읽는다.

## 1. 세션 진입 & 문서 포인터

새 세션 시작 시 **`STATE.md`를 가장 먼저** 읽어 현재 작업 상태를 복원한다.

| 언제 읽는가 | 파일 | 내용 |
|---|---|---|
| **매 세션 시작 (필수)** | `STATE.md` | 현재 커밋·버전, 방금 끝난 일, 다음 할 일 |
| 설계 근거·이력 확인 시 | `docs/decisions.md` | 한 줄 결정 기록 |
| 설치·빌드·릴리스 확인 시 | `README.md` | 포터블 설치, 업데이트, 릴리스 패키징 절차 |
| 과거 완료 단계 조회 시 | `docs/archive/` | 완료·압축된 과거 문서 |

## 2. 프로젝트 개요 & 핵심 불변식

- **한 줄 목표:** 별도 Python/로컬 서버 없이 **Booru 6종 원본 태그 자동 파싱·페이지 내 퀵 복사**와 **브라우저 내장 ONNX Runtime Web(WebGPU → WASM) WD14 v3 로컬 AI 태거**를 제공하는 MV3 포터블 크롬 확장 프로그램.
- **기술 스택:** Manifest V3 · TypeScript · Vite 6 · `onnxruntime-web` · Vitest (`happy-dom`).
- **절대 불변식 (회귀 금지):**
  - **Windows PowerShell 명령:** `npm`/`npx` 대신 `npm.cmd` / `npx.cmd` 사용.
  - **MV3 제약:** 인라인 `<script>`·인라인 이벤트 핸들러 금지, `openPanelOnActionClick` 오타 금지, `sidePanel.open()`은 user gesture 동기 턴 호출, `onMessage` 비동기 시 `return true`.
  - **비동기·메모리 안전:** `targetGen` stale-async 가드 · `activeModelLoadPromise` 단일화 · 워커 `taskQueue` 직렬화 · 새 세션 성공 후 기존 세션 해제 구조를 깨뜨리지 않는다.
  - **포터블 모델 보존:** `scripts/build.mjs`와 Windows 업데이터(`updater/update.ps1`)는 사용자의 `models/` 동봉 모델(`.onnx`/`.csv`)을 절대 삭제하거나 덮어쓰지 않는다.
  - **공개 저장소 경계:** 개인 로컬 경로·사내 정보·비밀값을 저장소에 커밋하지 않는다.
  - 모든 설명·주석·커밋 메시지는 한국어를 기본으로 한다.

## 3. 실행 및 검증 명령 (커밋 전 필수 통과)

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- UI/레이아웃 변경 시 `dist/sidepanel/sidepanel.html?demo=1` (420×860) 캡처를 직접 열어 시각 확인 후 완료로 보고한다.
- 릴리스 패키징 시 `npm.cmd run release:pack`으로 ZIP·`latest.json`·`.sha256`를 생성한다.
- 새 버전 릴리스 완료 후 로컬 안내 설정(`.local/release-notify.md`, git 미추적)이 존재하면, 해당 채널에 패치노트 공지 댓글을 올릴지 사용자에게 먼저 제안한다(확인 후 발송).

## 4. Git 및 컨텍스트 운영

- 원격: 공개 GitHub(`qoalsrb88/booru-tag-extractor`), 기본 브랜치 `main`. 커밋 이메일은 `44153849+qoalsrb88@users.noreply.github.com` 사용.
- 마일스톤 완료 시 `STATE.md`(≤ 100줄)를 갱신하고, 문서 비대화 시 `docs/archive/`로 `git mv` 아카이빙한다.
