/**
 * 슬롯 분해 필터링, 프롬프트 파싱·조합, 노드 간 Diff 계산 유틸리티 (순수 TS)
 */
import type {
  MaterialCard,
  RemixCardRole,
  RemixDiffResult,
  RemixNaturalDetail,
  RemixOutputFormatOptions,
  RemixOutputPayload,
  RemixOutputProfile,
  RemixSlotMap,
} from './types';

/** 역할별 관련 슬롯 키 매핑 (TagOrganizer 16-섹션 규약 호환) */
export const ROLE_TO_SLOT_KEYS: Record<Exclude<RemixCardRole, 'all'>, readonly string[]> = {
  appearance: ['count', 'character', 'body', 'hair', 'eyes', 'expression'],
  outfit: ['clothes', 'object'],
  pose: ['composition', 'gaze', 'action', 'expression'],
  background: ['background', 'effect'],
  style: ['style', 'effect'],
};

const SLOT_DISPLAY_ORDER: readonly string[] = [
  'count',
  'character',
  'style',
  'composition',
  'gaze',
  'action',
  'clothes',
  'body',
  'expression',
  'eyes',
  'hair',
  'object',
  'effect',
  'background',
  'meta',
  'rest',
];

export function normalizeRemixTag(raw: string): string {
  return raw
    .trim()
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^,+|,+$/g, '')
    .trim();
}

export function tagComparisonKey(raw: string): string {
  return normalizeRemixTag(raw)
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\\([()[\]{}])/g, '$1')
    .replace(/\s+/g, ' ');
}

export function makeTagDisableId(tag: string): string {
  return `tag:${tagComparisonKey(tag)}`;
}

/** 자유 입력 프롬프트를 쉼표 기준 태그와 자연어 문장 줄로 가볍게 분리한다. */
export function parseRawPromptText(rawText: string): {
  tags: string[];
  v5Details: RemixNaturalDetail[];
} {
  const tags: string[] = [];
  const v5Details: RemixNaturalDetail[] = [];
  const seenTags = new Set<string>();
  const seenDetails = new Set<string>();

  const lines = rawText
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  let detailIdx = 0;
  for (const line of lines) {
    // 쉼표 없이 6단어 이상이거나 마침표로 끝나는 서술형 줄은 자연어 디테일로 간주
    const parts = line
      .split(',')
      .map((p) => normalizeRemixTag(p))
      .filter(Boolean);

    const looksLikeProse =
      parts.length === 1 &&
      (parts[0].split(/\s+/).length >= 6 || /[.!?]$/.test(parts[0]));

    if (looksLikeProse) {
      const key = tagComparisonKey(parts[0]);
      if (key && !seenDetails.has(key)) {
        seenDetails.add(key);
        v5Details.push({
          id: `manual-d-${detailIdx++}`,
          category: 'general',
          text: parts[0],
        });
      }
      continue;
    }

    for (const part of parts) {
      const key = tagComparisonKey(part);
      if (!key || seenTags.has(key)) continue;
      seenTags.add(key);
      tags.push(part);
    }
  }

  return { tags, v5Details };
}

/**
 * 수동 편집된 프롬프트에서 기존 자연어 디테일(id·category·ko)과 기존 긴 태그를 보존하면서
 * 태그와 자연어 디테일을 분리한다.
 * - `tags-only` 프로필이면 쉼표 구분 항목을 모두 태그로 유지한다.
 * - 내부 쉼표가 포함된 기존 자연어 디테일은 쉼표 분리 전에 전체 문자열 우선 매칭으로 보존한다.
 * - 기존 `baseTags`에 존재하던 긴 태그(5단어 이상)는 자연어로 오분류하지 않는다.
 */
