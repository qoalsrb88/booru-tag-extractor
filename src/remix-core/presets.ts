/**
 * 리믹스 레시피 프리셋 (내장 5종 + 사용자 커스텀 검증 · JSON Export/Import)
 */
import {
  REMIX_SCHEMA_VERSION,
  type RemixConflictPolicy,
  type RemixCreativityMode,
  type RemixOutputProfile,
  type RemixRecipe,
  type RemixSlotLock,
} from './types';

export const BUILTIN_REMIX_RECIPES: readonly RemixRecipe[] = [
  {
    id: 'builtin-outfit-swap',
    name: '의상 체인지',
    description: '첫 번째 카드의 외형·체형을 잠그고 다른 카드의 의상·소품을 정합하게 이식',
    builtin: true,
    creativity: 'strict',
    outputProfile: 'novelai-v5-hybrid',
    conflictPolicy: 'primary-first',
    lockedSlots: ['appearance'],
    generateThreeVariants: false,
    defaultInstruction: '첫 번째 카드의 외형과 체형·헤어 특징을 유지하고, 나머지 카드의 의상과 소품 디자인을 자연스럽게 입혀줘.',
    defaultAvoid: '',
  },
  {
    id: 'builtin-design-hybrid',
    name: '디자인 하이브리드',
    description: '여러 카드의 실루엣·재질·색감을 하나의 일관된 컨셉으로 조화 융합',
    builtin: true,
    creativity: 'balanced',
    outputProfile: 'novelai-v5-hybrid',
    conflictPolicy: 'harmonize',
    lockedSlots: [],
    generateThreeVariants: false,
    defaultInstruction: '',
    defaultAvoid: '',
  },
  {
    id: 'builtin-genre-reskin',
    name: '세계관 리스킨',
    description: '체형과 포즈 실루엣을 유지하며 지시문의 장르·세계관으로 전면 재해석',
    builtin: true,
    creativity: 'creative',
    outputProfile: 'novelai-v5-hybrid',
    conflictPolicy: 'harmonize',
    lockedSlots: ['appearance', 'pose'],
    generateThreeVariants: false,
    defaultInstruction: '체형과 기본 포즈는 유지하되, 아래 지정한 세계관과 스타일에 맞게 의상·재질·장식 디테일을 새롭게 재해석해줘.',
    defaultAvoid: '',
  },
  {
    id: 'builtin-mood-transfer',
    name: '레퍼런스 무드 이식',
    description: '텍스트의 캐릭터·의상 구조는 유지하고 첨부 이미지의 색감·조명·질감을 이식',
    builtin: true,
    creativity: 'balanced',
    outputProfile: 'novelai-v5-hybrid',
    conflictPolicy: 'primary-first',
    lockedSlots: ['appearance', 'outfit'],
    generateThreeVariants: false,
    defaultInstruction: '기존 캐릭터와 의상 구조는 유지하고, 첨부 레퍼런스의 색감·조명·재질 분위기만 조화롭게 입혀줘.',
    defaultAvoid: '',
  },
  {
    id: 'builtin-avantgarde-alchemy',
    name: '아방가르드 3안 탐색',
    description: '추상 구조·물성 결합으로 보수·균형·파격 3개 변주를 한 번에 생성',
    builtin: true,
    creativity: 'avantgarde',
    outputProfile: 'novelai-v5-hybrid',
    conflictPolicy: 'creative-twist',
    lockedSlots: [],
    generateThreeVariants: true,
    defaultInstruction: '표면적 키워드 나열을 피하고 원재료의 구조적 특징과 대비를 독창적인 새 컨셉으로 재창조해줘.',
    defaultAvoid: '',
  },
] as const;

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

export function getDefaultRemixRecipe(): RemixRecipe {
  const base = BUILTIN_REMIX_RECIPES[1]; // 디자인 하이브리드
  return {
    ...base,
    lockedSlots: [...base.lockedSlots],
  };
}

