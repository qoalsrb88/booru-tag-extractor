/**
 * 4단계 창의성 스펙트럼 리믹스 프롬프트 컴파일러 & 응답 파서 (순수 TS)
 */
import {
  composeRemixOutputText,
  extractRoleScopedContent,
  formatSlotsForPrompt,
  normalizeRemixTag,
  parseRawPromptText,
  tagComparisonKey,
} from './slots';
import {
  REFERENCE_IMAGE_ROLE_LABELS,
  REMIX_CARD_ROLE_LABELS,
  REMIX_CREATIVITY_METAS,
  type MaterialCard,
  type PreparedReferenceImage,
  type RemixConflictPolicy,
  type RemixCreativityMode,
  type RemixNaturalDetail,
  type RemixOutputFormatOptions,
  type RemixOutputPayload,
  type RemixOutputProfile,
  type RemixSlotLock,
  type RemixVariantLabel,
  type RemixWeightLevel,
} from './types';

export interface ResolvedRemixCardInput {
  card: MaterialCard;
  displayCode?: string;
  role: keyof typeof REMIX_CARD_ROLE_LABELS;
  weight: RemixWeightLevel;
  includeImage: boolean;
}

export interface BuiltRemixPrompt {
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  geminiResponseSchema: Record<string, unknown>;
}

export interface ParsedRemixVariant {
  label: RemixVariantLabel;
  output: RemixOutputPayload;
}

export interface ParsedRemixResponse {
  variants: ParsedRemixVariant[];
  fallbackParsed: boolean;
}

