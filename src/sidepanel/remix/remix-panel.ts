/**
 * 사이드패널 '리믹스' 확장팩 탭 UI 컨트롤러 (Phase 1 MVP — 심플 ↔ 고급 2모드)
 * MV3 CSP 준수: 모든 DOM 렌더링은 createElement / textContent 기반.
 */
import {
  BUILTIN_REMIX_RECIPES,
  MAX_REMIX_CARDS_PER_RUN,
  QUICK_INSTRUCTION_SNIPPETS,
  REMIX_CARD_ROLE_LABELS,
  REMIX_CONFLICT_POLICY_LABELS,
  REMIX_CREATIVITY_METAS,
  REMIX_CREATIVITY_ORDER,
  REMIX_OUTPUT_PROFILE_LABELS,
  REMIX_SLOT_LOCK_LABELS,
  REMIX_WEIGHT_LABELS,
  RemixEngine,
  buildFlatHistoryTree,
  commitHistoryNode,
  deleteHistorySubtree,
  toggleHistoryNodeStar,
  type HistoryNode,
  type MaterialCard,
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
  loadCustomRecipes,
  loadRemixPrefs,
  saveRemixPrefs,
  type RemixPreferences,
} from '../../remix/prefs-storage';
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
  tabButton: HTMLButtonElement;
  tabBadge: HTMLSpanElement;
  navTabsRoot: HTMLElement;
  optShowRemixTab: HTMLInputElement;
  getVlmSettings: () => VlmSettings;
  getVlmSecrets: () => VlmSecrets;
  getFormatOptions: () => RemixOutputFormatOptions;
  getClassifications: () => TagClassificationMap;
  classifyMissingTags?: (tags: TagItem[]) => Promise<TagClassificationMap>;
  getCategoryHints?: () => ReadonlyMap<string, TagCategory>;
  onOpenVlmSettings: () => void;
  onShowToast: (msg: string) => void;
  onTabHiddenWhileActive: () => void;
  isDemoMode?: boolean;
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

function makeCardCode(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (index < letters.length) return letters[index];
  return `C${index + 1}`;
}

export class RemixPanelController {
  private readonly host: RemixPanelHost;
  private readonly store: ExtendedRemixStore;
  private readonly engine: RemixEngine;

  private prefs: RemixPreferences = structuredClone(DEFAULT_REMIX_PREFS);
  private customRecipes: RemixRecipe[] = [];
  private cards: MaterialCard[] = [];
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
  /** 노드별 미저장 수동 편집 초안 보존 (노드 전환·응답 도착 시 편집 소실 방지) */
  private draftsByNodeId = new Map<string, string>();
  private resultTextDraft = '';
  private resultDirty = false;
  private simpleHistoryOpen = false;
  private starredOnly = false;

  private isRunning = false;
  private runSeq = 0;
  private runAbort: AbortController | null = null;
  /** 진행 중인 리믹스 요청의 분기 부모 노드 ID (대기 중 부모 삭제 시 요청 무효화용) */
  private activeRunForkParentId: string | null = null;
  private errorMessage: string | null = null;

