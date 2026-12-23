import {
  deleteCachedPreset,
  downloadAndCachePreset,
  inspectAllPresets,
  loadBundledModel,
  loadCachedModel,
  readLocalModelFiles,
  type PresetAvailability,
} from '../ai/model-store';
import { InferenceWorkerClient } from '../ai/worker-client';
import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  CATEGORY_RGB,
  DEFAULT_SETTINGS,
  EXTRACTION_PRESETS,
  MODEL_PRESETS,
  PREVIEW_HEIGHT_DEFAULT,
  PROMPT_FONT_SIZE_DEFAULT,
  PROMPT_FONT_SIZE_MAX,
  PROMPT_FONT_SIZE_MIN,
  PROMPT_FONT_SIZE_STEP,
  RELEASES_PAGE_URL,
  SEMANTIC_LAYOUT_SECTION_COLORS,
  SEMANTIC_LAYOUT_SECTION_LABELS,
  SEMANTIC_LAYOUT_SECTION_ORDER,
  SEMANTIC_LAYOUT_SECTION_RGB,
  STORAGE_KEYS,
  UI_FONT_SCALE_DEFAULT,
  UI_FONT_SCALE_MAX,
  UI_FONT_SCALE_MIN,
  UI_FONT_SCALE_STEP,
  VLM_WEIGHT_DEFAULT,
  VLM_WEIGHT_MAX,
  VLM_WEIGHT_MIN,
  VLM_WEIGHT_PRESETS,
  VLM_WEIGHT_STEP,
} from '../shared/constants';
import type {
  ClassifyTagsResponse,
  FetchImageResponse,
  InspectTabResponse,
  QuickInferResponse,
  RuntimeMessage,
  ScanImagesResponse,
} from '../shared/messages';
import {
  createEmptyClassificationMap,
  fallbackClassifyTag,
  getPresetLabel,
  hasClassification,
  lookupClassification,
  matchesExtractionPreset,
  resolveSemanticForPreset,
  resolveSemanticLayoutSection,
  sortTagsBySemanticOrder,
} from '../shared/presets';
import {
  clampPreviewHeight,
  clampPromptFontSize,
  clampUiFontScale,
  loadSettings,
  resolvePromptFontSize,
  saveSettings,
} from '../shared/storage';
import {
  checkForUpdate,
  getInstalledVersion,
  isAllowedReleaseUrl,
  type UpdateCheckResult,
} from '../shared/update-check';
import {
  buildBlacklistSet,
  buildCombinedCopyText,
  buildCopyGroups,
  buildVlmOnlyCopyText,
  buildVlmOutputSegments,
  compareBooruAndAiTags,
  formatSingleTag,
  formatVlmDetailText,
  formatVlmWeightValue,
  normalizeTagName,
  normalizeVlmWeight,
  parseBlacklistInput,
  resolveEffectiveVlmWeight,
  selectDisplayTags,
  type CopyOutputGroup,
  type WeightedVlmEntry,
} from '../shared/tag-format';
import {
  loadOnlineTagKoCache,
  resolveCachedTagKo,
  translateMissingTagsOnline,
  translateVlmSentencesOnline,
} from '../shared/tag-translate';
import { VlmClient } from '../vlm/client';
import { listVlmModels, testVlmConnection } from '../vlm/providers';
import {
  findConfiguredLocalFallbackProvider,
  isInsecureRemoteHttpUrl,
  isLoopbackUrl,
  isProviderConfigured,
  loadVlmSecrets,
  loadVlmSettings,
  mergeVlmSecrets,
  mergeVlmSettings,
  normalizeVlmBaseUrl,
  patchVlmPreferences,
  saveVlmProviderAtomic,
  saveVlmSecrets,
} from '../vlm/storage';
import {
  DEFAULT_VLM_SETTINGS,
  VLM_DETAIL_CATEGORY_LABELS,
  VLM_DETAIL_CATEGORY_RGB,
  VLM_PREVIEW_RGB,
  VLM_PROVIDER_METAS,
  VLM_PROVIDER_ORDER,
  VlmError,
  type VlmDepth,
  type VlmDetailItem,
  type VlmEnrichResult,
  type VlmMaxDimension,
  type VlmProviderId,
  type VlmReasoningEffort,
  type VlmSecrets,
  type VlmSettings,
  type VlmStyle,
} from '../vlm/types';
import type {
  BooruExtractResult,
  DisplayLangMode,
  ExecutionBackend,
  ExtractionPresetId,
  FormatSettings,
  ImageContextMenuMode,
  LoadedModelInfo,
  PendingAction,
  PreprocessProfile,
  ScannedImage,
  SemanticLayoutSectionId,
  TagCategory,
  TagItem,
  VlmLineBreakMode,
} from '../shared/types';
import {
  DEFAULT_MODEL_SUBTAB,
  normalizeModelSubTab,
  resolveDeeplinkCardId,
  resolveDeeplinkSubTab,
  type ModelDeeplinkTarget,
  type ModelSubTabId,
} from './model-subtabs';
import { RemixPanelController } from './remix/remix-panel';

type ActiveTabName = 'tags' | 'scan' | 'remix' | 'model';
type CompareViewMode = 'booru' | 'ai' | 'compare' | 'union';

const SITE_LABELS: Record<string, string> = {
  danbooru: 'Danbooru',
  gelbooru: 'Gelbooru',
  safebooru: 'Safebooru',
  yandere: 'Yande.re',
  konachan: 'Konachan',
  rule34: 'Rule34',
};

const workerClient = new InferenceWorkerClient();
const vlmClient = new VlmClient();
let remixController: RemixPanelController | null = null;

const state = {
  settings: structuredClone(DEFAULT_SETTINGS) as FormatSettings,
  vlmSettings: structuredClone(DEFAULT_VLM_SETTINGS) as VlmSettings,
  vlmSecrets: {} as VlmSecrets,
  /** 미저장 편집값은 프로바이더별 임시 드래프트로만 보관해 저장된 설정/키의 불일치 영속화를 차단 */
  vlmDraftProfiles: {} as Partial<Record<VlmProviderId, { baseUrl: string; model: string }>>,
  vlmDraftSecrets: {} as Partial<Record<VlmProviderId, string>>,
  vlmResult: null as VlmEnrichResult | null,
  disabledVlmIds: new Set<string>(),
  /** 개별 V5 문장 가중치 오버라이드 (미등록 ID는 vlmSettings.weight를 상속) */
  vlmItemWeights: new Map<string, number>(),
  /** 현재 인라인 가중치 드로어가 펼쳐진 V5 문장 ID (한 번에 1개만 열림) */
  openVlmDrawerId: null as string | null,
  /** 온디맨드 한글 번역 진행 중인 V5 문장 ID 집합 */
  vlmTranslatingIds: new Set<string>(),
  /** 비동기 온디맨드 번역 요청 시퀀스 (스테일 응답 방지) */
  translateSeq: 0,
  isEnrichingVlm: false,
  vlmAbort: null as AbortController | null,
  vlmModelsAbort: null as AbortController | null,
  vlmTestAbort: null as AbortController | null,
  vlmModelsSeq: 0,
  vlmTestSeq: 0,
  /** 현재 배너가 VLM 거절 폴백 경고인지 구분해 무관한 경고를 덮어지우지 않음 */
  hasVlmRefusalBanner: false,
  activeTab: 'tags' as ActiveTabName,
  activeModelSubTab: DEFAULT_MODEL_SUBTAB as ModelSubTabId,
  localModelCardOpen: false,
  currentWindowId: undefined as number | undefined,
  booruResult: null as BooruExtractResult | null,
  aiRawTags: null as TagItem[] | null,
  aiElapsedMs: 0,
  aiBackendUsed: null as 'webgpu' | 'wasm' | null,
  compareView: 'booru' as CompareViewMode,
  currentImageDataUrl: null as string | null,
  currentImageUrl: null as string | null,
  currentImageCaption: '',
  disabledTags: new Set<string>(),
  /** 프리셋 제외 규칙을 덮어써 사용자가 예외 포함한 정규화 태그명 집합 */
  includedOverrides: new Set<string>(),
  /** TagOrganizer 시맨틱 분류 캐시 (프로토타입 안전 null-prototype 객체) */
  classifications: createEmptyClassificationMap(),
  /** TagPack 사용 가능 여부 (null=미확인, true=로드됨, false=미탑재 폴백) */
  tagPackAvailable: null as boolean | null,
  /** 진행 중인 CLASSIFY_TAGS 요청 수 (분류 완료 전 미완성 시맨틱 복사 방지) */
  classifyingCount: 0,
  /** 하단 '프리셋으로 제외됨' 접이식 열림 상태 유지 */
  excludedSectionOpen: false,
  loadedModel: null as LoadedModelInfo | null,
  /** loadedModel이 로드될 당시 적용된 preferredBackend (설정 변경 후 오재사용 방지) */
  loadedPreferredBackend: null as ExecutionBackend | null,
  presetAvail: new Map<string, PresetAvailability>(),
  scannedImages: [] as ScannedImage[],
  lastScanTabId: undefined as number | undefined,
  /** 대상 이미지/포스트가 바뀔 때마다 증가시켜 오래된 비동기 응답 반영을 차단 */
  targetGen: 0,
  isInferring: false,
  /** 추론 도중 새 대상이 들어온 경우 현재 추론 완료 후 최신 대상을 자동 추론 */
  pendingInferAfterBusy: false,
  /** 진행 중인 모델 로드 Promise 공유로 중복 클릭·이중 세션 생성 방지 */
  activeModelLoadPromise: null as Promise<boolean> | null,
  /** init 도중 리스너가 우클릭 액션을 이미 처리했는지 기록 */
  pendingActionHandled: false,
  /** 이미 처리한 PendingAction.id 집합 (이중 실행 원천 차단) */
  handledActionIds: new Set<string>(),
  downloadAbort: null as AbortController | null,
  latestReleaseUrl: RELEASES_PAGE_URL,
};

function bumpTargetGen(): number {
  state.targetGen += 1;
  if (state.vlmAbort) {
    state.vlmAbort.abort();
    state.vlmAbort = null;
  }
  state.isEnrichingVlm = false;
  state.vlmResult = null;
  state.disabledVlmIds.clear();
  state.vlmItemWeights.clear();
  state.openVlmDrawerId = null;
  state.vlmTranslatingIds.clear();
  return state.targetGen;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`필수 UI 요소 누락: #${id}`);
  return node as T;
}

const dom = {
  statusSubtitle: el<HTMLParagraphElement>('status-subtitle'),
  btnUpdateBadge: el<HTMLButtonElement>('btn-update-badge'),
  backendBadge: el<HTMLSpanElement>('backend-badge'),
  btnRefreshTab: el<HTMLButtonElement>('btn-refresh-tab'),
  banner: el<HTMLDivElement>('banner'),
  toast: el<HTMLDivElement>('toast'),

  navTabsRoot: el<HTMLElement>('nav-tabs'),
  navTabs: Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-tab')),
  tabBtnRemix: el<HTMLButtonElement>('tab-btn-remix'),
  remixTabCount: el<HTMLSpanElement>('remix-tab-count'),
  panels: {
    tags: el<HTMLElement>('panel-tags'),
    scan: el<HTMLElement>('panel-scan'),
    remix: el<HTMLElement>('panel-remix'),
    model: el<HTMLElement>('panel-model'),
  },
  modelSubTabs: Array.from(document.querySelectorAll<HTMLButtonElement>('.model-subtab-btn')),
  modelSubPanels: {
    ai: el<HTMLElement>('model-subpanel-ai'),
    vlm: el<HTMLElement>('model-subpanel-vlm'),
    prefs: el<HTMLElement>('model-subpanel-prefs'),
    integrations: el<HTMLElement>('model-subpanel-integrations'),
  },
  modelSubtabBody: el<HTMLDivElement>('model-subtab-body'),
  subtabDotAi: el<HTMLSpanElement>('subtab-dot-ai'),
  subtabDotVlm: el<HTMLSpanElement>('subtab-dot-vlm'),
  subtabDotUpdate: el<HTMLSpanElement>('subtab-dot-update'),
  presetModelCard: el<HTMLElement>('preset-model-card'),
  btnFoldLocalModel: el<HTMLButtonElement>('btn-fold-local-model'),
  iconFoldLocalModel: el<HTMLSpanElement>('icon-fold-local-model'),
  localModelCollapsedHint: el<HTMLParagraphElement>('local-model-collapsed-hint'),
  localModelBody: el<HTMLDivElement>('local-model-body'),

  targetCard: el<HTMLElement>('target-card'),
  targetEmpty: el<HTMLDivElement>('target-empty'),
  targetLoaded: el<HTMLDivElement>('target-loaded'),
  targetThumb: el<HTMLImageElement>('target-thumb'),
  sourcePill: el<HTMLSpanElement>('source-pill'),
  timingMeta: el<HTMLSpanElement>('timing-meta'),
  targetCaption: el<HTMLDivElement>('target-caption'),
  btnRunAi: el<HTMLButtonElement>('btn-run-ai'),
  btnRunVlm: el<HTMLButtonElement>('btn-run-vlm'),
  btnOpenLocalImg: el<HTMLButtonElement>('btn-open-local-img'),
  btnEmptyScan: el<HTMLButtonElement>('btn-empty-scan'),
  btnEmptyUpload: el<HTMLButtonElement>('btn-empty-upload'),
  inputLocalImage: el<HTMLInputElement>('input-local-image'),

  compareBar: el<HTMLElement>('compare-bar'),
  compareButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('.seg-btn')),
  countBooru: el<HTMLSpanElement>('count-booru'),
  countAi: el<HTMLSpanElement>('count-ai'),
  countCompare: el<HTMLSpanElement>('count-compare'),
  countUnion: el<HTMLSpanElement>('count-union'),

  thresholdCard: el<HTMLElement>('threshold-card'),
  btnFoldThreshold: el<HTMLButtonElement>('btn-fold-threshold'),
  iconFoldThreshold: el<HTMLSpanElement>('icon-fold-threshold'),
  thresholdSummary: el<HTMLSpanElement>('threshold-summary'),
  thresholdBody: el<HTMLDivElement>('threshold-body'),
  sliderGeneral: el<HTMLInputElement>('slider-general'),
  valGeneral: el<HTMLSpanElement>('val-general'),
  sliderCharacter: el<HTMLInputElement>('slider-character'),
  valCharacter: el<HTMLSpanElement>('val-character'),

  presetBar: el<HTMLDivElement>('preset-bar'),
  categoryFilters: el<HTMLDivElement>('category-filters'),
  btnSyntaxNai: el<HTMLButtonElement>('btn-syntax-nai'),
  btnSyntaxLocal: el<HTMLButtonElement>('btn-syntax-local'),
  btnLangEn: el<HTMLButtonElement>('btn-lang-en'),
  btnLangBi: el<HTMLButtonElement>('btn-lang-bi'),
  btnLangKo: el<HTMLButtonElement>('btn-lang-ko'),
  wrapDesignProps: el<HTMLLabelElement>('wrap-design-props'),
  optDesignProps: el<HTMLInputElement>('opt-design-props'),
  btnVlmLineBreak: el<HTMLButtonElement>('btn-vlm-linebreak'),
  wrapLineBreak: el<HTMLLabelElement>('wrap-line-break'),
  optLineBreak: el<HTMLInputElement>('opt-line-break'),
  optComma: el<HTMLInputElement>('opt-comma'),
  wrapTrailingComma: el<HTMLLabelElement>('wrap-trailing-comma'),
  optTrailingComma: el<HTMLInputElement>('opt-trailing-comma'),
  optUnderscore: el<HTMLInputElement>('opt-underscore'),
  optOnlineTagTranslate: el<HTMLInputElement>('opt-online-tag-translate'),
  optShowRemixTab: el<HTMLInputElement>('opt-show-remix-tab'),
  btnResetToggles: el<HTMLButtonElement>('btn-reset-toggles'),

  vlmDetailsCard: el<HTMLElement>('vlm-details-card'),
  btnFoldVlm: el<HTMLButtonElement>('btn-fold-vlm'),
  iconFoldVlm: el<HTMLSpanElement>('icon-fold-vlm'),
  vlmDetailsMeta: el<HTMLSpanElement>('vlm-details-meta'),
  vlmDetailsBody: el<HTMLDivElement>('vlm-details-body'),
  btnVlmResetOverrides: el<HTMLButtonElement>('btn-vlm-reset-overrides'),
  btnVlmToggleAll: el<HTMLButtonElement>('btn-vlm-toggle-all'),
  btnVlmCopyOnly: el<HTMLButtonElement>('btn-vlm-copy-only'),
  btnVlmRegenerate: el<HTMLButtonElement>('btn-vlm-regenerate'),
  sliderVlmWeight: el<HTMLInputElement>('slider-vlm-weight'),
  btnVlmWeightDec: el<HTMLButtonElement>('btn-vlm-weight-dec'),
  btnVlmWeightInc: el<HTMLButtonElement>('btn-vlm-weight-inc'),
  valVlmWeight: el<HTMLSpanElement>('val-vlm-weight'),
  btnVlmWeightReset: el<HTMLButtonElement>('btn-vlm-weight-reset'),
  vlmStaleHint: el<HTMLDivElement>('vlm-stale-hint'),
  vlmChipList: el<HTMLDivElement>('vlm-chip-list'),

  tagSectionCard: el<HTMLElement>('tag-section-card'),
  btnFoldTags: el<HTMLButtonElement>('btn-fold-tags'),
  iconFoldTags: el<HTMLSpanElement>('icon-fold-tags'),
  tagSectionCount: el<HTMLSpanElement>('tag-section-count'),
  tagLangHint: el<HTMLSpanElement>('tag-lang-hint'),
  tagGroups: el<HTMLElement>('tag-groups'),
  hoverCompareBar: el<HTMLDivElement>('hover-compare-bar'),
  copyBoxCard: el<HTMLElement>('copy-box-card'),
  copyPreview: el<HTMLDivElement>('copy-preview'),
  copyResizeHandle: el<HTMLDivElement>('copy-resize-handle'),
  copyCount: el<HTMLSpanElement>('copy-count'),
  btnSendRemix: el<HTMLButtonElement>('btn-send-remix'),
  btnCopy: el<HTMLButtonElement>('btn-copy'),
  optPageQuickCopy: el<HTMLInputElement>('opt-page-quick-copy'),
  optGelbooruSearchBar: el<HTMLInputElement>('opt-gelbooru-search-bar'),
  selectContextMenuMode: el<HTMLSelectElement>('select-context-menu-mode'),

  scanSubtitle: el<HTMLParagraphElement>('scan-subtitle'),
  btnDoScan: el<HTMLButtonElement>('btn-do-scan'),
  scanGrid: el<HTMLDivElement>('scan-grid'),

  loadedModelPill: el<HTMLSpanElement>('loaded-model-pill'),
  selectPreset: el<HTMLSelectElement>('select-preset'),
  presetStatusLine: el<HTMLDivElement>('preset-status-line'),
  downloadProgressWrap: el<HTMLDivElement>('download-progress-wrap'),
  downloadProgressBar: el<HTMLDivElement>('download-progress-bar'),
  downloadProgressText: el<HTMLSpanElement>('download-progress-text'),
  btnCancelDownload: el<HTMLButtonElement>('btn-cancel-download'),
  btnLoadPreset: el<HTMLButtonElement>('btn-load-preset'),
  btnDeleteCache: el<HTMLButtonElement>('btn-delete-cache'),
  selectBackend: el<HTMLSelectElement>('select-backend'),

  inputLocalOnnx: el<HTMLInputElement>('input-local-onnx'),
  inputLocalCsv: el<HTMLInputElement>('input-local-csv'),
  selectCustomPreprocess: el<HTMLSelectElement>('select-custom-preprocess'),
  btnLoadLocal: el<HTMLButtonElement>('btn-load-local'),

  textareaBlacklist: el<HTMLTextAreaElement>('textarea-blacklist'),
  btnSaveBlacklist: el<HTMLButtonElement>('btn-save-blacklist'),
  blacklistCount: el<HTMLSpanElement>('blacklist-count'),

  uiFontScaleMeta: el<HTMLSpanElement>('ui-font-scale-meta'),
  btnUiFontDec: el<HTMLButtonElement>('btn-ui-font-dec'),
  btnUiFontReset: el<HTMLButtonElement>('btn-ui-font-reset'),
  btnUiFontInc: el<HTMLButtonElement>('btn-ui-font-inc'),
  promptFontSizeMeta: el<HTMLSpanElement>('prompt-font-size-meta'),
  btnPromptFontDec: el<HTMLButtonElement>('btn-prompt-font-dec'),
  btnPromptFontReset: el<HTMLButtonElement>('btn-prompt-font-reset'),
  btnPromptFontInc: el<HTMLButtonElement>('btn-prompt-font-inc'),

  vlmSettingsCard: el<HTMLElement>('vlm-settings-card'),
  vlmConfigPill: el<HTMLSpanElement>('vlm-config-pill'),
  selectVlmProvider: el<HTMLSelectElement>('select-vlm-provider'),
  vlmProviderDesc: el<HTMLParagraphElement>('vlm-provider-desc'),
  inputVlmBaseUrl: el<HTMLInputElement>('input-vlm-base-url'),
  vlmHttpWarn: el<HTMLParagraphElement>('vlm-http-warn'),
  inputVlmModel: el<HTMLInputElement>('input-vlm-model'),
  btnVlmFetchModels: el<HTMLButtonElement>('btn-vlm-fetch-models'),
  selectVlmModelList: el<HTMLSelectElement>('select-vlm-model-list'),
  labelVlmApiKey: el<HTMLLabelElement>('label-vlm-api-key'),
  inputVlmApiKey: el<HTMLInputElement>('input-vlm-api-key'),
  btnVlmToggleKey: el<HTMLButtonElement>('btn-vlm-toggle-key'),
  btnVlmClearKey: el<HTMLButtonElement>('btn-vlm-clear-key'),
  btnVlmSave: el<HTMLButtonElement>('btn-vlm-save'),
  btnVlmTest: el<HTMLButtonElement>('btn-vlm-test'),
  vlmTestStatus: el<HTMLDivElement>('vlm-test-status'),
  selectVlmStyle: el<HTMLSelectElement>('select-vlm-style'),
  selectVlmDepth: el<HTMLSelectElement>('select-vlm-depth'),
  selectVlmMaxDim: el<HTMLSelectElement>('select-vlm-max-dim'),
  selectVlmReasoning: el<HTMLSelectElement>('select-vlm-reasoning'),
  sliderVlmWeightSetting: el<HTMLInputElement>('slider-vlm-weight-setting'),
  btnVlmWeightSettingDec: el<HTMLButtonElement>('btn-vlm-weight-setting-dec'),
  btnVlmWeightSettingInc: el<HTMLButtonElement>('btn-vlm-weight-setting-inc'),
  valVlmWeightSetting: el<HTMLSpanElement>('val-vlm-weight-setting'),
  btnVlmWeightSettingReset: el<HTMLButtonElement>('btn-vlm-weight-setting-reset'),
  vlmWeightSyntaxHint: el<HTMLSpanElement>('vlm-weight-syntax-hint'),
  optVlmIncludeKo: el<HTMLInputElement>('opt-vlm-include-ko'),
  textareaVlmCustom: el<HTMLTextAreaElement>('textarea-vlm-custom'),
  vlmFallbackHint: el<HTMLParagraphElement>('vlm-fallback-hint'),

  updateCard: el<HTMLElement>('update-card'),
  currentVersionPill: el<HTMLSpanElement>('current-version-pill'),
  updateStatusLine: el<HTMLDivElement>('update-status-line'),
  updateNotesLine: el<HTMLParagraphElement>('update-notes-line'),
  btnCheckUpdate: el<HTMLButtonElement>('btn-check-update'),
  btnOpenRelease: el<HTMLButtonElement>('btn-open-release'),
};

