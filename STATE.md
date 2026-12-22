# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-22 · **브랜치/버전:** `main` (`v0.3.0` + VLM 심층 보강 + Gelbooru 검색 퀵 필터 바 반영)
- **현재 단계:** Gelbooru 전용 검색 퀵 필터 바 구현 · 3계열 교차 리뷰(Codex 1·2차 + Claude `cc1`) 완료 · `main` 통합 완료

## 방금 끝난 일
- **신규 `src/booru/gelbooru-query.ts` (순수 쿼리 파서 · 편집기 · URL 빌더):**
  - 중괄호 `{ ~ }` OR 그룹·괄호 태그·단일/복수 커스텀 `sort:`·`score:` 원문·`Object.prototype` 상속 키(`constructor` 등)를 손상 없이 보존.
  - 등급(`G/S/Q/E`) 단일 포함(`+`) + 다중 제외(`−`) 불변식(파싱·토글 일관) + 원클릭 `SFW`(`-rating:questionable -rating:explicit`), 출력 풀네임 고정 + 약어(`g/s/q/e/safe`) 호환 파싱.
  - 공식 AI 태그명 `ai-generated` 출력(`ai_generated` 호환 파싱), `animated`/`highres` 3상태 토글, `all` 플레이스홀더 자동 정리, `buildGelbooruSearchUrl()` 명시적 목록 URL 생성(`pid` 1페이지 초기화).
- **신규 `src/booru/gelbooru-search-bar.ts` 및 설정·콘텐츠 스크립트 연동:**
  - Gelbooru 목록 페이지(`s=list` 썸네일 그리드 상단 1줄 바) + 메인 홈(검색 폼 아래) 자동 주입, 라이트/다크 테마 자동 감지, 검색창(`#tags-search`) 양방향 동기화(URL 초기 복원·DOM 교체 즉시 재연결·`blur`/무이벤트 자동완성 대응).
  - `⚡즉시` 검색 모드를 독립 저장 키(`STORAGE_KEYS.GELBOORU_SEARCH_PREFS`)로 분리해 사이드 패널 `SETTINGS` 저장 경합 차단, `sidepanel.html` 5번 카드에 ON/OFF 토글(`showGelbooruSearchBar`) 추가.
- **검증:** `vitest` 77/77 PASS(신규 16건 포함) · `typecheck` · `build` 통과 · 라이트/다크 목록·홈 퀵 바 및 420×860 사이드 패널 시각 캡처 확인 · 모드 B 3계열 교차 리뷰(Codex 1·2차 + Claude `cc1`) 결함 전량 반영.

## 바로 할 다음 작업 (우선순위 순)
1. 크롬 확장 로드 상태에서 실제 Gelbooru 목록/홈 페이지 퀵 필터 바 및 VLM 연동 스모크 테스트.
2. 필요 시 Gelbooru 커스텀 프리셋/고정 필터(2단계) 또는 VLM 2단계 검토 및 다음 버전 릴리스 패키징(`sync:tagorg` → `release:pack`).

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 `npm.cmd run sync:tagorg` 후 `release:pack` 실행 필수.
- 공개 저장소이므로 개인 경로·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `src/booru/gelbooru-query.ts` · `src/booru/gelbooru-search-bar.ts` — Gelbooru 검색 퀵 필터 바 모듈
