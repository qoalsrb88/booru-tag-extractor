import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_REMIX_RECIPES,
  MAX_REMIX_CARDS_PER_RUN,
  RemixEngine,
  buildFlatHistoryTree,
  buildRemixPrompts,
  commitHistoryNode,
  composeRemixOutputText,
  deleteHistorySubtree,
  diffRemixOutputs,
  exportRecipesJson,
  extractRoleScopedContent,
  getAncestorPath,
  importRecipesJson,
  makeTagDisableId,
  parseEditedPromptWithBaseline,
  parseRawPromptText,
  parseRemixResponse,
  type MaterialCard,
  type RemixTransport,
} from '../src/remix-core';
import { MemoryRemixStore } from '../src/remix/idb-store';
import { buildSlotsFromClassificationMap } from '../src/remix/tagorg-classifier';
import { mergeRemixPrefs } from '../src/remix/prefs-storage';
import { createEmptyClassificationMap } from '../src/shared/presets';
import { callVlmMultimodal, clearProviderCapabilityCache } from '../src/vlm/providers';

function makeSampleCard(partial?: Partial<MaterialCard>): MaterialCard {
  return {
    id: 'card-a',
    title: '은발 기사',
    sourceKind: 'booru',
    tags: ['1girl', 'silver_hair', 'blue_eyes', 'plate_armor', 'standing', 'castle'],
    v5Details: [
      { id: 'd1', category: 'outfit', text: 'engraved silver shoulder pauldrons with subtle scratches' },
      { id: 'd2', category: 'lighting', text: 'cool twilight rim light from behind' },
    ],
    slots: {
      count: ['1girl'],
      hair: ['silver hair'],
      eyes: ['blue eyes'],
      clothes: ['plate armor'],
      action: ['standing'],
      background: ['castle'],
    },
    rawText: '1girl, silver hair, blue eyes, plate armor, standing, castle',
    createdAt: 1000,
    updatedAt: 1000,
    ...partial,
  };
}

describe('remix-core 슬롯 분해·조합·Diff', () => {
  it('역할별 슬롯 필터링과 미분류 시 전체 폴백을 안전하게 처리한다', () => {
    const card = makeSampleCard();
    const outfitScoped = extractRoleScopedContent(card, 'outfit');
    expect(outfitScoped.fallbackToAll).toBe(false);
    expect(outfitScoped.tags).toEqual(['plate armor']);
    expect(outfitScoped.v5Details.map((d) => d.id)).toEqual(['d1']);

    const emptySlotsCard = makeSampleCard({ slots: {} });
    const fallbackScoped = extractRoleScopedContent(emptySlotsCard, 'outfit');
    expect(fallbackScoped.fallbackToAll).toBe(true);
    expect(fallbackScoped.tags).toEqual(emptySlotsCard.tags);
  });

  it('출력 프로필 3종과 괄호 이스케이프·개별 비활성 칩을 정확히 반영한다', () => {
    const payload = {
      tags: ['1girl', 'alice_(blue_archive)', 'silver_hair'],
      naturalDetails: [{ id: 'n1', text: 'flowing silk cape catching warm wind' }],
      disabledItemIds: [makeTagDisableId('silver_hair')],
    };

    expect(
      composeRemixOutputText(payload, 'novelai-v5-hybrid', { escapeParens: false }),
    ).toBe('1girl, alice (blue archive),\nflowing silk cape catching warm wind');

    expect(
      composeRemixOutputText(payload, 'tags-only', { escapeParens: true, trailingComma: true }),
    ).toBe('1girl, alice \\(blue archive\\),');

    expect(composeRemixOutputText(payload, 'natural-prose', { escapeParens: false })).toBe(
      'flowing silk cape catching warm wind',
    );
  });

  it('자유 텍스트 프롬프트를 태그와 자연어 줄로 분리하고 노드 Diff를 계산한다', () => {
    const parsed = parseRawPromptText(
      '1girl, silver hair, silk robe\nWarm golden lantern light glows across embroidered sleeves.',
    );
    expect(parsed.tags).toEqual(['1girl', 'silver hair', 'silk robe']);
    expect(parsed.v5Details).toHaveLength(1);

    const diff = diffRemixOutputs(
      { tags: ['1girl', 'plate armor', 'standing'], naturalDetails: [{ id: 'a', text: 'steel shine' }] },
      { tags: ['1girl', 'silk robe', 'standing'], naturalDetails: [{ id: 'b', text: 'gold embroidery' }] },
    );
    expect(diff.addedTags).toEqual(['silk robe']);
    expect(diff.removedTags).toEqual(['plate armor']);
    expect(diff.addedDetails).toEqual(['gold embroidery']);
    expect(diff.removedDetails).toEqual(['steel shine']);
  });
});

