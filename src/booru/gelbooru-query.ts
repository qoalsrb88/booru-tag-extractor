/**
 * Gelbooru 검색 쿼리 순수 파서 · 편집기 · 직렬화 모듈 (DOM 비의존)
 *
 * - 사용자가 입력한 일반 태그, 괄호 태그, 와일드카드, `{ tag1 ~ tag2 }` OR 그룹을 손상 없이 보존한다.
 * - 등급(`rating:`), 정렬(`sort:`), 점수(`score:`), 실전 3종(`animated`/`ai-generated`/`highres`)을
 *   구조화된 상태로 관리하고, 출력 시 모호함 없는 공식 Gelbooru 문법(풀네임)으로 직렬화한다.
 */

export type GelbooruRating = 'general' | 'sensitive' | 'questionable' | 'explicit';

export type TriFilterState = 'off' | 'include' | 'exclude';

export type GelbooruSortKey =
  | ''
  | 'score:desc'
  | 'score:asc'
  | 'id:asc'
  | 'updated:desc'
  | 'random'
  | 'width:desc'
  | 'height:desc';

export type GelbooruScorePreset = '' | '>=10' | '>=50' | '>=100';

export type GelbooruQuickTagId = 'animated' | 'ai-generated' | 'highres';

export interface GelbooruQueryState {
  /** 퀵 바가 관리하지 않는 일반 태그 · 괄호 태그 · `{ ~ }` OR 그룹 등 */
  baseTokens: string[];
  /** 등급 4종 상태 (include는 최대 1개 불변식 유지) */
  ratings: Record<GelbooruRating, TriFilterState>;
  /** 정렬 프리셋 ('' = 최신순 기본) */
  sort: GelbooruSortKey;
  /** 프리셋 외 또는 복수 정렬 원문 토큰 보존 */
  customSorts: string[];
  /** 점수 프리셋 ('' = 점수 전체) */
  score: GelbooruScorePreset;
  /** 프리셋 외 또는 복수 점수 범위 원문 토큰 보존 (예: score:>=10 score:<=100) */
  customScores: string[];
  /** 실전 3종 필터 태그 상태 */
  quickTags: Record<GelbooruQuickTagId, TriFilterState>;
}

export const GELBOORU_RATINGS: readonly GelbooruRating[] = [
  'general',
  'sensitive',
  'questionable',
  'explicit',
] as const;

export const GELBOORU_RATING_META: Record<
  GelbooruRating,
  { short: string; labelKo: string; token: string }
> = {
  general: { short: 'G', labelKo: 'General (전연령)', token: 'rating:general' },
  sensitive: { short: 'S', labelKo: 'Sensitive (민감)', token: 'rating:sensitive' },
  questionable: { short: 'Q', labelKo: 'Questionable (주의)', token: 'rating:questionable' },
  explicit: { short: 'E', labelKo: 'Explicit (성인)', token: 'rating:explicit' },
};

export const GELBOORU_SORT_OPTIONS: readonly {
  value: GelbooruSortKey;
  label: string;
  token: string;
}[] = [
  { value: '', label: '최신순', token: '' },
  { value: 'score:desc', label: '인기순 ↓', token: 'sort:score:desc' },
  { value: 'score:asc', label: '인기낮은순 ↑', token: 'sort:score:asc' },
  { value: 'id:asc', label: '오래된순 ↑', token: 'sort:id:asc' },
  { value: 'updated:desc', label: '최근수정순', token: 'sort:updated:desc' },
  { value: 'random', label: '랜덤', token: 'sort:random' },
  { value: 'width:desc', label: '가로큰순', token: 'sort:width:desc' },
  { value: 'height:desc', label: '세로큰순', token: 'sort:height:desc' },
] as const;

export const GELBOORU_SCORE_OPTIONS: readonly {
  value: GelbooruScorePreset;
  label: string;
  token: string;
}[] = [
  { value: '', label: '점수 전체', token: '' },
  { value: '>=10', label: '점수 10+', token: 'score:>=10' },
  { value: '>=50', label: '점수 50+', token: 'score:>=50' },
  { value: '>=100', label: '점수 100+', token: 'score:>=100' },
] as const;

export const GELBOORU_QUICK_TAGS: readonly {
  id: GelbooruQuickTagId;
  label: string;
  description: string;
}[] = [
  { id: 'animated', label: '애니', description: '움직이는 이미지/GIF/영상 (animated)' },
  { id: 'ai-generated', label: 'AI', description: 'AI 생성 이미지 (ai-generated)' },
  { id: 'highres', label: '고화질', description: '고해상도 이미지 (highres)' },
] as const;