const REFUSAL_PATTERNS: readonly RegExp[] = [
  /\b(i['’]?m sorry|i apologize|sorry),?\s+(but\s+)?i\s+(can['’]?t|cannot|am unable to)\b/i,
  /\bi\s+(can['’]?t|cannot|am unable to)\s+(assist|help|comply|fulfill|process|generate|remix)\b/i,
  /\b(violates?|against)\s+(my\s+|our\s+)?(safety|content|usage)\s+(polic(y|ies)|guidelines?)\b/i,
  /(안전\s*정책|콘텐츠\s*정책|도와드릴\s*수\s*없|처리할\s*수\s*없|생성할\s*수\s*없)/,
];

function isLikelyRefusal(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return false;
  return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

function getCreativityGuide(mode: RemixCreativityMode): string {
  switch (mode) {
    case 'strict':
      return [
        'Creativity Mode: STRICT COHERENT MERGE (high fidelity, minimal invention).',
        '- Faithfully merge the provided source cards according to their assigned roles and weights.',
        '- Deduplicate redundant tags and resolve direct contradictions using the conflict policy.',
        '- Do NOT invent unrelated new concepts, outfits, or environments beyond what is requested.',
      ].join('\n');
    case 'balanced':
      return [
        'Creativity Mode: BALANCED HARMONIC FUSION (cohesive synthesis).',
        '- Fuse the selected cards into one unified, visually coherent image prompt.',
        '- Add concise bridging details (fabric transitions, harmonized accent colors, consistent lighting) so disparate elements feel designed together.',
        '- Keep all locked slots intact while smoothly resolving style or material clashes.',
      ].join('\n');
    case 'creative':
      return [
        'Creativity Mode: CREATIVE COMBINATORIAL REMIX (structured expansion).',
        '- Treat the source cards as foundational design pillars and cross-pollinate their motifs.',
        '- Preserve core silhouettes and locked traits, while actively inventing fresh garment details, accessories, framing nuances, and atmospheric accents inspired by the user instruction.',
        '- Avoid generic filler buzzwords; every added detail must be concrete and visually renderable.',
      ].join('\n');
    case 'avantgarde':
      return [
        'Creativity Mode: AVANT-GARDE CONCEPTUAL BLENDING (high-originality synthesis).',
        '- Do NOT lazily stitch surface tags side by side. First abstract the underlying visual grammar, textures, silhouettes, and tensions of each input, then synthesize a striking third concept that unifies them.',
        '- Push silhouette geometry, material contrast, lighting drama, and surreal or high-fashion visual storytelling while staying strictly renderable as an image prompt.',
        '- Actively avoid predictable anime/fantasy cliches and generic quality buzzwords.',
      ].join('\n');
  }
}

function getOutputProfileGuide(profile: RemixOutputProfile): string {
  switch (profile) {
    case 'tags-only':
      return [
        'Target Output Profile: TAGS ONLY (for SDXL / Illustrious / Danbooru-tag models).',
        '- Put all visual content into the "tags" array as clean English Danbooru-style comma tags (spaces instead of underscores, e.g., "silver hair", "pleated skirt").',
        '- Keep "naturalDetails" as an empty array [].',
        '- Order tags semantically: subject/count -> appearance (hair/eyes/body) -> outfit/accessories -> pose/expression/framing -> props -> lighting/effects -> background -> style.',
      ].join('\n');
    case 'natural-prose':
      return [
        'Target Output Profile: NATURAL PROSE (for Flux / GPT Image / natural-language models).',
        '- Put 1 to 3 cohesive, vivid English descriptive paragraphs/sentences in "naturalDetails" (each object with concrete visual phrasing).',
        '- Put only 3 to 8 high-level anchor keywords in "tags" (optional summary anchors).',
        '- Focus on concrete observable visual composition, fabric textures, lighting direction, and color harmony.',
      ].join('\n');
    case 'novelai-v5-hybrid':
    default:
      return [
        'Target Output Profile: NOVELAI V5 HYBRID (structured Danbooru tags + concise natural-language visual details).',
        '- Put clean, deduplicated English tags (spaces instead of underscores) into "tags", ordered semantically (subject -> appearance -> outfit -> pose/expression/composition -> props -> lighting/background -> style).',
        '- Put 3 to 7 high-impact concrete English descriptive phrases in "naturalDetails" capturing textures, layering, lighting interaction, and fusion nuances that short tags miss.',
        '- Never repeat exact tags verbatim inside "naturalDetails", and never include generic quality spam (masterpiece, best quality, highres, aesthetic).',
      ].join('\n');
  }
}

function getConflictGuide(policy: RemixConflictPolicy): string {
  switch (policy) {
    case 'primary-first':
      return 'Conflict Resolution: PRIMARY-FIRST — When two cards conflict on the same visual attribute (e.g., hair color, skirt length, lighting), prioritize the first selected card (or the card with higher weight).';
    case 'creative-twist':
      return 'Conflict Resolution: CREATIVE TWIST — When attributes conflict, turn the contrast into an intentional design feature (e.g., asymmetrical split color, layered hybrid garment, dual-tone lighting).';
    case 'harmonize':
    default:
      return 'Conflict Resolution: HARMONIZE — Blend conflicting attributes into a middle-ground or visually cohesive synthesis that respects both inputs.';
  }
}

function getSlotLockGuide(locks: readonly RemixSlotLock[]): string {
  if (locks.length === 0) return 'Locked Slots: None (all visual aspects may be freely remixed).';
  const desc: Record<RemixSlotLock, string> = {
    appearance: 'APPEARANCE & BODY (keep body proportions, face, hair silhouette/color, eye color, species traits from the anchor card)',
    outfit: 'OUTFIT SILHOUETTE (preserve primary garment structure and silhouette)',
    pose: 'POSE & COMPOSITION (preserve posture, camera angle, framing, and gaze)',
    lighting: 'COLOR PALETTE & LIGHTING (preserve color atmosphere, light direction, and mood)',
  };
  return [
    'Locked Slots (MUST BE PRESERVED without drifting):',
    ...locks.map((l) => `- ${desc[l]}`),
  ].join('\n');
}

export function buildRemixGeminiSchema(includeKorean: boolean): Record<string, unknown> {
  return {
    type: 'OBJECT',
    properties: {
      variants: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            label: {
              type: 'STRING',
              enum: ['conservative', 'balanced', 'bold'],
            },
            tags: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
            naturalDetails: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  category: { type: 'STRING' },
                  text: { type: 'STRING' },
                  ...(includeKorean ? { ko: { type: 'STRING' } } : {}),
                },
                required: includeKorean ? ['text', 'ko'] : ['text'],
              },
            },
            ...(includeKorean ? { koSummary: { type: 'STRING' } } : {}),
            rationale: { type: 'STRING' },
          },
          required: includeKorean
            ? ['label', 'tags', 'naturalDetails', 'koSummary']
            : ['label', 'tags', 'naturalDetails'],
        },
      },
    },
    required: ['variants'],
  };
}

