import { describe, expect, it, vi } from 'vitest';
import {
  MAX_REMIX_REFERENCE_IMAGES,
  RemixEngine,
  getVariantGroupNodes,
  makeTagDisableId,
  resetOutputDisabledItems,
  toggleOutputItemDisabled,
  type MaterialCard,
  type ReferenceImageMeta,
  type RemixTransport,
} from '../src/remix-core';
import { MemoryRemixStore } from '../src/remix/idb-store';
import { sanitizeReferenceImageMeta } from '../src/remix/prefs-storage';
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

function createPanelHost() {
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
    getFormatOptions: () => ({ escapeParens: false, trailingComma: false }),
    getClassifications: () => createEmptyClassificationMap(),
    onOpenVlmSettings: vi.fn(),
    onShowToast: (msg) => toasts.push(msg),
    onTabHiddenWhileActive: vi.fn(),
    isDemoMode: true,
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
  });
});
