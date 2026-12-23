// 단부루 태그(오프라인 사전 + 수식어 조합 + 선택적 온라인 폴백 캐시) 및 V5 문장 온디맨드 한글 번역 모듈
import { STORAGE_KEYS } from './constants';
import { normalizeTagName } from './tag-format';
import { TAG_KO_EXACT, TAG_KO_PREFIX_MODIFIERS } from './tag-ko-dict';
import type { TagCategory, TagItem } from './types';

const ONLINE_CACHE_MAX_ENTRIES = 1500;
const ONLINE_BATCH_SIZE = 20;
const GOOGLE_GTX_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/** 온라인 번역 캐시(메모리 + chrome.storage.local 영구 캐시 공유) */
const onlineTagCache = new Map<string, string>();
let cacheLoadedFromStorage = false;
let cacheLoadPromise: Promise<void> | null = null;

/** V5 문장 온디맨드 번역 세션 캐시 (원문 영문 -> 한글) */
const sentenceSessionCache = new Map<string, string>();

/** 작가·작품·캐릭터·등급은 고유명사/메타 코드이므로 한글 번역 대상에서 제외한다 */
export function isTranslatableTagCategory(category?: TagCategory): boolean {
  if (!category) return true;
  return category === 'general' || category === 'meta';
}

function lookupExactDict(norm: string): string | null {
  if (Object.prototype.hasOwnProperty.call(TAG_KO_EXACT, norm)) {
    return TAG_KO_EXACT[norm];
  }
  return null;
}

/**
 * 오프라인 사전(정확 일치 + 복합 수식어 분해 조합)으로 단부루 태그의 한글 표현을 즉시(0ms) 조회한다.
 * 작가·캐릭터·작품·등급 태그는 원문 유지를 위해 null을 반환한다.
 */
export function lookupOfflineTagKo(rawTag: string, category?: TagCategory): string | null {
  if (!isTranslatableTagCategory(category)) return null;
  const norm = normalizeTagName(rawTag);
  if (!norm) return null;

  const exact = lookupExactDict(norm);
  if (exact) return exact;

  // holding_X / wearing_X 패턴 처리
  if (norm.startsWith('holding_') && norm.length > 8) {
    const rest = norm.slice(8);
    const restKo = composeTagKo(rest, 2);
    if (restKo) return `${restKo} 들기`;
  }
  if (norm.startsWith('wearing_') && norm.length > 8) {
    const rest = norm.slice(8);
    const restKo = composeTagKo(rest, 2);
    if (restKo) return `${restKo} 착용`;
  }

  return composeTagKo(norm, 3);
}

/** 접두 수식어(최대 depth개)를 벗겨 내고 나머지 핵심 명사를 오프라인 사전에서 조합한다. */
function composeTagKo(norm: string, maxDepth: number): string | null {
  const exact = lookupExactDict(norm);
  if (exact) return exact;

  // 단순 복수형(s) 보정 (예: ribbons -> ribbon)
  if (norm.endsWith('s') && norm.length > 4 && !norm.endsWith('ss')) {
    const singular = lookupExactDict(norm.slice(0, -1));
    if (singular) return singular;
  }

  if (maxDepth <= 0) return null;

  for (const [prefix, prefixKo] of TAG_KO_PREFIX_MODIFIERS) {
    const withSep = `${prefix}_`;
    if (!norm.startsWith(withSep)) continue;
    const rest = norm.slice(withSep.length);
    if (!rest) continue;

    // 1) 나머지가 사전 정확 일치면 즉시 결합
    const restExact = lookupExactDict(rest);
    if (restExact) {
      return `${prefixKo} ${restExact}`;
    }

    // 2) 나머지에서 1단계 더 수식어 분해 시도 (예: dark_blue_pleated_skirt)
    const restComposed = composeTagKo(rest, maxDepth - 1);
    if (restComposed) {
      return `${prefixKo} ${restComposed}`;
    }
  }

  return null;
}

/** chrome.storage.local에 저장된 온라인 번역 캐시를 1회 로드한다. */
export async function loadOnlineTagKoCache(): Promise<void> {
  if (cacheLoadedFromStorage) return;
  if (cacheLoadPromise) return cacheLoadPromise;

  cacheLoadPromise = (async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      cacheLoadedFromStorage = true;
      return;
    }
    try {
      const res = await chrome.storage.local.get(STORAGE_KEYS.TAG_KO_CACHE);
      const raw = res[STORAGE_KEYS.TAG_KO_CACHE] as Record<string, unknown> | undefined;
      if (raw && typeof raw === 'object') {
        for (const [key, val] of Object.entries(raw)) {
          if (typeof val === 'string' && val.trim()) {
            onlineTagCache.set(key, val.trim());
          }
        }
      }
    } catch {
      // 스토리지 조회 실패 시 메모리 캐시만 사용
    } finally {
      cacheLoadedFromStorage = true;
      cacheLoadPromise = null;
    }
  })();

  return cacheLoadPromise;
}

