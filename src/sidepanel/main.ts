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
  RELEASES_PAGE_URL,
  SEMANTIC_LAYOUT_SECTION_COLORS,
  SEMANTIC_LAYOUT_SECTION_LABELS,
  SEMANTIC_LAYOUT_SECTION_ORDER,
  SEMANTIC_LAYOUT_SECTION_RGB,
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
import { clampPreviewHeight, loadSettings, saveSettings } from '../shared/storage';
import {
  checkForUpdate,
  getInstalledVersion,
  isAllowedReleaseUrl,
  type UpdateCheckResult,
} from '../shared/update-check';
import {
  buildBlacklistSet,
  buildCopyGroups,
  buildCopyText,
  compareBooruAndAiTags,
  formatSingleTag,
  normalizeTagName,
  parseBlacklistInput,
  selectDisplayTags,
  type CopyOutputGroup,
} from '../shared/tag-format';
import type {
  BooruExtractResult,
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
} from '../shared/types';

type ActiveTabName = 'tags' | 'scan' | 'model';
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

const state = {
  settings: structuredClone(DEFAULT_SETTINGS) as FormatSettings,
  activeTab: 'tags' as ActiveTabName,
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

  navTabs: Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-tab')),
  panels: {
    tags: el<HTMLElement>('panel-tags'),
    scan: el<HTMLElement>('panel-scan'),
    model: el<HTMLElement>('panel-model'),
  },

  targetCard: el<HTMLElement>('target-card'),
  targetEmpty: el<HTMLDivElement>('target-empty'),
  targetLoaded: el<HTMLDivElement>('target-loaded'),
  targetThumb: el<HTMLImageElement>('target-thumb'),
  sourcePill: el<HTMLSpanElement>('source-pill'),
  timingMeta: el<HTMLSpanElement>('timing-meta'),
  targetCaption: el<HTMLDivElement>('target-caption'),
  btnRunAi: el<HTMLButtonElement>('btn-run-ai'),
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
  sliderGeneral: el<HTMLInputElement>('slider-general'),
  valGeneral: el<HTMLSpanElement>('val-general'),
  sliderCharacter: el<HTMLInputElement>('slider-character'),
  valCharacter: el<HTMLSpanElement>('val-character'),

  presetBar: el<HTMLDivElement>('preset-bar'),
  categoryFilters: el<HTMLDivElement>('category-filters'),
  btnSyntaxNai: el<HTMLButtonElement>('btn-syntax-nai'),
  btnSyntaxLocal: el<HTMLButtonElement>('btn-syntax-local'),
  wrapDesignProps: el<HTMLLabelElement>('wrap-design-props'),
  optDesignProps: el<HTMLInputElement>('opt-design-props'),
  wrapLineBreak: el<HTMLLabelElement>('wrap-line-break'),
  optLineBreak: el<HTMLInputElement>('opt-line-break'),
  optComma: el<HTMLInputElement>('opt-comma'),
  wrapTrailingComma: el<HTMLLabelElement>('wrap-trailing-comma'),
  optTrailingComma: el<HTMLInputElement>('opt-trailing-comma'),
  optUnderscore: el<HTMLInputElement>('opt-underscore'),
  btnResetToggles: el<HTMLButtonElement>('btn-reset-toggles'),

  tagGroups: el<HTMLElement>('tag-groups'),
  copyBoxCard: el<HTMLElement>('copy-box-card'),
  copyPreview: el<HTMLDivElement>('copy-preview'),
  copyResizeHandle: el<HTMLDivElement>('copy-resize-handle'),
  copyCount: el<HTMLSpanElement>('copy-count'),
  btnCopy: el<HTMLButtonElement>('btn-copy'),
  optPageQuickCopy: el<HTMLInputElement>('opt-page-quick-copy'),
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

function showBanner(type: 'info' | 'warn' | 'error' | null, text = ''): void {
  if (!type || !text) {
    dom.banner.className = 'banner is-hidden';
    dom.banner.textContent = '';
    return;
  }
  dom.banner.className = `banner ${type}`;
  dom.banner.textContent = text;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
    return;
  }
  const isGpu = state.loadedModel.backend === 'webgpu';
  dom.backendBadge.className = `badge ${isGpu ? 'badge-gpu' : 'badge-wasm'}`;
  dom.backendBadge.textContent = isGpu ? 'WebGPU 준비됨' : 'WASM(CPU) 준비됨';
  dom.loadedModelPill.className = 'pill pill-ai';
  dom.loadedModelPill.textContent = `${state.loadedModel.label} · ${state.loadedModel.backend.toUpperCase()}`;
}