let toastTimer: number | null = null;
function showToast(text: string): void {
  dom.toast.textContent = text;
  dom.toast.classList.remove('is-hidden');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    dom.toast.classList.add('is-hidden');
  }, 1800);
}

function showBanner(
  type: 'info' | 'warn' | 'error' | null,
  text = '',
  action?: { label: string; onClick: () => void },
): void {
  state.hasVlmRefusalBanner = false;
  dom.banner.replaceChildren();
  if (!type || !text) {
    dom.banner.className = 'banner is-hidden';
    return;
  }
  dom.banner.className = `banner ${type}`;
  const textNode = document.createElement('span');
  textNode.className = 'banner-text';
  textNode.textContent = text;
  dom.banner.appendChild(textNode);

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'banner-action-btn';
    btn.textContent = action.label;
    btn.addEventListener('click', action.onClick);
    dom.banner.appendChild(btn);
  }
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const HOVER_BAR_DEFAULT_TEXT = '태그나 문장에 마우스를 올리면 영문↔한글 대조가 표시됩니다.';

const VLM_LINE_BREAK_LABELS: Record<VlmLineBreakMode, string> = {
  weight: '↵ 문장: 가중치별',
  sentence: '↵ 문장: 줄마다',
  block: '↵ 문장: 붙임',
};

const VLM_LINE_BREAK_ORDER: readonly VlmLineBreakMode[] = ['weight', 'sentence', 'block'] as const;

function setHoverCompareText(text: string | null): void {
  if (!text) {
    dom.hoverCompareBar.textContent = HOVER_BAR_DEFAULT_TEXT;
    dom.hoverCompareBar.classList.remove('has-value');
    return;
  }
  dom.hoverCompareBar.textContent = text;
  dom.hoverCompareBar.classList.add('has-value');
}

function syncHoverCompareVisibility(): void {
  const hasContent =
    getActiveTagList().length > 0 || Boolean(state.vlmResult && state.vlmResult.items.length > 0);
  const visible = state.activeTab === 'tags' && hasContent;
  dom.hoverCompareBar.classList.toggle('is-hidden', !visible);
}

function syncFoldUi(): void {
  const fold = state.settings.uiFold;

  dom.thresholdBody.classList.toggle('is-hidden', fold.threshold);
  dom.iconFoldThreshold.textContent = fold.threshold ? '▸' : '▾';
  dom.btnFoldThreshold.setAttribute('aria-expanded', String(!fold.threshold));
  dom.thresholdSummary.textContent = `General ${state.settings.generalThreshold.toFixed(2)} · Character ${state.settings.characterThreshold.toFixed(2)}`;

  dom.vlmDetailsBody.classList.toggle('is-hidden', fold.vlm);
  dom.iconFoldVlm.textContent = fold.vlm ? '▸' : '▾';
  dom.btnFoldVlm.setAttribute('aria-expanded', String(!fold.vlm));

  dom.tagGroups.classList.toggle('is-hidden', fold.tags);
  dom.iconFoldTags.textContent = fold.tags ? '▸' : '▾';
  dom.btnFoldTags.setAttribute('aria-expanded', String(!fold.tags));
}

function syncLangUi(): void {
  const mode = state.settings.displayLangMode;
  dom.btnLangEn.classList.toggle('is-active', mode === 'en');
  dom.btnLangBi.classList.toggle('is-active', mode === 'bi');
  dom.btnLangKo.classList.toggle('is-active', mode === 'ko');
  dom.tagLangHint.textContent =
    mode === 'en'
      ? '호버: 한글 뜻'
      : mode === 'bi'
        ? '한·영 병기'
        : '호버: 영문 원문';
}

function syncVlmLineBreakUi(): void {
  const hasVlm = Boolean(state.vlmResult && state.vlmResult.items.length > 0);
  const showBtn = hasVlm && state.settings.lineBreakByCategory;
  dom.btnVlmLineBreak.classList.toggle('is-hidden', !showBtn);
  dom.btnVlmLineBreak.textContent = VLM_LINE_BREAK_LABELS[state.settings.vlmLineBreakMode];
}

function switchTab(tab: ActiveTabName): void {
  state.activeTab = tab;
  for (const btn of dom.navTabs) {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  (Object.keys(dom.panels) as ActiveTabName[]).forEach((name) => {
    dom.panels[name].classList.toggle('is-active', name === tab);
  });
  syncHoverCompareVisibility();
}

function switchModelSubTab(subTab: ModelSubTabId, resetScroll = true): void {
  state.activeModelSubTab = subTab;
  for (const btn of dom.modelSubTabs) {
    const active = btn.dataset.modelSubtab === subTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  (Object.keys(dom.modelSubPanels) as ModelSubTabId[]).forEach((name) => {
    dom.modelSubPanels[name].classList.toggle('is-active', name === subTab);
  });
  if (resetScroll) {
    dom.modelSubtabBody.scrollTop = 0;
  }
}

function syncLocalModelFoldUi(): void {
  const open = state.localModelCardOpen;
  dom.localModelBody.classList.toggle('is-hidden', !open);
  dom.localModelCollapsedHint.classList.toggle('is-hidden', open);
  dom.iconFoldLocalModel.textContent = open ? '▾' : '▸';
  dom.btnFoldLocalModel.setAttribute('aria-expanded', String(open));
}

let deeplinkFlashTimer: number | null = null;
function openModelSettingsSection(target: ModelDeeplinkTarget): void {
  const subTab = resolveDeeplinkSubTab(target);
  const cardId = resolveDeeplinkCardId(target);
  switchTab('model');
  switchModelSubTab(subTab, false);

  const cardEl = document.getElementById(cardId);
  if (!cardEl) return;

  if (target === 'model-preset' || target === 'vlm-settings') {
    dom.modelSubtabBody.scrollTop = 0;
  }
  cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const flashClass = target === 'vlm-settings' ? 'is-deeplink-flash-vlm' : 'is-deeplink-flash';
  cardEl.classList.remove('is-deeplink-flash', 'is-deeplink-flash-vlm');
  void cardEl.offsetWidth;
  cardEl.classList.add(flashClass);
  if (deeplinkFlashTimer !== null) window.clearTimeout(deeplinkFlashTimer);
  deeplinkFlashTimer = window.setTimeout(() => {
    cardEl.classList.remove('is-deeplink-flash', 'is-deeplink-flash-vlm');
  }, 1300);
}

function getCurrentPreset() {
  return (
    MODEL_PRESETS.find((p) => p.id === state.settings.selectedPresetId) ??
    MODEL_PRESETS[0]
  );
}

function updateBackendBadge(): void {
  if (!state.loadedModel) {
    dom.backendBadge.className = 'badge badge-idle';
    dom.backendBadge.textContent = '모델 미로드';
    dom.loadedModelPill.className = 'pill pill-muted';
    dom.loadedModelPill.textContent = '미로드';
    dom.subtabDotAi.className = 'subtab-dot subtab-dot-ok is-hidden';
    return;
  }
  const isGpu = state.loadedModel.backend === 'webgpu';
  dom.backendBadge.className = `badge ${isGpu ? 'badge-gpu' : 'badge-wasm'}`;
  dom.backendBadge.textContent = isGpu ? 'WebGPU 준비됨' : 'WASM(CPU) 준비됨';
  dom.loadedModelPill.className = 'pill pill-ai';
  dom.loadedModelPill.textContent = `${state.loadedModel.label} · ${state.loadedModel.backend.toUpperCase()}`;
  dom.subtabDotAi.className = `subtab-dot ${isGpu ? 'subtab-dot-ok' : 'subtab-dot-wasm'}`;
}

function renderUpdateStatus(result: UpdateCheckResult): void {
  dom.currentVersionPill.textContent = `v${result.currentVersion}`;
  state.latestReleaseUrl = isAllowedReleaseUrl(result.releaseUrl)
    ? result.releaseUrl
    : RELEASES_PAGE_URL;

  if (result.status === 'update-available' && result.latestVersion) {
    dom.btnUpdateBadge.textContent = `v${result.latestVersion} 업데이트`;
    dom.btnUpdateBadge.classList.remove('is-hidden');
    dom.subtabDotUpdate.classList.remove('is-hidden');
    dom.updateStatusLine.textContent = `새 버전 v${result.latestVersion} 출시! (현재 v${result.currentVersion}) — 업데이트.bat 실행으로 간편 갱신`;
    if (result.notes) {
      dom.updateNotesLine.textContent = `변경 사항: ${result.notes}`;
      dom.updateNotesLine.classList.remove('is-hidden');
    } else {
      dom.updateNotesLine.classList.add('is-hidden');
    }
    return;
  }

  dom.btnUpdateBadge.classList.add('is-hidden');
  dom.subtabDotUpdate.classList.add('is-hidden');
  dom.updateNotesLine.classList.add('is-hidden');
  if (result.status === 'up-to-date') {
    dom.updateStatusLine.textContent = `최신 버전을 사용 중입니다 (v${result.currentVersion}).`;
  } else {
    dom.updateStatusLine.textContent = result.error || '업데이트 정보를 확인하지 못했습니다.';
  }
}

async function runUpdateCheck(force: boolean): Promise<void> {
  dom.btnCheckUpdate.disabled = true;
  if (force) {
    dom.updateStatusLine.textContent = 'GitHub Releases에서 최신 버전을 확인 중...';
  }
  try {
    const res = await checkForUpdate({ force });
    renderUpdateStatus(res);
    if (force) {
      showToast(
        res.status === 'update-available' && res.latestVersion
          ? `새 버전 v${res.latestVersion}이 있습니다!`
          : res.status === 'up-to-date'
            ? '최신 버전입니다.'
            : '업데이트 확인에 실패했습니다.',
      );
    }
  } finally {
    dom.btnCheckUpdate.disabled = false;
  }
}

function getActiveTagList(): TagItem[] {
  const booruTags = state.booruResult?.tags ?? [];
  const aiFiltered = state.aiRawTags
    ? selectDisplayTags(state.aiRawTags, state.settings)
    : [];

  if (booruTags.length > 0 && aiFiltered.length > 0) {
    if (state.compareView === 'booru') return booruTags;
    if (state.compareView === 'ai') return aiFiltered;
    const cmp = compareBooruAndAiTags(booruTags, aiFiltered);
    if (state.compareView === 'compare') {
      return [...cmp.both, ...cmp.booruOnly, ...cmp.aiOnly];
    }
    return cmp.union;
  }

  if (booruTags.length > 0) return booruTags;
  return aiFiltered;
}

function renderPresetBar(): void {
  dom.presetBar.replaceChildren();
  for (const preset of EXTRACTION_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = state.settings.extractionPreset === preset.id;
    btn.className = `preset-btn${active ? ' is-active' : ''}`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(active));
    btn.title = preset.description;
    btn.textContent = preset.shortLabel;
    btn.addEventListener('click', () => {
      if (state.settings.extractionPreset === preset.id) return;
      state.settings.extractionPreset = preset.id as ExtractionPresetId;
      state.includedOverrides.clear();
      void saveSettings(state.settings);
      syncPresetControlsUi();
      void ensureActiveTagsClassified();
      renderTagsAndFooter();
      showToast(`프리셋 전환: ${preset.label}`);
    });
    dom.presetBar.appendChild(btn);
  }
}

function syncPresetControlsUi(): void {
  renderPresetBar();
  const isRawAll = state.settings.extractionPreset === 'raw-all';
  const isDesign = state.settings.extractionPreset === 'character-design';
  dom.categoryFilters.classList.toggle('is-hidden', !isRawAll);
  dom.wrapDesignProps.classList.toggle('is-hidden', !isDesign);
  dom.optDesignProps.checked = state.settings.includeDesignProps;
  dom.wrapDesignProps.classList.toggle('is-checked', state.settings.includeDesignProps);
  dom.optLineBreak.checked = state.settings.lineBreakByCategory;
  dom.wrapLineBreak.classList.toggle('is-checked', state.settings.lineBreakByCategory);
  dom.btnSyntaxNai.classList.toggle('is-active', !state.settings.escapeParens);
  dom.btnSyntaxLocal.classList.toggle('is-active', state.settings.escapeParens);
  syncLangUi();
  syncVlmLineBreakUi();
  syncVlmWeightUi();
}

const PACK_FALLBACK_WARN_TEXT =
  '분류 팩(data/tagpack.json.gz)이 없어 기본 폴백 모드로 동작합니다. 릴리스 패키지 또는 sync:tagorg를 확인해 주세요.';

function syncPackFallbackBanner(): void {
  const shouldWarn =
    state.tagPackAvailable === false && state.settings.extractionPreset !== 'raw-all';
  if (shouldWarn) {
    if (dom.banner.classList.contains('is-hidden') || dom.banner.textContent === PACK_FALLBACK_WARN_TEXT) {
      showBanner('warn', PACK_FALLBACK_WARN_TEXT);
    }
  } else if (dom.banner.textContent === PACK_FALLBACK_WARN_TEXT) {
    showBanner(null);
  }
}
function hasUnclassifiedActiveTags(tags: readonly TagItem[]): boolean {
  for (const t of tags) {
    const norm = normalizeTagName(t.name);
    if (norm && !hasClassification(state.classifications, t.category, norm)) {
      return true;
    }
  }
  return false;
}

/** 현재 활성 태그 중 아직 분류되지 않은 태그를 Service Worker(TagPack)에 요청해 캐시한다. */
async function ensureActiveTagsClassified(): Promise<void> {
  const tags = getActiveTagList();
  if (tags.length === 0) return;
  if (state.tagPackAvailable === false) {
    syncPackFallbackBanner();
    return;
  }

  const missing: { name: string; category: TagCategory }[] = [];
  const seen = new Set<string>();
  for (const t of tags) {
    const norm = normalizeTagName(t.name);
    if (!norm) continue;
    const dedupeKey = `${t.category}:${norm}`;
    if (seen.has(dedupeKey) || hasClassification(state.classifications, t.category, norm)) {
      continue;
    }
    seen.add(dedupeKey);
    missing.push({ name: t.name, category: t.category });
  }
  if (missing.length === 0) return;

  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;

  const genAtStart = state.targetGen;
  state.classifyingCount += 1;
  renderTagsAndFooter();
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'CLASSIFY_TAGS',
      tags: missing,
    } satisfies RuntimeMessage)) as ClassifyTagsResponse | undefined;
    if (!res?.ok) return;
    state.tagPackAvailable = res.packLoaded;
    if (res.packLoaded && res.classifications) {
      for (const key of Object.keys(res.classifications)) {
        state.classifications[key] = res.classifications[key];
      }
    }
  } catch {
    // Service Worker 미응답 시 기존 상태 유지
  } finally {
    state.classifyingCount = Math.max(0, state.classifyingCount - 1);
    syncPackFallbackBanner();
    if (genAtStart === state.targetGen || Object.keys(state.classifications).length > 0) {
      renderTagsAndFooter();
    }
  }
}

