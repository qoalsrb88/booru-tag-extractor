import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_REMIX_RECIPES,
  MAX_IMPORT_RECIPES,
  MAX_REMIX_REFERENCE_IMAGES,
  RemixEngine,
  composeRemixOutputText,
  diffRemixOutputs,
  exportRecipesJson,
  getVariantGroupNodes,
  importRecipesJsonWithReport,
  makeTagDisableId,
  parseEditedPromptWithBaseline,
  resetOutputDisabledItems,
  toggleOutputItemDisabled,
  type HistoryNode,
  type MaterialCard,
  type ReferenceImageMeta,
  type RemixRecipe,
  type RemixTransport,
} from '../src/remix-core';
import { MemoryRemixStore, type ExtendedRemixStore } from '../src/remix/idb-store';
import {
  appendReferenceImageMetas,
  loadCustomRecipes,
  loadReferenceImageMetas,
  sanitizeReferenceImageMeta,
  saveReferenceImageMetas,
  upsertCustomRecipe,
} from '../src/remix/prefs-storage';
import { STORAGE_KEYS } from '../src/shared/constants';
import {
  assembleRunReferenceImages,
  countSelectedCardImages,
  countTotalReferenceImages,
  mapCardRoleToRefImageRole,
  prepareReferenceImageAsset,
  remainingReferenceImageSlots,
} from '../src/remix/reference-image';
import { RemixPanelController } from '../src/sidepanel/remix/remix-panel';
import { createEmptyClassificationMap } from '../src/shared/presets';
import { DEFAULT_VLM_SETTINGS, type VlmSecrets } from '../src/vlm/types';

