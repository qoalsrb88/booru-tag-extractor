# 프롬프트 리믹스(Prompt Remix) 확장팩 설계서

> **상태:** 설계 확정 (인터뷰 합의 완료 · 구현 대기)  
> **대상 프로젝트:** `booru-tag-extractor` (`v0.6.0` 마일스톤)  
> **핵심 목표:** 추출된 Booru/WD14/V5 프롬프트들을 구조화해 조합·융합·변주하는 **확장팩형 리믹스 워크스페이스**를 구축하되, 초보자가 부담 없이 쓸 수 있는 **심플 ↔ 고급 2모드 UX**와 타 프로젝트에 그대로 이식 가능한 **순수 TS 코어(`src/remix-core/`)**를 함께 확보한다.

---

## 1. 확정된 핵심 의사결정 요약

| # | 영역 | 확정 결정 |
|---|---|---|
| 1 | **작업 공간** | 1차는 420px 사이드패널 **`리믹스` 탭**으로 완결. Phase 3에서 **`↗ 새 탭 넓게 보기(remix.html)`** 확장 추가. (설정에서 리믹스 탭 표시 ON/OFF 토글 지원) |
| 2 | **심플 ↔ 고급 모드** | **심플 모드 기본값**(선택 상태 자동 저장). 심플은 핵심 흐름만 노출하고, 정밀 제어·분기 트리·3안 비교는 고급 모드에 격리. |
| 3 | **재료 카드 & 이미지 전송** | 추출 시 `선택된 태그 스냅샷 + 활성 V5 문장 + TagOrganizer 슬롯 + 식별용 경량 썸네일` 저장(+ 직접 텍스트 카드 추가). 리믹스 전송은 **기본 텍스트 전용**, 필요한 카드만 **`이미지 참조 ON`** 토글로 VLM에 합류. |
| 4 | **레퍼런스 이미지 정책** | 카드 이미지 참조 포함 **최대 6장**, 전송 전 **768px JPEG 압축**(기존 VLM 해상도 설정 연동 옵션). 심플=`자유 참조` 자동, 고급=역할 라벨 지정. |
| 5 | **출력 타깃 프로필** | 기본값 **`NovelAI V5 하이브리드(정렬된 태그 + 자연어 디테일)`**. 고급 모드에서 `태그 전용(SDXL/ILXL)` · `자연어 서술(Flux 등)` 전환. 기존 NAI/로컬 괄호 문법 및 한글(`ko`) 동시 수신 연동. |
| 6 | **결과물 편집 밀도** | 심플=수정 가능한 결과 프롬프트 박스(+한글 번역/요약·복사·재료 승격). 고급/펼침=결과 태그·자연어 **칩 개별 ON/OFF** 지원. 직접 수정 시 `manual-edit` 노드로 히스토리 커밋. |
| 7 | **히스토리 & 분기** | **공용 재료 카드 보관함** + **다중 루트 히스토리 포레스트**(새 조합 생성 시 새 루트, 특정 노드에서 이어서 리믹스/수정 시 자식으로 분기 · 별표/필터/Diff · 재료 카드로 승격). |
| 8 | **프리셋(레시피)** | 내장 스타터 레시피 5종 + 사용자 커스텀 레시피 저장/복제 + **JSON Export/Import**(`schemaVersion: 1`). |
| 9 | **타 프로젝트 재사용** | 이 저장소 내 **`src/remix-core/`**에 **Zero DOM / Zero Chrome API 순수 TS 모듈**(Port 인터페이스 + 단위 테스트 + 이식 가이드)로 구축, 필요 시 독립 ESM 번들 추출 가능 구조 유지. |

---

## 2. UI/UX 설계 (420px 사이드패널 · 심플 ↔ 고급 2모드)

### 2.1 진입점 및 탭 구조

- 상단 내비게이션 탭: `태그 결과` | `페이지 스캔` | `리믹스 [N]` | `모델 · 설정`
  - `[N]`은 현재 보관함 내 재료 카드 수(0이면 숨김).
  - `모델 · 설정 > 태그·화면`에 `프롬프트 리믹스 탭 표시` 토글(기본 ON)을 두어, 단순 태그 추출만 원하는 사용자는 깔끔히 숨길 수 있다.
