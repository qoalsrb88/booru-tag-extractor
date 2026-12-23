# Booru Tag Extractor (100% 브라우저 내장 MV3 포터블 크롬 확장)

별도의 Python·CUDA·로컬 서버 설치 없이, **Booru 6종 원본 태그 자동 추출·페이지 내 퀵 복사**와 **브라우저 내장 `ONNX Runtime Web (WebGPU → WASM 폴백)` AI 이미지 태거**를 하나의 사이드 패널에서 제공하는 포터블 크롬 확장 프로그램입니다.

## 주요 기능

- **Booru 6종 자동 감지 · 원본 태그 추출 · 페이지 내 퀵 복사:** Danbooru, Gelbooru, Safebooru, Yande.re, Konachan, Rule34 포스트 페이지 진입 시 카테고리별 원본 태그 즉시 표시 + 원클릭 **AI 재추론·비교(일치/원본만/AI만/합집합)**, 그리고 포스트 이미지 바로 위 좌측 상단·검색 목록 각 썸네일 아래에 **페이지 내 퀵 복사 버튼** 자동 주입(설정 탭에서 표시 여부 토글 가능)
- **Gelbooru 전용 검색 퀵 필터 바:** Gelbooru 목록(`s=list`) 상단 검색창 바로 아래와 메인 홈에 컴팩트 1줄 필터 바를 자동 주입해 등급(`G`/`S`/`Q`/`E` 3상태 포함/제외 + 원클릭 `SFW`), 정렬(`sort:`), 점수(`score:`), 실전 태그(`애니`/`AI`/`고화질`)를 클릭만으로 조합·즉시 검색할 수 있습니다(설정 탭에서 ON/OFF 토글 가능).
- **VLM 심층 보강 (NAI v5 자연어 · 선택):** 기존 태그를 앵커로 삼아 태그만으로 잡기 어려운 재질·조명·손동작·표정·배경 디테일을 자연어로 보강합니다. 6종 백엔드(`Gemini` · `OpenAI` · `OpenRouter` · `로컬 Ollama` · `로컬 LM Studio` · `커스텀 OpenAI 호환`), 칩 개별 ON/OFF, 추론 강도(`reasoningEffort`), **전체 기준 및 개별 문장 가중치 드로어·프리셋(NAI `w::…::` / 로컬 `(…:w)` 자동 변환)**, V5 줄바꿈 정책(`가중치별`/`줄마다`/`붙임`), 한글 번역 동시 수신, 클라우드 안전 필터 거절 시 로컬 폴백 재시도를 지원합니다. *(유료 API 없이 로컬 GPU로 구동하는 모델 추천·연동법은 [로컬 VLM 심층 보강 가이드](docs/local-vlm-guide.md) 참고)*
- **프롬프트 리믹스(Prompt Remix) 확장팩 & 풀사이즈 새 탭 워크스페이스:** 추출한 태그·V5 프롬프트를 `+ 리믹스`로 재료 카드 보관함에 쌓고, **심플 ↔ 고급 2모드**, **4단계 창의성 스펙트럼(`정합`·`조화`·`변주`·`파격`)**, **멀티 레퍼런스 이미지(카드 이미지 참조 포함 최대 6장 · 768px 자동 압축)**, **3안 동시 비교(보수·균형·파격)**, **결과 칩 개별 ON/OFF**, **다중 루트 분기 히스토리 트리 & 상세 Diff**, **커스텀 레시피 저장/JSON 내보내기·가져오기**를 지원합니다. 상단 `↗ 넓게` 버튼으로 사이드패널과 동일 IndexedDB를 실시간 공유하는 **풀사이즈 2~3컬럼 워크스페이스(`remix.html`)**를 열 수 있으며, `src/remix-core/`는 Zero-DOM 순수 TS 코어(`npm.cmd run build:remix-core`)로 타 프로젝트에 독립 이식 가능합니다.
- **일반 웹 이미지 입력 4종 + 우클릭 태그 바로 복사:** Pinterest·X·Pixiv 등 어느 웹페이지에서든 이미지 우클릭 → **`태그 바로 복사 (현재 프리셋명)`**으로 사이드 패널을 열지 않고 백그라운드 AI 추론 후 클립보드에 즉시 복사(열린 사이드 패널 모델 자동 재사용, Booru 포스트 메인 이미지는 원본 태그 즉시 복사). 그 외 `사이드 패널에서 상세 추출`, 현재 페이지 이미지 자동 스캔, `Ctrl+V` 붙여넣기, 로컬 이미지 드래그&드롭 지원
- **CORS/Referer 차단 우회:** 확장 권한 `fetch()` + 확장 자체 요청(`initiatorDomains: [chrome.runtime.id]`)으로만 한정된 동적 `declarativeNetRequest` Referer 규칙(Pixiv `pximg.net`·Booru CDN 등) + Content Script 캔버스 폴백
- **3중 하이브리드 포터블 모델 공급:**
  1. `models/<프리셋ID>/` 동봉 파일 자동 감지 (완전 오프라인 포터블)
  2. 공식 `SmilingWolf` Hugging Face 레포 원클릭 스트리밍 다운로드 + 브라우저 **OPFS 영구 캐시** (`wd-swinv2-tagger-v3`, `wd-vit-tagger-v3`, `wd-convnext-tagger-v3`)
  3. 로컬 `.onnx` + `selected_tags.csv` 직접 불러오기 (+ 전처리 프로필 선택)
