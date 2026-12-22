# 로컬 VLM 심층 보강 가이드 (NAI v5 자연어 · 무료/비검열)

유료 클라우드 API(Gemini · OpenAI · OpenRouter) 없이, 로컬 GPU에서 **Booru Tag Extractor**의 **VLM 심층 보강 (NAI v5 자연어)** 기능을 최대한 높은 품질로 구동하기 위한 모델 추천 및 연동 가이드입니다.

---

## 1. 이 확장 프로그램에서 좋은 로컬 VLM의 3가지 기준

`VLM 심층 보강`은 단순한 이미지 캡셔닝이 아니라 다음 조건을 동시에 요구합니다(`src/vlm/prompt-builder.ts` 기준).

1. **자연어 표현력:** 기존 Booru 태그가 놓치는 재질(레이스·광택·주름), 조명(림라이트·역광), 손가락·소품 접촉, 미세 표정, 배경 깊이감을 간결한 영어 구(`phrases`) 또는 문장(`sentences`)으로 군더더기 없이 묘사해야 합니다.
2. **지시 준수 & JSON 안정성:** 이미 추출된 앵커 태그를 반복하지 않고, 프리셋 스코프(예: `캐릭터 디자인` 프리셋에서 배경·조명 제외)와 카테고리별 JSON 스키마를 지켜야 합니다.
3. **과검열 회피 (비검열/Abliterated):** Booru 일러스트 특성상 순정 모델은 안전 정책 거절(`refusal`)이 뜰 수 있으므로, 비전 프로젝터(`mmproj`)가 온전히 유지된 **Abliterated(무검열) 빌드** 활용 여부가 중요합니다.

---

## 2. VRAM별 추천 모델 요약표

| VRAM 티어 (대표 GPU) | 최고 퀄리티 (Dense) | 속도·품질 균형 (**실사용 추천 · MoE**) | 이미지 생성 툴 병행 시 (경량) |
| :--- | :--- | :--- | :--- |
| **32GB VRAM**<br>(RTX 5090 등) | **Gemma 4 31B** (`Q5_K_M`~`Q6_K`, ~22~26GB)<br>**Qwen3.5-27B** (`Q6_K`~`Q8_0`, ~23~28GB)<br>**Qwen3-VL-32B-Instruct** (`Q5_K_M`, ~24GB) | **Qwen3.6-35B-A3B** (`Q5_K_M`~`Q6_K`, ~24~27GB)<br>**Gemma 4 26B-A4B** (`Q6_K`~`Q8_0`, ~21~26GB) | **Qwen3-VL-8B-Instruct** (`Q8_0`, ~9GB)<br>**Gemma 4 12B** 계열 |
| **24GB VRAM**<br>(RTX 4090 · 3090 등) | **Qwen3.5-27B** (`Q4_K_M`, ~17~18GB)<br>**Gemma 4 31B** (`Q4_K_M` / `IQ4_XS`, ~18~20GB) | **Gemma 4 26B-A4B** (`Q4_K_M`~`Q5_K_M`, ~15~18GB)<br>**Qwen3-VL-30B-A3B** (`Q4_K_M`, ~18~19GB) | **Qwen3-VL-8B-Instruct** (`Q4_K_M`~`Q6_K`, ~6~8GB)<br>**JoyCaption Beta One** (8B, `Q4`~`Q8`) |
| **8~16GB VRAM** | **Qwen3-VL-8B-Instruct** (`Q4_K_M`~`Q8_0`) | **Gemma 4 12B** (`Q4_K_M`, 16GB 권장) | **JoyCaption Beta One** (8B, `Q4_K_M`, ~6GB) |

### 한눈에 고르는 원픽 추천
- **24GB VRAM (RTX 4090급) 원픽:** **`Gemma 4 26B-A4B` (Abliterated, `Q4_K_M`~`Q5_K_M`)**
  - 활성 파라미터가 약 4B인 MoE 구조라 응답 속도가 매우 빠르면서도, 6~8GB의 VRAM 여유가 남아 KV 캐시·비전 인코더 피크 시에도 안정적입니다.
  - 프리셋 규칙 준수와 세밀한 의상/구도 인지를 최우선으로 둔다면 **`Qwen3.5-27B` (`Q4_K_M`)**가 대안입니다.