  constructor(host: RemixPanelHost) {
    this.host = host;
    this.store = host.isDemoMode ? new MemoryRemixStore() : new IndexedDbRemixStore();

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
        const [loadedPrefs, loadedRecipes, loadedCards, loadedHistory] = await Promise.all([
          loadRemixPrefs().catch(() => structuredClone(DEFAULT_REMIX_PREFS)),
          loadCustomRecipes().catch(() => [] as RemixRecipe[]),
          this.store.loadCards().catch(() => [] as MaterialCard[]),
          this.store.loadHistory().catch(() => [] as HistoryNode[]),
        ]);
        this.prefs = loadedPrefs;
        this.customRecipes = loadedRecipes;
        this.cards = loadedCards;
        this.history = loadedHistory;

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
        }
      } catch {
        this.errorMessage = '리믹스 저장소를 불러오는 중 오류가 발생했습니다.';
      }
    }

    this.host.optShowRemixTab.checked = this.prefs.showRemixTab;
    this.host.optShowRemixTab.addEventListener('change', () => {
      this.prefs.showRemixTab = this.host.optShowRemixTab.checked;
      this.syncTabVisibility();
      if (!this.prefs.showRemixTab) {
        this.host.onTabHiddenWhileActive();
      }
      void this.persistPrefs();
      this.host.onShowToast(
        this.prefs.showRemixTab
          ? '프롬프트 리믹스 탭을 표시합니다.'
          : '프롬프트 리믹스 탭을 숨겼습니다.',
      );
    });

    this.syncTabVisibility();
    this.updateTabBadge();
    this.render();
  }

  /** 데모 미리보기(?demo=1&tab=remix)용 샘플 카드·분기 히스토리 시드 */
  async seedDemoData(opts?: { mode?: RemixUiMode }): Promise<void> {
    if (opts?.mode === 'advanced' || opts?.mode === 'simple') {
      this.prefs.uiMode = opts.mode;
    }
    this.prefs.showRemixTab = true;
    await this.store.clearAll();
    this.cards = [];
    this.history = [];
    this.selectionMap.clear();
    this.thumbUrlCache.clear();

    const makeSvgThumb = (c1: string, c2: string, label: string) =>
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
          <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>
          <rect width="96" height="96" rx="12" fill="url(#g)"/>
          <text x="48" y="56" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="26" font-weight="800">${label}</text>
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

    this.selectionMap.set(cardA.id, {
      selected: true,
      role: 'appearance',
      weight: 'high',
      includeImage: false,
    });
    this.selectionMap.set(cardB.id, {
      selected: true,
      role: 'outfit',
      weight: 'normal',
      includeImage: false,
    });
    this.instruction = '체형과 헤어 실루엣은 유지하고 퓨전 무협 판타지 스타일로 변환';
    this.prefs.lockedSlots = ['appearance'];

    const snap = {
      cards: [
        { cardId: cardA.id, title: cardA.title, role: 'appearance' as const, weight: 'high' as const, includeImage: false },
        { cardId: cardB.id, title: cardB.title, role: 'outfit' as const, weight: 'normal' as const, includeImage: false },
      ],
      referenceImageCount: 0,
      creativity: 'balanced' as const,
      outputProfile: 'novelai-v5-hybrid' as const,
      conflictPolicy: 'harmonize' as const,
      lockedSlots: ['appearance' as const],
      instruction: this.instruction,
      avoid: '',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      elapsedMs: 1180,
    };

    const r1 = commitHistoryNode([], {
      parentId: null,
      source: 'llm',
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
        disabledItemIds: [],
        composedText:
          '1girl, solo, silver hair, long hair, blue eyes, fusion wuxia robe, wide sleeves, gold embroidery, jade pendant,\nlayered ivory and deep crimson silk martial robe trimmed with brushed silver clasps, cool moonlight rim lighting grazing her loose silver strands and flowing silk sash',
        koSummary:
          '은발·푸른 눈 외형은 유지하고 서양 갑주 모티프를 실버 잠금쇠와 비단 금사 자수 무협 의상으로 융합한 결과입니다.',
        rationale: 'A 외형 잠금 + B 의상 이식 + 금속 디테일 브리지',
      },
      starred: true,
      createdAt: Date.now() - 120_000,
    });

    const c1 = commitHistoryNode(r1.nodes, {
      parentId: r1.created.id,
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

    const c2 = commitHistoryNode(c1.nodes, {
      parentId: r1.created.id,
      branchLabel: '수동 편집',
      source: 'manual-edit',
      inputsSnapshot: snap,
      output: {
        tags: [
          '1girl',
          'solo',
          'silver hair',
          'long hair',
          'blue eyes',
          'fusion wuxia robe',
          'gold embroidery',
          'bamboo forest',
        ],
        naturalDetails: [],
        disabledItemIds: [],
        composedText:
          '1girl, solo, silver hair, long hair, blue eyes, fusion wuxia robe, gold embroidery, bamboo forest',
        manualOverride: true,
        koSummary: '대나무 숲 배경을 직접 추가한 수동 편집본입니다.',
        rationale: '사용자 수동 편집',
      },
      starred: false,
      createdAt: Date.now() - 20_000,
    });

    this.history = c2.nodes;
    for (const node of this.history) {
      await this.store.saveHistoryNode(node);
    }
    this.selectHistoryNode(r1.created.id);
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
    // 현재 노드에 미저장 수동 편집 초안이 있으면 노드별로 안전 보존한다.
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
        includeImage: sel.includeImage,
      });
    });
    return result;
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
    this.host.tabButton.classList.toggle('is-hidden', !show);
    this.host.navTabsRoot.classList.toggle('has-remix-tab', show);
    this.host.optShowRemixTab.checked = show;
  }

  private updateTabBadge(): void {
    const count = this.cards.length;
    this.host.tabBadge.textContent = String(count);
    this.host.tabBadge.classList.toggle('is-hidden', count === 0);
  }

  private async persistPrefs(): Promise<void> {
    if (this.host.isDemoMode) return;
    await saveRemixPrefs(this.prefs);
  }

  private async handleRunRemix(): Promise<void> {
    if (this.isRunning) {
      this.runAbort?.abort();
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
      !this.instruction.trim() &&
      !this.forkParentNodeId
    ) {
      this.errorMessage = '리믹스할 재료 카드를 1개 이상 선택하거나 지시문을 입력해 주세요.';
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
      const output = await this.engine.runRemix(
        {
          selectedCards: selectedInputs,
          referenceImages: [],
          creativity: this.prefs.creativity,
          outputProfile: this.prefs.outputProfile,
          conflictPolicy: this.prefs.conflictPolicy,
          lockedSlots: this.prefs.lockedSlots,
          instruction: this.instruction,
          avoid: this.avoid,
          generateThreeVariants: false,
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
      // 응답 대기 중 사용자가 새 분기 기준점을 지정했다면 유지하고, 그대로일 때만 초기화한다.
      if (this.forkParentNodeId === requestedForkParentId) {
        this.forkParentNodeId = null;
      }
      this.selectHistoryNode(output.primaryNode.id);
      this.host.onShowToast(
        hadUnsavedEdit
          ? '새 리믹스를 생성했습니다 (기존 편집 초안은 이전 노드에 임시 보존됨).'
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
    this.render();
  }

  private async handleDeleteHistoryNode(nodeId: string): Promise<void> {
    const res = deleteHistorySubtree(this.history, nodeId);
    // 진행 중인 분기 생성의 부모(조상)가 삭제되면 고아 저장을 막기 위해 해당 요청을 즉시 무효화한다.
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
    this.render();
  }

  private async handleToggleStar(nodeId: string): Promise<void> {
    const res = toggleHistoryNodeStar(this.history, nodeId);
    if (!res.updated) return;
    this.history = res.nodes;
    await this.store.saveHistoryNode(res.updated);
    this.render();
  }

  private render(): void {
    const root = this.host.container;
    const isAdv = this.prefs.uiMode === 'advanced';
    root.replaceChildren();

    // 1. 상단 바: 레시피 프리셋 + 심플/고급 모드 토글
    root.appendChild(this.renderToolbar());

    // IndexedDB 연결 실패 시 임시 메모리 모드 경고 (데이터 유실 오인 방지)
    if (!this.host.isDemoMode && this.store.isUsingMemoryFallback()) {
      const dbAlert = document.createElement('div');
      dbAlert.className = 'remix-vlm-alert';
      dbAlert.textContent =
        '로컬 DB(IndexedDB)를 열지 못해 임시 메모리 모드로 동작 중입니다. 패널을 닫으면 리믹스 기록이 유지되지 않습니다.';
      root.appendChild(dbAlert);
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
      root.appendChild(alert);
    }

    // 2. 재료 카드 보관함
    root.appendChild(this.renderMaterialCardsSection(isAdv));

    // 3. 리믹스 설정 & 지시문 & 실행
    root.appendChild(this.renderRemixControlsSection(isAdv));

    // 4. 결과 카드 (활성 히스토리 노드)
    root.appendChild(this.renderResultSection());

    // 5. 히스토리 & 분기 트리
    root.appendChild(this.renderHistorySection(isAdv));
  }

  private renderToolbar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'remix-toolbar';

    const recipeWrap = document.createElement('div');
    recipeWrap.className = 'remix-recipe-wrap';

    const recipeSelect = document.createElement('select');
    recipeSelect.setAttribute('aria-label', '리믹스 레시피 프리셋');
    for (const recipe of this.getAllRecipes()) {
      const opt = document.createElement('option');
      opt.value = recipe.id;
      opt.textContent = `프리셋: ${recipe.name}`;
      if (recipe.id === this.prefs.activeRecipeId) opt.selected = true;
      recipeSelect.appendChild(opt);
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
    return bar;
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
        const sourcePart = card.sourceMeta ? ` · ${card.sourceMeta}` : '';
        metaEl.textContent = `태그 ${card.tags.length}개${detailPart}${sourcePart}`;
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

        // 고급 모드 + 선택된 카드에만 역할/비중 컨트롤 표시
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

          advRow.append(roleSelect, weightSelect);
          item.appendChild(advRow);
        }

        list.appendChild(item);
      });
    }

    section.appendChild(list);
    return section;
  }

  private renderRemixControlsSection(isAdv: boolean): HTMLElement {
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

    // 고급 모드 전용 제어 영역 (보존 잠금 · 충돌 정책 · 출력 프로필 · 프로바이더 오버라이드)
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
        ? '이 시점에서 분기 리믹스 생성'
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

  private renderResultSection(): HTMLElement {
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
    promoteBtn.disabled = !active;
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

    const editor = document.createElement('textarea');
    editor.className = 'remix-result-textarea';
    editor.setAttribute('aria-label', '리믹스 결과 프롬프트');
    editor.value = this.resultTextDraft;
    editor.addEventListener('input', () => {
      this.resultTextDraft = editor.value;
      const nextDirty = editor.value.trim() !== active.output.composedText.trim();
      if (nextDirty) {
        this.draftsByNodeId.set(active.id, editor.value);
      } else {
        this.draftsByNodeId.delete(active.id);
      }
      copyBtn.disabled = !this.resultTextDraft.trim();
      if (nextDirty !== this.resultDirty) {
        this.resultDirty = nextDirty;
        commitBtn.disabled = !this.resultDirty;
      }
    });
    section.appendChild(editor);

    const footerRow = document.createElement('div');
    footerRow.className = 'remix-card-head';

    const metaSpan = document.createElement('span');
    metaSpan.className = 'meta-muted';
    const modeLabel = REMIX_CREATIVITY_METAS[active.inputsSnapshot.creativity].shortLabel;
    const modelMeta = active.inputsSnapshot.model ? ` · ${active.inputsSnapshot.model}` : '';
    const timeMeta = active.inputsSnapshot.elapsedMs ? ` · ${active.inputsSnapshot.elapsedMs}ms` : '';
    metaSpan.textContent = `${active.source === 'manual-edit' ? '수동 편집' : modeLabel}${modelMeta}${timeMeta}`;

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

  private renderHistorySection(isAdv: boolean): HTMLElement {
    const section = document.createElement('section');
    section.className = 'remix-card';

    const head = document.createElement('div');
    head.className = 'remix-card-head';

    const title = document.createElement('div');
    title.className = 'remix-card-title';

    if (!isAdv) {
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
      if (isAdv && row.parentNode) {
        const addCount =
          row.diffFromParent.addedTags.length + row.diffFromParent.addedDetails.length;
        const delCount =
          row.diffFromParent.removedTags.length + row.diffFromParent.removedDetails.length;
        const addSpan = document.createElement('span');
        addSpan.className = 'remix-diff-add';
        addSpan.textContent = `+${addCount}`;
        const delSpan = document.createElement('span');
        delSpan.className = 'remix-diff-del';
        delSpan.textContent = `-${delCount}`;
        diffBox.append(addSpan, delSpan);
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
      list.appendChild(item);
    }

    section.appendChild(list);
    return section;
  }
}