- `태그 결과` 탭의 복사 프롬프트 헤더에 **`+ 리믹스`** 액션 버튼을 추가한다.
  - 클릭 시 현재 선택된 태그·활성 V5 문장·썸네일을 즉시 재료 카드로 추가하고 짧은 토스트(`"리믹스 보관함에 카드 B로 추가됨 · [이동]"`)를 띄운다.

### 2.2 심플 모드 vs 고급 모드 경계

심플 모드는 **"처음 열었을 때 10초 안에 첫 리믹스를 실행할 수 있는 밀도"**를 목표로 하며, 심플 모드에서 레시피 프리셋을 선택하면 고급 모드의 세부 설정(슬롯 잠금·충돌 정책·출력 프로필 등)이 프리셋 기본값으로 자동 적용된다.

| 구성 요소 | 심플 모드 (기본) | 고급 모드 |
|---|---|---|
| 상단 바 | `심플 \| 고급` 토글 · 레시피 프리셋 드롭다운 | 동일 + 레시피 저장/관리(Export·Import) · 빠른 모델 오버라이드 |
| 재료 카드 보관함 | 카드 체크 선택 · `+ 직접 입력` · 삭제 · 카드 미리보기 | 동일 + **카드별 역할 칩**(`전체/외형/의상/포즈/배경/무드`) · **비중**(`약/보통/강`) · **`🖼️ 이미지 참조` 토글** |
| 레퍼런스 이미지 | 컴팩트 `+ 이미지 첨부(최대 6)` 버튼 · 썸네일 스트립(자동 `자유 참조`) | 동일 + **이미지별 역할 라벨**(`스타일·색감 / 의상·재질 / 포즈·구도 / 배경·분위기 / 자유 참조`) |
| 리믹스 설정 | **4단계 창의성 세그먼트** (`정합` · `조화` · `변주` · `아방가르드`) | 동일 + **보존 잠금(Lock) 칩** · **충돌 해결 정책** · **출력 타깃 프로필** · **1안 / 3안 비교** 토글 |
| 지시 프롬프트 | 자유 지시/컨셉 입력칸(한글 OK) · 빠른 스니펫 칩 | 동일 + **제외 조건(Avoid)** 1줄 입력칸 |
| 결과 영역 | 편집 가능한 결과 박스 · `EN \| 한·영 \| 한글` · `복사` · `재료로 승격` · `수정 저장` | 동일 + **결과 태그·자연어 칩 개별 ON/OFF 드로어** · **3안 탭 비교(보수/균형/파격)** |
| 히스토리 | 결과 헤더의 `◀ 이전 / 다음 ▶` 버튼 + 최근 기록 접힘 목록 | **Git-Graph 스타일 세로 분기 트리** · **Diff 하이라이트(+추가/-제거)** · `여기서 분기(Fork)` · 별표/필터 |

### 2.3 심플 모드 420px 와이어프레임 (초안)

```text
┌─────────────────────────────────────────────┐
│ [태그 결과] [페이지 스캔] [리믹스 2] [설정]  │
├─────────────────────────────────────────────┤
│ 프리셋: [디자인 하이브리드 ▾]  [심플|고급]   │
├─────────────────────────────────────────────┤
│ 재료 카드 (2개 선택)           [+ 텍스트]   │
│ [✓] [썸] A · 은발 기사 (28태그)        [×]  │
│ [✓] [썸] B · 동양풍 비단 의상 (19태그) [×]  │
├─────────────────────────────────────────────┤
│ 리믹스 성향                                 │
│ [ 정합 ] [★ 조화 ] [ 변주 ] [ 아방가르드 ]  │
│                                             │
│ 지시 / 컨셉 (선택 · 한글 가능)              │
│ ┌─────────────────────────────────────────┐ │
│ │ 체형은 유지하고 퓨전 무협 판타지 느낌으로 │ │
│ └─────────────────────────────────────────┘ │
│ [+ 레퍼런스 이미지 (0/6)]   [✨ 리믹스 생성] │
├─────────────────────────────────────────────┤
│ 결과  [◀ 1/3 ▶]    [EN|한·영] [복사] [+카드] │
│ ┌─────────────────────────────────────────┐ │
│ │ 1girl, silver hair, ...                 │ │
│ │ silk layered robe with gold embroidery  │ │
│ └─────────────────────────────────────────┘ │
│ (한글 요약/번역 접힘 토글)     [수정 커밋]   │
└─────────────────────────────────────────────┘
```

---

