import type { ExtractionPresetId } from '../shared/types';
import {
  VlmError,
  type VlmDepth,
  type VlmDetailCategory,
  type VlmDetailItem,
  type VlmStyle,
} from './types';

export interface BuiltVlmPrompts {
  systemPrompt: string;
  userPrompt: string;
  includeKorean?: boolean;
}

export interface ParsedVlmDetails {
  items: VlmDetailItem[];
  fallbackParsed: boolean;
}

const VALID_CATEGORIES = new Set<VlmDetailCategory>([
  'appearance',
  'outfit',
  'pose',
  'expression',
  'lighting',
  'background',
  'object',
  'style',
  'general',
]);

const CATEGORY_ALIASES: Record<string, VlmDetailCategory> = {
  hair: 'appearance',
  eyes: 'appearance',
  body: 'appearance',
  face: 'appearance',
  character: 'appearance',
  clothes: 'outfit',
  clothing: 'outfit',
  fabric: 'outfit',
  accessories: 'outfit',
  accessory: 'outfit',
  action: 'pose',
  posture: 'pose',
  composition: 'pose',
  camera: 'pose',
  hands: 'pose',
  gaze: 'expression',
  emotion: 'expression',
  light: 'lighting',
  color: 'lighting',
  atmosphere: 'lighting',
  mood: 'lighting',
  scene: 'background',
  setting: 'background',
  environment: 'background',
  prop: 'object',
  props: 'object',
  weapon: 'object',
  effect: 'style',
  effects: 'style',
  rendering: 'style',
  texture: 'style',
};

