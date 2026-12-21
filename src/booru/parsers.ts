import { normalizeTagName, sortTagsByCategoryAndScore } from '../shared/tag-format';
import type { BooruExtractResult, BooruSiteId, TagCategory, TagItem } from '../shared/types';

/** URL 호스트로 지원 Booru 6종 판별 */
export function detectBooruSite(urlStr: string): BooruSiteId | null {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host === 'danbooru.donmai.us' || host === 'safebooru.donmai.us') {
      return 'danbooru';
    }
    if (host === 'gelbooru.com' || host.endsWith('.gelbooru.com')) {
      return 'gelbooru';
    }
    if (host === 'safebooru.org' || host.endsWith('.safebooru.org')) {
      return 'safebooru';
    }
    if (host === 'yande.re') {
      return 'yandere';
    }
    if (host === 'konachan.com' || host === 'konachan.net') {
      return 'konachan';
    }
    if (host === 'rule34.xxx' || host.endsWith('.rule34.xxx')) {
      return 'rule34';
    }
    return null;
  } catch {
    return null;
  }
}

/** 해당 URL이 Booru 개별 포스트 상세 페이지인지 판별 */
export function isBooruPostUrl(urlStr: string): boolean {
  const site = detectBooruSite(urlStr);
  if (!site) return false;
  try {
    const u = new URL(urlStr);
    if (site === 'danbooru') {
      return /^\/posts\/\d+/.test(u.pathname);
    }
    if (site === 'yandere' || site === 'konachan') {
      return /^\/post\/show\/\d+/.test(u.pathname);
    }
    // gelbooru, safebooru, rule34
    const page = u.searchParams.get('page');
    const s = u.searchParams.get('s');
    return page === 'post' && s === 'view';
  } catch {
    return false;
  }
}

function resolveAbsoluteUrl(href: string | null | undefined, baseUrl: string): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return undefined;
  }
}

function extractPostId(site: BooruSiteId, urlStr: string): string | undefined {
  try {
    const u = new URL(urlStr);
    if (site === 'danbooru') {
      return u.pathname.match(/\/posts\/(\d+)/)?.[1];
    }
    if (site === 'yandere' || site === 'konachan') {
      return u.pathname.match(/\/post\/show\/(\d+)/)?.[1];
    }
    return u.searchParams.get('id') ?? undefined;
  } catch {
    return undefined;
  }
}

function addUniqueTag(
  tags: TagItem[],
  seen: Set<string>,
  rawName: string | null | undefined,
  category: TagCategory,
): void {
  if (!rawName) return;
  const cleaned = rawName.trim();
  if (!cleaned || cleaned === '?' || cleaned === '+' || cleaned === '-') return;
  const name = normalizeTagName(cleaned);
  if (!name || seen.has(name)) return;
  seen.add(name);
  tags.push({ name, category, source: 'booru' });
}

function extractTagLinkText(li: Element): string | null {
  const dataName = li.getAttribute('data-tag-name');
  if (dataName) return dataName;

  const searchLink = li.querySelector('a.search-tag');
  if (searchLink?.textContent) return searchLink.textContent.trim();

  // Gelbooru / Safebooru / Moebooru / Rule34: 위키 링크(?)와 +/-를 제외한 실제 태그 링크 찾기
  const links = Array.from(li.querySelectorAll('a'));
  for (const a of links) {
    const txt = (a.textContent ?? '').trim();
    if (!txt || txt === '?' || txt === '+' || txt === '-' || txt === '–') continue;
    const href = a.getAttribute('href') ?? '';
    if (href.includes('wiki') && links.length > 1) continue;
    return txt;
  }
  return null;
}

