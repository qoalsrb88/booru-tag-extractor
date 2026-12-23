import {
  DEFAULT_GELBOORU_SEARCH_PREFS,
  DEFAULT_SETTINGS,
  PREVIEW_HEIGHT_DEFAULT,
  PREVIEW_HEIGHT_MAX,
  PREVIEW_HEIGHT_MIN,
  PROMPT_FONT_SIZE_DEFAULT,
  PROMPT_FONT_SIZE_MAX,
  PROMPT_FONT_SIZE_MIN,
  PROMPT_FONT_SIZE_STEP,
  SETTINGS_VERSION,
  STORAGE_KEYS,
  UI_FONT_SCALE_DEFAULT,
  UI_FONT_SCALE_MAX,
  UI_FONT_SCALE_MIN,
  UI_FONT_SCALE_STEP,
} from './constants';
import { isValidExtractionPreset } from './presets';
import type {
  DisplayLangMode,
  FormatSettings,
  GelbooruSearchPrefs,
  ImageContextMenuMode,
  PendingAction,
  VlmLineBreakMode,
} from './types';

function isValidImageContextMenuMode(value: unknown): value is ImageContextMenuMode {
  return value === 'quick-copy' || value === 'sidepanel' || value === 'both';
}

function isValidDisplayLangMode(value: unknown): value is DisplayLangMode {
  return value === 'en' || value === 'bi' || value === 'ko';
}

function isValidVlmLineBreakMode(value: unknown): value is VlmLineBreakMode {
  return value === 'block' || value === 'weight' || value === 'sentence';
}

export function clampPreviewHeight(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return PREVIEW_HEIGHT_DEFAULT;
  return Math.max(PREVIEW_HEIGHT_MIN, Math.min(PREVIEW_HEIGHT_MAX, Math.round(num)));
}

export function clampUiFontScale(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return UI_FONT_SCALE_DEFAULT;
  const stepped = Math.round(num / UI_FONT_SCALE_STEP) * UI_FONT_SCALE_STEP;
  return Math.max(UI_FONT_SCALE_MIN, Math.min(UI_FONT_SCALE_MAX, stepped));
}

export function clampPromptFontSize(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return null;
  const stepped = Math.round(num / PROMPT_FONT_SIZE_STEP) * PROMPT_FONT_SIZE_STEP;
  const clamped = Math.max(PROMPT_FONT_SIZE_MIN, Math.min(PROMPT_FONT_SIZE_MAX, stepped));
  return Number(clamped.toFixed(1));
}

export function resolvePromptFontSize(
  uiFontScale: number,
  promptFontSize: number | null,
): number {
  const explicit = clampPromptFontSize(promptFontSize);
  if (explicit !== null) return explicit;
  const scale = clampUiFontScale(uiFontScale) / 100;
  return clampPromptFontSize(PROMPT_FONT_SIZE_DEFAULT * scale) ?? PROMPT_FONT_SIZE_DEFAULT;
}

export function needsSettingsMigration(raw: Partial<FormatSettings> | undefined): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const ver = typeof raw.settingsVersion === 'number' ? raw.settingsVersion : 1;
  return ver < SETTINGS_VERSION;
}