## 3. 도메인 데이터 모델 & 저장소 설계

### 3.1 핵심 엔티티 (`src/remix-core/types.ts`)

```ts
export type RemixCardRole =
  | 'all'
  | 'appearance'
  | 'outfit'
  | 'pose'
  | 'background'
  | 'style';

export type RemixWeightLevel = 'low' | 'normal' | 'high';

export type RemixCreativityMode =
  | 'strict'      // 정합 병합 (temp ~0.25)
  | 'balanced'    // 조화 융합 (temp ~0.55, 기본)
  | 'creative'    // 변주 확장 (temp ~0.80)
  | 'avantgarde'; // 아방가르드 개념 블렌딩 (temp ~1.00)

export type RemixOutputProfile =
  | 'novelai-v5-hybrid' // 기본: 정렬된 태그 + V5 자연어 보강
  | 'tags-only'         // SDXL/ILXL용 쉼표 태그 전용
  | 'natural-prose';    // Flux/GPT Image용 자연어 서술

export type RemixConflictPolicy =
  | 'primary-first' // 첫 번째(주) 선택 카드 우선
  | 'harmonize'     // 자연스럽게 절충·통합 (기본)
  | 'creative-twist'; // 모순을 디자인 포인트로 승화

export type RemixSlotLock =
  | 'appearance' // 외형·체형 유지
  | 'outfit'     // 의상 실루엣 유지
  | 'pose'       // 포즈·구도 유지
  | 'lighting';  // 색감·조명·분위기 유지

export type ReferenceImageRole =
  | 'free'
  | 'style-color'
  | 'outfit-material'
  | 'pose-composition'
  | 'background-mood';
```

- **`MaterialCard`:**
  - `id`, `title`(자동 요약 또는 사용자 편집), `sourceKind` (`'booru' | 'ai' | 'manual' | 'remix-promoted'`)
  - `tags: string[]` (정규화된 영문 태그), `v5Details: { category: string; text: string; ko?: string }[]`
  - `slots: Record<string, string[]>` (TagOrganizer 16-섹션 기반 자동 슬롯 분해 결과)
  - `rawText: string` (현재 스냅샷 기준 결합 프롬프트)
  - `thumbAssetId?: string` (IndexedDB 키 — 경량 썸네일), `sourceImageAssetId?: string` (선택적 원본 참조용 이미지 키)
  - `createdAt`, `updatedAt`
- **`ReferenceImageAsset`:**
  - `id`, `role: ReferenceImageRole`, `label?: string`, `mimeType`, `width`, `height`, `byteLength`, `createdAt`
  - 바이너리(`Blob`)는 IndexedDB `assets` 스토어에만 보관하고, 전송 직전에 `prepareImageForVlm(..., 768)`으로 압축한다.
  - 추가 시 `createImageBitmap`으로 디코딩 가능 여부를 사전 검증하며, 카드 이미지 참조 ON 개수를 포함해 **최대 6장** 가드를 적용한다.
- **`HistoryNode` (다중 루트 포레스트):**
  - `id`, `rootId`, `parentId: string | null`, `branchLabel?: string`
  - `source: 'llm' | 'manual-edit'`
  - `inputsSnapshot`: 사용된 카드 ID/제목/역할·비중, 첨부 레퍼런스 수, 적용된 `RemixRecipe` 스냅샷, 지시문/제외문
  - `output`:
    - `tags: string[]` (태그 배열 — 개별 ON/OFF 및 Diff 계산용)
    - `naturalDetails: { id: string; text: string; ko?: string }[]`
    - `disabledItemIds: string[]` (칩 개별 끄기 상태 보존)
    - `composedText: string` (최종 출력 텍스트 — 수동 편집 시 우선 반영)
    - `koSummary?: string` (한글 요약/번역)
    - `rationale?: string` (선택적 1~2줄 리믹스 의도 설명)
  - `variantGroupId?: string`, `variantLabel?: 'conservative' | 'balanced' | 'bold'` (3안 동시 생성 시 묶음)
  - `starred: boolean`, `note?: string`, `createdAt: number`

### 3.2 저장소 계층 분리 (용량 안전성)

