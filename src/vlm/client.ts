import { prepareImageForVlm } from './image-prepare';
import { buildVlmPrompts, parseVlmDetailsResponse } from './prompt-builder';
import { callVlmVision } from './providers';
import {
  VlmError,
  type VlmEnrichRequest,
  type VlmEnrichResult,
  type VlmSecrets,
  type VlmSettings,
} from './types';

const DEFAULT_CACHE_LIMIT = 24;

function fnv1aHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** 대용량 Data URL 전체를 매번 순회하지 않으면서 충돌 위험을 낮춘 지문 생성 */
export function fingerprintImageDataUrl(dataUrl: string): string {
  const len = dataUrl.length;
  if (len <= 4096) {
    return `${len}:${fnv1aHash(dataUrl)}`;
  }
  const head = dataUrl.slice(0, 1024);
  const midStart = Math.floor(len / 2) - 512;
  const mid = dataUrl.slice(midStart, midStart + 1024);
  const tail = dataUrl.slice(len - 1024);
  return `${len}:${fnv1aHash(`${head}|${mid}|${tail}`)}`;
}

export class VlmClient {
  private readonly cache = new Map<string, VlmEnrichResult>();
  private readonly maxEntries: number;
  private readonly fetchImpl?: typeof fetch;

  constructor(opts?: { maxEntries?: number; fetchImpl?: typeof fetch }) {
    this.maxEntries = opts?.maxEntries ?? DEFAULT_CACHE_LIMIT;
    this.fetchImpl = opts?.fetchImpl;
  }

  clearCache(): void {
    this.cache.clear();
  }

  buildCacheKey(request: VlmEnrichRequest, settings: VlmSettings): string {
    const provider = request.providerOverride ?? settings.activeProvider;
    const profile = settings.profiles[provider];
    const anchorSummary = fnv1aHash(
      [...request.anchorTags]
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join('|'),
    );
    return [
      fingerprintImageDataUrl(request.imageDataUrl),
      provider,
      profile.baseUrl.trim(),
      profile.model.trim(),
      request.extractionPreset,
      request.includeDesignProps ? '1' : '0',
      settings.style,
      settings.depth,
      String(settings.maxDimension),
      settings.reasoningEffort,
      settings.includeKorean ? '1' : '0',
      fnv1aHash(settings.customInstruction.trim()),
      anchorSummary,
    ].join('::');
  }

  getCached(request: VlmEnrichRequest, settings: VlmSettings): VlmEnrichResult | null {
    const key = this.buildCacheKey(request, settings);
    const hit = this.cache.get(key);
    if (!hit) return null;
    // LRU 갱신
    this.cache.delete(key);
    this.cache.set(key, hit);
    return { ...hit, fromCache: true };
  }

  private setCache(key: string, value: VlmEnrichResult): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  async enrich(
    request: VlmEnrichRequest,
    settings: VlmSettings,
    secrets: VlmSecrets,
  ): Promise<VlmEnrichResult> {
    if (request.signal?.aborted) {
      throw new VlmError('aborted', 'VLM 보강 요청을 취소했습니다.');
    }

    // 요청 진행 중 UI에서 설정/키가 변경되어도 캐시 키·프롬프트·파싱·결과 문체가 어긋나지 않도록 스냅샷 고정
    const settingsSnapshot = structuredClone(settings);
    const provider = request.providerOverride ?? settingsSnapshot.activeProvider;
    const profile = settingsSnapshot.profiles[provider];
    const apiKeySnapshot = secrets[provider];

    const cacheKey = this.buildCacheKey(request, settingsSnapshot);
    if (!request.forceRefresh) {
      const cached = this.getCached(request, settingsSnapshot);
      if (cached) return cached;
    }

    const startedAt = Date.now();

    const prepared = await prepareImageForVlm(
      request.imageDataUrl,
      settingsSnapshot.maxDimension,
      0.85,
    );
    if (request.signal?.aborted) {
      throw new VlmError('aborted', 'VLM 보강 요청을 취소했습니다.', { provider });
    }

    const prompts = buildVlmPrompts({
      anchorTags: request.anchorTags,
      extractionPreset: request.extractionPreset,
      includeDesignProps: request.includeDesignProps,
      style: settingsSnapshot.style,
      depth: settingsSnapshot.depth,
      includeKorean: settingsSnapshot.includeKorean,
      customInstruction: settingsSnapshot.customInstruction,
    });

    const raw = await callVlmVision(
      {
        provider,
        baseUrl: profile.baseUrl,
        model: profile.model,
        apiKey: apiKeySnapshot,
        reasoningEffort: settingsSnapshot.reasoningEffort,
        signal: request.signal,
        fetchImpl: this.fetchImpl,
      },
      prompts,
      prepared,
    );

    const parsed = parseVlmDetailsResponse(raw.text, {
      style: settingsSnapshot.style,
      anchorTags: request.anchorTags,
    });

    const result: VlmEnrichResult = {
      items: parsed.items,
      provider,
      model: profile.model.trim(),
      style: settingsSnapshot.style,
      depth: settingsSnapshot.depth,
      extractionPreset: request.extractionPreset,
      elapsedMs: Date.now() - startedAt,
      fromCache: false,
      fallbackParsed: parsed.fallbackParsed,
      preparedWidth: prepared.width || undefined,
      preparedHeight: prepared.height || undefined,
    };

    this.setCache(cacheKey, result);
    return result;
  }
}