function mapBooruClassToCategory(className: string): TagCategory {
  const c = className.toLowerCase();
  if (c.includes('artist') || c.includes('tag-type-1')) return 'artist';
  if (c.includes('copyright') || c.includes('tag-type-3')) return 'copyright';
  if (c.includes('character') || c.includes('tag-type-4')) return 'character';
  if (
    c.includes('meta') ||
    c.includes('tag-type-5') ||
    c.includes('circle') ||
    c.includes('faults') ||
    c.includes('style')
  ) {
    return 'meta';
  }
  return 'general';
}

function parseDanbooru(doc: Document, urlStr: string): BooruExtractResult {
  const tags: TagItem[] = [];
  const seen = new Set<string>();

  const listSpecs: Array<[string, TagCategory]> = [
    ['ul.artist-tag-list li', 'artist'],
    ['ul.copyright-tag-list li', 'copyright'],
    ['ul.character-tag-list li', 'character'],
    ['ul.general-tag-list li', 'general'],
    ['ul.meta-tag-list li', 'meta'],
  ];

  for (const [selector, category] of listSpecs) {
    const items = doc.querySelectorAll(selector);
    for (const li of items) {
      addUniqueTag(tags, seen, extractTagLinkText(li), category);
    }
  }

  // Fallback: #tag-list li[data-tag-name]
  if (tags.length === 0) {
    const fallbackItems = doc.querySelectorAll('#tag-list li[data-tag-name]');
    for (const li of fallbackItems) {
      const cat = mapBooruClassToCategory(li.className || li.parentElement?.className || '');
      addUniqueTag(tags, seen, li.getAttribute('data-tag-name'), cat);
    }
  }

  const ratingText = doc.querySelector('#post-info-rating')?.textContent?.toLowerCase() ?? '';
  let rating: string | undefined;
  if (ratingText.includes('explicit')) rating = 'explicit';
  else if (ratingText.includes('questionable')) rating = 'questionable';
  else if (ratingText.includes('sensitive')) rating = 'sensitive';
  else if (ratingText.includes('general') || ratingText.includes('safe')) rating = 'general';

  if (rating) {
    addUniqueTag(tags, seen, rating, 'rating');
  }

  const imgEl = doc.querySelector<HTMLImageElement>('img#image, .image-container img');
  const origAnchor = doc.querySelector<HTMLAnchorElement>(
    '#post-info-size a, a.image-view-original-link',
  );
  const previewUrl = resolveAbsoluteUrl(imgEl?.getAttribute('src'), urlStr);
  const imageUrl = resolveAbsoluteUrl(origAnchor?.getAttribute('href'), urlStr) ?? previewUrl;

  return {
    site: 'danbooru',
    postUrl: urlStr,
    postId: extractPostId('danbooru', urlStr),
    imageUrl,
    previewUrl,
    rating,
    tags: sortTagsByCategoryAndScore(tags),
  };
}

function parseGelbooruFamily(
  site: 'gelbooru' | 'safebooru' | 'rule34',
  doc: Document,
  urlStr: string,
): BooruExtractResult {
  const tags: TagItem[] = [];
  const seen = new Set<string>();

  const container =
    doc.querySelector('#tag-list') ??
    doc.querySelector('#tag-sidebar') ??
    doc.body;

  const listItems = container.querySelectorAll(
    'li[class*="tag-type-"], li.tag',
  );

  for (const li of listItems) {
    const category = mapBooruClassToCategory(li.className);
    addUniqueTag(tags, seen, extractTagLinkText(li), category);
  }

  // 레이팅 추출 (#stats 또는 #tag-list 텍스트)
  const statsText = (
    doc.querySelector('#stats')?.textContent ??
    doc.querySelector('#tag-list')?.textContent ??
    ''
  ).toLowerCase();
  let rating: string | undefined;
  const ratingMatch = statsText.match(/rating:\s*(general|safe|sensitive|questionable|explicit)/);
  if (ratingMatch) {
    rating = ratingMatch[1] === 'safe' ? 'general' : ratingMatch[1];
    addUniqueTag(tags, seen, rating, 'rating');
  }

  const imgEl = doc.querySelector<HTMLImageElement>('img#image');
  const origLink = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a')).find((a) =>
    /original image/i.test(a.textContent ?? ''),
  );
  const previewUrl = resolveAbsoluteUrl(imgEl?.getAttribute('src'), urlStr);
  const imageUrl = resolveAbsoluteUrl(origLink?.getAttribute('href'), urlStr) ?? previewUrl;

  return {
    site,
    postUrl: urlStr,
    postId: extractPostId(site, urlStr),
    imageUrl,
    previewUrl,
    rating,
    tags: sortTagsByCategoryAndScore(tags),
  };
}