const REFUSAL_PATTERNS: readonly RegExp[] = [
  /\b(i['’]?m sorry|i apologize|sorry),?\s+(but\s+)?i\s+(can['’]?t|cannot|am unable to)\b/i,
  /\bi\s+(can['’]?t|cannot|am unable to)\s+(assist|help|comply|fulfill|process|describe|analyze|generate)\b/i,
  /\b(violates?|against)\s+(my\s+|our\s+)?(safety|content|usage)\s+(polic(y|ies)|guidelines?)\b/i,
  /\b(request|image|content)\s+(was\s+)?(blocked|rejected|refused|cannot\s+be\s+processed)\b/i,
  /(안전\s*정책|콘텐츠\s*정책|도와드릴\s*수\s*없|처리할\s*수\s*없|설명할\s*수\s*없)/,
];

function getDepthRange(depth: VlmDepth): { min: number; max: number; label: string } {
  if (depth === 'concise') return { min: 2, max: 4, label: '2 to 4' };
  if (depth === 'detailed') return { min: 7, max: 12, label: '7 to 12' };
  return { min: 4, max: 7, label: '4 to 7' };
}

function getPresetScopeInstruction(
  preset: ExtractionPresetId,
  includeDesignProps: boolean,
): string {
  switch (preset) {
    case 'character-design':
      return includeDesignProps
        ? [
            'Preset scope: CHARACTER DESIGN (+ props/weapons).',
            '- ONLY extract fine visual details of character appearance (hair layering/strands/color gradient, eye highlights, distinct physical traits), outfit construction (fabrics, lace/trim, folds, fasteners, patterns, accessories), and held/worn weapons or props.',
            '- STRICTLY EXCLUDE background, environment, lighting/weather, camera angle, framing, pose/action, and scene mood.',
          ].join('\n')
        : [
            'Preset scope: CHARACTER DESIGN (appearance & outfit only).',
            '- ONLY extract fine visual details of character appearance (hair layering/strands/color gradient, eye highlights, distinct physical traits) and outfit construction (fabrics, lace/trim, folds, fasteners, patterns, footwear, accessories).',
            '- STRICTLY EXCLUDE background, environment, lighting/weather, camera angle, framing, pose/action, scene mood, and unrelated background objects.',
          ].join('\n');
    case 'pose-composition':
      return [
        'Preset scope: POSE & COMPOSITION.',
        '- ONLY extract body posture, torso/limb angles, hand and finger placement, head tilt, gaze direction, camera angle/lens perspective/framing, dynamic motion or wind effects, and spatial interaction between subjects/environment.',
        '- STRICTLY EXCLUDE hair color/style, eye color, clothing design details, and character identity.',
      ].join('\n');
    case 'full-scene':
      return [
        'Preset scope: FULL SCENE.',
        '- Extract missing high-impact visual details across outfit textures/details, subtle expression/gaze, hand/pose nuances, lighting direction/rim light/shadows, color atmosphere, key props, and background depth/elements.',
        '- EXCLUDE meta/quality tags, artist names, watermarks, and series/character names.',
      ].join('\n');
    case 'raw-all':
    default:
      return [
        'Preset scope: FULL DETAIL ENRICHMENT.',
        '- Extract missing high-impact visual details across appearance, outfit fabrics/details, pose/hand interaction, subtle expression/gaze, lighting/color atmosphere, props, background elements, and rendering texture.',
        '- EXCLUDE generic quality buzzwords (masterpiece, best quality, highres) and watermarks.',
      ].join('\n');
  }
}

function getStyleInstruction(style: VlmStyle): string {
  if (style === 'sentences') {
    return [
      'Output phrasing style: NATURAL SENTENCES (for NovelAI Diffusion V5 natural language prompting).',
      '- Write each detail as one concise, concrete English visual sentence (8 to 24 words).',
      '- End each sentence with a period. No Danbooru underscores, no poetic/abstract fluff.',
      '- Example: "Warm afternoon rim light filters through her semi-translucent lace sleeves."',
    ].join('\n');
  }

  return [
    'Output phrasing style: CONCISE DESCRIPTIVE PHRASES (for NovelAI Diffusion V5 hybrid tag + natural language prompting).',
    '- Write each detail as a compact, comma-ready English visual phrase (4 to 16 words).',
    '- Do NOT start with full subject-verb narration like "She is..." or "The image shows...", do NOT use trailing periods, and do NOT use Danbooru underscores.',
    '- Example: "semi-translucent lace sleeves catching warm afternoon rim light"',
  ].join('\n');
}

/** 현재 프리셋·문체·강도·앵커 태그에 맞춘 VLM 시스템/유저 프롬프트를 구성한다. */
export function buildVlmPrompts(params: {
  anchorTags: readonly string[];
  extractionPreset: ExtractionPresetId;
  includeDesignProps: boolean;
  style: VlmStyle;
  depth: VlmDepth;
  includeKorean?: boolean;
  customInstruction?: string;
}): BuiltVlmPrompts {
  const depthInfo = getDepthRange(params.depth);
  const scope = getPresetScopeInstruction(params.extractionPreset, params.includeDesignProps);
  const styleGuide = getStyleInstruction(params.style);
  const includeKorean = Boolean(params.includeKorean);

  const uniqueAnchors: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.anchorTags) {
    const cleaned = raw.trim().replace(/_/g, ' ');
    const norm = cleaned.toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    uniqueAnchors.push(cleaned);
    if (uniqueAnchors.length >= 120) break;
  }

  const jsonSchemaLine = includeKorean
    ? '{"details":[{"category":"appearance|outfit|pose|expression|lighting|background|object|style|general","text":"...","ko":"자연스러운 한국어 번역"}]}'
    : '{"details":[{"category":"appearance|outfit|pose|expression|lighting|background|object|style|general","text":"..."}]}';

  const systemPrompt = [
    'You are an expert visual detail extractor optimizing hybrid prompts for NovelAI Diffusion V5.',
    'Your job is to inspect the image and capture concrete visual details that standard Danbooru/Booru tags miss or under-specify (such as exact fabric textures, subtle lighting/shadows, finger/hand contact, spatial relationships, micro-expressions, layering, and environmental depth).',
    '',
    scope,
    '',
    styleGuide,
    '',
    'Strict rules:',
    `- Return ${depthInfo.label} distinct, non-overlapping visual details.`,
    '- Describe ONLY directly observable visual facts in clear English.',
    '- NEVER repeat existing anchor tags verbatim or pad with generic quality/aesthetic buzzwords (e.g., masterpiece, breathtaking, stunning, intricate, highly detailed, anime style).',
    '- NEVER invent character names, franchise names, artist names, or narrative backstory not visible in the image.',
    ...(includeKorean
      ? [
          '- For every item, also provide a concise, natural Korean translation of "text" in the "ko" field.',
        ]
      : []),
    '- Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):',
    jsonSchemaLine,
  ].join('\n');

  const userParts: string[] = [];
  if (uniqueAnchors.length > 0) {
    userParts.push(
      `Existing tags already extracted (DO NOT repeat these verbatim; extract only missing or more specific visual nuances):\n${uniqueAnchors.join(', ')}`,
    );
  } else {
    userParts.push(
      'No existing tags are provided. Extract the most visually informative concrete details directly from the image within the preset scope.',
    );
  }

  const custom = params.customInstruction?.trim().slice(0, 600);
  if (custom) {
    userParts.push(
      `Additional user focus (apply within the visual-fact and JSON format rules above):\n${custom}`,
    );
  }

  userParts.push('Inspect the attached image and output the JSON object now.');

  return {
    systemPrompt,
    userPrompt: userParts.join('\n\n'),
    includeKorean,
  };
}

function normalizeCategory(raw: unknown): VlmDetailCategory {
  if (typeof raw !== 'string') return 'general';
  const key = raw.trim().toLowerCase();
  if (VALID_CATEGORIES.has(key as VlmDetailCategory)) {
    return key as VlmDetailCategory;
  }
  return CATEGORY_ALIASES[key] ?? 'general';
}

function normalizeDetailText(raw: string, style: VlmStyle): string {
  // 실제 목록 마커("- ", "* ", "• ", "1. ", "2) ")만 제거해 "3/4 view", "45-degree", "2 star hairpins"의 앞 숫자를 보존한다.
  let text = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/^\s*(?:[-*•]+|\d+[.)])\s+/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  if (style === 'phrases') {
    text = text.replace(/[.,;:\s]+$/g, '').trim();
  } else {
    text = text.replace(/[,;:\s]+$/g, '').trim();
    if (text && !/[.!?]$/.test(text)) {
      text = `${text}.`;
    }
  }
  return text;
}