function renderCategoryFilterBar(): void {
  dom.categoryFilters.replaceChildren();
  for (const cat of CATEGORY_ORDER) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-filter-btn${state.settings.enabledCategories[cat] ? ' is-on' : ''}`;

    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.style.background = CATEGORY_COLORS[cat];

    const label = document.createElement('span');
    label.textContent = CATEGORY_LABELS[cat];

    btn.append(dot, label);
    btn.addEventListener('click', () => {
      state.settings.enabledCategories[cat] = !state.settings.enabledCategories[cat];
      void saveSettings(state.settings);
      renderCategoryFilterBar();
      renderTagsAndFooter();
    });
    dom.categoryFilters.appendChild(btn);
  }
}

function renderTargetCard(): void {
  const hasTarget = Boolean(
    state.booruResult || state.currentImageDataUrl || state.currentImageUrl,
  );
  dom.targetEmpty.classList.toggle('is-hidden', hasTarget);
  dom.targetLoaded.classList.toggle('is-hidden', !hasTarget);

  if (!hasTarget) {
    dom.compareBar.classList.add('is-hidden');
    dom.thresholdCard.classList.add('is-hidden');
    return;
  }

  const thumbSrc =
    state.currentImageDataUrl ??
    state.booruResult?.previewUrl ??
    state.booruResult?.imageUrl ??
    state.currentImageUrl ??
    '';
  if (thumbSrc) {
    dom.targetThumb.src = thumbSrc;
  }

  const isBusy = state.isInferring || Boolean(state.activeModelLoadPromise);
  if (state.booruResult) {
    dom.sourcePill.className = 'pill pill-booru';
    dom.sourcePill.textContent = SITE_LABELS[state.booruResult.site] ?? state.booruResult.site;
    dom.targetCaption.textContent = state.booruResult.postId
      ? `Post #${state.booruResult.postId} · 원본 태그 ${state.booruResult.tags.length}개`
      : state.booruResult.postUrl;
    dom.btnRunAi.textContent = isBusy
      ? 'AI 처리 중...'
      : state.aiRawTags
        ? 'AI 재추론'
        : 'AI 태거로 비교';
  } else {
    dom.sourcePill.className = 'pill pill-ai';
    dom.sourcePill.textContent = 'AI 태거';
    dom.targetCaption.textContent =
      state.currentImageCaption || state.currentImageUrl || '로컬 이미지';
    dom.btnRunAi.textContent = isBusy ? 'AI 처리 중...' : '다시 추론';
  }

  dom.btnRunAi.disabled = isBusy;
  if (state.isEnrichingVlm) {
    dom.btnRunVlm.textContent = 'V5 취소';
    dom.btnRunVlm.classList.add('is-busy');
    dom.btnRunVlm.title = '진행 중인 VLM 보강 요청을 취소합니다';
  } else {
    const activeMeta = VLM_PROVIDER_METAS[state.vlmSettings.activeProvider];
    const configured = isProviderConfigured(
      state.vlmSettings.activeProvider,
      state.vlmSettings,
      state.vlmSecrets,
    );
    dom.btnRunVlm.textContent = state.vlmResult ? 'V5 재보강' : 'V5 보강';
    dom.btnRunVlm.classList.remove('is-busy');
    dom.btnRunVlm.title = configured
      ? `${activeMeta.shortLabel}(${state.vlmSettings.profiles[state.vlmSettings.activeProvider].model})로 빠진 디테일 심층 보강`
      : 'VLM 백엔드를 설정하면 빠진 디테일을 NAI v5 자연어로 보강할 수 있습니다';
  }
  dom.timingMeta.textContent =
    state.aiElapsedMs > 0 && state.aiBackendUsed
      ? `${state.aiBackendUsed.toUpperCase()} · ${state.aiElapsedMs}ms`
      : '';

  const hasBoth = Boolean(state.booruResult && state.aiRawTags);
  dom.compareBar.classList.toggle('is-hidden', !hasBoth);
  dom.thresholdCard.classList.toggle('is-hidden', !state.aiRawTags);

  if (hasBoth && state.booruResult && state.aiRawTags) {
    const aiFiltered = selectDisplayTags(state.aiRawTags, state.settings);
    const cmp = compareBooruAndAiTags(state.booruResult.tags, aiFiltered);
    dom.countBooru.textContent = String(state.booruResult.tags.length);
    dom.countAi.textContent = String(aiFiltered.length);
    dom.countCompare.textContent = `${cmp.both.length}/${cmp.booruOnly.length}/${cmp.aiOnly.length}`;
    dom.countUnion.textContent = String(cmp.union.length);
    for (const btn of dom.compareButtons) {
      btn.classList.toggle('is-active', btn.dataset.view === state.compareView);
    }
  }
}

function createTagChipElement(
  tag: TagItem,
  opts: {
    isCompareMode: boolean;
    isBlacklisted: boolean;
    isDisabled: boolean;
    isExcludedByPreset: boolean;
    isOverrideInclude: boolean;
    chipRgb?: string;
  },
): HTMLDivElement {
  const norm = normalizeTagName(tag.name);
  const chip = document.createElement('div');
  const classes = ['tag-chip'];
  if (opts.isDisabled) classes.push('is-disabled');
  if (opts.isExcludedByPreset) classes.push('is-excluded');
  if (opts.isOverrideInclude) classes.push('is-override');
  chip.className = classes.join(' ');
  chip.dataset.cat = tag.category;
  chip.style.setProperty('--chip-rgb', opts.chipRgb ?? CATEGORY_RGB[tag.category]);

  chip.title = opts.isBlacklisted
    ? '블랙리스트로 제외됨 (모델·설정 탭에서 해제 가능)'
    : opts.isExcludedByPreset
      ? '클릭: 이번 복사 프롬프트에 예외 포함'
      : opts.isOverrideInclude
        ? '예외 포함됨 · 클릭하면 다시 프리셋 제외 목록으로 되돌림'
        : '클릭: 복사 포함/제외 토글';

  const formattedEn = formatSingleTag(tag.name, state.settings);
  const koText = resolveCachedTagKo(tag.name, tag.category);
  const langMode = state.settings.displayLangMode;

  if (koText && koText.toLowerCase() !== formattedEn.toLowerCase()) {
    chip.dataset.hoverHint =
      langMode === 'ko' ? `${koText} ↔ ${formattedEn}` : `${formattedEn} ↔ ${koText}`;
  } else {
    chip.dataset.hoverHint = formattedEn;
  }

  const nameSpan = document.createElement('span');
  if (langMode === 'ko' && koText) {
    nameSpan.textContent = koText;
  } else {
    nameSpan.textContent = formattedEn;
  }
  chip.appendChild(nameSpan);

  if (langMode === 'bi' && koText && koText.toLowerCase() !== formattedEn.toLowerCase()) {
    const koSpan = document.createElement('span');
    koSpan.className = 'tag-ko-sub';
    koSpan.textContent = koText;
    chip.appendChild(koSpan);
  }

  if (opts.isCompareMode && tag.source) {
    const origin = document.createElement('span');
    origin.className = `origin-tag origin-${tag.source}`;
    origin.textContent =
      tag.source === 'both' ? '일치' : tag.source === 'booru' ? '원본' : 'AI';
    chip.appendChild(origin);
  }

  if (tag.confidence !== undefined) {
    const score = document.createElement('span');
    score.className = 'tag-score';
    score.textContent = `${Math.round(tag.confidence * 100)}%`;
    chip.appendChild(score);
  }

  const banBtn = document.createElement('button');
  banBtn.type = 'button';
  banBtn.className = 'tag-ban-btn';
  banBtn.textContent = '×';
  banBtn.title = '블랙리스트에 추가';
  banBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!state.settings.blacklist.includes(norm)) {
      state.settings.blacklist = [...state.settings.blacklist, norm];
      state.includedOverrides.delete(norm);
      syncBlacklistUi();
      void saveSettings(state.settings);
      renderTagsAndFooter();
      showToast(`블랙리스트 추가: ${norm}`);
    }
  });
  chip.appendChild(banBtn);

  chip.addEventListener('click', () => {
    if (opts.isBlacklisted) {
      showToast('블랙리스트에 등록된 태그입니다.');
      return;
    }
    if (opts.isExcludedByPreset) {
      state.disabledTags.delete(norm);
      state.includedOverrides.add(norm);
      renderTagsAndFooter();
      return;
    }
    if (opts.isOverrideInclude) {
      state.includedOverrides.delete(norm);
      renderTagsAndFooter();
      return;
    }
    if (state.disabledTags.has(norm)) {
      state.disabledTags.delete(norm);
    } else {
      state.disabledTags.add(norm);
    }
    renderTagsAndFooter();
  });

  return chip;
}

function getEnabledWeightedVlmEntries(): WeightedVlmEntry[] {
  if (!state.vlmResult) return [];
  return state.vlmResult.items
    .filter((item) => !state.disabledVlmIds.has(item.id))
    .map((item) => ({
      text: item.text,
      weight: state.vlmItemWeights.has(item.id) ? state.vlmItemWeights.get(item.id)! : null,
    }));
}

function countVlmWeightOverrides(): number {
  if (!state.vlmResult) return 0;
  const globalW = normalizeVlmWeight(state.vlmSettings.weight);
  let count = 0;
  for (const item of state.vlmResult.items) {
    const raw = state.vlmItemWeights.get(item.id);
    if (raw !== undefined && normalizeVlmWeight(raw) !== globalW) {
      count += 1;
    }
  }
  return count;
}

function setVlmItemWeight(itemId: string, nextRaw: number | null): void {
  const globalW = normalizeVlmWeight(state.vlmSettings.weight);
  if (nextRaw === null) {
    state.vlmItemWeights.delete(itemId);
    return;
  }
  const normalized = normalizeVlmWeight(nextRaw);
  if (normalized === globalW) {
    state.vlmItemWeights.delete(itemId);
  } else {
    state.vlmItemWeights.set(itemId, normalized);
  }
}

function getEffectiveVlmStyle(): VlmStyle {
  return state.vlmResult?.style ?? state.vlmSettings.style;
}

/** 현재 언어 모드가 한·영 또는 한글일 때 미번역 단부루 태그·V5 문장을 비차단으로 온디맨드 번역한다. */
async function ensureMissingTranslations(): Promise<void> {
  if (state.settings.displayLangMode === 'en') return;

  const genAtStart = state.targetGen;
  const seq = ++state.translateSeq;
  let updated = false;

  // 1) V5 문장 중 ko가 없는 항목 온디맨드 번역
  const vlmItems = state.vlmResult?.items ?? [];
  const missingVlm = vlmItems.filter(
    (it) => !it.ko && !state.vlmTranslatingIds.has(it.id),
  );
  if (missingVlm.length > 0) {
    for (const it of missingVlm) state.vlmTranslatingIds.add(it.id);
    renderVlmDetailsCard();
    try {
      const translatedMap = await translateVlmSentencesOnline(missingVlm.map((it) => it.text));
      if (genAtStart !== state.targetGen) return;
      for (const it of missingVlm) {
        const ko = translatedMap.get(it.text.trim());
        if (ko) {
          it.ko = ko;
          updated = true;
        }
      }
    } finally {
      for (const it of missingVlm) state.vlmTranslatingIds.delete(it.id);
    }
  }

  // 2) 오프라인 사전에 없는 일반/메타 태그 선택적 온라인 번역 (설정 ON 시)
  if (state.settings.enableOnlineTagTranslate) {
    const activeTags = getActiveTagList();
    if (activeTags.length > 0) {
      const newly = await translateMissingTagsOnline(activeTags);
      if (genAtStart !== state.targetGen) return;
      if (Object.keys(newly).length > 0) {
        updated = true;
      }
    }
  }

  if (genAtStart === state.targetGen && (updated || seq === state.translateSeq)) {
    renderTagsAndFooter();
  }
}

/** 복사 프롬프트 미리보기·카운트만 빠르게 갱신 (개별 가중치 슬라이더 드래그 중 포인터 유지용) */
function updateCopyPreviewOnly(): void {
  const activeTags = getActiveTagList();
  const packAvailable =
    state.tagPackAvailable === true ||
    (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
  const copyGroups = buildCopyGroups(activeTags, state.settings, state.disabledTags, {
    classifications: packAvailable ? state.classifications : undefined,
    packAvailable,
    includedNames: state.includedOverrides,
  });
  const enabledVlmEntries = getEnabledWeightedVlmEntries();
  renderCopyPreview(copyGroups, enabledVlmEntries, getEffectiveVlmStyle(), '복사할 태그가 없습니다.');
}

function renderVlmDetailsCard(): void {
  const result = state.vlmResult;
  if (!result || result.items.length === 0) {
    dom.vlmDetailsCard.classList.add('is-hidden');
    dom.vlmChipList.replaceChildren();
    syncVlmLineBreakUi();
    return;
  }

  dom.vlmDetailsCard.classList.remove('is-hidden');
  syncVlmLineBreakUi();
  const meta = VLM_PROVIDER_METAS[result.provider];
  const enabledCount = result.items.filter((it) => !state.disabledVlmIds.has(it.id)).length;
  const overrideCount = countVlmWeightOverrides();
  const timingLabel = result.fromCache
    ? '캐시'
    : result.elapsedMs >= 1000
      ? `${(result.elapsedMs / 1000).toFixed(1)}s`
      : `${result.elapsedMs}ms`;
  const parts = [
    `${meta.shortLabel} · ${timingLabel}`,
    `${enabledCount}/${result.items.length}개`,
  ];
  if (overrideCount > 0) parts.push(`개별 ${overrideCount}`);
  if (result.fallbackParsed) parts.push('폴백 파싱');
  dom.vlmDetailsMeta.textContent = parts.join(' · ');

  dom.btnVlmResetOverrides.classList.toggle('is-hidden', overrideCount === 0);
  dom.btnVlmToggleAll.textContent = enabledCount > 0 ? '전체 끄기' : '전체 켜기';
  dom.btnVlmCopyOnly.disabled = enabledCount === 0;
  dom.btnVlmRegenerate.disabled = state.isEnrichingVlm;

  if (result.extractionPreset !== state.settings.extractionPreset) {
    dom.vlmStaleHint.textContent = `현재 프리셋('${getPresetLabel(state.settings.extractionPreset)}')과 다릅니다. '다시 생성'으로 현재 프리셋에 맞게 갱신할 수 있습니다.`;
    dom.vlmStaleHint.classList.remove('is-hidden');
  } else {
    dom.vlmStaleHint.classList.add('is-hidden');
    dom.vlmStaleHint.textContent = '';
  }

  const globalW = normalizeVlmWeight(state.vlmSettings.weight);
  const langMode = state.settings.displayLangMode;

  dom.vlmChipList.replaceChildren();
  for (const item of result.items) {
    const disabled = state.disabledVlmIds.has(item.id);
    const resolved = resolveEffectiveVlmWeight(state.vlmItemWeights.get(item.id), globalW);
    const isBoost = resolved.isOverride && resolved.weight > globalW;
    const isOpen = state.openVlmDrawerId === item.id;
    const enFormatted = formatVlmDetailText(item.text, state.settings, result.style);
    const koText = item.ko?.trim() || '';
    const isTranslating = state.vlmTranslatingIds.has(item.id);

    const row = document.createElement('div');
    const rowClasses = ['vlm-row'];
    if (disabled) rowClasses.push('is-disabled');
    else if (isBoost) rowClasses.push('is-boost');
    else if (resolved.isOverride) rowClasses.push('is-override');
    row.className = rowClasses.join(' ');
    row.style.setProperty('--chip-rgb', VLM_DETAIL_CATEGORY_RGB[item.category]);

    const mainLine = document.createElement('div');
    mainLine.className = 'vlm-row-main';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'vlm-chip-toggle';
    toggleBtn.title = disabled
      ? '클릭: 복사 프롬프트에 다시 포함'
      : '클릭: 복사 프롬프트에서 제외';
    if (koText) {
      toggleBtn.dataset.hoverHint =
        langMode === 'ko' ? `EN: ${enFormatted}` : `한글: ${koText}`;
    } else {
      toggleBtn.dataset.hoverHint = enFormatted;
    }

    const cat = document.createElement('span');
    cat.className = 'vlm-chip-cat';
    cat.textContent = VLM_DETAIL_CATEGORY_LABELS[item.category];

    const textWrap = document.createElement('span');
    textWrap.className = 'vlm-chip-text-wrap';

    const mainTxt = document.createElement('span');
    mainTxt.className = 'vlm-chip-text-main';
    if (langMode === 'ko') {
      mainTxt.textContent = koText || (isTranslating ? `${enFormatted} (번역 중…)` : enFormatted);
    } else {
      mainTxt.textContent = enFormatted;
    }
    textWrap.appendChild(mainTxt);

    if (langMode === 'bi') {
      const subKo = document.createElement('span');
      subKo.className = 'vlm-chip-text-ko';
      if (koText) {
        subKo.textContent = koText;
        textWrap.appendChild(subKo);
      } else if (isTranslating) {
        subKo.textContent = '한글 번역 중…';
        textWrap.appendChild(subKo);
      }
    }

    toggleBtn.append(cat, textWrap);
    toggleBtn.addEventListener('click', () => {
      if (state.disabledVlmIds.has(item.id)) {
        state.disabledVlmIds.delete(item.id);
      } else {
        state.disabledVlmIds.add(item.id);
      }
      renderTagsAndFooter();
    });

    // 우측 개별 가중치 알약 버튼 (클릭 시 인라인 드로어 열기/닫기)
    const weightPill = document.createElement('button');
    weightPill.type = 'button';
    const pillClasses = ['vlm-weight-pill'];
    if (isBoost) pillClasses.push('is-boost');
    else if (resolved.isOverride) pillClasses.push('is-override');
    weightPill.className = pillClasses.join(' ');
    weightPill.title = '클릭: 이 문장의 개별 가중치 조절 드로어 열기/닫기';
    weightPill.setAttribute('aria-expanded', String(isOpen));

    const pillValSpan = document.createElement('span');
    pillValSpan.textContent = `${resolved.isOverride ? '★' : ''}${formatVlmWeightValue(resolved.weight)}`;
    const pillArrow = document.createElement('span');
    pillArrow.className = 'vlm-weight-pill-arrow';
    pillArrow.textContent = isOpen ? '▴' : '▾';
    weightPill.append(pillValSpan, pillArrow);

    weightPill.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.openVlmDrawerId = state.openVlmDrawerId === item.id ? null : item.id;
      renderVlmDetailsCard();
    });

    mainLine.append(toggleBtn, weightPill);
    row.appendChild(mainLine);

    if (isOpen) {
      const drawer = document.createElement('div');
      drawer.className = 'vlm-weight-drawer';

      const sliderRow = document.createElement('div');
      sliderRow.className = 'vlm-drawer-slider-row';

      const dLabel = document.createElement('span');
      dLabel.className = 'vlm-drawer-label';
      dLabel.textContent = '개별 가중치';

      const dSlider = document.createElement('input');
      dSlider.type = 'range';
      dSlider.min = String(VLM_WEIGHT_MIN);
      dSlider.max = String(VLM_WEIGHT_MAX);
      dSlider.step = String(VLM_WEIGHT_STEP);
      dSlider.value = formatVlmWeightValue(resolved.weight);
      dSlider.setAttribute('aria-label', '개별 문장 가중치');

      const dVal = document.createElement('span');
      dVal.className = `vlm-weight-val${resolved.isOverride ? ' is-weighted' : ''}`;
      dVal.textContent = formatVlmWeightValue(resolved.weight);

      dSlider.addEventListener('input', () => {
        const nextVal = normalizeVlmWeight(Number.parseFloat(dSlider.value));
        setVlmItemWeight(item.id, nextVal);
        const now = resolveEffectiveVlmWeight(state.vlmItemWeights.get(item.id), globalW);
        const formatted = formatVlmWeightValue(now.weight);
        dVal.textContent = formatted;
        dVal.classList.toggle('is-weighted', now.isOverride);
        pillValSpan.textContent = `${now.isOverride ? '★' : ''}${formatted}`;
        const boostNow = now.isOverride && now.weight > globalW;
        weightPill.classList.toggle('is-boost', boostNow);
        weightPill.classList.toggle('is-override', now.isOverride && !boostNow);
        row.classList.toggle('is-boost', !disabled && boostNow);
        row.classList.toggle('is-override', !disabled && now.isOverride && !boostNow);
        updateCopyPreviewOnly();
      });
      dSlider.addEventListener('change', () => {
        renderTagsAndFooter();
      });

      sliderRow.append(dLabel, dSlider, dVal);

      const presetsRow = document.createElement('div');
      presetsRow.className = 'vlm-drawer-presets-row';

      const presetsWrap = document.createElement('div');
      presetsWrap.className = 'vlm-drawer-presets';
      for (const presetW of VLM_WEIGHT_PRESETS) {
        const pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = `vlm-preset-chip${resolved.weight === presetW ? ' is-active' : ''}`;
        pBtn.textContent = formatVlmWeightValue(presetW);
        pBtn.addEventListener('click', () => {
          setVlmItemWeight(item.id, presetW);
          renderTagsAndFooter();
        });
        presetsWrap.appendChild(pBtn);
      }

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'vlm-reset-btn';
      resetBtn.textContent = `전체값(${formatVlmWeightValue(globalW)}) 따름`;
      resetBtn.disabled = !resolved.isOverride;
      resetBtn.addEventListener('click', () => {
        setVlmItemWeight(item.id, null);
        renderTagsAndFooter();
      });

      presetsRow.append(presetsWrap, resetBtn);
      drawer.append(sliderRow, presetsRow);
      row.appendChild(drawer);
    }

    dom.vlmChipList.appendChild(row);
  }
}