export function parseEditedPromptWithBaseline(
  editedText: string,
  optsOrDetails:
    | readonly RemixNaturalDetail[]
    | {
        baseDetails?: readonly RemixNaturalDetail[];
        baseTags?: readonly string[];
        outputProfile?: RemixOutputProfile;
      } = {},
): {
  tags: string[];
  v5Details: RemixNaturalDetail[];
} {
  const opts: {
    baseDetails?: readonly RemixNaturalDetail[];
    baseTags?: readonly string[];
    outputProfile?: RemixOutputProfile;
  } = Array.isArray(optsOrDetails)
    ? { baseDetails: optsOrDetails as readonly RemixNaturalDetail[] }
    : (optsOrDetails as {
        baseDetails?: readonly RemixNaturalDetail[];
        baseTags?: readonly string[];
        outputProfile?: RemixOutputProfile;
      });
  const baseDetails = opts.baseDetails ?? [];
  const baseTags = opts.baseTags ?? [];
  const outputProfile = opts.outputProfile ?? 'novelai-v5-hybrid';

  const baseTagKeys = new Set<string>();
  for (const t of baseTags) {
    const key = tagComparisonKey(t);
    if (key) baseTagKeys.add(key);
  }

  // 내부 쉼표가 포함된 기존 디테일도 온전히 잡기 위해 길이 내림차순 매칭 목록을 만든다.
  const sortedBaseDetails = [...baseDetails]
    .filter((d) => d.text.trim().length > 0)
    .sort((a, b) => b.text.trim().length - a.text.trim().length);
  const baseDetailByKey = new Map<string, RemixNaturalDetail>();
  for (const detail of sortedBaseDetails) {
    const key = tagComparisonKey(detail.text);
    if (key && !baseDetailByKey.has(key)) {
      baseDetailByKey.set(key, detail);
    }
  }

  const tags: string[] = [];
  const v5Details: RemixNaturalDetail[] = [];
  const seenTags = new Set<string>();
  const seenDetails = new Set<string>();
  const usedDetailIds = new Set<string>(baseDetails.map((d) => d.id).filter(Boolean));
  let customDetailIdx = 0;
  const nextUniqueDetailId = (): string => {
    while (usedDetailIds.has(`manual-d-${customDetailIdx}`)) {
      customDetailIdx += 1;
    }
    const id = `manual-d-${customDetailIdx}`;
    usedDetailIds.add(id);
    customDetailIdx += 1;
    return id;
  };

  const lines = editedText
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    if (outputProfile === 'tags-only') {
      for (const rawPart of line.split(',')) {
        const part = normalizeRemixTag(rawPart);
        const key = tagComparisonKey(part);
        if (!key || seenTags.has(key)) continue;
        seenTags.add(key);
        tags.push(part);
      }
      continue;
    }

    // 1) 기존 자연어 디테일(내부 쉼표 포함 가능)을 길이 내림차순으로 매칭하되 원문 등장 순서를 보존
    let remainder = line;
    const matchedOnLine: Array<{ pos: number; detail: RemixNaturalDetail; key: string }> = [];
    for (const detail of sortedBaseDetails) {
      const needle = detail.text.trim();
      const idx = remainder.toLowerCase().indexOf(needle.toLowerCase());
      if (idx < 0) continue;
      const before = remainder.slice(0, idx);
      const after = remainder.slice(idx + needle.length);
      const validLeft = before.length === 0 || /(?:^|[\s,])$/.test(before);
      const validRight = after.length === 0 || /^(?:[\s,]|$)/.test(after);
      if (!validLeft || !validRight) continue;

      const key = tagComparisonKey(needle);
      const origPos = line.toLowerCase().indexOf(needle.toLowerCase());
      if (key && !seenDetails.has(key)) {
        seenDetails.add(key);
        matchedOnLine.push({ pos: origPos >= 0 ? origPos : idx, detail: { ...detail }, key });
      }
      remainder = `${before} , ${after}`;
    }
    matchedOnLine.sort((a, b) => a.pos - b.pos);
    for (const m of matchedOnLine) {
      v5Details.push(m.detail);
    }

    const parts = remainder
      .split(',')
      .map((p) => normalizeRemixTag(p))
      .filter(Boolean);

    if (parts.length === 0) continue;

    if (
      outputProfile === 'natural-prose' ||
      (parts.length === 1 &&
        !baseTagKeys.has(tagComparisonKey(parts[0])) &&
        (parts[0].split(/\s+/).length >= 5 || /[.!?]$/.test(parts[0])))
    ) {
      const text = parts.join(', ');
      const key = tagComparisonKey(text);
      if (key && !seenDetails.has(key)) {
        seenDetails.add(key);
        const matched = baseDetailByKey.get(key);
        v5Details.push(
          matched
            ? { ...matched }
            : { id: nextUniqueDetailId(), category: 'general', text },
        );
      }
      continue;
    }

    for (const part of parts) {
      const key = tagComparisonKey(part);
      if (!key) continue;
      if (baseTagKeys.has(key)) {
        if (!seenTags.has(key)) {
          seenTags.add(key);
          tags.push(part);
        }
        continue;
      }
      const matchedBase = baseDetailByKey.get(key);
      const looksLikeNaturalPhrase =
        Boolean(matchedBase) ||
        part.split(/\s+/).length >= 5 ||
        /[.!?]$/.test(part);

      if (looksLikeNaturalPhrase) {
        if (!seenDetails.has(key)) {
          seenDetails.add(key);
          v5Details.push(
            matchedBase
              ? { ...matchedBase }
              : { id: nextUniqueDetailId(), category: 'general', text: part },
          );
        }
      } else if (!seenTags.has(key)) {
        seenTags.add(key);
        tags.push(part);
      }
    }
  }

  return { tags, v5Details };
}

