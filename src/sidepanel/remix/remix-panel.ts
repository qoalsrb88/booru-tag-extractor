/**
 * 사이드패널 '리믹스' 확장팩 탭 UI 컨트롤러 (Phase 2 — 멀티 레퍼런스 · 3안 비교 · 칩 개별 토글 · 커스텀 프리셋 · 상세 Diff)
 * MV3 CSP 준수: 모든 DOM 렌더링은 createElement / textContent 기반 (innerHTML 금지).
 */
import {
  BUILTIN_REMIX_RECIPES,
  MAX_REMIX_CARDS_PER_RUN,
  MAX_REMIX_REFERENCE_IMAGES,
  QUICK_INSTRUCTION_SNIPPETS,
  REFERENCE_IMAGE_ROLE_LABELS,
  REMIX_CARD_ROLE_LABELS,
  REMIX_CONFLICT_POLICY_LABELS,
  REMIX_CREATIVITY_METAS,
  REMIX_CREATIVITY_ORDER,
  REMIX_OUTPUT_PROFILE_LABELS,
  REMIX_SLOT_LOCK_LABELS,
  REMIX_VARIANT_LABELS,
  REMIX_WEIGHT_LABELS,
  RemixEngine,
  buildFlatHistoryTree,
  commitHistoryNode,
  deleteHistorySubtree,
  exportRecipesJson,
  getVariantGroupNodes,
  importRecipesJsonWithReport,
  makeTagDisableId,
  resetOutputDisabledItems,
  sanitizeRemixRecipe,
  toggleHistoryNodeStar,
  toggleOutputItemDisabled,
  type HistoryNode,
  type MaterialCard,
  type ReferenceImageMeta,
  type ReferenceImageRole,
  type RemixCardRole,
  type RemixConflictPolicy,
  type RemixOutputFormatOptions,
  type RemixOutputProfile,
  type RemixRecipe,
  type RemixSlotLock,
  type RemixUiMode,
  type RemixWeightLevel,
  type SelectedCardInput,
} from '../../remix-core';
import {
  deriveCardTitle,
  prepareCardImageAssets,
  type ExtractSnapshotInput,
} from '../../remix/card-factory';
import {
  IndexedDbRemixStore,
  MemoryRemixStore,
  type ExtendedRemixStore,
  type StoredRemixAsset,
} from '../../remix/idb-store';
import {
  DEFAULT_REMIX_PREFS,
  appendReferenceImageMetas,
  deleteCustomRecipeById,
  loadCustomRecipes,
  loadReferenceImageMetas,
  loadRemixPrefs,
  mergeImportedCustomRecipes,
  pruneReferenceImageMetasByIds,
  removeReferenceImageMeta,
  saveRemixPrefs,
  updateReferenceImageRole,
  upsertCustomRecipe,
  type RemixPreferences,
} from '../../remix/prefs-storage';
import {
  REFERENCE_IMAGE_ROLES,
  assembleRunReferenceImages,
  countSelectedCardImages,
  countTotalReferenceImages,
  prepareReferenceImageAsset,
  readImageBlobAsDataUrl,
  remainingReferenceImageSlots,
} from '../../remix/reference-image';
import {
  BroadcastRemixSyncBus,
  type RemixSyncBusLike,
  type RemixSyncScope,
} from '../../remix/sync-bus';
import { createTagOrgSlotClassifier } from '../../remix/tagorg-classifier';
import { createVlmRemixTransport } from '../../remix/vlm-transport';
import type { TagCategory, TagClassificationMap, TagItem } from '../../shared/types';
import { isProviderConfigured } from '../../vlm/storage';
import {
  VLM_PROVIDER_METAS,
  VLM_PROVIDER_ORDER,
  type VlmProviderId,
  type VlmSecrets,
  type VlmSettings,
} from '../../vlm/types';

export interface RemixPanelHost {
  container: HTMLElement;
  /** 레이아웃 모드: 기본 'sidepanel'(420px 1컬럼) · 'workspace'(새 탭 풀사이즈 2~3컬럼) */
  layoutMode?: 'sidepanel' | 'workspace';
  tabButton?: HTMLButtonElement;
  tabBadge?: HTMLSpanElement;
  navTabsRoot?: HTMLElement;
  optShowRemixTab?: HTMLInputElement;
  getVlmSettings: () => VlmSettings;
  getVlmSecrets: () => VlmSecrets;
  getFormatOptions: () => RemixOutputFormatOptions;
  getClassifications: () => TagClassificationMap;
  classifyMissingTags?: (tags: TagItem[]) => Promise<TagClassificationMap>;
  getCategoryHints?: () => ReadonlyMap<string, TagCategory>;
  onOpenVlmSettings: () => void;
  onShowToast: (msg: string) => void;
  onTabHiddenWhileActive?: () => void;
  /** 사이드패널 툴바 '↗ 넓게 보기' 버튼 클릭 시 풀사이즈 워크스페이스 탭을 연다 */
  onOpenFullPage?: () => void;
  /** 보관함 재료 카드 개수가 바뀔 때 호스트(헤더 배지 등)에 알린다 */
  onCardsCountChange?: (count: number) => void;
  isDemoMode?: boolean;
  /** 테스트·커스텀 환경용 저장소 주입 (생략 시 기본 IndexedDB/Memory 선택) */
  storeOverride?: ExtendedRemixStore;
  /** 테스트용 다중 창 동기화 버스 주입 */
  syncBusOverride?: RemixSyncBusLike;
}

interface CardSelectionState {
  selected: boolean;
  role: RemixCardRole;
  weight: RemixWeightLevel;
  includeImage: boolean;
}

const CARD_ROLES: readonly RemixCardRole[] = [
  'all',
  'appearance',
  'outfit',
  'pose',
  'background',
  'style',
];
const WEIGHT_LEVELS: readonly RemixWeightLevel[] = ['low', 'normal', 'high'];
const SLOT_LOCKS: readonly RemixSlotLock[] = ['appearance', 'outfit', 'pose', 'lighting'];
const CONFLICT_POLICIES: readonly RemixConflictPolicy[] = [
  'primary-first',
  'harmonize',
  'creative-twist',
];
const OUTPUT_PROFILES: readonly RemixOutputProfile[] = [
  'novelai-v5-hybrid',
  'tags-only',
  'natural-prose',
];

const MAX_RECIPE_IMPORT_BYTES = 1024 * 1024;
/** 데모 모드에서 실제 base64 PNG 에셋 경로를 검증하기 위한 경량 1x1 PNG */
const DEMO_TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makeCardCode(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (index < letters.length) return letters[index];
  return `C${index + 1}`;
}

export class RemixPanelController {
  private readonly host: RemixPanelHost;
  private readonly layoutMode: 'sidepanel' | 'workspace';
  private readonly store: ExtendedRemixStore;
  private readonly engine: RemixEngine;
  private readonly syncBus: RemixSyncBusLike | null;
  private readonly ownsSyncBus: boolean;
  private unsubscribeSync: (() => void) | null = null;
  private reloadSeq = 0;

  private prefs: RemixPreferences = structuredClone(DEFAULT_REMIX_PREFS);
  private customRecipes: RemixRecipe[] = [];
  private cards: MaterialCard[] = [];
  private referenceImages: ReferenceImageMeta[] = [];
  private thumbUrlCache = new Map<string, string>();
  private selectionMap = new Map<string, CardSelectionState>();
  private history: HistoryNode[] = [];
  private activeNodeId: string | null = null;
  private forkParentNodeId: string | null = null;

  private instruction = '';
  private avoid = '';
  /** 직전에 프리셋으로 채워 넣은 기본 지시문/제외문 추적 (프리셋 전환 시 잔류 방지) */
  private lastAppliedDefaultInstruction = '';
  private lastAppliedDefaultAvoid = '';
  private providerOverride: VlmProviderId | undefined = undefined;

  private manualFormOpen = false;
  private manualTitleDraft = '';
  private manualTextDraft = '';

  private recipeFormOpen = false;
  private recipeNameDraft = '';
  private recipeDescDraft = '';

  /** 노드별 미저장 수동 편집 초안 보존 (노드 전환·응답 도착 시 편집 소실 방지) */
  private draftsByNodeId = new Map<string, string>();
  private resultTextDraft = '';
  private resultDirty = false;
  /** 결과 textarea 입력마다 증가시켜 비동기 저장 완료 시 새 편집 초안 덮어쓰기를 차단 */
  private editDraftSeq = 0;
  private chipSaving = false;
  private chipDrawerOpen = false;
  private simpleHistoryOpen = false;
  private starredOnly = false;
  private expandedDiffNodeIds = new Set<string>();

  private refAttachBusy = false;
  private refDragOver = false;
  private pasteHandler: ((ev: ClipboardEvent) => void) | null = null;

  private isRunning = false;
  private runSeq = 0;
  private runAbort: AbortController | null = null;
  /** 진행 중인 리믹스 요청의 분기 부모 노드 ID (대기 중 부모 삭제 시 요청 무효화용) */
  private activeRunForkParentId: string | null = null;
  private errorMessage: string | null = null;

  constructor(host: RemixPanelHost) {
    this.host = host;
    this.layoutMode = host.layoutMode ?? 'sidepanel';
    this.store =
      host.storeOverride ??
      (host.isDemoMode ? new MemoryRemixStore() : new IndexedDbRemixStore());
    if (host.syncBusOverride) {
      this.syncBus = host.syncBusOverride;
      this.ownsSyncBus = false;
    } else if (!host.isDemoMode) {
      this.syncBus = new BroadcastRemixSyncBus();
      this.ownsSyncBus = true;
    } else {
      this.syncBus = null;
      this.ownsSyncBus = false;
    }

    const transport = createVlmRemixTransport({
      getSettings: () => this.host.getVlmSettings(),
      getSecrets: () => this.host.getVlmSecrets(),
      getProviderOverride: () => this.providerOverride,
    });
    const classifier = createTagOrgSlotClassifier({
      getClassifications: () => this.host.getClassifications(),
      classifyMissing: this.host.classifyMissingTags,
      getCategoryHints: this.host.getCategoryHints,
    });

    this.engine = new RemixEngine({
      transport,
      classifier,
      store: this.store,
    });
  }

  async init(): Promise<void> {
    if (!this.host.isDemoMode) {
      try {
        const [loadedPrefs, loadedRecipes, loadedCards, loadedHistory, loadedRefs] =
          await Promise.all([
            loadRemixPrefs().catch(() => structuredClone(DEFAULT_REMIX_PREFS)),
            loadCustomRecipes().catch(() => [] as RemixRecipe[]),
            this.store.loadCards().catch(() => [] as MaterialCard[]),
            this.store.loadHistory().catch(() => [] as HistoryNode[]),
            loadReferenceImageMetas().catch(() => [] as ReferenceImageMeta[]),
          ]);
        this.prefs = loadedPrefs;
        this.customRecipes = loadedRecipes;
        this.cards = loadedCards;
        // 과거 저장된 노드에 중복된 자연어 디테일 ID가 있다면 안전하게 고유 보정한다.
        this.history = loadedHistory.map((node) => this.dedupeNodeDetailIds(node));

        for (const card of this.cards) {
          this.ensureSelectionEntry(card.id, false);
          if (card.thumbAssetId) {
            try {
              const asset = await this.store.getAsset(card.thumbAssetId);
              if (asset?.dataUrl) this.thumbUrlCache.set(card.thumbAssetId, asset.dataUrl);
            } catch {
              // 개별 썸네일 로드 실패는 전체 초기화를 막지 않음
            }
          }
        }

        // IndexedDB가 정상 동작 중일 때만 유령 메타를 판별하고,
        // 메모리 폴백이거나 일시 조회 오류가 발생한 경우에는 기존 메타를 절대 삭제하지 않는다.
        if (this.store.isUsingMemoryFallback()) {
          this.referenceImages = loadedRefs;
        } else {
          const validRefs: ReferenceImageMeta[] = [];
          const missingIds = new Set<string>();
          let hadLookupError = false;
          for (const meta of loadedRefs) {
            try {
              const asset = await this.store.getAsset(meta.id);
              if (this.store.isUsingMemoryFallback()) {
                hadLookupError = true;
                validRefs.push(meta);
              } else if (asset?.dataUrl) {
                this.thumbUrlCache.set(meta.id, asset.dataUrl);
                validRefs.push(meta);
              } else {
                missingIds.add(meta.id);
              }
            } catch {
              hadLookupError = true;
              validRefs.push(meta);
            }
          }
          if (!hadLookupError && !this.store.isUsingMemoryFallback() && missingIds.size > 0) {
            this.referenceImages = await pruneReferenceImageMetasByIds(missingIds).catch(
              () => validRefs,
            );
          } else {
            this.referenceImages = hadLookupError ? loadedRefs : validRefs;
          }
        }

        if (this.history.length > 0) {
          this.selectHistoryNode(this.history[this.history.length - 1].id);
        }
        // 초기 로드 시 활성 레시피의 기본 지시문/제외문 동기화
        const activeRecipe = this.getAllRecipes().find((r) => r.id === this.prefs.activeRecipeId);
        if (activeRecipe) {
          this.instruction = activeRecipe.defaultInstruction;
          this.avoid = activeRecipe.defaultAvoid;
          this.lastAppliedDefaultInstruction = activeRecipe.defaultInstruction;
          this.lastAppliedDefaultAvoid = activeRecipe.defaultAvoid;
        } else {
          this.prefs.activeRecipeId = BUILTIN_REMIX_RECIPES[1].id;
        }
      } catch {
        this.errorMessage = '리믹스 저장소를 불러오는 중 오류가 발생했습니다.';
      }
    }

    if (this.host.optShowRemixTab) {
      this.host.optShowRemixTab.checked = this.prefs.showRemixTab;
      this.host.optShowRemixTab.addEventListener('change', () => {
        if (!this.host.optShowRemixTab) return;
        this.prefs.showRemixTab = this.host.optShowRemixTab.checked;
        this.syncTabVisibility();
        if (!this.prefs.showRemixTab) {
          this.host.onTabHiddenWhileActive?.();
        }
        void this.persistPrefs();
        this.host.onShowToast(
          this.prefs.showRemixTab
            ? '프롬프트 리믹스 탭을 표시합니다.'
            : '프롬프트 리믹스 탭을 숨겼습니다.',
        );
      });
    }

    if (this.syncBus && !this.unsubscribeSync) {
      this.unsubscribeSync = this.syncBus.subscribe((scope) => {
        void this.reloadFromStore(scope);
      });
    }

    this.bindGlobalPasteListener();
    this.syncTabVisibility();
    this.updateTabBadge();
    this.render();
  }