const TINY_PNG_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makeCard(id: string, title: string, sourceImageAssetId?: string): MaterialCard {
  return {
    id,
    title,
    sourceKind: 'booru',
    tags: ['1girl', 'silver_hair'],
    v5Details: [],
    slots: { hair: ['silver hair'] },
    rawText: '1girl, silver hair',
    ...(sourceImageAssetId ? { sourceImageAssetId } : {}),
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function makeRefMeta(id: string, role: ReferenceImageMeta['role'] = 'free'): ReferenceImageMeta {
  return {
    id,
    role,
    label: `${id}.jpg`,
    mimeType: 'image/jpeg',
    width: 768,
    height: 512,
    byteLength: 1024,
    createdAt: 1000,
  };
}

function createPanelHost(opts?: {
  isDemoMode?: boolean;
  storeOverride?: ExtendedRemixStore;
  escapeParens?: boolean;
}) {
  const container = document.createElement('div');
  container.className = 'is-active';
  const tabButton = document.createElement('button');
  const tabBadge = document.createElement('span');
  const navTabsRoot = document.createElement('div');
  const optShowRemixTab = document.createElement('input');
  optShowRemixTab.type = 'checkbox';
  document.body.replaceChildren(container, tabButton, tabBadge, navTabsRoot, optShowRemixTab);

  const toasts: string[] = [];
  const vlmSettings = structuredClone(DEFAULT_VLM_SETTINGS);
  const vlmSecrets: VlmSecrets = { gemini: 'test-gemini-key-123456' };

  const controller = new RemixPanelController({
    container,
    tabButton,
    tabBadge,
    navTabsRoot,
    optShowRemixTab,
    getVlmSettings: () => vlmSettings,
    getVlmSecrets: () => vlmSecrets,
    getFormatOptions: () => ({
      escapeParens: opts?.escapeParens ?? false,
      trailingComma: false,
    }),
    getClassifications: () => createEmptyClassificationMap(),
    onOpenVlmSettings: vi.fn(),
    onShowToast: (msg) => toasts.push(msg),
    onTabHiddenWhileActive: vi.fn(),
    isDemoMode: opts?.isDemoMode ?? true,
    storeOverride: opts?.storeOverride,
  });

  return { container, controller, toasts };
}

describe('Phase 2 — 멀티 레퍼런스 이미지 6장 합산 가드 및 조립', () => {
  it('카드 이미지 참조와 별도 첨부 레퍼런스를 합산해 최대 6장 가드와 역할 매핑을 정확히 수행한다', async () => {
    const store = new MemoryRemixStore();
    const cards: MaterialCard[] = [];
    const selMap = new Map<string, { selected: boolean; includeImage: boolean }>();

    for (let i = 0; i < 4; i += 1) {
      const assetId = `card-src-${i}`;
      await store.saveAsset({
        id: assetId,
        mimeType: 'image/png',
        dataUrl: TINY_PNG_URL,
        byteLength: 68,
        createdAt: 1000 + i,
      });
      cards.push(makeCard(`c-${i}`, `카드 ${i + 1}`, assetId));
      selMap.set(`c-${i}`, { selected: i < 3, includeImage: i < 2 });
    }
    // 원본 이미지 없는 텍스트 카드는 카운트에서 제외되어야 함
    cards.push(makeCard('c-text', '텍스트 카드'));
    selMap.set('c-text', { selected: true, includeImage: true });

    const attached: ReferenceImageMeta[] = [];
    for (let i = 0; i < 5; i += 1) {
      const refId = `ref-${i}`;
      await store.saveAsset({
        id: refId,
        mimeType: 'image/png',
        dataUrl: TINY_PNG_URL,
        byteLength: 68,
        createdAt: 2000 + i,
      });
      attached.push(makeRefMeta(refId, i === 0 ? 'style-color' : 'free'));
    }

    expect(countSelectedCardImages(cards, selMap)).toBe(2);
    expect(countTotalReferenceImages(cards, selMap, attached.slice(0, 3))).toBe(5);
    expect(remainingReferenceImageSlots(5)).toBe(1);
    expect(remainingReferenceImageSlots(7)).toBe(0);
    expect(mapCardRoleToRefImageRole('outfit')).toBe('outfit-material');
    expect(mapCardRoleToRefImageRole('pose')).toBe('pose-composition');
    expect(mapCardRoleToRefImageRole('background')).toBe('background-mood');
    expect(mapCardRoleToRefImageRole('style')).toBe('style-color');
    expect(mapCardRoleToRefImageRole('appearance')).toBe('free');

    // 카드 2장 + 첨부 5장 = 7장 → 최대 6장으로 절단되고 1장 truncatedCount 보고
    const assembled = await assembleRunReferenceImages({
      selectedCards: [
        { cardId: 'c-0', displayCode: 'A', role: 'outfit', weight: 'high', includeImage: true },
        { cardId: 'c-1', displayCode: 'B', role: 'background', weight: 'normal', includeImage: true },
        { cardId: 'c-2', displayCode: 'C', role: 'all', weight: 'normal', includeImage: false },
      ],
      cards,
      attachedRefs: attached,
      store,
    });

    expect(assembled.images).toHaveLength(MAX_REMIX_REFERENCE_IMAGES);
    expect(assembled.truncatedCount).toBe(1);
    expect(assembled.missingCount).toBe(0);
    expect(assembled.images[0].role).toBe('outfit-material');
    expect(assembled.images[0].sourceCardTitle).toBe('카드 1');
    expect(assembled.images[1].role).toBe('background-mood');
    expect(assembled.images[2].role).toBe('style-color');

    // 누락된 에셋 감지 검증
    const missingRes = await assembleRunReferenceImages({
      selectedCards: [],
      cards: [],
      attachedRefs: [makeRefMeta('non-existent-asset', 'free')],
      store,
    });
    expect(missingRes.images).toHaveLength(0);
    expect(missingRes.missingCount).toBe(1);
  });

  it('레퍼런스 이미지 사전 준비 및 메타데이터 sanitization이 안전하게 동작한다', async () => {
    const { meta, asset } = await prepareReferenceImageAsset(TINY_PNG_URL, {
      role: 'outfit-material',
      label: '비단 재질.png',
    });
    expect(meta.id).toBe(asset.id);
    expect(meta.role).toBe('outfit-material');
    expect(meta.label).toBe('비단 재질.png');
    expect(asset.dataUrl.startsWith('data:image/')).toBe(true);

    expect(sanitizeReferenceImageMeta(meta)).toMatchObject({
      id: meta.id,
      role: 'outfit-material',
      label: '비단 재질.png',
    });
    expect(sanitizeReferenceImageMeta({ id: '', mimeType: 'image/jpeg' })).toBeNull();
    expect(sanitizeReferenceImageMeta({ id: 'x', mimeType: 'text/plain' })).toBeNull();
  });
});

describe('Phase 2 — 3안 그룹 전환 & 결과 칩 개별 ON/OFF 재조합', () => {
  it('3안 동시 생성 시 보수/균형/파격 그룹을 정확히 정렬하고 칩 토글·초기화를 재조합한다', async () => {
    const store = new MemoryRemixStore();
    const transport: RemixTransport = {
      complete: vi.fn(async () => ({
        text: JSON.stringify({
          variants: [
            { label: 'bold', tags: ['1girl', 'ink mist'], naturalDetails: [], koSummary: '파격' },
            {
              label: 'conservative',
              tags: ['1girl', 'hanfu'],
              naturalDetails: [],
              koSummary: '보수',
            },
            {
              label: 'balanced',
              tags: ['1girl', 'silver hair', 'jade pendant'],
              naturalDetails: [
                { category: 'outfit', text: 'gold embroidered silk robe', ko: '금사 자수 비단 도포' },
              ],
              koSummary: '균형',
            },
          ],
        }),
      })),
    };

    const engine = new RemixEngine({ transport, store });
    const card = makeCard('c1', '카드 A');

    const run = await engine.runRemix(
      {
        selectedCards: [{ cardId: card.id, role: 'all', weight: 'normal', includeImage: false }],
        creativity: 'balanced',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: [],
        instruction: '3안 비교 생성',
        generateThreeVariants: true,
      },
      [card],
      [],
    );

    expect(run.createdNodes).toHaveLength(3);
    expect(run.primaryNode.variantLabel).toBe('balanced');
    expect(run.primaryNode.variantGroupId).toBeTruthy();

    const ordered = getVariantGroupNodes(run.createdNodes, run.primaryNode);
    expect(ordered.map((n) => n.variantLabel)).toEqual(['conservative', 'balanced', 'bold']);

    // 태그 칩 1개 끄기 → composedText에서 즉시 제거
    const offTag = toggleOutputItemDisabled(
      run.primaryNode.output,
      makeTagDisableId('jade pendant'),
      'novelai-v5-hybrid',
      { escapeParens: false },
    );
    expect(offTag.composedText).toBe('1girl, silver hair,\ngold embroidered silk robe');

    // 자연어 칩 1개 추가 끄기 → 태그만 남음
    const detailId = run.primaryNode.output.naturalDetails[0].id;
    const offBoth = toggleOutputItemDisabled(offTag, detailId, 'novelai-v5-hybrid', {
      escapeParens: false,
    });
    expect(offBoth.composedText).toBe('1girl, silver hair');

    // 일괄 켜기(복원)
    const restored = resetOutputDisabledItems(offBoth, 'novelai-v5-hybrid', {
      escapeParens: false,
    });
    expect(restored.disabledItemIds).toEqual([]);
    expect(restored.composedText).toBe(
      '1girl, silver hair, jade pendant,\ngold embroidered silk robe',
    );
  });
});

describe('Phase 2 — 사이드패널 UI 통합 (3안 탭 · 칩 토글 · 커스텀 프리셋 · 상세 Diff)', () => {
  it('고급 모드 데모 시드에서 3안 탭 전환, 칩 개별 토글, 미저장 편집 보호, Diff 펼침, 커스텀 프리셋 저장/삭제가 동작한다', async () => {
    const { container, controller, toasts } = createPanelHost();
    await controller.init();
    await controller.seedDemoData({ mode: 'advanced' });

    // 1) 3안 비교 탭 3개 확인 및 파격안으로 전환
    const variantTabs = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.remix-variant-tab'),
    );
    expect(variantTabs.map((b) => b.textContent)).toEqual(['보수안', '균형안', '파격안']);
    expect(variantTabs[1].classList.contains('is-active')).toBe(true);

    variantTabs[2].click();
    const textareaAfterBold = container.querySelector<HTMLTextAreaElement>('.remix-result-textarea')!;
    expect(textareaAfterBold.value).toContain('translucent celestial ribbon');

    // 다시 균형안으로 복귀
    container.querySelectorAll<HTMLButtonElement>('.remix-variant-tab')[1].click();

    // 2) 결과 칩 개별 토글 (jade pendant는 기본 제외 상태 → 클릭 시 활성화되어 결과에 다시 포함)
    const jadeChip = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.remix-out-chip'),
    ).find((b) => b.textContent === 'jade pendant');
    expect(jadeChip).toBeTruthy();
    expect(jadeChip!.classList.contains('is-disabled')).toBe(true);

    jadeChip!.click();
    await vi.waitFor(() => {
      const ta = container.querySelector<HTMLTextAreaElement>('.remix-result-textarea')!;
      expect(ta.value).toContain('jade pendant');
    });

    // 3) 미저장 수동 편집 중에는 칩 버튼이 비활성화되어 편집 유실을 막아야 함
    const ta = container.querySelector<HTMLTextAreaElement>('.remix-result-textarea')!;
    ta.value = `${ta.value}, moonlight petals`;
    ta.dispatchEvent(new Event('input'));
    const firstChipWhileDirty = container.querySelector<HTMLButtonElement>('.remix-out-chip')!;
    expect(firstChipWhileDirty.disabled).toBe(true);

    // 4) 고급 히스토리 상세 Diff 박스가 기본 펼침(야간 월광 분기)으로 렌더링됨
    const diffAddChips = container.querySelectorAll('.remix-diff-chip.is-add');
    const diffDelChips = container.querySelectorAll('.remix-diff-chip.is-del');
    expect(diffAddChips.length).toBeGreaterThan(0);
    expect(diffDelChips.length).toBeGreaterThan(0);

    // 5) 커스텀 레시피 저장(+ 현재 설정 저장) 및 삭제 동작 검증
    const saveToggleBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.remix-recipe-bar .remix-tiny-btn'),
    ).find((b) => b.textContent?.includes('저장'))!;
    saveToggleBtn.click();

    const recipeInputs = container.querySelectorAll<HTMLInputElement>(
      '.remix-toolbar-stack .remix-manual-form input',
    );
    recipeInputs[0].value = '테스트 테크웨어 3안';
    recipeInputs[0].dispatchEvent(new Event('input'));
    recipeInputs[1].value = 'Phase 2 자동 검증용';
    recipeInputs[1].dispatchEvent(new Event('input'));

    const createRecipeBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.remix-recipe-form-btns button'),
    ).find((b) => b.textContent?.includes('새 레시피로 저장'))!;
    createRecipeBtn.click();

    await vi.waitFor(() => {
      const select = container.querySelector<HTMLSelectElement>('.remix-recipe-wrap select')!;
      const optionTexts = Array.from(select.options).map((o) => o.textContent);
      expect(optionTexts.some((t) => t?.includes('테스트 테크웨어 3안'))).toBe(true);
    });

    // 삭제 버튼으로 방금 저장한 커스텀 레시피 삭제
    const delRecipeBtn = container.querySelector<HTMLButtonElement>(
      '.remix-recipe-bar .remix-tiny-danger',
    )!;
    delRecipeBtn.click();

    await vi.waitFor(() => {
      expect(toasts.some((m) => m.includes('삭제했습니다'))).toBe(true);
    });

    // 6) 카드 A 이미지 참조 토글 OFF/ON 확인
    const cardImgBtn = container.querySelector<HTMLButtonElement>('.remix-imgref-btn')!;
    expect(cardImgBtn.classList.contains('is-active')).toBe(true);
    cardImgBtn.click();
    const cardImgBtnAfterOff = container.querySelector<HTMLButtonElement>('.remix-imgref-btn')!;
    expect(cardImgBtnAfterOff.classList.contains('is-active')).toBe(false);
    expect(
      container.querySelector('.remix-ref-title')?.textContent,
    ).toContain('(1/6)');

    // 7) 드롭존 drop 이벤트가 상위 document 전역 핸들러로 전파되지 않아야 함
    let docDropReached = false;
    const docDropListener = () => {
      docDropReached = true;
    };
    document.addEventListener('drop', docDropListener);
    const refZone = container.querySelector<HTMLElement>('.remix-ref-zone')!;
    const dropEv = new Event('drop', { bubbles: true, cancelable: true });
    refZone.dispatchEvent(dropEv);
    document.removeEventListener('drop', docDropListener);
    expect(dropEv.defaultPrevented).toBe(true);
    expect(docDropReached).toBe(false);

    controller.destroy();
  });
});

