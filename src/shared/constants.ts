import type { FormatSettings, ModelPreset, TagCategory } from './types';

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
  separator: 'comma',
  replaceUnderscores: true,
  escapeParens: true,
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