function renderCopyPreview(
  groups: readonly CopyOutputGroup[],
  vlmEntries: readonly WeightedVlmEntry[],
  vlmStyle: VlmStyle,
  placeholderText: string,
): void {
  dom.copyPreview.replaceChildren();
  const effectiveLineBreak: VlmLineBreakMode = state.settings.lineBreakByCategory
    ? state.settings.vlmLineBreakMode
    : 'block';
  const vlmWeight = normalizeVlmWeight(state.vlmSettings.weight);
  const vlmSegments = buildVlmOutputSegments(
    vlmEntries,
    state.settings,
    vlmStyle,
    vlmWeight,
    effectiveLineBreak,
  );
  const hasVlm = vlmSegments.length > 0;

  if (groups.length === 0 && !hasVlm) {
    const empty = document.createElement('span');
    empty.className = 'copy-preview-placeholder';
    empty.textContent = placeholderText;
    dom.copyPreview.appendChild(empty);
    return;
  }

  const isComma = state.settings.separator === 'comma';
  const isPhrases = vlmStyle === 'phrases';
  const tagJoiner = isComma ? ', ' : ' ';
  const trailing = isComma && state.settings.trailingComma ? ',' : '';

  const makeVlmSegSpan = (
    seg: ReturnType<typeof buildVlmOutputSegments>[number],
    suffix: string,
  ): HTMLSpanElement => {
    const span = document.createElement('span');
    span.className = seg.isOverride ? 'preview-seg preview-seg-override' : 'preview-seg';
    span.style.setProperty('--grp-rgb', VLM_PREVIEW_RGB);
    span.title = seg.isOverride
      ? `V5 개별 가중치 ${formatVlmWeightValue(seg.weight)} (${seg.count}개)`
      : seg.weight !== VLM_WEIGHT_DEFAULT
        ? `V5 자연어 보강 (${seg.count}개 · 가중치 ${formatVlmWeightValue(seg.weight)})`
        : `V5 자연어 보강 (${seg.count}개)`;
    span.textContent = `${seg.text}${suffix}`;
    return span;
  };

  if (state.settings.lineBreakByCategory) {
    groups.forEach((group, idx) => {
      const isLastOverall = idx === groups.length - 1 && !hasVlm;
      const suffix = !isLastOverall ? (isComma ? ',' : '') : trailing;
      const row = document.createElement('div');
      row.className = 'preview-row';

      const seg = document.createElement('span');
      seg.className = 'preview-seg';
      seg.style.setProperty('--grp-rgb', group.rgb);
      seg.title = `${group.label} (${group.formattedTags.length}개)`;
      seg.textContent = `${group.formattedTags.join(tagJoiner)}${suffix}`;

      row.appendChild(seg);
      dom.copyPreview.appendChild(row);
    });

    if (hasVlm) {
      if (effectiveLineBreak === 'block') {
        const row = document.createElement('div');
        row.className = 'preview-row';
        const segJoiner = isPhrases && isComma ? ', ' : ' ';
        vlmSegments.forEach((seg, idx) => {
          const isLast = idx === vlmSegments.length - 1;
          const suffix = isLast ? (isPhrases ? trailing : '') : '';
          row.appendChild(makeVlmSegSpan(seg, suffix));
          if (!isLast) {
            const sep = document.createElement('span');
            sep.className = 'preview-sep';
            sep.textContent = segJoiner;
            row.appendChild(sep);
          }
        });
        dom.copyPreview.appendChild(row);
      } else {
        vlmSegments.forEach((seg, idx) => {
          const isLast = idx === vlmSegments.length - 1;
          const suffix = isPhrases && isComma ? (isLast ? trailing : ',') : '';
          const row = document.createElement('div');
          row.className = 'preview-row';
          row.appendChild(makeVlmSegSpan(seg, suffix));
          dom.copyPreview.appendChild(row);
        });
      }
    }
    return;
  }

  const wrap = document.createElement('div');
  wrap.className = 'preview-inline-wrap';
  groups.forEach((group, idx) => {
    const isLastOverall = idx === groups.length - 1 && !hasVlm;
    const seg = document.createElement('span');
    seg.className = 'preview-seg';
    seg.style.setProperty('--grp-rgb', group.rgb);
    seg.title = `${group.label} (${group.formattedTags.length}개)`;
    seg.textContent =
      isLastOverall && trailing
        ? `${group.formattedTags.join(tagJoiner)}${trailing}`
        : group.formattedTags.join(tagJoiner);
    wrap.appendChild(seg);

    if (!isLastOverall) {
      const sep = document.createElement('span');
      sep.className = 'preview-sep';
      sep.textContent = tagJoiner;
      wrap.appendChild(sep);
    }
  });

  if (hasVlm) {
    const segJoiner = isPhrases && isComma ? ', ' : ' ';
    vlmSegments.forEach((seg, idx) => {
      const isLast = idx === vlmSegments.length - 1;
      const suffix = isLast ? (isPhrases ? trailing : '') : '';
      wrap.appendChild(makeVlmSegSpan(seg, suffix));
      if (!isLast) {
        const sep = document.createElement('span');
        sep.className = 'preview-sep';
        sep.textContent = segJoiner;
        wrap.appendChild(sep);
      }
    });
  }

  dom.copyPreview.appendChild(wrap);
}

