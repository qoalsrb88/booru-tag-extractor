/**
 * 리믹스 UI 선호 설정(심플/고급 모드·탭 표시·마지막 옵션) 및 사용자 레시피 저장소
 * 가벼운 JSON 메타데이터만 chrome.storage.local에 저장한다.
 */
import {
  BUILTIN_REMIX_RECIPES,
  MAX_REMIX_REFERENCE_IMAGES,
  sanitizeRemixRecipe,
  type ReferenceImageMeta,
  type ReferenceImageRole,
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

const VALID_REF_ROLES = new Set<ReferenceImageRole>([
  'free',
  'style-color',
  'outfit-material',
  'pose-composition',
  'background-mood',
]);

export function sanitizeReferenceImageMeta(raw: unknown): ReferenceImageMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 80) : '';
  const mimeType =
    typeof rec.mimeType === 'string' && rec.mimeType.startsWith('image/')
      ? rec.mimeType.slice(0, 40)
      : '';
  if (!id || !mimeType) return null;

  const role = VALID_REF_ROLES.has(rec.role as ReferenceImageRole)
    ? (rec.role as ReferenceImageRole)
    : 'free';
  const label =
    typeof rec.label === 'string' && rec.label.trim()
      ? rec.label.trim().slice(0, 60)
      : undefined;

  return {
    id,
    role,
    ...(label ? { label } : {}),
    mimeType,
    ...(typeof rec.width === 'number' && rec.width >= 0 ? { width: rec.width } : {}),
    ...(typeof rec.height === 'number' && rec.height >= 0 ? { height: rec.height } : {}),
    ...(typeof rec.byteLength === 'number' && rec.byteLength >= 0
      ? { byteLength: rec.byteLength }
      : {}),
    createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
  };
}

export async function loadReferenceImageMetas(): Promise<ReferenceImageMeta[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }
  const res = await chrome.storage.local.get(STORAGE_KEYS.REMIX_REF_IMAGES);
  const raw = res[STORAGE_KEYS.REMIX_REF_IMAGES];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => sanitizeReferenceImageMeta(item))
    .filter((item): item is ReferenceImageMeta => item !== null)
    .slice(0, MAX_REMIX_REFERENCE_IMAGES);
}

export async function saveReferenceImageMetas(
  metas: readonly ReferenceImageMeta[],
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const clean = metas
    .map((item) => sanitizeReferenceImageMeta(item))
    .filter((item): item is ReferenceImageMeta => item !== null)
    .slice(0, MAX_REMIX_REFERENCE_IMAGES);
  await chrome.storage.local.set({
    [STORAGE_KEYS.REMIX_REF_IMAGES]: clean,
  });
}
