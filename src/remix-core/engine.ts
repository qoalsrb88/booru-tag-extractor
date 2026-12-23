/**
 * RemixEngine — Port 주입형 프롬프트 리믹스 오케스트레이터 (순수 TS)
 * 어떤 환경(Chrome 확장 · 웹앱 · Electron · Node CLI)에서도 어댑터만 교체해 재사용할 수 있다.
 */
import { commitHistoryNode, createNodeId } from './history-tree';
import { buildRemixPrompts, parseRemixResponse } from './prompt-compiler';
import {
  composeRemixOutputText,
  getEffectiveOutputItems,
  parseEditedPromptWithBaseline,
  parseRawPromptText,
} from './slots';
import {
  MAX_REMIX_CARDS_PER_RUN,
  MAX_REMIX_REFERENCE_IMAGES,
  type HistoryNode,
  type MaterialCard,
  type PreparedReferenceImage,
  type ReferenceImageRole,
  type RemixAbortSignalLike,
  type RemixCardSourceKind,
  type RemixNaturalDetail,
  type RemixOutputFormatOptions,
  type RemixOutputPayload,
  type RemixOutputProfile,
  type RemixRunRequest,
  type RemixSlotMap,
} from './types';

export interface RemixTransportInput {
  systemPrompt: string;
  userPrompt: string;
  images: readonly {
    mimeType: string;
    base64: string;
    role: ReferenceImageRole;
  }[];
  temperature: number;
  geminiResponseSchema?: Record<string, unknown>;
  signal?: RemixAbortSignalLike;
}

export interface RemixTransportResult {
  text: string;
  provider?: string;
  model?: string;
  elapsedMs?: number;
}

export interface RemixTransport {
  complete(input: RemixTransportInput): Promise<RemixTransportResult>;
}

export interface SlotClassifier {
  classifyTags(tags: readonly string[]): Promise<RemixSlotMap> | RemixSlotMap;
}

export interface RemixStore {
  loadCards(): Promise<MaterialCard[]>;
  saveCard(card: MaterialCard): Promise<void>;
  deleteCard(id: string): Promise<void>;
  loadHistory(): Promise<HistoryNode[]>;
  saveHistoryNode(node: HistoryNode): Promise<void>;
  deleteHistoryNodes(ids: readonly string[]): Promise<void>;
}

export interface RemixRunOutput {
  createdNodes: HistoryNode[];
  primaryNode: HistoryNode;
  fallbackParsed: boolean;
}

const DEFAULT_FALLBACK_CLASSIFIER: SlotClassifier = {
  classifyTags: (tags): RemixSlotMap => (tags.length > 0 ? { rest: [...tags] } : {}),
};

export class RemixEngine {
  private readonly transport: RemixTransport;
  private readonly classifier: SlotClassifier;
  private readonly store: RemixStore;

  constructor(deps: {
    transport: RemixTransport;
    classifier?: SlotClassifier;
    store: RemixStore;
  }) {
    this.transport = deps.transport;
    this.classifier = deps.classifier ?? DEFAULT_FALLBACK_CLASSIFIER;
    this.store = deps.store;
  }

  /**
   * 태그/자연어/원문 텍스트로부터 슬롯이 분해된 새 MaterialCard를 생성하고 저장한다.
   */
  async createMaterialCard(params: {
    title: string;
    sourceKind: RemixCardSourceKind;
    tags?: readonly string[];
    v5Details?: readonly RemixNaturalDetail[];
    rawText?: string;
    thumbAssetId?: string;
    sourceImageAssetId?: string;
    sourceMeta?: string;
    /** 호출자가 에셋과 함께 단일 트랜잭션으로 저장할 때 true */
    skipPersist?: boolean;
  }): Promise<MaterialCard> {
    let tags = [...(params.tags ?? [])];
    let v5Details = [...(params.v5Details ?? [])];

    if (tags.length === 0 && v5Details.length === 0 && params.rawText?.trim()) {
      const parsed = parseRawPromptText(params.rawText);
      tags = parsed.tags;
      v5Details = parsed.v5Details;
    }

    if (tags.length === 0 && v5Details.length === 0) {
      throw new Error('카드에 저장할 태그나 프롬프트 내용이 비어 있습니다.');
    }

    const slots = await this.classifier.classifyTags(tags);
    const rawText =
      params.rawText?.trim() ||
      composeRemixOutputText(
        { tags, naturalDetails: v5Details, disabledItemIds: [] },
        'novelai-v5-hybrid',
      );
    const now = Date.now();
    const card: MaterialCard = {
      id: createNodeId('card', now),
      title: params.title.trim().slice(0, 60) || '프롬프트 카드',
      sourceKind: params.sourceKind,
      tags,
      v5Details,
      slots,
      rawText,
      ...(params.thumbAssetId ? { thumbAssetId: params.thumbAssetId } : {}),
      ...(params.sourceImageAssetId ? { sourceImageAssetId: params.sourceImageAssetId } : {}),
      ...(params.sourceMeta ? { sourceMeta: params.sourceMeta } : {}),
      createdAt: now,
      updatedAt: now,
    };

    if (!params.skipPersist) {
      await this.store.saveCard(card);
    }
    return card;
  }

