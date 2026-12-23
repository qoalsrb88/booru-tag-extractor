import type {
  ExtractionPresetId,
  ExtractionPresetMeta,
  FormatSettings,
  GelbooruSearchPrefs,
  ModelPreset,
  SemanticLayoutSectionId,
  SemanticMainCategory,
  TagCategory,
} from './types';

export const SETTINGS_VERSION = 2;

export const CATEGORY_ORDER: readonly TagCategory[] = [
  'artist',
  'copyright',
  'character',
  'general',
  'meta',
  'rating',
] as const;

export const CATEGORY_LABELS: Record<TagCategory, string> = {
  artist: 'Artist',
  copyright: 'Copyright',
  character: 'Character',
  general: 'General',
  meta: 'Meta',
  rating: 'Rating',
};

export const CATEGORY_COLORS: Record<TagCategory, string> = {
  artist: '#f87171',
  copyright: '#c084fc',
  character: '#4ade80',
  general: '#60a5fa',
  meta: '#fbbf24',
  rating: '#cbd5e1',
};

export const CATEGORY_RGB: Record<TagCategory, string> = {
  artist: '248, 113, 113',
  copyright: '192, 132, 252',
  character: '74, 222, 128',
  general: '96, 165, 250',
  meta: '251, 191, 36',
  rating: '203, 213, 225',
};

/** TagOrganizer 기본 레이아웃(layouts.default.sections) 출력·줄바꿈 순서 */
export const SEMANTIC_LAYOUT_SECTION_ORDER: readonly SemanticLayoutSectionId[] = [
  'count',
  'character',
  'style',
  'composition',
  'gaze',
  'action',
  'clothes',
  'body',
  'expression',
  'eyes',
  'hair',
  'object',
  'effect',
  'background',
  'meta',
  'rest',
] as const;

export const SEMANTIC_LAYOUT_SECTION_LABELS: Record<SemanticLayoutSectionId, string> = {
  count: '인원',
  character: '캐릭터 · 종족 · 작품',
  style: '스타일 · 작가',
  composition: '구도',
  gaze: '시선',
  action: '행동',
  clothes: '의상',
  body: '신체',
  expression: '표정',
  eyes: '눈',
  hair: '머리카락 · 머리장식',
  object: '사물 · 소품',
  effect: '이펙트',
  background: '배경',
  meta: '메타 · 텍스트',
  rest: '미분류',
};

/** TagOrganizer 기본 색을 바탕으로 자주 인접하는 세부 섹션(의상/신체/눈/머리카락, 시선/행동/표정 등)을 구별하는 팔레트 */
export const SEMANTIC_LAYOUT_SECTION_COLORS: Record<SemanticLayoutSectionId, string> = {
  count: '#ef4444',
  character: '#f59e0b',
  style: '#a855f7',
  composition: '#0ea5e9',
  gaze: '#06b6d4',
  action: '#3b82f6',
  clothes: '#14b8a6',
  body: '#22c55e',
  expression: '#ec4899',
  eyes: '#38bdf8',
  hair: '#84cc16',
  object: '#f97316',
  effect: '#d946ef',
  background: '#10b981',
  meta: '#94a3b8',
  rest: '#9ca3af',
};

export const SEMANTIC_LAYOUT_SECTION_RGB: Record<SemanticLayoutSectionId, string> = {
  count: '239, 68, 68',
  character: '245, 158, 11',
  style: '168, 85, 247',
  composition: '14, 165, 233',
  gaze: '6, 182, 212',
  action: '59, 130, 246',
  clothes: '20, 184, 166',
  body: '34, 197, 94',
  expression: '236, 72, 153',
  eyes: '56, 189, 248',
  hair: '132, 204, 22',
  object: '249, 115, 22',
  effect: '217, 70, 239',
  background: '16, 185, 129',
  meta: '148, 163, 184',
  rest: '156, 163, 175',
};