const RATING_ALIAS_MAP = new Map<string, GelbooruRating>([
  ['g', 'general'],
  ['general', 'general'],
  ['safe', 'general'],
  ['s', 'sensitive'],
  ['sensitive', 'sensitive'],
  ['q', 'questionable'],
  ['questionable', 'questionable'],
  ['e', 'explicit'],
  ['explicit', 'explicit'],
]);

const QUICK_TAG_ALIAS_MAP = new Map<string, GelbooruQuickTagId>([
  ['animated', 'animated'],
  ['ai-generated', 'ai-generated'],
  ['ai_generated', 'ai-generated'],
  ['highres', 'highres'],
]);

export function createEmptyQueryState(): GelbooruQueryState {
  return {
    baseTokens: [],
    ratings: {
      general: 'off',
      sensitive: 'off',
      questionable: 'off',
      explicit: 'off',
    },
    sort: '',
    customSorts: [],
    score: '',
    customScores: [],
    quickTags: {
      animated: 'off',
      'ai-generated': 'off',
      highres: 'off',
    },
  };
}

/**
 * `{ tag1 ~ tag2 }` 중괄호 OR 그룹을 깨지 않고 공백 단위로 토큰화한다.
 */
export function tokenizeGelbooruQuery(raw: string): string[] {
  const tokens: string[] = [];
  let buf = '';
  let braceDepth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') {
      if (braceDepth === 0 && buf.length > 0) {
        tokens.push(buf);
        buf = '';
      }
      braceDepth++;
      buf += ch;
      continue;
    }

    if (ch === '}') {
      buf += ch;
      if (braceDepth > 0) {
        braceDepth--;
        if (braceDepth === 0) {
          const trimmed = buf.trim();
          if (trimmed) tokens.push(trimmed);
          buf = '';
        }
      }
      continue;
    }

    if (braceDepth === 0 && /\s/.test(ch)) {
      if (buf.length > 0) {
        tokens.push(buf);
        buf = '';
      }
      continue;
    }

    buf += ch;
  }

  const tail = buf.trim();
  if (tail) tokens.push(tail);
  return tokens;
}

function parseRatingToken(
  token: string,
): { rating: GelbooruRating; state: 'include' | 'exclude' } | null {
  const lower = token.toLowerCase();
  const isNeg = lower.startsWith('-rating:');
  const isPos = lower.startsWith('rating:');
  if (!isNeg && !isPos) return null;

  const val = lower.slice(isNeg ? '-rating:'.length : 'rating:'.length);
  const mapped = RATING_ALIAS_MAP.get(val);
  if (!mapped) return null;
  return { rating: mapped, state: isNeg ? 'exclude' : 'include' };
}

function parseSortToken(
  token: string,
): { preset: GelbooruSortKey | null; raw: string } | null {
  const lower = token.toLowerCase();
  if (!lower.startsWith('sort:')) return null;
  const body = lower.slice('sort:'.length);
  if (!body) return null;

  switch (body) {
    case 'id':
    case 'id:desc':
      return { preset: '', raw: token };
    case 'id:asc':
      return { preset: 'id:asc', raw: token };
    case 'score':
    case 'score:desc':
      return { preset: 'score:desc', raw: token };
    case 'score:asc':
      return { preset: 'score:asc', raw: token };
    case 'updated':
    case 'updated:desc':
      return { preset: 'updated:desc', raw: token };
    case 'random':
      return { preset: 'random', raw: token };
    case 'width':
    case 'width:desc':
      return { preset: 'width:desc', raw: token };
    case 'height':
    case 'height:desc':
      return { preset: 'height:desc', raw: token };
    default:
      return { preset: null, raw: token };
  }
}

function parseScoreToken(
  token: string,
): { preset: GelbooruScorePreset | null; raw: string } | null {
  const lower = token.toLowerCase();
  if (!lower.startsWith('score:')) return null;
  const body = lower.slice('score:'.length);
  if (!body) return null;

  if (body === '>=10' || body === '>=50' || body === '>=100') {
    return { preset: body, raw: token };
  }
  return { preset: null, raw: token };
}

function parseQuickTagToken(
  token: string,
): { id: GelbooruQuickTagId; state: 'include' | 'exclude' } | null {
  const lower = token.toLowerCase();
  const isNeg = lower.startsWith('-');
  const tagName = isNeg ? lower.slice(1) : lower;
  const mapped = QUICK_TAG_ALIAS_MAP.get(tagName);
  if (!mapped) return null;
  return {
    id: mapped,
    state: isNeg ? 'exclude' : 'include',
  };
}

/**
 * Gelbooru 검색창 문자열을 구조화된 상태로 파싱한다.
 * - 복수 포함 등급이 입력된 경우에도 마지막 포함 등급 1개만 유지해 단일 포함 불변식을 지킨다.
 * - 복수 `score:` (예: `score:>=10 score:<=100`) / 복수 `sort:` 토큰은 모두 원문 배열에 보존한다.
 */