/**
 * 카드에서 지정된 역할(Role)에 해당하는 슬롯·태그·자연어를 추출해 요약한다.
 * 분류 맵이 비어 있거나 해당 역할 슬롯이 0개이면 안전하게 전체 원문을 유지해 정보 손실을 방지한다.
 */
export function extractRoleScopedContent(
  card: MaterialCard,
  role: RemixCardRole,
): {
  scopedSlots: RemixSlotMap;
  tags: string[];
  v5Details: RemixNaturalDetail[];
  fallbackToAll: boolean;
} {
  if (role === 'all') {
    return {
      scopedSlots: card.slots,
      tags: card.tags,
      v5Details: card.v5Details,
      fallbackToAll: false,
    };
  }

  const allowedKeys = new Set(ROLE_TO_SLOT_KEYS[role]);
  const scopedSlots: RemixSlotMap = {};
  const scopedTags: string[] = [];
  const seen = new Set<string>();

  for (const [slotKey, list] of Object.entries(card.slots)) {
    if (!allowedKeys.has(slotKey) || !Array.isArray(list) || list.length === 0) continue;
    scopedSlots[slotKey] = [...list];
    for (const tag of list) {
      const key = tagComparisonKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      scopedTags.push(tag);
    }
  }

  const roleDetailCategories: Record<Exclude<RemixCardRole, 'all'>, readonly string[]> = {
    appearance: ['appearance', 'expression'],
    outfit: ['outfit', 'object'],
    pose: ['pose', 'expression'],
    background: ['background', 'lighting'],
    style: ['style', 'lighting'],
  };
  const allowedDetailCats = new Set(roleDetailCategories[role]);
  const scopedDetails = card.v5Details.filter(
    (d) => !d.category || d.category === 'general' || allowedDetailCats.has(d.category),
  );

  const hasAnyClassifiedSlot = Object.values(card.slots).some(
    (list) => Array.isArray(list) && list.length > 0,
  );
  if (
    (scopedTags.length === 0 && scopedDetails.length === 0) ||
    (!hasAnyClassifiedSlot && card.tags.length > 0)
  ) {
    return {
      scopedSlots: card.slots,
      tags: card.tags,
      v5Details: card.v5Details,
      fallbackToAll: true,
    };
  }

  return {
    scopedSlots,
    tags: scopedTags,
    v5Details: scopedDetails,
    fallbackToAll: false,
  };
}

/** 슬롯 맵을 LLM 입력용 간결한 구조화 텍스트 블록으로 포맷팅한다. */
export function formatSlotsForPrompt(slots: RemixSlotMap, fallbackTags: readonly string[]): string {
  const orderedKeys = [
    ...SLOT_DISPLAY_ORDER.filter((k) => (slots[k]?.length ?? 0) > 0),
    ...Object.keys(slots).filter(
      (k) => !SLOT_DISPLAY_ORDER.includes(k) && (slots[k]?.length ?? 0) > 0,
    ),
  ];

  if (orderedKeys.length === 0) {
    return fallbackTags.join(', ');
  }

  return orderedKeys
    .map((key) => `  - [${key}]: ${slots[key].join(', ')}`)
    .join('\n');
}