describe('remix-core 4단계 창의성 컴파일러 및 응답 파서', () => {
  it('창의성 모드별 온도·규칙과 슬롯 잠금·제외 조건·레퍼런스 역할을 프롬프트에 반영한다', () => {
    const cardA = makeSampleCard();
    const strictPrompt = buildRemixPrompts({
      cards: [{ card: cardA, role: 'appearance', weight: 'high', includeImage: false }],
      creativity: 'strict',
      outputProfile: 'tags-only',
      conflictPolicy: 'primary-first',
      lockedSlots: ['appearance'],
      instruction: '체형은 유지하고 동양 무협 스타일로 변환',
      avoid: 'modern weapons',
      generateThreeVariants: false,
      includeKorean: true,
    });
    expect(strictPrompt.temperature).toBe(0.25);
    expect(strictPrompt.systemPrompt).toContain('STRICT COHERENT MERGE');
    expect(strictPrompt.systemPrompt).toContain('TAGS ONLY');
    expect(strictPrompt.systemPrompt).toContain('APPEARANCE & BODY');
    expect(strictPrompt.userPrompt).toContain('modern weapons');

    const avant = buildRemixPrompts({
      cards: [{ card: cardA, role: 'all', weight: 'normal', includeImage: false }],
      creativity: 'avantgarde',
      outputProfile: 'novelai-v5-hybrid',
      conflictPolicy: 'creative-twist',
      lockedSlots: [],
      instruction: '초현실 하이패션',
      generateThreeVariants: true,
    });
    expect(avant.temperature).toBe(1.0);
    expect(avant.systemPrompt).toContain('AVANT-GARDE CONCEPTUAL BLENDING');
    expect(avant.systemPrompt).toContain('EXACTLY 3 distinct variants');
  });

  it('정상 3안 JSON, think/코드펜스 감싼 JSON, 평문 폴백, 안전 정책 거절을 정확히 처리한다', () => {
    const raw3 = JSON.stringify({
      variants: [
        { label: 'conservative', tags: ['1girl', 'silk_robe'], naturalDetails: [], koSummary: '보수 요약' },
        {
          label: 'balanced',
          tags: ['1girl', 'embroidered_robe'],
          naturalDetails: [{ category: 'outfit', text: 'gold thread embroidery', ko: '금사 자수' }],
          koSummary: '균형 요약',
        },
        { label: 'bold', tags: ['1girl', 'ethereal_ribbon'], naturalDetails: [], koSummary: '파격 요약' },
      ],
    });
    const parsed3 = parseRemixResponse(`<think>thinking</think>\n\`\`\`json\n${raw3}\n\`\`\``, {
      outputProfile: 'novelai-v5-hybrid',
    });
    expect(parsed3.fallbackParsed).toBe(false);
    expect(parsed3.variants).toHaveLength(3);
    expect(parsed3.variants[1].output.koSummary).toBe('균형 요약');
    expect(parsed3.variants[1].output.composedText).toContain('gold thread embroidery');

    const plainFallback = parseRemixResponse('1girl, hanfu, moonlight glow', {
      outputProfile: 'tags-only',
    });
    expect(plainFallback.fallbackParsed).toBe(true);
    expect(plainFallback.variants[0].output.tags).toEqual(['1girl', 'hanfu', 'moonlight glow']);

    expect(() =>
      parseRemixResponse("I'm sorry, I cannot assist with this request.", {
        outputProfile: 'novelai-v5-hybrid',
      }),
    ).toThrow(/안전 정책/);
  });
});

