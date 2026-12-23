import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  CATEGORY_RGB,
  KAOMOJI_TAGS,
  SEMANTIC_LAYOUT_SECTION_COLORS,
  SEMANTIC_LAYOUT_SECTION_LABELS,
  SEMANTIC_LAYOUT_SECTION_RGB,
  VLM_WEIGHT_DEFAULT,
  VLM_WEIGHT_MAX,
  VLM_WEIGHT_MIN,
} from './constants';
import {
  fallbackClassifyTag,
  lookupClassification,
  matchesExtractionPreset,
  resolveSemanticForPreset,
  resolveSemanticLayoutSection,
  sortTagsBySemanticOrder,
} from './presets';
import type {
  CompareResult,
  FormatSettings,
  SemanticLayoutSectionId,
  TagCategory,
  TagClassificationMap,
  TagItem,
  VlmLineBreakMode,
} from './types';

/** 개별 가중치 오버라이드를 가질 수 있는 VLM 보강 출력 입력 항목 */
export interface WeightedVlmEntry {
  text: string;
  /** 미지정/null이면 전체 가중치를 상속하며, 지정 시 전체 가중치를 대체(오버라이드)한다 */
  weight?: number | null;
}

/** 연속 동일 가중치 병합 및 문법 래핑까지 완료된 VLM 출력 세그먼트 */
export interface VlmOutputSegment {
  /** 이 세그먼트의 유효 가중치 (0.1~2.0) */
  weight: number;
  /** 하나 이상의 항목이 전체 가중치와 다른 개별 오버라이드를 가지는지 여부 */
  isOverride: boolean;
  /** 이 세그먼트에 포함된 항목 개수 */
  count: number;
  /** 가중치 문법이 적용된 최종 출력 문자열 (구분 쉼표 제외) */
  text: string;
}

export interface CopyOutputGroup {
  /** 그룹 식별자 (시맨틱 모드: SemanticLayoutSectionId, raw-all/폴백: TagCategory) */
  id: string;
  /** 화면 툴팁·접근성 표시용 그룹명 */
  label: string;
  /** 대표 HEX 색상 */
  color: string;
  /** CSS rgba() 틴트용 "r, g, b" 문자열 */
  rgb: string;
  /** 최종 포맷이 적용된 태그 문자열 목록 */
  formattedTags: string[];
  /** 원본 TagItem 목록 */
  tags: TagItem[];
}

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

/** 복사 대상 태그를 카테고리/세부 섹션별 출력 그룹으로 묶어 반환 (줄바꿈·색상 하이라이트 단일 출처) */
export function buildCopyGroups(
  tags: readonly TagItem[],
  settings: FormatSettings,
  disabledNames: ReadonlySet<string>,
  options?: CopyFilterOptions,
): CopyOutputGroup[] {
  const selected = filterTagsForCopy(tags, settings, disabledNames, options);
  if (selected.length === 0) return [];

  const classifications = options?.classifications;
  const hasClassifications =
    classifications !== undefined && Object.keys(classifications).length > 0;
  const packAvailable = options?.packAvailable ?? hasClassifications;
  const useSemanticGroups =
    settings.extractionPreset !== 'raw-all' && packAvailable && classifications !== undefined;

  const groups: CopyOutputGroup[] = [];
  const byId = new Map<string, CopyOutputGroup>();

  for (const tag of selected) {
    let id: string;
    let label: string;
    let color: string;
    let rgb: string;

    if (useSemanticGroups) {
      const norm = normalizeTagName(tag.name);
      const info =
        lookupClassification(classifications, tag.category, norm) ??
        fallbackClassifyTag(tag.category);
      const sec: SemanticLayoutSectionId = resolveSemanticLayoutSection(info.primary);
      id = sec;
      label = SEMANTIC_LAYOUT_SECTION_LABELS[sec];
      color = SEMANTIC_LAYOUT_SECTION_COLORS[sec];
      rgb = SEMANTIC_LAYOUT_SECTION_RGB[sec];
    } else {
      const cat = tag.category;
      id = cat;
      label = CATEGORY_LABELS[cat];
      color = CATEGORY_COLORS[cat];
      rgb = CATEGORY_RGB[cat];
    }

    let grp = byId.get(id);
    if (!grp) {
      grp = { id, label, color, rgb, formattedTags: [], tags: [] };
      byId.set(id, grp);
      groups.push(grp);
    }
    grp.tags.push(tag);
    grp.formattedTags.push(formatSingleTag(tag.name, settings));
  }

  return groups;
}