export const EXTRACTION_PRESETS: readonly ExtractionPresetMeta[] = [
  {
    id: 'character-design',
    label: '캐릭터 디자인',
    shortLabel: '캐릭터 디자인',
    description: '외형·의상·종족만 추출 (인원수·캐릭터·그림체·포즈·구도·배경·메타 제외)',
  },
  {
    id: 'full-scene',
    label: '씬 전체',
    shortLabel: '씬 전체',
    description: '장면 전체 태그 유지 (메타·텍스트·그림체·작가·캐릭터·작품 제외)',
  },
  {
    id: 'pose-composition',
    label: '포즈 · 구도',
    shortLabel: '포즈 · 구도',
    description: '인원·구도·행동·배경·이펙트 유지 (외형·의상·캐릭터·작가·메타 제외)',
  },
  {
    id: 'raw-all',
    label: '전체 원본',
    shortLabel: '전체 원본',
    description: '시맨틱 필터 없이 기존 Booru 카테고리 토글을 그대로 적용',
  },
] as const;

export const EXTRACTION_PRESET_MAP: Record<ExtractionPresetId, ExtractionPresetMeta> = {
  'character-design': EXTRACTION_PRESETS[0],
  'full-scene': EXTRACTION_PRESETS[1],
  'pose-composition': EXTRACTION_PRESETS[2],
  'raw-all': EXTRACTION_PRESETS[3],
};

export const SEMANTIC_GROUP_ORDER: readonly SemanticMainCategory[] = [
  'subject',
  'body',
  'clothes',
  'object',
  'composition',
  'action',
  'effect',
  'background',
  'style',
  'series',
  'meta',
  'text',
  'etc',
  'unknown',
] as const;

export const SEMANTIC_GROUP_LABELS: Record<SemanticMainCategory, string> = {
  subject: '대상 · 종족',
  body: '신체 · 외형',
  clothes: '의상 · 장식',
  object: '사물 · 소품',
  composition: '구도',
  action: '행동 · 표정',
  effect: '이펙트',
  background: '배경',
  style: '스타일 · 작가',
  series: '작품',
  meta: '메타',
  text: '텍스트',
  etc: '미분류',
  unknown: '알 수 없음',
};

export const SEMANTIC_GROUP_COLORS: Record<SemanticMainCategory, string> = {
  subject: '#ef4444',
  body: '#22c55e',
  clothes: '#14b8a6',
  object: '#f97316',
  composition: '#0ea5e9',
  action: '#3b82f6',
  effect: '#d946ef',
  background: '#84cc16',
  style: '#a855f7',
  series: '#f59e0b',
  meta: '#64748b',
  text: '#94a3b8',
  etc: '#9ca3af',
  unknown: '#6b7280',
};

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'wd-swinv2-tagger-v3',
    label: 'WD14 SwinV2 v3 (추천)',
    repo: 'SmilingWolf/wd-swinv2-tagger-v3',
    modelUrl:
      'https://huggingface.co/SmilingWolf/wd-swinv2-tagger-v3/resolve/main/model.onnx',
    tagsUrl:
      'https://huggingface.co/SmilingWolf/wd-swinv2-tagger-v3/resolve/main/selected_tags.csv',
    sizeLabel: '~446 MB',
    preprocess: 'wd14-bgr-448',
    description: '정확도와 속도의 밸런스가 가장 좋은 공식 기본 모델',
  },
  {
    id: 'wd-vit-tagger-v3',
    label: 'WD14 ViT v3 (경량·빠름)',
    repo: 'SmilingWolf/wd-vit-tagger-v3',
    modelUrl:
      'https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/model.onnx',
    tagsUrl:
      'https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/selected_tags.csv',
    sizeLabel: '~362 MB',
    preprocess: 'wd14-bgr-448',
    description: '용량이 가장 작고 CPU(WASM) 환경에서도 빠른 모델',
  },
  {
    id: 'wd-convnext-tagger-v3',
    label: 'WD14 ConvNeXt v3 (CNN)',
    repo: 'SmilingWolf/wd-convnext-tagger-v3',
    modelUrl:
      'https://huggingface.co/SmilingWolf/wd-convnext-tagger-v3/resolve/main/model.onnx',
    tagsUrl:
      'https://huggingface.co/SmilingWolf/wd-convnext-tagger-v3/resolve/main/selected_tags.csv',
    sizeLabel: '~377 MB',
    preprocess: 'wd14-bgr-448',
    description: '합성곱 기반으로 배경·소품 디테일에 강한 모델',
  },
] as const;

