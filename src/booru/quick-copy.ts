import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import type { ClassifyTagsResponse, RuntimeMessage } from '../shared/messages';
import {
  createEmptyClassificationMap,
  getPresetLabel,
  hasClassification,
} from '../shared/presets';
import { loadSettings, mergeSettings } from '../shared/storage';
import { buildCopyText, filterTagsForCopy, normalizeTagName } from '../shared/tag-format';
import type {
  BooruSiteId,
  FormatSettings,
  TagClassificationMap,
  TagItem,
} from '../shared/types';
import {
  detectBooruSite,
  extractFallbackTagsFromThumb,
  findBooruPostActionAnchor,
  findBooruThumbCards,
  isBooruPostUrl,
  parseBooruDocument,
  parseDanbooruPostJson,
  type BooruThumbCardTarget,
} from './parsers';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = '__bte-quick-copy-style';
const POST_BTN_ATTR = 'data-bte-post-copy';
const CARD_BAR_ATTR = 'data-bte-card-bar';
const CARD_MARK_ATTR = 'data-bte-injected';
const MAX_TAG_CACHE_SIZE = 300;
const DOM_BATCH_SIZE = 20;

const ICON_COPY_PATH =
  'M16 1H6c-1.1 0-2 .9-2 2v12h2V3h10V1zm3 4H10c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h9c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H10V7h9v14z';
const ICON_CHECK_PATH = 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z';
const ICON_ERROR_PATH =
  'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z';

type ButtonState = 'idle' | 'busy' | 'done' | 'error';

export type QuickCopyClassifyResult =
  | TagClassificationMap
  | { packLoaded: boolean; classifications: TagClassificationMap };

export interface BooruQuickCopyOptions {
  doc?: Document;
  url?: string;
  fetchFn?: typeof fetch;
  copyTextFn?: (text: string) => Promise<void>;
  showToast?: (text: string) => void;
  loadSettingsFn?: () => Promise<FormatSettings>;
  /** TagOrganizer 시맨틱 분류 요청 함수 (기본: Service Worker CLASSIFY_TAGS 메시지) */
  classifyTagsFn?: (tags: readonly TagItem[]) => Promise<QuickCopyClassifyResult>;
  /** 테스트에서 rAF 대기 없이 즉시 DOM 주입할 때 사용 */
  syncBatch?: boolean;
}

export interface BooruQuickCopyController {
  refresh: () => void;
  setEnabled: (enabled: boolean) => void;
  destroy: () => void;
}

const EMPTY_DISABLED_SET: ReadonlySet<string> = new Set<string>();

async function defaultClassifyTagsViaSw(
  tags: readonly TagItem[],
): Promise<QuickCopyClassifyResult> {
  if (tags.length === 0) return { packLoaded: true, classifications: {} };
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return { packLoaded: false, classifications: {} };
  }
  const res = (await chrome.runtime.sendMessage({
    type: 'CLASSIFY_TAGS',
    tags: tags.map((t) => ({ name: t.name, category: t.category })),
  } satisfies RuntimeMessage)) as ClassifyTagsResponse | undefined;
  if (!res?.ok) {
    throw new Error(res?.error || '태그 분류 응답을 받지 못했습니다.');
  }
  return {
    packLoaded: Boolean(res.packLoaded),
    classifications: res.classifications ?? {},
  };
}

function normalizeClassifyResult(raw: QuickCopyClassifyResult): {
  packLoaded: boolean;
  classifications: TagClassificationMap;
} {
  if (
    raw &&
    typeof raw === 'object' &&
    Object.prototype.hasOwnProperty.call(raw, 'packLoaded') &&
    typeof (raw as { packLoaded?: unknown }).packLoaded === 'boolean'
  ) {
    const typed = raw as { packLoaded: boolean; classifications?: TagClassificationMap };
    return {
      packLoaded: typed.packLoaded,
      classifications: typed.classifications ?? {},
    };
  }
  const map = (raw ?? {}) as TagClassificationMap;
  return {
    packLoaded: Object.keys(map).length > 0,
    classifications: map,
  };
}