/** 출력 그룹 배열을 설정(쉼표 구분 · 마지막 쉼표 · 카테고리별 줄바꿈)에 맞춰 최종 문자열로 직렬화 */
export function formatCopyGroupsToText(
  groups: readonly CopyOutputGroup[],
  settings: Pick<FormatSettings, 'separator' | 'trailingComma' | 'lineBreakByCategory'>,
): string {
  if (groups.length === 0) return '';

  const isComma = settings.separator === 'comma';
  const tagJoiner = isComma ? ', ' : ' ';
  const trailing = isComma && settings.trailingComma ? ',' : '';

  if (settings.lineBreakByCategory) {
    const lines = groups.map((g) => g.formattedTags.join(tagJoiner)).filter(Boolean);
    if (lines.length === 0) return '';
    // 줄바꿈 모드에서 쉼표 구분이 켜져 있으면 중간 줄 끝에도 ','를 붙여 다음 줄 첫 태그와 합쳐지지 않게 보장
    const lineJoiner = isComma ? ',\n' : '\n';
    return `${lines.join(lineJoiner)}${trailing}`;
  }

  const allTags = groups.flatMap((g) => g.formattedTags);
  if (allTags.length === 0) return '';
  return `${allTags.join(tagJoiner)}${trailing}`;
}

/** 최종 복사 문자열 생성 */
export function buildCopyText(
  tags: readonly TagItem[],
  settings: FormatSettings,
  disabledNames: ReadonlySet<string>,
  options?: CopyFilterOptions,
): string {
  const groups = buildCopyGroups(tags, settings, disabledNames, options);
  return formatCopyGroupsToText(groups, settings);
}

/** VLM 자연어 보강 단일 항목을 출력 문법(괄호 이스케이프·문체)에 맞춰 포맷팅 */
export function formatVlmDetailText(
  rawText: string,
  opts: Pick<FormatSettings, 'escapeParens'>,
  style: 'phrases' | 'sentences',
): string {
  let out = rawText.trim().replace(/\s+/g, ' ');
  if (!out) return '';
  if (style === 'phrases') {
    out = out.replace(/[.,;:\s]+$/g, '').trim();
  } else {
    out = out.replace(/[,;:\s]+$/g, '').trim();
    if (out && !/[.!?]$/.test(out)) {
      out = `${out}.`;
    }
  }
  if (opts.escapeParens) {
    out = out.replace(/(?<!\\)([()])/g, '\\$1');
  }
  return out;
}

/** VLM 전체 가중치를 0.1 단위 [0.1, 2.0] 범위로 정규화한다 (부동소수점 오차 제거). */
export function normalizeVlmWeight(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return VLM_WEIGHT_DEFAULT;
  const clamped = Math.min(VLM_WEIGHT_MAX, Math.max(VLM_WEIGHT_MIN, num));
  return Math.round(clamped * 10) / 10;
}

/** UI·프롬프트 표기용 1자리 소수 문자열 (예: "0.7", "1.0", "1.2") */
export function formatVlmWeightValue(weight: number): string {
  return normalizeVlmWeight(weight).toFixed(1);
}

/** 개별 항목 가중치와 전체 가중치를 합성해 유효 가중치·오버라이드 여부를 산출한다 (이중 중첩 금지). */
export function resolveEffectiveVlmWeight(
  itemWeight: number | null | undefined,
  globalWeight: number = VLM_WEIGHT_DEFAULT,
): { weight: number; isOverride: boolean } {
  const base = normalizeVlmWeight(globalWeight);
  if (itemWeight === null || itemWeight === undefined) {
    return { weight: base, isOverride: false };
  }
  const normalized = normalizeVlmWeight(itemWeight);
  return {
    weight: normalized,
    isOverride: normalized !== base,
  };
}

function wrapVlmSegmentText(
  body: string,
  weight: number,
  escapeParens: boolean,
): string {
  const normalized = normalizeVlmWeight(weight);
  if (normalized === VLM_WEIGHT_DEFAULT) {
    return body;
  }
  const weightLabel = normalized.toFixed(1);
  if (escapeParens) {
    return `(${body}:${weightLabel})`;
  }
  return `${weightLabel}::${body} ::`;
}

/**
 * VLM 자연어 보강 항목 목록을 유효 가중치·줄바꿈 정책('block' | 'weight' | 'sentence')에 따라
 * 연속 동일 가중치 병합 및 NAI/로컬 문법 래핑까지 완료된 세그먼트 배열로 변환한다.
 */