function escapeParensForLocal(tag: string): string {
  // 이미 이스케이프된 괄호는 이중 이스케이프하지 않는다.
  return tag.replace(/(?<!\\)([()])/g, '\\$1');
}

export function formatRemixTagForOutput(
  tag: string,
  opts?: RemixOutputFormatOptions,
): string {
  const cleaned = normalizeRemixTag(tag).replace(/_/g, ' ');
  if (!cleaned) return '';
  if (opts?.escapeParens) {
    return escapeParensForLocal(cleaned);
  }
  return cleaned;
}

/**
 * 리믹스 결과(tags + naturalDetails + disabledItemIds)를 출력 프로필·문법에 맞게 최종 문자열로 조합한다.
 */
export function composeRemixOutputText(
  output: Pick<RemixOutputPayload, 'tags' | 'naturalDetails' | 'disabledItemIds'>,
  profile: RemixOutputProfile,
  opts?: RemixOutputFormatOptions,
): string {
  const disabled = new Set(output.disabledItemIds);

  const activeTags = output.tags
    .filter((tag) => !disabled.has(makeTagDisableId(tag)))
    .map((tag) => formatRemixTagForOutput(tag, opts))
    .filter(Boolean);

  const activeDetails = output.naturalDetails
    .filter((detail) => !disabled.has(detail.id))
    .map((detail) => detail.text.trim())
    .filter(Boolean);

  const trailingComma = opts?.trailingComma ?? false;

  if (profile === 'tags-only') {
    if (output.tags.length === 0) {
      return activeDetails.join(', ');
    }
    if (activeTags.length === 0) return '';
    const joined = activeTags.join(', ');
    return trailingComma ? `${joined},` : joined;
  }

  if (profile === 'natural-prose') {
    if (output.naturalDetails.length > 0) {
      return activeDetails.join('\n');
    }
    return activeTags.join(', ');
  }

  // novelai-v5-hybrid: 태그 블록 + 줄바꿈 + 자연어 보강 문장
  const sections: string[] = [];
  if (activeTags.length > 0) {
    const tagLine = activeTags.join(', ');
    sections.push(activeDetails.length > 0 || trailingComma ? `${tagLine},` : tagLine);
  }
  if (activeDetails.length > 0) {
    sections.push(activeDetails.join(', '));
  }
  return sections.join('\n');
}

/**
 * 출력 프로필과 `disabledItemIds`를 반영해 실제 최종 출력에 기여하는 활성 태그·자연어 항목만 반환한다.
 */
export function getEffectiveOutputItems(
  output: Pick<RemixOutputPayload, 'tags' | 'naturalDetails'> & {
    disabledItemIds?: readonly string[];
  },
  profile: RemixOutputProfile,
): {
  tags: string[];
  naturalDetails: RemixNaturalDetail[];
} {
  const disabled = new Set(output.disabledItemIds ?? []);
  const activeTags = output.tags.filter((tag) => !disabled.has(makeTagDisableId(tag)));
  const activeDetails = output.naturalDetails.filter((detail) => !disabled.has(detail.id));

  if (profile === 'tags-only' && output.tags.length > 0) {
    return { tags: activeTags, naturalDetails: [] };
  }
  if (profile === 'natural-prose' && output.naturalDetails.length > 0) {
    return { tags: [], naturalDetails: activeDetails };
  }
  return { tags: activeTags, naturalDetails: activeDetails };
}