function createSvgIcon(doc: Document, pathData: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('bte-icon');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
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

async function defaultWriteTextToClipboard(text: string, doc: Document): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 비동기 지연 등으로 포커스/권한 오류가 나면 아래 textarea 폴백 시도
    }
  }

  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
  (doc.body || doc.documentElement).appendChild(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = typeof doc.execCommand === 'function' && doc.execCommand('copy');
    if (!ok) {
      throw new Error('클립보드에 접근할 수 없습니다.');
    }
  } finally {
    area.remove();
  }
}

const SCOPED_STYLE_CSS = `
.bte-post-bar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  margin: 0 0 8px 0;
}

.bte-post-inline {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  margin-left: 6px;
}

.bte-post-btn,
.bte-card-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Malgun Gothic', sans-serif;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  box-sizing: border-box;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.bte-post-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 12px;
}

.bte-card-bar {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
  flex: 0 0 auto;
  margin: 5px 0 2px;
  padding: 0;
  line-height: 1;
}

/* Gelbooru / Safebooru / Rule34 썸네일 카드가 가로 flex·고정 높이일 때 세로 정렬 보장 */
article.thumbnail-preview[data-bte-injected="1"],
span.thumb[data-bte-injected="1"] {
  display: inline-flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: flex-end !important;
  height: auto !important;
  min-height: 206px;
  padding-bottom: 4px;
  vertical-align: top;
  box-sizing: border-box;
}

article.thumbnail-preview[data-bte-injected="1"] > a,
span.thumb[data-bte-injected="1"] > a {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  width: 100%;
}

#post-list-posts > li[data-bte-injected="1"] {
  height: auto !important;
}

.bte-card-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  font-size: 11px;
  max-width: 100%;
}

/* 라이트 테마 (Danbooru 기본, Gelbooru, Safebooru 등) */
.bte-post-btn[data-bte-theme="light"],
.bte-card-btn[data-bte-theme="light"] {
  background: #f8fafc;
  color: #1e3a8a;
  border: 1px solid #cbd5e1;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.bte-post-btn[data-bte-theme="light"]:hover,
.bte-card-btn[data-bte-theme="light"]:hover {
  background: #eff6ff;
  border-color: #60a5fa;
  color: #1d4ed8;
}

/* 다크 테마 (Danbooru Dark, Yande.re, Konachan 등) */
.bte-post-btn[data-bte-theme="dark"],
.bte-card-btn[data-bte-theme="dark"] {
  background: rgba(30, 41, 59, 0.9);
  color: #bfdbfe;
  border: 1px solid rgba(148, 163, 184, 0.34);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}

.bte-post-btn[data-bte-theme="dark"]:hover,
.bte-card-btn[data-bte-theme="dark"]:hover {
  background: rgba(37, 99, 235, 0.26);
  border-color: #60a5fa;
  color: #eff6ff;
}

/* 공통 아이콘 및 상태 스타일 (AIS-Bookmark 영감 상태 머신) */
.bte-icon {
  width: 13px;
  height: 13px;
  fill: currentColor;
  flex-shrink: 0;
}

.bte-card-btn .bte-icon {
  width: 11px;
  height: 11px;
}

.bte-post-btn[data-state="busy"],
.bte-card-btn[data-state="busy"] {
  cursor: progress;
  opacity: 0.8;
}

.bte-post-btn[data-state="busy"] .bte-icon,
.bte-card-btn[data-state="busy"] .bte-icon {
  animation: bte-pulse 0.9s ease-in-out infinite;
}

.bte-post-btn[data-state="done"],
.bte-card-btn[data-state="done"] {
  background: #dcfce7 !important;
  border-color: #22c55e !important;
  color: #15803d !important;
}

.bte-post-btn[data-bte-theme="dark"][data-state="done"],
.bte-card-btn[data-bte-theme="dark"][data-state="done"] {
  background: rgba(22, 163, 74, 0.24) !important;
  border-color: #4ade80 !important;
  color: #86efac !important;
}

.bte-post-btn[data-state="error"],
.bte-card-btn[data-state="error"] {
  background: #fee2e2 !important;
  border-color: #ef4444 !important;
  color: #b91c1c !important;
}

.bte-post-btn[data-bte-theme="dark"][data-state="error"],
.bte-card-btn[data-bte-theme="dark"][data-state="error"] {
  background: rgba(220, 38, 38, 0.25) !important;
  border-color: #f87171 !important;
  color: #fecaca !important;
}

@keyframes bte-pulse {
  50% {
    opacity: 0.35;
  }
}
`;

function ensureScopedStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SCOPED_STYLE_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

function setButtonVisual(
  doc: Document,
  btn: HTMLButtonElement,
  state: ButtonState,
  label: string,
): void {
  btn.dataset.state = state;
  const iconPath =
    state === 'done'
      ? ICON_CHECK_PATH
      : state === 'error'
        ? ICON_ERROR_PATH
        : ICON_COPY_PATH;
  const iconEl = createSvgIcon(doc, iconPath);
  const textEl = doc.createElement('span');
  textEl.textContent = label;
  btn.replaceChildren(iconEl, textEl);
}

function isExtensionContextInvalidated(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /context invalidated/i.test(msg);
}

/**
 * 지원되는 Booru 웹사이트(포스트 상세 + 검색/목록 썸네일)에 퀵 복사 버튼을 자동 주입한다.
 * 비-Booru 페이지에서는 아무 작업도 수행하지 않고 null을 반환한다.
 */
export function initBooruQuickCopy(
  options: BooruQuickCopyOptions = {},
): BooruQuickCopyController | null {
  const doc = options.doc ?? document;
  const getCurrentUrl = (): string =>
    options.url ?? doc.defaultView?.location?.href ?? location.href;
  const detectedSite = detectBooruSite(getCurrentUrl());
  if (!detectedSite) return null;
  const site: BooruSiteId = detectedSite;

  const fetchFn = options.fetchFn ?? globalThis.fetch?.bind(globalThis);
  const copyTextFn =
    options.copyTextFn ?? ((text: string) => defaultWriteTextToClipboard(text, doc));
  const showToast = options.showToast ?? (() => {});
  const loadSettingsFn = options.loadSettingsFn ?? loadSettings;
  const classifyTagsFn = options.classifyTagsFn ?? defaultClassifyTagsViaSw;

  let settings: FormatSettings = structuredClone(DEFAULT_SETTINGS);
  let enabled = settings.showPageQuickCopy;
  let destroyed = false;
  let observer: MutationObserver | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  const buttonResetTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  const postTagsCache = new Map<string, TagItem[]>();
  const tagClassifications = createEmptyClassificationMap();
  let hasClassifications = false;
  let packUnavailable = false;
  let pendingPostPrefetch: Promise<void> | null = null;

  function hasMissingClassifications(tags: readonly TagItem[]): boolean {
    if (settings.extractionPreset === 'raw-all' || packUnavailable) return false;
    for (const t of tags) {
      const norm = normalizeTagName(t.name);
      if (norm && !hasClassification(tagClassifications, t.category, norm)) return true;
    }
    return false;
  }

  async function ensureClassified(tags: readonly TagItem[]): Promise<void> {
    if (settings.extractionPreset === 'raw-all' || packUnavailable || tags.length === 0) return;
    const missing: TagItem[] = [];
    const seen = new Set<string>();
    for (const t of tags) {
      const norm = normalizeTagName(t.name);
      if (!norm) continue;
      const dedupeKey = `${t.category}:${norm}`;
      if (seen.has(dedupeKey) || hasClassification(tagClassifications, t.category, norm)) {
        continue;
      }
      seen.add(dedupeKey);
      missing.push(t);
    }
    if (missing.length === 0) return;

    const { packLoaded, classifications: mapped } = normalizeClassifyResult(
      await classifyTagsFn(missing),
    );
    if (!packLoaded) {
      packUnavailable = true;
      return;
    }
    const keys = Object.keys(mapped);
    if (keys.length > 0) {
      for (const k of keys) {
        tagClassifications[k] = mapped[k];
      }
      hasClassifications = true;
    }
  }

  function prefetchPostClassifications(): void {
    if (destroyed || !enabled || settings.extractionPreset === 'raw-all') return;
    const currentUrl = getCurrentUrl();
    if (!isBooruPostUrl(currentUrl)) return;
    const parsed = parseBooruDocument(doc, currentUrl);
    if (!parsed || parsed.tags.length === 0) return;
    if (!hasMissingClassifications(parsed.tags)) return;

    const job = ensureClassified(parsed.tags)
      .catch(() => {
        // 프리패치 실패 시 클릭 시점 안전 폴백 유지
      })
      .finally(() => {
        if (pendingPostPrefetch === job) {
          pendingPostPrefetch = null;
        }
      });
    pendingPostPrefetch = job;
  }

  function updateInjectedButtonTitles(): void {
    const presetLabel = getPresetLabel(settings.extractionPreset);
    doc.querySelectorAll<HTMLButtonElement>(`[${POST_BTN_ATTR}="1"]`).forEach((btn) => {
      btn.title = `현재 포스트 태그 즉시 복사 · ${presetLabel} (Booru Tag Extractor)`;
    });
  }

  function cacheTags(postUrl: string, tags: TagItem[]): void {
    if (tags.length === 0) return;
    if (postTagsCache.size >= MAX_TAG_CACHE_SIZE) {
      const oldestKey = postTagsCache.keys().next().value;
      if (oldestKey) postTagsCache.delete(oldestKey);
    }
    postTagsCache.set(postUrl, tags);
  }

  function scheduleButtonReset(btn: HTMLButtonElement, delayMs: number, defaultLabel: string): void {
    const prev = buttonResetTimers.get(btn);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      if (btn.isConnected && btn.dataset.state !== 'busy') {
        setButtonVisual(doc, btn, 'idle', defaultLabel);
      }
    }, delayMs);
    buttonResetTimers.set(btn, timer);
  }

  async function resolveThumbTags(target: BooruThumbCardTarget): Promise<{
    tags: TagItem[];
    usedFallback: boolean;
  }> {
    const cached = postTagsCache.get(target.postUrl);
    if (cached && cached.length > 0) {
      return { tags: cached, usedFallback: false };
    }

    if (fetchFn) {
      // 1) Danbooru: 경량 동일 출처 JSON API 우선 (카테고리 100% 보존)
      if (site === 'danbooru' && target.postId) {
        try {
          const jsonUrl = new URL(`/posts/${target.postId}.json`, target.postUrl).toString();
          const res = await fetchFn(jsonUrl, {
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const json: unknown = await res.json();
            const parsed = parseDanbooruPostJson(json, target.postUrl);
            if (parsed && parsed.tags.length > 0) {
              cacheTags(target.postUrl, parsed.tags);
              return { tags: parsed.tags, usedFallback: false };
            }
          }
        } catch {
          // JSON 실패 시 아래 HTML 파싱 폴백 시도
        }
      }

      // 2) 전 Booru 공통: 동일 출처 포스트 HTML 조회 후 기존 6종 파서 재사용
      try {
        const res = await fetchFn(target.postUrl, { credentials: 'same-origin' });
        if (res.ok) {
          const html = await res.text();
          const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
          const parsed = parseBooruDocument(parsedDoc, target.postUrl);
          if (parsed && parsed.tags.length > 0) {
            cacheTags(target.postUrl, parsed.tags);
            return { tags: parsed.tags, usedFallback: false };
          }
        }
      } catch {
        // 네트워크 오류 시 썸네일 DOM 속성 폴백
      }
    }

    // 3) 최종 폴백: 썸네일 카드 DOM 속성(data-tags / img title)
    const fallbackTags = extractFallbackTagsFromThumb(target.card, site);
    if (fallbackTags.length > 0) {
      cacheTags(target.postUrl, fallbackTags);
    }
    return { tags: fallbackTags, usedFallback: true };
  }

  async function copyTagsList(
    btn: HTMLButtonElement,
    tags: TagItem[],
    defaultLabel: string,
    contextLabel: string,
  ): Promise<void> {
    const filterOpts = hasClassifications
      ? { classifications: tagClassifications, packAvailable: true }
      : { packAvailable: false };
    const filtered = filterTagsForCopy(tags, settings, EMPTY_DISABLED_SET, filterOpts);
    const copyText = buildCopyText(tags, settings, EMPTY_DISABLED_SET, filterOpts);
    const basePresetLabel = getPresetLabel(settings.extractionPreset);
    const presetLabel =
      settings.extractionPreset !== 'raw-all' && !hasClassifications
        ? `${basePresetLabel} (폴백)`
        : basePresetLabel;

    if (!copyText || filtered.length === 0) {
      setButtonVisual(doc, btn, 'error', '태그 0개');
      scheduleButtonReset(btn, 1800, defaultLabel);
      showToast(`'${presetLabel}' 프리셋·블랙리스트 설정으로 복사할 태그가 없습니다.`);
      return;
    }

    // 클릭 제스처를 잃지 않도록 첫 await 이전에 즉시 클립보드 쓰기를 시작한다
    const writePromise = copyTextFn(copyText);
    try {
      await writePromise;
      setButtonVisual(doc, btn, 'done', `복사됨 (${filtered.length})`);
      scheduleButtonReset(btn, 1800, defaultLabel);
      showToast(
        `${filtered.length}개 태그 복사됨 · ${presetLabel}${contextLabel ? ` (${contextLabel})` : ''}`,
      );
    } catch (err) {
      setButtonVisual(doc, btn, 'error', '다시 클릭');
      scheduleButtonReset(btn, 2200, defaultLabel);
      const msg = isExtensionContextInvalidated(err)
        ? '확장이 다시 로드됐습니다. 페이지를 새로고침해 주세요.'
        : '태그 준비 완료! 버튼을 한 번 더 누르면 즉시 복사됩니다.';
      showToast(msg);
    }
  }

  function createPostCopyButton(theme: 'light' | 'dark'): HTMLButtonElement {
    const defaultLabel = '태그 복사';
    const presetLabel = getPresetLabel(settings.extractionPreset);
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'bte-post-btn';
    btn.dataset.bteTheme = theme;
    btn.setAttribute(POST_BTN_ATTR, '1');
    btn.title = `현재 포스트 태그 즉시 복사 · ${presetLabel} (Booru Tag Extractor)`;
    btn.setAttribute('aria-label', '현재 포스트 태그 즉시 복사');
    setButtonVisual(doc, btn, 'idle', defaultLabel);

    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.dataset.state === 'busy') return;

      const parsed = parseBooruDocument(doc, getCurrentUrl());
      if (!parsed || parsed.tags.length === 0) {
        setButtonVisual(doc, btn, 'error', '태그 없음');
        scheduleButtonReset(btn, 1800, defaultLabel);
        showToast('이 페이지에서 추출할 Booru 태그를 찾지 못했습니다.');
        return;
      }

      const ctxLabel = parsed.postId ? `#${parsed.postId}` : '';

      // 프리패치가 이미 완료되고 미분류 태그가 없거나 raw-all이면 await 없이 동기 틱에서 즉시 클립보드 복사 시작
      if (
        settings.extractionPreset === 'raw-all' ||
        packUnavailable ||
        (!pendingPostPrefetch && !hasMissingClassifications(parsed.tags))
      ) {
        void copyTagsList(btn, parsed.tags, defaultLabel, ctxLabel);
        return;
      }

      setButtonVisual(doc, btn, 'busy', '분류 중…');
      void (async () => {
        try {
          await pendingPostPrefetch;
          await ensureClassified(parsed.tags);
          await copyTagsList(btn, parsed.tags, defaultLabel, ctxLabel);
        } catch (err) {
          setButtonVisual(doc, btn, 'error', '복사 실패');
          scheduleButtonReset(btn, 2200, defaultLabel);
          showToast(
            isExtensionContextInvalidated(err)
              ? '확장이 다시 로드됐습니다. 페이지를 새로고침해 주세요.'
              : '태그 분류 중 오류가 발생했습니다.',
          );
        }
      })();
    });

    return btn;
  }

  function createCardCopyButton(
    target: BooruThumbCardTarget,
    theme: 'light' | 'dark',
  ): HTMLButtonElement {
    const defaultLabel = '태그 복사';
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'bte-card-btn';
    btn.dataset.bteTheme = theme;
    btn.title = `포스트 ${target.postId ? `#${target.postId} ` : ''}태그 즉시 복사 (Booru Tag Extractor)`;
    btn.setAttribute('aria-label', '이 항목의 태그 즉시 복사');
    setButtonVisual(doc, btn, 'idle', defaultLabel);

    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.dataset.state === 'busy') return;

      const ctxLabel = target.postId ? `#${target.postId}` : '';

      // 태그와 분류가 모두 캐시되어 있으면 동기 틱에서 즉시 복사
      const cached = postTagsCache.get(target.postUrl);
      if (cached && cached.length > 0 && !hasMissingClassifications(cached)) {
        void copyTagsList(btn, cached, defaultLabel, ctxLabel);
        return;
      }

      setButtonVisual(doc, btn, 'busy', '추출 중…');
      void (async () => {
        try {
          const tags = cached && cached.length > 0 ? cached : (await resolveThumbTags(target)).tags;
          if (tags.length === 0) {
            setButtonVisual(doc, btn, 'error', '태그 없음');
            scheduleButtonReset(btn, 1800, defaultLabel);
            showToast('해당 포스트에서 태그를 찾지 못했습니다.');
            return;
          }
          await ensureClassified(tags);
          await copyTagsList(btn, tags, defaultLabel, ctxLabel);
        } catch (err) {
          setButtonVisual(doc, btn, 'error', '복사 실패');
          scheduleButtonReset(btn, 2200, defaultLabel);
          showToast(
            isExtensionContextInvalidated(err)
              ? '확장이 다시 로드됐습니다. 페이지를 새로고침해 주세요.'
              : '태그를 가져오지 못했습니다.',
          );
        }
      })();
    });

    return btn;
  }

  function ensurePostButton(theme: 'light' | 'dark'): void {
    const currentUrl = getCurrentUrl();
    if (!isBooruPostUrl(currentUrl)) return;
    if (doc.querySelector(`[${POST_BTN_ATTR}="1"]`)) return;

    const anchor = findBooruPostActionAnchor(doc, site);
    if (!anchor) return;

    const btn = createPostCopyButton(theme);
    if (anchor.mode === 'inline') {
      const wrap = doc.createElement('span');
      wrap.className = 'bte-post-inline';
      wrap.appendChild(btn);
      anchor.container.appendChild(wrap);
    } else {
      const bar = doc.createElement('div');
      bar.className = 'bte-post-bar';
      bar.appendChild(btn);
      anchor.container.insertAdjacentElement(
        anchor.mode === 'before' ? 'beforebegin' : 'afterend',
        bar,
      );
    }
  }

  function injectCardTargets(targets: BooruThumbCardTarget[], theme: 'light' | 'dark'): void {
    const pending = targets.filter(
      (t) =>
        t.card.getAttribute(CARD_MARK_ATTR) !== '1' ||
        !t.insertTarget.querySelector(`[${CARD_BAR_ATTR}="1"]`),
    );
    if (pending.length === 0) return;

    const mountOne = (t: BooruThumbCardTarget) => {
      if (destroyed || !enabled || !t.insertTarget.isConnected) return;
      if (t.insertTarget.querySelector(`[${CARD_BAR_ATTR}="1"]`)) {
        t.card.setAttribute(CARD_MARK_ATTR, '1');
        return;
      }
      const bar = doc.createElement('div');
      bar.className = 'bte-card-bar';
      bar.setAttribute(CARD_BAR_ATTR, '1');
      bar.appendChild(createCardCopyButton(t, theme));
      t.insertTarget.appendChild(bar);
      t.card.setAttribute(CARD_MARK_ATTR, '1');
    };

    if (options.syncBatch || pending.length <= DOM_BATCH_SIZE || typeof requestAnimationFrame !== 'function') {
      for (const item of pending) mountOne(item);
      return;
    }

    // 대량 썸네일 페이지에서 메인 스레드를 막지 않도록 rAF 배치 주입
    let idx = 0;
    const step = () => {
      if (destroyed || !enabled) return;
      const end = Math.min(idx + DOM_BATCH_SIZE, pending.length);
      for (; idx < end; idx++) {
        mountOne(pending[idx]);
      }
      if (idx < pending.length) {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  }

  function removeAllInjectedUi(): void {
    doc.querySelectorAll('.bte-post-inline, .bte-post-bar, .bte-card-bar').forEach((el) => {
      el.remove();
    });
    doc.querySelectorAll(`[${CARD_MARK_ATTR}="1"]`).forEach((el) => {
      el.removeAttribute(CARD_MARK_ATTR);
    });
  }

  function refresh(): void {
    if (destroyed) return;
    if (!enabled) {
      removeAllInjectedUi();
      return;
    }
    if (!doc.body) return;
    ensureScopedStyle(doc);
    const theme = detectPageTheme(doc);
    ensurePostButton(theme);
    prefetchPostClassifications();
    const currentUrl = getCurrentUrl();
    const cards = findBooruThumbCards(doc, site, currentUrl);
    injectCardTargets(cards, theme);
  }

  function isOwnMutationNode(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    return Boolean(
      node.id === STYLE_ID ||
        node.id === '__bte-gelbooru-search-style' ||
        node.classList.contains('bte-post-inline') ||
        node.classList.contains('bte-post-bar') ||
        node.classList.contains('bte-card-bar') ||
        node.classList.contains('bte-gb-bar') ||
        node.closest?.('.bte-post-inline, .bte-post-bar, .bte-card-bar, .bte-gb-bar'),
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
      removeAllInjectedUi();
    }
  }

  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (destroyed || areaName !== 'local') return;
    const change = changes[STORAGE_KEYS.SETTINGS];
    if (!change) return;
    const next = mergeSettings(change.newValue as Partial<FormatSettings> | undefined);
    const prevEnabled = enabled;
    settings = next;
    updateInjectedButtonTitles();
    if (next.showPageQuickCopy !== prevEnabled) {
      setEnabled(next.showPageQuickCopy);
    } else if (enabled) {
      prefetchPostClassifications();
    }
  };

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener(onStorageChanged);
  }

  // 초기 설정 로드 후 버튼 주입 시작 (기본값 true인 경우에도 최신 설정 반영 후 표시)
  void (async () => {
    try {
      const loaded = await loadSettingsFn();
      if (destroyed) return;
      settings = loaded;
      setEnabled(loaded.showPageQuickCopy);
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
      removeAllInjectedUi();
      doc.getElementById(STYLE_ID)?.remove();
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      }
    },
  };
}