export function parseGelbooruQuery(raw: string): GelbooruQueryState {
  const state = createEmptyQueryState();
  const tokens = tokenizeGelbooruQuery(raw);

  const rawSortHits: Array<{ preset: GelbooruSortKey | null; raw: string }> = [];
  const rawScoreHits: Array<{ preset: GelbooruScorePreset | null; raw: string }> = [];

  for (const token of tokens) {
    // 중괄호 OR 그룹은 원문 그대로 보존한다
    if (token.startsWith('{')) {
      state.baseTokens.push(token);
      continue;
    }

    const ratingHit = parseRatingToken(token);
    if (ratingHit) {
      if (ratingHit.state === 'include') {
        for (const r of GELBOORU_RATINGS) {
          if (state.ratings[r] === 'include') {
            state.ratings[r] = 'off';
          }
        }
      }
      state.ratings[ratingHit.rating] = ratingHit.state;
      continue;
    }

    const sortHit = parseSortToken(token);
    if (sortHit) {
      rawSortHits.push(sortHit);
      continue;
    }

    const scoreHit = parseScoreToken(token);
    if (scoreHit) {
      rawScoreHits.push(scoreHit);
      continue;
    }

    const quickHit = parseQuickTagToken(token);
    if (quickHit) {
      state.quickTags[quickHit.id] = quickHit.state;
      continue;
    }

    state.baseTokens.push(token);
  }

  // 정렬 토큰: 단일 프리셋이면 preset으로, 그 외(비표준 또는 복수)는 customSorts로 모두 보존
  if (rawSortHits.length === 1 && rawSortHits[0].preset !== null) {
    state.sort = rawSortHits[0].preset;
  } else if (rawSortHits.length > 0) {
    state.customSorts = rawSortHits.map((h) => h.raw);
  }

  // 점수 토큰: 단일 프리셋이면 preset으로, 그 외(커스텀 또는 범위 2개+)는 customScores로 모두 보존
  if (rawScoreHits.length === 1 && rawScoreHits[0].preset !== null) {
    state.score = rawScoreHits[0].preset;
  } else if (rawScoreHits.length > 0) {
    state.customScores = rawScoreHits.map((h) => h.raw);
  }

  return state;
}

function cloneState(state: GelbooruQueryState): GelbooruQueryState {
  return {
    baseTokens: [...state.baseTokens],
    ratings: { ...state.ratings },
    sort: state.sort,
    customSorts: [...state.customSorts],
    score: state.score,
    customScores: [...state.customScores],
    quickTags: { ...state.quickTags },
  };
}

/**
 * 등급 토글:
 * - mode='cycle'(좌클릭): off -> include -> exclude -> off
 * - mode='exclude'(우클릭): off/include -> exclude, exclude -> off
 *
 * Gelbooru 공백=AND 규칙으로 인한 결과 0건 실수를 막기 위해
 * include(+)는 단일 선택으로 유지하고(다른 등급 포함/제외 정리),
 * exclude(-)는 다중 선택을 허용한다(기존 include만 해제).
 */
export function toggleRatingFilter(
  state: GelbooruQueryState,
  target: GelbooruRating,
  mode: 'cycle' | 'exclude' = 'cycle',
): GelbooruQueryState {
  const next = cloneState(state);
  const current = next.ratings[target];

  if (mode === 'exclude') {
    if (current === 'exclude') {
      next.ratings[target] = 'off';
    } else {
      for (const r of GELBOORU_RATINGS) {
        if (next.ratings[r] === 'include') {
          next.ratings[r] = 'off';
        }
      }
      next.ratings[target] = 'exclude';
    }
    return next;
  }

  if (current === 'off') {
    for (const r of GELBOORU_RATINGS) {
      next.ratings[r] = 'off';
    }
    next.ratings[target] = 'include';
  } else if (current === 'include') {
    for (const r of GELBOORU_RATINGS) {
      if (next.ratings[r] === 'include') {
        next.ratings[r] = 'off';
      }
    }
    next.ratings[target] = 'exclude';
  } else {
    next.ratings[target] = 'off';
  }

  return next;
}

/** SFW 프리셋(-rating:questionable -rating:explicit) 활성 여부 */
export function isSfwPresetActive(state: GelbooruQueryState): boolean {
  return (
    state.ratings.general === 'off' &&
    state.ratings.sensitive === 'off' &&
    state.ratings.questionable === 'exclude' &&
    state.ratings.explicit === 'exclude'
  );
}

