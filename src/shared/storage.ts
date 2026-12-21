import {
  DEFAULT_SETTINGS,
  PREVIEW_HEIGHT_DEFAULT,
  PREVIEW_HEIGHT_MAX,
  PREVIEW_HEIGHT_MIN,
  STORAGE_KEYS,
} from './constants';
import type { FormatSettings, PendingAction } from './types';

export function clampPreviewHeight(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return PREVIEW_HEIGHT_DEFAULT;
  return Math.max(PREVIEW_HEIGHT_MIN, Math.min(PREVIEW_HEIGHT_MAX, Math.round(num)));
}

export function mergeSettings(raw: Partial<FormatSettings> | undefined): FormatSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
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
  };
}

export async function loadSettings(): Promise<FormatSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return mergeSettings(result[STORAGE_KEYS.SETTINGS] as Partial<FormatSettings> | undefined);
}

export async function saveSettings(settings: FormatSettings): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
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
