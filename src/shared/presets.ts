// TagOrganizer 분류 체계 기반 초경량 프리셋 매칭·의미 정렬 유틸리티
// (tagorg-core.js 의존성이 없어 Content Script에도 가볍게 번들할 수 있다.)
import { EXTRACTION_PRESET_MAP, SEMANTIC_LAYOUT_SECTION_ORDER } from './constants';
import type {
  ExtractionPresetId,
  FormatSettings,
  SemanticLayoutSectionId,
  SemanticMainCategory,
  TagCategory,
  TagClassificationMap,
  TagItem,
  TagSemanticInfo,
} from './types';

const VALID_MAIN_CATEGORIES = new Set<SemanticMainCategory>([
  'subject',
  'body',
  'clothes',
  'object',
  'composition',
  'action',
  'effect',
  'background',
  'style',
  'series',
  'meta',
  'text',
  'etc',
  'unknown',
]);

/**
 * TagOrganizer 기본 레이아웃(layouts.default.sections) 기준 세부 출력 순서.
 * 줄바꿈 ON/OFF 전환 시에도 태그 순서가 일관되게 유지된다.
 * (인원→캐릭터·종족·작품→스타일→구도→시선→행동→의상→신체→표정→눈→머리카락→사물·풍경→이펙트→배경→메타·텍스트→미분류)
 */
const SEMANTIC_PRIMARY_ORDER: readonly string[] = [
  // count
  'subject/count',
  // character (종족 → 캐릭터 → 작품)
  'subject/species',
  'subject/character',
  'subject',
  'series',
  // style
  'style/artist',
  'style/medium',
  'style/art_style',
  'style/color',
  'style',
  // composition
  'composition/framing',
  'composition/angle',
  'composition/focus',
  'composition/format',
  'composition',
  // gaze
  'action/gaze',
  // action (except gaze, expression)
  'action/posture',
  'action/gesture',
  'action/activity',
  'action/holding',
  'action/interaction',
  'action/sexual',
  'action',
  // clothes (except hair_acc)
  'clothes/headwear',
  'clothes/onepiece',
  'clothes/outer',
  'clothes/top',
  'clothes/bottom',
  'clothes/underwear',
  'clothes/legwear',
  'clothes/footwear',
  'clothes/handwear',
  'clothes/accessory',
  'clothes/detail',
  'clothes/state',
  'clothes',
  // body (except hair, eyes)
  'body/face',
  'body/skin',
  'body/torso',
  'body/lower',
  'body/limbs',
  'body/features',
  'body',
  // expression
  'action/expression',
  // eyes
  'body/eyes',
  // hair (body/hair + clothes/hair_acc)
  'body/hair',
  'clothes/hair_acc',
  // object (+ background/scenery)
  'object/weapon',
  'object/prop',
  'object/food',
  'object/animal',
  'object/vehicle',
  'object/nature',
  'object/fluid',
  'object/symbol',
  'object',
  'background/scenery',
  // effect
  'effect/lighting',
  'effect/atmosphere',
  'effect/lens',
  'effect/motion',
  'effect',
  // background (except scenery)
  'background/bg_type',
  'background/location',
  'background/time',
  'background',
  // meta & text
  'meta/quality',
  'meta/aesthetic',
  'meta/date',
  'meta/rating_tag',
  'meta/genre',
  'meta/technical',
  'meta',
  'text/mark',
  'text/in_image',
  'text',
  // rest
  'etc',
  'unknown',
];

const SEMANTIC_LAYOUT_SECTION_RANK = new Map<SemanticLayoutSectionId, number>(
  SEMANTIC_LAYOUT_SECTION_ORDER.map((id, idx) => [id, idx]),
);

const SEMANTIC_PRIMARY_RANK = new Map<string, number>(
  SEMANTIC_PRIMARY_ORDER.map((key, idx) => [key, idx]),
);

const SEMANTIC_MAIN_FALLBACK_RANK: Record<SemanticMainCategory, number> = {
  subject: SEMANTIC_PRIMARY_RANK.get('subject') ?? 10,
  series: SEMANTIC_PRIMARY_RANK.get('series') ?? 11,
  style: SEMANTIC_PRIMARY_RANK.get('style') ?? 15,
  composition: SEMANTIC_PRIMARY_RANK.get('composition') ?? 20,
  action: SEMANTIC_PRIMARY_RANK.get('action') ?? 30,
  body: SEMANTIC_PRIMARY_RANK.get('body') ?? 40,
  clothes: SEMANTIC_PRIMARY_RANK.get('clothes') ?? 60,
  object: SEMANTIC_PRIMARY_RANK.get('object') ?? 70,
  effect: SEMANTIC_PRIMARY_RANK.get('effect') ?? 80,
  background: SEMANTIC_PRIMARY_RANK.get('background') ?? 90,
  meta: SEMANTIC_PRIMARY_RANK.get('meta') ?? 100,
  text: SEMANTIC_PRIMARY_RANK.get('text') ?? 105,
  etc: SEMANTIC_PRIMARY_RANK.get('etc') ?? 110,
  unknown: SEMANTIC_PRIMARY_RANK.get('unknown') ?? 111,
};

