import { CATEGORY_ORDER, KAOMOJI_TAGS } from './constants';
import {
  matchesExtractionPreset,
  resolveSemanticForPreset,
  sortTagsBySemanticOrder,
} from './presets';
import type {
  CompareResult,
  FormatSettings,
  TagCategory,
  TagClassificationMap,
  TagItem,
} from './types';

export interface CopyFilterOptions {
  /** TagOrganizer 시맨틱 분류 맵 (미전달 시 안전 폴백 또는 raw-all 동작) */
  classifications?: TagClassificationMap;
  /** 팩 사용 가능 여부 (명시하지 않으면 classifications 비어있지 않을 때 true로 간주) */
  packAvailable?: boolean;
  /** 프리셋 제외 규칙을 덮어써 예외 포함할 정규화 태그명 집합 */
  includedNames?: ReadonlySet<string>;
}

/** 태그명을 비교·저장용 정규형(밑줄 구분)으로 통일 */
export function normalizeTagName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, '_');
  if (KAOMOJI_TAGS.has(trimmed)) return trimmed;
  return trimmed.toLowerCase();
}

/** 단일 태그를 복사 설정에 맞춰 포맷팅 */
export function formatSingleTag(
  name: string,
  opts: Pick<FormatSettings, 'replaceUnderscores' | 'escapeParens'>,
): string {
  let out = name.trim();
  if (opts.replaceUnderscores && !KAOMOJI_TAGS.has(out)) {
    out = out.replace(/_/g, ' ');
  }
  if (opts.escapeParens) {
    // 이미 이스케이프된 괄호는 중복 이스케이프하지 않는다.
    out = out.replace(/(?<!\\)([()])/g, '\\$1');
  }
  return out;
}

/** 블랙리스트 항목을 정규화된 Set으로 변환 */
export function buildBlacklistSet(blacklist: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const raw of blacklist) {
    const norm = normalizeTagName(raw);
    if (norm) set.add(norm);
  }
  return set;
}

/** AI 추론 태그의 카테고리별 임계값 통과 여부 확인 */
export function passesThreshold(
  tag: TagItem,
  settings: Pick<FormatSettings, 'generalThreshold' | 'characterThreshold'>,
): boolean {
  if (tag.confidence === undefined) return true;
  if (tag.category === 'rating') return true;
  if (tag.category === 'character') {
    return tag.confidence >= settings.characterThreshold;
  }
  return tag.confidence >= settings.generalThreshold;
}

/**
 * 화면 표시용 필터 (임계값 + rating은 최고 확률 1개만 유지, 카테고리/개별 토글은 UI 표시를 위해 유지)
 */
export function selectDisplayTags(
  tags: readonly TagItem[],
  settings: Pick<FormatSettings, 'generalThreshold' | 'characterThreshold'>,
): TagItem[] {
  const result: TagItem[] = [];
  let topRating: TagItem | null = null;

  for (const tag of tags) {
    if (tag.category === 'rating' && tag.confidence !== undefined) {
      if (!topRating || tag.confidence > (topRating.confidence ?? -1)) {
        topRating = tag;
      }
      continue;
    }
    if (passesThreshold(tag, settings)) {
      result.push(tag);
    }
  }

  if (topRating) {
    result.push(topRating);
  }

  return sortTagsByCategoryAndScore(result);
}

