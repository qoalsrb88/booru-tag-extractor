# 포터블 오프라인 모델 동봉 폴더 (`public/models/` → `dist/models/`)

이 폴더에 태거 모델 파일을 미리 넣어두면 확장 프로그램이 **인터넷 다운로드 없이 즉시 오프라인으로 감지·로드**합니다.

- **개발·재빌드 환경:** `public/models/<프리셋ID>/`에 넣으면 매 빌드마다 `dist/models/`로 자동 복사됩니다.
- **이미 빌드된 포터블 `dist/` 폴더:** `dist/models/<프리셋ID>/`에 직접 넣어도 되며, 이후 재빌드 시에도 `dist/models/` 안의 사용자 파일은 삭제되지 않고 보존됩니다.

## 배치 규칙

1. 프리셋별 전용 폴더 (권장):
   - `models/wd-swinv2-tagger-v3/model.onnx` + `selected_tags.csv`
   - `models/wd-vit-tagger-v3/model.onnx` + `selected_tags.csv`
   - `models/wd-convnext-tagger-v3/model.onnx` + `selected_tags.csv`
2. 단일 기본 모델 동봉 (기본 프리셋 `wd-swinv2-tagger-v3`에만 적용):
   - `models/model.onnx` + `models/selected_tags.csv`

> 파일을 넣지 않아도 사이드 패널에서 **원클릭 Hugging Face 다운로드(OPFS 영구 캐시)** 또는 **로컬 파일 직접 불러오기**로 바로 사용할 수 있습니다.