describe('remix-core 다중 루트 분기 히스토리 & 프리셋 Export/Import', () => {
  it('다중 루트 포레스트 분기, 조상 경로, 평탄화 트리, 서브트리 삭제가 정확히 동작한다', () => {
    const baseInput = {
      cards: [],
      referenceImageCount: 0,
      creativity: 'balanced' as const,
      outputProfile: 'novelai-v5-hybrid' as const,
      conflictPolicy: 'harmonize' as const,
      lockedSlots: [],
      instruction: '',
      avoid: '',
    };
    const makeOut = (tags: string[]) => ({
      tags,
      naturalDetails: [],
      disabledItemIds: [],
      composedText: tags.join(', '),
    });

    const r1 = commitHistoryNode([], {
      parentId: null,
      source: 'llm',
      inputsSnapshot: baseInput,
      output: makeOut(['1girl', 'blue dress']),
      starred: false,
      createdAt: 100,
    });
    const c1 = commitHistoryNode(r1.nodes, {
      parentId: r1.created.id,
      source: 'llm',
      inputsSnapshot: baseInput,
      output: makeOut(['1girl', 'red dress']),
      starred: true,
      createdAt: 200,
    });
    const c2 = commitHistoryNode(c1.nodes, {
      parentId: r1.created.id,
      source: 'manual-edit',
      inputsSnapshot: baseInput,
      output: makeOut(['1girl', 'gold dress']),
      starred: false,
      createdAt: 300,
    });

    expect(c2.created.rootId).toBe(r1.created.id);
    expect(getAncestorPath(c2.nodes, c2.created.id).map((n) => n.id)).toEqual([
      r1.created.id,
      c2.created.id,
    ]);

    const flat = buildFlatHistoryTree(c2.nodes);
    expect(flat.map((row) => row.depth)).toEqual([0, 1, 1]);
    expect(flat[1].diffFromParent.addedTags).toEqual(['red dress']);
    expect(flat[1].diffFromParent.removedTags).toEqual(['blue dress']);

    const deleted = deleteHistorySubtree(c2.nodes, r1.created.id);
    expect(deleted.nodes).toHaveLength(0);
    expect(deleted.deletedIds).toHaveLength(3);
  });

  it('커스텀 레시피를 Export/Import할 때 내장/기존 ID 충돌을 안전하게 회피한다', () => {
    const custom = {
      ...BUILTIN_REMIX_RECIPES[0],
      id: 'my-wuxia',
      name: '내 무협 프리셋',
      builtin: false,
    };
    const json = exportRecipesJson([BUILTIN_REMIX_RECIPES[0], custom]);
    const imported = importRecipesJson(json, new Set(['my-wuxia']));
    expect(imported).toHaveLength(1);
    expect(imported[0].name).toBe('내 무협 프리셋');
    expect(imported[0].id).not.toBe('my-wuxia');
    expect(imported[0].builtin).toBe(false);
  });
});