/** 카테고리 순서 우선, 같은 카테고리 내에서는 신뢰도 내림차순 → 알파벳 순 정렬 */
export function sortTagsByCategoryAndScore(tags: readonly TagItem[]): TagItem[] {
  const orderMap = new Map<TagCategory, number>(
    CATEGORY_ORDER.map((cat, idx) => [cat, idx]),
  );
  return [...tags].sort((a, b) => {
    const catDiff = (orderMap.get(a.category) ?? 99) - (orderMap.get(b.category) ?? 99);
    if (catDiff !== 0) return catDiff;
    if (a.confidence !== undefined && b.confidence !== undefined) {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * 복사 대상 최종 태그 목록 (프리셋/카테고리 필터 + 블랙리스트 + 사용자 개별 해제/예외 포함 + 의미 정렬 적용)
 */
export function filterTagsForCopy(
  tags: readonly TagItem[],
  settings: FormatSettings,
  disabledNames: ReadonlySet<string>,
  options?: CopyFilterOptions,
): TagItem[] {
  const display = selectDisplayTags(tags, settings);
  const blacklistSet = buildBlacklistSet(settings.blacklist);
  const classifications = options?.classifications;
  const includedNames = options?.includedNames;
  const hasClassifications =
    classifications !== undefined && Object.keys(classifications).length > 0;
  const packAvailable = options?.packAvailable ?? hasClassifications;
  const seen = new Set<string>();
  const filtered: TagItem[] = [];

  for (const tag of display) {
    const norm = normalizeTagName(tag.name);
    if (blacklistSet.has(norm)) continue;
    if (disabledNames.has(norm)) continue;
    if (seen.has(norm)) continue;

    const isForcedInclude = Boolean(includedNames?.has(norm));
    if (!isForcedInclude) {
      const semantic = resolveSemanticForPreset(tag, classifications, norm, packAvailable);
      if (!matchesExtractionPreset(tag, semantic, settings)) {
        continue;
      }
    }

    seen.add(norm);
    filtered.push(tag);
  }

  if (settings.extractionPreset !== 'raw-all' && packAvailable && classifications) {
    return sortTagsBySemanticOrder(filtered, classifications, normalizeTagName);
  }

  return filtered;
}

/** 최종 복사 문자열 생성 */
export function buildCopyText(
  tags: readonly TagItem[],
  settings: FormatSettings,
  disabledNames: ReadonlySet<string>,
  options?: CopyFilterOptions,
): string {
  const selected = filterTagsForCopy(tags, settings, disabledNames, options);
  const formatted = selected.map((tag) => formatSingleTag(tag.name, settings));
  return formatted.join(settings.separator === 'comma' ? ', ' : ' ');
}

/** Booru 원본 태그와 AI 추론 태그를 비교해 일치/원본전용/AI전용/합집합 산출 */
export function compareBooruAndAiTags(
  booruTags: readonly TagItem[],
  aiTags: readonly TagItem[],
): CompareResult {
  const booruMap = new Map<string, TagItem>();
  for (const t of booruTags) {
    const key = normalizeTagName(t.name);
    if (!booruMap.has(key)) booruMap.set(key, { ...t, name: key, source: 'booru' });
  }

  const aiMap = new Map<string, TagItem>();
  for (const t of aiTags) {
    const key = normalizeTagName(t.name);
    if (!aiMap.has(key)) aiMap.set(key, { ...t, name: key, source: 'ai' });
  }

  const both: TagItem[] = [];
  const booruOnly: TagItem[] = [];
  const aiOnly: TagItem[] = [];

  for (const [key, bTag] of booruMap.entries()) {
    const aTag = aiMap.get(key);
    if (aTag) {
      both.push({
        name: key,
        category: bTag.category,
        confidence: aTag.confidence,
        source: 'both',
      });
    } else {
      booruOnly.push(bTag);
    }
  }

  for (const [key, aTag] of aiMap.entries()) {
    if (!booruMap.has(key)) {
      aiOnly.push(aTag);
    }
  }

  const union = sortTagsByCategoryAndScore([...both, ...booruOnly, ...aiOnly]);
  return {
    both: sortTagsByCategoryAndScore(both),
    booruOnly: sortTagsByCategoryAndScore(booruOnly),
    aiOnly: sortTagsByCategoryAndScore(aiOnly),
    union,
  };
}

/** 쉼표 또는 줄바꿈으로 입력된 블랙리스트 문자열을 정리된 배열로 파싱 */
export function parseBlacklistInput(text: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of text.split(/[,\r\n]+/)) {
    const norm = normalizeTagName(part);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      list.push(norm);
    }
  }
  return list;
}
