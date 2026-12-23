import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRemixStore, type ExtendedRemixStore } from '../src/remix/idb-store';
import { InMemoryRemixSyncHub, type RemixSyncBusLike } from '../src/remix/sync-bus';
import { createEmptyClassificationMap } from '../src/shared/presets';
import { STORAGE_KEYS } from '../src/shared/constants';
import { RemixPanelController } from '../src/sidepanel/remix/remix-panel';
import { DEFAULT_VLM_SETTINGS, type VlmSecrets } from '../src/vlm/types';
import type { HistoryNode, MaterialCard } from '../src/remix-core';

const controllersToCleanup: RemixPanelController[] = [];

afterEach(() => {
  while (controllersToCleanup.length > 0) {
    controllersToCleanup.pop()?.destroy();
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function createController(opts: {
  layoutMode: 'sidepanel' | 'workspace';
  store: ExtendedRemixStore;
  syncBus?: RemixSyncBusLike;
  onOpenFullPage?: () => void;
  onCardsCountChange?: (count: number) => void;
  isDemoMode?: boolean;
}) {
  const container = document.createElement('div');
  container.className = 'is-active';
  document.body.appendChild(container);

  const tabButton = opts.layoutMode === 'sidepanel' ? document.createElement('button') : undefined;
  const tabBadge = opts.layoutMode === 'sidepanel' ? document.createElement('span') : undefined;
  const navTabsRoot = opts.layoutMode === 'sidepanel' ? document.createElement('div') : undefined;
  const optShowRemixTab =
    opts.layoutMode === 'sidepanel' ? document.createElement('input') : undefined;
  if (optShowRemixTab) optShowRemixTab.type = 'checkbox';

  const toasts: string[] = [];
  const vlmSettings = structuredClone(DEFAULT_VLM_SETTINGS);
  const vlmSecrets: VlmSecrets = { gemini: 'test-gemini-key-123456' };

  const controller = new RemixPanelController({
    container,
    layoutMode: opts.layoutMode,
    tabButton,
    tabBadge,
    navTabsRoot,
    optShowRemixTab,
    getVlmSettings: () => vlmSettings,
    getVlmSecrets: () => vlmSecrets,
    getFormatOptions: () => ({ escapeParens: false, trailingComma: false }),
    getClassifications: () => createEmptyClassificationMap(),
    onOpenVlmSettings: vi.fn(),
    onOpenFullPage: opts.onOpenFullPage,
    onCardsCountChange: opts.onCardsCountChange,
    onShowToast: (msg) => toasts.push(msg),
    onTabHiddenWhileActive: vi.fn(),
    isDemoMode: opts.isDemoMode ?? true,
    storeOverride: opts.store,
    syncBusOverride: opts.syncBus,
  });
  controllersToCleanup.push(controller);
  return { container, controller, toasts };
}

describe('Phase 3 — 새 탭 넓게 보기(remix.html) 워크스페이스 레이아웃', () => {
  it('사이드패널 툴바에 ↗ 넓게 버튼을 표시하고 클릭 시 onOpenFullPage를 호출한다', async () => {
    const store = new MemoryRemixStore();
    const onOpenFullPage = vi.fn();
    const { container, controller } = createController({
      layoutMode: 'sidepanel',
      store,
      onOpenFullPage,
    });
    await controller.init();

    const expandBtn = container.querySelector<HTMLButtonElement>('.remix-expand-btn');
    expect(expandBtn).not.toBeNull();
    expect(expandBtn?.textContent).toContain('넓게');

    expandBtn?.click();
    expect(onOpenFullPage).toHaveBeenCalledTimes(1);
    expect(container.classList.contains('is-workspace')).toBe(false);
  });

  it('워크스페이스 모드는 3컬럼(좌: 재료+레퍼런스 / 중: 설정+결과 / 우: 상시 펼침 히스토리)으로 배치하고 ↗ 넓게 버튼을 숨긴다', async () => {
    const store = new MemoryRemixStore();
    const counts: number[] = [];
    const { container, controller } = createController({
      layoutMode: 'workspace',
      store,
      onCardsCountChange: (c) => counts.push(c),
    });
    await controller.init();
    await controller.seedDemoData({ mode: 'simple' });

    expect(container.classList.contains('is-workspace')).toBe(true);
    expect(container.querySelector('.remix-expand-btn')).toBeNull();

    const grid = container.querySelector('.remix-ws-grid');
    expect(grid).not.toBeNull();

    const colLeft = container.querySelector('.remix-ws-col-left');
    const colCenter = container.querySelector('.remix-ws-col-center');
    const colRight = container.querySelector('.remix-ws-col-right');
    expect(colLeft).not.toBeNull();
    expect(colCenter).not.toBeNull();
    expect(colRight).not.toBeNull();

    // 좌 컬럼: 재료 카드 + 레퍼런스 이미지 카드
    expect(colLeft?.querySelector('.remix-card-list')).not.toBeNull();
    expect(colLeft?.querySelector('.remix-ref-zone')).not.toBeNull();
    // 중 컬럼: 리믹스 설정 + 결과 (레퍼런스 드롭존 중복 없음)
    expect(colCenter?.querySelector('.remix-creativity-seg')).not.toBeNull();
    expect(colCenter?.querySelector('.remix-result-textarea')).not.toBeNull();
    expect(colCenter?.querySelector('.remix-ref-zone')).toBeNull();
    // 우 컬럼: 심플 모드에서도 히스토리 리스트가 접히지 않고 바로 노출됨
    expect(colRight?.querySelector('.remix-history-list')).not.toBeNull();
    expect(colRight?.querySelectorAll('.remix-history-row').length).toBeGreaterThan(0);

    // 카드 수 콜백 확인 (시드 카드 2개)
    expect(counts[counts.length - 1]).toBe(2);
  });
});

describe('Phase 3 — 사이드패널 ↔ 새 탭 실시간 IndexedDB · 설정 동기화', () => {
  it('사이드패널에서 카드 추가 및 히스토리 변경 시 BroadcastChannel 버스로 워크스페이스에 즉시 반영되며, 미저장 편집 초안은 보존된다', async () => {
    const sharedStore = new MemoryRemixStore();
    const hub = new InMemoryRemixSyncHub();
    const wsCounts: number[] = [];

    const sidepanel = createController({
      layoutMode: 'sidepanel',
      store: sharedStore,
      syncBus: hub.createBus(),
      isDemoMode: true,
    });
    const workspace = createController({
      layoutMode: 'workspace',
      store: sharedStore,
      syncBus: hub.createBus(),
      onCardsCountChange: (c) => wsCounts.push(c),
      isDemoMode: true,
    });

    await sidepanel.controller.init();
    await workspace.controller.init();

    // 1) 사이드패널에서 새 재료 카드 추가 → 워크스페이스에 즉시 동기화
    await sidepanel.controller.addCardFromSnapshot({
      tags: ['1girl', 'silver_hair', 'hanfu'],
      v5Details: [],
      rawText: '1girl, silver hair, hanfu',
      sourceKind: 'booru',
      suggestedTitle: '사이드패널 전송 카드',
    });

    await vi.waitFor(() => {
      const names = Array.from(
        workspace.container.querySelectorAll('.remix-material-name'),
      ).map((el) => el.textContent);
      expect(names).toContain('사이드패널 전송 카드');
    });
    expect(wsCounts[wsCounts.length - 1]).toBe(1);

    // 2) 공용 히스토리 노드 시드 후 양쪽 동기화
    const baseNode: HistoryNode = {
      id: 'hn-sync-1',
      rootId: 'hn-sync-1',
      parentId: null,
      source: 'llm',
      inputsSnapshot: {
        cards: [],
        referenceImageCount: 0,
        creativity: 'balanced',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: [],
        instruction: '',
        avoid: '',
      },
      output: {
        tags: ['1girl', 'silver hair'],
        naturalDetails: [],
        disabledItemIds: [],
        composedText: '1girl, silver hair',
      },
      starred: false,
      createdAt: 1000,
    };
    await sharedStore.saveHistoryNode(baseNode);
    await sidepanel.controller.reloadFromStore('history');
    await workspace.controller.reloadFromStore('history');

    // 워크스페이스에서 결과 textarea를 수동 편집 (미저장 초안 생성)
    const wsTextarea = workspace.container.querySelector<HTMLTextAreaElement>(
      '.remix-result-textarea',
    );
    expect(wsTextarea).not.toBeNull();
    wsTextarea!.value = '1girl, silver hair, unsaved user draft edit';
    wsTextarea!.dispatchEvent(new Event('input', { bubbles: true }));

    // 사이드패널에서 같은 노드에 즐겨찾기 토글 (history sync 발생)
    const spStarBtn = sidepanel.container.querySelector<HTMLButtonElement>(
      '.remix-history-row .remix-tiny-btn',
    );
    // 심플 모드 사이드패널에서는 먼저 최근 기록 펼침
    const spFoldBtn = Array.from(
      sidepanel.container.querySelectorAll<HTMLButtonElement>('.fold-head-btn'),
    ).find((b) => b.textContent?.includes('최근 리믹스 기록'));
    spFoldBtn?.click();

    const spStarAfterOpen = sidepanel.container.querySelector<HTMLButtonElement>(
      '.remix-history-row .remix-tiny-btn',
    );
    expect(spStarBtn || spStarAfterOpen).not.toBeNull();
    spStarAfterOpen?.click();

    // 워크스페이스의 별표 상태는 갱신되되, 사용자가 작성 중이던 미저장 편집 초안은 그대로 보존되어야 한다
    await vi.waitFor(() => {
      const wsStarBtn = workspace.container.querySelector<HTMLButtonElement>(
        '.remix-history-row .remix-tiny-btn',
      );
      expect(wsStarBtn?.classList.contains('is-starred')).toBe(true);
    });
    const wsTextareaAfterSync = workspace.container.querySelector<HTMLTextAreaElement>(
      '.remix-result-textarea',
    );
    expect(wsTextareaAfterSync?.value).toBe('1girl, silver hair, unsaved user draft edit');
  });

  it('chrome.storage.local의 REMIX_PREFS 변경 시 syncStorageChanges({ prefsChanged: true })로 모드가 동기화된다', async () => {
    const store = new MemoryRemixStore();
    const storageData: Record<string, unknown> = {
      [STORAGE_KEYS.REMIX_PREFS]: {
        uiMode: 'advanced',
        showRemixTab: true,
        activeRecipeId: 'builtin-design-hybrid',
        creativity: 'creative',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: ['appearance'],
        generateThreeVariants: true,
        includeKorean: true,
      },
    };
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: storageData[key] }),
          set: async (obj: Record<string, unknown>) => {
            Object.assign(storageData, obj);
          },
        },
      },
    };

    try {
      const { container, controller } = createController({
        layoutMode: 'workspace',
        store,
        isDemoMode: false,
      });
      // 초기에는 simple로 시작했다고 가정하기 위해 저장소를 simple로 바꾼 뒤 init
      (storageData[STORAGE_KEYS.REMIX_PREFS] as { uiMode: string }).uiMode = 'simple';
      await controller.init();
      expect(container.querySelector('.remix-recipe-bar')).toBeNull();

      // 다른 창에서 advanced로 변경
      (storageData[STORAGE_KEYS.REMIX_PREFS] as { uiMode: string }).uiMode = 'advanced';
      await controller.syncStorageChanges({ prefsChanged: true });
      expect(container.querySelector('.remix-recipe-bar')).not.toBeNull();
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});

describe('Phase 3 — @prompt-remix/core 독립 ESM + .d.ts 번들 스모크 테스트', () => {
  it('build:remix-core 산출물(dist-remix-core/index.js + index.d.ts)을 타 프로젝트처럼 동적 import해 DOM 없이 리믹스를 완주한다', async () => {
    const root = resolve(process.cwd());
    const outDir = resolve(root, 'dist-remix-core');
    const bundlePath = resolve(outDir, 'index.js');
    const dtsPath = resolve(outDir, 'index.d.ts');
    const pkgPath = resolve(outDir, 'package.json');

    if (!existsSync(bundlePath) || !existsSync(dtsPath) || !existsSync(pkgPath)) {
      execFileSync(process.execPath, [resolve(root, 'scripts/build-remix-core.mjs')], {
        cwd: root,
        stdio: 'pipe',
      });
    }

    expect(existsSync(bundlePath)).toBe(true);
    expect(existsSync(dtsPath)).toBe(true);
    expect(existsSync(pkgPath)).toBe(true);

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      name: string;
      type: string;
      types: string;
      exports: Record<string, { import: string; types: string }>;
    };
    expect(pkg.name).toBe('@prompt-remix/core');
    expect(pkg.type).toBe('module');
    expect(pkg.types).toBe('./index.d.ts');
    expect(pkg.exports['.'].import).toBe('./index.js');

    const dtsContent = readFileSync(dtsPath, 'utf8');
    expect(dtsContent).toContain("export * from './engine'");
    expect(dtsContent).toContain("export * from './types'");

    // 실제 빌드된 ESM 번들을 동적 import해 Zero-DOM 실행 스모크 검증
    const core = (await import(pathToFileURL(bundlePath).href)) as typeof import('../src/remix-core');
    expect(core.BUILTIN_REMIX_RECIPES.length).toBe(5);

    const cards: MaterialCard[] = [];
    const history: HistoryNode[] = [];
    const engine = new core.RemixEngine({
      transport: {
        async complete() {
          return {
            text: JSON.stringify({
              variants: [
                {
                  label: 'balanced',
                  tags: ['1girl', 'silver hair', 'techwear jacket'],
                  naturalDetails: [
                    {
                      category: 'outfit',
                      text: 'matte black technical jacket layered over silver trim',
                      ko: '실버 트리밍 위에 걸친 매트 블랙 테크웨어 재킷',
                    },
                  ],
                  koSummary: '은발 캐릭터에 테크웨어 재킷을 융합한 결과입니다.',
                  rationale: '독립 ESM 번들 스모크 테스트',
                },
              ],
            }),
            provider: 'mock',
            model: 'mock-esm-v1',
            elapsedMs: 12,
          };
        },
      },
      store: {
        async loadCards() {
          return [...cards];
        },
        async saveCard(card) {
          cards.push(card);
        },
        async deleteCard(id) {
          const idx = cards.findIndex((c) => c.id === id);
          if (idx >= 0) cards.splice(idx, 1);
        },
        async loadHistory() {
          return [...history];
        },
        async saveHistoryNode(node) {
          history.push(node);
        },
        async deleteHistoryNodes(ids) {
          const set = new Set(ids);
          for (let i = history.length - 1; i >= 0; i -= 1) {
            if (set.has(history[i].id)) history.splice(i, 1);
          }
        },
      },
    });

    const card = await engine.createMaterialCard({
      title: '스모크 테스트 카드',
      sourceKind: 'manual',
      rawText: '1girl, silver hair, blue eyes',
    });
    expect(cards.length).toBe(1);

    const runOut = await engine.runRemix(
      {
        selectedCards: [{ cardId: card.id, role: 'all', weight: 'normal', includeImage: false }],
        creativity: 'balanced',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: ['appearance'],
        instruction: '테크웨어 스타일로 변주',
      },
      cards,
      history,
    );

    expect(runOut.primaryNode.output.tags).toContain('techwear jacket');
    expect(runOut.primaryNode.output.composedText).toContain('matte black technical jacket');
    expect(history.length).toBe(1);
  });
});
