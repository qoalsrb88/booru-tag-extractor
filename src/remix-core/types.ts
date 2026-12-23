/**
 * @prompt-remix/core — 도메인 모델 및 상수 정의
 * DOM · Browser · Chrome API 의존성이 없는 순수 TypeScript 모듈.
 */

export const REMIX_SCHEMA_VERSION = 1 as const;
export const MAX_REMIX_REFERENCE_IMAGES = 6;
export const MAX_REMIX_CARDS_PER_RUN = 8;

/** DOM · Node · Workers 모든 런타임의 AbortSignal과 호환되는 순수 구조적 인터페이스 */
export interface RemixAbortSignalLike {
  readonly aborted: boolean;
}

export type RemixUiMode = 'simple' | 'advanced';

export type RemixCardSourceKind = 'booru' | 'ai' | 'manual' | 'remix-promoted';

export type RemixCardRole =
  | 'all'
  | 'appearance'
  | 'outfit'
  | 'pose'
  | 'background'
  | 'style';

export type RemixWeightLevel = 'low' | 'normal' | 'high';

export type RemixCreativityMode =
  | 'strict'
  | 'balanced'
  | 'creative'
  | 'avantgarde';

export type RemixOutputProfile =
  | 'novelai-v5-hybrid'
  | 'tags-only'
  | 'natural-prose';

export type RemixConflictPolicy =
  | 'primary-first'
  | 'harmonize'
  | 'creative-twist';

export type RemixSlotLock =
  | 'appearance'
  | 'outfit'
  | 'pose'
  | 'lighting';

export type ReferenceImageRole =
  | 'free'
  | 'style-color'
  | 'outfit-material'
  | 'pose-composition'
  | 'background-mood';

export type RemixVariantLabel = 'conservative' | 'balanced' | 'bold';

export type RemixSlotMap = Record<string, string[]>;

export interface RemixNaturalDetail {
  id: string;
  category?: string;
  text: string;
  ko?: string;
}