/** 두 리믹스 결과 간의 추가/제거된 활성 태그 및 자연어 디테일 차이를 계산한다. */
export function diffRemixOutputs(
  prev:
    | (Pick<RemixOutputPayload, 'tags' | 'naturalDetails'> & {
        disabledItemIds?: readonly string[];
      })
    | null
    | undefined,
  next: Pick<RemixOutputPayload, 'tags' | 'naturalDetails'> & {
    disabledItemIds?: readonly string[];
  },
): RemixDiffResult {
  const nextDisabled = new Set(next.disabledItemIds ?? []);
  const nextActiveTags = next.tags.filter((t) => !nextDisabled.has(makeTagDisableId(t)));
  const nextActiveDetails = next.naturalDetails.filter((d) => !nextDisabled.has(d.id));

  if (!prev) {
    return {
      addedTags: [...nextActiveTags],
      removedTags: [],
      addedDetails: nextActiveDetails.map((d) => d.text),
      removedDetails: [],
    };
  }

  const prevDisabled = new Set(prev.disabledItemIds ?? []);
  const prevActiveTags = prev.tags.filter((t) => !prevDisabled.has(makeTagDisableId(t)));
  const prevActiveDetails = prev.naturalDetails.filter((d) => !prevDisabled.has(d.id));

  const prevTagMap = new Map<string, string>();
  for (const t of prevActiveTags) {
    const key = tagComparisonKey(t);
    if (key && !prevTagMap.has(key)) prevTagMap.set(key, t);
  }
  const nextTagMap = new Map<string, string>();
  for (const t of nextActiveTags) {
    const key = tagComparisonKey(t);
    if (key && !nextTagMap.has(key)) nextTagMap.set(key, t);
  }

  const addedTags: string[] = [];
  const removedTags: string[] = [];
  for (const [k, v] of nextTagMap) {
    if (!prevTagMap.has(k)) addedTags.push(v);
  }
  for (const [k, v] of prevTagMap) {
    if (!nextTagMap.has(k)) removedTags.push(v);
  }

  const prevDetailMap = new Map<string, string>();
  for (const d of prevActiveDetails) {
    const key = tagComparisonKey(d.text);
    if (key && !prevDetailMap.has(key)) prevDetailMap.set(key, d.text);
  }
  const nextDetailMap = new Map<string, string>();
  for (const d of nextActiveDetails) {
    const key = tagComparisonKey(d.text);
    if (key && !nextDetailMap.has(key)) nextDetailMap.set(key, d.text);
  }

  const addedDetails: string[] = [];
  const removedDetails: string[] = [];
  for (const [k, v] of nextDetailMap) {
    if (!prevDetailMap.has(k)) addedDetails.push(v);
  }
  for (const [k, v] of prevDetailMap) {
    if (!nextDetailMap.has(k)) removedDetails.push(v);
  }

  return { addedTags, removedTags, addedDetails, removedDetails };
}

/**
 * 결과 출력 payload에서 특정 칩(태그 `tag:<norm>` 또는 자연어 detail.id)의 비활성 상태를 토글하고
 * 출력 프로필·포맷 옵션에 맞춰 `composedText`를 즉시 재조합한다.
 */
export function toggleOutputItemDisabled(
  output: RemixOutputPayload,
  itemId: string,
  profile: RemixOutputProfile,
  opts?: RemixOutputFormatOptions,
): RemixOutputPayload {
  const nextSet = new Set(output.disabledItemIds);
  if (nextSet.has(itemId)) {
    nextSet.delete(itemId);
  } else {
    nextSet.add(itemId);
  }
  const disabledItemIds = Array.from(nextSet);
  const nextPayload: RemixOutputPayload = {
    ...output,
    disabledItemIds,
    manualOverride: false,
    composedText: '',
  };
  nextPayload.composedText = composeRemixOutputText(nextPayload, profile, opts);
  return nextPayload;
}

/** 결과 출력의 모든 칩 비활성 상태를 해제하고 `composedText`를 재조합한다. */
export function resetOutputDisabledItems(
  output: RemixOutputPayload,
  profile: RemixOutputProfile,
  opts?: RemixOutputFormatOptions,
): RemixOutputPayload {
  const nextPayload: RemixOutputPayload = {
    ...output,
    disabledItemIds: [],
    manualOverride: false,
    composedText: '',
  };
  nextPayload.composedText = composeRemixOutputText(nextPayload, profile, opts);
  return nextPayload;
}
