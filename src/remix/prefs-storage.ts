/**
 * 리믹스 UI 선호 설정(심플/고급 모드·탭 표시·마지막 옵션) 및 사용자 레시피 저장소
 * 가벼운 JSON 메타데이터만 chrome.storage.local에 저장한다.
 */
import {
  BUILTIN_REMIX_RECIPES,
  sanitizeRemixRecipe,
  type RemixConflictPolicy,
  type RemixCreativityMode,
  type RemixOutputProfile,
  type RemixRecipe,
  type RemixSlotLock,
  type RemixUiMode,
} from '../remix-core';
import { STORAGE_KEYS } from '../shared/constants';

export interface RemixPreferences {
  /** 심플 모드(기본) / 고급 모드 */
  uiMode: RemixUiMode;
  /** 상단 내비게이션에 '리믹스' 확장팩 탭 표시 여부 (기본: true) */
  showRemixTab: boolean;
  /** 마지막 선택된 레시피 ID */
  activeRecipeId: string;
  creativity: RemixCreativityMode;
  outputProfile: RemixOutputProfile;
  conflictPolicy: RemixConflictPolicy;
  lockedSlots: RemixSlotLock[];
  generateThreeVariants: boolean;
  includeKorean: boolean;
}

export const DEFAULT_REMIX_PREFS: RemixPreferences = {
  uiMode: 'simple',
  showRemixTab: true,
  activeRecipeId: BUILTIN_REMIX_RECIPES[1].id, // 디자인 하이브리드
  creativity: 'balanced',
  outputProfile: 'novelai-v5-hybrid',
  conflictPolicy: 'harmonize',
  lockedSlots: [],
  generateThreeVariants: false,
  includeKorean: true,
};

const VALID_CREATIVITY = new Set<RemixCreativityMode>([
  'strict',
  'balanced',
  'creative',
  'avantgarde',
]);
const VALID_PROFILE = new Set<RemixOutputProfile>([
  'novelai-v5-hybrid',
  'tags-only',
  'natural-prose',
]);
const VALID_CONFLICT = new Set<RemixConflictPolicy>([
  'primary-first',
  'harmonize',
  'creative-twist',
]);
const VALID_LOCKS = new Set<RemixSlotLock>(['appearance', 'outfit', 'pose', 'lighting']);

export function mergeRemixPrefs(
  raw: Partial<RemixPreferences> | undefined,
): RemixPreferences {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_REMIX_PREFS);
  }
  const lockedSlots: RemixSlotLock[] = Array.isArray(raw.lockedSlots)
    ? raw.lockedSlots.filter((l): l is RemixSlotLock => VALID_LOCKS.has(l))
    : [];

  return {
    uiMode: raw.uiMode === 'advanced' ? 'advanced' : 'simple',
    showRemixTab:
      typeof raw.showRemixTab === 'boolean'
        ? raw.showRemixTab
        : DEFAULT_REMIX_PREFS.showRemixTab,
    activeRecipeId:
      typeof raw.activeRecipeId === 'string' && raw.activeRecipeId.trim()
        ? raw.activeRecipeId.trim()
        : DEFAULT_REMIX_PREFS.activeRecipeId,
    creativity: VALID_CREATIVITY.has(raw.creativity as RemixCreativityMode)
      ? (raw.creativity as RemixCreativityMode)
      : DEFAULT_REMIX_PREFS.creativity,
    outputProfile: VALID_PROFILE.has(raw.outputProfile as RemixOutputProfile)
      ? (raw.outputProfile as RemixOutputProfile)
      : DEFAULT_REMIX_PREFS.outputProfile,
    conflictPolicy: VALID_CONFLICT.has(raw.conflictPolicy as RemixConflictPolicy)
      ? (raw.conflictPolicy as RemixConflictPolicy)
      : DEFAULT_REMIX_PREFS.conflictPolicy,
    lockedSlots: Array.from(new Set(lockedSlots)),
    generateThreeVariants: Boolean(raw.generateThreeVariants),
    includeKorean:
      typeof raw.includeKorean === 'boolean'
        ? raw.includeKorean
        : DEFAULT_REMIX_PREFS.includeKorean,
  };
}

export async function loadRemixPrefs(): Promise<RemixPreferences> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return structuredClone(DEFAULT_REMIX_PREFS);
  }
  const res = await chrome.storage.local.get(STORAGE_KEYS.REMIX_PREFS);
  return mergeRemixPrefs(res[STORAGE_KEYS.REMIX_PREFS] as Partial<RemixPreferences> | undefined);
}

export async function saveRemixPrefs(prefs: RemixPreferences): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.REMIX_PREFS]: mergeRemixPrefs(prefs),
  });
}

export async function loadCustomRecipes(): Promise<RemixRecipe[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }
  const res = await chrome.storage.local.get(STORAGE_KEYS.REMIX_RECIPES);
  const raw = res[STORAGE_KEYS.REMIX_RECIPES];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => sanitizeRemixRecipe(item))
    .filter((item): item is RemixRecipe => item !== null);
}

export async function saveCustomRecipes(recipes: readonly RemixRecipe[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const clean = recipes
    .filter((r) => !r.builtin)
    .map((r) => sanitizeRemixRecipe(r))
    .filter((r): r is RemixRecipe => r !== null);
  await chrome.storage.local.set({
    [STORAGE_KEYS.REMIX_RECIPES]: clean,
  });
}
