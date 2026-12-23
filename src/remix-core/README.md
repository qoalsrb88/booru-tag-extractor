# `@prompt-remix/core` (`src/remix-core`)

브라우저 DOM, `chrome.*` API, 특정 프레임워크에 전혀 의존하지 않는 **순수 TypeScript 프롬프트 리믹스 엔진**입니다.

## 포함된 모듈

- `types.ts` — 재료 카드(`MaterialCard`), 레퍼런스 이미지, 레시피(`RemixRecipe`), 히스토리 트리(`HistoryNode`) 도메인 모델
- `slots.ts` — 역할별 슬롯 추출, 자유 프롬프트 파싱, 출력 프로필별 조합(`composeRemixOutputText`), 노드 간 Diff(`diffRemixOutputs`)
- `prompt-compiler.ts` — 4단계 창의성 스펙트럼(`strict` / `balanced` / `creative` / `avantgarde`), 출력 프로필 3종, 1안/3안 동시 생성 프롬프트 빌더 및 폴백 파서
- `history-tree.ts` — 다중 루트 분기 포레스트(`commitHistoryNode`, `buildFlatHistoryTree`, `deleteHistorySubtree`, `getAncestorPath`)
- `presets.ts` — 내장 스타터 레시피 5종 + JSON Export/Import 검증기
- `engine.ts` — Port 주입형 `RemixEngine` 오케스트레이터

## 다른 프로젝트에 이식하는 방법

`src/remix-core/` 폴더를 그대로 복사하거나 모듈 경로로 import한 뒤, 아래 3개 Port 인터페이스만 대상 환경에 맞게 구현해 주입하면 됩니다.

```ts
import {
  RemixEngine,
  BUILTIN_REMIX_RECIPES,
  type RemixTransport,
  type SlotClassifier,
  type RemixStore,
} from './remix-core';

const engine = new RemixEngine({
  transport: myLlmTransport,     // OpenAI / Gemini / Ollama / 사설 API 어댑터
  classifier: mySlotClassifier,  // 선택 (생략 시 기본 단일 슬롯 폴백)
  store: myStore,                // IndexedDB / SQLite / 파일 시스템 / 메모리 어댑터
});
```

- **웹 앱 / Electron:** `RemixStore`를 IndexedDB 또는 SQLite로 연결
- **CLI / 백엔드:** `RemixStore`를 JSON 파일 또는 DB로 연결하고 `RemixTransport`에서 표준 `fetch`로 LLM 호출

## 독립 ESM + `.d.ts` 패키지 빌드

```powershell
npm.cmd run build:remix-core
```

실행 시 `dist-remix-core/` 폴더에 Zero-DOM(`lib: ["ES2022"]`, `types: []`) 검증을 통과한 단일 ESM 번들(`index.js`)과 타입 선언(`index.d.ts`), 패키지 메타데이터(`package.json`)가 출력됩니다. 타 프로젝트에서 `dist-remix-core/`를 그대로 복사하거나 로컬 패키지로 연결해 바로 `import { RemixEngine } from '@prompt-remix/core'` 형태로 사용할 수 있습니다.