function renderTagsAndFooter(): void {
  syncPackFallbackBanner();
  const activeTags = getActiveTagList();
  const blacklistSet = buildBlacklistSet(state.settings.blacklist);
  const isSemanticPreset = state.settings.extractionPreset !== 'raw-all';
  const packAvailable =
    state.tagPackAvailable === true ||
    (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
  const waitingForClassification =
    isSemanticPreset &&
    state.tagPackAvailable !== false &&
    state.classifyingCount > 0 &&
    hasUnclassifiedActiveTags(activeTags);
  const useSemanticView = isSemanticPreset && packAvailable;

  dom.tagGroups.replaceChildren();
  if (activeTags.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-tags-hint';
    empty.textContent = state.isInferring
      ? '브라우저에서 이미지를 분석 중입니다...'
      : '추출된 태그가 없습니다. Booru 포스트를 열거나 이미지를 선택해 주세요.';
    dom.tagGroups.appendChild(empty);
  } else if (useSemanticView) {
    const isCompareMode =
      Boolean(state.booruResult && state.aiRawTags) && state.compareView === 'compare';

    const includedBySection = new Map<SemanticLayoutSectionId, TagItem[]>();
    for (const sec of SEMANTIC_LAYOUT_SECTION_ORDER) includedBySection.set(sec, []);
    const excludedTags: TagItem[] = [];

    for (const tag of activeTags) {
      const norm = normalizeTagName(tag.name);
      const semantic =
        resolveSemanticForPreset(tag, state.classifications, norm, true) ??
        fallbackClassifyTag(tag.category);
      const passesPreset = matchesExtractionPreset(tag, semantic, state.settings);
      const isOverrideInclude = state.includedOverrides.has(norm);

      if (passesPreset || isOverrideInclude) {
        const sec = resolveSemanticLayoutSection(semantic.primary);
        includedBySection.get(sec)?.push(tag);
      } else {
        excludedTags.push(tag);
      }
    }

    let renderedIncludedCount = 0;
    for (const sectionId of SEMANTIC_LAYOUT_SECTION_ORDER) {
      const rawList = includedBySection.get(sectionId) ?? [];
      if (rawList.length === 0) continue;
      const list = sortTagsBySemanticOrder(rawList, state.classifications, normalizeTagName);
      renderedIncludedCount += list.length;

      const section = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'tag-group-title';

      const dot = document.createElement('span');
      dot.className = 'cat-dot';
      dot.style.background = SEMANTIC_LAYOUT_SECTION_COLORS[sectionId];
      const titleText = document.createElement('span');
      titleText.textContent = `${SEMANTIC_LAYOUT_SECTION_LABELS[sectionId]} (${list.length})`;
      heading.append(dot, titleText);

      const chipList = document.createElement('div');
      chipList.className = 'tag-chip-list';

      for (const tag of list) {
        const norm = normalizeTagName(tag.name);
        const semantic =
          lookupClassification(state.classifications, tag.category, norm) ??
          fallbackClassifyTag(tag.category);
        const isBlacklisted = blacklistSet.has(norm);
        const isOverrideInclude =
          state.includedOverrides.has(norm) &&
          !matchesExtractionPreset(tag, semantic, state.settings);
        const isDisabled = state.disabledTags.has(norm) || isBlacklisted;

        chipList.appendChild(
          createTagChipElement(tag, {
            isCompareMode,
            isBlacklisted,
            isDisabled,
            isExcludedByPreset: false,
            isOverrideInclude,
            chipRgb: SEMANTIC_LAYOUT_SECTION_RGB[sectionId],
          }),
        );
      }

      section.append(heading, chipList);
      dom.tagGroups.appendChild(section);
    }

    if (renderedIncludedCount === 0) {
      const emptyPreset = document.createElement('div');
      emptyPreset.className = 'empty-tags-hint';
      emptyPreset.textContent = `'${getPresetLabel(state.settings.extractionPreset)}' 프리셋에 해당하는 태그가 없습니다. 아래 제외 목록에서 필요한 태그를 클릭해 추가할 수 있습니다.`;
      dom.tagGroups.appendChild(emptyPreset);
    }

    if (excludedTags.length > 0) {
      const sortedExcluded = sortTagsBySemanticOrder(
        excludedTags,
        state.classifications,
        normalizeTagName,
      );
      const details = document.createElement('details');
      details.className = 'excluded-details';
      details.open = state.excludedSectionOpen;
      details.addEventListener('toggle', () => {
        state.excludedSectionOpen = details.open;
      });

      const summary = document.createElement('summary');
      summary.className = 'excluded-summary';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = `프리셋으로 제외됨 (${sortedExcluded.length})`;
      const hintSpan = document.createElement('span');
      hintSpan.className = 'excluded-hint';
      hintSpan.textContent = '클릭해 예외 포함';
      summary.append(labelSpan, hintSpan);

      const chipList = document.createElement('div');
      chipList.className = 'tag-chip-list';
      for (const tag of sortedExcluded) {
        const norm = normalizeTagName(tag.name);
        const semantic =
          lookupClassification(state.classifications, tag.category, norm) ??
          fallbackClassifyTag(tag.category);
        const sec = resolveSemanticLayoutSection(semantic.primary);
        const isBlacklisted = blacklistSet.has(norm);
        chipList.appendChild(
          createTagChipElement(tag, {
            isCompareMode,
            isBlacklisted,
            isDisabled: isBlacklisted,
            isExcludedByPreset: true,
            isOverrideInclude: false,
            chipRgb: SEMANTIC_LAYOUT_SECTION_RGB[sec],
          }),
        );
      }

      details.append(summary, chipList);
      dom.tagGroups.appendChild(details);
    }
  } else {
    const byCat = new Map<TagCategory, TagItem[]>();
    for (const cat of CATEGORY_ORDER) byCat.set(cat, []);
    for (const t of activeTags) {
      byCat.get(t.category)?.push(t);
    }

    const isCompareMode =
      Boolean(state.booruResult && state.aiRawTags) && state.compareView === 'compare';

    for (const cat of CATEGORY_ORDER) {
      const list = byCat.get(cat) ?? [];
      if (list.length === 0) continue;

      const section = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'tag-group-title';

      const dot = document.createElement('span');
      dot.className = 'cat-dot';
      dot.style.background = CATEGORY_COLORS[cat];
      const titleText = document.createElement('span');
      titleText.textContent = `${CATEGORY_LABELS[cat]} (${list.length})`;
      heading.append(dot, titleText);

      const chipList = document.createElement('div');
      chipList.className = 'tag-chip-list';

      for (const tag of list) {
        const norm = normalizeTagName(tag.name);
        const isBlacklisted = blacklistSet.has(norm);
        const isCatOff =
          state.settings.extractionPreset === 'raw-all'
            ? !state.settings.enabledCategories[tag.category]
            : tag.category !== 'general';
        const isDisabled = state.disabledTags.has(norm) || isBlacklisted || isCatOff;

        chipList.appendChild(
          createTagChipElement(tag, {
            isCompareMode,
            isBlacklisted,
            isDisabled,
            isExcludedByPreset: false,
            isOverrideInclude: false,
            chipRgb: CATEGORY_RGB[tag.category],
          }),
        );
      }

      section.append(heading, chipList);
      dom.tagGroups.appendChild(section);
    }
  }

  renderVlmDetailsCard();

  if (waitingForClassification) {
    dom.copyCount.textContent = '분류 중…';
    renderCopyPreview([], [], getEffectiveVlmStyle(), 'TagOrganizer 분류 팩으로 태그를 분류하는 중입니다...');
    dom.copyBoxCard.classList.remove('has-tags');
    dom.btnCopy.disabled = true;
    dom.btnSendRemix.disabled = true;
    return;
  }

  const filterOpts = {
    classifications: packAvailable ? state.classifications : undefined,
    packAvailable,
    includedNames: state.includedOverrides,
  };
  const copyGroups = buildCopyGroups(activeTags, state.settings, state.disabledTags, filterOpts);
  const totalSelected = copyGroups.reduce((sum, g) => sum + g.tags.length, 0);
  const enabledVlmEntries = getEnabledWeightedVlmEntries();
  const vlmStyle = getEffectiveVlmStyle();

  dom.tagSectionCount.textContent =
    activeTags.length > 0 ? `(${totalSelected}/${activeTags.length})` : '';
  syncFoldUi();
  syncLangUi();
  syncVlmLineBreakUi();
  syncHoverCompareVisibility();

  if (totalSelected > 0 && enabledVlmEntries.length > 0) {
    dom.copyCount.textContent = `${totalSelected}개 + V5 ${enabledVlmEntries.length}개`;
  } else if (enabledVlmEntries.length > 0) {
    dom.copyCount.textContent = `V5 ${enabledVlmEntries.length}개 선택`;
  } else {
    dom.copyCount.textContent = `${totalSelected}개 선택`;
  }

  renderCopyPreview(copyGroups, enabledVlmEntries, vlmStyle, '복사할 태그가 없습니다.');
  const hasAnything = totalSelected > 0 || enabledVlmEntries.length > 0;
  dom.copyBoxCard.classList.toggle('has-tags', hasAnything);
  dom.btnCopy.disabled = !hasAnything;
  dom.btnSendRemix.disabled = !hasAnything;
}

function applyPreviewHeight(heightPx: number): void {
  const clamped = clampPreviewHeight(heightPx);
  dom.copyPreview.style.height = `${clamped}px`;
}

function formatPromptFontPx(px: number): string {
  return Number.isInteger(px) ? `${px}px` : `${px.toFixed(1)}px`;
}

function describeUiFontScale(scalePct: number): string {
  if (scalePct < 95) return `작게 (${scalePct}%)`;
  if (scalePct === UI_FONT_SCALE_DEFAULT) return `표준 (${scalePct}%)`;
  if (scalePct <= 110) return `크게 (${scalePct}%)`;
  return `아주 크게 (${scalePct}%)`;
}

function applyTypographySettings(): void {
  const scalePct = clampUiFontScale(state.settings.uiFontScale);
  const customPromptSize = clampPromptFontSize(state.settings.promptFontSize);
  const effectivePromptSize = resolvePromptFontSize(scalePct, customPromptSize);
  const isLinked = customPromptSize === null;

  document.documentElement.style.setProperty('--ui-font-scale', (scalePct / 100).toFixed(2));
  document.documentElement.style.setProperty('--prompt-size', `${effectivePromptSize}px`);

  dom.uiFontScaleMeta.textContent = describeUiFontScale(scalePct);
  dom.btnUiFontReset.textContent = `${scalePct}%`;
  dom.btnUiFontReset.classList.toggle('is-custom', scalePct !== UI_FONT_SCALE_DEFAULT);
  dom.btnUiFontDec.disabled = scalePct <= UI_FONT_SCALE_MIN;
  dom.btnUiFontInc.disabled = scalePct >= UI_FONT_SCALE_MAX;

  dom.promptFontSizeMeta.textContent = isLinked
    ? 'Pretendard 400 · 줄간격 1.42 · UI 연동'
    : 'Pretendard 400 · 줄간격 1.42 · 개별 설정';
  const sizeLabel = formatPromptFontPx(effectivePromptSize);
  dom.btnPromptFontReset.textContent = isLinked ? `${sizeLabel} (연동)` : `${sizeLabel} · 연동 복원`;
  dom.btnPromptFontReset.classList.toggle('is-custom', !isLinked);
  dom.btnPromptFontDec.disabled = effectivePromptSize <= PROMPT_FONT_SIZE_MIN;
  dom.btnPromptFontInc.disabled = effectivePromptSize >= PROMPT_FONT_SIZE_MAX;
}

function syncSettingsControls(): void {
  dom.sliderGeneral.value = String(state.settings.generalThreshold);
  dom.valGeneral.textContent = state.settings.generalThreshold.toFixed(2);
  dom.sliderCharacter.value = String(state.settings.characterThreshold);
  dom.valCharacter.textContent = state.settings.characterThreshold.toFixed(2);
  const isComma = state.settings.separator === 'comma';
  dom.optComma.checked = isComma;
  dom.optTrailingComma.checked = state.settings.trailingComma;
  dom.optTrailingComma.disabled = !isComma;
  dom.wrapTrailingComma.classList.toggle('is-disabled', !isComma);
  dom.optUnderscore.checked = state.settings.replaceUnderscores;
  dom.optOnlineTagTranslate.checked = state.settings.enableOnlineTagTranslate;
  dom.optPageQuickCopy.checked = state.settings.showPageQuickCopy;
  dom.optGelbooruSearchBar.checked = state.settings.showGelbooruSearchBar;
  dom.selectContextMenuMode.value = state.settings.imageContextMenuMode;
  applyPreviewHeight(state.settings.previewHeight);
  applyTypographySettings();
  dom.selectBackend.value = state.settings.preferredBackend;
  dom.selectCustomPreprocess.value = state.settings.customPreprocess;
  syncBlacklistUi();
  renderCategoryFilterBar();
  syncPresetControlsUi();
  syncFoldUi();
}

function syncBlacklistUi(): void {
  dom.textareaBlacklist.value = state.settings.blacklist.join(', ');
  dom.blacklistCount.textContent = `${state.settings.blacklist.length}개 등록됨`;
}

function openVlmSettingsSection(): void {
  openModelSettingsSection('vlm-settings');
}

function updateVlmHttpWarning(): void {
  const showWarn = isInsecureRemoteHttpUrl(dom.inputVlmBaseUrl.value);
  dom.vlmHttpWarn.classList.toggle('is-hidden', !showWarn);
}

function updateVlmStatusPillsAndHints(): void {
  const activeId = state.vlmSettings.activeProvider;
  const activeMeta = VLM_PROVIDER_METAS[activeId];
  const configured = isProviderConfigured(activeId, state.vlmSettings, state.vlmSecrets);

  if (configured) {
    dom.vlmConfigPill.className = 'pill pill-vlm';
    dom.vlmConfigPill.textContent = `${activeMeta.shortLabel} 준비됨`;
    dom.subtabDotVlm.classList.remove('is-hidden');
  } else {
    dom.vlmConfigPill.className = 'pill pill-muted';
    dom.vlmConfigPill.textContent = '미설정';
    dom.subtabDotVlm.classList.add('is-hidden');
  }

  const localFallback = findConfiguredLocalFallbackProvider(
    activeId,
    state.vlmSettings,
    state.vlmSecrets,
  );
  const activeUrl = state.vlmSettings.profiles[activeId]?.baseUrl ?? '';
  if (isLoopbackUrl(activeUrl)) {
    dom.vlmFallbackHint.textContent =
      '로컬(루프백) VLM은 API 키와 클라우드 안전 필터 없이 내 PC에서 바로 실행됩니다.';
  } else if (localFallback) {
    const fbMeta = VLM_PROVIDER_METAS[localFallback];
    const fbModel = state.vlmSettings.profiles[localFallback].model;
    dom.vlmFallbackHint.textContent = `안전 필터 거절 시 원클릭 폴백 가능: ${fbMeta.shortLabel} (${fbModel})`;
  } else {
    dom.vlmFallbackHint.textContent =
      '팁: 로컬 Ollama 또는 LM Studio(localhost) 모델도 함께 설정해 두면 클라우드 거절 시 1클릭으로 재시도할 수 있습니다.';
  }
}

function renderVlmProviderOptions(): void {
  dom.selectVlmProvider.replaceChildren();
  for (const id of VLM_PROVIDER_ORDER) {
    const meta = VLM_PROVIDER_METAS[id];
    const configured = isProviderConfigured(id, state.vlmSettings, state.vlmSecrets);
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = configured ? `${meta.label} [설정됨]` : meta.label;
    dom.selectVlmProvider.appendChild(opt);
  }
  dom.selectVlmProvider.value = state.vlmSettings.activeProvider;
}

function fillVlmProfileInputs(providerId: VlmProviderId): void {
  const meta = VLM_PROVIDER_METAS[providerId];
  const profile = state.vlmDraftProfiles[providerId] ?? state.vlmSettings.profiles[providerId];
  const secretVal =
    providerId in state.vlmDraftSecrets
      ? (state.vlmDraftSecrets[providerId] ?? '')
      : (state.vlmSecrets[providerId] ?? '');
  dom.vlmProviderDesc.textContent = meta.description;
  dom.inputVlmBaseUrl.value = profile.baseUrl;
  dom.inputVlmBaseUrl.placeholder = meta.defaultBaseUrl || 'https://... 또는 http://localhost:...';
  dom.inputVlmModel.value = profile.model;
  dom.inputVlmModel.placeholder = meta.modelPlaceholder;
  dom.labelVlmApiKey.textContent = meta.requiresApiKey
    ? `${meta.shortLabel} API 키 (필수 · 로컬 저장소 전용)`
    : `${meta.shortLabel} API 키 (선택 · 로컬 서버는 비워도 됨)`;
  dom.inputVlmApiKey.value = secretVal;
  dom.inputVlmApiKey.type = 'password';
  dom.btnVlmToggleKey.textContent = '보기';
  dom.selectVlmModelList.classList.add('is-hidden');
  dom.selectVlmModelList.replaceChildren();
  updateVlmHttpWarning();
}

function captureVlmProfileDraft(providerId: VlmProviderId): void {
  state.vlmDraftProfiles[providerId] = {
    baseUrl: dom.inputVlmBaseUrl.value.trim(),
    model: dom.inputVlmModel.value.trim(),
  };
  state.vlmDraftSecrets[providerId] = dom.inputVlmApiKey.value.trim();
}

function cancelPendingVlmSettingsRequests(): void {
  state.vlmModelsSeq += 1;
  state.vlmTestSeq += 1;
  if (state.vlmModelsAbort) {
    state.vlmModelsAbort.abort();
    state.vlmModelsAbort = null;
  }
  if (state.vlmTestAbort) {
    state.vlmTestAbort.abort();
    state.vlmTestAbort = null;
  }
  dom.btnVlmFetchModels.disabled = false;
  dom.btnVlmTest.disabled = false;
}

function syncVlmWeightUi(): void {
  const weight = normalizeVlmWeight(state.vlmSettings.weight);
  state.vlmSettings.weight = weight;
  const text = formatVlmWeightValue(weight);
  const isDefault = weight === VLM_WEIGHT_DEFAULT;
  const atMin = weight <= VLM_WEIGHT_MIN;
  const atMax = weight >= VLM_WEIGHT_MAX;

  dom.sliderVlmWeight.value = text;
  dom.valVlmWeight.textContent = text;
  dom.valVlmWeight.classList.toggle('is-weighted', !isDefault);
  dom.btnVlmWeightDec.disabled = atMin;
  dom.btnVlmWeightInc.disabled = atMax;
  dom.btnVlmWeightReset.disabled = isDefault;

  dom.sliderVlmWeightSetting.value = text;
  dom.valVlmWeightSetting.textContent = text;
  dom.valVlmWeightSetting.classList.toggle('is-weighted', !isDefault);
  dom.btnVlmWeightSettingDec.disabled = atMin;
  dom.btnVlmWeightSettingInc.disabled = atMax;
  dom.btnVlmWeightSettingReset.disabled = isDefault;

  dom.vlmWeightSyntaxHint.textContent = isDefault
    ? '1.0 · 원본 그대로'
    : state.settings.escapeParens
      ? `(…:${text}) 적용`
      : `${text}::… :: 적용`;
}

function syncVlmSettingsUi(): void {
  renderVlmProviderOptions();
  fillVlmProfileInputs(state.vlmSettings.activeProvider);
  dom.selectVlmStyle.value = state.vlmSettings.style;
  dom.selectVlmDepth.value = state.vlmSettings.depth;
  dom.selectVlmMaxDim.value = String(state.vlmSettings.maxDimension);
  dom.selectVlmReasoning.value = state.vlmSettings.reasoningEffort;
  dom.optVlmIncludeKo.checked = state.vlmSettings.includeKorean;
  syncVlmWeightUi();
  dom.textareaVlmCustom.value = state.vlmSettings.customInstruction;
  updateVlmStatusPillsAndHints();
  renderTargetCard();
}

async function runVlmEnrichOnCurrentTarget(opts?: {
  providerOverride?: VlmProviderId;
  forceRefresh?: boolean;
  requireLoopback?: boolean;
}): Promise<void> {
  if (state.isEnrichingVlm) {
    state.vlmAbort?.abort();
    return;
  }

  const providerId = opts?.providerOverride ?? state.vlmSettings.activeProvider;
  const meta = VLM_PROVIDER_METAS[providerId];
  if (opts?.requireLoopback && !isLoopbackUrl(state.vlmSettings.profiles[providerId]?.baseUrl ?? '')) {
    showBanner(
      'warn',
      `${meta.shortLabel} 주소가 로컬(localhost/127.0.0.1)이 아니므로 로컬 폴백 재시도를 중단했습니다. 설정에서 주소를 확인해 주세요.`,
      {
        label: 'VLM 설정 열기',
        onClick: () => openVlmSettingsSection(),
      },
    );
    return;
  }
  if (!isProviderConfigured(providerId, state.vlmSettings, state.vlmSecrets)) {
    showBanner(
      'warn',
      `${meta.shortLabel} 설정(Base URL·모델${meta.requiresApiKey ? '·API 키' : ''})이 필요합니다.`,
      {
        label: 'VLM 설정 열기',
        onClick: () => openVlmSettingsSection(),
      },
    );
    openVlmSettingsSection();
    return;
  }

  const genAtStart = state.targetGen;
  const controller = new AbortController();
  state.vlmAbort = controller;
  state.isEnrichingVlm = true;
  renderTargetCard();
  renderVlmDetailsCard();

  try {
    showBanner('info', `${meta.shortLabel}로 이미지 세부 디테일을 심층 분석 중...`);

    let dataUrl = state.currentImageDataUrl;
    if (!dataUrl) {
      const targetUrl =
        state.booruResult?.previewUrl ??
        state.booruResult?.imageUrl ??
        state.currentImageUrl;
      if (!targetUrl) {
        throw new VlmError('invalid_config', '분석할 이미지가 없습니다.');
      }
      const fetched = await fetchImageDataUrlViaSw(targetUrl);
      if (genAtStart !== state.targetGen) return;
      if (controller.signal.aborted) {
        showBanner('info', 'V5 보강 요청을 취소했습니다.');
        return;
      }
      dataUrl = fetched;
      state.currentImageDataUrl = fetched;
    }

    const activeTags = getActiveTagList();
    const packAvailable =
      state.tagPackAvailable === true ||
      (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
    const currentGroups = buildCopyGroups(activeTags, state.settings, state.disabledTags, {
      classifications: packAvailable ? state.classifications : undefined,
      packAvailable,
      includedNames: state.includedOverrides,
    });
    const anchorTags = currentGroups.flatMap((g) => g.formattedTags);

    const result = await vlmClient.enrich(
      {
        imageDataUrl: dataUrl,
        anchorTags,
        extractionPreset: state.settings.extractionPreset,
        includeDesignProps: state.settings.includeDesignProps,
        providerOverride: providerId,
        forceRefresh: opts?.forceRefresh,
        signal: controller.signal,
      },
      state.vlmSettings,
      state.vlmSecrets,
    );

    if (genAtStart !== state.targetGen) return;
    if (controller.signal.aborted) {
      showBanner('info', 'V5 보강 요청을 취소했습니다.');
      return;
    }

    state.vlmResult = result;
    state.disabledVlmIds.clear();
    state.vlmItemWeights.clear();
    state.openVlmDrawerId = null;
    showBanner(null);
    const cacheHint = result.fromCache ? '캐시 복원' : `${result.elapsedMs}ms`;
    showToast(`V5 보강 완료 (${result.items.length}개 · ${meta.shortLabel} · ${cacheHint})`);
    if (state.settings.displayLangMode !== 'en') {
      void ensureMissingTranslations();
    }
  } catch (err) {
    if (genAtStart !== state.targetGen) return;
    if (err instanceof VlmError && err.code === 'aborted') {
      showBanner('info', 'V5 보강 요청을 취소했습니다.');
      return;
    }
    if (err instanceof VlmError && err.code === 'refusal') {
      const isCurrentLocal = isLoopbackUrl(state.vlmSettings.profiles[providerId]?.baseUrl ?? '');
      const localFallback = findConfiguredLocalFallbackProvider(
        providerId,
        state.vlmSettings,
        state.vlmSecrets,
      );
      if (localFallback) {
        const fbMeta = VLM_PROVIDER_METAS[localFallback];
        showBanner(
          'warn',
          `${meta.shortLabel} 안전 필터로 보강이 거절되었습니다 (기존 태그는 그대로 유지됨).`,
          {
            label: `로컬 ${fbMeta.shortLabel}로 재시도`,
            onClick: () =>
              void runVlmEnrichOnCurrentTarget({
                providerOverride: localFallback,
                forceRefresh: true,
                requireLoopback: true,
              }),
          },
        );
        state.hasVlmRefusalBanner = true;
      } else if (isCurrentLocal) {
        showBanner(
          'warn',
          `현재 로컬 모델(${meta.shortLabel})이 이미지 분석을 거절했습니다. 다른 비검열 로컬 모델로 변경해 보세요.`,
          {
            label: 'VLM 설정 열기',
            onClick: () => openVlmSettingsSection(),
          },
        );
        state.hasVlmRefusalBanner = true;
      } else {
        showBanner(
          'warn',
          `${meta.shortLabel} 안전 필터로 보강이 거절되었습니다. 로컬 Ollama/LM Studio(localhost)를 설정하면 검열 없이 재시도할 수 있습니다.`,
          {
            label: '로컬 VLM 설정',
            onClick: () => openVlmSettingsSection(),
          },
        );
        state.hasVlmRefusalBanner = true;
      }
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    showBanner('error', `V5 보강 실패: ${msg}`);
  } finally {
    if (state.vlmAbort === controller) {
      state.vlmAbort = null;
      state.isEnrichingVlm = false;
    }
    renderTargetCard();
    renderTagsAndFooter();
  }
}

function renderPresetSelect(): void {
  dom.selectPreset.replaceChildren();
  for (const preset of MODEL_PRESETS) {
    const avail = state.presetAvail.get(preset.id);
    const suffix = avail?.bundled
      ? ' [동봉됨]'
      : avail?.cached
        ? ' [캐시됨]'
        : ` [${preset.sizeLabel}]`;
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = `${preset.label}${suffix}`;
    dom.selectPreset.appendChild(opt);
  }
  dom.selectPreset.value = state.settings.selectedPresetId;
  updatePresetStatusLine();
}

function updatePresetStatusLine(): void {
  const preset = getCurrentPreset();
  const avail = state.presetAvail.get(preset.id);
  if (avail?.bundled) {
    dom.presetStatusLine.textContent = `확장 폴더(models/) 동봉 모델 감지됨 — 오프라인 즉시 로드 가능`;
    dom.btnLoadPreset.textContent = '동봉 모델 즉시 로드';
    dom.btnDeleteCache.disabled = !avail.cached;
  } else if (avail?.cached) {
    const mb = avail.cachedBytes ? formatMb(avail.cachedBytes) : preset.sizeLabel;
    dom.presetStatusLine.textContent = `브라우저 OPFS 캐시 저장됨 (${mb}) — 오프라인 즉시 로드 가능`;
    dom.btnLoadPreset.textContent = '캐시된 모델 로드';
    dom.btnDeleteCache.disabled = false;
  } else {
    dom.presetStatusLine.textContent = `${preset.description} (${preset.sizeLabel}, 최초 1회 다운로드)`;
    dom.btnLoadPreset.textContent = `다운로드 후 로드 (${preset.sizeLabel})`;
    dom.btnDeleteCache.disabled = true;
  }
}

async function refreshPresetAvailability(): Promise<void> {
  const list = await inspectAllPresets(MODEL_PRESETS);
  state.presetAvail.clear();
  for (const item of list) {
    state.presetAvail.set(item.presetId, item);
  }
  renderPresetSelect();
}

async function ensureModelLoadedForInference(): Promise<boolean> {
  // 새 모델 교체·로딩이 진행 중이면 기존 모델로 추론하지 않고 완료를 먼저 대기한다.
  if (state.activeModelLoadPromise) {
    return state.activeModelLoadPromise;
  }
  if (state.loadedModel) return true;

  const preset = getCurrentPreset();
  const avail = state.presetAvail.get(preset.id);

  if (avail?.bundled || avail?.cached) {
    return loadSelectedPreset(false);
  }

  showBanner(
    'warn',
    `AI 추론을 위해 모델(${preset.label})이 필요합니다. 아래 버튼으로 1회 다운로드하거나 로컬 .onnx 파일을 불러와 주세요.`,
  );
  openModelSettingsSection('model-preset');
  return false;
}

function loadSelectedPreset(allowDownload: boolean): Promise<boolean> {
  if (state.activeModelLoadPromise) {
    return state.activeModelLoadPromise;
  }

  const job = (async (): Promise<boolean> => {
    const preset = getCurrentPreset();
    dom.btnLoadPreset.disabled = true;
    renderTargetCard();
    showBanner('info', `${preset.label} 준비 중...`);

    try {
      let payload = await loadBundledModel(preset);

      if (!payload) {
        payload = await loadCachedModel(preset);
      }

      if (!payload) {
        if (!allowDownload) return false;
        const controller = new AbortController();
        state.downloadAbort = controller;
        dom.downloadProgressWrap.classList.remove('is-hidden');
        dom.downloadProgressBar.style.width = '0%';
        dom.downloadProgressText.textContent = '태그 목록 다운로드 중...';

        payload = await downloadAndCachePreset(
          preset,
          (prog) => {
            if (prog.phase === 'tags') {
              dom.downloadProgressText.textContent = 'selected_tags.csv 다운로드 중...';
            } else if (prog.phase === 'model') {
              const pct = prog.percent ?? 0;
              dom.downloadProgressBar.style.width = `${pct}%`;
              dom.downloadProgressText.textContent =
                prog.total > 0
                  ? `모델 다운로드 중: ${formatMb(prog.loaded)} / ${formatMb(prog.total)} (${pct}%)`
                  : `모델 다운로드 중: ${formatMb(prog.loaded)}`;
            } else {
              dom.downloadProgressBar.style.width = '100%';
              dom.downloadProgressText.textContent = '브라우저(OPFS)에 영구 저장 중...';
            }
          },
          controller.signal,
        );
        state.downloadAbort = null;
        dom.downloadProgressWrap.classList.add('is-hidden');
      }

      const backendAtLoad = state.settings.preferredBackend;
      showBanner('info', `ONNX 세션 초기화 중 (${backendAtLoad})...`);
      const { info, warning } = await workerClient.loadModel({
        modelId: payload.id,
        label: payload.label,
        source: payload.source,
        preprocess: preset.preprocess,
        preferredBackend: backendAtLoad,
        modelBytes: payload.modelBytes,
        tagsCsv: payload.tagsCsv,
      });

      state.loadedModel = info;
      state.loadedPreferredBackend = backendAtLoad;
      updateBackendBadge();
      await refreshPresetAvailability();

      if (warning) {
        showBanner('warn', warning);
      } else {
        showBanner(null);
      }
      showToast(`${info.label} 로드 완료 (${info.backend.toUpperCase()})`);
      return true;
    } catch (err) {
      dom.downloadProgressWrap.classList.add('is-hidden');
      state.downloadAbort = null;
      if (err instanceof DOMException && err.name === 'AbortError') {
        showBanner('info', '모델 다운로드를 취소했습니다.');
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      showBanner('error', `모델 로드 실패: ${msg}`);
      return false;
    } finally {
      dom.btnLoadPreset.disabled = false;
      state.activeModelLoadPromise = null;
      renderTargetCard();
    }
  })();

  state.activeModelLoadPromise = job;
  return job;
}

async function fetchImageDataUrlViaSw(imageUrl: string): Promise<string> {
  if (imageUrl.startsWith('data:')) return imageUrl;
  const res = (await chrome.runtime.sendMessage({
    type: 'FETCH_IMAGE_DATA_URL',
    imageUrl,
  } satisfies RuntimeMessage)) as FetchImageResponse | undefined;
  if (!res?.ok || !res.dataUrl) {
    throw new Error(res?.error || '이미지를 가져오지 못했습니다.');
  }
  return res.dataUrl;
}

async function runAiOnCurrentTarget(): Promise<void> {
  if (state.isInferring) {
    // 현재 추론이 끝나면 최신 대상에 대해 즉시 1회 재실행되도록 예약
    state.pendingInferAfterBusy = true;
    return;
  }

  const genAtStart = state.targetGen;
  state.isInferring = true;
  state.pendingInferAfterBusy = false;
  renderTargetCard();

  try {
    const ready = await ensureModelLoadedForInference();
    if (!ready || genAtStart !== state.targetGen) return;

    showBanner('info', '이미지 준비 및 로컬 AI 추론 중...');

    let dataUrl = state.currentImageDataUrl;
    if (!dataUrl) {
      const targetUrl =
        state.booruResult?.previewUrl ??
        state.booruResult?.imageUrl ??
        state.currentImageUrl;
      if (!targetUrl) {
        throw new Error('추론할 이미지 URL이 없습니다.');
      }
      const fetched = await fetchImageDataUrlViaSw(targetUrl);
      if (genAtStart !== state.targetGen) return;
      dataUrl = fetched;
      state.currentImageDataUrl = fetched;
    }

    const modelIdAtStart = state.loadedModel?.id;
    const result = await workerClient.runInference(dataUrl, 0.05);
    // 추론 도중 대상이나 로드된 모델이 바뀌었다면 오래된 결과를 버린다.
    if (genAtStart !== state.targetGen || state.loadedModel?.id !== modelIdAtStart) return;

    state.aiRawTags = result.tags;
    state.aiElapsedMs = result.elapsedMs;
    state.aiBackendUsed = result.backend;

    if (state.booruResult) {
      state.compareView = 'compare';
    } else {
      state.compareView = 'ai';
    }

    showBanner(null);
    showToast(`AI 추론 완료 (${result.elapsedMs}ms · ${result.backend.toUpperCase()})`);
  } catch (err) {
    if (genAtStart === state.targetGen) {
      const msg = err instanceof Error ? err.message : String(err);
      showBanner('error', `AI 추론 실패: ${msg}`);
    }
  } finally {
    state.isInferring = false;
    const shouldReRun = state.pendingInferAfterBusy;
    state.pendingInferAfterBusy = false;
    renderTargetCard();
    renderTagsAndFooter();
    void ensureActiveTagsClassified();
    if (state.settings.displayLangMode !== 'en') {
      void ensureMissingTranslations();
    }
    if (shouldReRun) {
      void runAiOnCurrentTarget();
    }
  }
}

async function tagExternalImageUrl(imageUrl: string, caption?: string): Promise<void> {
  const gen = bumpTargetGen();
  switchTab('tags');
  state.booruResult = null;
  state.aiRawTags = null;
  state.aiElapsedMs = 0;
  state.disabledTags.clear();
  state.includedOverrides.clear();
  state.currentImageUrl = imageUrl;
  state.currentImageDataUrl = null;
  state.currentImageCaption = caption || imageUrl;
  renderTargetCard();
  renderTagsAndFooter();

  try {
    const dataUrl = await fetchImageDataUrlViaSw(imageUrl);
    if (gen !== state.targetGen) return;
    state.currentImageDataUrl = dataUrl;
    renderTargetCard();
    await runAiOnCurrentTarget();
  } catch (err) {
    if (gen !== state.targetGen) return;
    const msg = err instanceof Error ? err.message : String(err);
    showBanner('error', `이미지 로드 실패: ${msg}`);
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
    reader.readAsDataURL(file);
  });
}

async function handleImageFileInput(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) {
    showToast('이미지 파일만 지원합니다.');
    return;
  }
  const gen = bumpTargetGen();
  const dataUrl = await readFileAsDataUrl(file);
  if (gen !== state.targetGen) return;
  switchTab('tags');
  state.booruResult = null;
  state.aiRawTags = null;
  state.aiElapsedMs = 0;
  state.disabledTags.clear();
  state.includedOverrides.clear();
  state.currentImageUrl = null;
  state.currentImageDataUrl = dataUrl;
  state.currentImageCaption = file.name || '클립보드 이미지';
  renderTargetCard();
  renderTagsAndFooter();
  await runAiOnCurrentTarget();
}

async function inspectCurrentTab(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  const genBefore = state.targetGen;

  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'INSPECT_ACTIVE_TAB',
    } satisfies RuntimeMessage)) as InspectTabResponse | undefined;

    // 탭 조회 도중 사용자가 새 이미지를 붙여넣기/드롭/우클릭했다면 늦은 응답을 무시한다.
    if (genBefore !== state.targetGen) return;

    if (!res?.ok) {
      dom.statusSubtitle.textContent = res?.error || '현재 탭 정보를 읽을 수 없습니다.';
      return;
    }

    const shortHost = (() => {
      try {
        return res.url ? new URL(res.url).hostname : '';
      } catch {
        return '';
      }
    })();

    if (res.booru && res.booru.tags.length > 0) {
      const prev = state.booruResult;
      const samePost = Boolean(
        prev &&
          prev.site === res.booru.site &&
          (prev.postId && res.booru.postId
            ? prev.postId === res.booru.postId
            : prev.postUrl === res.booru.postUrl),
      );
      state.booruResult = res.booru;
      dom.statusSubtitle.textContent = `${SITE_LABELS[res.booru.site]} 포스트 감지됨`;

      if (!samePost) {
        // 새로운 Booru 포스트일 때만 AI 상태와 개별 해제를 초기화
        bumpTargetGen();
        state.aiRawTags = null;
        state.aiElapsedMs = 0;
        state.currentImageDataUrl = null;
        state.currentImageUrl = res.booru.previewUrl ?? res.booru.imageUrl ?? null;
        state.compareView = 'booru';
        state.disabledTags.clear();
        state.includedOverrides.clear();
        showBanner(null);
      }

      renderTargetCard();
      renderTagsAndFooter();
      void ensureActiveTagsClassified();
      if (state.settings.displayLangMode !== 'en') {
        void ensureMissingTranslations();
      }
    } else {
      dom.statusSubtitle.textContent = shortHost
        ? `현재 탭: ${shortHost} (우클릭 또는 스캔)`
        : '우클릭 · 붙여넣기 · 스캔으로 태깅';
    }
  } catch (err) {
    dom.statusSubtitle.textContent =
      err instanceof Error ? err.message : '탭 감지 중 오류가 발생했습니다.';
  }
}