export function createEmptyClassificationMap(): TagClassificationMap {
  return Object.create(null) as TagClassificationMap;
}

/** 카테고리와 정규화 태그명을 결합한 안전한 캐시 키 (프로토타입 키·카테고리 충돌 방지) */
export function makeClassificationKey(category: TagCategory, normalizedName: string): string {
  return `${category}:${normalizedName}`;
}

export function lookupClassification(
  map: TagClassificationMap | undefined,
  category: TagCategory,
  normalizedName: string,
): TagSemanticInfo | undefined {
  if (!map) return undefined;
  const typedKey = makeClassificationKey(category, normalizedName);
  if (Object.prototype.hasOwnProperty.call(map, typedKey)) {
    return map[typedKey];
  }
  if (Object.prototype.hasOwnProperty.call(map, normalizedName)) {
    return map[normalizedName];
  }
  return undefined;
}

export function hasClassification(
  map: TagClassificationMap | undefined,
  category: TagCategory,
  normalizedName: string,
): boolean {
  return lookupClassification(map, category, normalizedName) !== undefined;
}

export function isValidExtractionPreset(value: unknown): value is ExtractionPresetId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(EXTRACTION_PRESET_MAP, value)
  );
}

export function getPresetLabel(id: ExtractionPresetId): string {
  return Object.prototype.hasOwnProperty.call(EXTRACTION_PRESET_MAP, id)
    ? EXTRACTION_PRESET_MAP[id].label
    : EXTRACTION_PRESET_MAP['character-design'].label;
}

export function toSemanticMain(primary: string): SemanticMainCategory {
  const main = primary.split('/')[0] as SemanticMainCategory;
  return VALID_MAIN_CATEGORIES.has(main) ? main : 'unknown';
}

/** 팩 미로드 시 Booru 1차 카테고리만으로 만드는 안전 폴백 분류 */
export function fallbackClassifyTag(category: TagCategory): TagSemanticInfo {
  switch (category) {
    case 'artist':
      return { primary: 'style/artist', main: 'style' };
    case 'copyright':
      return { primary: 'series', main: 'series' };
    case 'character':
      return { primary: 'subject/character', main: 'subject' };
    case 'meta':
      return { primary: 'meta/technical', main: 'meta' };
    case 'rating':
      return { primary: 'meta/rating_tag', main: 'meta' };
    default:
      return { primary: 'unknown', main: 'unknown' };
  }
}

export function getSemanticRank(primary: string): number {
  const exact = SEMANTIC_PRIMARY_RANK.get(primary);
  if (exact !== undefined) return exact;
  return SEMANTIC_MAIN_FALLBACK_RANK[toSemanticMain(primary)] ?? 999;
}

function isPrimaryOrSub(primary: string, main: SemanticMainCategory): boolean {
  return primary === main || primary.startsWith(`${main}/`);
}

/**
 * TagOrganizer 기본 레이아웃(layouts.default.sections) 기준 세부 섹션을 반환한다.
 * - first-match 규칙으로 의상/신체/눈/머리카락(+머리장식)/표정/시선 등을 세분화한다.
 */
export function resolveSemanticLayoutSection(primary: string): SemanticLayoutSectionId {
  if (primary === 'subject/count') return 'count';
  if (isPrimaryOrSub(primary, 'subject') || isPrimaryOrSub(primary, 'series')) return 'character';
  if (isPrimaryOrSub(primary, 'style')) return 'style';
  if (isPrimaryOrSub(primary, 'composition')) return 'composition';
  if (primary === 'action/gaze') return 'gaze';
  if (isPrimaryOrSub(primary, 'action') && primary !== 'action/expression') return 'action';
  if (isPrimaryOrSub(primary, 'clothes') && primary !== 'clothes/hair_acc') return 'clothes';
  if (isPrimaryOrSub(primary, 'body') && primary !== 'body/hair' && primary !== 'body/eyes') {
    return 'body';
  }
  if (primary === 'action/expression') return 'expression';
  if (primary === 'body/eyes') return 'eyes';
  if (primary === 'body/hair' || primary === 'clothes/hair_acc') return 'hair';
  if (isPrimaryOrSub(primary, 'object') || primary === 'background/scenery') return 'object';
  if (isPrimaryOrSub(primary, 'effect')) return 'effect';
  if (isPrimaryOrSub(primary, 'background')) return 'background';
  if (isPrimaryOrSub(primary, 'meta') || isPrimaryOrSub(primary, 'text')) return 'meta';
  return 'rest';
}