export function sanitizeRemixRecipe(
  raw: unknown,
  fallbackId?: string,
): RemixRecipe | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 60) : '';
  if (!name) return null;

  const id =
    typeof rec.id === 'string' && rec.id.trim()
      ? rec.id.trim().slice(0, 80)
      : fallbackId ?? `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const creativity = VALID_CREATIVITY.has(rec.creativity as RemixCreativityMode)
    ? (rec.creativity as RemixCreativityMode)
    : 'balanced';
  const outputProfile = VALID_PROFILE.has(rec.outputProfile as RemixOutputProfile)
    ? (rec.outputProfile as RemixOutputProfile)
    : 'novelai-v5-hybrid';
  const conflictPolicy = VALID_CONFLICT.has(rec.conflictPolicy as RemixConflictPolicy)
    ? (rec.conflictPolicy as RemixConflictPolicy)
    : 'harmonize';

  const rawLocks = Array.isArray(rec.lockedSlots) ? rec.lockedSlots : [];
  const lockedSlots: RemixSlotLock[] = [];
  const seenLocks = new Set<RemixSlotLock>();
  for (const item of rawLocks) {
    if (VALID_LOCKS.has(item as RemixSlotLock) && !seenLocks.has(item as RemixSlotLock)) {
      seenLocks.add(item as RemixSlotLock);
      lockedSlots.push(item as RemixSlotLock);
    }
  }

  return {
    id,
    name,
    description:
      typeof rec.description === 'string' ? rec.description.trim().slice(0, 160) : '',
    builtin: false,
    creativity,
    outputProfile,
    conflictPolicy,
    lockedSlots,
    generateThreeVariants: Boolean(rec.generateThreeVariants),
    defaultInstruction:
      typeof rec.defaultInstruction === 'string'
        ? rec.defaultInstruction.trim().slice(0, 1200)
        : '',
    defaultAvoid:
      typeof rec.defaultAvoid === 'string' ? rec.defaultAvoid.trim().slice(0, 600) : '',
    createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
  };
}

export interface RecipeExportEnvelope {
  schemaVersion: typeof REMIX_SCHEMA_VERSION;
  exportedAt: string;
  recipes: RemixRecipe[];
}

export function exportRecipesJson(recipes: readonly RemixRecipe[]): string {
  const payload: RecipeExportEnvelope = {
    schemaVersion: REMIX_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    recipes: recipes
      .filter((r) => !r.builtin)
      .map((r) => ({ ...r, builtin: false })),
  };
  return JSON.stringify(payload, null, 2);
}

export const MAX_IMPORT_RECIPES = 200;

export interface ImportRecipesReport {
  recipes: RemixRecipe[];
  truncatedCount: number;
  invalidCount: number;
}

/**
 * JSON 문자열에서 커스텀 레시피를 안전하게 검증·복구하고 초과/무효 건수를 함께 보고한다.
 * 기존 ID와 충돌하는 항목은 새 ID로 안전 복제한다.
 */
export function importRecipesJsonWithReport(
  jsonText: string,
  existingIds: ReadonlySet<string> = new Set(),
): ImportRecipesReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('올바른 JSON 형식이 아닙니다.');
  }

  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { recipes?: unknown }).recipes)
      ? (parsed as { recipes: unknown[] }).recipes
      : [];

  if (rawList.length === 0) {
    throw new Error('가져올 레시피 항목이 없습니다.');
  }

  const builtinIds = new Set(BUILTIN_REMIX_RECIPES.map((r) => r.id));
  const usedIds = new Set<string>([...existingIds, ...builtinIds]);
  const imported: RemixRecipe[] = [];
  let truncatedCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < rawList.length; i += 1) {
    const clean = sanitizeRemixRecipe(rawList[i]);
    if (!clean) {
      invalidCount += 1;
      continue;
    }
    if (imported.length >= MAX_IMPORT_RECIPES) {
      truncatedCount += 1;
      continue;
    }
    let finalId = clean.id;
    if (usedIds.has(finalId)) {
      finalId = `user-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    }
    usedIds.add(finalId);
    imported.push({ ...clean, id: finalId, builtin: false });
  }

  if (imported.length === 0) {
    throw new Error('유효한 레시피를 찾지 못했습니다.');
  }
  return { recipes: imported, truncatedCount, invalidCount };
}

/**
 * JSON 문자열에서 커스텀 레시피를 안전하게 검증·복구한다.
 * 기존 ID와 충돌하는 항목은 새 ID로 안전 복제한다.
 */
export function importRecipesJson(
  jsonText: string,
  existingIds: ReadonlySet<string> = new Set(),
): RemixRecipe[] {
  return importRecipesJsonWithReport(jsonText, existingIds).recipes;
}