  /** 히스토리 노드의 결과를 다시 재료 카드로 승격(재귀 리믹스)한다. */
  async promoteNodeToCard(node: HistoryNode, title?: string): Promise<MaterialCard> {
    const effective = getEffectiveOutputItems(
      node.output,
      node.inputsSnapshot.outputProfile,
    );

    const parsedFromManual =
      node.output.manualOverride && node.output.composedText.trim()
        ? parseEditedPromptWithBaseline(node.output.composedText, {
            baseDetails: effective.naturalDetails,
            baseTags: effective.tags,
            outputProfile: node.inputsSnapshot.outputProfile,
          })
        : null;

    const finalTags = parsedFromManual ? parsedFromManual.tags : effective.tags;
    const finalDetails = parsedFromManual ? parsedFromManual.v5Details : effective.naturalDetails;

    if (finalTags.length === 0 && finalDetails.length === 0) {
      throw new Error('활성화된 프롬프트 내용이 비어 있어 재료 카드로 승격할 수 없습니다.');
    }

    return this.createMaterialCard({
      title: title?.trim() || `리믹스 승격 (${node.inputsSnapshot.creativity})`,
      sourceKind: 'remix-promoted',
      tags: finalTags,
      v5Details: finalDetails,
      rawText: node.output.composedText,
      sourceMeta: `from:${node.id}`,
    });
  }

