# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-21 · **브랜치/버전:** `main` (`v0.3.0` + NAI v5 하이브리드 VLM 심층 보강 1단계 반영)
- **현재 단계:** VLM 심층 보강(1단계: 기존 태그 앵커 + NAI v5 자연어 보강 블록) 구현 · 3계열 교차 리뷰(Codex + Claude) 완료 · `main` 통합 완료

## 방금 끝난 일
- **신규 `src/vlm/` 계층 구현 (`types`, `storage`, `image-prepare`, `prompt-builder`, `providers`, `client`):**
  - 6종 백엔드(`Gemini` · `OpenAI` · `OpenRouter` · `로컬 Ollama` · `로컬 LM Studio` · `커스텀 OpenAI 호환`)별 URL·모델·API 키를 독립 보존하며, API 키는 `chrome.storage.local`의 별도 키(`booruTagExtractor.vlmSecrets.v1`)로 격리·단일 원자 저장(`saveVlmProviderAtomic`) 및 다중 창 동기화 지원.
  - 전송 전 장변 768/1024/1536px JPEG 리사이즈·압축, 현재 추출 프리셋(`캐릭터 디자인`/`씬 전체`/`포즈·구도`/`전체 원본`) 스코프 자동 연동, 구문형/문장형·강도 3단계·추론 강도(`reasoningEffort`: `auto`/`low`/`medium`/`high` + 미지원 파라미터 세션 캐시)·추가 지시문 지원, JSON 파싱 실패 시 폴백 파서 및 세션 LRU 캐시(24건)·`AbortController` 취소·`targetGen` 가드 적용.
  - 클라우드 안전 필터 거절(`refusal`) 시 기존 태그 100% 보존 + 설정된 실제 루프백 로컬 백엔드 원클릭 재시도(`requireLoopback` 재검증) + `service-worker.ts` 로컬 루프백 `Origin` 헤더 제거 DNR 규칙 추가.
- **사이드 패널 UI·복사 포맷 통합 (`tag-format.ts`, `sidepanel.html/css`, `main.ts`):**
  - `태그 결과` 탭에 `V5 보강` 수동 버튼(우클릭·Booru 퀵 복사는 기존 0원·즉시 동작 유지), `V5 자연어 보강` 칩 카드(개별 ON/OFF 토글 · 전체 끄기/켜기 · 보강만 복사 · 다시 생성), 복사 프롬프트 하단 V5 세그먼트 실시간 결합.
  - `모델 · 설정` 탭에 `6. VLM 심층 보강 (NAI v5 자연어 · 선택)` 카드 추가(모델 목록 조회·연결 테스트·원격 `http://` 경고).
- **검증:** `vitest` 62/62 PASS · `typecheck` · `build` 통과 · 420×860 `?demo=1` 시각 검증 완료 · 모드 B 3계열 교차 리뷰(Codex 1·2차 + Claude `cc1` 1·3차) 결함 전량 반영.

## 바로 할 다음 작업 (우선순위 순)
1. 크롬 확장 로드 상태에서 실제 Gemini / OpenRouter / 로컬 Ollama(`qwen2.5vl`) 연동 스모크 테스트.
2. 필요 시 2단계 확장(멀티캐릭터 `Base` + `Character 1..N` 분리 뷰 · 스트리밍) 검토 및 다음 버전 릴리스 패키징(`sync:tagorg` → `release:pack`).

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 `npm.cmd run sync:tagorg` 후 `release:pack` 실행 필수.
- 공개 저장소이므로 개인 경로·API 키·민감 정보 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `src/vlm/*` — VLM 심층 보강 모듈
