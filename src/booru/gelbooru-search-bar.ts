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
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_BOLT_PATH = 'M13 2 4.5 13.5h5.5L9 22l8.5-11.5H12L13 2z';
const ICON_RESET_PATH =
  'M12 5V2L7 6l5 4V7c3.31 0 6 2.69 6 6a6 6 0 0 1-6 6 6 6 0 0 1-5.65-4H4.26A8 8 0 0 0 12 21a8 8 0 0 0 8-8c0-4.42-3.58-8-8-8z';

function createSvgIcon(doc: Document, pathData: string, className: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add(className);
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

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
  layout: 'list' | 'list-top' | 'home';
}

function findMountAnchor(
  doc: Document,
  pageKind: GelbooruSearchPageKind,
  searchInput: HTMLInputElement | null,
): MountAnchor | null {
  const form = searchInput?.closest('form') ?? null;

  if (pageKind === 'home') {
    if (form) return { target: form, position: 'afterend', layout: 'home' };
    if (searchInput) return { target: searchInput, position: 'afterend', layout: 'home' };
    return null;
  }

  // 목록 페이지(s=list): 실사이트 #container(CSS Grid)의 div.searchArea 바로 아래(grid-row: 4) 전폭 슬롯 우선 배치
  // (단, .headerAd / .informationLeftMenu가 이미 4행을 점유 중이면 아래 .thumbnail-container 앞 폴백)
  const container = doc.querySelector('#container');
  const containerChildren = container ? Array.from(container.children) : [];
  const searchArea =
    containerChildren.find((el) => el.classList.contains('searchArea')) ?? null;
  const hasRow4Occupant = containerChildren.some(
    (el) => el.classList.contains('headerAd') || el.classList.contains('informationLeftMenu'),
  );
  if (searchArea && !hasRow4Occupant) {
    return { target: searchArea, position: 'afterend', layout: 'list-top' };
  }

  // 폴백: 썸네일 그리드 상단에 1줄 배치
  const thumbGrid =
    doc.querySelector('.thumbnail-container') ??
    doc.querySelector('.image-list') ??
    doc.querySelector('#post-list .content');
  if (thumbGrid) {
    return { target: thumbGrid, position: 'beforebegin', layout: 'list' };
  }

  const firstThumb = doc.querySelector('article.thumbnail-preview, span.thumb');
  if (firstThumb?.parentElement) {
    return { target: firstThumb.parentElement, position: 'beforebegin', layout: 'list' };
  }

  if (form) return { target: form, position: 'beforebegin', layout: 'list' };
  if (searchInput) return { target: searchInput, position: 'beforebegin', layout: 'list' };
  return null;
}

const CHEVRON_LIGHT_URL =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E\")";
const CHEVRON_DARK_URL =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E\")";