export const PREVIEW_HEIGHT_MIN = 64;
export const PREVIEW_HEIGHT_DEFAULT = 116;
export const PREVIEW_HEIGHT_MAX = 420;

export const UI_FONT_SCALE_MIN = 85;
export const UI_FONT_SCALE_DEFAULT = 100;
export const UI_FONT_SCALE_MAX = 125;
export const UI_FONT_SCALE_STEP = 5;

export const PROMPT_FONT_SIZE_MIN = 10.5;
export const PROMPT_FONT_SIZE_DEFAULT = 12.5;
export const PROMPT_FONT_SIZE_MAX = 18;
export const PROMPT_FONT_SIZE_STEP = 0.5;

export const VLM_WEIGHT_MIN = 0.1;
export const VLM_WEIGHT_MAX = 2.0;
export const VLM_WEIGHT_STEP = 0.1;
export const VLM_WEIGHT_DEFAULT = 1.0;
export const VLM_WEIGHT_PRESETS = [0.4, 0.6, 1.0, 1.2, 1.5] as const;

export const DEFAULT_SETTINGS: FormatSettings = {
  settingsVersion: SETTINGS_VERSION,
  extractionPreset: 'character-design',
  includeDesignProps: false,
  separator: 'comma',
  trailingComma: true,
  lineBreakByCategory: true,
  replaceUnderscores: true,
  escapeParens: false,
  generalThreshold: 0.35,
  characterThreshold: 0.85,
  enabledCategories: {
    artist: true,
    copyright: true,
    character: true,
    general: true,
    meta: false,
    rating: false,
  },
  blacklist: [],
  selectedPresetId: 'wd-swinv2-tagger-v3',
  customPreprocess: 'wd14-bgr-448',
  preferredBackend: 'auto',
  previewHeight: PREVIEW_HEIGHT_DEFAULT,
  showPageQuickCopy: true,
  showGelbooruSearchBar: true,
  imageContextMenuMode: 'quick-copy',
  displayLangMode: 'en',
  vlmLineBreakMode: 'weight',
  enableOnlineTagTranslate: true,
  uiFold: {
    threshold: true,
    vlm: false,
    tags: false,
  },
  uiFontScale: UI_FONT_SCALE_DEFAULT,
  promptFontSize: null,
};

export const DEFAULT_GELBOORU_SEARCH_PREFS: GelbooruSearchPrefs = {
  instantSearch: false,
};

/** 밑줄을 공백으로 변환하면 안 되는 카오모지 태그 집합 (WD14/Danbooru 표준) */
export const KAOMOJI_TAGS = new Set<string>([
  '0_0',
  '(o)_(o)',
  '+_+',
  '+_-',
  '._.',
  '<o>_<o>',
  '<|>_<|>',
  '=_=',
  '>_<',
  '3_3',
  '6_9',
  '>_o',
  '@_@',
  '^_^',
  'o_o',
  'u_u',
  'x_x',
  '|_|',
  '||_||',
]);

export const APP_VERSION_FALLBACK = '0.5.0';
export const GITHUB_REPO = 'qoalsrb88/booru-tag-extractor';
export const UPDATE_MANIFEST_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/latest.json`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

export const STORAGE_KEYS = {
  SETTINGS: 'booruTagExtractor.settings.v1',
  GELBOORU_SEARCH_PREFS: 'booruTagExtractor.gelbooruSearchPrefs.v1',
  VLM_SETTINGS: 'booruTagExtractor.vlmSettings.v1',
  VLM_SECRETS: 'booruTagExtractor.vlmSecrets.v1',
  TAG_KO_CACHE: 'booruTagExtractor.tagKoCache.v1',
  PENDING_ACTION: 'booruTagExtractor.pendingAction.v1',
  UPDATE_STATE: 'booruTagExtractor.updateState.v1',
  REMIX_PREFS: 'booruTagExtractor.remixPrefs.v1',
  REMIX_RECIPES: 'booruTagExtractor.remixRecipes.v1',
  REMIX_REF_IMAGES: 'booruTagExtractor.remixRefImages.v1',
} as const;
