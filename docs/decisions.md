# 결정 기록

한 줄에 결정 하나. 날짜 · 결정 · 이유(근거).

- 2026-12-21 · 3-Tier 컨텍스트 관리 구조(`AGENTS.md` + `STATE.md` + `docs/archive/`) 채택 · 장기 AI 협업 시 Context Rot 방지
- 2026-12-21 · `vibe-hub/04_lab`에서 독립 공개 저장소(`qoalsrb88/booru-tag-extractor`)로 졸업 · 소수 지인 대상 무인증 GitHub Releases 배포 및 버전 태그 관리 분리
- 2026-12-21 · 프롬프트 출력창 중앙 배치(64~420px 드래그 조절) 및 Booru 포스트 상단 좌측·검색 목록 썸네일 퀵 복사 도입 · 긴 세로 이미지 스크롤 제거 및 마우스 동선 최소화
- 2026-12-21 · TagOrganizer-Public 표준 팩(`tagpack.json.gz` + `core.js`) 단방향 동기화 및 Service Worker 단일 로드 채택 · 이중 분류 사전 관리 방지, 썸네일 폴백 캐릭터/작가 필터 보장, Content Script 경량 유지(`public/data/tagpack.json.gz`는 Git 미커밋·릴리스 ZIP 동봉)
- 2026-12-21 · 기본 프리셋 '캐릭터 디자인'(외형·의상·종족 + 선택적 소품·무기 토글) 및 NAI 기본 문법(`escapeParens: false`), 쉼표·밑줄→공백 설정 탭 이동 채택 · AI 디자인 레퍼런스 추출 동선 최소화 및 v1→v2 1회 설정 마이그레이션 적용
- 2026-12-21 · 우클릭 컨텍스트 메뉴 '태그 바로 복사 (현재 프리셋명)'에 스마트 하이브리드(Booru 원본 우선 → 열린 사이드 패널 모델 재사용 → Offscreen 무음 추론·3분 유휴 언로드) 채택 · Pinterest 등 일반 이미지 사이트에서 패널 미오픈 원클릭 복사 및 VRAM 2중 점유 방지
- 2026-12-21 · 마지막 쉼표(`trailingComma`)·TagOrganizer 기본 레이아웃 세부 섹션별 줄바꿈(`lineBreakByCategory`) 기본 ON 및 프롬프트 창·태그 칩 양쪽 세부 섹션별 옅은 색상 팔레트 채택 · 전체 프롬프트 중간 삽입 워크플로 편의성과 다크 테마 내 카테고리 시인성 확보
- 2026-12-21 · 이미지 우클릭 컨텍스트 메뉴 기본값을 '태그 바로 복사만(1뎁스 직통)'으로 변경하고 설정에서 3가지 모드(`quick-copy` / `sidepanel` / `both`) 선택 제공 · Chrome의 2항목 이상 강제 서브메뉴 묶음으로 인한 불필요한 뎁스 이동 제거
- 2026-12-23 · `모델 · 설정` 탭(`#panel-model`)을 상단 3탭 유지 + 내부 고정 4단 서브탭(`AI 모델` · `VLM` · `태그·화면` · `연동·정보`), 로컬 커스텀 모델 기본 접힘, VLM 연결/옵션 2카드 분리 및 딥링크 라우팅(`model-subtabs.ts`)으로 재구성 · 8카드 장거리 스크롤 해소 및 125% 글꼴 확대 시 상단 메인 탭 레이아웃 안정성 확보
- 2026-12-23 · Prompt Remix Phase 3 풀사이즈 새 탭(`remix/remix.html`)에 `BroadcastChannel`(`src/remix/sync-bus.ts`) 기반 다중 창 IndexedDB 실시간 동기화를 도입하고, `src/remix-core/`는 `tsconfig.remix-core.json`(`lib: ["ES2022"], types: []`) + `build:remix-core`로 Zero-DOM 독립 ESM + `.d.ts` 번들 추출을 구조적으로 강제 · 사이드패널과 풀사이즈 워크스페이스 간 데이터 일관성 및 타 프로젝트 이식성 확보