| 저장소 | 보관 데이터 | 이유 |
|---|---|---|
| **IndexedDB (`booruTagExtractor.remix.v1`)** | `cards`(재료 카드), `assets`(썸네일·레퍼런스 이미지 Blob), `history`(분기 트리 노드) | `chrome.storage.local`의 10MB 제한 회피, 이미지 Blob 무손실·고속 저장 |
| **`chrome.storage.local`** | `remixPrefs`(심플/고급 모드, 탭 표시 ON/OFF, 마지막 선택 상태), `remixPresets`(사용자 커스텀 레시피), 기존 `VLM_SETTINGS` / `VLM_SECRETS` | 가벼운 설정·키 격리 유지, 기존 백업/마이그레이션 규약과 일관성 확보 |

---

## 4. 리믹스 엔진 & 4단계 창의성 스펙트럼

### 4.1 4단계 리믹스 전략 (`src/remix-core/prompt-compiler.ts`)

단순 `temperature` 변동만으로는 고온에서 문법 붕괴나 클리셰 반복이 발생하므로, **모드별 시스템 추론 규칙 + 충돌 규칙 + 온도**를 하나로 결합한다.

1. **`strict` (정합 병합 · `temp 0.25`):**
   - 입력 카드들의 슬롯 분해 결과와 지정된 역할(`appearance`, `outfit`, `pose` 등)을 충실히 결합한다.
   - 모순 태그(예: `long hair` + `short hair`)만 충돌 정책에 따라 정리하고, 임의의 새 요소 발명을 금지한다.
2. **`balanced` (조화 융합 · `temp 0.55` · 기본):**
   - 서로 다른 스타일·시대·색감의 재료가 자연스럽게 어울리도록 **연결 브리지 디테일**(재질감·보조 색조·조명 일관성)을 소량 보완한다.
   - 보존 잠금(`Slot Lock`)이 걸린 영역은 원재료 속성을 엄격히 유지한다.
3. **`creative` (변주 확장 · `temp 0.80`):**
   - **조합 창의성(Combinatorial Creativity):** 원재료의 핵심 실루엣과 모티프를 뼈대로 삼아, 지시 프롬프트와 교차 매핑되는 새로운 의상 구조·장식·소품·연출 디테일을 적극 확장한다.
4. **`avantgarde` (아방가르드 · `temp 1.00`):**
   - **개념 블렌딩(Conceptual Blending):** LLM이 표면 키워드를 단순 나열하지 않도록, ① 각 재료의 추상 구조·물성·대비를 추출하고 ② 이를 결합한 제3의 독창적 시각 컨셉을 구축하도록 지시한다.
   - 범용 품질 버즈워드(`masterpiece`, `stunning`, `intricate` 등)와 뻔한 클리셰 회귀 금지 규칙을 명시한다.

### 4.2 1안 / 3안 동시 생성 스키마 & 폴백 파서

- **1안 모드:** `{ "variants": [ { "label": "balanced", "tags": [...], "naturalDetails": [{"text":"...","ko":"..."}], "koSummary": "...", "rationale": "..." } ] }`
- **3안 비교 모드(고급):** 단일 LLM 호출로 `variants` 배열에 `conservative`(보수) · `balanced`(균형) · `bold`(파격) 3개 후보를 동시에 수신한다.
  - 사용자가 3개 탭을 눌러 비교한 뒤 원하는 후보를 선택하면 해당 후보가 활성 노드로 채택되며, 다른 후보도 클릭만으로 즉시 분기 전환 가능하다.
- **소형 로컬 모델 폴백:** 기존 `parseVlmDetailsResponse`와 동일하게 `<think>` 블록 제거, 코드 펜스 해제, JSON 부분 복구, 일반 텍스트 줄 단위 폴백 파서를 갖춰 Ollama/LM Studio 소형 모델에서도 깨지지 않게 처리한다.

### 4.3 내장 스타터 레시피 5종 (`src/remix-core/presets.ts`)

| 프리셋 ID | 표시 이름 | 모드 | 기본 잠금 | 충돌 정책 | 기본 지시/활용 포인트 |
|---|---|---|---|---|---|
| `outfit-swap` | 의상 체인지 | `strict` | `appearance` | `primary-first` | 첫 번째 카드의 외형·체형을 유지하고 나머지 카드의 의상·소품을 이식 |
| `design-hybrid` | 디자인 하이브리드 | `balanced` | 없음 | `harmonize` | 여러 카드의 디자인 모티프·재질·색감을 하나의 일관된 컨셉으로 융합 |
| `genre-reskin` | 세계관 리스킨 | `creative` | `appearance`, `pose` | `harmonize` | 체형·포즈 실루엣을 유지한 채 지시문의 세계관·장르로 의상과 디테일 재해석 |
| `mood-transfer` | 레퍼런스 무드 이식 | `balanced` | `appearance`, `outfit` | `primary-first` | 텍스트 구조를 유지하고 첨부 레퍼런스 이미지의 색감·조명·질감 분위기를 이식 |
| `avantgarde-alchemy` | 아방가르드 3안 탐색 | `avantgarde` | 없음 | `creative-twist` | 3안(보수·균형·파격) 동시 생성으로 실험적 컨셉 브레인스토밍 |