function parseMoebooruFamily(
  site: 'yandere' | 'konachan',
  doc: Document,
  urlStr: string,
): BooruExtractResult {
  const tags: TagItem[] = [];
  const seen = new Set<string>();

  const container = doc.querySelector('#tag-sidebar') ?? doc.body;
  const listItems = container.querySelectorAll('li[class*="tag-type-"]');

  for (const li of listItems) {
    const category = mapBooruClassToCategory(li.className);
    addUniqueTag(tags, seen, extractTagLinkText(li), category);
  }

  const statsText = (doc.querySelector('#stats')?.textContent ?? '').toLowerCase();
  let rating: string | undefined;
  const ratingMatch = statsText.match(/rating:\s*(safe|questionable|explicit)/);
  if (ratingMatch) {
    rating = ratingMatch[1] === 'safe' ? 'general' : ratingMatch[1];
    addUniqueTag(tags, seen, rating, 'rating');
  }

  const imgEl = doc.querySelector<HTMLImageElement>('img#image');
  const highresLink = doc.querySelector<HTMLAnchorElement>(
    'a#highres, a.original-file-changed, a.original-file-unchanged',
  );
  const previewUrl = resolveAbsoluteUrl(imgEl?.getAttribute('src'), urlStr);
  const imageUrl = resolveAbsoluteUrl(highresLink?.getAttribute('href'), urlStr) ?? previewUrl;

  return {
    site,
    postUrl: urlStr,
    postId: extractPostId(site, urlStr),
    imageUrl,
    previewUrl,
    rating,
    tags: sortTagsByCategoryAndScore(tags),
  };
}

/**
 * 현재 Booru 문서 DOM에서 원본 태그와 이미지 URL을 추출한다.
 * 지원 Booru 포스트 페이지가 아니면 null을 반환한다.
 */
export function parseBooruDocument(
  doc: Document,
  urlStr: string,
): BooruExtractResult | null {
  const site = detectBooruSite(urlStr);
  if (!site || !isBooruPostUrl(urlStr)) return null;

  switch (site) {
    case 'danbooru':
      return parseDanbooru(doc, urlStr);
    case 'gelbooru':
    case 'safebooru':
    case 'rule34':
      return parseGelbooruFamily(site, doc, urlStr);
    case 'yandere':
    case 'konachan':
      return parseMoebooruFamily(site, doc, urlStr);
  }
}

export interface BooruThumbCardTarget {
  card: HTMLElement;
  postUrl: string;
  postId?: string;
  insertTarget: HTMLElement;
}

export interface BooruPostActionAnchor {
  container: HTMLElement;
  mode: 'before' | 'after' | 'inline';
}

const DANBOORU_RATING_MAP: Record<string, string> = {
  g: 'general',
  s: 'sensitive',
  q: 'questionable',
  e: 'explicit',
  general: 'general',
  safe: 'general',
  sensitive: 'sensitive',
  questionable: 'questionable',
  explicit: 'explicit',
};