/**
 * 재료 카드, 레퍼런스 이미지, 창의성 모드, 출력 프로필, 잠금/지시문을 단일 LLM 요청으로 컴파일한다.
 */
export function buildRemixPrompts(params: {
  cards: readonly ResolvedRemixCardInput[];
  referenceImages?: readonly PreparedReferenceImage[];
  creativity: RemixCreativityMode;
  outputProfile: RemixOutputProfile;
  conflictPolicy: RemixConflictPolicy;
  lockedSlots: readonly RemixSlotLock[];
  instruction: string;
  avoid?: string;
  generateThreeVariants?: boolean;
  includeKorean?: boolean;
  parentContextText?: string;
}): BuiltRemixPrompt {
  const includeKorean = params.includeKorean !== false;
  const threeVariants = Boolean(params.generateThreeVariants);
  const creativityMeta = REMIX_CREATIVITY_METAS[params.creativity];

  const variantRule = threeVariants
    ? 'Return EXACTLY 3 distinct variants in "variants" with labels "conservative" (faithful merge), "balanced" (harmonic fusion), and "bold" (adventurous remix).'
    : 'Return EXACTLY 1 variant in "variants" with label "balanced".';

  const schemaExample = includeKorean
    ? '{"variants":[{"label":"balanced","tags":["1girl","..."],"naturalDetails":[{"category":"outfit","text":"...","ko":"자연스러운 한국어 번역"}],"koSummary":"결과 프롬프트 핵심 한글 요약 (1~2문장)","rationale":"조합 의도 1줄 요약 (한국어)"}]}'
    : '{"variants":[{"label":"balanced","tags":["1girl","..."],"naturalDetails":[{"category":"outfit","text":"..."}],"rationale":"1-line remix note"}]}';

  const systemPrompt = [
    'You are an expert visual prompt architect and concept remixer for AI image generation.',
    'Your task is to combine and transform multiple prompt cards (and optional reference images) into clean, visually concrete, contradiction-free English image prompts.',
    '',
    getCreativityGuide(params.creativity),
    '',
    getOutputProfileGuide(params.outputProfile),
    '',
    getConflictGuide(params.conflictPolicy),
    '',
    getSlotLockGuide(params.lockedSlots),
    '',
    'Strict Rules:',
    `- ${variantRule}`,
    '- Write all prompt "tags" and "naturalDetails[].text" strictly in concrete visual English (even if the user instruction is in Korean or another language).',
    '- Never include meta/quality filler (masterpiece, best quality, absurdres, watermark, artist names unless explicitly present in a style-role input).',
    '- Resolve direct anatomical or clothing contradictions so the generated image prompt is physically and visually coherent.',
    ...(includeKorean
      ? [
          '- Provide natural Korean translations in "naturalDetails[].ko" and a concise Korean visual summary in "koSummary" plus a 1-line Korean "rationale".',
        ]
      : []),
    '- Return ONLY valid JSON matching this schema (no markdown fences, no commentary):',
    schemaExample,
  ].join('\n');

  const userParts: string[] = [];

  if (params.parentContextText?.trim()) {
    userParts.push(
      `[Previous Remix Baseline (Forking / Refining from this prompt)]\n${params.parentContextText.trim()}`,
    );
  }

  if (params.cards.length > 0) {
    const cardBlocks = params.cards.map((entry, idx) => {
      const code = entry.displayCode?.trim() || String.fromCharCode(65 + (idx % 26));
      const scoped = extractRoleScopedContent(entry.card, entry.role);
      const roleDesc =
        entry.role === 'all'
          ? 'ALL (full material)'
          : `${entry.role.toUpperCase()} (${REMIX_CARD_ROLE_LABELS[entry.role]})${
              scoped.fallbackToAll ? ' [no pre-tagged slot; use relevant aspects only]' : ''
            }`;
      const lines = [
        `### Card ${code}: "${entry.card.title}" | Role: ${roleDesc} | Weight: ${entry.weight.toUpperCase()}`,
        formatSlotsForPrompt(scoped.scopedSlots, scoped.tags),
      ];
      if (scoped.v5Details.length > 0) {
        lines.push(
          `  - [natural details]: ${scoped.v5Details.map((d) => d.text).join(' | ')}`,
        );
      }
      return lines.join('\n');
    });
    userParts.push(`[Source Prompt Cards]\n${cardBlocks.join('\n\n')}`);
  }

  const refImages = params.referenceImages ?? [];
  if (refImages.length > 0) {
    const refLines = refImages.map((img, idx) => {
      const origin = img.sourceCardTitle ? ` (from card "${img.sourceCardTitle}")` : '';
      const roleLabel = REFERENCE_IMAGE_ROLE_LABELS[img.role];
      const labelNote = img.label ? ` — ${img.label}` : '';
      return `- Image #${idx + 1}: role=${img.role} (${roleLabel})${origin}${labelNote}`;
    });
    userParts.push(
      `[Attached Reference Images (${refImages.length}) — inspect in exact order attached]\n${refLines.join('\n')}`,
    );
  }

  const instruction = params.instruction.trim().slice(0, 1200);
  if (instruction) {
    userParts.push(`[User Direction / Concept Instruction]\n${instruction}`);
  }

  const avoid = params.avoid?.trim().slice(0, 600);
  if (avoid) {
    userParts.push(`[Exclude / Avoid Constraints — strictly omit these elements]\n${avoid}`);
  }

  userParts.push('Synthesize the remixed prompt JSON now.');

  return {
    systemPrompt,
    userPrompt: userParts.join('\n\n'),
    temperature: creativityMeta.temperature,
    geminiResponseSchema: buildRemixGeminiSchema(includeKorean),
  };
}

