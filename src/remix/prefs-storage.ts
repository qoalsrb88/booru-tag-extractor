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

const LOCK_REMIX_RECIPES = 'booruTagExtractor.lock.remixRecipes.v1';
const LOCK_REMIX_REF_IMAGES = 'booruTagExtractor.lock.remixRefImages.v1';

let recipeWriteQueue: Promise<unknown> = Promise.resolve();
let refImageWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * 동일 오리진의 다중 Chrome 창 사이드패널 간 읽기-수정-쓰기를 직렬화한다.
 * Web Locks API 지원 브라우저에서는 프로세스·창 간 배타 락으로 보호하고,
 * 미지원 환경(단위 테스트 등)에서는 인프로세스 큐로 안전 폴백한다.
 */
function runWithCrossWindowLock<T>(
  lockName: string,
  enqueueLocal: (fn: () => Promise<T>) => Promise<T>,
  task: () => Promise<T>,
): Promise<T> {
  return enqueueLocal(() => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks && typeof locks.request === 'function') {
      return locks.request(lockName, () => task()) as Promise<T>;
    }
    return task();
  });
}

function enqueueRecipeWrite<T>(task: () => Promise<T>): Promise<T> {
  return runWithCrossWindowLock(
    LOCK_REMIX_RECIPES,
    (fn) => {
      const next = recipeWriteQueue.then(fn, fn);
      recipeWriteQueue = next.catch(() => {});
      return next;
    },
    task,
  );
}

function enqueueRefImageWrite<T>(task: () => Promise<T>): Promise<T> {
  return runWithCrossWindowLock(
    LOCK_REMIX_REF_IMAGES,
    (fn) => {
      const next = refImageWriteQueue.then(fn, fn);
      refImageWriteQueue = next.catch(() => {});
      return next;
    },
    task,
  );
}

/** 다중 창 덮어쓰기 방지: 최신 저장 목록을 다시 읽은 뒤 ID 기준으로 단일 레시피를 추가/수정한다. */
export function upsertCustomRecipe(recipe: RemixRecipe): Promise<RemixRecipe[]> {
  return enqueueRecipeWrite(async () => {
    const clean = sanitizeRemixRecipe(recipe);
    if (!clean) return loadCustomRecipes();
    const current = await loadCustomRecipes();
    const exists = current.some((r) => r.id === clean.id);
    const next = exists
      ? current.map((r) => (r.id === clean.id ? clean : r))
      : [...current, clean];
    await saveCustomRecipes(next);
    return next;
  });
}

/** 다중 창 덮어쓰기 방지: 최신 저장 목록에서 지정 ID의 커스텀 레시피만 제거한다. */
export function deleteCustomRecipeById(recipeId: string): Promise<RemixRecipe[]> {
  return enqueueRecipeWrite(async () => {
    const current = await loadCustomRecipes();
    const next = current.filter((r) => r.id !== recipeId);
    await saveCustomRecipes(next);
    return next;
  });
}

/** 다중 창 덮어쓰기 방지: 최신 저장 목록과 ID 충돌을 재조정한 뒤 가져온 레시피를 병합 저장한다. */
export function mergeImportedCustomRecipes(
  incoming: readonly RemixRecipe[],
): Promise<{ recipes: RemixRecipe[]; added: RemixRecipe[] }> {
  return enqueueRecipeWrite(async () => {
    const current = await loadCustomRecipes();
    const builtinIds = new Set(BUILTIN_REMIX_RECIPES.map((r) => r.id));
    const usedIds = new Set<string>([...current.map((r) => r.id), ...builtinIds]);
    const added: RemixRecipe[] = [];
    for (let i = 0; i < incoming.length; i += 1) {
      const clean = sanitizeRemixRecipe(incoming[i]);
      if (!clean) continue;
      let finalId = clean.id;
      if (usedIds.has(finalId)) {
        finalId = `user-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      }
      usedIds.add(finalId);
      added.push({ ...clean, id: finalId, builtin: false });
    }
    const next = [...current, ...added];
    await saveCustomRecipes(next);
    return { recipes: next, added };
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

/** 다중 창 덮어쓰기 방지: 최신 레퍼런스 목록을 재조회한 뒤 새 메타를 합산 한도 내에서 병합 저장한다. */
export function appendReferenceImageMetas(
  added: readonly ReferenceImageMeta[],
  maxAllowedTotal = MAX_REMIX_REFERENCE_IMAGES,
): Promise<{ metas: ReferenceImageMeta[]; accepted: ReferenceImageMeta[]; dropped: ReferenceImageMeta[] }> {
  return enqueueRefImageWrite(async () => {
    const current = await loadReferenceImageMetas();
    const seen = new Set(current.map((m) => m.id));
    const cap = Math.max(0, Math.min(MAX_REMIX_REFERENCE_IMAGES, maxAllowedTotal));
    const next = [...current];
    const accepted: ReferenceImageMeta[] = [];
    const dropped: ReferenceImageMeta[] = [];

    for (const raw of added) {
      const clean = sanitizeReferenceImageMeta(raw);
      if (!clean || seen.has(clean.id)) continue;
      if (next.length >= cap) {
        dropped.push(clean);
        continue;
      }
      seen.add(clean.id);
      next.push(clean);
      accepted.push(clean);
    }
    await saveReferenceImageMetas(next);
    return { metas: next, accepted, dropped };
  });
}

/** 다중 창 덮어쓰기 방지: 최신 레퍼런스 목록에서 지정 ID만 제거한다. */
export function removeReferenceImageMeta(refId: string): Promise<ReferenceImageMeta[]> {
  return enqueueRefImageWrite(async () => {
    const current = await loadReferenceImageMetas();
    const next = current.filter((m) => m.id !== refId);
    await saveReferenceImageMetas(next);
    return next;
  });
}

/** 다중 창 덮어쓰기 방지: 지정된 누락 ID 목록만 안전하게 정리하고 다른 창이 추가한 최신 항목은 보존한다. */
export function pruneReferenceImageMetasByIds(
  missingIds: ReadonlySet<string>,
): Promise<ReferenceImageMeta[]> {
  return enqueueRefImageWrite(async () => {
    const current = await loadReferenceImageMetas();
    if (missingIds.size === 0) return current;
    const next = current.filter((m) => !missingIds.has(m.id));
    if (next.length !== current.length) {
      await saveReferenceImageMetas(next);
    }
    return next;
  });
}

/** 다중 창 덮어쓰기 방지: 최신 레퍼런스 목록에서 지정 ID의 역할만 갱신한다. */
export function updateReferenceImageRole(
  refId: string,
  role: ReferenceImageRole,
): Promise<ReferenceImageMeta[]> {
  return enqueueRefImageWrite(async () => {
    const current = await loadReferenceImageMetas();
    const next = current.map((m) => (m.id === refId ? { ...m, role } : m));
    await saveReferenceImageMetas(next);
    return next;
  });
}