describe('RemixEngine 통합 & 어댑터 · 멀티모달 프로바이더', () => {
  it('재료 카드 생성 → 리믹스 실행 → 수동 편집 커밋 → 재료 카드 재귀 승격 흐름을 완결한다', async () => {
    const store = new MemoryRemixStore();
    const transport: RemixTransport = {
      complete: vi.fn(async () => ({
        text: JSON.stringify({
          variants: [
            {
              label: 'balanced',
              tags: ['1girl', 'silver hair', 'wuxia silk robe'],
              naturalDetails: [{ category: 'outfit', text: 'gold embroidered wide sleeves', ko: '금박 자수 넓은 소매' }],
              koSummary: '은발 캐릭터에 무협 비단 의상을 융합한 프롬프트',
              rationale: '외형 유지 + 의상 동양화',
            },
          ],
        }),
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        elapsedMs: 420,
      })),
    };

    const classifications = Object.assign(createEmptyClassificationMap(), {
      'general:silver_hair': { primary: 'body/hair', main: 'body' as const },
      'general:plate_armor': { primary: 'clothes/outer', main: 'clothes' as const },
    });

    const engine = new RemixEngine({
      transport,
      classifier: {
        classifyTags: (tags) => buildSlotsFromClassificationMap(tags, classifications),
      },
      store,
    });

    const cardA = await engine.createMaterialCard({
      title: '은발 기사',
      sourceKind: 'booru',
      tags: ['silver_hair', 'plate_armor'],
    });
    expect(cardA.slots.hair).toEqual(['silver hair']);
    expect(cardA.slots.clothes).toEqual(['plate armor']);

    const run = await engine.runRemix(
      {
        selectedCards: [{ cardId: cardA.id, role: 'appearance', weight: 'high', includeImage: false }],
        creativity: 'balanced',
        outputProfile: 'novelai-v5-hybrid',
        conflictPolicy: 'harmonize',
        lockedSlots: ['appearance'],
        instruction: '무협 스타일로 변환',
      },
      [cardA],
      [],
    );

    expect(run.primaryNode.output.tags).toContain('wuxia silk robe');
    expect(await store.loadHistory()).toHaveLength(1);

    const edited = await engine.commitManualEdit({
      baseNode: run.primaryNode,
      editedText: '1girl, silver hair, crimson wuxia silk robe',
      currentHistory: [run.primaryNode],
    });
    expect(edited.parentId).toBe(run.primaryNode.id);
    expect(edited.source).toBe('manual-edit');

    const promoted = await engine.promoteNodeToCard(edited, '무협 1차 완성본');
    expect(promoted.sourceKind).toBe('remix-promoted');
    expect(promoted.tags).toContain('crimson wuxia silk robe');
    expect(await store.loadCards()).toHaveLength(2);
  });

  it('callVlmMultimodal이 텍스트 전용(0장) 및 다중 이미지(2장) 요청과 커스텀 온도를 정확히 전달한다', async () => {
    clearProviderCapabilityCache();
    const seenPayloads: unknown[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (_input, init) => {
      seenPayloads.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"variants":[{"label":"balanced","tags":["1girl"],"naturalDetails":[]}]}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await callVlmMultimodal(
      {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        apiKey: 'sk-test-123456',
        fetchImpl: mockFetch,
      },
      {
        systemPrompt: 'sys',
        userPrompt: 'text only prompt',
        images: [],
        temperature: 0.85,
      },
    );

    const first = seenPayloads[0] as { temperature: number; messages: Array<{ content: unknown }> };
    expect(first.temperature).toBe(0.85);
    expect(first.messages[1].content).toBe('text only prompt');

    await callVlmMultimodal(
      {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        apiKey: 'sk-test-123456',
        fetchImpl: mockFetch,
      },
      {
        systemPrompt: 'sys',
        userPrompt: 'multi image prompt',
        images: [
          { base64: 'AAA', mimeType: 'image/jpeg', width: 100, height: 100, originalBytes: 3, preparedBytes: 3 },
          { base64: 'BBB', mimeType: 'image/png', width: 100, height: 100, originalBytes: 3, preparedBytes: 3 },
        ],
        temperature: 0.55,
      },
    );

    const second = seenPayloads[1] as { messages: Array<{ content: unknown[] }> };
    expect(Array.isArray(second.messages[1].content)).toBe(true);
    expect(second.messages[1].content).toHaveLength(3);
  });

  it('리믹스 선호 설정 병합이 기본값(심플 모드·탭 표시 ON)을 안전하게 유지한다', () => {
    const def = mergeRemixPrefs(undefined);
    expect(def.uiMode).toBe('simple');
    expect(def.showRemixTab).toBe(true);
    expect(def.creativity).toBe('balanced');

    const custom = mergeRemixPrefs({ uiMode: 'advanced', showRemixTab: false, lockedSlots: ['appearance', 'appearance'] });
    expect(custom.uiMode).toBe('advanced');
    expect(custom.showRemixTab).toBe(false);
    expect(custom.lockedSlots).toEqual(['appearance']);
  });

  it('교차 리뷰 회귀: 하이브리드 수동 편집 시 자연어 디테일(id·category·ko)을 보존한다', () => {
    const baseDetails = [
      {
        id: 'det-1',
        category: 'outfit',
        text: 'layered ivory silk martial robe with silver clasps',
        ko: '은빛 잠금쇠가 달린 상아빛 겹비단 도포',
      },
      {
        id: 'det-2',
        category: 'lighting',
        text: 'cool moonlight rim lighting grazing loose silver strands',
        ko: '은발 잔머리를 스치는 서늘한 달빛 림 라이트',
      },
    ];
    const edited =
      '1girl, silver hair, crimson sash,\nlayered ivory silk martial robe with silver clasps, cool moonlight rim lighting grazing loose silver strands';
    const parsed = parseEditedPromptWithBaseline(edited, baseDetails);
    expect(parsed.tags).toEqual(['1girl', 'silver hair', 'crimson sash']);
    expect(parsed.v5Details).toHaveLength(2);
    expect(parsed.v5Details[0]).toMatchObject({
      id: 'det-1',
      category: 'outfit',
      ko: '은빛 잠금쇠가 달린 상아빛 겹비단 도포',
    });
    expect(parsed.v5Details[1].id).toBe('det-2');
  });

  it('교차 리뷰 회귀: 잘린 JSON·미종료 think 블록은 평문 폴백으로 오염시키지 않고 차단한다', () => {
    expect(() =>
      parseRemixResponse('{"variants":[{"label":"balanced","tags":["1girl","silver hair"', {
        outputProfile: 'novelai-v5-hybrid',
      }),
    ).toThrow(/잘렸거나|손상/);

    expect(() =>
      parseRemixResponse('<think>unterminated reasoning without final answer', {
        outputProfile: 'novelai-v5-hybrid',
      }),
    ).toThrow(/빈 응답/);
  });

  it('교차 리뷰 회귀: displayCode를 프롬프트 카드 식별자에 유지하고 상한 초과 선택·취소 시 영속 저장을 차단한다', async () => {
    const cardB = makeSampleCard({ id: 'card-b', title: '카드 B' });
    const built = buildRemixPrompts({
      cards: [{ card: cardB, displayCode: 'B', role: 'outfit', weight: 'normal', includeImage: false }],
      creativity: 'balanced',
      outputProfile: 'novelai-v5-hybrid',
      conflictPolicy: 'harmonize',
      lockedSlots: [],
      instruction: 'B의 의상을 유지',
    });
    expect(built.userPrompt).toContain('### Card B: "카드 B"');

    const store = new MemoryRemixStore();
    const controller = new AbortController();
    const engine = new RemixEngine({
      store,
      transport: {
        complete: async () => {
          controller.abort();
          return {
            text: JSON.stringify({
              variants: [{ label: 'balanced', tags: ['1girl'], naturalDetails: [] }],
            }),
          };
        },
      },
    });

    await expect(
      engine.runRemix(
        {
          selectedCards: Array.from({ length: MAX_REMIX_CARDS_PER_RUN + 1 }, () => ({
            cardId: cardB.id,
            role: 'all',
            weight: 'normal',
            includeImage: false,
          })),
          creativity: 'balanced',
          outputProfile: 'novelai-v5-hybrid',
          conflictPolicy: 'harmonize',
          lockedSlots: [],
          instruction: '',
        },
        [cardB],
        [],
      ),
    ).rejects.toThrow(/최대/);

    await expect(
      engine.runRemix(
        {
          selectedCards: [{ cardId: cardB.id, displayCode: 'B', role: 'all', weight: 'normal', includeImage: false }],
          creativity: 'balanced',
          outputProfile: 'novelai-v5-hybrid',
          conflictPolicy: 'harmonize',
          lockedSlots: [],
          instruction: '',
          signal: controller.signal,
        },
        [cardB],
        [],
      ),
    ).rejects.toThrow(/취소/);
    expect(await store.loadHistory()).toHaveLength(0);
  });

  it('2차 증분 리뷰 회귀: 내부 쉼표 디테일·tags-only 긴 태그·NAI 가중치 괄호·미종료 코드펜스 JSON을 정확히 처리한다', () => {
    // 1) 내부 쉼표가 포함된 기존 자연어 디테일의 id/category/ko 보존
    const commaDetails = [
      { id: 'c-1', category: 'outfit', text: 'soft silk, embroidered with gold', ko: '금사 자수가 놓인 부드러운 비단' },
      { id: 'c-2', category: 'lighting', text: 'cool rim lighting', ko: '시원한 림 라이트' },
    ];
    const parsedComma = parseEditedPromptWithBaseline(
      '1girl, silver hair,\nsoft silk, embroidered with gold, cool rim lighting',
      { baseDetails: commaDetails, baseTags: ['1girl', 'silver hair'], outputProfile: 'novelai-v5-hybrid' },
    );
    expect(parsedComma.tags).toEqual(['1girl', 'silver hair']);
    expect(parsedComma.v5Details.map((d) => d.id)).toEqual(['c-1', 'c-2']);
    expect(parsedComma.v5Details[0].ko).toBe('금사 자수가 놓인 부드러운 비단');

    // 2) tags-only 프로필에서 5단어 이상 긴 태그도 자연어로 바뀌지 않고 태그 유지
    const parsedLongTag = parseEditedPromptWithBaseline(
      '1girl, holding sword with both hands, silver hair',
      { baseTags: ['1girl', 'holding sword with both hands'], outputProfile: 'tags-only' },
    );
    expect(parsedLongTag.tags).toEqual(['1girl', 'holding sword with both hands', 'silver hair']);
    expect(parsedLongTag.v5Details).toHaveLength(0);

    // 3) NAI 가중치 중괄호 "{silver hair}, blue eyes"는 정상 평문 폴백 허용
    const naiWeighted = parseRemixResponse('{silver hair}, blue eyes', {
      outputProfile: 'tags-only',
    });
    expect(naiWeighted.fallbackParsed).toBe(true);
    expect(naiWeighted.variants[0].output.tags).toEqual(['{silver hair}', 'blue eyes']);

    // 4) 닫히지 않은 json 코드펜스 + prompt 키 조각은 오염 차단
    expect(() =>
      parseRemixResponse('```json\n{"prompt":"silver hair, blue eyes', {
        outputProfile: 'novelai-v5-hybrid',
      }),
    ).toThrow(/잘렸거나|손상/);
  });
});