- 사용자 커스텀 레시피는 JSON 포맷(`{ schemaVersion: 1, exportedAt, recipes: [...] }`)으로 내보내기/가져오기를 지원하며, 가져오기 시 중복 ID는 새 ID로 안전 복제한다.

---

## 5. 기존 `src/vlm/` 계층의 비파괴적 확장

현재 [src/vlm/providers.ts](../src/vlm/providers.ts)의 `callVlmVision(config, prompts, image)`는 단일 이미지와 V5 보강 고정 스키마에 결합되어 있다. 기존 V5 보강 코드와 테스트 97건의 회귀를 0으로 유지하기 위해 다음과 같이 하위 전송 계층만 일반화한다.

1. **`callVlmMultimodal(config, request)` 신설 (`src/vlm/providers.ts`):**
   - `request`: `{ systemPrompt: string; userPrompt: string; images?: PreparedVlmImage[]; temperature?: number; geminiResponseSchema?: Record<string, unknown>; expectJson?: boolean }`
   - `images`가 빈 배열이면 **텍스트 전용 LLM 호출**(비전 미지원 모델에서도 동작), 1~6장이면 **멀티 이미지 VLM 호출**(Gemini `parts[]` / OpenAI-compatible `content[]`에 순서대로 삽입 + 이미지별 인덱스·역할 라벨 매핑).
   - 기존의 `unsupportedParamsByEndpoint` 캐시(`response_format`, `temperature`, `reasoning_effort`, `thinking_config`), `GEMINI_BLOCK_REASONS` / refusal 감지, `AbortSignal`, 에러 분류(`VlmError`)를 100% 공유한다.
2. **기존 `callVlmVision` 유지:**
   - 내부적으로 `callVlmMultimodal`에 단일 이미지와 기존 V5 `responseSchema`·`temperature: 0.3`을 넘기는 얇은 래퍼로 유지해 기존 호출부·테스트와 완전 호환한다.

---

## 6. 타 프로젝트 재사용 아키텍처 (`src/remix-core/`)

`src/remix-core/`는 **DOM, Browser API, `chrome.*`, 외부 런타임 패키지 의존성이 0개**인 순수 TypeScript 모듈로 설계한다.

```text
src/
├── remix-core/                  # [독립 재사용 가능한 순수 TS 코어]
│   ├── types.ts                 # 도메인 타입 & JSON 스키마 버전 상수
│   ├── slots.ts                 # 슬롯 분해 정규화, 역할 필터, 태그/문장 Diff 계산
│   ├── prompt-compiler.ts       # 4단계 창의성 스펙트럼 프롬프트 컴파일러 + 응답 파서
│   ├── history-tree.ts          # 다중 루트 분기 트리 순수 함수(commit, fork, checkout, diff, delete)
│   ├── presets.ts               # 내장 5종 레시피 + 검증/직렬화(Export/Import)
│   ├── engine.ts                # RemixEngine 오케스트레이터 (Port 주입형)
│   ├── index.ts                 # 단일 공개 배럴 Export
│   └── README.md                # 타 프로젝트 이식·어댑터 구현 가이드
│
├── remix/                       # [booru-tag-extractor 전용 어댑터]
│   ├── vlm-transport.ts         # RemixTransport -> src/vlm/providers.ts(callVlmMultimodal)
│   ├── tagorg-classifier.ts     # SlotClassifier -> src/shared/tagorg-engine.ts
│   ├── idb-store.ts             # RemixStore -> IndexedDB + chrome.storage.local
│   └── card-factory.ts          # 현재 태그 결과 상태 -> MaterialCard 스냅샷 변환
│
└── sidepanel/remix/             # [사이드패널 UI 계층]
    ├── remix-panel.ts           # 심플/고급 모드 UI 컨트롤러
    └── remix-panel.css          # 기존 디자인 토큰(Pretendard·다크 테마·폰트 스케일) 공유
```

