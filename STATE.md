# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-22 · **브랜치/버전:** `main` (`v0.4.0` 릴리스 완료)
- **현재 단계:** `v0.4.0` 패키징(`booru-tag-extractor-v0.4.0.zip` · `latest.json` · `.sha256`) 및 GitHub Releases 게시 완료

## 방금 끝난 일
- **Gelbooru 전용 검색 퀵 필터 바 (`src/booru/gelbooru-query.ts`, `src/booru/gelbooru-search-bar.ts`):**
  - 순수 쿼리 엔진: `{ ~ }` OR 그룹·괄호 태그·복수 커스텀 `sort:`/`score:`·상속 키(`constructor` 등) 보존, 등급 단일 포함+다중 제외 불변식·`SFW` 프리셋, 공식 AI 태그(`ai-generated`, `ai_generated` 호환), `buildGelbooruSearchUrl()` 명시적 목록 URL 이동.
  - 실사이트 DOM 계측 기반 UI: 목록 페이지 `#container` CSS Grid 4행(`div.searchArea` 바로 아래 `input#tags-search` 좌측선 칼정렬), 메인 홈 검색창 밀착 및 `body` `index_back.png` 배경 Y축 보정, 세그먼트 컨트롤·단색 SVG 아이콘·커스텀 셀렉트·자동완성 비간섭·`⚡즉시` 독립 저장소(`GELBOORU_SEARCH_PREFS`)·설정 ON/OFF 토글.
  - 모드 B 3계열 교차 리뷰(Codex 1·2차 + Claude `cc1`) 결함 전량 반영.
- **VLM 심층 보강 (`src/vlm/*`, `src/sidepanel/*`, `src/shared/tag-format.ts`):**
  - 6종 백엔드(`Gemini`/`OpenAI`/`OpenRouter`/`Ollama`/`LM Studio`/`커스텀`), 칩 개별 토글, 추론 강도(`reasoningEffort`), **전체 가중치 슬라이더(NAI/로컬 문법 자동 변환)**, ONNX 무해 경고 배지 억제 포함.
- **`v0.4.0` 릴리스 및 검증:** `typecheck` · `vitest` 81/81 PASS · `build` · `release:pack` · `v0.4.0` 태그 및 GitHub Releases 게시 완료.

## 바로 할 다음 작업 (우선순위 순)
1. 배포 ZIP(`booru-tag-extractor-v0.4.0.zip`) 및 `업데이트.bat` 실환경 스모크 테스트.
2. 필요 시 2단계 확장(Gelbooru 커스텀 프리셋/고정 필터 · VLM 멀티캐릭터 분리 뷰) 검토.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 해시 검증(`release:pack`) 필수.
- 공개 저장소이므로 개인 경로·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `README.md` — 포터블 설치·업데이트·릴리스 절차