- **32GB VRAM (RTX 5090급) 원픽:** **`Gemma 4 31B` (Abliterated, `Q5_K_M`~`Q6_K`)** 또는 **`Qwen3.5-27B` (`Q6_K`~`Q8_0`)**
  - 양자화 손실이 거의 없는 높은 정밀도로 올려 유료 클라우드 API(Gemini Flash / GPT-4o-mini급)에 가장 근접한 보강 품질을 얻을 수 있습니다.

---

## 3. 모델 계열별 특징 및 주의사항

### ① Gemma 4 계열 (`31B Dense` / `26B-A4B MoE`) — 자연어 품질 1순위
- **강점:** 네이티브 멀티모달 모델로, 영어 자연어 묘사가 가장 세련되고 NAI v5 하이브리드 프롬프트에 잘 녹아듭니다. 과도한 내부 추론(`<think>`) 토큰 폭주도 적습니다.
- **주의 (과검열):** 순정 가중치는 노출·액션이 강한 Booru 일러스트에서 거절 응답을 낼 수 있습니다.
- **권장 빌드:** 비전 인코더를 보존한 커뮤니티 **Abliterated(무검열)** 빌드를 사용하세요.
  - Ollama 예시: `huihui_ai/gemma-4-abliterated:26b` / `:31b`
  - LM Studio 예시: Hugging Face의 Gemma 4 Abliterated/Heretic GGUF + 동일 모델용 `mmproj` 파일

### ② Qwen3.5 / Qwen3.6 / Qwen3-VL 계열 (`27B` / `35B-A3B` / `32B` / `30B-A3B`) — 지시 준수·디테일 1순위
- **강점:** 의상 디테일(재질·패턴·레이어링), 다중 인물 위치 관계, 손/소품 묘사가 뛰어나며, **"기존 태그 반복 금지 · 프리셋 외 요소 제외 · JSON 스키마"** 준수율이 로컬 모델 중 최상위권입니다.
- **주의 (Thinking 지연):** 추론(Thinking) 모드가 켜진 빌드는 모호한 이미지에서 `<think>` 토큰을 수천 개 소비해 응답이 느려질 수 있습니다. 확장 파서가 `<think>` 블록을 자동 제거하지만 대기 시간 자체가 길어지므로 **Instruct(Non-thinking) 빌드**를 우선 권장합니다.
- **권장 빌드:** 무검열이 필요하면 `HauhauCS` 등의 Uncensored/Abliterated GGUF와 해당 모델의 원본 `mmproj`를 함께 로드하세요(언어 레이어만 조정하므로 비전 기능은 그대로 유지됩니다).

### ③ JoyCaption (`Beta One` / `Alpha Two`, 8B) — 애니메 특화 경량 대안
- **강점:** 애니메이션·일러스트 데이터셋 학습용으로 제작된 완전 무검열 모델이라 NSFW·그림체 묘사에 거부감이 없습니다.
- **한계:** 8B 기반이므로 26B~35B급 대형 모델에 비해 복잡한 프리셋 제외 규칙이나 엄격한 JSON 포맷 준수력이 떨어집니다. 24GB 이상 GPU 환경에서는 주력보다는 경량/병행 보조 용도로 적합합니다.

---

## 4. 로컬 서버별 연동 방법

### 방법 A: LM Studio (추천 · Abliterated GGUF 관리에 가장 편리)

1. LM Studio에서 추천 모델의 **GGUF 파일**과 짝이 맞는 **`mmproj` 비전 프로젝터 파일**을 함께 다운로드합니다.
2. 모델 로드 설정에서 다음을 조정합니다.
   - **Context Length:** **`8192` (8K)** — 단일 이미지 + 단발 JSON 요청이므로 8K면 충분하며, KV 캐시 VRAM을 아껴 더 높은 양자화(`Q5`/`Q6`)를 올릴 수 있습니다.
   - **GPU Offload:** 전체 레이어 GPU 오프로드(Max).
3. 좌측 **Developer / Local Server** 탭에서:
   - **CORS 허용(Enable CORS)**을 켭니다.
   - 서버를 시작합니다(기본 주소: `http://127.0.0.1:1234/v1`).
4. `Booru Tag Extractor` 사이드 패널 → **설정 → VLM 심층 보강**:
   - 프로바이더: **로컬 LM Studio**
   - 모델 목록 새로고침 후 로드된 모델 선택 → **연결 테스트** 실행.