/** Danbooru `/posts/<id>.json` 응답을 카테고리별 BooruExtractResult로 변환 */
export function parseDanbooruPostJson(
  raw: unknown,
  postUrl: string,
): BooruExtractResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const tags: TagItem[] = [];
  const seen = new Set<string>();

  const fieldSpecs: Array<[string, TagCategory]> = [
    ['tag_string_artist', 'artist'],
    ['tag_string_copyright', 'copyright'],
    ['tag_string_character', 'character'],
    ['tag_string_general', 'general'],
    ['tag_string_meta', 'meta'],
  ];

  for (const [field, category] of fieldSpecs) {
    const str = data[field];
    if (typeof str !== 'string' || !str.trim()) continue;
    for (const token of str.trim().split(/\s+/)) {
      addUniqueTag(tags, seen, token, category);
    }
  }

  // 카테고리별 필드가 비어 있으면 평면 tag_string 폴백
  if (tags.length === 0 && typeof data.tag_string === 'string') {
    for (const token of data.tag_string.trim().split(/\s+/)) {
      addUniqueTag(tags, seen, token, 'general');
    }
  }

  let rating: string | undefined;
  if (typeof data.rating === 'string') {
    rating = DANBOORU_RATING_MAP[data.rating.toLowerCase()];
    if (rating) addUniqueTag(tags, seen, rating, 'rating');
  }

  if (tags.length === 0) return null;

  const idVal =
    typeof data.id === 'number' || typeof data.id === 'string'
      ? String(data.id)
      : extractPostId('danbooru', postUrl);

  const imageUrl =
    typeof data.file_url === 'string'
      ? resolveAbsoluteUrl(data.file_url, postUrl)
      : undefined;
  const previewUrl =
    typeof data.large_file_url === 'string'
      ? resolveAbsoluteUrl(data.large_file_url, postUrl)
      : typeof data.preview_file_url === 'string'
        ? resolveAbsoluteUrl(data.preview_file_url, postUrl)
        : imageUrl;

  return {
    site: 'danbooru',
    postUrl,
    postId: idVal,
    imageUrl,
    previewUrl,
    rating,
    tags: sortTagsByCategoryAndScore(tags),
  };
}

/** 네트워크 조회 실패 시 썸네일 카드 DOM 속성에서 폴백 태그 추출 */
export function extractFallbackTagsFromThumb(
  card: Element,
  site: BooruSiteId,
): TagItem[] {
  const tags: TagItem[] = [];
  const seen = new Set<string>();

  if (site === 'danbooru') {
    const rawTags = card.getAttribute('data-tags') ?? '';
    for (const token of rawTags.trim().split(/\s+/)) {
      addUniqueTag(tags, seen, token, 'general');
    }
    const rawRating = card.getAttribute('data-rating')?.toLowerCase();
    const mappedRating = rawRating ? DANBOORU_RATING_MAP[rawRating] : undefined;
    if (mappedRating) addUniqueTag(tags, seen, mappedRating, 'rating');
    return sortTagsByCategoryAndScore(tags);
  }

  const img = card.querySelector<HTMLImageElement>('img');
  const titleText = (img?.getAttribute('title') || img?.getAttribute('alt') || '').trim();
  if (!titleText) return [];

  if (site === 'yandere' || site === 'konachan') {
    const ratingMatch = titleText.match(/Rating:\s*(Safe|General|Questionable|Explicit)/i);
    if (ratingMatch?.[1]) {
      const mapped = DANBOORU_RATING_MAP[ratingMatch[1].toLowerCase()];
      if (mapped) addUniqueTag(tags, seen, mapped, 'rating');
    }
    const tagsMatch = titleText.match(/Tags:\s*(.+?)(?:\s+User:|$)/i);
    const body = tagsMatch?.[1] ?? '';
    for (const token of body.trim().split(/\s+/)) {
      addUniqueTag(tags, seen, token, 'general');
    }
    return sortTagsByCategoryAndScore(tags);
  }

  // gelbooru, safebooru, rule34: 공백 구분 태그 + 꼬리표(score:N, rating:X) 제거
  for (const token of titleText.split(/\s+/)) {
    const lower = token.toLowerCase();
    if (lower.startsWith('score:') || lower.startsWith('user:') || lower.startsWith('id:')) {
      continue;
    }
    if (lower.startsWith('rating:')) {
      const mapped = DANBOORU_RATING_MAP[lower.slice('rating:'.length)];
      if (mapped) addUniqueTag(tags, seen, mapped, 'rating');
      continue;
    }
    addUniqueTag(tags, seen, token, 'general');
  }
  return sortTagsByCategoryAndScore(tags);
}

