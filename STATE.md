# 현재 작업 상태 (Working Memory — 덮어쓰기 전용, ≤ 100줄)

- **갱신:** 2026-12-21 · **브랜치/버전:** `main` (`v0.2.0` 준비 중)
- **현재 단계:** `vibe-hub/04_lab`에서 독립 저장소(`qoalsrb88/booru-tag-extractor`)로 졸업 완료, GitHub Releases 기반 1클릭 업데이터(`업데이트.bat` + 사이드 패널 새 버전 알림) 구현 진행 중

## 방금 끝난 일
- 독립 프로젝트 생성 및 3-Tier(`AGENTS.md`·`STATE.md`·`docs/`) 초기화.
- 프롬프트 출력창 중앙 배치·드래그 높이 조절(64~420px), Booru 6종 포스트 상단·검색 목록 썸네일 퀵 복사 버튼, Gelbooru 세로 정렬 보정 반영 완료(`vitest` 25/25 PASS).

## 바로 할 다음 작업 (우선순위 순)
1. 사이드 패널 새 버전 확인·알림 배지 + Windows `업데이트.bat`/`update.ps1` + `scripts/package-release.mjs` 구현.
2. `typecheck` · `test` · `build` · 업데이터 실전 검증 · 시각 캡처 및 모드 B 이종 교차 리뷰 완료.
3. GitHub 공개 저장소(`qoalsrb88/booru-tag-extractor`) 푸시 및 `v0.2.0` 릴리스 게시.

## 열린 결정 / 주의사항
- `models/` 내 사용자 동봉 `.onnx`/`.csv`는 빌드·업데이트 모든 경로에서 반드시 보존.
- 공개 저장소이므로 개인 경로·민감 정보·내부 주소 유입 금지.

## 이번 작업에서 읽을 파일
- `AGENTS.md` — 프로젝트 불변식 및 검증 명령
- `README.md` — 설치·업데이트·릴리스 가이드