### 방법 B: Ollama (백그라운드 상주 · CLI 자동화에 편리)

1. **CORS 환경변수 설정 (필수):** 크롬 확장에서 로컬 Ollama 호출 시 HTTP 403(Origin 차단)이 발생할 수 있습니다. PowerShell에서 사용자 환경변수를 등록한 뒤 Ollama를 재시작하세요.
   ```powershell
   [System.Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "chrome-extension://*", "User")
   ```
   *(Ollama 트레이 아이콘 종료 후 재실행해야 적용됩니다.)*
2. **모델 다운로드 예시:**
   ```powershell
   # 24GB VRAM 균형 추천 (무검열 Gemma 4 MoE)
   ollama pull huihui_ai/gemma-4-abliterated:26b

   # 32GB VRAM 고품질 추천 (무검열 Gemma 4 Dense)
   ollama pull huihui_ai/gemma-4-abliterated:31b
   ```
3. **커스텀 GGUF + `mmproj` 직접 등록 시 (`Modelfile` 예시):**
   ```dockerfile
   FROM ./qwen3.5-27b-uncensored-Q4_K_M.gguf
   BUNDLE ./mmproj-qwen3.5-27b.gguf
   PARAMETER num_ctx 8192
   PARAMETER temperature 0.3
   ```
   ```powershell
   ollama create qwen35-27b-vlm -f ./Modelfile
   ```
4. `Booru Tag Extractor` 사이드 패널 → **설정 → VLM 심층 보강**:
   - 프로바이더: **로컬 Ollama** (`http://localhost:11434/v1`)
   - 모델 목록 새로고침 후 모델 선택 → **연결 테스트** 실행.

### 방법 C: `llama.cpp` (`llama-server`) / `vLLM` (Custom 프로바이더)

- `Booru Tag Extractor`에서 **커스텀 OpenAI 호환 엔드포인트**를 선택하고 Base URL(예: `http://127.0.0.1:8080/v1`)과 모델 ID를 입력합니다.
- `llama-server` 사용 시 `--ctx-size 8192`와 `--mmproj <파일>` 옵션을 함께 지정하면 고해상도 이미지 입력 시 VRAM 스파이크를 안정적으로 제어할 수 있습니다.

---

## 5. 확장 프로그램 권장 세팅 & 트러블슈팅

### 권장 설정 (`VLM 심층 보강`)
- **최대 이미지 해상도:** **`1024px` (기본값 권장)** — `1536px`로 올리면 비전 토큰과 지연이 크게 늘어납니다. 세부 액세서리/텍스트를 꼭 읽어야 할 때만 `1536px`로 전환하세요.
- **추론 강도 (`reasoningEffort`):** 로컬 Non-thinking 모델은 `자동(auto)` 유지, Thinking 모델이 너무 오래 생각하면 `낮음(low)`으로 낮추거나 서버 측에서 Thinking을 끄세요.
- **문체 & 깊이:** NAI v5 하이브리드 조합에는 `간결한 구(phrases)` + `표준(standard, 4~7개)`이 가장 깔끔하며, 서술형 문장이 필요할 때만 `자연어 문장(sentences)`을 선택하세요.

### 자주 겪는 문제 해결

| 증상 | 원인 | 해결 방법 |
| :--- | :--- | :--- |
| **HTTP 403 (Origin 차단)** | Ollama 기본 CORS 정책이 `chrome-extension://` 차단 | `OLLAMA_ORIGINS="chrome-extension://*"` 설정 후 Ollama 재시작 |
| **모델이 이미지를 못 봄 / 엉뚱한 설명** | GGUF만 로드하고 비전 프로젝터(`mmproj`) 누락 | 동일 모델 계열의 `mmproj` 파일을 함께 로드했는지 확인 |
| **응답이 30초 이상 매우 느림** | ① VRAM 초과로 시스템 RAM 스왑<br>② Thinking 모델의 `<think>` 토큰 과소비 | ① 컨텍스트를 `8192`로 낮추거나 양자화를 1단계 낮춤(`Q5`→`Q4`)<br>② Instruct(Non-thinking) 모델 사용 |
| **안전 정책 거절 (`refusal`)** | 순정 모델의 기본 안전 필터 작동 | Abliterated/Uncensored GGUF(+ 원본 `mmproj`)로 교체 |
