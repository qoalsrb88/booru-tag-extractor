export type TagCategory =
  | 'artist'
  | 'copyright'
  | 'character'
  | 'general'
  | 'meta'
  | 'rating';

export type TagOrigin = 'booru' | 'ai' | 'both';

export type ExtractionPresetId =
  | 'character-design'
  | 'full-scene'
  | 'pose-composition'
  | 'raw-all';

export type SemanticMainCategory =
  | 'subject'
  | 'body'
  | 'clothes'
  | 'object'
  | 'composition'
  | 'action'
  | 'effect'
  | 'background'
  | 'style'
  | 'series'
  | 'meta'
  | 'text'
  | 'etc'
  | 'unknown';

/** TagOrganizer 기본 레이아웃(layouts.default.sections) 기준 세부 섹션 ID */
export type SemanticLayoutSectionId =
  | 'count'
  | 'character'
  | 'style'
  | 'composition'
  | 'gaze'
  | 'action'
  | 'clothes'
  | 'body'
  | 'expression'
  | 'eyes'
  | 'hair'
  | 'object'
  | 'effect'
  | 'background'
  | 'meta'
  | 'rest';

export interface TagSemanticInfo {
  /** TagOrganizer primary 분류 (예: body/hair, clothes/top, subject/species, etc, unknown) */
  primary: string;
  /** 대분류 ID */
  main: SemanticMainCategory;
  /** TagOrganizer guess 규칙으로 추정되었는지 여부 */
  guessed?: boolean;
}

/** normalizeTagName(tag.name) -> TagSemanticInfo 매핑 */
export type TagClassificationMap = Record<string, TagSemanticInfo>;

export interface ExtractionPresetMeta {
  id: ExtractionPresetId;
  label: string;
  shortLabel: string;
  description: string;
}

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

/** 이미지 우클릭 컨텍스트 메뉴 구성 (Chrome은 항목 1개일 때만 1뎁스 직통, 2개 이상이면 서브메뉴) */
export type ImageContextMenuMode = 'quick-copy' | 'sidepanel' | 'both';

/** 사이드패널 태그·V5 표시 언어 모드 (복사 프롬프트는 항상 영문 유지) */
export type DisplayLangMode = 'en' | 'bi' | 'ko';

/** 복사 프롬프트 내 V5 자연어 보강 문장 줄바꿈 정책 */
export type VlmLineBreakMode = 'block' | 'weight' | 'sentence';

/** 태그 결과 패널 주요 섹션 접힘 상태 */
export interface UiFoldState {
  threshold: boolean;
  vlm: boolean;
  tags: boolean;
}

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
  /** 설정 스키마 버전 (v1 -> v2 마이그레이션 판별용) */
  settingsVersion: number;
  /** 태그 추출 프리셋 */
  extractionPreset: ExtractionPresetId;
  /** '캐릭터 디자인' 프리셋에서 무기·소품(object/weapon, object/prop) 추가 포함 여부 */
  includeDesignProps: boolean;
  separator: 'comma' | 'space';
  /** 쉼표 구분 사용 시 최종 프롬프트 끝에 쉼표(,) 추가 여부 (기본값: true) */
  trailingComma: boolean;
  /** 카테고리(세부 섹션)별 줄바꿈 출력 여부 (기본값: true) */
  lineBreakByCategory: boolean;
  replaceUnderscores: boolean;
  /** 괄호 이스케이프: false = NAI 기본, true = 로컬(SDXL/ILXL/Anima 등) */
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
  /** Gelbooru 검색 목록·홈 페이지 퀵 필터 바 표시 여부 */
  showGelbooruSearchBar: boolean;
  /** 이미지 우클릭 컨텍스트 메뉴 모드 (기본값: 'quick-copy' 1뎁스 직통) */
  imageContextMenuMode: ImageContextMenuMode;
  /** 태그·V5 화면 표시 언어 모드 (기본값: 'en') */
  displayLangMode: DisplayLangMode;
  /** V5 자연어 보강 문장 줄바꿈 정책 (기본값: 'weight') */
  vlmLineBreakMode: VlmLineBreakMode;
  /** 오프라인 사전에 없는 희귀 일반 태그의 선택적 온라인 번역 사용 여부 (기본값: true) */
  enableOnlineTagTranslate: boolean;
  /** 주요 섹션 접기/펼치기 상태 (기본값: 임계값만 접힘) */
  uiFold: UiFoldState;
  /** 전체 UI 글자 크기 배율 (%, 85~125, 기본값: 100) */
  uiFontScale: number;
  /** 복사 프롬프트 전용 글자 크기(px, null이면 UI 배율에 자동 연동 · 기본 12.5px) */
  promptFontSize: number | null;
}

/** Gelbooru 페이지 내 퀵 필터 바 전용 상태 (사이드 패널 설정과 저장 경합을 막기 위해 독립 키에 저장) */
export interface GelbooruSearchPrefs {
  /** 필터 클릭 시 즉시 검색 페이지 이동 여부 */
  instantSearch: boolean;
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