function normalizeForComparison(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/[.,;:!?]+$/g, '')
    .replace(/\s+/g, ' ');
}

const BROAD_PLAIN_REFUSAL_PATTERNS: readonly RegExp[] = [
  ...REFUSAL_PATTERNS,
  /\b(content\s+policy|safety\s+guidelines|sexually\s+explicit)\b/i,
];

function isLikelyPlainTextRefusal(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return false;
  return BROAD_PLAIN_REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

export function isLikelyRefusalText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return false;
  return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function stripCodeFences(raw: string): string {
  const trimmed = stripThinkBlocks(raw);
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const inlineFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (inlineFence) return inlineFence[1].trim();
  return trimmed;
}

function tryParseJsonPayload(raw: string): unknown | null {
  const cleaned = stripCodeFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    // JSON 앞뒤로 설명 문장이 붙은 경우 첫 {~} 또는 [~] 블록을 추출 시도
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

function makeItemId(index: number, text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `vlm-${index}-${(hash >>> 0).toString(36)}`;
}

/**
 * VLM 응답 문자열을 VlmDetailItem[]으로 파싱한다.
 * 소형 로컬 모델이 JSON 스키마를 어겨도 줄/문장 단위 폴백 파서로 안전 복구한다.
 */
export function parseVlmDetailsResponse(
  rawText: string,
  opts: { style: VlmStyle; anchorTags?: readonly string[] },
): ParsedVlmDetails {
  const trimmed = stripThinkBlocks(rawText);
  if (!trimmed) {
    throw new VlmError('invalid_response', 'VLM이 빈 응답을 반환했습니다.');
  }

  const anchorSet = new Set<string>();
  for (const tag of opts.anchorTags ?? []) {
    const norm = normalizeForComparison(tag);
    if (norm) anchorSet.add(norm);
  }

function normalizeKoText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

  const parsed = tryParseJsonPayload(trimmed);
  const rawEntries: { category: VlmDetailCategory; text: string; ko?: string }[] = [];
  let fallbackParsed = false;

  if (parsed !== null) {
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const refusalStr = typeof rec.refusal === 'string' ? rec.refusal.trim() : '';
      const explicitRefusal =
        refusalStr && !/^(none|null|false|n\/a)$/i.test(refusalStr) && isLikelyPlainTextRefusal(refusalStr)
          ? refusalStr
          : typeof rec.error === 'string' && isLikelyPlainTextRefusal(rec.error)
            ? rec.error
            : '';
      if (explicitRefusal) {
        throw new VlmError(
          'refusal',
          '모델이 안전 정책으로 이 이미지 분석을 거절했습니다.',
        );
      }
    }

    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null
        ? Array.isArray((parsed as { details?: unknown }).details)
          ? (parsed as { details: unknown[] }).details
          : Array.isArray((parsed as { items?: unknown }).items)
            ? (parsed as { items: unknown[] }).items
            : null
        : null;

    if (list) {
      for (const entry of list) {
        if (typeof entry === 'string') {
          rawEntries.push({ category: 'general', text: entry });
        } else if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const textCandidate =
            typeof rec.text === 'string'
              ? rec.text
              : typeof rec.detail === 'string'
                ? rec.detail
                : typeof rec.description === 'string'
                  ? rec.description
                  : '';
          if (textCandidate) {
            const koCandidate = normalizeKoText(
              rec.ko ?? rec.korean ?? rec.ko_text ?? rec.translation,
            );
            rawEntries.push({
              category: normalizeCategory(rec.category ?? rec.type),
              text: textCandidate,
              ...(koCandidate ? { ko: koCandidate } : {}),
            });
          }
        }
      }
    } else if (typeof parsed === 'object' && parsed !== null) {
      // 소형 모델이 {"outfit": "...", "lighting": ["..."]} 형태의 카테고리 키 객체를 반환한 경우 지원
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        const lowerKey = key.trim().toLowerCase();
        if (!VALID_CATEGORIES.has(lowerKey as VlmDetailCategory) && !(lowerKey in CATEGORY_ALIASES)) {
          continue;
        }
        const cat = normalizeCategory(lowerKey);
        if (typeof value === 'string' && value.trim()) {
          rawEntries.push({ category: cat, text: value });
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'string' && item.trim()) {
              rawEntries.push({ category: cat, text: item });
            }
          }
        }
      }
    }

    // JSON 파싱에 성공했으나 유효 항목이 0개면 원시 JSON을 텍스트 칩으로 복사하지 않고 오류로 처리한다.
    if (rawEntries.length === 0) {
      throw new VlmError(
        'invalid_response',
        'VLM이 추가할 보강 디테일을 반환하지 않았습니다.',
      );
    }
  } else {
    if (isLikelyPlainTextRefusal(trimmed)) {
      throw new VlmError(
        'refusal',
        '모델이 안전 정책으로 이 이미지 분석을 거절했습니다.',
      );
    }

    fallbackParsed = true;
    const stripped = stripCodeFences(trimmed);
    const lines = stripped
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter((line) => line && !/^[{\[\]}]+$/.test(line));

    if (lines.length > 1) {
      for (const line of lines) {
        const withoutBullet = line.replace(/^[\s\-*•]+/, '').replace(/^\d+[.)]\s+/, '').trim();
        const labeled = withoutBullet.match(/^\[?([a-zA-Z_/ -]{2,20})\]?\s*:\s*(.+)$/);
        if (labeled) {
          rawEntries.push({
            category: normalizeCategory(labeled[1]),
            text: labeled[2],
          });
        } else {
          rawEntries.push({ category: 'general', text: withoutBullet || line });
        }
      }
    } else if (lines.length === 1) {
      rawEntries.push({ category: 'general', text: lines[0] });
    }
  }

  const deduped: VlmDetailItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawEntries) {
    const cleaned = normalizeDetailText(entry.text, opts.style);
    if (!cleaned) continue;
    const norm = normalizeForComparison(cleaned);
    if (!norm || seen.has(norm) || anchorSet.has(norm)) continue;
    seen.add(norm);
    deduped.push({
      id: makeItemId(deduped.length, cleaned),
      category: entry.category,
      text: cleaned,
      ...(entry.ko ? { ko: entry.ko } : {}),
    });
    if (deduped.length >= 16) break;
  }

  if (deduped.length === 0) {
    throw new VlmError(
      'invalid_response',
      'VLM 응답에서 유효한 보강 디테일을 추출하지 못했습니다.',
    );
  }

  // JSON 스키마 안에 거절 문장만 채워 반환한 경우에도 정상 보강 칩이 아닌 refusal로 분류한다.
  if (deduped.every((item) => isLikelyRefusalText(item.text))) {
    throw new VlmError(
      'refusal',
      '모델이 안전 정책으로 이 이미지 분석을 거절했습니다.',
    );
  }

  return { items: deduped, fallbackParsed };
}