- **TagOrganizer 기반 시맨틱 추출 프리셋 4종 & 의미 정렬:** 기본 프리셋 **`캐릭터 디자인`**(외형·의상·종족만 추출, `+ 소품·무기` 보조 토글 지원), **`씬 전체`**(메타·그림체·캐릭터 제외), **`포즈 · 구도`**, **`전체 원본`**을 지원하며 시맨틱 프리셋에서는 `TagOrganizer` 의미 순서로 자동 정렬합니다. 제외된 태그는 하단 접이식 목록에서 클릭해 예외 포함할 수 있습니다.
- **프롬프트 실전 편집·복사 & 한/영 대조:** 중앙 배치된 **드래그 높이 조절(64~420px, 저장 유지) 프롬프트 출력창 & 복사 버튼**, **NAI 기본 문법(괄호 이스케이프 안 함) ↔ 로컬(`\( \)`, SDXL/ILXL/Anima 등)** 즉시 전환, **`EN | 한·영 | 한글` 3단 표시 전환 + 하단 고정 1줄 영↔한 호버 대조 바**(복사 프롬프트는 영문 유지), 칩 개별 클릭 토글, 주요 섹션 접기/펼치기, General/Character 임계값 실시간 슬라이더(재추론 0), 영구 블랙리스트
- **체계화된 `모델 · 설정` 4단 서브탭 & 글꼴 크기 옵션:** 상단 고정 4단 서브탭(`AI 모델` · `VLM` · `태그·화면` · `연동·정보`)과 상태 도트·딥링크 연동으로 탐색 피로를 줄였으며, `Pretendard` 기반 **전체 UI 배율(85~125%)** 및 **복사 프롬프트 글자 크기(UI 연동/독립 0.5px 스텝퍼)** 조절을 지원합니다.
- **1클릭 업데이트 알림 & Windows 업데이터:** 사이드 패널에서 GitHub Releases 최신 버전을 자동 감지해 알림 배지를 표시하며, 배포 폴더의 `업데이트.bat` 더블클릭으로 `models/` 폴더를 보존한 채 SHA-256 무결성 검증 후 안전하게 최신 버전으로 갱신합니다.

## 지인 / 일반 사용자 포터블 설치 및 업데이트 방법

1. [GitHub Releases](https://github.com/qoalsrb88/booru-tag-extractor/releases/latest)에서 최신 `booru-tag-extractor-vX.Y.Z.zip`을 다운로드해 원하는 폴더에 압축을 풉니다.
2. 크롬(또는 Edge/Brave) 주소창에 `chrome://extensions`를 입력하고 우측 상단 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램 로드** → 압축을 푼 폴더(`manifest.json`과 `업데이트.bat`이 있는 폴더)를 선택합니다.
4. **추후 업데이트:** 사이드 패널 상단에 새 버전 알림이 뜨면 해당 폴더 안의 **`업데이트.bat`을 더블클릭**한 뒤 `chrome://extensions`에서 **새로고침(↻)** 버튼을 1번만 누르세요.

### 빠른 시작 시각 가이드

| 1. 30초 포터블 설치 & 첫 세팅 | 2. 클릭 한 번으로 끝나는 핵심 사용법 |
| :---: | :---: |
| ![30초 포터블 설치 & 첫 세팅 가이드](docs/guide/01-install-setup.png) | ![클릭 한 번으로 끝나는 핵심 사용법](docs/guide/02-usage-core.png) |

## 개발자 빌드 및 릴리스 패키징

```powershell
# 의존성 설치 및 TagOrganizer 분류 팩 동기화 (Windows PowerShell에서는 npm.cmd 사용)
npm.cmd install
npm.cmd run sync:tagorg
npm.cmd run typecheck
npm.cmd test
npm.cmd run build

# @prompt-remix/core 독립 ESM + .d.ts 번들 빌드 (dist-remix-core/ 생성)
npm.cmd run build:remix-core

# 배포용 릴리스 ZIP + latest.json + .sha256 패키징 (release/ 생성)
npm.cmd run release:pack -- --notes "릴리스 요약 문구"
```

## 태그 분류 엔진 출처 및 라이선스

- 시맨틱 태그 분류 코어(`src/vendor/tagorg-core.js`)와 릴리스 동봉 태그 팩(`data/tagpack.json.gz`)은 [TagOrganizer-Public](https://github.com/qoalsrb88/TagOrganizer-Public) (MIT 라이선스)에서 단방향 동기화(`npm.cmd run sync:tagorg`)합니다.
- 원본 태그 목록 출처는 [DraconicDragon/dbr-e621-lists-archive](https://github.com/DraconicDragon/dbr-e621-lists-archive) (Unlicense)이며, 외부 유래 태그·별칭에는 각 출처의 조건이 적용됩니다.
- Git 저장소 비대화를 막기 위해 `public/data/tagpack.json.gz`는 `.gitignore` 처리되어 있으며, 지인 배포용 GitHub Releases ZIP에는 자동 포함됩니다.

## 완전 오프라인 모델 동봉 및 FP16 경량화 (선택)

- **권장 배치:** `models/wd-swinv2-tagger-v3/`에 `model.onnx`와 `selected_tags.csv`를 두면 오프라인에서 즉시 로드됩니다. (`scripts/build.mjs` 및 `업데이트.bat` 모두 `models/` 내 사용자 파일을 보존합니다.)
- 원본 FP32 모델(~446MB)을 절반 크기(~223MB)로 줄이려면 동봉된 보조 스크립트를 사용할 수 있습니다.

```powershell
pip install onnx onnxconverter-common
python scripts/convert-fp16.py model.onnx public/models/wd-swinv2-tagger-v3/model.onnx
```