async function scanActivePageImages(tabId?: number): Promise<void> {
  switchTab('scan');
  dom.scanSubtitle.textContent = '페이지 이미지 스캔 중...';
  dom.scanGrid.replaceChildren();

  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    dom.scanSubtitle.textContent = '크롬 확장 환경에서 현재 탭 이미지를 스캔할 수 있습니다.';
    return;
  }

  const res = (await chrome.runtime.sendMessage({
    type: 'REQUEST_PAGE_SCAN',
    tabId,
  } satisfies RuntimeMessage)) as ScanImagesResponse | undefined;

  if (!res?.ok) {
    dom.scanSubtitle.textContent = res?.error || '이미지 스캔 실패';
    return;
  }

  state.scannedImages = res.images;
  state.lastScanTabId = res.tabId;
  dom.scanSubtitle.textContent =
    res.images.length > 0
      ? `총 ${res.images.length}개 이미지 발견 — 클릭하면 AI 태깅을 시작합니다.`
      : '110px 이상의 이미지를 찾지 못했습니다.';

  if (res.images.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'empty-tags-hint';
    hint.textContent = '표시할 이미지가 없습니다.';
    dom.scanGrid.appendChild(hint);
    return;
  }

  for (const item of res.images) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'scan-item';

    const img = document.createElement('img');
    img.src = item.dataUrl || item.url;
    img.alt = item.alt || '스캔된 이미지';
    img.loading = 'lazy';

    const meta = document.createElement('div');
    meta.className = 'scan-item-meta';
    const dim = document.createElement('span');
    dim.textContent = `${item.width}×${item.height}`;
    const kind = document.createElement('span');
    kind.textContent = item.source.toUpperCase();
    meta.append(dim, kind);

    card.append(img, meta);
    card.addEventListener('click', () => {
      if (item.source === 'canvas' && item.canvasToken) {
        void (async () => {
          const gen = bumpTargetGen();
          switchTab('tags');
          state.booruResult = null;
          state.aiRawTags = null;
          state.aiElapsedMs = 0;
          state.disabledTags.clear();
          state.includedOverrides.clear();
          state.currentImageUrl = item.url;
          state.currentImageDataUrl = item.dataUrl ?? null;
          state.currentImageCaption = item.alt || `Canvas (${item.width}×${item.height})`;
          renderTargetCard();
          renderTagsAndFooter();

          // 클릭 시점에 원본 캔버스 요소를 토큰으로 검증·캡처 요청
          const cap = (await chrome.runtime.sendMessage({
            type: 'REQUEST_CANVAS_CAPTURE',
            canvasToken: item.canvasToken!,
            tabId: state.lastScanTabId,
          } satisfies RuntimeMessage)) as FetchImageResponse | undefined;
          if (gen !== state.targetGen) return;
          if (cap?.ok && cap.dataUrl) {
            state.currentImageDataUrl = cap.dataUrl;
            renderTargetCard();
          }
          await runAiOnCurrentTarget();
        })();
      } else {
        void tagExternalImageUrl(item.url, item.alt || `${item.width}×${item.height}`);
      }
    });
    dom.scanGrid.appendChild(card);
  }
}

async function handlePendingAction(action: PendingAction | null): Promise<boolean> {
  if (!action) return false;
  if (Date.now() - action.timestamp > 120_000) return false;
  if (state.handledActionIds.has(action.id)) return false;

  state.handledActionIds.add(action.id);
  state.pendingActionHandled = true;
  if (action.type === 'TAG_IMAGE_URL' && action.imageUrl) {
    await tagExternalImageUrl(action.imageUrl, action.pageUrl);
    return true;
  }
  if (action.type === 'SCAN_PAGE_IMAGES') {
    await scanActivePageImages(action.tabId);
    return true;
  }
  return false;
}

