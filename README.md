# Booru Tag Extractor (100% 브라우저 내장 MV3 포터블 크롬 확장)

별도의 Python·CUDA·로컬 서버 설치 없이, **Booru 6종 원본 태그 자동 추출·페이지 내 퀵 복사**와 **브라우저 내장 `ONNX Runtime Web (WebGPU → WASM 폴백)` AI 이미지 태거**를 하나의 사이드 패널에서 제공하는 포터블 크롬 확장 프로그램입니다.

## 주요 기능

- **Booru 6종 자동 감지 · 원본 태그 추출 · 페이지 내 퀵 복사:** Danbooru, Gelbooru, Safebooru, Yande.re, Konachan, Rule34 포스트 페이지 진입 시 카테고리별 원본 태그 즉시 표시 + 원클릭 **AI 재추론·비교(일치/원본만/AI만/합집합)**, 그리고 포스트 이미지 바로 위 좌측 상단·검색 목록 각 썸네일 아래에 **페이지 내 퀵 복사 버튼** 자동 주입(설정 탭에서 표시 여부 토글 가능)
- **일반 웹 이미지 입력 4종:** 이미지 우클릭 메뉴, 현재 페이지 이미지 자동 스캔(썸네일 선택), 클립보드 `Ctrl+V` 붙여넣기, 로컬 이미지 드래그&드롭
- **CORS/Referer 차단 우회:** 확장 권한 `fetch()` + 확장 자체 요청(`initiatorDomains: [chrome.runtime.id]`)으로만 한정된 동적 `declarativeNetRequest` Referer 규칙(Pixiv `pximg.net`·Booru CDN 등) + Content Script 캔버스 폴백
- **3중 하이브리드 포터블 모델 공급:**
  1. `models/<프리셋ID>/` 동봉 파일 자동 감지 (완전 오프라인 포터블)
  2. 공식 `SmilingWolf` Hugging Face 레포 원클릭 스트리밍 다운로드 + 브라우저 **OPFS 영구 캐시** (`wd-swinv2-tagger-v3`, `wd-vit-tagger-v3`, `wd-convnext-tagger-v3`)
  3. 로컬 `.onnx` + `selected_tags.csv` 직접 불러오기 (+ 전처리 프로필 선택)
- **프롬프트 실전 편집·복사:** 중앙 배치된 **드래그 높이 조절(64~420px, 저장 유지) 프롬프트 출력창 & 복사 버튼**, 카테고리 색상 칩 개별 클릭 토글, General/Character 임계값 실시간 슬라이더(재추론 0), 쉼표/공백 구분, 밑줄→공백 변환(카오모지 보호), 괄호 이스케이프 `\( \)`, 카테고리 필터, 영구 블랙리스트
- **1클릭 업데이트 알림 & Windows 업데이터:** 사이드 패널에서 GitHub Releases 최신 버전을 자동 감지해 알림 배지를 표시하며, 배포 폴더의 `업데이트.bat` 더블클릭으로 `models/` 폴더를 보존한 채 SHA-256 무결성 검증 후 안전하게 최신 버전으로 갱신합니다.

## 지인 / 일반 사용자 포터블 설치 및 업데이트 방법

1. [GitHub Releases](https://github.com/qoalsrb88/booru-tag-extractor/releases/latest)에서 최신 `booru-tag-extractor-vX.Y.Z.zip`을 다운로드해 원하는 폴더에 압축을 풉니다.
2. 크롬(또는 Edge/Brave) 주소창에 `chrome://extensions`를 입력하고 우측 상단 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램 로드** → 압축을 푼 폴더(`manifest.json`과 `업데이트.bat`이 있는 폴더)를 선택합니다.
4. **추후 업데이트:** 사이드 패널 상단에 새 버전 알림이 뜨면 해당 폴더 안의 **`업데이트.bat`을 더블클릭**한 뒤 `chrome://extensions`에서 **새로고침(↻)** 버튼을 1번만 누르세요.

## 개발자 빌드 및 릴리스 패키징

```powershell
# 의존성 설치 및 검증 (Windows PowerShell에서는 npm.cmd 사용)
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run build

# 배포용 릴리스 ZIP + latest.json + .sha256 패키징 (release/ 생성)
npm.cmd run release:pack -- --notes "릴리스 요약 문구"
```

## 완전 오프라인 모델 동봉 및 FP16 경량화 (선택)

- **권장 배치:** `models/wd-swinv2-tagger-v3/`에 `model.onnx`와 `selected_tags.csv`를 두면 오프라인에서 즉시 로드됩니다. (`scripts/build.mjs` 및 `업데이트.bat` 모두 `models/` 내 사용자 파일을 보존합니다.)
- 원본 FP32 모델(~446MB)을 절반 크기(~223MB)로 줄이려면 동봉된 보조 스크립트를 사용할 수 있습니다.

```powershell
pip install onnx onnxconverter-common
python scripts/convert-fp16.py model.onnx public/models/wd-swinv2-tagger-v3/model.onnx
```
