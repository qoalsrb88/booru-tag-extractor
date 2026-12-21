# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-21 · **브랜치/버전:** `main` (`v0.2.0` 릴리스 준비 완료)
- **현재 단계:** `TagOrganizer-Public` 기반 추출 프리셋 4종 · NAI 기본 문법 · 우클릭 `태그 바로 복사 (현재 프리셋명)` 스마트 하이브리드(Offscreen 무음 추론) 구현 및 모드 B 교차 리뷰 완료

## 방금 끝난 일
- `TagOrganizer-Public` 단방향 동기화(`scripts/sync-tagorg.mjs`, `src/vendor/tagorg-core.js`, `public/data/pack_info.json`) 및 `.gitignore`·`build.mjs`·`package-release.mjs`·`update.ps1` 연동 완료.
- 시맨틱 추출 프리셋 4종(`캐릭터 디자인` 기본 + `+ 소품·무기` 보조 토글 / `씬 전체` / `포즈 · 구도` / `전체 원본`), 의미 순서 정렬, NAI 기본 문법(`escapeParens: false`) 및 `v1 → v2` 설정 1회 마이그레이션 구현.
- 사이드 패널 UI 개편(프리셋 바, `NAI | 로컬 \( \)` 토글, 고급 포맷 분리, 의미 그룹 칩·제외 태그 접이식 예외 포함) 및 420×860 시각 캡처 확인 완료.
- 일반 웹 이미지(Pinterest·X·Pixiv 등) 우클릭 컨텍스트 메뉴 **`태그 바로 복사 (현재 프리셋명)`** 구현: Booru 포스트 메인 이미지 원본 즉시 복사 + 열린 사이드 패널 모델 재사용(로컬 모델 포함) + Offscreen Document 무음 백그라운드 추론/클립보드 복사(3분 유휴 자동 언로드).
- `vitest` 48/48 PASS · `typecheck` · `build` · `release:pack` 통과 및 모드 B 이종 교차 리뷰(Codex + Claude) 반영 완료.

## 바로 할 다음 작업 (우선순위 순)
1. 실제 크롬 확장 로드 상태에서 Pinterest/Danbooru 우클릭 `태그 바로 복사` 및 프리셋·문법 전환 스모크 확인.
2. GitHub Releases `v0.2.0` (`booru-tag-extractor-v0.2.0.zip`, `latest.json`, `.sha256`) 게시.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- `public/data/tagpack.json.gz`는 `.gitignore` 대상이며 릴리스 전 `npm.cmd run sync:tagorg` 후 `release:pack` 실행 필수(해시 불일치 시 자동 차단).
- 공개 저장소이므로 개인 경로·민감 정보·내부 주소 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `README.md` — 설치·동기화·업데이트·릴리스 가이드
