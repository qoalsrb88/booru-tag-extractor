export type TagCategory =
  | 'artist'
  | 'copyright'
  | 'character'
  | 'general'
  | 'meta'
  | 'rating';

export type TagOrigin = 'booru' | 'ai' | 'both';

export interface TagItem {
  /** 정규화된 태그 이름 (밑줄 구분, 소문자 기반) */
  name: string;
  category: TagCategory;
  /** AI 추론일 때 0~1 확률값, Booru 원본일 때는 undefined */
  confidence?: number;
  source?: TagOrigin;
}

export type BooruSiteId =
  | 'danbooru'
  | 'gelbooru'
  | 'safebooru'
  | 'yandere'
  | 'konachan'
  | 'rule34';

export interface BooruExtractResult {
  site: BooruSiteId;
  postUrl: string;
  postId?: string;
  imageUrl?: string;
  previewUrl?: string;
  rating?: string;
  tags: TagItem[];
}

export interface ScannedImage {
  url: string;
  width: number;
  height: number;
  alt: string;
  source: 'img' | 'bg' | 'canvas';
  canvasToken?: string;
  dataUrl?: string;
}

export type PreprocessProfile =
  | 'wd14-bgr-448'
  | 'imagenet-rgb-448'
  | 'imagenet-rgb-512';

export type ExecutionBackend = 'auto' | 'webgpu' | 'wasm';

export interface ModelPreset {
  id: string;
  label: string;
  repo: string;
  modelUrl: string;
  tagsUrl: string;
  sizeLabel: string;
  preprocess: PreprocessProfile;
  description: string;
}

export type ModelSourceKind = 'bundled' | 'opfs' | 'local';

export interface LoadedModelInfo {
  id: string;
  label: string;
  source: ModelSourceKind;
  backend: 'webgpu' | 'wasm';
  preprocess: PreprocessProfile;
  tagCount: number;
  byteLength: number;
}

export interface SelectedTagEntry {
  index: number;
  tagId: number;
  name: string;
  category: TagCategory;
  count: number;
}

export interface FormatSettings {
  separator: 'comma' | 'space';
  replaceUnderscores: boolean;
  escapeParens: boolean;
  generalThreshold: number;
  characterThreshold: number;
  enabledCategories: Record<TagCategory, boolean>;
  blacklist: string[];
  selectedPresetId: string;
  customPreprocess: PreprocessProfile;
  preferredBackend: ExecutionBackend;
  /** 복사 프롬프트 미리보기 창 높이(px) */
  previewHeight: number;
  /** Booru 웹사이트 내 퀵 복사 버튼 표시 여부 */
  showPageQuickCopy: boolean;
}

export interface PendingAction {
  id: string;
  windowId: number;
  type: 'TAG_IMAGE_URL' | 'SCAN_PAGE_IMAGES';
  imageUrl?: string;
  pageUrl?: string;
  tabId?: number;
  timestamp: number;
}

export interface CompareResult {
  both: TagItem[];
  booruOnly: TagItem[];
  aiOnly: TagItem[];
  union: TagItem[];
}