/** 일반 브라우저에서 시각 검증을 위한 ?demo=1 프리뷰 데이터 */
function loadDemoPreviewIfRequested(): boolean {
  const params = new URLSearchParams(location.search);
  if (params.get('demo') !== '1') return false;

  const svgThumb =
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e3a8a"/><stop offset="100%" stop-color="#0f766e"/></linearGradient></defs>
        <rect width="160" height="160" fill="url(#g)"/>
        <circle cx="80" cy="64" r="28" fill="#f8fafc" opacity="0.9"/>
        <path d="M36 142 C42 104 118 104 124 142" fill="#f8fafc" opacity="0.85"/>
      </svg>`,
    );

  state.loadedModel = {
    id: 'wd-swinv2-tagger-v3',
    label: 'WD14 SwinV2 v3 (추천)',
    source: 'opfs',
    backend: 'webgpu',
    preprocess: 'wd14-bgr-448',
    tagCount: 10861,
    byteLength: 446 * 1024 * 1024,
  };
  state.booruResult = {
    site: 'danbooru',
    postUrl: 'https://danbooru.donmai.us/posts/7654321',
    postId: '7654321',
    previewUrl: svgThumb,
    imageUrl: svgThumb,
    rating: 'general',
    tags: [
      { name: 'mika_pikazo', category: 'artist', source: 'booru' },
      { name: 'blue_archive', category: 'copyright', source: 'booru' },
      { name: 'alice_(blue_archive)', category: 'character', source: 'booru' },
      { name: '1girl', category: 'general', source: 'booru' },
      { name: 'solo', category: 'general', source: 'booru' },
      { name: 'cat_girl', category: 'general', source: 'booru' },
      { name: 'long_hair', category: 'general', source: 'booru' },
      { name: 'blue_eyes', category: 'general', source: 'booru' },
      { name: 'halo', category: 'general', source: 'booru' },
      { name: 'hair_ribbon', category: 'general', source: 'booru' },
      { name: 'school_uniform', category: 'general', source: 'booru' },
      { name: 'pleated_skirt', category: 'general', source: 'booru' },
      { name: 'thighhighs', category: 'general', source: 'booru' },
      { name: 'sword', category: 'general', source: 'booru' },
      { name: 'standing', category: 'general', source: 'booru' },
      { name: 'upper_body', category: 'general', source: 'booru' },
      { name: 'simple_background', category: 'general', source: 'booru' },
      { name: 'highres', category: 'meta', source: 'booru' },
      { name: 'general', category: 'rating', source: 'booru' },
    ],
  };
  state.aiRawTags = [
    { name: 'alice_(blue_archive)', category: 'character', confidence: 0.96, source: 'ai' },
    { name: '1girl', category: 'general', confidence: 0.99, source: 'ai' },
    { name: 'solo', category: 'general', confidence: 0.95, source: 'ai' },
    { name: 'long_hair', category: 'general', confidence: 0.91, source: 'ai' },
    { name: 'school_uniform', category: 'general', confidence: 0.88, source: 'ai' },
    { name: 'looking_at_viewer', category: 'general', confidence: 0.82, source: 'ai' },
    { name: 'smile', category: 'general', confidence: 0.67, source: 'ai' },
    { name: 'halo', category: 'general', confidence: 0.74, source: 'ai' },
    { name: 'general', category: 'rating', confidence: 0.98, source: 'ai' },
  ];
  state.classifications = Object.assign(createEmptyClassificationMap(), {
    'artist:mika_pikazo': { primary: 'style/artist', main: 'style' },
    'copyright:blue_archive': { primary: 'series', main: 'series' },
    'character:alice_(blue_archive)': { primary: 'subject/character', main: 'subject' },
    'general:1girl': { primary: 'subject/count', main: 'subject' },
    'general:solo': { primary: 'subject/count', main: 'subject' },
    'general:cat_girl': { primary: 'subject/species', main: 'subject' },
    'general:long_hair': { primary: 'body/hair', main: 'body' },
    'general:blue_eyes': { primary: 'body/eyes', main: 'body' },
    'general:halo': { primary: 'body/features', main: 'body' },
    'general:hair_ribbon': { primary: 'clothes/hair_acc', main: 'clothes' },
    'general:school_uniform': { primary: 'clothes/onepiece', main: 'clothes' },
    'general:pleated_skirt': { primary: 'clothes/bottom', main: 'clothes' },
    'general:thighhighs': { primary: 'clothes/legwear', main: 'clothes' },
    'general:sword': { primary: 'object/weapon', main: 'object' },
    'general:standing': { primary: 'action/posture', main: 'action' },
    'general:upper_body': { primary: 'composition/framing', main: 'composition' },
    'general:looking_at_viewer': { primary: 'action/gaze', main: 'action' },
    'general:smile': { primary: 'action/expression', main: 'action' },
    'general:simple_background': { primary: 'background/bg_type', main: 'background' },
    'meta:highres': { primary: 'meta/quality', main: 'meta' },
    'rating:general': { primary: 'meta/rating_tag', main: 'meta' },
  });
  state.tagPackAvailable = true;
  state.aiElapsedMs = 142;
  state.aiBackendUsed = 'webgpu';
  state.compareView = 'compare';
  state.currentImageDataUrl = svgThumb;

  if (params.get('vlm') !== '0') {
    const demoItems: VlmDetailItem[] = [
      {
        id: 'demo-vlm-1',
        category: 'outfit',
        text: 'crisp pleated navy skirt with faint stitched hem creases and matte cotton sheen',
        ko: '잔잔한 밑단 스티치 주름과 매트한 코튼 광택이 도는 단정한 네이비 주름치마',
      },
      {
        id: 'demo-vlm-2',
        category: 'appearance',
        text: 'fine stray hair strands catching soft cyan rim light along the cheeks',
        ko: '뺨을 따라 은은한 시안 림 라이트를 받는 가느다란 잔머리 가닥들',
      },
      {
        id: 'demo-vlm-3',
        category: 'outfit',
        text: 'semi-sheer satin hair ribbon tied slightly off-center with trailing ends',
        ko: '살짝 비대칭으로 묶여 끝단이 자연스럽게 늘어지는 반투명 새틴 머리 리본',
      },
    ];
    state.vlmResult = {
      items: demoItems,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      style: 'phrases',
      depth: 'standard',
      extractionPreset: state.settings.extractionPreset,
      elapsedMs: 1240,
      fromCache: false,
    };
  }

  if (params.has('weight')) {
    state.vlmSettings.weight = normalizeVlmWeight(params.get('weight'));
    syncVlmWeightUi();
  }
  const demoLang = params.get('lang');
  if (demoLang === 'en' || demoLang === 'bi' || demoLang === 'ko') {
    state.settings.displayLangMode = demoLang;
  }
  if (params.get('drawer') === '1' && state.vlmResult?.items[0]) {
    state.vlmItemWeights.set(state.vlmResult.items[0].id, 1.2);
    state.openVlmDrawerId = state.vlmResult.items[0].id;
  }
  if (params.has('scale')) {
    state.settings.uiFontScale = clampUiFontScale(params.get('scale'));
    applyTypographySettings();
  }
  if (params.get('tab') === 'model') {
    switchTab('model');
    switchModelSubTab(normalizeModelSubTab(params.get('sub')));
  } else if (params.get('tab') === 'remix') {
    switchTab('remix');
  }

  dom.statusSubtitle.textContent = 'Danbooru 포스트 감지됨 (데모 미리보기)';
  updateBackendBadge();
  updateVlmStatusPillsAndHints();
  renderTargetCard();
  renderTagsAndFooter();
  return true;
}

function bindEvents(): void {
  for (const btn of dom.navTabs) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab as ActiveTabName;
      switchTab(target);
      if (target === 'scan' && state.scannedImages.length === 0) {
        void scanActivePageImages();
      } else if (target === 'model') {
        void refreshPresetAvailability();
      }
    });
  }

  for (const btn of dom.modelSubTabs) {
    btn.addEventListener('click', () => {
      const target = normalizeModelSubTab(btn.dataset.modelSubtab);
      switchModelSubTab(target);
      if (target === 'ai') {
        void refreshPresetAvailability();
      }
    });
  }

  dom.btnFoldLocalModel.addEventListener('click', () => {
    state.localModelCardOpen = !state.localModelCardOpen;
    syncLocalModelFoldUi();
  });

  dom.btnRefreshTab.addEventListener('click', () => {
    void inspectCurrentTab();
    showToast('현재 탭을 다시 확인했습니다.');
  });

  dom.btnEmptyScan.addEventListener('click', () => void scanActivePageImages());
  dom.btnDoScan.addEventListener('click', () => void scanActivePageImages());

  dom.btnEmptyUpload.addEventListener('click', () => dom.inputLocalImage.click());
  dom.btnOpenLocalImg.addEventListener('click', () => dom.inputLocalImage.click());
  dom.inputLocalImage.addEventListener('change', () => {
    const file = dom.inputLocalImage.files?.[0];
    if (file) void handleImageFileInput(file);
    dom.inputLocalImage.value = '';
  });

  document.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    if (state.activeTab !== 'remix') {
      dom.targetCard.classList.add('is-dragover');
    }
  });
  document.addEventListener('dragleave', (ev) => {
    if (ev.relatedTarget === null) {
      dom.targetCard.classList.remove('is-dragover');
    }
  });
  document.addEventListener('drop', (ev) => {
    dom.targetCard.classList.remove('is-dragover');
    // 리믹스 탭이 활성이거나 하위 드롭존이 이미 처리한 이벤트는 태그 추출로 넘기지 않는다.
    if (state.activeTab === 'remix' || ev.defaultPrevented) {
      ev.preventDefault();
      return;
    }
    ev.preventDefault();
    const files = Array.from(ev.dataTransfer?.files ?? []);
    const imgFile = files.find((f) => f.type.startsWith('image/'));
    if (imgFile) {
      void handleImageFileInput(imgFile);
    }
  });

  document.addEventListener('paste', (ev) => {
    // 리믹스 탭 활성 중 클립보드 이미지는 리믹스 레퍼런스 첨부 전용으로 처리한다.
    if (state.activeTab === 'remix') return;
    const items = Array.from(ev.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    const file = imgItem?.getAsFile();
    if (file) {
      ev.preventDefault();
      void handleImageFileInput(file);
    }
  });

  dom.btnRunAi.addEventListener('click', () => void runAiOnCurrentTarget());
  dom.btnRunVlm.addEventListener('click', () => void runVlmEnrichOnCurrentTarget());

  dom.btnVlmResetOverrides.addEventListener('click', () => {
    state.vlmItemWeights.clear();
    renderTagsAndFooter();
    showToast('개별 문장 가중치를 전체 기준으로 초기화했습니다.');
  });

  dom.btnVlmToggleAll.addEventListener('click', () => {
    if (!state.vlmResult) return;
    const enabledCount = state.vlmResult.items.filter(
      (it) => !state.disabledVlmIds.has(it.id),
    ).length;
    if (enabledCount > 0) {
      for (const it of state.vlmResult.items) state.disabledVlmIds.add(it.id);
    } else {
      state.disabledVlmIds.clear();
    }
    renderTagsAndFooter();
  });

  dom.btnVlmCopyOnly.addEventListener('click', async () => {
    const entries = getEnabledWeightedVlmEntries();
    const effectiveLineBreak: VlmLineBreakMode = state.settings.lineBreakByCategory
      ? state.settings.vlmLineBreakMode
      : 'block';
    const out = buildVlmOnlyCopyText(
      entries,
      state.settings,
      getEffectiveVlmStyle(),
      state.vlmSettings.weight,
      effectiveLineBreak,
    );
    if (!out) return;
    try {
      await navigator.clipboard.writeText(out);
      showToast('V5 자연어 보강만 복사했습니다.');
    } catch {
      showBanner('error', '클립보드 복사에 실패했습니다.');
    }
  });

  dom.btnVlmRegenerate.addEventListener('click', () => {
    void runVlmEnrichOnCurrentTarget({ forceRefresh: true });
  });

  const applyVlmWeight = (nextRaw: number, persist: boolean) => {
    const next = normalizeVlmWeight(nextRaw);
    const changed = state.vlmSettings.weight !== next;
    state.vlmSettings.weight = next;
    syncVlmWeightUi();
    if (changed) {
      renderTagsAndFooter();
    }
    if (persist) {
      void patchVlmPreferences({ weight: next });
    }
  };

  for (const slider of [dom.sliderVlmWeight, dom.sliderVlmWeightSetting]) {
    slider.addEventListener('input', () => {
      applyVlmWeight(Number.parseFloat(slider.value), false);
    });
    slider.addEventListener('change', () => {
      applyVlmWeight(Number.parseFloat(slider.value), true);
    });
  }
  for (const btn of [dom.btnVlmWeightDec, dom.btnVlmWeightSettingDec]) {
    btn.addEventListener('click', () => {
      applyVlmWeight(state.vlmSettings.weight - VLM_WEIGHT_STEP, true);
    });
  }
  for (const btn of [dom.btnVlmWeightInc, dom.btnVlmWeightSettingInc]) {
    btn.addEventListener('click', () => {
      applyVlmWeight(state.vlmSettings.weight + VLM_WEIGHT_STEP, true);
    });
  }
  for (const btn of [dom.btnVlmWeightReset, dom.btnVlmWeightSettingReset]) {
    btn.addEventListener('click', () => {
      applyVlmWeight(VLM_WEIGHT_DEFAULT, true);
    });
  }

  for (const btn of dom.compareButtons) {
    btn.addEventListener('click', () => {
      state.compareView = (btn.dataset.view as CompareViewMode) || 'booru';
      renderTargetCard();
      renderTagsAndFooter();
      void ensureActiveTagsClassified();
    });
  }

  // 섹션 접기/펼치기 (임계값 · V5 보강 · 단부루 추출 태그)
  const toggleFoldSection = (key: keyof FormatSettings['uiFold']) => {
    state.settings.uiFold[key] = !state.settings.uiFold[key];
    if (key === 'vlm' && state.settings.uiFold.vlm) {
      state.openVlmDrawerId = null;
    }
    syncFoldUi();
    void saveSettings(state.settings);
  };
  dom.btnFoldThreshold.addEventListener('click', () => toggleFoldSection('threshold'));
  dom.btnFoldVlm.addEventListener('click', () => toggleFoldSection('vlm'));
  dom.btnFoldTags.addEventListener('click', () => toggleFoldSection('tags'));

  // EN | 한·영 | 한글 3단 표시 언어 전환
  const applyDisplayLangMode = (mode: DisplayLangMode) => {
    if (state.settings.displayLangMode === mode) return;
    state.settings.displayLangMode = mode;
    void saveSettings(state.settings);
    syncLangUi();
    renderTagsAndFooter();
    if (mode !== 'en') {
      void ensureMissingTranslations();
    }
    const label =
      mode === 'en' ? '영문 원본' : mode === 'bi' ? '한·영 병기' : '한글 단독';
    showToast(`표시 언어: ${label} (복사는 영문 유지)`);
  };
  dom.btnLangEn.addEventListener('click', () => applyDisplayLangMode('en'));
  dom.btnLangBi.addEventListener('click', () => applyDisplayLangMode('bi'));
  dom.btnLangKo.addEventListener('click', () => applyDisplayLangMode('ko'));

  // V5 문장 줄바꿈 3단 순환 (가중치별 -> 줄마다 -> 붙임)
  dom.btnVlmLineBreak.addEventListener('click', () => {
    const idx = VLM_LINE_BREAK_ORDER.indexOf(state.settings.vlmLineBreakMode);
    const next = VLM_LINE_BREAK_ORDER[(idx + 1) % VLM_LINE_BREAK_ORDER.length];
    state.settings.vlmLineBreakMode = next;
    void saveSettings(state.settings);
    syncVlmLineBreakUi();
    renderTagsAndFooter();
    const desc =
      next === 'weight'
        ? '가중치별 자동 줄바꿈'
        : next === 'sentence'
          ? '문장마다 줄바꿈'
          : '문장 한 덩어리(붙임)';
    showToast(`V5 문장 줄바꿈: ${desc}`);
  });

  // 하단 1줄 영↔한 호버 대조 바 이벤트 위임
  dom.panels.tags.addEventListener('mouseover', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>('[data-hover-hint]') : null;
    if (target?.dataset.hoverHint) {
      setHoverCompareText(target.dataset.hoverHint);
    }
  });
  dom.panels.tags.addEventListener('mouseleave', () => {
    setHoverCompareText(null);
  });

  dom.sliderGeneral.addEventListener('input', () => {
    state.settings.generalThreshold = Number.parseFloat(dom.sliderGeneral.value);
    dom.valGeneral.textContent = state.settings.generalThreshold.toFixed(2);
    syncFoldUi();
    renderTargetCard();
    renderTagsAndFooter();
  });
  dom.sliderGeneral.addEventListener('change', () => {
    void saveSettings(state.settings);
    void ensureActiveTagsClassified();
  });

  dom.sliderCharacter.addEventListener('input', () => {
    state.settings.characterThreshold = Number.parseFloat(dom.sliderCharacter.value);
    dom.valCharacter.textContent = state.settings.characterThreshold.toFixed(2);
    syncFoldUi();
    renderTargetCard();
    renderTagsAndFooter();
  });
  dom.sliderCharacter.addEventListener('change', () => {
    void saveSettings(state.settings);
    void ensureActiveTagsClassified();
  });

  dom.btnSyntaxNai.addEventListener('click', () => {
    if (!state.settings.escapeParens) return;
    state.settings.escapeParens = false;
    void saveSettings(state.settings);
    syncPresetControlsUi();
    renderTagsAndFooter();
    showToast('출력 문법: NAI (괄호 이스케이프 안 함)');
  });
  dom.btnSyntaxLocal.addEventListener('click', () => {
    if (state.settings.escapeParens) return;
    state.settings.escapeParens = true;
    void saveSettings(state.settings);
    syncPresetControlsUi();
    renderTagsAndFooter();
    showToast('출력 문법: 로컬 \\( \\) 이스케이프');
  });
  dom.optDesignProps.addEventListener('change', () => {
    state.settings.includeDesignProps = dom.optDesignProps.checked;
    void saveSettings(state.settings);
    syncPresetControlsUi();
    renderTagsAndFooter();
    showToast(
      state.settings.includeDesignProps
        ? '캐릭터 디자인에 무기·소품 태그를 포함합니다.'
        : '캐릭터 디자인에서 무기·소품 태그를 제외합니다.',
    );
  });
  dom.optLineBreak.addEventListener('change', () => {
    state.settings.lineBreakByCategory = dom.optLineBreak.checked;
    void saveSettings(state.settings);
    syncPresetControlsUi();
    renderTagsAndFooter();
    showToast(
      state.settings.lineBreakByCategory
        ? '카테고리별로 줄바꿈해 출력합니다.'
        : '태그를 한 줄로 이어서 출력합니다.',
    );
  });
  dom.optComma.addEventListener('change', () => {
    state.settings.separator = dom.optComma.checked ? 'comma' : 'space';
    dom.optTrailingComma.disabled = !dom.optComma.checked;
    dom.wrapTrailingComma.classList.toggle('is-disabled', !dom.optComma.checked);
    void saveSettings(state.settings);
    renderTagsAndFooter();
  });
  dom.optTrailingComma.addEventListener('change', () => {
    state.settings.trailingComma = dom.optTrailingComma.checked;
    void saveSettings(state.settings);
    renderTagsAndFooter();
  });
  dom.optUnderscore.addEventListener('change', () => {
    state.settings.replaceUnderscores = dom.optUnderscore.checked;
    void saveSettings(state.settings);
    renderTagsAndFooter();
  });
  dom.optOnlineTagTranslate.addEventListener('change', () => {
    state.settings.enableOnlineTagTranslate = dom.optOnlineTagTranslate.checked;
    void saveSettings(state.settings);
    if (state.settings.enableOnlineTagTranslate && state.settings.displayLangMode !== 'en') {
      void ensureMissingTranslations();
    }
    showToast(
      state.settings.enableOnlineTagTranslate
        ? '미등록 단부루 태그의 온라인 보조 번역을 켰습니다.'
        : '오프라인 사전 번역만 사용합니다.',
    );
  });
  dom.btnResetToggles.addEventListener('click', () => {
    state.disabledTags.clear();
    state.includedOverrides.clear();
    state.disabledVlmIds.clear();
    state.vlmItemWeights.clear();
    state.openVlmDrawerId = null;
    renderTagsAndFooter();
    showToast('선택 상태와 개별 가중치를 기본으로 복원했습니다.');
  });

  dom.btnSendRemix.addEventListener('click', async () => {
    if (!remixController) return;
    const activeTags = getActiveTagList();
    const packAvailable =
      state.tagPackAvailable === true ||
      (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
    const groups = buildCopyGroups(activeTags, state.settings, state.disabledTags, {
      classifications: packAvailable ? state.classifications : undefined,
      packAvailable,
      includedNames: state.includedOverrides,
    });
    const enabledVlmEntries = getEnabledWeightedVlmEntries();
    const text = buildCombinedCopyText(
      groups,
      enabledVlmEntries,
      state.settings,
      getEffectiveVlmStyle(),
      state.vlmSettings.weight,
      state.settings.vlmLineBreakMode,
    );
    const selectedTags = groups.flatMap((g) => g.tags.map((t) => t.name));
    if (selectedTags.length === 0 && enabledVlmEntries.length === 0) return;

    const sourceKind =
      state.booruResult && (!state.aiRawTags || state.compareView === 'booru')
        ? 'booru'
        : 'ai';
    const sourceMeta = state.booruResult
      ? `${SITE_LABELS[state.booruResult.site] ?? state.booruResult.site}${
          state.booruResult.postId ? ` #${state.booruResult.postId}` : ''
        }`
      : state.loadedModel?.label ?? '로컬 이미지';

    const enabledVlmItems = (state.vlmResult?.items ?? []).filter(
      (item) => !state.disabledVlmIds.has(item.id),
    );
    try {
      const card = await remixController.addCardFromSnapshot({
        tags: selectedTags,
        v5Details: enabledVlmItems.map((item) => ({
          id: item.id,
          category: item.category,
          text: item.text,
          ko: item.ko,
        })),
        rawText: text,
        sourceKind,
        sourceMeta,
        imageDataUrl: state.currentImageDataUrl,
      });
      if (remixController.isUsingMemoryFallback()) {
        showToast(
          `"${card.title}" 카드를 임시 메모리에 추가했습니다 (로컬 DB 미연결 — 패널을 닫으면 유지되지 않음).`,
        );
      } else {
        showToast(`리믹스 보관함에 "${card.title}" 카드를 추가했습니다.`);
      }
    } catch (err) {
      showBanner('error', err instanceof Error ? err.message : String(err));
    }
  });

  let copyBtnTimer: number | null = null;
  dom.btnCopy.addEventListener('click', async () => {
    const activeTags = getActiveTagList();
    const packAvailable =
      state.tagPackAvailable === true ||
      (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
    const groups = buildCopyGroups(activeTags, state.settings, state.disabledTags, {
      classifications: packAvailable ? state.classifications : undefined,
      packAvailable,
      includedNames: state.includedOverrides,
    });
    const text = buildCombinedCopyText(
      groups,
      getEnabledWeightedVlmEntries(),
      state.settings,
      getEffectiveVlmStyle(),
      state.vlmSettings.weight,
      state.settings.vlmLineBreakMode,
    );
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      dom.btnCopy.textContent = '✓ 복사됨';
      dom.btnCopy.classList.add('is-copied');
      if (copyBtnTimer !== null) window.clearTimeout(copyBtnTimer);
      copyBtnTimer = window.setTimeout(() => {
        dom.btnCopy.textContent = '태그 복사';
        dom.btnCopy.classList.remove('is-copied');
      }, 1200);
      showToast('클립보드에 복사했습니다.');
    } catch {
      showBanner('error', '클립보드 복사에 실패했습니다. 미리보기 텍스트를 직접 복사해 주세요.');
    }
  });

  // 복사 프롬프트 창 세로 드래그 높이 조절 + 더블클릭 기본 높이 복원
  let resizeStartY = 0;
  let resizeStartHeight = PREVIEW_HEIGHT_DEFAULT;
  let isResizingPreview = false;

  dom.copyResizeHandle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    isResizingPreview = true;
    resizeStartY = ev.clientY;
    resizeStartHeight = dom.copyPreview.getBoundingClientRect().height || state.settings.previewHeight;
    dom.copyResizeHandle.classList.add('is-dragging');
    dom.copyResizeHandle.setPointerCapture(ev.pointerId);
  });

  dom.copyResizeHandle.addEventListener('pointermove', (ev) => {
    if (!isResizingPreview) return;
    const nextHeight = clampPreviewHeight(resizeStartHeight + (ev.clientY - resizeStartY));
    state.settings.previewHeight = nextHeight;
    applyPreviewHeight(nextHeight);
  });

  const finishPreviewResize = (ev: PointerEvent) => {
    if (!isResizingPreview) return;
    isResizingPreview = false;
    dom.copyResizeHandle.classList.remove('is-dragging');
    if (dom.copyResizeHandle.hasPointerCapture(ev.pointerId)) {
      dom.copyResizeHandle.releasePointerCapture(ev.pointerId);
    }
    void saveSettings(state.settings);
  };

  dom.copyResizeHandle.addEventListener('pointerup', finishPreviewResize);
  dom.copyResizeHandle.addEventListener('pointercancel', finishPreviewResize);

  dom.copyResizeHandle.addEventListener('dblclick', () => {
    state.settings.previewHeight = PREVIEW_HEIGHT_DEFAULT;
    applyPreviewHeight(PREVIEW_HEIGHT_DEFAULT);
    void saveSettings(state.settings);
    showToast('프롬프트 창 높이를 기본값으로 복원했습니다.');
  });

  const stepUiFontScale = (delta: number) => {
    const next = clampUiFontScale(state.settings.uiFontScale + delta);
    if (next === state.settings.uiFontScale) return;
    state.settings.uiFontScale = next;
    applyTypographySettings();
    void saveSettings(state.settings);
  };

  dom.btnUiFontDec.addEventListener('click', () => stepUiFontScale(-UI_FONT_SCALE_STEP));
  dom.btnUiFontInc.addEventListener('click', () => stepUiFontScale(UI_FONT_SCALE_STEP));
  dom.btnUiFontReset.addEventListener('click', () => {
    if (state.settings.uiFontScale === UI_FONT_SCALE_DEFAULT) return;
    state.settings.uiFontScale = UI_FONT_SCALE_DEFAULT;
    applyTypographySettings();
    void saveSettings(state.settings);
    showToast(`전체 UI 글자 크기를 표준(${UI_FONT_SCALE_DEFAULT}%)으로 복원했습니다.`);
  });

  const stepPromptFontSize = (delta: number) => {
    const current = resolvePromptFontSize(state.settings.uiFontScale, state.settings.promptFontSize);
    const next = clampPromptFontSize(current + delta);
    if (next === null || (state.settings.promptFontSize !== null && next === state.settings.promptFontSize)) {
      return;
    }
    state.settings.promptFontSize = next;
    applyTypographySettings();
    void saveSettings(state.settings);
  };

  dom.btnPromptFontDec.addEventListener('click', () => stepPromptFontSize(-PROMPT_FONT_SIZE_STEP));
  dom.btnPromptFontInc.addEventListener('click', () => stepPromptFontSize(PROMPT_FONT_SIZE_STEP));
  dom.btnPromptFontReset.addEventListener('click', () => {
    if (state.settings.promptFontSize === null) return;
    state.settings.promptFontSize = null;
    applyTypographySettings();
    void saveSettings(state.settings);
    showToast(
      `복사 프롬프트 글자 크기를 UI 연동(기본 ${formatPromptFontPx(PROMPT_FONT_SIZE_DEFAULT)})으로 복원했습니다.`,
    );
  });

  dom.optPageQuickCopy.addEventListener('change', () => {
    state.settings.showPageQuickCopy = dom.optPageQuickCopy.checked;
    void saveSettings(state.settings);
    showToast(
      state.settings.showPageQuickCopy
        ? 'Booru 페이지 퀵 복사 버튼을 표시합니다.'
        : 'Booru 페이지 퀵 복사 버튼을 숨깁니다.',
    );
  });

  dom.optGelbooruSearchBar.addEventListener('change', () => {
    state.settings.showGelbooruSearchBar = dom.optGelbooruSearchBar.checked;
    void saveSettings(state.settings);
    showToast(
      state.settings.showGelbooruSearchBar
        ? 'Gelbooru 검색 퀵 필터 바를 표시합니다.'
        : 'Gelbooru 검색 퀵 필터 바를 숨깁니다.',
    );
  });

  dom.selectContextMenuMode.addEventListener('change', () => {
    state.settings.imageContextMenuMode = dom.selectContextMenuMode.value as ImageContextMenuMode;
    void saveSettings(state.settings);
    const label =
      state.settings.imageContextMenuMode === 'quick-copy'
        ? '우클릭 1뎁스: 태그 바로 복사만 표시'
        : state.settings.imageContextMenuMode === 'sidepanel'
          ? '우클릭 1뎁스: 사이드 패널 상세 추출만 표시'
          : '우클릭 하위 메뉴: 두 항목 모두 표시';
    showToast(label);
  });

  dom.selectPreset.addEventListener('change', () => {
    state.settings.selectedPresetId = dom.selectPreset.value;
    void saveSettings(state.settings);
    updatePresetStatusLine();
  });

  dom.selectBackend.addEventListener('change', () => {
    state.settings.preferredBackend = dom.selectBackend.value as ExecutionBackend;
    void saveSettings(state.settings);
  });

  dom.selectCustomPreprocess.addEventListener('change', () => {
    state.settings.customPreprocess = dom.selectCustomPreprocess.value as PreprocessProfile;
    void saveSettings(state.settings);
  });

  dom.btnLoadPreset.addEventListener('click', () => void loadSelectedPreset(true));
  dom.btnCancelDownload.addEventListener('click', () => {
    state.downloadAbort?.abort();
  });

  dom.btnDeleteCache.addEventListener('click', async () => {
    const preset = getCurrentPreset();
    await deleteCachedPreset(preset.id);
    if (state.loadedModel?.id === preset.id && state.loadedModel.source === 'opfs') {
      await workerClient.unloadModel();
      state.loadedModel = null;
      state.loadedPreferredBackend = null;
      updateBackendBadge();
    }
    await refreshPresetAvailability();
    showToast(`${preset.label} 캐시를 삭제했습니다.`);
  });

  dom.btnLoadLocal.addEventListener('click', async () => {
    if (state.activeModelLoadPromise) return;
    const onnxFile = dom.inputLocalOnnx.files?.[0];
    const csvFile = dom.inputLocalCsv.files?.[0];
    if (!onnxFile || !csvFile) {
      showBanner('warn', '.onnx 파일과 selected_tags.csv 파일을 모두 선택해 주세요.');
      return;
    }

    const job = (async (): Promise<boolean> => {
      dom.btnLoadLocal.disabled = true;
      renderTargetCard();
      showBanner('info', `로컬 모델(${onnxFile.name}) 로딩 중...`);
      try {
        const payload = await readLocalModelFiles(onnxFile, csvFile);
        const backendAtLoad = state.settings.preferredBackend;
        const { info, warning } = await workerClient.loadModel({
          modelId: payload.id,
          label: payload.label,
          source: 'local',
          preprocess: state.settings.customPreprocess,
          preferredBackend: backendAtLoad,
          modelBytes: payload.modelBytes,
          tagsCsv: payload.tagsCsv,
        });
        state.loadedModel = info;
        state.loadedPreferredBackend = backendAtLoad;
        updateBackendBadge();
        showBanner(warning ? 'warn' : null, warning ?? '');
        showToast(`로컬 모델 로드 완료 (${info.backend.toUpperCase()})`);
        return true;
      } catch (err) {
        showBanner(
          'error',
          `로컬 모델 로드 실패: ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      } finally {
        dom.btnLoadLocal.disabled = false;
        state.activeModelLoadPromise = null;
        renderTargetCard();
      }
    })();

    state.activeModelLoadPromise = job;
    await job;
  });

  dom.btnSaveBlacklist.addEventListener('click', async () => {
    state.settings.blacklist = parseBlacklistInput(dom.textareaBlacklist.value);
    syncBlacklistUi();
    await saveSettings(state.settings);
    renderTagsAndFooter();
    showToast(`블랙리스트 ${state.settings.blacklist.length}개 저장 완료`);
  });

  // VLM 심층 보강 설정 이벤트
  dom.selectVlmProvider.addEventListener('change', () => {
    const prevProvider = state.vlmSettings.activeProvider;
    // 미저장 편집값은 임시 드래프트로만 보관해 URL과 API 키의 영속 저장 불일치를 원천 차단한다.
    captureVlmProfileDraft(prevProvider);
    cancelPendingVlmSettingsRequests();
    const nextProvider = dom.selectVlmProvider.value as VlmProviderId;
    state.vlmSettings.activeProvider = nextProvider;
    fillVlmProfileInputs(nextProvider);
    dom.vlmTestStatus.classList.add('is-hidden');
    updateVlmStatusPillsAndHints();
    renderTargetCard();
    remixController?.syncExternalState();
    void patchVlmPreferences({ activeProvider: nextProvider });
  });

  const handleVlmProfileInputEdit = () => {
    cancelPendingVlmSettingsRequests();
    dom.vlmTestStatus.classList.add('is-hidden');
  };

  dom.inputVlmBaseUrl.addEventListener('input', () => {
    updateVlmHttpWarning();
    handleVlmProfileInputEdit();
  });
  dom.inputVlmModel.addEventListener('input', handleVlmProfileInputEdit);
  dom.inputVlmApiKey.addEventListener('input', handleVlmProfileInputEdit);

  dom.btnVlmToggleKey.addEventListener('click', () => {
    const revealing = dom.inputVlmApiKey.type === 'password';
    dom.inputVlmApiKey.type = revealing ? 'text' : 'password';
    dom.btnVlmToggleKey.textContent = revealing ? '숨김' : '보기';
  });

  dom.btnVlmClearKey.addEventListener('click', async () => {
    const activeId = state.vlmSettings.activeProvider;
    cancelPendingVlmSettingsRequests();
    dom.inputVlmApiKey.value = '';
    dom.vlmTestStatus.classList.add('is-hidden');
    delete state.vlmSecrets[activeId];
    delete state.vlmDraftSecrets[activeId];
    const latestSecrets = await loadVlmSecrets();
    delete latestSecrets[activeId];
    await saveVlmSecrets(latestSecrets);
    state.vlmSecrets = latestSecrets;
    renderVlmProviderOptions();
    updateVlmStatusPillsAndHints();
    renderTargetCard();
    remixController?.syncExternalState();
    showToast(`${VLM_PROVIDER_METAS[activeId].shortLabel} API 키를 삭제했습니다.`);
  });

  dom.btnVlmSave.addEventListener('click', async () => {
    const activeId = state.vlmSettings.activeProvider;
    const rawUrl = dom.inputVlmBaseUrl.value.trim();
    const normalizedUrl = rawUrl ? normalizeVlmBaseUrl(rawUrl) : '';
    if (rawUrl && !normalizedUrl) {
      dom.vlmTestStatus.textContent =
        '올바른 http:// 또는 https:// Base URL을 입력해 주세요 (쿼리·프래그먼트·자격증명 금지).';
      dom.vlmTestStatus.classList.remove('is-hidden');
      return;
    }

    const modelVal = dom.inputVlmModel.value.trim();
    const keyVal = dom.inputVlmApiKey.value.trim();
    const customVal = dom.textareaVlmCustom.value.slice(0, 600);

    // 최신 저장값을 읽어 해당 프로바이더 1건의 URL·모델·키만 단일 원자 저장한다.
    const saved = await saveVlmProviderAtomic({
      providerId: activeId,
      profile: { baseUrl: normalizedUrl || '', model: modelVal },
      apiKey: keyVal,
      customInstruction: customVal,
    });
    state.vlmSettings = {
      ...saved.settings,
      activeProvider: state.vlmSettings.activeProvider,
    };
    state.vlmSecrets = saved.secrets;
    delete state.vlmDraftProfiles[activeId];
    delete state.vlmDraftSecrets[activeId];
    // 이전 VLM 거절 폴백 배너만 정확히 정리해 원격 변경 주소를 오호출하지 않도록 한다.
    if (state.hasVlmRefusalBanner) {
      showBanner(null);
    }

    renderVlmProviderOptions();
    updateVlmStatusPillsAndHints();
    renderTargetCard();
    remixController?.syncExternalState();
    if (state.vlmSettings.activeProvider === activeId) {
      dom.inputVlmBaseUrl.value = state.vlmSettings.profiles[activeId].baseUrl;
      dom.vlmTestStatus.textContent = `${VLM_PROVIDER_METAS[activeId].shortLabel} 설정을 저장했습니다.`;
      dom.vlmTestStatus.classList.remove('is-hidden');
    }
    showToast('VLM 설정을 저장했습니다.');
  });

  dom.btnVlmFetchModels.addEventListener('click', async () => {
    const activeId = state.vlmSettings.activeProvider;
    const reqUrl = dom.inputVlmBaseUrl.value.trim();
    const seq = ++state.vlmModelsSeq;
    state.vlmModelsAbort?.abort();
    const controller = new AbortController();
    state.vlmModelsAbort = controller;

    dom.btnVlmFetchModels.disabled = true;
    dom.vlmTestStatus.textContent = '사용 가능한 모델 목록을 조회 중...';
    dom.vlmTestStatus.classList.remove('is-hidden');
    try {
      const models = await listVlmModels({
        provider: activeId,
        baseUrl: reqUrl,
        apiKey: dom.inputVlmApiKey.value.trim(),
        signal: controller.signal,
      });
      if (
        seq !== state.vlmModelsSeq ||
        activeId !== state.vlmSettings.activeProvider ||
        reqUrl !== dom.inputVlmBaseUrl.value.trim()
      ) {
        return;
      }
      if (models.length === 0) {
        dom.selectVlmModelList.classList.add('is-hidden');
        dom.vlmTestStatus.textContent = '조회된 모델이 없습니다. 모델 ID를 직접 입력해 주세요.';
        return;
      }
      dom.selectVlmModelList.replaceChildren();
      const head = document.createElement('option');
      head.value = '';
      head.textContent = `조회된 모델 ${models.length}개 중 선택...`;
      dom.selectVlmModelList.appendChild(head);
      for (const m of models.slice(0, 120)) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        dom.selectVlmModelList.appendChild(opt);
      }
      dom.selectVlmModelList.classList.remove('is-hidden');
      dom.vlmTestStatus.textContent = `모델 ${models.length}개를 불러왔습니다. 목록에서 선택 후 저장하세요.`;
    } catch (err) {
      if (seq !== state.vlmModelsSeq || activeId !== state.vlmSettings.activeProvider) return;
      if (err instanceof VlmError && err.code === 'aborted') return;
      const msg = err instanceof Error ? err.message : String(err);
      dom.vlmTestStatus.textContent = `모델 목록 조회 실패: ${msg}`;
    } finally {
      if (state.vlmModelsAbort === controller) {
        state.vlmModelsAbort = null;
      }
      if (seq === state.vlmModelsSeq) {
        dom.btnVlmFetchModels.disabled = false;
      }
    }
  });

  dom.selectVlmModelList.addEventListener('change', () => {
    const picked = dom.selectVlmModelList.value.trim();
    if (!picked) return;
    dom.inputVlmModel.value = picked;
    showToast(`모델 선택됨: ${picked} (저장 버튼을 눌러 확정하세요)`);
  });

  dom.btnVlmTest.addEventListener('click', async () => {
    const activeId = state.vlmSettings.activeProvider;
    const reqUrl = dom.inputVlmBaseUrl.value.trim();
    const reqModel = dom.inputVlmModel.value.trim();
    const seq = ++state.vlmTestSeq;
    state.vlmTestAbort?.abort();
    const controller = new AbortController();
    state.vlmTestAbort = controller;

    dom.btnVlmTest.disabled = true;
    dom.vlmTestStatus.textContent = `${VLM_PROVIDER_METAS[activeId].shortLabel} 연결을 테스트 중...`;
    dom.vlmTestStatus.classList.remove('is-hidden');
    try {
      const res = await testVlmConnection({
        provider: activeId,
        baseUrl: reqUrl,
        model: reqModel,
        apiKey: dom.inputVlmApiKey.value.trim(),
        signal: controller.signal,
      });
      if (
        seq !== state.vlmTestSeq ||
        activeId !== state.vlmSettings.activeProvider ||
        reqUrl !== dom.inputVlmBaseUrl.value.trim()
      ) {
        return;
      }
      dom.vlmTestStatus.textContent = `연결 성공! (${res.model} · ${res.elapsedMs}ms)`;
      showToast('VLM 연결 테스트 성공!');
    } catch (err) {
      if (seq !== state.vlmTestSeq || activeId !== state.vlmSettings.activeProvider) return;
      if (err instanceof VlmError && err.code === 'aborted') return;
      const msg = err instanceof Error ? err.message : String(err);
      dom.vlmTestStatus.textContent = `연결 실패: ${msg}`;
    } finally {
      if (state.vlmTestAbort === controller) {
        state.vlmTestAbort = null;
      }
      if (seq === state.vlmTestSeq) {
        dom.btnVlmTest.disabled = false;
      }
    }
  });

  dom.selectVlmStyle.addEventListener('change', () => {
    state.vlmSettings.style = dom.selectVlmStyle.value as VlmStyle;
    void patchVlmPreferences({ style: state.vlmSettings.style });
  });

  dom.selectVlmDepth.addEventListener('change', () => {
    state.vlmSettings.depth = dom.selectVlmDepth.value as VlmDepth;
    void patchVlmPreferences({ depth: state.vlmSettings.depth });
  });

  dom.selectVlmMaxDim.addEventListener('change', () => {
    state.vlmSettings.maxDimension = Number(dom.selectVlmMaxDim.value) as VlmMaxDimension;
    void patchVlmPreferences({ maxDimension: state.vlmSettings.maxDimension });
  });

  dom.selectVlmReasoning.addEventListener('change', () => {
    state.vlmSettings.reasoningEffort = dom.selectVlmReasoning.value as VlmReasoningEffort;
    void patchVlmPreferences({ reasoningEffort: state.vlmSettings.reasoningEffort });
  });

  dom.optVlmIncludeKo.addEventListener('change', () => {
    state.vlmSettings.includeKorean = dom.optVlmIncludeKo.checked;
    void patchVlmPreferences({ includeKorean: state.vlmSettings.includeKorean });
    showToast(
      state.vlmSettings.includeKorean
        ? 'V5 보강 생성 시 한글 번역을 함께 수신합니다.'
        : 'V5 보강 생성 시 영문만 수신합니다 (토큰 절약).',
    );
  });

  dom.textareaVlmCustom.addEventListener('change', () => {
    state.vlmSettings.customInstruction = dom.textareaVlmCustom.value.slice(0, 600);
    void patchVlmPreferences({ customInstruction: state.vlmSettings.customInstruction });
  });

  // 다른 창에서 VLM 설정/시크릿이 변경된 경우 현재 창의 활성 폼 프로바이더는 유지하며 상태·옵션 DOM을 안전하게 동기화
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      let changed = false;
      let weightChanged = false;
      if (changes[STORAGE_KEYS.VLM_SETTINGS]) {
        const currentActive = state.vlmSettings.activeProvider;
        const prevWeight = state.vlmSettings.weight;
        const incoming = mergeVlmSettings(
          changes[STORAGE_KEYS.VLM_SETTINGS].newValue as Partial<VlmSettings> | undefined,
        );
        state.vlmSettings = {
          ...incoming,
          activeProvider: currentActive,
        };
        dom.selectVlmStyle.value = state.vlmSettings.style;
        dom.selectVlmDepth.value = state.vlmSettings.depth;
        dom.selectVlmMaxDim.value = String(state.vlmSettings.maxDimension);
        dom.selectVlmReasoning.value = state.vlmSettings.reasoningEffort;
        dom.optVlmIncludeKo.checked = state.vlmSettings.includeKorean;
        syncVlmWeightUi();
        if (document.activeElement !== dom.textareaVlmCustom) {
          dom.textareaVlmCustom.value = state.vlmSettings.customInstruction;
        }
        weightChanged = prevWeight !== state.vlmSettings.weight;
        changed = true;
      }
      if (changes[STORAGE_KEYS.VLM_SECRETS]) {
        state.vlmSecrets = mergeVlmSecrets(
          changes[STORAGE_KEYS.VLM_SECRETS].newValue as VlmSecrets | undefined,
        );
        changed = true;
      }
      if (
        changes[STORAGE_KEYS.REMIX_PREFS] ||
        changes[STORAGE_KEYS.REMIX_RECIPES] ||
        changes[STORAGE_KEYS.REMIX_REF_IMAGES]
      ) {
        void remixController?.syncStorageChanges({
          prefsChanged: Boolean(changes[STORAGE_KEYS.REMIX_PREFS]),
          recipesChanged: Boolean(changes[STORAGE_KEYS.REMIX_RECIPES]),
          refImagesChanged: Boolean(changes[STORAGE_KEYS.REMIX_REF_IMAGES]),
        });
      }
      if (changed) {
        renderVlmProviderOptions();
        updateVlmStatusPillsAndHints();
        renderTargetCard();
        remixController?.syncExternalState();
        if (weightChanged) {
          renderTagsAndFooter();
        }
      }
    });
  }

  dom.btnUpdateBadge.addEventListener('click', () => {
    openModelSettingsSection('update');
  });

  dom.btnCheckUpdate.addEventListener('click', () => {
    void runUpdateCheck(true);
  });

  dom.btnOpenRelease.addEventListener('click', () => {
    const targetUrl = isAllowedReleaseUrl(state.latestReleaseUrl)
      ? state.latestReleaseUrl
      : RELEASES_PAGE_URL;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url: targetUrl });
    } else {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  });

  // Service Worker 브로드캐스트 수신 (자기 창만 처리, 소비 성공 시에만 실행)
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
      // 컨텍스트 메뉴 '태그 바로 복사' 시 해당 창의 열려 있는 패널 모델을 재사용 (VRAM 2중 점유 방지)
      if (message.type === 'PANEL_QUICK_INFER' && message.target === 'sidepanel') {
        // Content Script 위조 차단 + 다른 창의 패널은 응답하지 않아 다중 창 충돌 원천 방지
        if (sender.tab || (sender.id && sender.id !== chrome.runtime.id)) {
          return false;
        }
        if (state.currentWindowId !== message.windowId) {
          return false;
        }

        void (async () => {
          try {
            // 이 창에서 모델 로딩이 진행 중이면 완료를 기다려 재사용한다 (Offscreen 중복 로드 방지)
            if (state.activeModelLoadPromise) {
              await state.activeModelLoadPromise;
            }
            const model = state.loadedModel;
            const isCustomLocalFile =
              Boolean(model) && model!.source === 'local' && model!.id.startsWith('local:');
            const matchesModel =
              Boolean(model) &&
              (isCustomLocalFile || model!.id === message.presetId) &&
              state.loadedPreferredBackend === message.preferredBackend;
            if (!matchesModel) {
              sendResponse({
                ok: false,
                code: 'MODEL_NOT_READY',
              } satisfies QuickInferResponse);
              return;
            }

            // InferenceWorkerClient는 내부 taskQueue로 직렬화되므로 진행 중인 패널 추론 뒤 안전하게 실행된다
            const result = await workerClient.runInference(message.dataUrl, 0.05);
            sendResponse({
              ok: true,
              tags: result.tags,
              elapsedMs: result.elapsedMs,
              backend: result.backend,
            } satisfies QuickInferResponse);
          } catch (err) {
            sendResponse({
              ok: false,
              code: 'INFER_FAILED',
              error: err instanceof Error ? err.message : String(err),
            } satisfies QuickInferResponse);
          }
        })();
        return true;
      }

      if (message.type === 'PENDING_ACTION_READY') {
        if (
          state.currentWindowId !== undefined &&
          message.action.windowId !== state.currentWindowId
        ) {
          return false;
        }
        void (async () => {
          const res = (await chrome.runtime.sendMessage({
            type: 'CONSUME_PENDING_ACTION',
            windowId: state.currentWindowId,
          } satisfies RuntimeMessage)) as { ok?: boolean; action?: PendingAction | null };
          // 이미 다른 경로(init 등)가 소비해 null이면 중복 실행하지 않는다.
          if (res?.action) {
            await handlePendingAction(res.action);
          }
        })();
      } else if (message.type === 'ACTIVE_TAB_CHANGED') {
        if (
          state.currentWindowId !== undefined &&
          message.windowId !== state.currentWindowId
        ) {
          return false;
        }
        void inspectCurrentTab();
      }
      return false;
    });
  }
}