function renderUpdateStatus(result: UpdateCheckResult): void {
  dom.currentVersionPill.textContent = `v${result.currentVersion}`;
  state.latestReleaseUrl = isAllowedReleaseUrl(result.releaseUrl)
    ? result.releaseUrl
    : RELEASES_PAGE_URL;

  if (result.status === 'update-available' && result.latestVersion) {
    dom.btnUpdateBadge.textContent = `v${result.latestVersion} 업데이트`;
    dom.btnUpdateBadge.classList.remove('is-hidden');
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

  const nameSpan = document.createElement('span');
  nameSpan.textContent = formatSingleTag(tag.name, state.settings);
  chip.appendChild(nameSpan);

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

function renderCopyPreview(
  groups: readonly CopyOutputGroup[],
  placeholderText: string,
): void {
  dom.copyPreview.replaceChildren();
  if (groups.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'copy-preview-placeholder';
    empty.textContent = placeholderText;
    dom.copyPreview.appendChild(empty);
    return;
  }

  const isComma = state.settings.separator === 'comma';
  const tagJoiner = isComma ? ', ' : ' ';
  const trailing = isComma && state.settings.trailingComma ? ',' : '';

  if (state.settings.lineBreakByCategory) {
    groups.forEach((group, idx) => {
      const isLast = idx === groups.length - 1;
      const suffix = !isLast ? (isComma ? ',' : '') : trailing;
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
    return;
  }

  const wrap = document.createElement('div');
  wrap.className = 'preview-inline-wrap';
  groups.forEach((group, idx) => {
    const isLast = idx === groups.length - 1;
    const seg = document.createElement('span');
    seg.className = 'preview-seg';
    seg.style.setProperty('--grp-rgb', group.rgb);
    seg.title = `${group.label} (${group.formattedTags.length}개)`;
    seg.textContent =
      isLast && trailing
        ? `${group.formattedTags.join(tagJoiner)}${trailing}`
        : group.formattedTags.join(tagJoiner);
    wrap.appendChild(seg);

    if (!isLast) {
      const sep = document.createElement('span');
      sep.className = 'preview-sep';
      sep.textContent = tagJoiner;
      wrap.appendChild(sep);
    }
  });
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

  if (waitingForClassification) {
    dom.copyCount.textContent = '분류 중…';
    renderCopyPreview([], 'TagOrganizer 분류 팩으로 태그를 분류하는 중입니다...');
    dom.copyBoxCard.classList.remove('has-tags');
    dom.btnCopy.disabled = true;
    return;
  }

  const filterOpts = {
    classifications: packAvailable ? state.classifications : undefined,
    packAvailable,
    includedNames: state.includedOverrides,
  };
  const copyGroups = buildCopyGroups(activeTags, state.settings, state.disabledTags, filterOpts);
  const totalSelected = copyGroups.reduce((sum, g) => sum + g.tags.length, 0);
  dom.copyCount.textContent = `${totalSelected}개 선택`;
  renderCopyPreview(copyGroups, '복사할 태그가 없습니다.');
  dom.copyBoxCard.classList.toggle('has-tags', totalSelected > 0);
  dom.btnCopy.disabled = totalSelected === 0;
}

function applyPreviewHeight(heightPx: number): void {
  const clamped = clampPreviewHeight(heightPx);
  dom.copyPreview.style.height = `${clamped}px`;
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
  dom.optPageQuickCopy.checked = state.settings.showPageQuickCopy;
  dom.selectContextMenuMode.value = state.settings.imageContextMenuMode;
  applyPreviewHeight(state.settings.previewHeight);
  dom.selectBackend.value = state.settings.preferredBackend;
  dom.selectCustomPreprocess.value = state.settings.customPreprocess;
  syncBlacklistUi();
  renderCategoryFilterBar();
  syncPresetControlsUi();
}

function syncBlacklistUi(): void {
  dom.textareaBlacklist.value = state.settings.blacklist.join(', ');
  dom.blacklistCount.textContent = `${state.settings.blacklist.length}개 등록됨`;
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
  switchTab('model');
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
  dom.statusSubtitle.textContent = 'Danbooru 포스트 감지됨 (데모 미리보기)';
  updateBackendBadge();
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
    dom.targetCard.classList.add('is-dragover');
  });
  document.addEventListener('dragleave', (ev) => {
    if (ev.relatedTarget === null) {
      dom.targetCard.classList.remove('is-dragover');
    }
  });
  document.addEventListener('drop', (ev) => {
    ev.preventDefault();
    dom.targetCard.classList.remove('is-dragover');
    const files = Array.from(ev.dataTransfer?.files ?? []);
    const imgFile = files.find((f) => f.type.startsWith('image/'));
    if (imgFile) {
      void handleImageFileInput(imgFile);
    }
  });

  document.addEventListener('paste', (ev) => {
    const items = Array.from(ev.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    const file = imgItem?.getAsFile();
    if (file) {
      ev.preventDefault();
      void handleImageFileInput(file);
    }
  });

  dom.btnRunAi.addEventListener('click', () => void runAiOnCurrentTarget());

  for (const btn of dom.compareButtons) {
    btn.addEventListener('click', () => {
      state.compareView = (btn.dataset.view as CompareViewMode) || 'booru';
      renderTargetCard();
      renderTagsAndFooter();
      void ensureActiveTagsClassified();
    });
  }

  dom.sliderGeneral.addEventListener('input', () => {
    state.settings.generalThreshold = Number.parseFloat(dom.sliderGeneral.value);
    dom.valGeneral.textContent = state.settings.generalThreshold.toFixed(2);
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
  dom.btnResetToggles.addEventListener('click', () => {
    state.disabledTags.clear();
    state.includedOverrides.clear();
    renderTagsAndFooter();
    showToast('선택 상태를 프리셋 기본으로 복원했습니다.');
  });

  let copyBtnTimer: number | null = null;
  dom.btnCopy.addEventListener('click', async () => {
    const activeTags = getActiveTagList();
    const packAvailable =
      state.tagPackAvailable === true ||
      (state.tagPackAvailable === null && Object.keys(state.classifications).length > 0);
    const text = buildCopyText(activeTags, state.settings, state.disabledTags, {
      classifications: packAvailable ? state.classifications : undefined,
      packAvailable,
      includedNames: state.includedOverrides,
    });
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

  dom.optPageQuickCopy.addEventListener('change', () => {
    state.settings.showPageQuickCopy = dom.optPageQuickCopy.checked;
    void saveSettings(state.settings);
    showToast(
      state.settings.showPageQuickCopy
        ? 'Booru 페이지 퀵 복사 버튼을 표시합니다.'
        : 'Booru 페이지 퀵 복사 버튼을 숨깁니다.',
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

  dom.btnUpdateBadge.addEventListener('click', () => {
    switchTab('model');
    dom.updateCard.scrollIntoView({ behavior: 'smooth', block: 'end' });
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

  state.settings = await loadSettings();
  syncSettingsControls();
  bindEvents();
  updateBackendBadge();
  dom.currentVersionPill.textContent = `v${getInstalledVersion()}`;

  if (loadDemoPreviewIfRequested()) {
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