### 6.1 Port 인터페이스 (`src/remix-core/engine.ts`)

타 프로젝트에서 `src/remix-core/`를 가져다 쓸 때는 아래 3개 인터페이스만 해당 환경(Node/Electron/웹앱/다른 확장)에 맞게 구현해 주입하면 된다.

```ts
export interface RemixTransport {
  complete(input: {
    systemPrompt: string;
    userPrompt: string;
    images: readonly { mimeType: string; base64: string; role: ReferenceImageRole }[];
    temperature: number;
    geminiResponseSchema?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<{ text: string; provider?: string; model?: string; elapsedMs?: number }>;
}

export interface SlotClassifier {
  classifyTags(tags: readonly string[]): Record<string, string[]>;
}

export interface RemixStore {
  loadCards(): Promise<MaterialCard[]>;
  saveCard(card: MaterialCard): Promise<void>;
  deleteCard(id: string): Promise<void>;
  loadHistory(): Promise<HistoryNode[]>;
  saveHistoryNode(node: HistoryNode): Promise<void>;
  deleteHistorySubtree(nodeId: string): Promise<void>;
}
```

---

## 7. 단계별 구현 로드맵 & 검증 계획

### Phase 1 — 코어 엔진 + 심플/고급 기본 리믹스 MVP (`v0.6.0-alpha`)
1. `src/vlm/providers.ts`에 `callVlmMultimodal` 추출 (기존 `callVlmVision` 및 VLM 테스트 100% 무회귀 유지).
2. `src/remix-core/` 전체 순수 모듈 구현 (`types`, `slots`, `prompt-compiler`, `history-tree`, `presets`, `engine`, `README.md`) + Vitest 단위 테스트.
3. `src/remix/` 어댑터(`vlm-transport`, `tagorg-classifier`, `idb-store`, `card-factory`) 구현.
4. `태그 결과` 탭에 `+ 리믹스` 버튼 추가 + `리믹스` 탭 UI(심플/고급 모드 전환, 카드 체크/역할·비중/직접 추가, 4단계 창의성, 슬롯 잠금, 지시/제외 프롬프트, 출력 프로필, 결과 편집·복사·재료 승격, 기본 분기 히스토리 & 복원/Fork).
5. 데모 모드(`?demo=1&tab=remix`) 샘플 데이터 연동 + 420×860 심플/고급 모드 캡처 시각 확인.

### Phase 2 — 멀티 레퍼런스 이미지 + 3안 비교 + 프리셋 관리 (`v0.6.0`)
1. 레퍼런스 이미지 첨부(드롭·붙여넣기·파일 선택, 최대 6장, 768px 압축, 고급 모드 역할 라벨) + 카드별 `🖼️ 이미지 참조 ON` 토글.
2. 3안 동시 생성(보수/균형/파격 탭 비교) + 결과 태그·자연어 칩 개별 ON/OFF 드로어.
3. 고급 모드 Git-Graph 분기 트리 시각화 + 노드 간 태그/문장 Diff 하이라이트 + 별표/필터.
4. 사용자 커스텀 레시피 프리셋 저장·수정·삭제 및 JSON Export/Import.

### Phase 3 — 확장 뷰 & 코어 패키지 추출 (`v0.6.x`)
1. `↗ 새 탭 넓게 보기(remix.html)` 풀사이즈 2~3컬럼 리믹스 워크스페이스(동일 IndexedDB 실시간 공유).
2. `npm.cmd run build:remix-core` 스크립트로 `src/remix-core/` 독립 ESM + `.d.ts` 번들 출력 지원.

### 공통 검증 & 불변식 체크리스트
- [ ] `npm.cmd run typecheck` · `npm.cmd test` · `npm.cmd run build` 전원 통과
- [ ] MV3 CSP 준수 (인라인 `<script>`·인라인 핸들러 0건), 요청 취소(`AbortController`) 및 stale-async 가드 적용
- [ ] `models/` 사용자 동봉 모델 보존 및 공개 저장소 경계(개인 로컬 경로·민감 정보 0건) 확인
- [ ] `dist/sidepanel/sidepanel.html?demo=1` 420×860 캡처(심플 모드 / 고급 모드 / 125% 확대) 직접 시각 확인