function stripThinkBlocks(raw: string): string {
  // 정상 종료된 <think>...</think>뿐 아니라 토큰 한도로 닫히지 않은 <think> 꼬리도 제거한다.
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

function looksLikeTruncatedOrMalformedJson(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  // 닫히지 않은 ```json 펜스 또는 JSON 객체/배열 시작 패턴만 차단하고
  // NovelAI 가중치 중괄호("{silver hair}, blue eyes")는 오탐하지 않는다.
  if (/^```json\b/i.test(trimmed)) return true;
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').trim();
  if (/^\{\s*"/.test(unfenced) || /^\[\s*(?:\{|")/.test(unfenced)) return true;
  if (
    /"(?:variants|naturalDetails|natural_details|details|tags|koSummary|ko_summary|prompt|positive)"\s*:/.test(
      unfenced,
    )
  ) {
    return true;
  }
  return false;
}

function stripCodeFences(raw: string): string {
  const trimmed = stripThinkBlocks(raw);
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const inlineFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (inlineFence) return inlineFence[1].trim();
  return trimmed;
}

function tryParseJson(raw: string): unknown | null {
  const cleaned = stripCodeFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through
  }
  const objStart = cleaned.indexOf('{');
  const objEnd = cleaned.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) {
    try {
      return JSON.parse(cleaned.slice(objStart, objEnd + 1));
    } catch {
      // fall through
    }
  }
  const arrStart = cleaned.indexOf('[');
  const arrEnd = cleaned.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) {
    try {
      return JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
    } catch {
      // fall through
    }
  }
  return null;
}

function normalizeVariantLabel(raw: unknown, idx: number): RemixVariantLabel {
  if (raw === 'conservative' || raw === 'balanced' || raw === 'bold') return raw;
  if (idx === 0) return 'conservative';
  if (idx === 2) return 'bold';
  return 'balanced';
}

function makeDetailId(variantIdx: number, itemIdx: number, text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `rmx-${variantIdx}-${itemIdx}-${(hash >>> 0).toString(36)}`;
}

function normalizeVariantEntry(
  raw: Record<string, unknown>,
  variantIdx: number,
  profile: RemixOutputProfile,
  formatOptions?: RemixOutputFormatOptions,
): ParsedRemixVariant | null {
  const rawTags: string[] = [];
  if (Array.isArray(raw.tags)) {
    for (const t of raw.tags) {
      if (typeof t === 'string') rawTags.push(t);
    }
  } else if (typeof raw.tags === 'string') {
    rawTags.push(...raw.tags.split(','));
  }

  const dedupedTags: string[] = [];
  const seenTagKeys = new Set<string>();
  for (const t of rawTags) {
    const cleaned = normalizeRemixTag(t).replace(/_/g, ' ');
    const key = tagComparisonKey(cleaned);
    if (!key || seenTagKeys.has(key)) continue;
    seenTagKeys.add(key);
    dedupedTags.push(cleaned);
  }

  const rawDetails = Array.isArray(raw.naturalDetails)
    ? raw.naturalDetails
    : Array.isArray(raw.natural_details)
      ? raw.natural_details
      : Array.isArray(raw.details)
        ? raw.details
        : [];

  const details: RemixNaturalDetail[] = [];
  const seenDetails = new Set<string>();
  for (const entry of rawDetails) {
    if (typeof entry === 'string') {
      const text = entry.trim();
      const key = tagComparisonKey(text);
      if (!key || seenDetails.has(key) || seenTagKeys.has(key)) continue;
      seenDetails.add(key);
      details.push({ id: makeDetailId(variantIdx, details.length, text), text });
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const text =
        typeof rec.text === 'string'
          ? rec.text.trim()
          : typeof rec.detail === 'string'
            ? rec.detail.trim()
            : '';
      const key = tagComparisonKey(text);
      if (!key || seenDetails.has(key) || seenTagKeys.has(key)) continue;
      seenDetails.add(key);
      const ko = typeof rec.ko === 'string' && rec.ko.trim() ? rec.ko.trim() : undefined;
      const category =
        typeof rec.category === 'string' && rec.category.trim()
          ? rec.category.trim().toLowerCase()
          : undefined;
      details.push({
        id: makeDetailId(variantIdx, details.length, text),
        text,
        ...(category ? { category } : {}),
        ...(ko ? { ko } : {}),
      });
    }
  }

  // 일부 모델이 prompt/positive 문자열만 반환한 경우 복구
  if (dedupedTags.length === 0 && details.length === 0) {
    const fallbackPrompt =
      typeof raw.prompt === 'string'
        ? raw.prompt
        : typeof raw.positive === 'string'
          ? raw.positive
          : '';
    if (fallbackPrompt.trim()) {
      const parsed = parseRawPromptText(fallbackPrompt);
      dedupedTags.push(...parsed.tags);
      details.push(...parsed.v5Details);
    }
  }

  if (dedupedTags.length === 0 && details.length === 0) {
    return null;
  }

  const koSummary =
    typeof raw.koSummary === 'string' && raw.koSummary.trim()
      ? raw.koSummary.trim()
      : typeof raw.ko_summary === 'string' && raw.ko_summary.trim()
        ? raw.ko_summary.trim()
        : undefined;
  const rationale =
    typeof raw.rationale === 'string' && raw.rationale.trim()
      ? raw.rationale.trim()
      : undefined;

  const output: RemixOutputPayload = {
    tags: dedupedTags,
    naturalDetails: details,
    disabledItemIds: [],
    composedText: '',
    ...(koSummary ? { koSummary } : {}),
    ...(rationale ? { rationale } : {}),
  };
  output.composedText = composeRemixOutputText(output, profile, formatOptions);

  return {
    label: normalizeVariantLabel(raw.label, variantIdx),
    output,
  };
}

/**
 * LLM 리믹스 응답 문자열을 1~3개의 ParsedRemixVariant로 파싱한다.
 * JSON 위반 시 평문 폴백 파서로 안전 복구하며, 거절 문구는 명확한 오류로 차단한다.
 */
export function parseRemixResponse(
  rawText: string,
  opts: {
    outputProfile: RemixOutputProfile;
    formatOptions?: RemixOutputFormatOptions;
  },
): ParsedRemixResponse {
  const trimmed = stripThinkBlocks(rawText);
  if (!trimmed) {
    throw new Error('리믹스 모델이 빈 응답을 반환했습니다.');
  }

  const parsed = tryParseJson(trimmed);
  if (parsed !== null) {
    if (typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const refusalStr = typeof rec.refusal === 'string' ? rec.refusal.trim() : '';
      if (refusalStr && !/^(none|null|false|n\/a)$/i.test(refusalStr) && isLikelyRefusal(refusalStr)) {
        throw new Error('모델이 안전 정책으로 이 리믹스 요청을 거절했습니다.');
      }
    }

    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null
        ? Array.isArray((parsed as { variants?: unknown }).variants)
          ? (parsed as { variants: unknown[] }).variants
          : [parsed]
        : [];

    const variants: ParsedRemixVariant[] = [];
    for (let i = 0; i < list.length && variants.length < 3; i += 1) {
      const item = list[i];
      if (!item || typeof item !== 'object') continue;
      const normalized = normalizeVariantEntry(
        item as Record<string, unknown>,
        variants.length,
        opts.outputProfile,
        opts.formatOptions,
      );
      if (normalized) variants.push(normalized);
    }

    if (variants.length === 0) {
      throw new Error('리믹스 JSON 응답에서 유효한 프롬프트를 추출하지 못했습니다.');
    }

    if (
      variants.every(
        (v) =>
          v.output.tags.length === 0 &&
          v.output.naturalDetails.every((d) => isLikelyRefusal(d.text)),
      )
    ) {
      throw new Error('모델이 안전 정책으로 이 리믹스 요청을 거절했습니다.');
    }

    return { variants, fallbackParsed: false };
  }

  if (isLikelyRefusal(trimmed)) {
    throw new Error('모델이 안전 정책으로 이 리믹스 요청을 거절했습니다.');
  }

  // 소형 로컬 모델 비정형 평문 폴백 (단, 잘리거나 깨진 JSON 조각은 오염 방지를 위해 오류로 차단)
  if (looksLikeTruncatedOrMalformedJson(trimmed)) {
    throw new Error(
      '리믹스 모델의 JSON 응답이 중간에 잘렸거나 형식이 손상되었습니다. 다시 시도하거나 토큰 여유가 있는 모델을 사용해 주세요.',
    );
  }
  const cleaned = stripCodeFences(trimmed);
  if (looksLikeTruncatedOrMalformedJson(cleaned)) {
    throw new Error(
      '리믹스 모델의 JSON 응답이 중간에 잘렸거나 형식이 손상되었습니다. 다시 시도하거나 토큰 여유가 있는 모델을 사용해 주세요.',
    );
  }
  const split = parseRawPromptText(cleaned);
  if (split.tags.length === 0 && split.v5Details.length === 0) {
    throw new Error('리믹스 응답에서 유효한 프롬프트를 해석하지 못했습니다.');
  }
  const output: RemixOutputPayload = {
    tags: split.tags,
    naturalDetails: split.v5Details,
    disabledItemIds: [],
    composedText: '',
  };
  output.composedText = composeRemixOutputText(output, opts.outputProfile, opts.formatOptions);

  return {
    variants: [{ label: 'balanced', output }],
    fallbackParsed: true,
  };
}