async function init(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.windows?.getCurrent) {
    try {
      const win = await chrome.windows.getCurrent();
      state.currentWindowId = win.id;
    } catch {
      state.currentWindowId = undefined;
    }
  }

  const [loadedSettings, loadedVlmSettings, loadedVlmSecrets] = await Promise.all([
    loadSettings(),
    loadVlmSettings(),
    loadVlmSecrets(),
    loadOnlineTagKoCache(),
  ]);
  state.settings = loadedSettings;
  state.vlmSettings = loadedVlmSettings;
  state.vlmSecrets = loadedVlmSecrets;
  syncSettingsControls();
  syncVlmSettingsUi();
  syncLocalModelFoldUi();
  const isDemo = new URLSearchParams(location.search).get('demo') === '1';
  remixController = new RemixPanelController({
    container: dom.panels.remix,
    tabButton: dom.tabBtnRemix,
    tabBadge: dom.remixTabCount,
    navTabsRoot: dom.navTabsRoot,
    optShowRemixTab: dom.optShowRemixTab,
    getVlmSettings: () => state.vlmSettings,
    getVlmSecrets: () => state.vlmSecrets,
    getFormatOptions: () => ({
      escapeParens: state.settings.escapeParens,
      trailingComma: state.settings.trailingComma,
    }),
    getClassifications: () => state.classifications,
    classifyMissingTags: async (tags) => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage && tags.length > 0) {
        try {
          const res = (await chrome.runtime.sendMessage({
            type: 'CLASSIFY_TAGS',
            tags: tags.map((t) => ({ name: t.name, category: t.category })),
          } satisfies RuntimeMessage)) as ClassifyTagsResponse | undefined;
          if (res?.ok && res.classifications) {
            Object.assign(state.classifications, res.classifications);
          }
        } catch {
          // 분류 실패 시 기존 맵 유지
        }
      }
      return state.classifications;
    },
    getCategoryHints: () => {
      const hints = new Map<string, TagCategory>();
      for (const t of getActiveTagList()) {
        hints.set(normalizeTagName(t.name), t.category);
      }
      return hints;
    },
    onOpenVlmSettings: () => openVlmSettingsSection(),
    onOpenFullPage: () => {
      if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
        void chrome.tabs.create({ url: chrome.runtime.getURL('remix/remix.html') });
      } else {
        const suffix = isDemo ? '?demo=1&mode=advanced' : '';
        window.open(`../remix/remix.html${suffix}`, '_blank', 'noopener,noreferrer');
      }
    },
    onShowToast: (msg) => showToast(msg),
    onTabHiddenWhileActive: () => {
      if (state.activeTab === 'remix') {
        switchTab('tags');
      }
    },
    isDemoMode: isDemo,
  });

  bindEvents();
  try {
    await remixController.init();
  } catch {
    // 리믹스 확장팩 초기화 오류가 기본 태그 추출 흐름을 막지 않도록 격리
  }
  updateBackendBadge();
  dom.currentVersionPill.textContent = `v${getInstalledVersion()}`;

  const openParam = new URLSearchParams(location.search).get('open');
  if (openParam === 'vlm') {
    openModelSettingsSection('vlm-settings');
  }

  if (loadDemoPreviewIfRequested()) {
    const demoParams = new URLSearchParams(location.search);
    const demoMode = demoParams.get('mode') === 'advanced' ? 'advanced' : 'simple';
    await remixController.seedDemoData({ mode: demoMode });
    if (demoParams.get('tab') === 'remix') {
      switchTab('remix');
    }
    dom.updateStatusLine.textContent = `최신 버전을 사용 중입니다 (v${getInstalledVersion()}).`;
    void refreshPresetAvailability();
    return;
  }

  await refreshPresetAvailability();

  // 비차단 백그라운드 업데이트 확인 (12시간 캐시)
  void runUpdateCheck(false);

  // 우클릭으로 패널이 방금 열렸다면 자기 창의 대기 액션을 우선 소비
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    const res = (await chrome.runtime.sendMessage({
      type: 'CONSUME_PENDING_ACTION',
      windowId: state.currentWindowId,
    } satisfies RuntimeMessage)) as { ok?: boolean; action?: PendingAction | null };
    if (res?.action) {
      await handlePendingAction(res.action);
      return;
    }
  }

  // 대기 중 리스너가 이미 우클릭 액션을 처리했다면 현재 탭 감지로 덮어쓰지 않음
  if (state.pendingActionHandled) {
    return;
  }

  await inspectCurrentTab();
  renderTargetCard();
  renderTagsAndFooter();
}

void init();