  /** 리믹스 탭/워크스페이스가 활성화된 상태에서 클립보드 이미지(Ctrl+V)를 바로 레퍼런스로 첨부한다. */
  private bindGlobalPasteListener(): void {
    if (this.pasteHandler || typeof document === 'undefined') return;
    this.pasteHandler = (ev: ClipboardEvent) => {
      const isActive =
        this.layoutMode === 'workspace' || this.host.container.classList.contains('is-active');
      if (!isActive) return;
      const items = ev.clipboardData?.items;
      if (!items || items.length === 0) return;

      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length === 0) return;

      ev.preventDefault();
      void this.handleAttachReferenceFiles(imageFiles);
    };
    document.addEventListener('paste', this.pasteHandler);
  }

  /** 테스트·언마운트 시 전역 paste 리스너와 다중 창 동기화 채널을 정리한다. */
  destroy(): void {
    if (this.pasteHandler && typeof document !== 'undefined') {
      document.removeEventListener('paste', this.pasteHandler);
      this.pasteHandler = null;
    }
    if (this.unsubscribeSync) {
      this.unsubscribeSync();
      this.unsubscribeSync = null;
    }
    if (this.ownsSyncBus && this.syncBus) {
      this.syncBus.close();
    }
  }

  private notifyStoreChanged(scope: RemixSyncScope): void {
    if (this.store.isUsingMemoryFallback()) return;
    this.syncBus?.publish(scope);
  }

  /**
   * 다른 창(사이드패널 ↔ 새 탭 remix.html)이 IndexedDB를 변경했을 때 최신 카드·히스토리를
   * 안전하게 재동기화한다. 사용자가 현재 편집 중인 미저장 초안(`resultDirty`)은 절대 덮어쓰지 않는다.
   */
  async reloadFromStore(scope: RemixSyncScope = 'all'): Promise<void> {
    if (this.host.isDemoMode && !this.host.syncBusOverride) return;
    const seq = ++this.reloadSeq;
    const reloadCards = scope === 'cards' || scope === 'all';
    const reloadHistory = scope === 'history' || scope === 'all';

    try {
      const [latestCards, latestHistory] = await Promise.all([
        reloadCards ? this.store.loadCards() : Promise.resolve<MaterialCard[] | null>(null),
        reloadHistory ? this.store.loadHistory() : Promise.resolve<HistoryNode[] | null>(null),
      ]);
      if (seq !== this.reloadSeq) return;

      if (latestCards) {
        const nextIds = new Set(latestCards.map((c) => c.id));
        const prevIds = new Set(this.cards.map((c) => c.id));
        for (const oldId of Array.from(this.selectionMap.keys())) {
          if (!nextIds.has(oldId)) this.selectionMap.delete(oldId);
        }
        const selectedNow = Array.from(this.selectionMap.values()).filter((s) => s.selected).length;
        let autoSelected = selectedNow;
        for (const card of latestCards) {
          if (!prevIds.has(card.id)) {
            const shouldSelect = autoSelected < MAX_REMIX_CARDS_PER_RUN;
            if (shouldSelect) autoSelected += 1;
            this.ensureSelectionEntry(card.id, shouldSelect);
          } else {
            this.ensureSelectionEntry(card.id, false);
          }
          if (card.thumbAssetId && !this.thumbUrlCache.has(card.thumbAssetId)) {
            const asset = await this.store.getAsset(card.thumbAssetId).catch(() => null);
            if (seq !== this.reloadSeq) return;
            if (asset?.dataUrl) this.thumbUrlCache.set(card.thumbAssetId, asset.dataUrl);
          }
        }
        this.cards = latestCards;
        this.updateTabBadge();
      }

      if (latestHistory) {
        const normalized = latestHistory.map((n) => this.dedupeNodeDetailIds(n));
        const validIds = new Set(normalized.map((n) => n.id));
        this.history = normalized;

        for (const cachedId of Array.from(this.draftsByNodeId.keys())) {
          if (!validIds.has(cachedId)) this.draftsByNodeId.delete(cachedId);
        }
        for (const diffId of Array.from(this.expandedDiffNodeIds)) {
          if (!validIds.has(diffId)) this.expandedDiffNodeIds.delete(diffId);
        }
        if (this.forkParentNodeId && !validIds.has(this.forkParentNodeId)) {
          this.forkParentNodeId = null;
        }

        if (this.activeNodeId && validIds.has(this.activeNodeId)) {
          const updatedActive = normalized.find((n) => n.id === this.activeNodeId) ?? null;
          if (updatedActive && !this.resultDirty) {
            this.resultTextDraft = updatedActive.output.composedText;
          }
        } else {
          this.activeNodeId = null;
          this.resultDirty = false;
          const fallbackNode = normalized[normalized.length - 1] ?? null;
          this.selectHistoryNode(fallbackNode?.id ?? null);
        }
      }

      this.render();
    } catch {
      // 백그라운드 동기화 실패는 기존 메모리 상태를 보존
    }
  }

  /** 과거 노드에 중복된 자연어 디테일 ID가 있는 경우 고유 ID로 보정하고 비활성 상태도 승계한다. */
  private dedupeNodeDetailIds(node: HistoryNode): HistoryNode {
    const details = node.output.naturalDetails;
    if (details.length <= 1) return node;
    const seen = new Set<string>();
    const disabledSet = new Set(node.output.disabledItemIds);
    let changed = false;
    const nextDetails = details.map((detail, idx) => {
      let id = detail.id;
      if (!id || seen.has(id)) {
        changed = true;
        let suffix = idx;
        while (seen.has(`${detail.id || 'det'}-${suffix}`)) suffix += 1;
        id = `${detail.id || 'det'}-${suffix}`;
        if (detail.id && disabledSet.has(detail.id)) {
          disabledSet.add(id);
        }
      }
      seen.add(id);
      return id === detail.id ? detail : { ...detail, id };
    });
    if (!changed) return node;
    return {
      ...node,
      output: {
        ...node.output,
        naturalDetails: nextDetails,
        disabledItemIds: Array.from(disabledSet),
      },
    };
  }

  /** 다른 창에서 리믹스 설정 · 커스텀 레시피 · 레퍼런스 이미지가 변경되었을 때 최신 상태를 안전하게 동기화한다. */
  async syncStorageChanges(opts: {
    prefsChanged?: boolean;
    recipesChanged?: boolean;
    refImagesChanged?: boolean;
  }): Promise<void> {
    if (this.host.isDemoMode) return;
    let updated = false;
    if (opts.prefsChanged) {
      try {
        const latestPrefs = await loadRemixPrefs();
        const tabWasShown = this.prefs.showRemixTab;
        this.prefs = latestPrefs;
        this.syncTabVisibility();
        if (tabWasShown && !this.prefs.showRemixTab) {
          this.host.onTabHiddenWhileActive?.();
        }
        updated = true;
      } catch {
        // 동기화 실패는 기존 메모리 상태 유지
      }
    }
    if (opts.recipesChanged) {
      try {
        const prevActive = this.getActiveRecipe();
        this.customRecipes = await loadCustomRecipes();
        const nextActive = this.getAllRecipes().find((r) => r.id === this.prefs.activeRecipeId);
        if (!nextActive) {
          this.applyRecipe(BUILTIN_REMIX_RECIPES[1].id);
        } else if (
          !nextActive.builtin &&
          prevActive &&
          JSON.stringify(prevActive) !== JSON.stringify(nextActive)
        ) {
          this.applyRecipe(nextActive.id);
        } else {
          updated = true;
        }
      } catch {
        // 동기화 실패는 기존 메모리 상태 유지
      }
    }
    if (opts.refImagesChanged && !this.store.isUsingMemoryFallback()) {
      try {
        const latestRefs = await loadReferenceImageMetas();
        for (const meta of latestRefs) {
          if (!this.thumbUrlCache.has(meta.id)) {
            const asset = await this.store.getAsset(meta.id).catch(() => null);
            if (asset?.dataUrl) {
              this.thumbUrlCache.set(meta.id, asset.dataUrl);
            }
          }
        }
        this.referenceImages = latestRefs;
        updated = true;
      } catch {
        // 동기화 실패는 기존 메모리 상태 유지
      }
    }
    if (updated) {
      this.render();
    }
  }

  /** 데모 미리보기(?demo=1&tab=remix)용 샘플 카드·레퍼런스 이미지·3안 비교·분기 Diff 시드 */
  async seedDemoData(opts?: { mode?: RemixUiMode }): Promise<void> {
    if (opts?.mode === 'advanced' || opts?.mode === 'simple') {
      this.prefs.uiMode = opts.mode;
    }
    this.prefs.showRemixTab = true;
    this.prefs.generateThreeVariants = opts?.mode === 'advanced';
    await this.store.clearAll();
    this.cards = [];
    this.referenceImages = [];
    this.history = [];
    this.selectionMap.clear();
    this.thumbUrlCache.clear();
    this.expandedDiffNodeIds.clear();
    this.customRecipes = [
      {
        id: 'demo-user-wuxia',
        name: '무협 시네마틱 (내 프리셋)',
        description: '외형 잠금 + 월광 비단 질감 3안 비교',
        builtin: false,
        creativity: 'balanced',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: ['appearance'],
        generateThreeVariants: true,
        defaultInstruction: '체형과 헤어 실루엣은 유지하고 퓨전 무협 판타지 스타일로 변환',
        defaultAvoid: 'modern weapons, neon sign',
      },
    ];

    const makeSvgThumb = (c1: string, c2: string, label: string) =>
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
          <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>
          <rect width="96" height="96" rx="12" fill="url(#g)"/>
          <text x="48" y="56" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="24" font-weight="800">${label}</text>
        </svg>`,
      );

    const cardA = await this.addCardFromSnapshot({
      tags: ['1girl', 'solo', 'silver_hair', 'long_hair', 'blue_eyes', 'plate_armor', 'cape'],
      v5Details: [
        {
          id: 'demo-a-1',
          category: 'appearance',
          text: 'fine stray silver hair strands catching cool twilight rim light',
        },
      ],
      rawText: '1girl, solo, silver hair, long hair, blue eyes, plate armor, cape',
      sourceKind: 'booru',
      suggestedTitle: '은발 기사 캐릭터',
      sourceMeta: 'Danbooru #7654321',
      imageDataUrl: makeSvgThumb('#1e3a8a', '#0f766e', 'A'),
    });
    // 데모에서 카드 A에 원본 참조 이미지 에셋이 연결되어 있음을 재현
    const demoCardARefAsset: StoredRemixAsset = {
      id: 'demo-card-a-src',
      mimeType: 'image/png',
      dataUrl: DEMO_TINY_PNG_DATA_URL,
      byteLength: 68,
      createdAt: Date.now(),
    };
    await this.store.saveAsset(demoCardARefAsset);
    cardA.sourceImageAssetId = demoCardARefAsset.id;
    await this.store.saveCard(cardA);

    const cardB = await this.addCardFromSnapshot({
      tags: ['hanfu', 'wide_sleeves', 'gold_embroidery', 'silk_sash', 'hair_ornament', 'jade_pendant'],
      v5Details: [
        {
          id: 'demo-b-1',
          category: 'outfit',
          text: 'layered crimson and ivory silk fabric with delicate gold thread embroidery',
        },
      ],
      rawText: 'hanfu, wide sleeves, gold embroidery, silk sash, hair ornament, jade pendant',
      sourceKind: 'ai',
      suggestedTitle: '동양 무협 비단 의상',
      sourceMeta: 'WD14 SwinV2 v3',
      imageDataUrl: makeSvgThumb('#7c2d12', '#9333ea', 'B'),
    });

    // 데모용 별도 레퍼런스 이미지 1장 시드
    const demoRefId = 'demo-ref-moonlight';
    const demoRefThumb = makeSvgThumb('#0f172a', '#0284c7', 'REF');
    await this.store.saveAsset({
      id: demoRefId,
      mimeType: 'image/png',
      dataUrl: DEMO_TINY_PNG_DATA_URL,
      byteLength: 68,
      createdAt: Date.now(),
    });
    this.thumbUrlCache.set(demoRefId, demoRefThumb);
    this.referenceImages = [
      {
        id: demoRefId,
        role: 'style-color',
        label: '월광 수묵 색감.jpg',
        mimeType: 'image/jpeg',
        width: 768,
        height: 512,
        byteLength: 42_100,
        createdAt: Date.now(),
      },
    ];

    this.selectionMap.set(cardA.id, {
      selected: true,
      role: 'appearance',
      weight: 'high',
      includeImage: true,
    });
    this.selectionMap.set(cardB.id, {
      selected: true,
      role: 'outfit',
      weight: 'normal',
      includeImage: false,
    });
    this.instruction = '체형과 헤어 실루엣은 유지하고 퓨전 무협 판타지 스타일로 변환';
    this.avoid = 'modern weapons, neon sign';
    this.prefs.lockedSlots = ['appearance'];
    this.prefs.activeRecipeId = 'demo-user-wuxia';
    this.chipDrawerOpen = opts?.mode === 'advanced';

    const snap = {
      cards: [
        { cardId: cardA.id, title: cardA.title, role: 'appearance' as const, weight: 'high' as const, includeImage: true },
        { cardId: cardB.id, title: cardB.title, role: 'outfit' as const, weight: 'normal' as const, includeImage: false },
      ],
      referenceImageCount: 2,
      creativity: 'balanced' as const,
      outputProfile: 'novelai-v5-hybrid' as const,
      conflictPolicy: 'harmonize' as const,
      lockedSlots: ['appearance' as const],
      instruction: this.instruction,
      avoid: this.avoid,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      elapsedMs: 1240,
    };

    const vgId = 'vg-demo-3way';
    const vCons = commitHistoryNode([], {
      parentId: null,
      source: 'llm',
      variantGroupId: vgId,
      variantLabel: 'conservative',
      inputsSnapshot: snap,
      output: {
        tags: [
          '1girl',
          'solo',
          'silver hair',
          'long hair',
          'blue eyes',
          'hanfu',
          'wide sleeves',
          'silver pauldrons',
        ],
        naturalDetails: [
          {
            id: 'demo-cons-1',
            category: 'outfit',
            text: 'clean white hanfu layered beneath light brushed steel shoulder plates',
            ko: '가벼운 브러시드 스틸 어깨갑주 아래 받쳐 입은 흰빛 한푸',
          },
        ],
        disabledItemIds: [],
        composedText:
          '1girl, solo, silver hair, long hair, blue eyes, hanfu, wide sleeves, silver pauldrons,\nclean white hanfu layered beneath light brushed steel shoulder plates',
        koSummary: '원본 기사의 갑주 느낌을 보존하면서 한푸 소매를 정합하게 결합한 보수안입니다.',
        rationale: '원재료 충실 보존 + 최소 변경 융합',
      },
      starred: false,
      createdAt: Date.now() - 122_000,
    });

    const vBal = commitHistoryNode(vCons.nodes, {
      parentId: null,
      source: 'llm',
      variantGroupId: vgId,
      variantLabel: 'balanced',
      inputsSnapshot: snap,
      output: {
        tags: [
          '1girl',
          'solo',
          'silver hair',
          'long hair',
          'blue eyes',
          'fusion wuxia robe',
          'wide sleeves',
          'gold embroidery',
          'jade pendant',
        ],
        naturalDetails: [
          {
            id: 'demo-out-1',
            category: 'outfit',
            text: 'layered ivory and deep crimson silk martial robe trimmed with brushed silver clasps',
            ko: '브러시드 실버 잠금쇠로 마감한 상아빛·심홍색 겹비단 무협 도포',
          },
          {
            id: 'demo-out-2',
            category: 'lighting',
            text: 'cool moonlight rim lighting grazing her loose silver strands and flowing silk sash',
            ko: '흩날리는 은발 잔머리와 비단 허리띠를 스치는 서늘한 달빛 림 라이트',
          },
        ],
        disabledItemIds: [makeTagDisableId('jade pendant')],
        composedText:
          '1girl, solo, silver hair, long hair, blue eyes, fusion wuxia robe, wide sleeves, gold embroidery,\nlayered ivory and deep crimson silk martial robe trimmed with brushed silver clasps, cool moonlight rim lighting grazing her loose silver strands and flowing silk sash',
        koSummary:
          '은발·푸른 눈 외형은 유지하고 서양 갑주 모티프를 실버 잠금쇠와 비단 금사 자수 무협 의상으로 융합한 균형안입니다.',
        rationale: 'A 외형 잠금 + B 의상 이식 + 월광 색감 브리지',
      },
      starred: true,
      createdAt: Date.now() - 121_000,
    });

    const vBold = commitHistoryNode(vBal.nodes, {
      parentId: null,
      source: 'llm',
      variantGroupId: vgId,
      variantLabel: 'bold',
      inputsSnapshot: snap,
      output: {
        tags: [
          '1girl',
          'solo',
          'silver hair',
          'blue eyes',
          'translucent celestial ribbon',
          'asymmetrical armored silk coat',
          'floating ink mist',
        ],
        naturalDetails: [
          {
            id: 'demo-bold-1',
            category: 'style',
            text: 'sculptural origami-folded metallic silver collar dissolving into smoky ink-wash silk trails',
            ko: '수묵빛 비단 자락으로 흩어지는 조형적 메탈릭 실버 옷깃',
          },
        ],
        disabledItemIds: [],
        composedText:
          '1girl, solo, silver hair, blue eyes, translucent celestial ribbon, asymmetrical armored silk coat, floating ink mist,\nsculptural origami-folded metallic silver collar dissolving into smoky ink-wash silk trails',
        koSummary: '갑주와 비단의 물성 대비를 비대칭 조형 코트와 수묵빛 실루엣으로 확장한 파격안입니다.',
        rationale: '금속·수묵 물성 대비 극대화',
      },
      starred: false,
      createdAt: Date.now() - 120_000,
    });

    const c1 = commitHistoryNode(vBold.nodes, {
      parentId: vBal.created.id,
      branchLabel: '야간 월광 분기',
      source: 'llm',
      inputsSnapshot: { ...snap, creativity: 'creative' },
      output: {
        tags: [
          '1girl',
          'solo',
          'silver hair',
          'long hair',
          'blue eyes',
          'dark indigo wuxia coat',
          'silver embroidery',
          'floating lanterns',
          'night mist',
        ],
        naturalDetails: [
          {
            id: 'demo-out-3',
            category: 'lighting',
            text: 'warm amber lantern glow contrasting against misty midnight blue silk folds',
            ko: '안개 낀 심야 남색 비단 주름과 대비되는 따스한 호박빛 등불',
          },
        ],
        disabledItemIds: [],
        composedText:
          '1girl, solo, silver hair, long hair, blue eyes, dark indigo wuxia coat, silver embroidery, floating lanterns, night mist,\nwarm amber lantern glow contrasting against misty midnight blue silk folds',
        koSummary: '심야 남색 무협 코트와 은사 자수, 등불 안개 연출로 변주한 분기안입니다.',
        rationale: '야간 색감 대비 강화 분기',
      },
      starred: false,
      createdAt: Date.now() - 60_000,
    });

    this.history = c1.nodes;
    for (const node of this.history) {
      await this.store.saveHistoryNode(node);
    }
    if (opts?.mode === 'advanced') {
      this.expandedDiffNodeIds.add(c1.created.id);
    }
    this.selectHistoryNode(vBal.created.id);
    this.syncTabVisibility();
    this.updateTabBadge();
    this.render();
  }

  /** 외부 VLM 설정/시크릿 변경 시 UI 상태 배지를 동기화한다. */
  syncExternalState(): void {
    this.render();
  }

  isTabVisible(): boolean {
    return this.prefs.showRemixTab;
  }

  isUsingMemoryFallback(): boolean {
    return !this.host.isDemoMode && this.store.isUsingMemoryFallback();
  }

  /** '태그 결과' 탭에서 현재 스냅샷을 새 재료 카드로 추가한다. */
  async addCardFromSnapshot(input: ExtractSnapshotInput): Promise<MaterialCard> {
    const preparedAssets = await prepareCardImageAssets(input.imageDataUrl);
    const assetsToSave: StoredRemixAsset[] = [];
    if (preparedAssets.thumbAsset) assetsToSave.push(preparedAssets.thumbAsset);
    if (preparedAssets.sourceImageAsset) assetsToSave.push(preparedAssets.sourceImageAsset);

    const card = await this.engine.createMaterialCard({
      title: deriveCardTitle(input),
      sourceKind: input.sourceKind,
      tags: input.tags,
      v5Details: input.v5Details,
      rawText: input.rawText,
      thumbAssetId: preparedAssets.thumbAsset?.id,
      sourceImageAssetId: preparedAssets.sourceImageAsset?.id,
      sourceMeta: input.sourceMeta,
      skipPersist: true,
    });

    await this.store.saveCardWithAssets(card, assetsToSave);
    if (preparedAssets.thumbAsset) {
      this.thumbUrlCache.set(preparedAssets.thumbAsset.id, preparedAssets.thumbAsset.dataUrl);
    }

    const selectedCount = this.getSelectedCardInputs().length;
    this.cards = [...this.cards, card];
    this.ensureSelectionEntry(card.id, selectedCount < MAX_REMIX_CARDS_PER_RUN);
    this.updateTabBadge();
    this.notifyStoreChanged('cards');
    this.render();
    return card;
  }

  private ensureSelectionEntry(cardId: string, selectedByDefault: boolean): CardSelectionState {
    let entry = this.selectionMap.get(cardId);
    if (!entry) {
      entry = {
        selected: selectedByDefault,
        role: 'all',
        weight: 'normal',
        includeImage: false,
      };
      this.selectionMap.set(cardId, entry);
    }
    return entry;
  }

  private getAllRecipes(): RemixRecipe[] {
    return [...BUILTIN_REMIX_RECIPES, ...this.customRecipes];
  }

  private getActiveRecipe(): RemixRecipe | undefined {
    return this.getAllRecipes().find((r) => r.id === this.prefs.activeRecipeId);
  }

  private applyRecipe(recipeId: string): void {
    const recipe = this.getAllRecipes().find((r) => r.id === recipeId);
    if (!recipe) return;
    this.prefs.activeRecipeId = recipe.id;
    this.prefs.creativity = recipe.creativity;
    this.prefs.outputProfile = recipe.outputProfile;
    this.prefs.conflictPolicy = recipe.conflictPolicy;
    this.prefs.lockedSlots = [...recipe.lockedSlots];
    this.prefs.generateThreeVariants = recipe.generateThreeVariants;

    const trimmedInstr = this.instruction.trim();
    if (!trimmedInstr || trimmedInstr === this.lastAppliedDefaultInstruction.trim()) {
      this.instruction = recipe.defaultInstruction;
    }
    this.lastAppliedDefaultInstruction = recipe.defaultInstruction;

    const trimmedAvoid = this.avoid.trim();
    if (!trimmedAvoid || trimmedAvoid === this.lastAppliedDefaultAvoid.trim()) {
      this.avoid = recipe.defaultAvoid;
    }
    this.lastAppliedDefaultAvoid = recipe.defaultAvoid;

    void this.persistPrefs();
    this.render();
  }

  private selectHistoryNode(nodeId: string | null): void {
    if (this.activeNodeId && this.resultDirty) {
      this.draftsByNodeId.set(this.activeNodeId, this.resultTextDraft);
    }
    this.activeNodeId = nodeId;
    const node = nodeId ? this.history.find((n) => n.id === nodeId) ?? null : null;
    if (!node) {
      this.resultTextDraft = '';
      this.resultDirty = false;
      return;
    }
    const savedDraft = this.draftsByNodeId.get(node.id);
    if (savedDraft !== undefined && savedDraft.trim() !== node.output.composedText.trim()) {
      this.resultTextDraft = savedDraft;
      this.resultDirty = true;
    } else {
      this.draftsByNodeId.delete(node.id);
      this.resultTextDraft = node.output.composedText;
      this.resultDirty = false;
    }
  }

  private getActiveNode(): HistoryNode | null {
    if (!this.activeNodeId) return null;
    return this.history.find((n) => n.id === this.activeNodeId) ?? null;
  }

  private getSelectedCardInputs(): SelectedCardInput[] {
    const result: SelectedCardInput[] = [];
    this.cards.forEach((card, idx) => {
      const sel = this.selectionMap.get(card.id);
      if (!sel?.selected) return;
      result.push({
        cardId: card.id,
        displayCode: makeCardCode(idx),
        role: sel.role,
        weight: sel.weight,
        includeImage: Boolean(sel.includeImage && card.sourceImageAssetId),
      });
    });
    return result;
  }

  private getTotalRefImageCount(): number {
    return countTotalReferenceImages(this.cards, this.selectionMap, this.referenceImages);
  }

  private getEffectiveProviderId(): VlmProviderId {
    return this.providerOverride ?? this.host.getVlmSettings().activeProvider;
  }

  private isEffectiveProviderReady(): boolean {
    return isProviderConfigured(
      this.getEffectiveProviderId(),
      this.host.getVlmSettings(),
      this.host.getVlmSecrets(),
    );
  }

  private syncTabVisibility(): void {
    const show = this.prefs.showRemixTab;
    this.host.tabButton?.classList.toggle('is-hidden', !show);
    this.host.navTabsRoot?.classList.toggle('has-remix-tab', show);
    if (this.host.optShowRemixTab) {
      this.host.optShowRemixTab.checked = show;
    }
  }

  private updateTabBadge(): void {
    const count = this.cards.length;
    if (this.host.tabBadge) {
      this.host.tabBadge.textContent = String(count);
      this.host.tabBadge.classList.toggle('is-hidden', count === 0);
    }
    this.host.onCardsCountChange?.(count);
  }

  private async persistPrefs(): Promise<void> {
    if (this.host.isDemoMode) return;
    await saveRemixPrefs(this.prefs);
  }

  private async handleAttachReferenceFiles(files: readonly Blob[]): Promise<void> {
    if (files.length === 0) return;
    if (this.refAttachBusy) {
      this.host.onShowToast('이미지를 처리하는 중입니다. 잠시 후 다시 시도해 주세요.');
      return;
    }

    const totalNow = this.getTotalRefImageCount();
    const slotsLeft = remainingReferenceImageSlots(totalNow);
    if (slotsLeft <= 0) {
      this.host.onShowToast(
        `레퍼런스 이미지는 카드 이미지 참조를 포함해 최대 ${MAX_REMIX_REFERENCE_IMAGES}장까지 첨부할 수 있습니다.`,
      );
      return;
    }

    const toProcess = files.slice(0, slotsLeft);
    let skippedByLimit = files.length - toProcess.length;

    this.refAttachBusy = true;
    this.errorMessage = null;
    this.render();

    let addedCount = 0;
    let failedCount = 0;
    let lastFailReason = '';
    const newlyAddedAssets: StoredRemixAsset[] = [];
    const newlyAddedMetas: ReferenceImageMeta[] = [];

    try {
      for (const file of toProcess) {
        try {
          const dataUrl = await readImageBlobAsDataUrl(file);
          const fileName =
            'name' in file && typeof (file as File).name === 'string'
              ? (file as File).name
              : undefined;
          const { meta, asset } = await prepareReferenceImageAsset(dataUrl, {
            role: 'free',
            label: fileName,
          });
          await this.store.saveAsset(asset);
          newlyAddedAssets.push(asset);
          newlyAddedMetas.push(meta);
          this.thumbUrlCache.set(meta.id, asset.dataUrl);
        } catch (err) {
          failedCount += 1;
          lastFailReason = err instanceof Error ? err.message : String(err);
        }
      }

      if (newlyAddedMetas.length > 0) {
        // 커밋 직전 최신 카드 이미지 참조 수를 기준으로 허용 슬롯을 재검증한다.
        const activeCardImgCount = countSelectedCardImages(this.cards, this.selectionMap);
        const maxAttachedAllowed = Math.max(0, MAX_REMIX_REFERENCE_IMAGES - activeCardImgCount);

        try {
          if (!this.host.isDemoMode && !this.store.isUsingMemoryFallback()) {
            const merged = await appendReferenceImageMetas(newlyAddedMetas, maxAttachedAllowed);
            this.referenceImages = merged.metas;
            addedCount = merged.accepted.length;
            if (merged.dropped.length > 0) {
              skippedByLimit += merged.dropped.length;
              for (const dropped of merged.dropped) {
                await this.store.deleteAsset(dropped.id).catch(() => {});
                this.thumbUrlCache.delete(dropped.id);
              }
            }
          } else {
            const localSlots = Math.max(0, maxAttachedAllowed - this.referenceImages.length);
            const accepted = newlyAddedMetas.slice(0, localSlots);
            const dropped = newlyAddedMetas.slice(localSlots);
            this.referenceImages = [...this.referenceImages, ...accepted];
            addedCount = accepted.length;
            if (dropped.length > 0) {
              skippedByLimit += dropped.length;
              for (const item of dropped) {
                await this.store.deleteAsset(item.id).catch(() => {});
                this.thumbUrlCache.delete(item.id);
              }
            }
          }
        } catch (err) {
          // 메타 저장 실패 시 방금 저장한 IndexedDB 에셋 롤백(고아 에셋 방지)
          for (const asset of newlyAddedAssets) {
            await this.store.deleteAsset(asset.id).catch(() => {});
            this.thumbUrlCache.delete(asset.id);
          }
          this.errorMessage =
            err instanceof Error ? err.message : '레퍼런스 이미지 메타 저장에 실패했습니다.';
          return;
        }
      }

      if (addedCount > 0) {
        const extraNotes: string[] = [];
        if (skippedByLimit > 0) extraNotes.push(`최대 6장 제한으로 ${skippedByLimit}장 제외`);
        if (failedCount > 0) extraNotes.push(`${failedCount}장 디코딩 실패`);
        this.host.onShowToast(
          extraNotes.length > 0
            ? `레퍼런스 이미지 ${addedCount}장 첨부 (${extraNotes.join(' · ')})`
            : `레퍼런스 이미지 ${addedCount}장을 첨부했습니다 (768px 자동 압축).`,
        );
      } else if (skippedByLimit > 0 && failedCount === 0) {
        this.host.onShowToast(
          `레퍼런스 이미지는 카드 이미지 참조를 포함해 최대 ${MAX_REMIX_REFERENCE_IMAGES}장까지 첨부할 수 있습니다.`,
        );
      } else if (failedCount > 0) {
        this.errorMessage = lastFailReason || '첨부한 이미지를 디코딩하지 못했습니다.';
      }
    } finally {
      this.refAttachBusy = false;
      this.render();
    }
  }

  private async handleDeleteReferenceImage(refId: string): Promise<void> {
    this.thumbUrlCache.delete(refId);
    await this.store.deleteAsset(refId).catch(() => {});
    if (!this.host.isDemoMode && !this.store.isUsingMemoryFallback()) {
      try {
        this.referenceImages = await removeReferenceImageMeta(refId);
      } catch {
        this.referenceImages = this.referenceImages.filter((r) => r.id !== refId);
      }
    } else {
      this.referenceImages = this.referenceImages.filter((r) => r.id !== refId);
    }
    this.render();
  }

  private handleChangeReferenceRole(refId: string, role: ReferenceImageRole): void {
    this.referenceImages = this.referenceImages.map((r) =>
      r.id === refId ? { ...r, role } : r,
    );
    if (!this.host.isDemoMode && !this.store.isUsingMemoryFallback()) {
      void updateReferenceImageRole(refId, role).then((latest) => {
        this.referenceImages = latest;
      });
    }
  }

  private handleToggleCardIncludeImage(cardId: string): void {
    if (this.refAttachBusy) {
      this.host.onShowToast('레퍼런스 이미지 압축이 끝난 뒤 카드 이미지 참조를 변경해 주세요.');
      return;
    }
    const card = this.cards.find((c) => c.id === cardId);
    if (!card?.sourceImageAssetId) {
      this.host.onShowToast('원본 이미지가 없는 텍스트 전용 카드입니다.');
      return;
    }
    const sel = this.ensureSelectionEntry(cardId, true);
    if (!sel.includeImage) {
      if (this.getTotalRefImageCount() >= MAX_REMIX_REFERENCE_IMAGES) {
        this.host.onShowToast(
          `이미지 참조와 첨부 레퍼런스는 합쳐서 최대 ${MAX_REMIX_REFERENCE_IMAGES}장까지 전송할 수 있습니다.`,
        );
        return;
      }
      sel.includeImage = true;
    } else {
      sel.includeImage = false;
    }
    this.render();
  }

  private async handleSaveCustomRecipe(overwriteCurrent: boolean): Promise<void> {
    const name = this.recipeNameDraft.trim();
    if (!name) {
      this.host.onShowToast('레시피 이름을 입력해 주세요.');
      return;
    }

    const active = this.getActiveRecipe();
    const now = Date.now();
    const canOverwrite = Boolean(overwriteCurrent && active && !active.builtin);

    const draft = sanitizeRemixRecipe(
      {
        id: canOverwrite && active ? active.id : undefined,
        name,
        description: this.recipeDescDraft.trim(),
        builtin: false,
        creativity: this.prefs.creativity,
        outputProfile: this.prefs.outputProfile,
        conflictPolicy: this.prefs.conflictPolicy,
        lockedSlots: [...this.prefs.lockedSlots],
        generateThreeVariants: this.prefs.generateThreeVariants,
        defaultInstruction: this.instruction.trim(),
        defaultAvoid: this.avoid.trim(),
        createdAt: canOverwrite && active?.createdAt ? active.createdAt : now,
        updatedAt: now,
      },
      canOverwrite && active ? active.id : undefined,
    );
    if (!draft) {
      this.host.onShowToast('레시피 설정을 저장하지 못했습니다.');
      return;
    }

    try {
      if (this.host.isDemoMode) {
        if (canOverwrite && active) {
          this.customRecipes = this.customRecipes.map((r) => (r.id === active.id ? draft : r));
        } else {
          this.customRecipes = [...this.customRecipes, draft];
        }
      } else {
        this.customRecipes = await upsertCustomRecipe(draft);
      }

      this.prefs.activeRecipeId = draft.id;
      this.lastAppliedDefaultInstruction = draft.defaultInstruction;
      this.lastAppliedDefaultAvoid = draft.defaultAvoid;
      this.recipeFormOpen = false;
      this.recipeNameDraft = '';
      this.recipeDescDraft = '';

      await this.persistPrefs();
      this.host.onShowToast(
        canOverwrite
          ? `커스텀 레시피 "${draft.name}"을 수정했습니다.`
          : `커스텀 레시피 "${draft.name}"을 저장했습니다.`,
      );
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  private async handleDeleteActiveCustomRecipe(): Promise<void> {
    const active = this.getActiveRecipe();
    if (!active || active.builtin) {
      this.host.onShowToast('내장 프리셋은 삭제할 수 없습니다.');
      return;
    }
    const deletedName = active.name;
    try {
      if (this.host.isDemoMode) {
        this.customRecipes = this.customRecipes.filter((r) => r.id !== active.id);
      } else {
        this.customRecipes = await deleteCustomRecipeById(active.id);
      }
      this.prefs.activeRecipeId = BUILTIN_REMIX_RECIPES[1].id;
      this.recipeFormOpen = false;
      await this.persistPrefs();
      this.host.onShowToast(`커스텀 레시피 "${deletedName}"을 삭제했습니다.`);
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  private handleExportCustomRecipes(): void {
    if (this.customRecipes.length === 0) {
      this.host.onShowToast('내보낼 커스텀 레시피가 없습니다. 먼저 "+ 저장"으로 레시피를 만들어 주세요.');
      return;
    }
    const json = exportRecipesJson(this.customRecipes);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    a.href = url;
    a.download = `remix-recipes-${dateStamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.host.onShowToast(`커스텀 레시피 ${this.customRecipes.length}건을 JSON으로 내보냈습니다.`);
  }

  private async handleImportCustomRecipes(file: File): Promise<void> {
    if (file.size > MAX_RECIPE_IMPORT_BYTES) {
      this.errorMessage = '레시피 JSON 파일이 너무 큽니다 (최대 1MB).';
      this.render();
      return;
    }
    try {
      const text = await file.text();
      const existingIds = new Set(this.customRecipes.map((r) => r.id));
      const report = importRecipesJsonWithReport(text, existingIds);

      let addedRecipes: RemixRecipe[];
      if (this.host.isDemoMode) {
        this.customRecipes = [...this.customRecipes, ...report.recipes];
        addedRecipes = report.recipes;
      } else {
        const merged = await mergeImportedCustomRecipes(report.recipes);
        this.customRecipes = merged.recipes;
        addedRecipes = merged.added;
      }

      this.errorMessage = null;
      if (addedRecipes.length > 0) {
        this.applyRecipe(addedRecipes[0].id);
      } else {
        this.render();
      }
      const extra: string[] = [];
      if (report.truncatedCount > 0) {
        extra.push(`상한 초과 ${report.truncatedCount}건 제외`);
      }
      if (report.invalidCount > 0) {
        extra.push(`형식 오류 ${report.invalidCount}건 건너뜀`);
      }
      this.host.onShowToast(
        extra.length > 0
          ? `커스텀 레시피 ${addedRecipes.length}건을 가져왔습니다 (${extra.join(' · ')}).`
          : `커스텀 레시피 ${addedRecipes.length}건을 가져왔습니다.`,
      );
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  private async applyChipPayloadUpdate(
    nodeId: string,
    buildNextOutput: (node: HistoryNode) => HistoryNode['output'],
  ): Promise<void> {
    if (this.resultDirty || this.chipSaving) {
      if (this.resultDirty) {
        this.host.onShowToast(
          '수동 편집 중인 내용이 있습니다. 먼저 "수정 커밋"을 누르거나 편집을 되돌려 주세요.',
        );
      }
      return;
    }
    const node = this.history.find((n) => n.id === nodeId);
    if (!node) return;

    const seqBefore = this.editDraftSeq;
    this.chipSaving = true;
    try {
      const nextOutput = buildNextOutput(node);

      // 커밋된 수동 편집본(manualOverride=true)은 원본 문법·줄바꿈을 영구 보존하기 위해
      // 제자리 덮어쓰기 대신 원본을 부모로 하는 새 '칩 편집' 자식 노드로 분기 커밋한다.
      if (node.output.manualOverride) {
        const committed = commitHistoryNode(this.history, {
          parentId: node.id,
          branchLabel: '칩 편집',
          source: 'manual-edit',
          inputsSnapshot: { ...node.inputsSnapshot },
          output: nextOutput,
          starred: false,
        });
        await this.store.saveHistoryNode(committed.created);
        this.history = committed.nodes;
        this.notifyStoreChanged('history');
        if (this.activeNodeId === nodeId && this.editDraftSeq === seqBefore) {
          this.draftsByNodeId.delete(nodeId);
          this.selectHistoryNode(committed.created.id);
        }
        this.host.onShowToast('수동 편집 원문을 보존하며 칩 편집 분기 노드를 생성했습니다.');
        return;
      }

      const updatedNode: HistoryNode = { ...node, output: nextOutput };
      await this.store.saveHistoryNode(updatedNode);
      this.history = this.history.map((n) => (n.id === nodeId ? updatedNode : n));
      this.notifyStoreChanged('history');
      // 저장 대기 중 사용자가 결과 textarea에 새 초안을 작성했다면 덮어쓰지 않고 보존한다.
      if (this.activeNodeId === nodeId && this.editDraftSeq === seqBefore) {
        this.draftsByNodeId.delete(nodeId);
        this.resultTextDraft = updatedNode.output.composedText;
        this.resultDirty = false;
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.chipSaving = false;
      this.render();
    }
  }

  private async handleToggleOutputChip(nodeId: string, itemId: string): Promise<void> {
    await this.applyChipPayloadUpdate(nodeId, (node) =>
      toggleOutputItemDisabled(
        node.output,
        itemId,
        node.inputsSnapshot.outputProfile,
        this.host.getFormatOptions(),
      ),
    );
  }

  private async handleResetOutputChips(nodeId: string): Promise<void> {
    const target = this.history.find((n) => n.id === nodeId);
    if (!target || target.output.disabledItemIds.length === 0) return;
    await this.applyChipPayloadUpdate(nodeId, (node) =>
      resetOutputDisabledItems(
        node.output,
        node.inputsSnapshot.outputProfile,
        this.host.getFormatOptions(),
      ),
    );
  }

  private async handleRunRemix(): Promise<void> {
    if (this.isRunning) {
      this.runAbort?.abort();
      return;
    }

    if (this.refAttachBusy) {
      this.host.onShowToast('레퍼런스 이미지 압축이 끝난 뒤 리믹스를 실행해 주세요.');
      return;
    }

    if (!this.isEffectiveProviderReady()) {
      this.errorMessage = '먼저 모델 · 설정 > VLM 탭에서 사용할 VLM/LLM 백엔드를 설정해 주세요.';
      this.render();
      return;
    }

    const selectedInputs = this.getSelectedCardInputs();
    if (
      selectedInputs.length === 0 &&
      this.referenceImages.length === 0 &&
      !this.instruction.trim() &&
      !this.forkParentNodeId
    ) {
      this.errorMessage =
        '리믹스할 재료 카드를 1개 이상 선택하거나 레퍼런스 이미지·지시문을 입력해 주세요.';
      this.render();
      return;
    }

    const seq = ++this.runSeq;
    const controller = new AbortController();
    const requestedForkParentId = this.forkParentNodeId;
    this.runAbort = controller;
    this.activeRunForkParentId = requestedForkParentId;
    this.isRunning = true;
    this.errorMessage = null;
    this.render();

    try {
      const assembled = await assembleRunReferenceImages({
        selectedCards: selectedInputs,
        cards: this.cards,
        attachedRefs: this.referenceImages,
        store: this.store,
      });

      if (seq !== this.runSeq || controller.signal.aborted) return;

      if (assembled.missingCount > 0) {
        this.host.onShowToast(
          `원본 에셋을 찾지 못한 이미지 ${assembled.missingCount}장을 제외하고 리믹스를 진행합니다.`,
        );
      } else if (assembled.truncatedCount > 0) {
        this.host.onShowToast(
          `최대 ${MAX_REMIX_REFERENCE_IMAGES}장 제한으로 초과 이미지 ${assembled.truncatedCount}장을 제외하고 진행합니다.`,
        );
      }

      const output = await this.engine.runRemix(
        {
          selectedCards: selectedInputs,
          referenceImages: assembled.images,
          creativity: this.prefs.creativity,
          outputProfile: this.prefs.outputProfile,
          conflictPolicy: this.prefs.conflictPolicy,
          lockedSlots: this.prefs.lockedSlots,
          instruction: this.instruction,
          avoid: this.avoid,
          generateThreeVariants: this.prefs.generateThreeVariants,
          includeKorean: this.prefs.includeKorean,
          parentNodeId: requestedForkParentId,
          recipeId: this.prefs.activeRecipeId,
          formatOptions: this.host.getFormatOptions(),
          signal: controller.signal,
        },
        this.cards,
        this.history,
      );

      if (seq !== this.runSeq) return;
      const hadUnsavedEdit = Boolean(this.activeNodeId && this.resultDirty);
      this.history = [...this.history, ...output.createdNodes];
      this.notifyStoreChanged('history');
      if (this.forkParentNodeId === requestedForkParentId) {
        this.forkParentNodeId = null;
      }
      this.selectHistoryNode(output.primaryNode.id);
      this.host.onShowToast(
        hadUnsavedEdit
          ? '새 리믹스를 생성했습니다 (기존 편집 초안은 이전 노드에 임시 보존됨).'
          : output.createdNodes.length > 1
            ? `${output.createdNodes.length}안 비교 리믹스가 완료되었습니다.`
            : output.fallbackParsed
              ? '리믹스 완료 (일반 텍스트 응답에서 안전 복구됨)'
              : '프롬프트 리믹스가 완료되었습니다.',
      );
    } catch (err) {
      if (seq !== this.runSeq) return;
      if (
        (err instanceof DOMException || err instanceof Error) &&
        err.name === 'AbortError'
      ) {
        this.host.onShowToast('리믹스 요청을 취소했습니다.');
      } else {
        this.errorMessage = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (this.runAbort === controller) {
        this.runAbort = null;
        this.activeRunForkParentId = null;
      }
      if (seq === this.runSeq) {
        this.isRunning = false;
        this.render();
      }
    }
  }

  private async handleCommitManualEdit(): Promise<HistoryNode | null> {
    const active = this.getActiveNode();
    if (!active || !this.resultDirty) return null;
    try {
      const created = await this.engine.commitManualEdit({
        baseNode: active,
        editedText: this.resultTextDraft,
        outputProfile: this.prefs.outputProfile,
        formatOptions: this.host.getFormatOptions(),
        currentHistory: this.history,
      });
      this.draftsByNodeId.delete(active.id);
      this.history = [...this.history, created];
      this.resultDirty = false;
      this.selectHistoryNode(created.id);
      this.notifyStoreChanged('history');
      this.host.onShowToast('수동 편집본을 새 히스토리 노드로 저장했습니다.');
      this.render();
      return created;
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.render();
      return null;
    }
  }

  private async handleSetForkFromNode(nodeId: string): Promise<void> {
    if (this.activeNodeId === nodeId && this.resultDirty) {
      const committed = await this.handleCommitManualEdit();
      if (!committed) return;
      this.forkParentNodeId = committed.id;
      this.host.onShowToast('편집본을 저장한 뒤 분기 기준점으로 지정했습니다.');
      this.render();
      return;
    }
    this.forkParentNodeId = nodeId;
    this.host.onShowToast('선택한 노드를 분기 기준점으로 지정했습니다.');
    this.render();
  }

  private async handlePromoteActiveNode(): Promise<void> {
    const active = this.getActiveNode();
    if (!active) return;
    try {
      const nodeForPromote: HistoryNode = this.resultDirty
        ? {
            ...active,
            output: {
              ...active.output,
              composedText: this.resultTextDraft,
              manualOverride: true,
            },
          }
        : active;
      const promoted = await this.engine.promoteNodeToCard(
        nodeForPromote,
        `리믹스 결과 (${REMIX_CREATIVITY_METAS[active.inputsSnapshot.creativity].shortLabel})`,
      );
      const selectedCount = this.getSelectedCardInputs().length;
      this.cards = [...this.cards, promoted];
      this.ensureSelectionEntry(promoted.id, selectedCount < MAX_REMIX_CARDS_PER_RUN);
      this.updateTabBadge();
      this.notifyStoreChanged('cards');
      this.host.onShowToast('결과를 새 재료 카드로 승격했습니다.');
      this.render();
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  private async handleDeleteCard(cardId: string): Promise<void> {
    const card = this.cards.find((c) => c.id === cardId);
    await this.store.deleteCard(cardId);
    if (card?.thumbAssetId) this.thumbUrlCache.delete(card.thumbAssetId);
    this.cards = this.cards.filter((c) => c.id !== cardId);
    this.selectionMap.delete(cardId);
    this.updateTabBadge();
    this.notifyStoreChanged('cards');
    this.render();
  }

  private async handleDeleteHistoryNode(nodeId: string): Promise<void> {
    const res = deleteHistorySubtree(this.history, nodeId);
    if (
      this.isRunning &&
      this.activeRunForkParentId &&
      res.deletedIds.includes(this.activeRunForkParentId)
    ) {
      this.runSeq += 1;
      this.runAbort?.abort();
      this.runAbort = null;
      this.activeRunForkParentId = null;
      this.isRunning = false;
      this.host.onShowToast('분기 부모 노드가 삭제되어 진행 중이던 리믹스 요청을 취소했습니다.');
    }
    await this.store.deleteHistoryNodes(res.deletedIds);
    for (const deletedId of res.deletedIds) {
      this.draftsByNodeId.delete(deletedId);
      this.expandedDiffNodeIds.delete(deletedId);
    }
    this.history = res.nodes;
    if (this.activeNodeId && res.deletedIds.includes(this.activeNodeId)) {
      this.activeNodeId = null;
      this.resultDirty = false;
      const next = this.history[this.history.length - 1] ?? null;
      this.selectHistoryNode(next?.id ?? null);
    }
    if (this.forkParentNodeId && res.deletedIds.includes(this.forkParentNodeId)) {
      this.forkParentNodeId = null;
    }
    this.notifyStoreChanged('history');
    this.render();
  }

  private async handleToggleStar(nodeId: string): Promise<void> {
    const res = toggleHistoryNodeStar(this.history, nodeId);
    if (!res.updated) return;
    this.history = res.nodes;
    await this.store.saveHistoryNode(res.updated);
    this.notifyStoreChanged('history');
    this.render();
  }

  private renderStatusAlerts(target: HTMLElement): void {
    // IndexedDB 연결 실패 시 임시 메모리 모드 경고
    if (!this.host.isDemoMode && this.store.isUsingMemoryFallback()) {
      const dbAlert = document.createElement('div');
      dbAlert.className = 'remix-vlm-alert';
      dbAlert.textContent =
        '로컬 DB(IndexedDB)를 열지 못해 임시 메모리 모드로 동작 중입니다. 창을 닫으면 리믹스 기록이 유지되지 않습니다.';
      target.appendChild(dbAlert);
    }

    // VLM 미설정 경고
    if (!this.isEffectiveProviderReady()) {
      const alert = document.createElement('div');
      alert.className = 'remix-vlm-alert';
      const msg = document.createElement('span');
      msg.textContent = '리믹스 실행에는 VLM/LLM 설정이 필요합니다.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link-btn';
      btn.textContent = 'VLM 설정 열기';
      btn.addEventListener('click', () => this.host.onOpenVlmSettings());
      alert.append(msg, btn);
      target.appendChild(alert);
    }
  }

  private renderReferenceImagesCard(isAdv: boolean): HTMLElement {
    const card = document.createElement('section');
    card.className = 'remix-card remix-ref-card';
    card.appendChild(this.renderReferenceImagesBlock(isAdv));
    return card;
  }

  private render(): void {
    const root = this.host.container;
    const isAdv = this.prefs.uiMode === 'advanced';
    const isWorkspace = this.layoutMode === 'workspace';
    root.classList.toggle('is-workspace', isWorkspace);
    root.replaceChildren();

    if (isWorkspace) {
      const topStack = document.createElement('div');
      topStack.className = 'remix-ws-top';
      topStack.appendChild(this.renderToolbar(isAdv));
      this.renderStatusAlerts(topStack);
      root.appendChild(topStack);

      const grid = document.createElement('div');
      grid.className = 'remix-ws-grid';

      // 좌 컬럼: 재료 카드 보관함 + 멀티 레퍼런스 이미지
      const colLeft = document.createElement('div');
      colLeft.className = 'remix-ws-col remix-ws-col-left';
      colLeft.append(
        this.renderMaterialCardsSection(isAdv),
        this.renderReferenceImagesCard(isAdv),
      );

      // 중 컬럼: 리믹스 설정 · 지시문 · 실행 + 결과 · 3안 탭 · 칩 드로어
      const colCenter = document.createElement('div');
      colCenter.className = 'remix-ws-col remix-ws-col-center';
      colCenter.append(
        this.renderRemixControlsSection(isAdv, false),
        this.renderResultSection(isAdv),
      );

      // 우 컬럼: 분기 히스토리 트리 + 상세 Diff (항상 펼쳐진 전체 높이)
      const colRight = document.createElement('div');
      colRight.className = 'remix-ws-col remix-ws-col-right';
      colRight.appendChild(this.renderHistorySection(isAdv, true));

      grid.append(colLeft, colCenter, colRight);
      root.appendChild(grid);
      return;
    }

    // 사이드패널(420px) 기본 1컬럼 세로 스택
    root.appendChild(this.renderToolbar(isAdv));
    this.renderStatusAlerts(root);
    root.appendChild(this.renderMaterialCardsSection(isAdv));
    root.appendChild(this.renderRemixControlsSection(isAdv, true));
    root.appendChild(this.renderResultSection(isAdv));
    root.appendChild(this.renderHistorySection(isAdv, false));
  }

  private renderToolbar(isAdv: boolean): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'remix-toolbar-stack';

    const bar = document.createElement('div');
    bar.className = 'remix-toolbar';

    const recipeWrap = document.createElement('div');
    recipeWrap.className = 'remix-recipe-wrap';

    const recipeSelect = document.createElement('select');
    recipeSelect.setAttribute('aria-label', '리믹스 레시피 프리셋');

    const builtinGroup = document.createElement('optgroup');
    builtinGroup.label = '내장 레시피';
    for (const recipe of BUILTIN_REMIX_RECIPES) {
      const opt = document.createElement('option');
      opt.value = recipe.id;
      opt.textContent = `프리셋: ${recipe.name}`;
      if (recipe.id === this.prefs.activeRecipeId) opt.selected = true;
      builtinGroup.appendChild(opt);
    }
    recipeSelect.appendChild(builtinGroup);

    if (this.customRecipes.length > 0) {
      const customGroup = document.createElement('optgroup');
      customGroup.label = '내 커스텀 레시피';
      for (const recipe of this.customRecipes) {
        const opt = document.createElement('option');
        opt.value = recipe.id;
        opt.textContent = `★ ${recipe.name}`;
        if (recipe.id === this.prefs.activeRecipeId) opt.selected = true;
        customGroup.appendChild(opt);
      }
      recipeSelect.appendChild(customGroup);
    }

    recipeSelect.addEventListener('change', () => {
      this.applyRecipe(recipeSelect.value);
    });
    recipeWrap.appendChild(recipeSelect);

    const modeToggle = document.createElement('div');
    modeToggle.className = 'remix-mode-toggle';
    modeToggle.setAttribute('role', 'group');
    modeToggle.setAttribute('aria-label', '리믹스 화면 밀도 모드');

    for (const mode of ['simple', 'advanced'] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `remix-mode-btn${this.prefs.uiMode === mode ? ' is-active' : ''}`;
      btn.textContent = mode === 'simple' ? '심플' : '고급';
      btn.addEventListener('click', () => {
        if (this.prefs.uiMode === mode) return;
        this.prefs.uiMode = mode;
        void this.persistPrefs();
        this.render();
      });
      modeToggle.appendChild(btn);
    }

    bar.append(recipeWrap, modeToggle);
    if (this.layoutMode === 'sidepanel' && this.host.onOpenFullPage) {
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'remix-expand-btn';
      expandBtn.textContent = '↗ 넓게';
      expandBtn.title = '새 탭에서 풀사이즈 3컬럼 워크스페이스로 넓게 보기';
      expandBtn.setAttribute('aria-label', '새 탭에서 넓게 보기');
      expandBtn.addEventListener('click', () => this.host.onOpenFullPage?.());
      bar.appendChild(expandBtn);
    }
    wrap.appendChild(bar);

    // 고급 모드 전용 커스텀 레시피 관리 바 (저장·수정·삭제·JSON Export/Import)
    if (isAdv) {
      const activeRecipe = this.getActiveRecipe();
      const isCustomActive = Boolean(activeRecipe && !activeRecipe.builtin);

      const recipeBar = document.createElement('div');
      recipeBar.className = 'remix-recipe-bar';

      const leftGroup = document.createElement('div');
      leftGroup.className = 'remix-row-actions';

      const saveToggleBtn = document.createElement('button');
      saveToggleBtn.type = 'button';
      saveToggleBtn.className = 'remix-tiny-btn';
      saveToggleBtn.textContent = this.recipeFormOpen ? '저장 닫기' : '+ 현재 설정 저장';
      saveToggleBtn.addEventListener('click', () => {
        this.recipeFormOpen = !this.recipeFormOpen;
        if (this.recipeFormOpen && isCustomActive && activeRecipe) {
          this.recipeNameDraft = activeRecipe.name;
          this.recipeDescDraft = activeRecipe.description;
        } else if (this.recipeFormOpen) {
          this.recipeNameDraft = '';
          this.recipeDescDraft = '';
        }
        this.render();
      });
      leftGroup.appendChild(saveToggleBtn);

      if (isCustomActive) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'remix-tiny-btn remix-tiny-danger';
        delBtn.textContent = '삭제';
        delBtn.title = '현재 선택된 커스텀 레시피 삭제';
        delBtn.addEventListener('click', () => void this.handleDeleteActiveCustomRecipe());
        leftGroup.appendChild(delBtn);
      }

      const rightGroup = document.createElement('div');
      rightGroup.className = 'remix-row-actions';

      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'remix-tiny-btn';
      exportBtn.textContent = 'JSON 내보내기';
      exportBtn.disabled = this.customRecipes.length === 0;
      exportBtn.addEventListener('click', () => this.handleExportCustomRecipes());

      const importInput = document.createElement('input');
      importInput.type = 'file';
      importInput.accept = '.json,application/json';
      importInput.className = 'is-hidden';
      importInput.setAttribute('aria-label', '커스텀 레시피 JSON 가져오기');
      importInput.addEventListener('change', () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (file) void this.handleImportCustomRecipes(file);
      });

      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'remix-tiny-btn';
      importBtn.textContent = '가져오기';
      importBtn.addEventListener('click', () => importInput.click());

      rightGroup.append(exportBtn, importBtn, importInput);
      recipeBar.append(leftGroup, rightGroup);
      wrap.appendChild(recipeBar);

      if (this.recipeFormOpen) {
        const form = document.createElement('div');
        form.className = 'remix-manual-form';

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.placeholder = '커스텀 레시피 이름 (예: 수묵 무협 3안)';
        nameInput.value = this.recipeNameDraft;
        nameInput.addEventListener('input', () => {
          this.recipeNameDraft = nameInput.value;
        });

        const descInput = document.createElement('input');
        descInput.type = 'text';
        descInput.placeholder = '설명 (선택)';
        descInput.value = this.recipeDescDraft;
        descInput.addEventListener('input', () => {
          this.recipeDescDraft = descInput.value;
        });

        const btnRow = document.createElement('div');
        btnRow.className = 'remix-recipe-form-btns';

        if (isCustomActive) {
          const updateBtn = document.createElement('button');
          updateBtn.type = 'button';
          updateBtn.className = 'btn btn-ghost btn-sm';
          updateBtn.textContent = '현재 레시피 덮어쓰기';
          updateBtn.addEventListener('click', () => void this.handleSaveCustomRecipe(true));
          btnRow.appendChild(updateBtn);
        }

        const createBtn = document.createElement('button');
        createBtn.type = 'button';
        createBtn.className = 'btn btn-primary btn-sm';
        createBtn.textContent = '새 레시피로 저장';
        createBtn.addEventListener('click', () => void this.handleSaveCustomRecipe(false));
        btnRow.appendChild(createBtn);

        form.append(nameInput, descInput, btnRow);
        wrap.appendChild(form);
      }
    }

    return wrap;
  }

  private renderMaterialCardsSection(isAdv: boolean): HTMLElement {
    const section = document.createElement('section');
    section.className = 'remix-card';

    const selectedCount = this.getSelectedCardInputs().length;
    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const title = document.createElement('div');
    title.className = 'remix-card-title';
    const label = document.createElement('span');
    label.textContent = '재료 카드';
    const countSpan = document.createElement('span');
    countSpan.className = 'meta-muted';
    countSpan.textContent = `${selectedCount}/${this.cards.length} 선택`;
    title.append(label, countSpan);

    const actions = document.createElement('div');
    actions.className = 'remix-card-actions';

    const btnAddManual = document.createElement('button');
    btnAddManual.type = 'button';
    btnAddManual.className = 'link-btn';
    btnAddManual.textContent = this.manualFormOpen ? '입력 닫기' : '+ 직접 입력';
    btnAddManual.addEventListener('click', () => {
      this.manualFormOpen = !this.manualFormOpen;
      this.render();
    });
    actions.appendChild(btnAddManual);

    if (selectedCount > 0) {
      const btnClearSel = document.createElement('button');
      btnClearSel.type = 'button';
      btnClearSel.className = 'link-btn';
      btnClearSel.textContent = '선택 해제';
      btnClearSel.addEventListener('click', () => {
        for (const entry of this.selectionMap.values()) entry.selected = false;
        this.render();
      });
      actions.appendChild(btnClearSel);
    }

    head.append(title, actions);
    section.appendChild(head);

    if (this.manualFormOpen) {
      const form = document.createElement('div');
      form.className = 'remix-manual-form';

      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.placeholder = '카드 이름 (선택 · 비우면 자동 요약)';
      titleInput.value = this.manualTitleDraft;
      titleInput.addEventListener('input', () => {
        this.manualTitleDraft = titleInput.value;
      });

      const textArea = document.createElement('textarea');
      textArea.rows = 3;
      textArea.placeholder = '쉼표 태그나 자연어 프롬프트를 붙여넣으세요...';
      textArea.value = this.manualTextDraft;
      textArea.addEventListener('input', () => {
        this.manualTextDraft = textArea.value;
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary btn-sm';
      saveBtn.textContent = '재료 카드로 추가';
      saveBtn.addEventListener('click', async () => {
        const raw = this.manualTextDraft.trim();
        if (!raw) {
          this.host.onShowToast('프롬프트 텍스트를 입력해 주세요.');
          return;
        }
        try {
          await this.addCardFromSnapshot({
            tags: [],
            v5Details: [],
            rawText: raw,
            sourceKind: 'manual',
            suggestedTitle: this.manualTitleDraft.trim() || undefined,
            sourceMeta: '직접 입력',
          });
          this.manualTitleDraft = '';
          this.manualTextDraft = '';
          this.manualFormOpen = false;
          this.host.onShowToast('직접 입력 프롬프트를 카드로 추가했습니다.');
          this.render();
        } catch (err) {
          this.errorMessage = err instanceof Error ? err.message : String(err);
          this.render();
        }
      });

      form.append(titleInput, textArea, saveBtn);
      section.appendChild(form);
    }

    const list = document.createElement('div');
    list.className = 'remix-card-list';

    if (this.cards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'remix-empty-hint';
      empty.textContent =
        '보관함이 비어 있습니다. "태그 결과" 탭에서 [+ 리믹스] 버튼으로 추출 프롬프트를 보내거나 [+ 직접 입력]으로 추가하세요.';
      list.appendChild(empty);
    } else {
      this.cards.forEach((card, idx) => {
        const sel = this.ensureSelectionEntry(card.id, false);
        const item = document.createElement('div');
        item.className = `remix-material-item${sel.selected ? ' is-selected' : ''}`;

        const mainRow = document.createElement('div');
        mainRow.className = 'remix-material-main';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'remix-material-check';
        checkbox.checked = sel.selected;
        checkbox.setAttribute('aria-label', `${card.title} 선택`);
        checkbox.addEventListener('change', () => {
          if (
            checkbox.checked &&
            this.getSelectedCardInputs().length >= MAX_REMIX_CARDS_PER_RUN
          ) {
            checkbox.checked = false;
            this.host.onShowToast(
              `한 번에 최대 ${MAX_REMIX_CARDS_PER_RUN}개의 재료 카드만 선택할 수 있습니다.`,
            );
            return;
          }
          if (
            checkbox.checked &&
            sel.includeImage &&
            card.sourceImageAssetId &&
            (this.refAttachBusy || this.getTotalRefImageCount() >= MAX_REMIX_REFERENCE_IMAGES)
          ) {
            sel.includeImage = false;
            this.host.onShowToast(
              `최대 ${MAX_REMIX_REFERENCE_IMAGES}장 제한으로 이 카드의 이미지 참조를 자동 해제했습니다.`,
            );
          }
          sel.selected = checkbox.checked;
          this.render();
        });
        mainRow.appendChild(checkbox);

        const codePill = document.createElement('span');
        codePill.className = 'remix-code-pill';
        codePill.textContent = makeCardCode(idx);
        mainRow.appendChild(codePill);

        const thumbUrl = card.thumbAssetId ? this.thumbUrlCache.get(card.thumbAssetId) : undefined;
        if (thumbUrl) {
          const img = document.createElement('img');
          img.className = 'remix-material-thumb';
          img.src = thumbUrl;
          img.alt = card.title;
          mainRow.appendChild(img);
        }

        const info = document.createElement('div');
        info.className = 'remix-material-info';
        const nameEl = document.createElement('div');
        nameEl.className = 'remix-material-name';
        nameEl.textContent = card.title;
        nameEl.title = card.rawText;

        const metaEl = document.createElement('div');
        metaEl.className = 'remix-material-meta';
        const detailPart = card.v5Details.length > 0 ? ` · V5 ${card.v5Details.length}` : '';
        const imgPart =
          sel.selected && sel.includeImage && card.sourceImageAssetId ? ' · 이미지 참조 ON' : '';
        const sourcePart = card.sourceMeta ? ` · ${card.sourceMeta}` : '';
        metaEl.textContent = `태그 ${card.tags.length}개${detailPart}${imgPart}${sourcePart}`;
        info.append(nameEl, metaEl);
        mainRow.appendChild(info);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'remix-icon-del';
        delBtn.textContent = '×';
        delBtn.title = '카드 삭제';
        delBtn.setAttribute('aria-label', `${card.title} 삭제`);
        delBtn.addEventListener('click', () => void this.handleDeleteCard(card.id));
        mainRow.appendChild(delBtn);

        item.appendChild(mainRow);

        // 고급 모드 + 선택된 카드에만 역할 · 비중 · 이미지 참조 ON/OFF 컨트롤 표시
        if (isAdv && sel.selected) {
          const advRow = document.createElement('div');
          advRow.className = 'remix-material-adv';

          const roleSelect = document.createElement('select');
          roleSelect.setAttribute('aria-label', `${card.title} 역할`);
          for (const role of CARD_ROLES) {
            const opt = document.createElement('option');
            opt.value = role;
            opt.textContent = `역할: ${REMIX_CARD_ROLE_LABELS[role]}`;
            if (sel.role === role) opt.selected = true;
            roleSelect.appendChild(opt);
          }
          roleSelect.addEventListener('change', () => {
            sel.role = roleSelect.value as RemixCardRole;
          });

          const weightSelect = document.createElement('select');
          weightSelect.setAttribute('aria-label', `${card.title} 비중`);
          for (const w of WEIGHT_LEVELS) {
            const opt = document.createElement('option');
            opt.value = w;
            opt.textContent = `비중: ${REMIX_WEIGHT_LABELS[w]}`;
            if (sel.weight === w) opt.selected = true;
            weightSelect.appendChild(opt);
          }
          weightSelect.addEventListener('change', () => {
            sel.weight = weightSelect.value as RemixWeightLevel;
          });

          const imgRefBtn = document.createElement('button');
          imgRefBtn.type = 'button';
          const hasSourceImg = Boolean(card.sourceImageAssetId);
          const isImgOn = hasSourceImg && sel.includeImage;
          imgRefBtn.className = `remix-imgref-btn${isImgOn ? ' is-active' : ''}`;
          imgRefBtn.disabled = !hasSourceImg || this.refAttachBusy;
          imgRefBtn.textContent = isImgOn ? '🖼️ 참조 ON' : '🖼️ 참조';
          imgRefBtn.title = hasSourceImg
            ? '이 카드의 원본 이미지도 VLM에 함께 전송합니다 (기본 OFF)'
            : '원본 이미지가 없는 텍스트 카드입니다';
          imgRefBtn.setAttribute('aria-pressed', String(isImgOn));
          imgRefBtn.addEventListener('click', () => this.handleToggleCardIncludeImage(card.id));

          advRow.append(roleSelect, weightSelect, imgRefBtn);
          item.appendChild(advRow);
        }

        list.appendChild(item);
      });
    }

    section.appendChild(list);
    return section;
  }

  private renderReferenceImagesBlock(isAdv: boolean): HTMLElement {
    const box = document.createElement('div');
    box.className = `remix-ref-zone${this.refDragOver ? ' is-dragover' : ''}`;

    const cardImgCount = countSelectedCardImages(this.cards, this.selectionMap);
    const totalImages = cardImgCount + this.referenceImages.length;

    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'remix-ref-title';
    const lbl = document.createElement('span');
    lbl.textContent = `레퍼런스 이미지 (${totalImages}/${MAX_REMIX_REFERENCE_IMAGES})`;
    titleWrap.appendChild(lbl);
    if (cardImgCount > 0) {
      const sub = document.createElement('span');
      sub.className = 'meta-muted';
      sub.textContent = `카드 ${cardImgCount} + 첨부 ${this.referenceImages.length}`;
      titleWrap.appendChild(sub);
    }

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.multiple = true;
    fileInput.className = 'is-hidden';
    fileInput.setAttribute('aria-label', '레퍼런스 이미지 선택');
    fileInput.addEventListener('change', () => {
      const files = fileInput.files ? Array.from(fileInput.files) : [];
      fileInput.value = '';
      if (files.length > 0) void this.handleAttachReferenceFiles(files);
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'remix-tiny-btn';
    addBtn.disabled = this.refAttachBusy || totalImages >= MAX_REMIX_REFERENCE_IMAGES;
    addBtn.textContent = this.refAttachBusy ? '압축 중...' : '+ 이미지 첨부';
    addBtn.addEventListener('click', () => fileInput.click());

    head.append(titleWrap, addBtn, fileInput);
    box.appendChild(head);

    // 드래그&드롭 바인딩
    box.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      if (!this.refDragOver) {
        this.refDragOver = true;
        box.classList.add('is-dragover');
      }
    });
    box.addEventListener('dragleave', (ev) => {
      if (ev.target === box) {
        this.refDragOver = false;
        box.classList.remove('is-dragover');
      }
    });
    box.addEventListener('drop', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.refDragOver = false;
      box.classList.remove('is-dragover');
      const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
      if (files.length > 0) void this.handleAttachReferenceFiles(files);
    });

    // 활성 카드 이미지 참조 요약 칩
    const activeCardRefs = this.getSelectedCardInputs().filter((sel) => sel.includeImage);
    if (activeCardRefs.length > 0) {
      const cardRefRow = document.createElement('div');
      cardRefRow.className = 'remix-chip-row';
      for (const sel of activeCardRefs) {
        const card = this.cards.find((c) => c.id === sel.cardId);
        if (!card) continue;
        const pill = document.createElement('span');
        pill.className = 'remix-cardref-pill';
        pill.textContent = `🖼️ 카드 ${sel.displayCode ?? ''} (${card.title.slice(0, 14)})`;
        cardRefRow.appendChild(pill);
      }
      box.appendChild(cardRefRow);
    }

    if (this.referenceImages.length === 0) {
      const dropHint = document.createElement('div');
      dropHint.className = 'remix-ref-hint';
      dropHint.textContent =
        '이미지를 드롭하거나 Ctrl+V로 붙여넣으세요 (자동 768px 압축 · 최대 6장)';
      box.appendChild(dropHint);
    } else {
      const strip = document.createElement('div');
      strip.className = 'remix-ref-strip';

      for (const ref of this.referenceImages) {
        const cardEl = document.createElement('div');
        cardEl.className = 'remix-ref-item';

        const thumbBox = document.createElement('div');
        thumbBox.className = 'remix-ref-thumb-wrap';
        const thumbSrc = this.thumbUrlCache.get(ref.id);
        if (thumbSrc) {
          const img = document.createElement('img');
          img.className = 'remix-ref-thumb';
          img.src = thumbSrc;
          img.alt = ref.label || '레퍼런스 이미지';
          thumbBox.appendChild(img);
        } else {
          const placeholder = document.createElement('div');
          placeholder.className = 'remix-ref-thumb remix-ref-thumb-empty';
          placeholder.textContent = 'IMG';
          thumbBox.appendChild(placeholder);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'remix-ref-del';
        delBtn.textContent = '×';
        delBtn.title = '레퍼런스 제거';
        delBtn.setAttribute('aria-label', '레퍼런스 이미지 제거');
        delBtn.addEventListener('click', () => void this.handleDeleteReferenceImage(ref.id));
        thumbBox.appendChild(delBtn);

        cardEl.appendChild(thumbBox);

        if (isAdv) {
          const roleSel = document.createElement('select');
          roleSel.className = 'remix-ref-role-select';
          roleSel.setAttribute('aria-label', `${ref.label || '레퍼런스'} 역할`);
          for (const role of REFERENCE_IMAGE_ROLES) {
            const opt = document.createElement('option');
            opt.value = role;
            opt.textContent = REFERENCE_IMAGE_ROLE_LABELS[role];
            if (ref.role === role) opt.selected = true;
            roleSel.appendChild(opt);
          }
          roleSel.addEventListener('change', () => {
            this.handleChangeReferenceRole(ref.id, roleSel.value as ReferenceImageRole);
          });
          cardEl.appendChild(roleSel);
        } else {
          const cap = document.createElement('div');
          cap.className = 'remix-ref-cap';
          cap.textContent = ref.label || REFERENCE_IMAGE_ROLE_LABELS[ref.role];
          cap.title = cap.textContent;
          cardEl.appendChild(cap);
        }

        strip.appendChild(cardEl);
      }

      box.appendChild(strip);
    }

    return box;
  }

  private renderRemixControlsSection(isAdv: boolean, includeRefBlock = true): HTMLElement {
    const section = document.createElement('section');
    section.className = 'remix-card';

    // 4단계 창의성 스펙트럼
    const segHead = document.createElement('div');
    segHead.className = 'remix-card-head';
    const segTitle = document.createElement('div');
    segTitle.className = 'remix-card-title';
    segTitle.textContent = '리믹스 성향';
    const tempMeta = document.createElement('span');
    tempMeta.className = 'meta-muted';
    tempMeta.textContent = `temp ${REMIX_CREATIVITY_METAS[this.prefs.creativity].temperature.toFixed(2)}`;
    segHead.append(segTitle, tempMeta);
    section.appendChild(segHead);

    const seg = document.createElement('div');
    seg.className = 'remix-creativity-seg';
    for (const mode of REMIX_CREATIVITY_ORDER) {
      const meta = REMIX_CREATIVITY_METAS[mode];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `remix-seg-btn${this.prefs.creativity === mode ? ' is-active' : ''}`;
      btn.textContent = meta.shortLabel;
      btn.title = `${meta.label}: ${meta.description}`;
      btn.addEventListener('click', () => {
        this.prefs.creativity = mode;
        void this.persistPrefs();
        this.render();
      });
      seg.appendChild(btn);
    }
    section.appendChild(seg);

    const hint = document.createElement('p');
    hint.className = 'remix-hint-line';
    hint.textContent = REMIX_CREATIVITY_METAS[this.prefs.creativity].description;
    section.appendChild(hint);

    // 고급 모드 전용 제어 영역 (보존 잠금 · 출력 포맷 · 충돌 해결 · 1안/3안 비교 · 프로바이더)
    if (isAdv) {
      const lockLabel = document.createElement('div');
      lockLabel.className = 'remix-field-label';
      lockLabel.textContent = '보존 잠금 (변경 방지 슬롯)';
      const lockRow = document.createElement('div');
      lockRow.className = 'remix-chip-row';
      for (const lock of SLOT_LOCKS) {
        const active = this.prefs.lockedSlots.includes(lock);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `remix-mini-chip${active ? ' is-active' : ''}`;
        chip.textContent = `${active ? '🔒 ' : ''}${REMIX_SLOT_LOCK_LABELS[lock]}`;
        chip.addEventListener('click', () => {
          if (active) {
            this.prefs.lockedSlots = this.prefs.lockedSlots.filter((l) => l !== lock);
          } else {
            this.prefs.lockedSlots = [...this.prefs.lockedSlots, lock];
          }
          void this.persistPrefs();
          this.render();
        });
        lockRow.appendChild(chip);
      }
      lockLabel.appendChild(lockRow);
      section.appendChild(lockLabel);

      // 1안 / 3안 비교 토글
      const variantWrap = document.createElement('div');
      variantWrap.className = 'remix-field-label';
      variantWrap.textContent = '생성 후보 수';
      const variantSeg = document.createElement('div');
      variantSeg.className = 'remix-two-seg';
      for (const three of [false, true] as const) {
        const vBtn = document.createElement('button');
        vBtn.type = 'button';
        vBtn.className = `remix-seg-btn${this.prefs.generateThreeVariants === three ? ' is-active' : ''}`;
        vBtn.textContent = three ? '3안 동시 비교 (보수·균형·파격)' : '1안 생성 (빠름)';
        vBtn.addEventListener('click', () => {
          if (this.prefs.generateThreeVariants === three) return;
          this.prefs.generateThreeVariants = three;
          void this.persistPrefs();
          this.render();
        });
        variantSeg.appendChild(vBtn);
      }
      variantWrap.appendChild(variantSeg);
      section.appendChild(variantWrap);

      const grid = document.createElement('div');
      grid.className = 'remix-adv-grid';

      const profileWrap = document.createElement('label');
      profileWrap.className = 'remix-field-label';
      profileWrap.textContent = '출력 포맷';
      const profileSel = document.createElement('select');
      profileSel.className = 'remix-select-sm';
      for (const p of OUTPUT_PROFILES) {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = REMIX_OUTPUT_PROFILE_LABELS[p];
        if (this.prefs.outputProfile === p) opt.selected = true;
        profileSel.appendChild(opt);
      }
      profileSel.addEventListener('change', () => {
        this.prefs.outputProfile = profileSel.value as RemixOutputProfile;
        void this.persistPrefs();
      });
      profileWrap.appendChild(profileSel);

      const conflictWrap = document.createElement('label');
      conflictWrap.className = 'remix-field-label';
      conflictWrap.textContent = '충돌 해결';
      const conflictSel = document.createElement('select');
      conflictSel.className = 'remix-select-sm';
      for (const c of CONFLICT_POLICIES) {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = REMIX_CONFLICT_POLICY_LABELS[c];
        if (this.prefs.conflictPolicy === c) opt.selected = true;
        conflictSel.appendChild(opt);
      }
      conflictSel.addEventListener('change', () => {
        this.prefs.conflictPolicy = conflictSel.value as RemixConflictPolicy;
        void this.persistPrefs();
      });
      conflictWrap.appendChild(conflictSel);

      const providerWrap = document.createElement('label');
      providerWrap.className = 'remix-field-label';
      providerWrap.textContent = '모델 백엔드';
      const providerSel = document.createElement('select');
      providerSel.className = 'remix-select-sm';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      const activeProvider = this.host.getVlmSettings().activeProvider;
      defOpt.textContent = `기본 (${VLM_PROVIDER_METAS[activeProvider].shortLabel})`;
      if (!this.providerOverride) defOpt.selected = true;
      providerSel.appendChild(defOpt);
      for (const pid of VLM_PROVIDER_ORDER) {
        const opt = document.createElement('option');
        opt.value = pid;
        opt.textContent = VLM_PROVIDER_METAS[pid].shortLabel;
        if (this.providerOverride === pid) opt.selected = true;
        providerSel.appendChild(opt);
      }
      providerSel.addEventListener('change', () => {
        this.providerOverride = providerSel.value
          ? (providerSel.value as VlmProviderId)
          : undefined;
        this.render();
      });
      providerWrap.appendChild(providerSel);

      const koToggleWrap = document.createElement('label');
      koToggleWrap.className = 'toggle-chip';
      koToggleWrap.style.alignSelf = 'end';
      const koInput = document.createElement('input');
      koInput.type = 'checkbox';
      koInput.checked = this.prefs.includeKorean;
      koInput.addEventListener('change', () => {
        this.prefs.includeKorean = koInput.checked;
        void this.persistPrefs();
      });
      const koText = document.createElement('span');
      koText.textContent = '한글 요약 함께 수신';
      koToggleWrap.append(koInput, koText);

      grid.append(profileWrap, conflictWrap, providerWrap, koToggleWrap);
      section.appendChild(grid);
    }

    // 지시 / 컨셉 프롬프트 입력
    const instrLabel = document.createElement('label');
    instrLabel.className = 'remix-field-label';
    instrLabel.textContent = '지시 / 컨셉 프롬프트 (선택 · 한글 가능)';
    const instrInput = document.createElement('textarea');
    instrInput.className = 'remix-textarea';
    instrInput.rows = 2;
    instrInput.placeholder = '예: 체형은 유지하고 퓨전 무협 판타지 스타일로 변환';
    instrInput.value = this.instruction;
    instrInput.addEventListener('input', () => {
      this.instruction = instrInput.value;
    });
    instrLabel.appendChild(instrInput);
    section.appendChild(instrLabel);

    const snippetRow = document.createElement('div');
    snippetRow.className = 'remix-chip-row';
    for (const snip of QUICK_INSTRUCTION_SNIPPETS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'remix-mini-chip';
      chip.textContent = `+ ${snip.label}`;
      chip.title = snip.text;
      chip.addEventListener('click', () => {
        this.instruction = this.instruction.trim()
          ? `${this.instruction.trim()}, ${snip.text}`
          : snip.text;
        this.render();
      });
      snippetRow.appendChild(chip);
    }
    section.appendChild(snippetRow);

    if (isAdv) {
      const avoidLabel = document.createElement('label');
      avoidLabel.className = 'remix-field-label';
      avoidLabel.textContent = '제외 조건 (Avoid · 선택)';
      const avoidInput = document.createElement('input');
      avoidInput.type = 'text';
      avoidInput.className = 'remix-input-sm';
      avoidInput.placeholder = '예: 원본 배경 제거, 현대 무기 제외';
      avoidInput.value = this.avoid;
      avoidInput.addEventListener('input', () => {
        this.avoid = avoidInput.value;
      });
      avoidLabel.appendChild(avoidInput);
      section.appendChild(avoidLabel);
    }

    // 멀티 레퍼런스 이미지 첨부 & 드롭존 (워크스페이스 모드에서는 좌 컬럼 독립 카드로 분리 표시)
    if (includeRefBlock) {
      section.appendChild(this.renderReferenceImagesBlock(isAdv));
    }

    // Fork 기준 배너
    if (this.forkParentNodeId) {
      const forkNode = this.history.find((n) => n.id === this.forkParentNodeId);
      const forkBanner = document.createElement('div');
      forkBanner.className = 'remix-fork-banner';
      const txt = document.createElement('span');
      txt.textContent = `분기 기준: ${forkNode?.branchLabel || forkNode?.output.composedText.slice(0, 28) || this.forkParentNodeId}`;
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'link-btn';
      clearBtn.textContent = '분기 해제';
      clearBtn.addEventListener('click', () => {
        this.forkParentNodeId = null;
        this.render();
      });
      forkBanner.append(txt, clearBtn);
      section.appendChild(forkBanner);
    }

    // 실행 버튼
    const runRow = document.createElement('div');
    runRow.className = 'remix-run-row';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'remix-btn-run';
    runBtn.textContent = this.isRunning
      ? '리믹스 생성 중... (클릭해 취소)'
      : this.forkParentNodeId
        ? this.prefs.generateThreeVariants
          ? '이 시점에서 3안 분기 리믹스 생성'
          : '이 시점에서 분기 리믹스 생성'
        : this.prefs.generateThreeVariants
          ? '3안 비교 리믹스 생성'
          : '리믹스 프롬프트 생성';
    runBtn.addEventListener('click', () => void this.handleRunRemix());
    runRow.appendChild(runBtn);
    section.appendChild(runRow);

    if (this.errorMessage) {
      const errBox = document.createElement('div');
      errBox.className = 'remix-error-box';
      errBox.textContent = this.errorMessage;
      section.appendChild(errBox);
    }

    return section;
  }

  private renderResultSection(_isAdv: boolean): HTMLElement {
    const section = document.createElement('section');
    section.className = 'remix-card';

    const active = this.getActiveNode();
    const activeIdx = active ? this.history.findIndex((n) => n.id === active.id) : -1;

    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const title = document.createElement('div');
    title.className = 'remix-card-title';
    const titleTxt = document.createElement('span');
    titleTxt.textContent = '리믹스 결과';
    title.appendChild(titleTxt);

    if (this.history.length > 0 && activeIdx >= 0) {
      const stepNav = document.createElement('div');
      stepNav.className = 'remix-step-nav';

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'remix-step-btn';
      prevBtn.textContent = '◀';
      prevBtn.disabled = activeIdx <= 0;
      prevBtn.title = '이전 히스토리';
      prevBtn.addEventListener('click', () => {
        if (activeIdx > 0) {
          this.selectHistoryNode(this.history[activeIdx - 1].id);
          this.render();
        }
      });

      const counter = document.createElement('span');
      counter.className = 'meta-muted';
      counter.textContent = `${activeIdx + 1}/${this.history.length}`;

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'remix-step-btn';
      nextBtn.textContent = '▶';
      nextBtn.disabled = activeIdx < 0 || activeIdx >= this.history.length - 1;
      nextBtn.title = '다음 히스토리';
      nextBtn.addEventListener('click', () => {
        if (activeIdx >= 0 && activeIdx < this.history.length - 1) {
          this.selectHistoryNode(this.history[activeIdx + 1].id);
          this.render();
        }
      });

      stepNav.append(prevBtn, counter, nextBtn);
      title.appendChild(stepNav);
    }

    const actions = document.createElement('div');
    actions.className = 'remix-card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-primary btn-sm';
    copyBtn.textContent = '복사';
    copyBtn.disabled = !this.resultTextDraft.trim();
    copyBtn.addEventListener('click', async () => {
      if (!this.resultTextDraft.trim()) return;
      try {
        await navigator.clipboard.writeText(this.resultTextDraft.trim());
        this.host.onShowToast('리믹스 프롬프트를 복사했습니다.');
      } catch {
        this.host.onShowToast('클립보드 복사에 실패했습니다.');
      }
    });

    const promoteBtn = document.createElement('button');
    promoteBtn.type = 'button';
    promoteBtn.className = 'btn btn-ghost btn-sm';
    promoteBtn.textContent = '+ 카드 승격';
    promoteBtn.title = '이 리믹스 결과를 다시 재료 카드로 올려 연쇄 리믹스합니다';
    promoteBtn.disabled = !active || !this.resultTextDraft.trim();
    promoteBtn.addEventListener('click', () => void this.handlePromoteActiveNode());

    actions.append(promoteBtn, copyBtn);
    head.append(title, actions);
    section.appendChild(head);

    if (!active) {
      const empty = document.createElement('div');
      empty.className = 'remix-empty-hint';
      empty.textContent = '리믹스를 실행하면 결과가 여기에 표시되며 자동으로 히스토리에 기록됩니다.';
      section.appendChild(empty);
      return section;
    }

    // 3안 비교 세그먼트 탭 (같은 variantGroupId 소속 형제 노드가 2개 이상일 때)
    const variantSiblings = getVariantGroupNodes(this.history, active);
    if (variantSiblings.length > 1) {
      const variantTabs = document.createElement('div');
      variantTabs.className = 'remix-variant-tabs';
      variantTabs.setAttribute('role', 'tablist');
      variantTabs.setAttribute('aria-label', '3안 결과 비교 탭');
      for (const sibling of variantSiblings) {
        const tabBtn = document.createElement('button');
        tabBtn.type = 'button';
        tabBtn.setAttribute('role', 'tab');
        const isCurrent = sibling.id === active.id;
        tabBtn.setAttribute('aria-selected', String(isCurrent));
        tabBtn.className = `remix-variant-tab${isCurrent ? ' is-active' : ''}`;
        const vLabel = sibling.variantLabel
          ? REMIX_VARIANT_LABELS[sibling.variantLabel]
          : '후보';
        tabBtn.textContent = vLabel;
        tabBtn.addEventListener('click', () => {
          if (sibling.id === this.activeNodeId) return;
          this.selectHistoryNode(sibling.id);
          this.render();
        });
        variantTabs.appendChild(tabBtn);
      }
      section.appendChild(variantTabs);
    }

    const editor = document.createElement('textarea');
    editor.className = 'remix-result-textarea';
    editor.setAttribute('aria-label', '리믹스 결과 프롬프트');
    editor.value = this.resultTextDraft;
    editor.addEventListener('input', () => {
      this.editDraftSeq += 1;
      this.resultTextDraft = editor.value;
      const nextDirty = editor.value.trim() !== active.output.composedText.trim();
      if (nextDirty) {
        this.draftsByNodeId.set(active.id, editor.value);
      } else {
        this.draftsByNodeId.delete(active.id);
      }
      copyBtn.disabled = !this.resultTextDraft.trim();
      promoteBtn.disabled = !this.resultTextDraft.trim();
      if (nextDirty !== this.resultDirty) {
        this.resultDirty = nextDirty;
        commitBtn.disabled = !this.resultDirty;
        this.syncChipDrawerDirtyBanner(chipDrawerWrap, active);
      }
    });
    section.appendChild(editor);

    const footerRow = document.createElement('div');
    footerRow.className = 'remix-card-head';

    const metaSpan = document.createElement('span');
    metaSpan.className = 'meta-muted';
    const modeLabel = REMIX_CREATIVITY_METAS[active.inputsSnapshot.creativity].shortLabel;
    const imgMeta =
      active.inputsSnapshot.referenceImageCount > 0
        ? ` · 이미지 ${active.inputsSnapshot.referenceImageCount}`
        : '';
    const modelMeta = active.inputsSnapshot.model ? ` · ${active.inputsSnapshot.model}` : '';
    const timeMeta = active.inputsSnapshot.elapsedMs ? ` · ${active.inputsSnapshot.elapsedMs}ms` : '';
    metaSpan.textContent = `${active.source === 'manual-edit' ? '수동 편집' : modeLabel}${imgMeta}${modelMeta}${timeMeta}`;

    const rightBtns = document.createElement('div');
    rightBtns.className = 'remix-card-actions';

    const forkBtn = document.createElement('button');
    forkBtn.type = 'button';
    forkBtn.className = 'link-btn';
    forkBtn.textContent = '여기서 분기';
    forkBtn.addEventListener('click', () => {
      void this.handleSetForkFromNode(active.id);
    });

    const commitBtn = document.createElement('button');
    commitBtn.type = 'button';
    commitBtn.className = 'btn btn-ghost btn-sm';
    commitBtn.textContent = '수정 커밋';
    commitBtn.disabled = !this.resultDirty;
    commitBtn.addEventListener('click', () => void this.handleCommitManualEdit());

    rightBtns.append(forkBtn, commitBtn);
    footerRow.append(metaSpan, rightBtns);
    section.appendChild(footerRow);

    // 결과 태그·자연어 칩 개별 ON/OFF 드로어
    const chipDrawerWrap = this.renderOutputChipDrawer(active);
    if (chipDrawerWrap) {
      section.appendChild(chipDrawerWrap);
    }

    if (active.output.koSummary || active.output.rationale) {
      const koBox = document.createElement('div');
      koBox.className = 'remix-result-ko';
      if (active.output.koSummary) {
        const sumEl = document.createElement('div');
        sumEl.textContent = active.output.koSummary;
        koBox.appendChild(sumEl);
      }
      if (active.output.rationale) {
        const ratEl = document.createElement('div');
        ratEl.className = 'remix-result-rationale';
        ratEl.textContent = `의도: ${active.output.rationale}`;
        koBox.appendChild(ratEl);
      }
      section.appendChild(koBox);
    }

    return section;
  }

  private renderOutputChipDrawer(active: HistoryNode): HTMLElement | null {
    const profile = active.inputsSnapshot.outputProfile;
    const showTags =
      active.output.tags.length > 0 &&
      !(profile === 'natural-prose' && active.output.naturalDetails.length > 0);
    const showDetails =
      active.output.naturalDetails.length > 0 &&
      !(profile === 'tags-only' && active.output.tags.length > 0);

    const visibleTags = showTags ? active.output.tags : [];
    const visibleDetails = showDetails ? active.output.naturalDetails : [];
    const totalCount = visibleTags.length + visibleDetails.length;
    if (totalCount === 0) return null;

    const disabledSet = new Set(active.output.disabledItemIds);
    const disabledCount =
      visibleTags.filter((t) => disabledSet.has(makeTagDisableId(t))).length +
      visibleDetails.filter((d) => disabledSet.has(d.id)).length;
    const activeCount = totalCount - disabledCount;

    const wrap = document.createElement('div');
    wrap.className = 'remix-chip-drawer';

    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'fold-head-btn';
    toggleBtn.textContent = `${this.chipDrawerOpen ? '▾' : '▸'} 칩 개별 편집 (${activeCount}/${totalCount})`;
    toggleBtn.addEventListener('click', () => {
      this.chipDrawerOpen = !this.chipDrawerOpen;
      this.render();
    });
    head.appendChild(toggleBtn);

    if (disabledCount > 0) {
      const rightBox = document.createElement('div');
      rightBox.className = 'remix-row-actions';
      const badge = document.createElement('span');
      badge.className = 'meta-muted';
      badge.textContent = `${disabledCount}개 제외`;
      rightBox.appendChild(badge);

      if (this.chipDrawerOpen) {
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'remix-tiny-btn';
        resetBtn.textContent = '모두 켜기';
        resetBtn.disabled = this.resultDirty;
        resetBtn.addEventListener('click', () => void this.handleResetOutputChips(active.id));
        rightBox.appendChild(resetBtn);
      }
      head.appendChild(rightBox);
    }

    wrap.appendChild(head);

    if (!this.chipDrawerOpen) {
      return wrap;
    }

    const dirtyNotice = document.createElement('div');
    dirtyNotice.className = `remix-chip-dirty-note${this.resultDirty ? '' : ' is-hidden'}`;
    dirtyNotice.textContent =
      '직접 편집 중인 내용이 있습니다. "수정 커밋"을 저장하거나 되돌린 뒤 칩을 토글할 수 있습니다.';
    wrap.appendChild(dirtyNotice);

    if (visibleTags.length > 0) {
      const tagRow = document.createElement('div');
      tagRow.className = 'remix-chip-row';
      for (const tag of visibleTags) {
        const disableId = makeTagDisableId(tag);
        const isOff = disabledSet.has(disableId);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `remix-out-chip${isOff ? ' is-disabled' : ''}`;
        btn.textContent = tag;
        btn.disabled = this.resultDirty;
        btn.setAttribute('aria-pressed', String(!isOff));
        btn.addEventListener('click', () => void this.handleToggleOutputChip(active.id, disableId));
        tagRow.appendChild(btn);
      }
      wrap.appendChild(tagRow);
    }

    if (visibleDetails.length > 0) {
      const detailList = document.createElement('div');
      detailList.className = 'remix-out-detail-list';
      for (const detail of visibleDetails) {
        const isOff = disabledSet.has(detail.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `remix-out-detail-chip${isOff ? ' is-disabled' : ''}`;
        btn.disabled = this.resultDirty;
        btn.setAttribute('aria-pressed', String(!isOff));

        const enLine = document.createElement('div');
        enLine.className = 'remix-out-detail-en';
        enLine.textContent = detail.text;
        btn.appendChild(enLine);

        if (detail.ko) {
          const koLine = document.createElement('div');
          koLine.className = 'remix-out-detail-ko';
          koLine.textContent = detail.ko;
          btn.appendChild(koLine);
        }

        btn.addEventListener('click', () => void this.handleToggleOutputChip(active.id, detail.id));
        detailList.appendChild(btn);
      }
      wrap.appendChild(detailList);
    }

    return wrap;
  }

  private syncChipDrawerDirtyBanner(drawer: HTMLElement | null, _active: HistoryNode): void {
    if (!drawer) return;
    const notice = drawer.querySelector('.remix-chip-dirty-note');
    if (notice) {
      notice.classList.toggle('is-hidden', !this.resultDirty);
    }
    const buttons = drawer.querySelectorAll<HTMLButtonElement>(
      '.remix-out-chip, .remix-out-detail-chip, .remix-tiny-btn',
    );
    for (const btn of buttons) {
      btn.disabled = this.resultDirty;
    }
  }

  private renderHistorySection(isAdv: boolean, alwaysExpanded = false): HTMLElement {
    const section = document.createElement('section');
    section.className = 'remix-card remix-history-card';

    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const title = document.createElement('div');
    title.className = 'remix-card-title';

    if (!isAdv && !alwaysExpanded) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'fold-head-btn';
      toggleBtn.textContent = `${this.simpleHistoryOpen ? '▾' : '▸'} 최근 리믹스 기록 (${this.history.length})`;
      toggleBtn.addEventListener('click', () => {
        this.simpleHistoryOpen = !this.simpleHistoryOpen;
        this.render();
      });
      head.appendChild(toggleBtn);
      section.appendChild(head);
      if (!this.simpleHistoryOpen) return section;
    } else if (!isAdv && alwaysExpanded) {
      const lbl = document.createElement('span');
      lbl.textContent = `최근 리믹스 기록 (${this.history.length})`;
      title.appendChild(lbl);
      head.appendChild(title);
      section.appendChild(head);
    } else {
      const lbl = document.createElement('span');
      lbl.textContent = `분기 히스토리 트리 (${this.history.length})`;
      title.appendChild(lbl);

      const starFilterBtn = document.createElement('button');
      starFilterBtn.type = 'button';
      starFilterBtn.className = `remix-tiny-btn${this.starredOnly ? ' is-starred' : ''}`;
      starFilterBtn.textContent = this.starredOnly ? '★ 즐겨찾기만' : '☆ 전체';
      starFilterBtn.addEventListener('click', () => {
        this.starredOnly = !this.starredOnly;
        this.render();
      });

      head.append(title, starFilterBtn);
      section.appendChild(head);
    }

    const rows = buildFlatHistoryTree(this.history, {
      starredOnly: isAdv ? this.starredOnly : false,
    });

    const list = document.createElement('div');
    list.className = 'remix-history-list';

    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'remix-empty-hint';
      empty.textContent = this.starredOnly
        ? '즐겨찾기한 히스토리 노드가 없습니다.'
        : '아직 저장된 히스토리가 없습니다.';
      list.appendChild(empty);
      section.appendChild(list);
      return section;
    }

    for (const row of rows) {
      const item = document.createElement('div');
      item.className = `remix-history-row${row.node.id === this.activeNodeId ? ' is-active' : ''}`;
      if (isAdv && row.depth > 0) {
        item.style.marginLeft = `${Math.min(row.depth, 4) * 12}px`;
      }
      item.addEventListener('click', () => {
        this.selectHistoryNode(row.node.id);
        this.render();
      });

      const top = document.createElement('div');
      top.className = 'remix-history-top';

      const lbl = document.createElement('div');
      lbl.className = 'remix-history-label';

      if (isAdv) {
        const mark = document.createElement('span');
        mark.className = 'remix-history-branch-mark';
        mark.textContent = row.isRoot ? '●' : '└─';
        lbl.appendChild(mark);
      }

      const name = document.createElement('span');
      const modeName = REMIX_CREATIVITY_METAS[row.node.inputsSnapshot.creativity].shortLabel;
      name.textContent =
        row.node.branchLabel ||
        (row.node.source === 'manual-edit' ? '수동 편집' : `${modeName} 리믹스`);
      lbl.appendChild(name);

      if (row.node.variantGroupId && row.node.variantLabel) {
        const vBadge = document.createElement('span');
        vBadge.className = 'remix-variant-pill';
        vBadge.textContent = REMIX_VARIANT_LABELS[row.node.variantLabel];
        lbl.appendChild(vBadge);
      }

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = `remix-tiny-btn${row.node.starred ? ' is-starred' : ''}`;
      starBtn.textContent = row.node.starred ? '★' : '☆';
      starBtn.title = '즐겨찾기 토글';
      starBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.handleToggleStar(row.node.id);
      });

      top.append(lbl, starBtn);

      const snippet = document.createElement('div');
      snippet.className = 'remix-history-snippet';
      snippet.textContent = row.node.output.composedText;

      const bottom = document.createElement('div');
      bottom.className = 'remix-history-bottom';

      const diffBox = document.createElement('div');
      diffBox.className = 'remix-diff-badges';
      const isDiffExpanded = isAdv && this.expandedDiffNodeIds.has(row.node.id);

      if (isAdv && row.parentNode) {
        const addCount =
          row.diffFromParent.addedTags.length + row.diffFromParent.addedDetails.length;
        const delCount =
          row.diffFromParent.removedTags.length + row.diffFromParent.removedDetails.length;

        const diffBtn = document.createElement('button');
        diffBtn.type = 'button';
        diffBtn.className = `remix-diff-toggle-btn${isDiffExpanded ? ' is-open' : ''}`;
        diffBtn.title = '부모 노드 대비 상세 Diff 보기';

        const addSpan = document.createElement('span');
        addSpan.className = 'remix-diff-add';
        addSpan.textContent = `+${addCount}`;
        const delSpan = document.createElement('span');
        delSpan.className = 'remix-diff-del';
        delSpan.textContent = `-${delCount}`;
        const arrowSpan = document.createElement('span');
        arrowSpan.textContent = isDiffExpanded ? ' ▾' : ' ▸';
        diffBtn.append(addSpan, document.createTextNode(' '), delSpan, arrowSpan);
        diffBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.expandedDiffNodeIds.has(row.node.id)) {
            this.expandedDiffNodeIds.delete(row.node.id);
          } else {
            this.expandedDiffNodeIds.add(row.node.id);
          }
          this.render();
        });
        diffBox.appendChild(diffBtn);
      } else {
        const tSpan = document.createElement('span');
        tSpan.className = 'meta-muted';
        tSpan.textContent = `태그 ${row.node.output.tags.length}개`;
        diffBox.appendChild(tSpan);
      }

      const rowActions = document.createElement('div');
      rowActions.className = 'remix-row-actions';

      const forkBtn = document.createElement('button');
      forkBtn.type = 'button';
      forkBtn.className = 'remix-tiny-btn';
      forkBtn.textContent = '분기';
      forkBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.handleSetForkFromNode(row.node.id);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'remix-tiny-btn';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.handleDeleteHistoryNode(row.node.id);
      });

      rowActions.append(forkBtn, delBtn);
      bottom.append(diffBox, rowActions);

      item.append(top, snippet, bottom);

      // 고급 모드 상세 Diff 패널
      if (isDiffExpanded && row.parentNode) {
        const detailEl = document.createElement('div');
        detailEl.className = 'remix-diff-detail';
        detailEl.addEventListener('click', (ev) => ev.stopPropagation());

        const { addedTags, removedTags, addedDetails, removedDetails } = row.diffFromParent;
        const hasAnyDiff =
          addedTags.length > 0 ||
          removedTags.length > 0 ||
          addedDetails.length > 0 ||
          removedDetails.length > 0;

        if (!hasAnyDiff) {
          const sameEl = document.createElement('div');
          sameEl.className = 'meta-muted';
          sameEl.textContent = '부모 노드와 동일한 태그·디테일입니다.';
          detailEl.appendChild(sameEl);
        } else {
          if (addedTags.length > 0 || removedTags.length > 0) {
            const chipWrap = document.createElement('div');
            chipWrap.className = 'remix-diff-chips';
            for (const tag of addedTags) {
              const chip = document.createElement('span');
              chip.className = 'remix-diff-chip is-add';
              chip.textContent = `+ ${tag}`;
              chipWrap.appendChild(chip);
            }
            for (const tag of removedTags) {
              const chip = document.createElement('span');
              chip.className = 'remix-diff-chip is-del';
              chip.textContent = `- ${tag}`;
              chipWrap.appendChild(chip);
            }
            detailEl.appendChild(chipWrap);
          }

          for (const d of addedDetails) {
            const line = document.createElement('div');
            line.className = 'remix-diff-line is-add';
            line.textContent = `+ ${d}`;
            line.title = d;
            detailEl.appendChild(line);
          }
          for (const d of removedDetails) {
            const line = document.createElement('div');
            line.className = 'remix-diff-line is-del';
            line.textContent = `- ${d}`;
            line.title = d;
            detailEl.appendChild(line);
          }
        }

        item.appendChild(detailEl);
      }

      list.appendChild(item);
    }

    section.appendChild(list);
    return section;
  }
}