/** SFW 원클릭 토글 */
export function toggleSfwPreset(state: GelbooruQueryState): GelbooruQueryState {
  const next = cloneState(state);
  if (isSfwPresetActive(next)) {
    for (const r of GELBOORU_RATINGS) {
      next.ratings[r] = 'off';
    }
  } else {
    next.ratings.general = 'off';
    next.ratings.sensitive = 'off';
    next.ratings.questionable = 'exclude';
    next.ratings.explicit = 'exclude';
  }
  return next;
}

/** 정렬 변경 (사용자 직접 입력 customSorts도 함께 교체) */
export function setSortFilter(
  state: GelbooruQueryState,
  sort: GelbooruSortKey,
): GelbooruQueryState {
  const next = cloneState(state);
  next.sort = sort;
  next.customSorts = [];
  return next;
}

/** 점수 필터 변경 (사용자 직접 입력 customScores도 함께 교체) */
export function setScoreFilter(
  state: GelbooruQueryState,
  score: GelbooruScorePreset,
): GelbooruQueryState {
  const next = cloneState(state);
  next.score = score;
  next.customScores = [];
  return next;
}

/** 실전 3종 태그(animated, ai-generated, highres) 3상태 토글 */
export function toggleQuickTagFilter(
  state: GelbooruQueryState,
  id: GelbooruQuickTagId,
  mode: 'cycle' | 'exclude' = 'cycle',
): GelbooruQueryState {
  const next = cloneState(state);
  const current = next.quickTags[id];

  if (mode === 'exclude') {
    next.quickTags[id] = current === 'exclude' ? 'off' : 'exclude';
    return next;
  }

  if (current === 'off') next.quickTags[id] = 'include';
  else if (current === 'include') next.quickTags[id] = 'exclude';
  else next.quickTags[id] = 'off';
  return next;
}

/** 일반 검색어(baseTokens)는 유지하고 퀵 바 관리 필터만 초기화 */
export function clearManagedFilters(state: GelbooruQueryState): GelbooruQueryState {
  const empty = createEmptyQueryState();
  empty.baseTokens = [...state.baseTokens];
  return empty;
}

/** 퀵 바가 관리하는 필터 중 하나라도 활성화되어 있는지 여부 */
export function hasActiveManagedFilters(state: GelbooruQueryState): boolean {
  for (const r of GELBOORU_RATINGS) {
    if (state.ratings[r] !== 'off') return true;
  }
  if (state.sort !== '' || state.customSorts.length > 0) return true;
  if (state.score !== '' || state.customScores.length > 0) return true;
  for (const item of GELBOORU_QUICK_TAGS) {
    if (state.quickTags[item.id] !== 'off') return true;
  }
  return false;
}

/**
 * 구조화된 상태를 Gelbooru 검색창 문자열로 직렬화한다.
 * - Gelbooru 기본 전체 목록 플레이스홀더(`all` 단독)에 필터가 추가되면 `all`을 자동 정리한다.
 * - 출력 등급은 모호함 없는 풀네임(`rating:general` 등)을 사용한다.
 */
export function serializeGelbooruQuery(state: GelbooruQueryState): string {
  const managed: string[] = [];

  for (const r of GELBOORU_RATINGS) {
    const mode = state.ratings[r];
    if (mode === 'include') managed.push(`rating:${r}`);
    else if (mode === 'exclude') managed.push(`-rating:${r}`);
  }

  if (state.customSorts.length > 0) {
    managed.push(...state.customSorts);
  } else if (state.sort) {
    managed.push(`sort:${state.sort}`);
  }

  if (state.customScores.length > 0) {
    managed.push(...state.customScores);
  } else if (state.score) {
    managed.push(`score:${state.score}`);
  }

  for (const item of GELBOORU_QUICK_TAGS) {
    const mode = state.quickTags[item.id];
    if (mode === 'include') managed.push(item.id);
    else if (mode === 'exclude') managed.push(`-${item.id}`);
  }

  const isOnlyAllPlaceholder =
    state.baseTokens.length === 1 && state.baseTokens[0].toLowerCase() === 'all';
  const base = isOnlyAllPlaceholder && managed.length > 0 ? [] : state.baseTokens;

  return [...base, ...managed].join(' ');
}

/**
 * Gelbooru 검색 목록 URL(`/index.php?page=post&s=list&tags=...`)을 명시적으로 생성한다.
 * - `pid`를 포함하지 않아 새 필터 적용 시 항상 1페이지부터 표시한다.
 * - GET 폼 action 쿼리 증발이나 POST submitter name 누락에 영향받지 않는다.
 */
export function buildGelbooruSearchUrl(currentUrl: string, query: string): string {
  const nextUrl = new URL('/index.php', currentUrl);
  nextUrl.searchParams.set('page', 'post');
  nextUrl.searchParams.set('s', 'list');
  const trimmed = query.trim();
  nextUrl.searchParams.set('tags', trimmed || 'all');
  return nextUrl.toString();
}
