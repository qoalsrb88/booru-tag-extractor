import { DEFAULT_GELBOORU_SEARCH_PREFS, DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import {
  loadGelbooruSearchPrefs,
  loadSettings,
  mergeGelbooruSearchPrefs,
  mergeSettings,
  saveGelbooruSearchPrefs,
} from '../shared/storage';
import type { FormatSettings, GelbooruSearchPrefs } from '../shared/types';
import {
  buildGelbooruSearchUrl,
  clearManagedFilters,
  GELBOORU_QUICK_TAGS,
  GELBOORU_RATING_META,
  GELBOORU_RATINGS,
  GELBOORU_SCORE_OPTIONS,
  GELBOORU_SORT_OPTIONS,
  hasActiveManagedFilters,
  isSfwPresetActive,
  parseGelbooruQuery,
  serializeGelbooruQuery,
  setScoreFilter,
  setSortFilter,
  toggleQuickTagFilter,
  toggleRatingFilter,
  toggleSfwPreset,
  type GelbooruQueryState,
  type GelbooruQuickTagId,
  type GelbooruRating,
  type GelbooruScorePreset,
  type GelbooruSortKey,
  type TriFilterState,
} from './gelbooru-query';
import { detectBooruSite, isBooruPostUrl } from './parsers';

export const GELBOORU_SEARCH_BAR_STYLE_ID = '__bte-gelbooru-search-style';
export const GELBOORU_SEARCH_BAR_CLASS = 'bte-gb-bar';
const BAR_MARK_ATTR = 'data-bte-gb-bar';

export type GelbooruSearchPageKind = 'list' | 'home';

export interface GelbooruSearchBarOptions {
  doc?: Document;
  url?: string;
  showToast?: (text: string) => void;
  loadSettingsFn?: () => Promise<FormatSettings>;
  loadSearchPrefsFn?: () => Promise<GelbooruSearchPrefs>;
  saveSearchPrefsFn?: (prefs: GelbooruSearchPrefs) => Promise<void>;
  /** 테스트에서 실제 페이지 이동(location.assign) 대신 최종 검색 URL을 검증할 때 사용 */
  navigateFn?: (targetUrl: string) => void;
}

export interface GelbooruSearchBarController {
  refresh: () => void;
  setEnabled: (enabled: boolean) => void;
  destroy: () => void;
}

/**
 * 현재 URL이 Gelbooru 검색 퀵 필터 바를 표시할 페이지(목록 또는 메인 홈)인지 판별한다.
 * 포스트 상세(`page=post&s=view`), 위키/도움말/계정 페이지 등은 null을 반환한다.
 */
export function detectGelbooruSearchPageKind(urlStr: string): GelbooruSearchPageKind | null {
  if (detectBooruSite(urlStr) !== 'gelbooru') return null;
  if (isBooruPostUrl(urlStr)) return null;

  try {
    const u = new URL(urlStr);
    const page = (u.searchParams.get('page') ?? '').toLowerCase();
    const s = (u.searchParams.get('s') ?? '').toLowerCase();

    if (page === 'post' && s === 'list') {
      return 'list';
    }

    const path = u.pathname.toLowerCase();
    const isRootPath = path === '/' || path === '/index.php';
    if (isRootPath && (!page || page === 'main') && !s) {
      return 'home';
    }

    return null;
  } catch {
    return null;
  }
}

function detectPageTheme(doc: Document): 'light' | 'dark' {
  const win = doc.defaultView;
  if (!win?.getComputedStyle) return 'light';

  const candidates = [doc.body, doc.documentElement].filter(Boolean) as Element[];
  for (const el of candidates) {
    const bg = win.getComputedStyle(el).backgroundColor;
    const m = bg?.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) continue;
    const alpha = m[4] !== undefined ? Number.parseFloat(m[4]) : 1;
    if (alpha === 0) continue;
    const r = Number.parseInt(m[1], 10);
    const g = Number.parseInt(m[2], 10);
    const b = Number.parseInt(m[3], 10);
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    return luminance < 130 ? 'dark' : 'light';
  }
  return 'light';
}

function findGelbooruSearchInput(doc: Document): HTMLInputElement | null {
  return (
    doc.querySelector<HTMLInputElement>('input#tags-search') ??
    doc.querySelector<HTMLInputElement>('input#tags') ??
    doc.querySelector<HTMLInputElement>('form[action*="post"] input[name="tags"]') ??
    doc.querySelector<HTMLInputElement>('input[name="tags"]')
  );
}

