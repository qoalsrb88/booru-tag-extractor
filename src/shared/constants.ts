import type {
  ExtractionPresetId,
  ExtractionPresetMeta,
  FormatSettings,
  ModelPreset,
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

export const DEFAULT_SETTINGS: FormatSettings = {
  settingsVersion: SETTINGS_VERSION,
  extractionPreset: 'character-design',
  includeDesignProps: false,
  separator: 'comma',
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

export const APP_VERSION_FALLBACK = '0.2.0';
export const GITHUB_REPO = 'qoalsrb88/booru-tag-extractor';
export const UPDATE_MANIFEST_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/latest.json`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

export const STORAGE_KEYS = {
  SETTINGS: 'booruTagExtractor.settings.v1',
  PENDING_ACTION: 'booruTagExtractor.pendingAction.v1',
  UPDATE_STATE: 'booruTagExtractor.updateState.v1',
} as const;