export function getSemanticLayoutRank(section: SemanticLayoutSectionId): number {
  return SEMANTIC_LAYOUT_SECTION_RANK.get(section) ?? 999;
}

/**
 * 표시와 복사가 동일한 규칙으로 태그의 시맨틱 분류를 결정한다.
 * - packAvailable === false(팩 미탑재 확정)일 때만 undefined를 반환해 general 폴백을 허용한다.
 * - 그 외 시맨틱 모드에서 아직 분류 맵에 없는 태그는 fallbackClassifyTag(unknown/1차 카테고리)로 처리해
 *   화면(제외됨)과 복사 결과가 절대 어긋나지 않게 한다.
 */
export function resolveSemanticForPreset(
  tag: Pick<TagItem, 'category'>,
  classifications: TagClassificationMap | undefined,
  normalizedName: string,
  packAvailable: boolean,
): TagSemanticInfo | undefined {
  if (!packAvailable) return undefined;
  return lookupClassification(classifications, tag.category, normalizedName) ?? fallbackClassifyTag(tag.category);
}

/**
 * 단일 태그가 현재 추출 프리셋 규칙을 통과하는지 판정한다.
 * - `semantic`이 undefined면 팩 미탑재 확정 폴백 모드로 동작한다.
 */
export function matchesExtractionPreset(
  tag: Pick<TagItem, 'category'>,
  semantic: TagSemanticInfo | undefined,
  settings: Pick<
    FormatSettings,
    'extractionPreset' | 'includeDesignProps' | 'enabledCategories'
  >,
): boolean {
  const preset = settings.extractionPreset;

  if (preset === 'raw-all') {
    return Boolean(settings.enabledCategories[tag.category]);
  }

  // 팩이 없는 환경의 안전 폴백: Booru 1차 카테고리 기준 최소 보호
  if (!semantic) {
    return tag.category === 'general';
  }

  const primary = semantic.primary;

  if (preset === 'character-design') {
    if (
      isPrimaryOrSub(primary, 'body') ||
      isPrimaryOrSub(primary, 'clothes') ||
      primary === 'subject/species'
    ) {
      return true;
    }
    if (
      settings.includeDesignProps &&
      (primary === 'object/weapon' || primary === 'object/prop')
    ) {
      return true;
    }
    return false;
  }

  if (preset === 'full-scene') {
    if (
      tag.category === 'artist' ||
      tag.category === 'copyright' ||
      tag.category === 'character' ||
      tag.category === 'meta' ||
      tag.category === 'rating'
    ) {
      return false;
    }
    if (
      isPrimaryOrSub(primary, 'meta') ||
      isPrimaryOrSub(primary, 'text') ||
      isPrimaryOrSub(primary, 'style') ||
      primary === 'subject/character' ||
      isPrimaryOrSub(primary, 'series')
    ) {
      return false;
    }
    return true;
  }

  if (preset === 'pose-composition') {
    return (
      primary === 'subject/count' ||
      isPrimaryOrSub(primary, 'composition') ||
      isPrimaryOrSub(primary, 'action') ||
      isPrimaryOrSub(primary, 'background') ||
      isPrimaryOrSub(primary, 'effect')
    );
  }

  return true;
}

/** TagOrganizer 기본 레이아웃 섹션 순서 우선, 동일 분류 내에서는 AI 신뢰도 내림차순 → 알파벳 순 정렬 */
export function sortTagsBySemanticOrder(
  tags: readonly TagItem[],
  classifications: TagClassificationMap,
  normalizeFn: (name: string) => string,
): TagItem[] {
  return [...tags].sort((a, b) => {
    const infoA =
      lookupClassification(classifications, a.category, normalizeFn(a.name)) ??
      fallbackClassifyTag(a.category);
    const infoB =
      lookupClassification(classifications, b.category, normalizeFn(b.name)) ??
      fallbackClassifyTag(b.category);
    const secDiff =
      getSemanticLayoutRank(resolveSemanticLayoutSection(infoA.primary)) -
      getSemanticLayoutRank(resolveSemanticLayoutSection(infoB.primary));
    if (secDiff !== 0) return secDiff;
    const rankDiff = getSemanticRank(infoA.primary) - getSemanticRank(infoB.primary);
    if (rankDiff !== 0) return rankDiff;
    if (a.confidence !== undefined && b.confidence !== undefined) {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    }
    return a.name.localeCompare(b.name);
  });
}