async function persistOnlineTagKoCache(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  // LRU 상한 유지
  while (onlineTagCache.size > ONLINE_CACHE_MAX_ENTRIES) {
    const oldest = onlineTagCache.keys().next().value;
    if (oldest === undefined) break;
    onlineTagCache.delete(oldest);
  }
  const obj: Record<string, string> = {};
  for (const [k, v] of onlineTagCache.entries()) {
    obj[k] = v;
  }
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.TAG_KO_CACHE]: obj });
  } catch {
    // 용량 제한 등 무시
  }
}

/** 테스트 격리를 위한 인메모리 번역 캐시 초기화 */
export function clearTagTranslateCaches(): void {
  onlineTagCache.clear();
  sentenceSessionCache.clear();
  cacheLoadedFromStorage = false;
  cacheLoadPromise = null;
}

/**
 * 오프라인 사전(0ms) + 이미 캐시된 온라인 번역 결과를 합쳐 즉시 조회한다.
 * 번역이 없거나 번역 제외 카테고리(artist/character/copyright/rating)면 null 반환.
 */
export function resolveCachedTagKo(rawTag: string, category?: TagCategory): string | null {
  if (!isTranslatableTagCategory(category)) return null;
  const offline = lookupOfflineTagKo(rawTag, category);
  if (offline) return offline;
  const norm = normalizeTagName(rawTag);
  return onlineTagCache.get(norm) ?? null;
}

/** Google Translate 경량 엔드포인트로 여러 줄을 한 번에 영→한 번역한다. */
async function callGtxBatchTranslate(
  lines: readonly string[],
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<string[] | null> {
  if (lines.length === 0) return [];
  const fetchFn = opts?.fetchImpl ?? fetch;
  const joined = lines.join('\n');
  const params = new URLSearchParams({
    client: 'gtx',
    sl: 'en',
    tl: 'ko',
    dt: 't',
    q: joined,
  });

  try {
    const res = await fetchFn(`${GOOGLE_GTX_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      signal: opts?.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;

    const fullText = (data[0] as unknown[])
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('');
    const split = fullText.split(/\r?\n/).map((s) => s.trim());
    if (split.length === lines.length) {
      return split;
    }
    // 줄 수가 어긋나면 안전하게 개별 호출 폴백은 하지 않고 일치 가능한 범위만 반환하지 않고 null 처리
    return null;
  } catch {
    return null;
  }
}

/**
 * 오프라인 사전에 없는 일반/메타 태그만 골라 배치로 온라인 번역하고 로컬 캐시에 영구 저장한다.
 * 오프라인 상태이거나 오류가 나도 예외를 던지지 않고 번역된 항목만 반환한다.
 */
export async function translateMissingTagsOnline(
  tags: readonly Pick<TagItem, 'name' | 'category'>[],
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<Record<string, string>> {
  await loadOnlineTagKoCache();

  const missingNorms: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (!isTranslatableTagCategory(tag.category)) continue;
    const norm = normalizeTagName(tag.name);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    if (resolveCachedTagKo(norm, tag.category)) continue;
    missingNorms.push(norm);
  }

  const newlyTranslated: Record<string, string> = {};
  if (missingNorms.length === 0) return newlyTranslated;

  for (let i = 0; i < missingNorms.length; i += ONLINE_BATCH_SIZE) {
    if (opts?.signal?.aborted) break;
    const batch = missingNorms.slice(i, i + ONLINE_BATCH_SIZE);
    const queries = batch.map((norm) => norm.replace(/_/g, ' '));
    const translated = await callGtxBatchTranslate(queries, opts);
    if (!translated) continue;

    for (let j = 0; j < batch.length; j += 1) {
      const ko = translated[j]?.trim();
      const norm = batch[j];
      if (!ko) continue;
      // 영문과 완전히 동일한 응답은 캐시에 저장하지 않는다
      if (ko.toLowerCase() === queries[j].toLowerCase()) continue;
      onlineTagCache.set(norm, ko);
      newlyTranslated[norm] = ko;
    }
  }

  if (Object.keys(newlyTranslated).length > 0) {
    await persistOnlineTagKoCache();
  }

  return newlyTranslated;
}

/** 이미 생성된 V5 문장 중 한글(ko)이 없는 항목을 온디맨드로 번역한다 (세션 캐시 재사용). */
export async function translateVlmSentencesOnline(
  texts: readonly string[],
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const toFetch: string[] = [];

  for (const raw of texts) {
    const clean = raw.trim();
    if (!clean) continue;
    const cached = sentenceSessionCache.get(clean);
    if (cached) {
      result.set(clean, cached);
    } else if (!toFetch.includes(clean)) {
      toFetch.push(clean);
    }
  }

  if (toFetch.length === 0) return result;

  for (let i = 0; i < toFetch.length; i += 8) {
    if (opts?.signal?.aborted) break;
    const batch = toFetch.slice(i, i + 8);
    const translated = await callGtxBatchTranslate(batch, opts);
    if (!translated) continue;
    for (let j = 0; j < batch.length; j += 1) {
      const ko = translated[j]?.trim();
      if (!ko) continue;
      sentenceSessionCache.set(batch[j], ko);
      result.set(batch[j], ko);
    }
  }

  return result;
}