export function buildVlmOutputSegments(
  vlmDetails: readonly (string | WeightedVlmEntry)[],
  settings: Pick<FormatSettings, 'separator' | 'escapeParens'>,
  vlmStyle: 'phrases' | 'sentences',
  globalWeight: number = VLM_WEIGHT_DEFAULT,
  lineBreakMode: VlmLineBreakMode = 'weight',
): VlmOutputSegment[] {
  const normalizedItems: Array<{ text: string; weight: number; isOverride: boolean }> = [];
  for (const raw of vlmDetails) {
    const rawText = typeof raw === 'string' ? raw : raw.text;
    const formatted = formatVlmDetailText(rawText, settings, vlmStyle);
    if (!formatted) continue;
    const rawWeight = typeof raw === 'string' ? null : raw.weight;
    const resolved = resolveEffectiveVlmWeight(rawWeight, globalWeight);
    normalizedItems.push({
      text: formatted,
      weight: resolved.weight,
      isOverride: resolved.isOverride,
    });
  }

  if (normalizedItems.length === 0) return [];

  const isComma = settings.separator === 'comma';
  const itemJoiner = vlmStyle === 'sentences' ? ' ' : isComma ? ', ' : ' ';

  if (lineBreakMode === 'sentence') {
    return normalizedItems.map((it) => ({
      weight: it.weight,
      isOverride: it.isOverride,
      count: 1,
      text: wrapVlmSegmentText(it.text, it.weight, settings.escapeParens),
    }));
  }

  // 'weight' 및 'block' 모드에서는 인접한 동일 유효 가중치 항목을 하나의 블록으로 자동 병합한다
  const grouped: Array<{ weight: number; isOverride: boolean; texts: string[] }> = [];
  for (const it of normalizedItems) {
    const last = grouped[grouped.length - 1];
    if (last && last.weight === it.weight) {
      last.texts.push(it.text);
      last.isOverride = last.isOverride || it.isOverride;
    } else {
      grouped.push({
        weight: it.weight,
        isOverride: it.isOverride,
        texts: [it.text],
      });
    }
  }

  return grouped.map((grp) => ({
    weight: grp.weight,
    isOverride: grp.isOverride,
    count: grp.texts.length,
    text: wrapVlmSegmentText(grp.texts.join(itemJoiner), grp.weight, settings.escapeParens),
  }));
}

/** 활성화된 VLM 자연어 보강 항목만 문자열로 직렬화 (개별/전체 가중치 · 줄바꿈 정책 · NAI/로컬 문법 적용) */
export function buildVlmOnlyCopyText(
  vlmDetails: readonly (string | WeightedVlmEntry)[],
  settings: Pick<FormatSettings, 'separator' | 'trailingComma' | 'escapeParens'>,
  vlmStyle: 'phrases' | 'sentences',
  vlmWeight: number = VLM_WEIGHT_DEFAULT,
  lineBreakMode: VlmLineBreakMode = 'weight',
): string {
  const segments = buildVlmOutputSegments(
    vlmDetails,
    settings,
    vlmStyle,
    vlmWeight,
    lineBreakMode,
  );
  if (segments.length === 0) return '';

  const isComma = settings.separator === 'comma';
  const isPhrases = vlmStyle === 'phrases';
  const trailing = isPhrases && isComma && settings.trailingComma ? ',' : '';

  if (lineBreakMode === 'block') {
    const segJoiner = isPhrases && isComma ? ', ' : ' ';
    return `${segments.map((s) => s.text).join(segJoiner)}${trailing}`;
  }

  const lineJoiner = isPhrases && isComma ? ',\n' : '\n';
  return `${segments.map((s) => s.text).join(lineJoiner)}${trailing}`;
}

/**
 * 기존 태그 그룹 + 활성화된 VLM 자연어 보강 항목을 NAI V5 하이브리드 형식으로 결합한다.
 * VLM 항목이 없으면 기존 formatCopyGroupsToText와 완전히 동일한 문자열을 반환한다.
 */
export function buildCombinedCopyText(
  groups: readonly CopyOutputGroup[],
  vlmDetails: readonly (string | WeightedVlmEntry)[],
  settings: Pick<
    FormatSettings,
    'separator' | 'trailingComma' | 'lineBreakByCategory' | 'escapeParens'
  >,
  vlmStyle: 'phrases' | 'sentences',
  vlmWeight: number = VLM_WEIGHT_DEFAULT,
  lineBreakMode: VlmLineBreakMode = 'weight',
): string {
  // 카테고리 줄바꿈이 OFF이면 V5 문장도 줄바꿈 없이 한 줄로 이어서 출력한다
  const effectiveLineBreak: VlmLineBreakMode = settings.lineBreakByCategory
    ? lineBreakMode
    : 'block';
  const vlmBlock = buildVlmOnlyCopyText(
    vlmDetails,
    settings,
    vlmStyle,
    vlmWeight,
    effectiveLineBreak,
  );
  if (!vlmBlock) {
    return formatCopyGroupsToText(groups, settings);
  }
  if (groups.length === 0) {
    return vlmBlock;
  }

  const isComma = settings.separator === 'comma';
  const tagJoiner = isComma ? ', ' : ' ';

  if (settings.lineBreakByCategory) {
    const tagLines = groups.map((g) => g.formattedTags.join(tagJoiner)).filter(Boolean);
    if (tagLines.length === 0) return vlmBlock;
    const lineJoiner = isComma ? ',\n' : '\n';
    const tagPart = tagLines.join(lineJoiner);
    return `${tagPart}${lineJoiner}${vlmBlock}`;
  }

  const allTags = groups.flatMap((g) => g.formattedTags);
  if (allTags.length === 0) return vlmBlock;
  const tagPart = allTags.join(tagJoiner);
  return `${tagPart}${tagJoiner}${vlmBlock}`;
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