const SCOPED_STYLE_CSS = `
.${GELBOORU_SEARCH_BAR_CLASS} {
  --gb-h: 26px;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  margin: 0;
  border-radius: 8px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Malgun Gothic', sans-serif;
  font-size: 12px;
  line-height: 1;
  text-align: left;
}

/* 실사이트 Gelbooru 목록(#container CSS Grid 4행): 상단 전폭 검색창(input#tags-search, left ~58px) 바로 아래 밀착 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-layout="list-top"] {
  grid-column: 1 / 3;
  grid-row: 4;
  justify-self: start;
  margin: -2px 10px 6px 58px;
  max-width: calc(100% - 68px);
}

@media (max-width: 820px) {
  .${GELBOORU_SEARCH_BAR_CLASS}[data-bte-layout="list-top"] {
    margin: -2px 10px 6px 10px;
    max-width: calc(100% - 20px);
  }
}

/* 실사이트 Gelbooru 홈: <form> 내부 하단 17px 빈 줄을 상쇄해 검색창 바로 아래(~7px)에 밀착 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-layout="home"] {
  --gb-h: 24px;
  display: flex;
  width: fit-content;
  max-width: calc(100% - 24px);
  padding: 4px 8px;
  margin: -10px auto 6px auto;
  justify-content: center;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] {
  background: #f8fafc;
  color: #1e293b;
  border: 1px solid #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] {
  background: rgba(15, 23, 42, 0.92);
  color: #e2e8f0;
  border: 1px solid rgba(148, 163, 184, 0.22);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
}

.bte-gb-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bte-gb-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.01em;
  opacity: 0.65;
  user-select: none;
}

.bte-gb-sep {
  width: 1px;
  height: 16px;
  background: currentColor;
  opacity: 0.14;
  flex-shrink: 0;
}

/* 연결된 세그먼트 컨트롤 (G|S|Q|E, 애니|AI|고화질) */
.bte-gb-seg {
  display: inline-flex;
  align-items: stretch;
  border-radius: 6px;
  overflow: hidden;
  box-sizing: border-box;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-seg {
  border: 1px solid #d5dfe9;
  background: #ffffff;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-seg {
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: rgba(30, 41, 59, 0.9);
}

.bte-gb-seg > .bte-gb-chip {
  border: none !important;
  border-radius: 0 !important;
  height: calc(var(--gb-h) - 2px);
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-seg > .bte-gb-chip + .bte-gb-chip {
  border-left: 1px solid #e2e8f0 !important;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-seg > .bte-gb-chip + .bte-gb-chip {
  border-left: 1px solid rgba(148, 163, 184, 0.2) !important;
}

.bte-gb-chip,
.bte-gb-action-btn,
.bte-gb-select,
.bte-gb-instant {
  height: var(--gb-h);
  box-sizing: border-box;
  border-radius: 6px;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.bte-gb-chip,
.bte-gb-action-btn,
.bte-gb-instant {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 8px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.bte-gb-chip-rating {
  min-width: 28px;
  padding: 0 7px;
  font-weight: 600;
}

.bte-gb-select {
  appearance: none;
  -webkit-appearance: none;
  padding: 0 22px 0 8px;
  cursor: pointer;
  background-repeat: no-repeat;
  background-position: right 6px center;
  background-size: 11px 11px;
}

.bte-gb-icon {
  width: 12px;
  height: 12px;
  fill: currentColor;
  flex-shrink: 0;
}

/* 라이트 테마 컨트롤 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-action-btn,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-instant {
  background-color: #ffffff;
  color: #334155;
  border: 1px solid #d5dfe9;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select {
  background-image: ${CHEVRON_LIGHT_URL};
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-action-btn:hover:not(:disabled),
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-instant:hover {
  background-color: #f1f5f9;
  color: #0f172a;
  border-color: #b8c7d9;
}

/* 다크 테마 컨트롤 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-action-btn,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-instant {
  background-color: rgba(30, 41, 59, 0.9);
  color: #cbd5e1;
  border: 1px solid rgba(148, 163, 184, 0.26);
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select {
  background-image: ${CHEVRON_DARK_URL};
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-action-btn:hover:not(:disabled),
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select:hover,
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-instant:hover {
  background-color: rgba(51, 65, 85, 0.95);
  color: #f8fafc;
  border-color: rgba(148, 163, 184, 0.48);
}

/* 3상태 강조: 포함(+) — Gelbooru 브랜드 블루 계열 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-state="include"] {
  background-color: #e6f0ff;
  color: #0058cc;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-state="include"] {
  background-color: rgba(0, 111, 250, 0.28);
  color: #93c5fd;
  font-weight: 600;
}

/* 3상태 강조: 제외(-) */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-state="exclude"] {
  background-color: #fef2f2;
  color: #b91c1c;
  text-decoration: line-through;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-state="exclude"] {
  background-color: rgba(220, 38, 38, 0.28);
  color: #fca5a5;
  text-decoration: line-through;
  font-weight: 600;
}

/* SFW 프리셋 활성 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-chip[data-active="1"] {
  background-color: #ecfdf5;
  color: #047857;
  border-color: #6ee7b7;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-chip[data-active="1"] {
  background-color: rgba(16, 185, 129, 0.24);
  color: #6ee7b7;
  border-color: #34d399;
  font-weight: 600;
}

/* 드롭다운 활성 상태 */
.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-select[data-active="1"] {
  background-color: #eff6ff;
  color: #0058cc;
  border-color: #93c5fd;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-select[data-active="1"] {
  background-color: rgba(0, 111, 250, 0.22);
  color: #93c5fd;
  border-color: #60a5fa;
  font-weight: 600;
}

.bte-gb-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* 즉시 토글 필 (시각적으로 체크박스 숨기고 접근성·이벤트 100% 유지) */
.bte-gb-instant {
  position: relative;
  padding: 0 8px 0 7px;
}

.bte-gb-instant input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}

.bte-gb-instant:focus-within {
  outline: 2px solid #006ffa;
  outline-offset: 1px;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-instant[data-checked="1"] {
  background-color: #e6f0ff;
  color: #0058cc;
  border-color: #93c5fd;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-instant[data-checked="1"] {
  background-color: rgba(0, 111, 250, 0.28);
  color: #93c5fd;
  border-color: #60a5fa;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-btn-search[data-dirty="1"] {
  background-color: #006ffa;
  color: #ffffff;
  border-color: #005ce0;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="light"] .bte-gb-btn-search[data-dirty="1"]:hover {
  background-color: #005ce0;
  border-color: #004bb8;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-btn-search[data-dirty="1"] {
  background-color: #2563eb;
  color: #ffffff;
  border-color: #60a5fa;
  font-weight: 600;
}

.${GELBOORU_SEARCH_BAR_CLASS}[data-bte-theme="dark"] .bte-gb-btn-search[data-dirty="1"]:hover {
  background-color: #1d4ed8;
  border-color: #93c5fd;
}

.bte-gb-btn-reset {
  padding: 0 7px;
}

.bte-gb-action-btn:disabled {
  opacity: 0.4;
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
  let instantWrapEl: HTMLLabelElement | null = null;
  let chkInstant: HTMLInputElement | null = null;
  let btnSearch: HTMLButtonElement | null = null;
  let btnReset: HTMLButtonElement | null = null;

  // 홈 페이지 body 배경 이미지(index_back.png)와 마스코트/텍스트 정렬을 맞추기 위한 스타일 백업
  const homeStyleBackups: Array<{
    el: HTMLElement;
    prop: 'backgroundPositionY' | 'height';
    prev: string;
  }> = [];

  function restoreHomeSpacing(): void {
    while (homeStyleBackups.length > 0) {
      const item = homeStyleBackups.pop()!;
      item.el.style[item.prop] = item.prev;
    }
  }

  function adjustHomeSpacing(mountedBar: HTMLElement): void {
    restoreHomeSpacing();
    if (pageKind !== 'home' || !doc.body) return;
    const win = doc.defaultView;
    const csBody = win?.getComputedStyle?.(doc.body);
    const bgImg = csBody?.backgroundImage || doc.body.style.background || '';

    // Gelbooru 홈의 파란 띠는 body background(index_back.png repeat-x)이므로,
    // 퀵 바 추가로 늘어난 순높이만큼 backgroundPositionY를 함께 내려 텍스트·마스코트와 정렬 유지
    if (/index_back/i.test(bgImg)) {
      const barH = Math.round(mountedBar.getBoundingClientRect().height) || 34;
      // margin-top: -10px, margin-bottom: 6px 반영한 순높이 증가량
      const netShift = Math.max(0, barH - 4);
      if (netShift > 0) {
        homeStyleBackups.push({
          el: doc.body,
          prop: 'backgroundPositionY',
          prev: doc.body.style.backgroundPositionY,
        });
        doc.body.style.backgroundPositionY = `${netShift}px`;
      }
    }
  }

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
    if (instantWrapEl) {
      instantWrapEl.dataset.checked = instantSearch ? '1' : '0';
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
        // Gelbooru 자동완성 드롭다운이 퀵 바를 가리지 않도록 input 이벤트는 인위 발사하지 않는다
        boundInput.value = serialized;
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

  function buildBarElement(theme: 'light' | 'dark', layout: MountAnchor['layout']): HTMLElement {
    ratingButtons.clear();
    quickTagButtons.clear();

    const bar = doc.createElement('div');
    bar.className = GELBOORU_SEARCH_BAR_CLASS;
    bar.setAttribute(BAR_MARK_ATTR, '1');
    bar.dataset.bteTheme = theme;
    bar.dataset.bteLayout = layout;
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Gelbooru 검색 퀵 필터 바');

    // 1. 등급 그룹 (G|S|Q|E 세그먼트 + SFW)
    const ratingGroup = doc.createElement('div');
    ratingGroup.className = 'bte-gb-group';
    const ratingLabel = doc.createElement('span');
    ratingLabel.className = 'bte-gb-label';
    ratingLabel.textContent = '등급';
    ratingGroup.appendChild(ratingLabel);

    const ratingSeg = doc.createElement('div');
    ratingSeg.className = 'bte-gb-seg';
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
      ratingSeg.appendChild(btn);
    }
    ratingGroup.appendChild(ratingSeg);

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

    // 3. 실전 3종 필터 세그먼트 (애니 | AI | 고화질)
    const quickSeg = doc.createElement('div');
    quickSeg.className = 'bte-gb-seg';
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
      quickSeg.appendChild(btn);
    }
    bar.appendChild(quickSeg);

    const sep3 = doc.createElement('span');
    sep3.className = 'bte-gb-sep';
    sep3.setAttribute('aria-hidden', 'true');
    bar.appendChild(sep3);

    // 4. 실행 컨트롤 (즉시 토글 필 / 검색 / 초기화)
    const actions = doc.createElement('div');
    actions.className = 'bte-gb-actions';

    instantWrapEl = doc.createElement('label');
    instantWrapEl.className = 'bte-gb-instant';
    instantWrapEl.dataset.checked = instantSearch ? '1' : '0';
    instantWrapEl.title = '켜면 필터를 누를 때마다 즉시 검색 페이지로 이동합니다';
    chkInstant = doc.createElement('input');
    chkInstant.type = 'checkbox';
    chkInstant.checked = instantSearch;
    chkInstant.addEventListener('change', () => {
      instantSearch = Boolean(chkInstant?.checked);
      if (instantWrapEl) {
        instantWrapEl.dataset.checked = instantSearch ? '1' : '0';
      }
      void saveSearchPrefsFn({ instantSearch }).catch(() => {
        // 저장 실패 시 현재 세션 상태만 유지
      });
      showToast(
        instantSearch
          ? 'Gelbooru 퀵 필터: 클릭 즉시 검색 모드'
          : 'Gelbooru 퀵 필터: 조합 후 검색 버튼 모드',
      );
    });
    const boltIcon = createSvgIcon(doc, ICON_BOLT_PATH, 'bte-gb-icon');
    const instantText = doc.createElement('span');
    instantText.textContent = '즉시';
    instantWrapEl.append(chkInstant, boltIcon, instantText);
    actions.appendChild(instantWrapEl);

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
    btnReset.title = '일반 검색어는 유지하고 퀵 필터(등급·정렬·점수·애니/AI/고화질)만 해제합니다';
    const resetIcon = createSvgIcon(doc, ICON_RESET_PATH, 'bte-gb-icon');
    const resetText = doc.createElement('span');
    resetText.textContent = '초기화';
    btnReset.append(resetIcon, resetText);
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
    restoreHomeSpacing();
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
    instantWrapEl = null;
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

    barEl = buildBarElement(theme, anchor.layout);
    anchor.target.insertAdjacentElement(anchor.position, barEl);
    syncUiFromState();
    adjustHomeSpacing(barEl);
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