describe('Phase 2 — 모드 B 1차 교차 리뷰 회귀 검증', () => {
  function installMockChromeStorage(initial: Record<string, unknown> = {}) {
    const bag: Record<string, unknown> = structuredClone(initial);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: structuredClone(bag[key]) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) {
              bag[k] = structuredClone(v);
            }
          }),
        },
      },
    };
    return {
      bag,
      restore: () => {
        (globalThis as { chrome?: unknown }).chrome = prevChrome;
      },
    };
  }

  it('연속 수동 편집 시 자연어 디테일 ID가 중복 배정되지 않고, natural-prose 문장을 모두 꺼도 태그로 폴백하지 않는다', () => {
    const first = parseEditedPromptWithBaseline(
      '1girl, silver hair,\nfirst long descriptive phrase about flowing silk sleeves',
      { baseDetails: [], baseTags: ['1girl', 'silver hair'], outputProfile: 'novelai-v5-hybrid' },
    );
    expect(first.v5Details).toHaveLength(1);
    const firstId = first.v5Details[0].id;

    const second = parseEditedPromptWithBaseline(
      '1girl, silver hair,\nfirst long descriptive phrase about flowing silk sleeves, second completely new moonlight lighting sentence here',
      {
        baseDetails: first.v5Details,
        baseTags: first.tags,
        outputProfile: 'novelai-v5-hybrid',
      },
    );
    expect(second.v5Details).toHaveLength(2);
    expect(second.v5Details[0].id).toBe(firstId);
    expect(second.v5Details[1].id).not.toBe(firstId);

    // natural-prose 프로필: 원본 naturalDetails가 있으면 문장을 모두 꺼도 태그 목록으로 튀어나오지 않음
    const proseOut = {
      tags: ['1girl', 'silver hair'],
      naturalDetails: [{ id: 'p1', text: 'A serene swordswoman beneath bamboo leaves.' }],
      disabledItemIds: ['p1'],
    };
    expect(composeRemixOutputText(proseOut, 'natural-prose')).toBe('');
  });

  it('IndexedDB 메모리 폴백 시 기존 레퍼런스 메타가 영구 삭제되지 않고, 다중 창 병합 저장이 이전 항목을 보존한다', async () => {
    const existingRef = makeRefMeta('ref-persisted-1', 'style-color');
    const mock = installMockChromeStorage({
      [STORAGE_KEYS.REMIX_REF_IMAGES]: [existingRef],
      [STORAGE_KEYS.REMIX_RECIPES]: [],
    });

    try {
      // 1) 메모리 폴백 저장소(getAsset -> null)로 비-데모 초기화해도 storage의 기존 레퍼런스 메타가 지워지면 안 됨
      const fallbackStore = new MemoryRemixStore();
      vi.spyOn(fallbackStore, 'isUsingMemoryFallback').mockReturnValue(true);

      const { controller } = createPanelHost({
        isDemoMode: false,
        storeOverride: fallbackStore,
      });
      await controller.init();
      const storedAfterFallback = await loadReferenceImageMetas();
      expect(storedAfterFallback).toHaveLength(1);
      expect(storedAfterFallback[0].id).toBe('ref-persisted-1');
      controller.destroy();

      // 2) 다중 창 동시 레시피/레퍼런스 저장 시 서로 덮어쓰지 않고 ID 병합 보존
      const recA: RemixRecipe = {
        ...BUILTIN_REMIX_RECIPES[1],
        id: 'win-a-rec',
        name: '창 A 레시피',
        builtin: false,
      };
      const recB: RemixRecipe = {
        ...BUILTIN_REMIX_RECIPES[1],
        id: 'win-b-rec',
        name: '창 B 레시피',
        builtin: false,
      };
      await Promise.all([upsertCustomRecipe(recA), upsertCustomRecipe(recB)]);
      const mergedRecipes = await loadCustomRecipes();
      expect(mergedRecipes.map((r) => r.id).sort()).toEqual(['win-a-rec', 'win-b-rec']);

      const refA = makeRefMeta('ref-win-a', 'free');
      const refB = makeRefMeta('ref-win-b', 'outfit-material');
      await Promise.all([
        appendReferenceImageMetas([refA]),
        appendReferenceImageMetas([refB]),
      ]);
      const mergedRefs = await loadReferenceImageMetas();
      expect(mergedRefs.map((r) => r.id)).toContain('ref-persisted-1');
      expect(mergedRefs.map((r) => r.id)).toContain('ref-win-a');
      expect(mergedRefs.map((r) => r.id)).toContain('ref-win-b');

      // 3) 유령 메타 정리 정상 경로(실제 DB 정상 + 에셋 없음)는 정리 가능
      await saveReferenceImageMetas([existingRef]);
    } finally {
      mock.restore();
    }
  });

  it('커밋된 수동 편집본의 칩 토글은 원문 노드를 분기로 보존하고, 저장 대기 중 작성한 새 수동 편집 초안도 지우지 않는다', async () => {
    const mock = installMockChromeStorage();
    try {
      const store = new MemoryRemixStore();
      const manualNode: HistoryNode = {
        id: 'hn-manual-orig',
        rootId: 'hn-manual-orig',
        parentId: null,
        branchLabel: '수동 편집',
        source: 'manual-edit',
        inputsSnapshot: {
          cards: [],
          referenceImageCount: 0,
          creativity: 'balanced',
          outputProfile: 'tags-only',
          conflictPolicy: 'harmonize',
          lockedSlots: [],
          instruction: '',
          avoid: '',
        },
        output: {
          tags: ['1girl', '(red dress:1.3)', 'score_9'],
          naturalDetails: [],
          disabledItemIds: [],
          composedText: '1girl, (red dress:1.3), score_9',
          manualOverride: true,
        },
        starred: false,
        createdAt: 1000,
      };
      await store.saveHistoryNode(manualNode);

      const { container, controller } = createPanelHost({
        isDemoMode: false,
        storeOverride: store,
        escapeParens: true,
      });
      await controller.init();

      // 칩 드로어 펼치기 후 1girl 칩 클릭
      const drawerToggle = container.querySelector<HTMLButtonElement>('.remix-chip-drawer .fold-head-btn')!;
      drawerToggle.click();
      const chip1Girl = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.remix-out-chip'),
      ).find((b) => b.textContent === '1girl')!;
      chip1Girl.click();

      await vi.waitFor(async () => {
        const allNodes = await store.loadHistory();
        expect(allNodes).toHaveLength(2);
      });

      const allNodes = await store.loadHistory();
      const origStillIntact = allNodes.find((n) => n.id === 'hn-manual-orig')!;
      const forkedChild = allNodes.find((n) => n.parentId === 'hn-manual-orig')!;
      // 원본 수동 편집 문법·밑줄 원문이 훼손 없이 그대로 보존되어야 함
      expect(origStillIntact.output.composedText).toBe('1girl, (red dress:1.3), score_9');
      expect(forkedChild.branchLabel).toBe('칩 편집');
      expect(forkedChild.output.disabledItemIds).toContain(makeTagDisableId('1girl'));

      // 칩 저장 대기 중 새 텍스트 입력 시 저장 완료 및 재렌더링 이후에도 초안과 dirty 상태가 유지되어야 함
      let resolveDelayedSave!: () => void;
      let saveFinished = false;
      const origSave = store.saveHistoryNode.bind(store);
      vi.spyOn(store, 'saveHistoryNode').mockImplementationOnce(async (node) => {
        await new Promise<void>((resolve) => {
          resolveDelayedSave = resolve;
        });
        await origSave(node);
        saveFinished = true;
      });

      const scoreChip = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.remix-out-chip'),
      ).find((b) => b.textContent === 'score_9')!;
      scoreChip.click();

      const ta = container.querySelector<HTMLTextAreaElement>('.remix-result-textarea')!;
      ta.value = 'my brand new manual edit while saving';
      ta.dispatchEvent(new Event('input'));

      resolveDelayedSave();
      await vi.waitFor(() => {
        expect(saveFinished).toBe(true);
      });
      // finally { this.render() } 마이크로태스크 플러시 후 검증
      await new Promise((r) => setTimeout(r, 0));
      const currentTa = container.querySelector<HTMLTextAreaElement>('.remix-result-textarea')!;
      expect(currentTa.value).toBe('my brand new manual edit while saving');
      const commitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent === '수정 커밋',
      )!;
      expect(commitBtn.disabled).toBe(false);

      controller.destroy();
    } finally {
      mock.restore();
    }
  });

  it('2차 리뷰 회귀: 칩 편집 Diff 반영, natural-prose 빈 출력 승격 차단, 중복 ID 비활성 승계, Web Locks 사용을 검증한다', async () => {
    // 1) diffRemixOutputs가 disabledItemIds를 반영해 칩 편집 분기의 제거 태그를 정확히 보고함
    const parentOut = {
      tags: ['1girl', 'silver hair', 'blue eyes'],
      naturalDetails: [],
      disabledItemIds: [],
    };
    const childOut = {
      tags: ['1girl', 'silver hair', 'blue eyes'],
      naturalDetails: [],
      disabledItemIds: [makeTagDisableId('1girl')],
    };
    const chipDiff = diffRemixOutputs(parentOut, childOut);
    expect(chipDiff.removedTags).toEqual(['1girl']);
    expect(chipDiff.addedTags).toEqual([]);

    // 2) natural-prose 결과에서 모든 문장을 끄면 숨겨진 요약 태그가 재료 카드로 승격되지 않고 차단됨
    const store = new MemoryRemixStore();
    const engine = new RemixEngine({
      store,
      transport: { complete: vi.fn() },
    });
    const proseNode: HistoryNode = {
      id: 'hn-prose',
      rootId: 'hn-prose',
      parentId: null,
      source: 'llm',
      inputsSnapshot: {
        cards: [],
        referenceImageCount: 0,
        creativity: 'balanced',
        outputProfile: 'natural-prose',
        conflictPolicy: 'harmonize',
        lockedSlots: [],
        instruction: '',
        avoid: '',
      },
      output: {
        tags: ['1girl', 'hidden anchor'],
        naturalDetails: [{ id: 'p-1', text: 'A moonlit swordswoman in dark silk.' }],
        disabledItemIds: ['p-1'],
        composedText: '',
      },
      starred: false,
      createdAt: 1000,
    };
    await expect(engine.promoteNodeToCard(proseNode)).rejects.toThrow(/비어 있어/);

    // 3) 기존 중복 디테일 ID(manual-d-0)가 비활성 상태였던 노드 로드 시 보정된 ID도 비활성 승계
    const mock = installMockChromeStorage();
    try {
      const dupStore = new MemoryRemixStore();
      await dupStore.saveHistoryNode({
        ...proseNode,
        id: 'hn-dup',
        rootId: 'hn-dup',
        inputsSnapshot: { ...proseNode.inputsSnapshot, outputProfile: 'novelai-v5-hybrid' },
        output: {
          tags: ['1girl'],
          naturalDetails: [
            { id: 'manual-d-0', text: 'first sentence hidden by user' },
            { id: 'manual-d-0', text: 'second sentence also hidden by user' },
          ],
          disabledItemIds: ['manual-d-0'],
          composedText: '1girl',
        },
      });
      const { container, controller } = createPanelHost({
        isDemoMode: false,
        storeOverride: dupStore,
      });
      await controller.init();
      container.querySelector<HTMLButtonElement>('.remix-chip-drawer .fold-head-btn')!.click();
      const detailBtns = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.remix-out-detail-chip'),
      );
      expect(detailBtns).toHaveLength(2);
      expect(detailBtns.every((b) => b.classList.contains('is-disabled'))).toBe(true);
      controller.destroy();

      // 4) Web Locks API 존재 시 창 간 배타 락으로 레시피 저장이 감싸지는지 검증
      const lockNames: string[] = [];
      const prevLocks = (navigator as { locks?: unknown }).locks;
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request: async (name: string, cb: () => Promise<unknown>) => {
            lockNames.push(name);
            return cb();
          },
        },
      });
      try {
        await upsertCustomRecipe({
          ...BUILTIN_REMIX_RECIPES[1],
          id: 'lock-test-rec',
          name: '락 테스트',
          builtin: false,
        });
        expect(lockNames.some((n) => n.includes('remixRecipes'))).toBe(true);
      } finally {
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: prevLocks,
        });
      }
    } finally {
      mock.restore();
    }
  });

  it('55개 커스텀 레시피 Export/Import를 무손실 복원하고 상한 초과 시 truncatedCount를 보고한다', () => {
    const list55: RemixRecipe[] = Array.from({ length: 55 }, (_, idx) => ({
      ...BUILTIN_REMIX_RECIPES[1],
      id: `custom-${idx + 1}`,
      name: `커스텀 레시피 ${idx + 1}`,
      builtin: false,
    }));
    const exported55 = exportRecipesJson(list55);
    const report55 = importRecipesJsonWithReport(exported55);
    expect(report55.recipes).toHaveLength(55);
    expect(report55.truncatedCount).toBe(0);

    const listOver: RemixRecipe[] = Array.from({ length: MAX_IMPORT_RECIPES + 5 }, (_, idx) => ({
      ...BUILTIN_REMIX_RECIPES[1],
      id: `over-${idx + 1}`,
      name: `대량 레시피 ${idx + 1}`,
      builtin: false,
    }));
    const reportOver = importRecipesJsonWithReport(exportRecipesJson(listOver));
    expect(reportOver.recipes).toHaveLength(MAX_IMPORT_RECIPES);
    expect(reportOver.truncatedCount).toBe(5);
  });
});