  /**
   * 선택된 재료 카드들과 옵션으로 LLM/VLM 리믹스를 실행하고 결과를 히스토리 포레스트에 커밋한다.
   */
  async runRemix(
    request: RemixRunRequest,
    currentCards: readonly MaterialCard[],
    currentHistory: readonly HistoryNode[],
  ): Promise<RemixRunOutput> {
    const cardMap = new Map(currentCards.map((c) => [c.id, c]));
    if (request.selectedCards.length > MAX_REMIX_CARDS_PER_RUN) {
      throw new Error(
        `한 번에 리믹스할 수 있는 재료 카드는 최대 ${MAX_REMIX_CARDS_PER_RUN}개입니다. 선택을 줄여 주세요.`,
      );
    }
    const resolvedCards = request.selectedCards
      .map((sel) => {
        const card = cardMap.get(sel.cardId);
        return card
          ? {
              card,
              displayCode: sel.displayCode,
              role: sel.role,
              weight: sel.weight,
              includeImage: sel.includeImage,
            }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const refImages: readonly PreparedReferenceImage[] = (request.referenceImages ?? []).slice(
      0,
      MAX_REMIX_REFERENCE_IMAGES,
    );

    if (
      resolvedCards.length === 0 &&
      refImages.length === 0 &&
      !request.instruction.trim() &&
      !request.parentNodeId
    ) {
      throw new Error('리믹스할 재료 카드를 1개 이상 선택하거나 지시문·레퍼런스를 입력해 주세요.');
    }

    const parentNode = request.parentNodeId
      ? currentHistory.find((n) => n.id === request.parentNodeId) ?? null
      : null;

    const built = buildRemixPrompts({
      cards: resolvedCards,
      referenceImages: refImages,
      creativity: request.creativity,
      outputProfile: request.outputProfile,
      conflictPolicy: request.conflictPolicy,
      lockedSlots: request.lockedSlots,
      instruction: request.instruction,
      avoid: request.avoid,
      generateThreeVariants: request.generateThreeVariants,
      includeKorean: request.includeKorean,
      parentContextText: parentNode?.output.composedText,
    });

    const transportRes = await this.transport.complete({
      systemPrompt: built.systemPrompt,
      userPrompt: built.userPrompt,
      images: refImages.map((img) => ({
        mimeType: img.mimeType,
        base64: img.base64,
        role: img.role,
      })),
      temperature: built.temperature,
      geminiResponseSchema: built.geminiResponseSchema,
      signal: request.signal,
    });

    const parsed = parseRemixResponse(transportRes.text, {
      outputProfile: request.outputProfile,
      formatOptions: request.formatOptions,
    });

    if (request.signal?.aborted) {
      const abortErr = new Error('리믹스 요청이 취소되었습니다.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const baseTime = Date.now();
    const variantGroupId =
      parsed.variants.length > 1 ? createNodeId('vg', baseTime) : undefined;

    let workingHistory = [...currentHistory];
    const createdNodes: HistoryNode[] = [];

    for (let i = 0; i < parsed.variants.length; i += 1) {
      const variant = parsed.variants[i];
      const committed = commitHistoryNode(workingHistory, {
        parentId: parentNode ? parentNode.id : null,
        branchLabel: request.branchLabel?.trim() || undefined,
        source: 'llm',
        inputsSnapshot: {
          cards: resolvedCards.map((rc) => ({
            cardId: rc.card.id,
            title: rc.card.title,
            role: rc.role,
            weight: rc.weight,
            includeImage: rc.includeImage,
          })),
          referenceImageCount: refImages.length,
          creativity: request.creativity,
          outputProfile: request.outputProfile,
          conflictPolicy: request.conflictPolicy,
          lockedSlots: [...request.lockedSlots],
          instruction: request.instruction.trim(),
          avoid: request.avoid?.trim() ?? '',
          recipeId: request.recipeId,
          provider: transportRes.provider,
          model: transportRes.model,
          elapsedMs: transportRes.elapsedMs,
        },
        output: variant.output,
        variantGroupId,
        variantLabel: variant.label,
        starred: false,
        createdAt: baseTime + i,
      });
      workingHistory = committed.nodes;
      createdNodes.push(committed.created);
      await this.store.saveHistoryNode(committed.created);
    }

    // 저장 진행 도중 요청이 취소(부모 삭제 등)되었다면 방금 저장한 노드를 즉시 롤백해 고아 잔류를 차단한다.
    if (request.signal?.aborted) {
      await this.store.deleteHistoryNodes(createdNodes.map((n) => n.id)).catch(() => {});
      const abortErr = new Error('리믹스 요청이 취소되었습니다.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const primaryNode =
      createdNodes.find((n) => n.variantLabel === 'balanced') ?? createdNodes[0];

    return {
      createdNodes,
      primaryNode,
      fallbackParsed: parsed.fallbackParsed,
    };
  }

  /** 사용자가 결과 프롬프트를 직접 수정했을 때 새 `manual-edit` 노드로 분기 커밋한다. */
  async commitManualEdit(params: {
    baseNode: HistoryNode;
    editedText: string;
    disabledItemIds?: readonly string[];
    outputProfile?: RemixOutputProfile;
    formatOptions?: RemixOutputFormatOptions;
    note?: string;
    currentHistory: readonly HistoryNode[];
  }): Promise<HistoryNode> {
    const trimmed = params.editedText.trim();
    if (!trimmed) {
      throw new Error('비어 있는 프롬프트는 히스토리로 저장할 수 없습니다.');
    }

    const effectiveProfile =
      params.outputProfile ?? params.baseNode.inputsSnapshot.outputProfile;
    const parsed = parseEditedPromptWithBaseline(trimmed, {
      baseDetails: params.baseNode.output.naturalDetails,
      baseTags: params.baseNode.output.tags,
      outputProfile: effectiveProfile,
    });
    const nextOutput: RemixOutputPayload = {
      tags: parsed.tags,
      naturalDetails: parsed.v5Details,
      disabledItemIds: [...(params.disabledItemIds ?? [])],
      composedText: trimmed,
      manualOverride: true,
      koSummary: params.baseNode.output.koSummary,
      rationale: '사용자 수동 편집',
    };

    const committed = commitHistoryNode(params.currentHistory, {
      parentId: params.baseNode.id,
      branchLabel: '수동 편집',
      source: 'manual-edit',
      inputsSnapshot: {
        ...params.baseNode.inputsSnapshot,
        outputProfile: params.outputProfile ?? params.baseNode.inputsSnapshot.outputProfile,
      },
      output: nextOutput,
      starred: false,
      note: params.note?.trim() || undefined,
    });

    await this.store.saveHistoryNode(committed.created);
    return committed.created;
  }
}