interface MountAnchor {
  target: Element;
  position: InsertPosition;
}

function findMountAnchor(
  doc: Document,
  pageKind: GelbooruSearchPageKind,
  searchInput: HTMLInputElement | null,
): MountAnchor | null {
  const form = searchInput?.closest('form') ?? null;

  if (pageKind === 'home') {
    if (form) return { target: form, position: 'afterend' };
    if (searchInput) return { target: searchInput, position: 'afterend' };
    return null;
  }

  // 목록 페이지(s=list): 썸네일 그리드 상단에 1줄 배치
  const thumbGrid =
    doc.querySelector('.thumbnail-container') ??
    doc.querySelector('.image-list') ??
    doc.querySelector('#post-list .content');
  if (thumbGrid) {
    return { target: thumbGrid, position: 'beforebegin' };
  }

  const firstThumb = doc.querySelector('article.thumbnail-preview, span.thumb');
  if (firstThumb?.parentElement) {
    return { target: firstThumb.parentElement, position: 'beforebegin' };
  }

  if (form) return { target: form, position: 'beforebegin' };
  if (searchInput) return { target: searchInput, position: 'beforebegin' };
  return null;
}

const SCOPED_STYLE_CSS = `
.${GELBOORU_SEARCH_BAR_CLASS} {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  margin: 0 0 10px 0;
  border-radius: 8px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Malgun Gothic', sans-serif;
  font-size: 12px;
  line-height: 1.2;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-layout="home"] {
  max-width: 900px;
  margin: 12px auto 4px auto;
  justify-content: center;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] {
  background: #f8fafc;
  color: #1e293b;
  border: 1px solid #cbd5e1;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] {
  background: rgba(15, 23, 42, 0.9);
  color: #e2e8f0;
  border: 1px solid rgba(148, 163, 184, 0.28);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
}

.bte-gb-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.bte-gb-label {
  font-size: 11px;
  font-weight: 700;
  opacity: 0.72;
  margin-right: 2px;
  user-select: none;
}

.bte-gb-sep {
  width: 1px;
  height: 16px;
  background: currentColor;
  opacity: 0.16;
  flex-shrink: 0;
}

.bte-gb-chip,
.bte-gb-action-btn,
.bte-gb-select {
  height: 24px;
  box-sizing: border-box;
  border-radius: 5px;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.bte-gb-chip,
.bte-gb-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 0 7px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.bte-gb-chip-rating {
  min-width: 28px;
  padding: 0 6px;
}

.bte-gb-select {
  padding: 0 6px;
  cursor: pointer;
}

/* 라이트 테마 컨트롤 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-action-btn,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select {
  background: #ffffff;
  color: #334155;
  border: 1px solid #cbd5e1;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-action-btn:hover:not(:disabled),
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select:hover {
  background: #f1f5f9;
  border-color: #94a3b8;
}

/* 다크 테마 컨트롤 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-action-btn,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select {
  background: rgba(30, 41, 59, 0.92);
  color: #cbd5e1;
  border: 1px solid rgba(148, 163, 184, 0.3);
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-action-btn:hover:not(:disabled),
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select:hover {
  background: rgba(51, 65, 85, 0.95);
  border-color: rgba(148, 163, 184, 0.55);
}

/* 3상태 강조: 포함(+) */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-state="include"] {
  background: #dbeafe;
  color: #1d4ed8;
  border-color: #60a5fa;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-state="include"] {
  background: rgba(37, 99, 235, 0.3);
  color: #93c5fd;
  border-color: #60a5fa;
}

/* 3상태 강조: 제외(-) */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-state="exclude"] {
  background: #fee2e2;
  color: #b91c1c;
  border-color: #f87171;
  text-decoration: line-through;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-state="exclude"] {
  background: rgba(220, 38, 38, 0.28);
  color: #fca5a5;
  border-color: #f87171;
  text-decoration: line-through;
}

/* SFW 프리셋 활성 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-active="1"] {
  background: #dcfce7;
  color: #15803d;
  border-color: #4ade80;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-active="1"] {
  background: rgba(22, 163, 74, 0.28);
  color: #86efac;
  border-color: #4ade80;
}

/* 드롭다운 활성 상태 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select[data-active="1"] {
  background: #eff6ff;
  color: #1d4ed8;
  border-color: #60a5fa;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select[data-active="1"] {
  background: rgba(37, 99, 235, 0.25);
  color: #93c5fd;
  border-color: #60a5fa;
}

.bte-gb-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}

.bte-gb-instant {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  padding: 0 4px;
}

.bte-gb-instant input {
  margin: 0;
  cursor: pointer;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-btn-search[data-dirty="1"] {
  background: #2563eb;
  color: #ffffff;
  border-color: #1d4ed8;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-btn-search[data-dirty="1"]:hover {
  background: #1d4ed8;
  border-color: #1e40af;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-btn-search[data-dirty="1"] {
  background: #3b82f6;
  color: #ffffff;
  border-color: #60a5fa;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-btn-search[data-dirty="1"]:hover {
  background: #2563eb;
  border-color: #93c5fd;
}

.bte-gb-action-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
`;