export function mergeSettings(raw: Partial<FormatSettings> | undefined): FormatSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_SETTINGS);
  }

  const isLegacyV1 = needsSettingsMigration(raw);
  const extractionPreset = isLegacyV1
    ? DEFAULT_SETTINGS.extractionPreset
    : isValidExtractionPreset(raw.extractionPreset)
      ? raw.extractionPreset
      : DEFAULT_SETTINGS.extractionPreset;

  const includeDesignProps = isLegacyV1
    ? DEFAULT_SETTINGS.includeDesignProps
    : typeof raw.includeDesignProps === 'boolean'
      ? raw.includeDesignProps
      : DEFAULT_SETTINGS.includeDesignProps;

  // v1 -> v2 1회 마이그레이션: 기존 블랙리스트·모델·높이 등은 유지하되 문법 기본값(NAI: escapeParens=false)만 전환
  const escapeParens = isLegacyV1
    ? DEFAULT_SETTINGS.escapeParens
    : typeof raw.escapeParens === 'boolean'
      ? raw.escapeParens
      : DEFAULT_SETTINGS.escapeParens;

  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    settingsVersion: SETTINGS_VERSION,
    extractionPreset,
    includeDesignProps,
    escapeParens,
    trailingComma:
      typeof raw.trailingComma === 'boolean'
        ? raw.trailingComma
        : DEFAULT_SETTINGS.trailingComma,
    lineBreakByCategory:
      typeof raw.lineBreakByCategory === 'boolean'
        ? raw.lineBreakByCategory
        : DEFAULT_SETTINGS.lineBreakByCategory,
    enabledCategories: {
      ...DEFAULT_SETTINGS.enabledCategories,
      ...(raw.enabledCategories ?? {}),
    },
    blacklist: Array.isArray(raw.blacklist) ? raw.blacklist : DEFAULT_SETTINGS.blacklist,
    previewHeight: clampPreviewHeight(raw.previewHeight),
    showPageQuickCopy:
      typeof raw.showPageQuickCopy === 'boolean'
        ? raw.showPageQuickCopy
        : DEFAULT_SETTINGS.showPageQuickCopy,
    showGelbooruSearchBar:
      typeof raw.showGelbooruSearchBar === 'boolean'
        ? raw.showGelbooruSearchBar
        : DEFAULT_SETTINGS.showGelbooruSearchBar,
    imageContextMenuMode: isValidImageContextMenuMode(raw.imageContextMenuMode)
      ? raw.imageContextMenuMode
      : DEFAULT_SETTINGS.imageContextMenuMode,
    displayLangMode: isValidDisplayLangMode(raw.displayLangMode)
      ? raw.displayLangMode
      : DEFAULT_SETTINGS.displayLangMode,
    vlmLineBreakMode: isValidVlmLineBreakMode(raw.vlmLineBreakMode)
      ? raw.vlmLineBreakMode
      : DEFAULT_SETTINGS.vlmLineBreakMode,
    enableOnlineTagTranslate:
      typeof raw.enableOnlineTagTranslate === 'boolean'
        ? raw.enableOnlineTagTranslate
        : DEFAULT_SETTINGS.enableOnlineTagTranslate,
    uiFold: {
      threshold:
        typeof raw.uiFold?.threshold === 'boolean'
          ? raw.uiFold.threshold
          : DEFAULT_SETTINGS.uiFold.threshold,
      vlm:
        typeof raw.uiFold?.vlm === 'boolean'
          ? raw.uiFold.vlm
          : DEFAULT_SETTINGS.uiFold.vlm,
      tags:
        typeof raw.uiFold?.tags === 'boolean'
          ? raw.uiFold.tags
          : DEFAULT_SETTINGS.uiFold.tags,
    },
    uiFontScale: clampUiFontScale(raw.uiFontScale),
    promptFontSize: clampPromptFontSize(raw.promptFontSize),
  };
}

export async function loadSettings(): Promise<FormatSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const raw = result[STORAGE_KEYS.SETTINGS] as Partial<FormatSettings> | undefined;
  const merged = mergeSettings(raw);
  if (needsSettingsMigration(raw)) {
    await saveSettings(merged);
  }
  return merged;
}

export async function saveSettings(settings: FormatSettings): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.SETTINGS]: {
      ...settings,
      settingsVersion: SETTINGS_VERSION,
    },
  });
}

export function mergeGelbooruSearchPrefs(
  raw: Partial<GelbooruSearchPrefs> | undefined,
): GelbooruSearchPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_GELBOORU_SEARCH_PREFS };
  }
  return {
    instantSearch:
      typeof raw.instantSearch === 'boolean'
        ? raw.instantSearch
        : DEFAULT_GELBOORU_SEARCH_PREFS.instantSearch,
  };
}

export async function loadGelbooruSearchPrefs(): Promise<GelbooruSearchPrefs> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ...DEFAULT_GELBOORU_SEARCH_PREFS };
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.GELBOORU_SEARCH_PREFS);
  const raw = result[STORAGE_KEYS.GELBOORU_SEARCH_PREFS] as
    | Partial<GelbooruSearchPrefs>
    | undefined;
  return mergeGelbooruSearchPrefs(raw);
}

export async function saveGelbooruSearchPrefs(prefs: GelbooruSearchPrefs): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.GELBOORU_SEARCH_PREFS]: mergeGelbooruSearchPrefs(prefs),
  });
}

function pendingActionKey(windowId?: number): string {
  return windowId !== undefined
    ? `${STORAGE_KEYS.PENDING_ACTION}.w${windowId}`
    : STORAGE_KEYS.PENDING_ACTION;
}

export async function setPendingAction(action: PendingAction): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return;
  await chrome.storage.session.set({
    [pendingActionKey(action.windowId)]: action,
  });
}

export async function consumePendingAction(
  expectedWindowId?: number,
): Promise<PendingAction | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return null;
  const key = pendingActionKey(expectedWindowId);
  const result = await chrome.storage.session.get(key);
  const action = (result[key] as PendingAction | undefined) ?? null;
  if (!action) return null;
  if (expectedWindowId !== undefined && action.windowId !== expectedWindowId) {
    return null;
  }
  await chrome.storage.session.remove(key);
  return action;
}