export interface MaterialCard {
  id: string;
  title: string;
  sourceKind: RemixCardSourceKind;
  /** 정규화된 영문 태그 배열 */
  tags: string[];
  /** V5 등 자연어 보강 문장 배열 */
  v5Details: RemixNaturalDetail[];
  /** 슬롯별 분해 결과 (예: hair, eyes, body, clothes, action, composition, object, effect, background, style, ...) */
  slots: RemixSlotMap;
  /** 스냅샷 시점의 원문 프롬프트 */
  rawText: string;
  /** 식별용 경량 썸네일 에셋 ID (Store/IndexedDB 참조) */
  thumbAssetId?: string;
  /** 카드 원본 이미지 참조용 에셋 ID (기본 미전송, 필요 시 ON) */
  sourceImageAssetId?: string;
  /** 출처 메타 (예: Danbooru #12345) */
  sourceMeta?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SelectedCardInput {
  cardId: string;
  /** 화면에 표시되는 카드 식별 코드 (예: "A", "B", "C") — 지시문과 프롬프트 카드 표기를 일치시킨다 */
  displayCode?: string;
  role: RemixCardRole;
  weight: RemixWeightLevel;
  includeImage: boolean;
}

export interface ReferenceImageMeta {
  id: string;
  role: ReferenceImageRole;
  label?: string;
  mimeType: string;
  width?: number;
  height?: number;
  byteLength?: number;
  createdAt: number;
}

export interface PreparedReferenceImage {
  id: string;
  role: ReferenceImageRole;
  label?: string;
  mimeType: string;
  base64: string;
  /** 카드 원본 이미지에서 온 경우 출처 카드 제목 */
  sourceCardTitle?: string;
}

export interface RemixRecipe {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  creativity: RemixCreativityMode;
  outputProfile: RemixOutputProfile;
  conflictPolicy: RemixConflictPolicy;
  lockedSlots: RemixSlotLock[];
  generateThreeVariants: boolean;
  defaultInstruction: string;
  defaultAvoid: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface RemixOutputFormatOptions {
  /** 로컬(SDXL/ILXL 등) 괄호 \( \) 이스케이프 여부 (false = NAI 기본) */
  escapeParens: boolean;
  /** 태그 끝에 쉼표 유지 여부 */
  trailingComma?: boolean;
}

export interface RemixRunRequest {
  selectedCards: readonly SelectedCardInput[];
  referenceImages?: readonly PreparedReferenceImage[];
  creativity: RemixCreativityMode;
  outputProfile: RemixOutputProfile;
  conflictPolicy: RemixConflictPolicy;
  lockedSlots: readonly RemixSlotLock[];
  instruction: string;
  avoid?: string;
  generateThreeVariants?: boolean;
  includeKorean?: boolean;
  /** 특정 과거 노드에서 이어서 분기(Fork)할 때 지정 */
  parentNodeId?: string | null;
  branchLabel?: string;
  recipeId?: string;
  formatOptions?: RemixOutputFormatOptions;
  signal?: RemixAbortSignalLike;
}

export interface RemixOutputPayload {
  /** 리믹스된 영문 태그 배열 */
  tags: string[];
  /** 리믹스된 영문 자연어 디테일 (또는 natural-prose 문단) */
  naturalDetails: RemixNaturalDetail[];
  /** 사용자가 개별 토글로 끈 태그(tag:<norm>) 또는 자연어 ID 목록 */
  disabledItemIds: string[];
  /** 최종 조합/편집된 영문 프롬프트 텍스트 */
  composedText: string;
  /** 수동 편집으로 composedText를 직접 덮어썼는지 여부 */
  manualOverride?: boolean;
  /** 한글 번역/요약 */
  koSummary?: string;
  /** 리믹스 조합 의도 1~2줄 요약 */
  rationale?: string;
}

export interface RemixInputsSnapshot {
  cards: Array<{
    cardId: string;
    title: string;
    role: RemixCardRole;
    weight: RemixWeightLevel;
    includeImage: boolean;
  }>;
  referenceImageCount: number;
  creativity: RemixCreativityMode;
  outputProfile: RemixOutputProfile;
  conflictPolicy: RemixConflictPolicy;
  lockedSlots: RemixSlotLock[];
  instruction: string;
  avoid: string;
  recipeId?: string;
  provider?: string;
  model?: string;
  elapsedMs?: number;
}

export interface HistoryNode {
  id: string;
  rootId: string;
  parentId: string | null;
  branchLabel?: string;
  source: 'llm' | 'manual-edit';
  inputsSnapshot: RemixInputsSnapshot;
  output: RemixOutputPayload;
  /** 3안 동시 생성 시 같은 실행 그룹을 묶는 식별자 */
  variantGroupId?: string;
  variantLabel?: RemixVariantLabel;
  starred: boolean;
  note?: string;
  createdAt: number;
}

export interface RemixDiffResult {
  addedTags: string[];
  removedTags: string[];
  addedDetails: string[];
  removedDetails: string[];
}

export interface RemixCreativityMeta {
  id: RemixCreativityMode;
  label: string;
  shortLabel: string;
  temperature: number;
  description: string;
}

export const REMIX_CREATIVITY_ORDER: readonly RemixCreativityMode[] = [
  'strict',
  'balanced',
  'creative',
  'avantgarde',
] as const;

export const REMIX_CREATIVITY_METAS: Record<RemixCreativityMode, RemixCreativityMeta> = {
  strict: {
    id: 'strict',
    label: '정합 병합',
    shortLabel: '정합',
    temperature: 0.25,
    description: '지정 슬롯과 원재료를 충실히 결합하고 충돌만 정리',
  },
  balanced: {
    id: 'balanced',
    label: '조화 융합',
    shortLabel: '조화',
    temperature: 0.55,
    description: '재질·색조·조명 연결 디테일로 이질감을 자연스럽게 통합',
  },
  creative: {
    id: 'creative',
    label: '변주 확장',
    shortLabel: '변주',
    temperature: 0.8,
    description: '핵심 모티프를 유지하며 새 장식·구도·연출을 적극 발명',
  },
  avantgarde: {
    id: 'avantgarde',
    label: '아방가르드',
    shortLabel: '파격',
    temperature: 1.0,
    description: '추상 구조·물성·대비를 결합해 제3의 독창적 컨셉 구축',
  },
};

export const REMIX_CARD_ROLE_LABELS: Record<RemixCardRole, string> = {
  all: '전체 재료',
  appearance: '외형·체형',
  outfit: '의상·소품',
  pose: '포즈·구도',
  background: '조명·배경',
  style: '분위기·스타일',
};

export const REMIX_WEIGHT_LABELS: Record<RemixWeightLevel, string> = {
  low: '약',
  normal: '보통',
  high: '강',
};

export const REMIX_OUTPUT_PROFILE_LABELS: Record<RemixOutputProfile, string> = {
  'novelai-v5-hybrid': 'NovelAI V5 하이브리드',
  'tags-only': '태그 전용 (SDXL/ILXL)',
  'natural-prose': '자연어 서술 (Flux/GPT)',
};

export const REMIX_CONFLICT_POLICY_LABELS: Record<RemixConflictPolicy, string> = {
  'primary-first': '주 카드 우선',
  harmonize: '자동 조화 절충',
  'creative-twist': '창의적 변형',
};

export const REMIX_SLOT_LOCK_LABELS: Record<RemixSlotLock, string> = {
  appearance: '외형·체형',
  outfit: '의상 실루엣',
  pose: '포즈·구도',
  lighting: '색감·조명',
};

export const REFERENCE_IMAGE_ROLE_LABELS: Record<ReferenceImageRole, string> = {
  free: '자유 참조',
  'style-color': '스타일·색감',
  'outfit-material': '의상·재질',
  'pose-composition': '포즈·구도',
  'background-mood': '배경·분위기',
};

export const REMIX_VARIANT_LABELS: Record<RemixVariantLabel, string> = {
  conservative: '보수안',
  balanced: '균형안',
  bold: '파격안',
};

export const QUICK_INSTRUCTION_SNIPPETS: readonly { label: string; text: string }[] = [
  { label: '체형 유지', text: '체형과 헤어 실루엣은 유지하고 의상과 분위기만 새롭게 조합' },
  { label: '동양 무협 퓨전', text: '퓨전 무협 판타지 스타일로 변환, 비단 질감과 금박 자수 포인트' },
  { label: '테크웨어', text: '세련된 도시형 사이버 테크웨어와 기능성 스트랩·매트 나일론 재질로 재해석' },
  { label: '다크 고딕', text: '다크 고딕 로맨스 분위기, 레이스·벨벳 질감과 드라마틱한 역광 조명' },
  { label: '수채화 감성', text: '부드러운 파스텔 톤과 맑은 수채화풍 빛 번짐 분위기로 통일' },
];