/** Booru 검색 목록·갤러리 페이지의 썸네일 카드 목록 탐색 */
export function findBooruThumbCards(
  doc: Document,
  site: BooruSiteId,
  baseUrl: string,
): BooruThumbCardTarget[] {
  const targets: BooruThumbCardTarget[] = [];
  const seenCards = new Set<Element>();

  const pushTarget = (card: HTMLElement, link: HTMLAnchorElement | null, insertTarget: HTMLElement) => {
    if (seenCards.has(card)) return;
    const href = link?.getAttribute('href');
    const postUrl = resolveAbsoluteUrl(href, baseUrl);
    if (!postUrl || !isBooruPostUrl(postUrl)) return;
    seenCards.add(card);
    targets.push({
      card,
      postUrl,
      postId: card.getAttribute('data-id') ?? extractPostId(site, postUrl),
      insertTarget,
    });
  };

  if (site === 'danbooru') {
    const cards = doc.querySelectorAll<HTMLElement>('article.post-preview');
    for (const card of cards) {
      const link = card.querySelector<HTMLAnchorElement>(
        'a.post-preview-link[href], a[href*="/posts/"]',
      );
      pushTarget(card, link, card);
    }
    return targets;
  }

  if (site === 'gelbooru') {
    const cards = doc.querySelectorAll<HTMLElement>(
      'article.thumbnail-preview, span.thumb',
    );
    for (const card of cards) {
      const link = card.querySelector<HTMLAnchorElement>('a[href*="s=view"]');
      pushTarget(card, link, card);
    }
    return targets;
  }

  if (site === 'safebooru' || site === 'rule34') {
    const cards = doc.querySelectorAll<HTMLElement>('span.thumb');
    for (const card of cards) {
      const link = card.querySelector<HTMLAnchorElement>('a[href*="s=view"]');
      pushTarget(card, link, card);
    }
    return targets;
  }

  // yandere, konachan (Moebooru)
  const cards = doc.querySelectorAll<HTMLElement>('#post-list-posts > li');
  for (const card of cards) {
    const link = card.querySelector<HTMLAnchorElement>('a.thumb[href], a[href*="/post/show/"]');
    pushTarget(card, link, card);
  }
  return targets;
}

/** Booru 포스트 상세 페이지에서 메인 이미지 바로 위 좌측에 퀵 복사 버튼 삽입 기준점 탐색 */
export function findBooruPostActionAnchor(
  doc: Document,
  site: BooruSiteId,
): BooruPostActionAnchor | null {
  if (site === 'danbooru') {
    const imageWrap =
      doc.querySelector<HTMLElement>(
        'section.image-container, #image-container, .image-container',
      ) ?? doc.querySelector<HTMLElement>('img#image');
    if (imageWrap) {
      return { container: imageWrap, mode: 'before' };
    }
    return null;
  }

  if (site === 'gelbooru' || site === 'safebooru' || site === 'rule34') {
    const imageWrap =
      doc.querySelector<HTMLElement>('.image-container, #note-container') ??
      doc.querySelector<HTMLElement>('img#image');
    if (imageWrap) {
      return { container: imageWrap, mode: 'before' };
    }
    return null;
  }

  // yandere, konachan
  const imageWrap =
    doc.querySelector<HTMLElement>('#note-container') ??
    doc.querySelector<HTMLElement>('img#image');
  if (imageWrap) {
    return { container: imageWrap, mode: 'before' };
  }
  return null;
}