function ensureScopedStyle(doc: Document): void {
  if (doc.getElementById(GELBOORU_SEARCH_BAR_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = GELBOORU_SEARCH_BAR_STYLE_ID;
  style.textContent = SCOPED_STYLE_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

function formatTriLabel(base: string, state: TriFilterState): string {
  if (state === 'include') return `+ ${base}`;
  if (state === 'exclude') return `− ${base}`;
  return base;
}

function getInitialQueryText(searchInput: HTMLInputElement | null, urlStr: string): string {
  const inputVal = searchInput?.value.trim() ?? '';
  if (inputVal) return inputVal;
  try {
    const raw = new URL(urlStr).searchParams.get('tags')?.trim() ?? '';
    return raw.toLowerCase() === 'all' ? '' : raw;
  } catch {
    return '';
  }
}

/**
 * Gelbooru 목록/메인 페이지에 검색 퀵 필터 바를 주입하고 검색창과 양방향 동기화한다.
 * Gelbooru 목록/메인 페이지가 아니면 null을 반환한다.
 */
export function initGelbooruSearchBar(
  options: GelbooruSearchBarOptions = {},
): GelbooruSearchBarController | null {
  const doc = options.doc ?? document;
  const getCurrentUrl = (): string =>
    options.url ?? doc.defaultView?.location?.href ?? location.href;

  const detectedPageKind = detectGelbooruSearchPageKind(getCurrentUrl());
  if (!detectedPageKind) return null;
  const pageKind: GelbooruSearchPageKind = detectedPageKind;

  const showToast = options.showToast ?? (() => {});
  const loadSettingsFn = options.loadSettingsFn ?? loadSettings;
  const loadSearchPrefsFn = options.loadSearchPrefsFn ?? loadGelbooruSearchPrefs;
  const saveSearchPrefsFn = options.saveSearchPrefsFn ?? saveGelbooruSearchPrefs;

  let enabled = DEFAULT_SETTINGS.showGelbooruSearchBar;
  let instantSearch = DEFAULT_GELBOORU_SEARCH_PREFS.instantSearch;
  let destroyed = false;
  let isWritingInput = false;
  let observer: MutationObserver | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  let boundInput: HTMLInputElement | null = null;
  let barEl: HTMLElement | null = null;
  let appliedQuery = '';
  let currentState: GelbooruQueryState = parseGelbooruQuery('');

  const ratingButtons = new Map<GelbooruRating, HTMLButtonElement>();
  const quickTagButtons = new Map<GelbooruQuickTagId, HTMLButtonElement>();
  let btnSfw: HTMLButtonElement | null = null;
  let selectSort: HTMLSelectElement | null = null;
  let customSortOption: HTMLOptionElement | null = null;
  let selectScore: HTMLSelectElement | null = null;
  let customScoreOption: HTMLOptionElement | null = null;
  let chkInstant: HTMLInputElement | null = null;
  let btnSearch: HTMLButtonElement | null = null;
  let btnReset: HTMLButtonElement | null = null;

  /**
   * 사이트 자동완성 스크립트(.val() 등)가 이벤트 없이 검색창 값을 바꾼 경우까지
   * 안전하게 반영하기 위해 모든 액션 직전에 연결된 검색창의 현재 값을 재파싱한다.
   */
  function syncStateFromBoundInput(): GelbooruQueryState {
    if (!boundInput || !boundInput.isConnected) {
      bindSearchInput(findGelbooruSearchInput(doc));
    }
    if (boundInput && boundInput.isConnected) {
      currentState = parseGelbooruQuery(boundInput.value);
    }
    return currentState;
  }

  function syncUiFromState(): void {
    if (!barEl) return;

    for (const r of GELBOORU_RATINGS) {
      const btn = ratingButtons.get(r);
      if (!btn) continue;
      const st = currentState.ratings[r];
      const meta = GELBOORU_RATING_META[r];
      btn.dataset.state = st;
      btn.textContent = formatTriLabel(meta.short, st);
      btn.setAttribute('aria-pressed', st === 'off' ? 'false' : 'true');
      btn.title = `${meta.labelKo} (${meta.token})\n좌클릭: 포함(+)/제외(−) 순환 · 우클릭: 즉시 제외`;
    }

    if (btnSfw) {
      const sfwOn = isSfwPresetActive(currentState);
      btnSfw.dataset.active = sfwOn ? '1' : '0';
      btnSfw.setAttribute('aria-pressed', sfwOn ? 'true' : 'false');
    }

    if (selectSort && customSortOption) {
      if (currentState.customSorts.length > 0) {
        customSortOption.hidden = false;
        customSortOption.disabled = false;
        customSortOption.value = '__custom__';
        customSortOption.textContent = `직접입력 (${currentState.customSorts.join(' ')})`;
        selectSort.value = '__custom__';
        selectSort.dataset.active = '1';
      } else {
        customSortOption.hidden = true;
        customSortOption.disabled = true;
        selectSort.value = currentState.sort;
        selectSort.dataset.active = currentState.sort ? '1' : '0';
      }
    }

    if (selectScore && customScoreOption) {
      if (currentState.customScores.length > 0) {
        customScoreOption.hidden = false;
        customScoreOption.disabled = false;
        customScoreOption.value = '__custom__';
        customScoreOption.textContent = `직접입력 (${currentState.customScores.join(' ')})`;
        selectScore.value = '__custom__';
        selectScore.dataset.active = '1';
      } else {
        customScoreOption.hidden = true;
        customScoreOption.disabled = true;
        selectScore.value = currentState.score;
        selectScore.dataset.active = currentState.score ? '1' : '0';
      }
    }

    for (const item of GELBOORU_QUICK_TAGS) {
      const btn = quickTagButtons.get(item.id);
      if (!btn) continue;
      const st = currentState.quickTags[item.id];
      btn.dataset.state = st;
      btn.textContent = formatTriLabel(item.label, st);
      btn.setAttribute('aria-pressed', st === 'off' ? 'false' : 'true');
      btn.title = `${item.description}\n좌클릭: 포함(+)/제외(−) 순환 · 우클릭: 즉시 제외 (-${item.id})`;
    }

    if (chkInstant) {
      chkInstant.checked = instantSearch;
    }

    const serialized = serializeGelbooruQuery(currentState).trim();
    const isDirty = serialized !== appliedQuery.trim();
    if (btnSearch) {
      btnSearch.dataset.dirty = isDirty ? '1' : '0';
      btnSearch.title = isDirty
        ? `변경된 검색어 적용: ${serialized || '(전체)'}`
        : '현재 검색어로 검색 실행';
    }

    if (btnReset) {
      btnReset.disabled = !hasActiveManagedFilters(currentState);
    }
  }

  function submitQuery(query: string): void {
    appliedQuery = query;
    syncUiFromState();

    const targetUrl = buildGelbooruSearchUrl(getCurrentUrl(), query);
    if (options.navigateFn) {
      options.navigateFn(targetUrl);
      return;
    }

    const win = doc.defaultView;
    if (win?.location) {
      win.location.assign(targetUrl);
    }
  }

  function applyNextState(next: GelbooruQueryState, triggerInstant: boolean): void {
    currentState = next;
    const serialized = serializeGelbooruQuery(currentState);

    if (boundInput && boundInput.isConnected && boundInput.value !== serialized) {
      isWritingInput = true;
      try {
        boundInput.value = serialized;
        boundInput.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        isWritingInput = false;
      }
    }

    syncUiFromState();

    if (triggerInstant && instantSearch) {
      submitQuery(serialized);
    }
  }

  const handleSearchInputChange = (): void => {
    if (isWritingInput || destroyed || !boundInput) return;
    currentState = parseGelbooruQuery(boundInput.value);
    syncUiFromState();
  };

  function unbindSearchInput(): void {
    if (!boundInput) return;
    boundInput.removeEventListener('input', handleSearchInputChange);
    boundInput.removeEventListener('change', handleSearchInputChange);
    boundInput.removeEventListener('blur', handleSearchInputChange);
    boundInput = null;
  }

  function bindSearchInput(input: HTMLInputElement | null): boolean {
    if (boundInput === input) return false;
    unbindSearchInput();
    boundInput = input;
    if (boundInput) {
      boundInput.addEventListener('input', handleSearchInputChange);
      boundInput.addEventListener('change', handleSearchInputChange);
      boundInput.addEventListener('blur', handleSearchInputChange);
    }
    return true;
  }

  function buildBarElement(theme: 'light' | 'dark'): HTMLElement {
    ratingButtons.clear();
    quickTagButtons.clear();

    const bar = doc.createElement('div');
    bar.className = GELBOORU_SEARCH_BAR_CLASS;
    bar.setAttribute(BAR_MARK_ATTR, '1');
    bar.dataset.bteTheme = theme;
    bar.dataset.bteLayout = pageKind;
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Gelbooru 검색 퀵 필터 바');

    // 1. 등급 그룹 (G / S / Q / E + SFW)
    const ratingGroup = doc.createElement('div');
    ratingGroup.className = 'bte-gb-group';
    const ratingLabel = doc.createElement('span');
    ratingLabel.className = 'bte-gb-label';
    ratingLabel.textContent = '등급';
    ratingGroup.appendChild(ratingLabel);

    for (const r of GELBOORU_RATINGS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'bte-gb-chip bte-gb-chip-rating';
      btn.dataset.rating = r;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        const latest = syncStateFromBoundInput();
        applyNextState(toggleRatingFilter(latest, r, 'cycle'), true);
      });
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        const latest = syncStateFromBoundInput();
        applyNextState(toggleRatingFilter(latest, r, 'exclude'), true);
      });
      ratingButtons.set(r, btn);
      ratingGroup.appendChild(btn);
    }

    btnSfw = doc.createElement('button');
    btnSfw.type = 'button';
    btnSfw.className = 'bte-gb-chip';
    btnSfw.dataset.preset = 'sfw';
    btnSfw.textContent = 'SFW';
    btnSfw.title = '건전 필터 일괄 토글 (-rating:questionable -rating:explicit)';
    btnSfw.addEventListener('click', (ev) => {
      ev.preventDefault();
      const latest = syncStateFromBoundInput();
      applyNextState(toggleSfwPreset(latest), true);
    });
    ratingGroup.appendChild(btnSfw);
    bar.appendChild(ratingGroup);

    const sep1 = doc.createElement('span');
    sep1.className = 'bte-gb-sep';
    sep1.setAttribute('aria-hidden', 'true');
    bar.appendChild(sep1);

    // 2. 정렬 + 점수 드롭다운 그룹
    const metaGroup = doc.createElement('div');
    metaGroup.className = 'bte-gb-group';

    selectSort = doc.createElement('select');
    selectSort.className = 'bte-gb-select';
    selectSort.setAttribute('aria-label', '정렬 기준');
    selectSort.title = '정렬 순서 (sort:)';
    for (const opt of GELBOORU_SORT_OPTIONS) {
      const o = doc.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.token) o.title = opt.token;
      selectSort.appendChild(o);
    }
    customSortOption = doc.createElement('option');
    customSortOption.value = '__custom__';
    customSortOption.hidden = true;
    customSortOption.disabled = true;
    selectSort.appendChild(customSortOption);

    selectSort.addEventListener('change', () => {
      if (!selectSort || selectSort.value === '__custom__') return;
      const latest = syncStateFromBoundInput();
      applyNextState(setSortFilter(latest, selectSort.value as GelbooruSortKey), true);
    });
    metaGroup.appendChild(selectSort);

    selectScore = doc.createElement('select');
    selectScore.className = 'bte-gb-select';
    selectScore.setAttribute('aria-label', '최소 점수 필터');
    selectScore.title = '최소 점수 필터 (score:)';
    for (const opt of GELBOORU_SCORE_OPTIONS) {
      const o = doc.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.token) o.title = opt.token;
      selectScore.appendChild(o);
    }
    customScoreOption = doc.createElement('option');
    customScoreOption.value = '__custom__';
    customScoreOption.hidden = true;
    customScoreOption.disabled = true;
    selectScore.appendChild(customScoreOption);

    selectScore.addEventListener('change', () => {
      if (!selectScore || selectScore.value === '__custom__') return;
      const latest = syncStateFromBoundInput();
      applyNextState(setScoreFilter(latest, selectScore.value as GelbooruScorePreset), true);
    });
    metaGroup.appendChild(selectScore);
    bar.appendChild(metaGroup);

    const sep2 = doc.createElement('span');
    sep2.className = 'bte-gb-sep';
    sep2.setAttribute('aria-hidden', 'true');
    bar.appendChild(sep2);

    // 3. 실전 3종 필터 (애니 / AI / 고화질)
    const quickGroup = doc.createElement('div');
    quickGroup.className = 'bte-gb-group';
    for (const item of GELBOORU_QUICK_TAGS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'bte-gb-chip';
      btn.dataset.quickTag = item.id;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        const latest = syncStateFromBoundInput();
        applyNextState(toggleQuickTagFilter(latest, item.id, 'cycle'), true);
      });
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        const latest = syncStateFromBoundInput();
        applyNextState(toggleQuickTagFilter(latest, item.id, 'exclude'), true);
      });
      quickTagButtons.set(item.id, btn);
      quickGroup.appendChild(btn);
    }
    bar.appendChild(quickGroup);

    // 4. 우측 실행 컨트롤 (⚡즉시 / 검색 / 초기화)
    const actions = doc.createElement('div');
    actions.className = 'bte-gb-actions';

    const instantWrap = doc.createElement('label');
    instantWrap.className = 'bte-gb-instant';
    instantWrap.title = '켜면 필터를 누를 때마다 즉시 검색 페이지로 이동합니다';
    chkInstant = doc.createElement('input');
    chkInstant.type = 'checkbox';
    chkInstant.checked = instantSearch;
    chkInstant.addEventListener('change', () => {
      instantSearch = Boolean(chkInstant?.checked);
      void saveSearchPrefsFn({ instantSearch }).catch(() => {
        // 저장 실패 시 현재 세션 상태만 유지
      });
      showToast(
        instantSearch
          ? 'Gelbooru 퀵 필터: 클릭 즉시 검색 모드'
          : 'Gelbooru 퀵 필터: 조합 후 검색 버튼 모드',
      );
    });
    const instantText = doc.createElement('span');
    instantText.textContent = '⚡즉시';
    instantWrap.append(chkInstant, instantText);
    actions.appendChild(instantWrap);

    btnSearch = doc.createElement('button');
    btnSearch.type = 'button';
    btnSearch.className = 'bte-gb-action-btn bte-gb-btn-search';
    btnSearch.textContent = '검색';
    btnSearch.addEventListener('click', (ev) => {
      ev.preventDefault();
      const latest = syncStateFromBoundInput();
      const serialized = serializeGelbooruQuery(latest);
      if (boundInput && boundInput.isConnected && boundInput.value !== serialized) {
        isWritingInput = true;
        try {
          boundInput.value = serialized;
        } finally {
          isWritingInput = false;
        }
      }
      submitQuery(serialized);
    });
    actions.appendChild(btnSearch);

    btnReset = doc.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'bte-gb-action-btn bte-gb-btn-reset';
    btnReset.textContent = '초기화';
    btnReset.title = '일반 검색어는 유지하고 퀵 필터(등급·정렬·점수·애니/AI/고화질)만 해제합니다';
    btnReset.addEventListener('click', (ev) => {
      ev.preventDefault();
      const latest = syncStateFromBoundInput();
      applyNextState(clearManagedFilters(latest), true);
    });
    actions.appendChild(btnReset);

    bar.appendChild(actions);
    return bar;
  }

  function removeBar(): void {
    unbindSearchInput();
    doc.querySelectorAll(`[${BAR_MARK_ATTR}="1"]`).forEach((el) => el.remove());
    barEl = null;
    ratingButtons.clear();
    quickTagButtons.clear();
    btnSfw = null;
    selectSort = null;
    customSortOption = null;
    selectScore = null;
    customScoreOption = null;
    chkInstant = null;
    btnSearch = null;
    btnReset = null;
  }

  function refresh(): void {
    if (destroyed) return;
    if (!enabled) {
      removeBar();
      return;
    }
    if (!doc.body) return;

    const searchInput = findGelbooruSearchInput(doc);
    bindSearchInput(searchInput);

    // 이미 연결되어 있으면 테마와 최신 검색창 값 동기화
    if (barEl && barEl.isConnected) {
      if (searchInput) {
        currentState = parseGelbooruQuery(searchInput.value);
      }
      barEl.dataset.bteTheme = detectPageTheme(doc);
      syncUiFromState();
      return;
    }

    const anchor = findMountAnchor(doc, pageKind, searchInput);
    if (!anchor) return;

    ensureScopedStyle(doc);
    const theme = detectPageTheme(doc);

    const initialRaw = getInitialQueryText(searchInput, getCurrentUrl());
    // URL에서 복원한 초기 조건이 있고 검색창이 비어 있으면 1회 동기화해 첫 칩 클릭 시 유실을 방지한다
    if (searchInput && !searchInput.value.trim() && initialRaw) {
      isWritingInput = true;
      try {
        searchInput.value = initialRaw;
      } finally {
        isWritingInput = false;
      }
    }
    currentState = parseGelbooruQuery(initialRaw);
    appliedQuery = serializeGelbooruQuery(currentState);

    barEl = buildBarElement(theme);
    anchor.target.insertAdjacentElement(anchor.position, barEl);
    syncUiFromState();
  }

  function isOwnMutationNode(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    return Boolean(
      node.id === GELBOORU_SEARCH_BAR_STYLE_ID ||
        node.id === '__bte-quick-copy-style' ||
        node.classList.contains(GELBOORU_SEARCH_BAR_CLASS) ||
        node.classList.contains('bte-card-bar') ||
        node.classList.contains('bte-post-bar') ||
        node.classList.contains('bte-post-inline') ||
        node.closest?.(`.${GELBOORU_SEARCH_BAR_CLASS}, .bte-card-bar, .bte-post-bar, .bte-post-inline`),
    );
  }

  function startObserver(): void {
    if (observer || !doc.body || typeof MutationObserver === 'undefined') return;
    observer = new MutationObserver((mutations) => {
      if (destroyed || !enabled) return;
      let hasExternalChange = false;
      for (const m of mutations) {
        if (isOwnMutationNode(m.target)) continue;
        const nodes = [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)];
        if (nodes.some((n) => !isOwnMutationNode(n))) {
          hasExternalChange = true;
          break;
        }
      }
      if (!hasExternalChange) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
      }, 150);
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  function stopObserver(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    observer?.disconnect();
    observer = null;
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    if (enabled) {
      refresh();
      startObserver();
    } else {
      stopObserver();
      removeBar();
    }
  }

  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (destroyed || areaName !== 'local') return;

    const settingsChange = changes[STORAGE_KEYS.SETTINGS];
    if (settingsChange) {
      const next = mergeSettings(settingsChange.newValue as Partial<FormatSettings> | undefined);
      if (next.showGelbooruSearchBar !== enabled) {
        setEnabled(next.showGelbooruSearchBar);
      }
    }

    const prefsChange = changes[STORAGE_KEYS.GELBOORU_SEARCH_PREFS];
    if (prefsChange) {
      const nextPrefs = mergeGelbooruSearchPrefs(
        prefsChange.newValue as Partial<GelbooruSearchPrefs> | undefined,
      );
      instantSearch = nextPrefs.instantSearch;
      if (enabled) {
        syncUiFromState();
      }
    }
  };

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener(onStorageChanged);
  }

  void (async () => {
    try {
      const [loadedSettings, loadedPrefs] = await Promise.all([
        loadSettingsFn(),
        loadSearchPrefsFn(),
      ]);
      if (destroyed) return;
      instantSearch = loadedPrefs.instantSearch;
      setEnabled(loadedSettings.showGelbooruSearchBar);
    } catch {
      if (destroyed) return;
      setEnabled(true);
    }
  })();

  return {
    refresh,
    setEnabled,
    destroy: () => {
      destroyed = true;
      stopObserver();
      removeBar();
      doc.getElementById(GELBOORU_SEARCH_BAR_STYLE_ID)?.remove();
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      }
    },
  };
}
