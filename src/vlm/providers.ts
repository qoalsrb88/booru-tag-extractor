import type { PreparedVlmImage } from './image-prepare';
import type { BuiltVlmPrompts } from './prompt-builder';
import { isLoopbackUrl, normalizeVlmBaseUrl } from './storage';
import {
  VLM_PROVIDER_METAS,
  VlmError,
  type VlmProviderId,
  type VlmReasoningEffort,
} from './types';

export interface ProviderCallConfig {
  provider: VlmProviderId;
  baseUrl: string;
  model: string;
  apiKey?: string;
  reasoningEffort?: VlmReasoningEffort;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

type UnsupportedParamKey =
  | 'response_format'
  | 'temperature'
  | 'reasoning_effort'
  | 'thinking_config';

/** 세션 동안 모델별 미지원 파라미터를 기억해 매 요청마다 반복 400 왕복을 방지한다 (키 미포함). */
const unsupportedParamsByEndpoint = new Map<string, Set<UnsupportedParamKey>>();

function endpointCapKey(provider: VlmProviderId, baseUrl: string, model: string): string {
  return `${provider}::${baseUrl}::${model}`;
}

function isParamUnsupported(key: string, param: UnsupportedParamKey): boolean {
  return unsupportedParamsByEndpoint.get(key)?.has(param) ?? false;
}

function markParamUnsupported(key: string, param: UnsupportedParamKey): void {
  let set = unsupportedParamsByEndpoint.get(key);
  if (!set) {
    set = new Set();
    unsupportedParamsByEndpoint.set(key, set);
  }
  set.add(param);
}

export function clearProviderCapabilityCache(): void {
  unsupportedParamsByEndpoint.clear();
}

const GEMINI_THINKING_BUDGETS: Record<Exclude<VlmReasoningEffort, 'auto'>, number> = {
  low: 1024,
  medium: 4096,
  high: 12288,
};

export interface ProviderRawResponse {
  text: string;
}

export interface MultimodalCallRequest {
  systemPrompt: string;
  userPrompt: string;
  images?: readonly PreparedVlmImage[];
  temperature?: number;
  expectJson?: boolean;
  geminiResponseSchema?: Record<string, unknown>;
}

const GEMINI_BLOCK_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'IMAGE_SAFETY',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'MODEL_ARMOR',
  'OTHER',
]);

function buildGeminiResponseSchema(includeKorean: boolean) {
  return {
    type: 'OBJECT',
    properties: {
      details: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            category: {
              type: 'STRING',
              enum: [
                'appearance',
                'outfit',
                'pose',
                'expression',
                'lighting',
                'background',
                'object',
                'style',
                'general',
              ],
            },
            text: { type: 'STRING' },
            ...(includeKorean ? { ko: { type: 'STRING' } } : {}),
          },
          required: includeKorean ? ['category', 'text', 'ko'] : ['category', 'text'],
        },
      },
    },
    required: ['details'],
  };
}

function sanitizeErrorSnippet(raw: string, apiKey?: string): string {
  let msg = raw.replace(/\s+/g, ' ').trim();
  if (apiKey && apiKey.length >= 6) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }
  return msg.slice(0, 220);
}

function extractApiErrorMessage(bodyText: string, apiKey?: string): string {
  if (!bodyText.trim()) return '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; code?: string; type?: string } | string;
      message?: string;
    };
    const fromError =
      typeof parsed.error === 'string'
        ? parsed.error
        : parsed.error?.message || parsed.message || '';
    if (fromError) return sanitizeErrorSnippet(fromError, apiKey);
  } catch {
    // non-JSON body
  }
  return sanitizeErrorSnippet(bodyText, apiKey);
}

function classifyHttpError(
  status: number,
  bodyText: string,
  provider: VlmProviderId,
  apiKey?: string,
  baseUrl?: string,
): VlmError {
  const detail = extractApiErrorMessage(bodyText, apiKey);
  const lower = `${bodyText} ${detail}`.toLowerCase();

  if (
    lower.includes('content_policy') ||
    lower.includes('content_filter') ||
    lower.includes('prohibited_content') ||
    lower.includes('safety_block') ||
    lower.includes('image_safety') ||
    ((status === 400 || status === 403) &&
      (lower.includes('moderation') || lower.includes('flagged') || lower.includes('safety')))
  ) {
    return new VlmError(
      'refusal',
      detail || '안전 정책으로 인해 이 이미지 요청이 차단되었습니다.',
      { status, provider },
    );
  }

  if (status === 403 && baseUrl && isLoopbackUrl(baseUrl)) {
    return new VlmError(
      'network',
      `로컬 VLM 서버가 확장 요청(Origin)을 차단했습니다 (HTTP 403). Ollama 사용 시 OLLAMA_ORIGINS="chrome-extension://*" 설정 또는 서버 재시작을 확인해 주세요.${detail ? ` (${detail})` : ''}`,
      { status, provider },
    );
  }

  if (status === 401 || status === 403) {
    return new VlmError(
      'auth',
      `인증 실패 (HTTP ${status}): API 키 또는 권한을 확인해 주세요.${detail ? ` (${detail})` : ''}`,
      { status, provider },
    );
  }

  if (status === 429) {
    return new VlmError(
      'rate_limit',
      `요청 한도 초과 (HTTP 429): 잠시 후 다시 시도해 주세요.${detail ? ` (${detail})` : ''}`,
      { status, provider },
    );
  }

  if (status >= 500) {
    return new VlmError(
      'server',
      `VLM 서버 오류 (HTTP ${status})${detail ? `: ${detail}` : ''}`,
      { status, provider },
    );
  }

  return new VlmError(
    'invalid_response',
    `요청 실패 (HTTP ${status})${detail ? `: ${detail}` : ''}`,
    { status, provider },
  );
}

function validateConfig(config: ProviderCallConfig): { baseUrl: string; model: string; apiKey: string } {
  const meta = VLM_PROVIDER_METAS[config.provider];
  const baseUrl = normalizeVlmBaseUrl(config.baseUrl);
  if (!baseUrl) {
    throw new VlmError(
      'invalid_config',
      '올바른 API Base URL(http:// 또는 https://)을 입력해 주세요.',
      { provider: config.provider },
    );
  }
  const model = config.model.trim();
  if (!model) {
    throw new VlmError('invalid_config', '사용할 VLM 모델 ID를 입력해 주세요.', {
      provider: config.provider,
    });
  }
  const apiKey = (config.apiKey ?? '').trim();
  if (meta.requiresApiKey && !apiKey) {
    throw new VlmError('auth', `${meta.shortLabel} API 키가 설정되지 않았습니다.`, {
      provider: config.provider,
    });
  }
  return { baseUrl, model, apiKey };
}

function wrapNetworkError(err: unknown, provider: VlmProviderId): VlmError {
  if (err instanceof VlmError) return err;
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new VlmError('aborted', 'VLM 보강 요청을 취소했습니다.', { provider, cause: err });
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new VlmError('aborted', 'VLM 보강 요청을 취소했습니다.', { provider, cause: err });
  }
  const meta = VLM_PROVIDER_METAS[provider];
  const rawMsg = err instanceof Error ? err.message : String(err);
  const hint =
    meta.kind === 'local'
      ? `${meta.shortLabel} 로컬 서버가 실행 중인지, 주소(${meta.defaultBaseUrl})가 맞는지 확인해 주세요.`
      : '네트워크 연결과 엔드포인트 주소를 확인해 주세요.';
  return new VlmError('network', `연결 실패: ${hint} (${rawMsg})`, {
    provider,
    cause: err,
  });
}

async function callGeminiMultimodal(
  config: ProviderCallConfig,
  request: MultimodalCallRequest,
): Promise<ProviderRawResponse> {
  const { baseUrl, model, apiKey } = validateConfig(config);
  const fetchFn = config.fetchImpl ?? fetch;
  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const capKey = endpointCapKey(config.provider, baseUrl, model);
  const effort = config.reasoningEffort ?? 'auto';
  let withThinking = effort !== 'auto' && !isParamUnsupported(capKey, 'thinking_config');
  const expectJson = request.expectJson !== false;
  const temperature =
    typeof request.temperature === 'number' && Number.isFinite(request.temperature)
      ? Math.max(0, Math.min(2, request.temperature))
      : 0.3;
  const images = request.images ?? [];

  const sendGeminiRequest = async () => {
    const userParts: Array<
      | { inlineData: { mimeType: string; data: string } }
      | { text: string }
    > = [
      ...images.map((image) => ({
        inlineData: {
          mimeType: image.mimeType,
          data: image.base64,
        },
      })),
      { text: request.userPrompt },
    ];

    const body = {
      systemInstruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: userParts,
        },
      ],
      generationConfig: {
        temperature,
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
        ...(expectJson && request.geminiResponseSchema
          ? { responseSchema: request.geminiResponseSchema }
          : {}),
        ...(withThinking && effort !== 'auto'
          ? { thinkingConfig: { thinkingBudget: GEMINI_THINKING_BUDGETS[effort] } }
          : {}),
      },
    };

    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: config.signal,
      });
      const rawBody = await res.text();
      return { res, rawBody };
    } catch (err) {
      throw wrapNetworkError(err, config.provider);
    }
  };

  let { res, rawBody } = await sendGeminiRequest();
  if (
    !res.ok &&
    withThinking &&
    (res.status === 400 || res.status === 422) &&
    /thinking|thinkingConfig|thinkingBudget/i.test(rawBody)
  ) {
    withThinking = false;
    markParamUnsupported(capKey, 'thinking_config');
    ({ res, rawBody } = await sendGeminiRequest());
  }

  if (!res.ok) {
    throw classifyHttpError(res.status, rawBody, config.provider, apiKey, baseUrl);
  }

  let data: {
    promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
    candidates?: Array<{
      finishReason?: string;
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  try {
    data = JSON.parse(rawBody);
  } catch (err) {
    throw new VlmError('invalid_response', 'Gemini 응답 JSON을 해석하지 못했습니다.', {
      provider: config.provider,
      cause: err,
    });
  }

  const blockReason = data.promptFeedback?.blockReason;
  if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
    throw new VlmError(
      'refusal',
      `Gemini 안전 필터가 요청을 차단했습니다 (${blockReason}).`,
      { provider: config.provider },
    );
  }

  const candidate = data.candidates?.[0];
  const finishReason = candidate?.finishReason;
  if (finishReason && GEMINI_BLOCK_REASONS.has(finishReason)) {
    throw new VlmError(
      'refusal',
      `Gemini 안전 필터로 응답이 중단되었습니다 (${finishReason}).`,
      { provider: config.provider },
    );
  }

  const text = (candidate?.content?.parts ?? [])
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();

  if (!text) {
    throw new VlmError('invalid_response', 'Gemini 응답 본문이 비어 있습니다.', {
      provider: config.provider,
    });
  }

  return { text };
}

function buildOpenAiHeaders(provider: VlmProviderId, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (provider === 'openrouter') {
    headers['X-Title'] = 'Booru Tag Extractor';
  }
  return headers;
}

function extractOpenAiMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('\n')
      .trim();
  }
  return '';
}

async function callOpenAiCompatibleMultimodal(
  config: ProviderCallConfig,
  request: MultimodalCallRequest,
): Promise<ProviderRawResponse> {
  const { baseUrl, model, apiKey } = validateConfig(config);
  const fetchFn = config.fetchImpl ?? fetch;
  const endpoint = `${baseUrl}/chat/completions`;
  const headers = buildOpenAiHeaders(config.provider, apiKey);
  const capKey = endpointCapKey(config.provider, baseUrl, model);
  const effort = config.reasoningEffort ?? 'auto';
  const expectJson = request.expectJson !== false;
  const temperature =
    typeof request.temperature === 'number' && Number.isFinite(request.temperature)
      ? Math.max(0, Math.min(2, request.temperature))
      : 0.3;
  const images = request.images ?? [];

  const userContent =
    images.length === 0
      ? request.userPrompt
      : [
          { type: 'text', text: request.userPrompt },
          ...images.map((image) => ({
            type: 'image_url',
            image_url: {
              url: `data:${image.mimeType};base64,${image.base64}`,
            },
          })),
        ];

  const makePayload = (opts: {
    withJsonFormat: boolean;
    withTemperature: boolean;
    withReasoningEffort: boolean;
  }) => ({
    model,
    ...(opts.withTemperature ? { temperature } : {}),
    ...(opts.withReasoningEffort && effort !== 'auto' ? { reasoning_effort: effort } : {}),
    ...(opts.withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
    messages: [
      { role: 'system', content: request.systemPrompt },
      {
        role: 'user',
        content: userContent,
      },
    ],
  });

  let withJsonFormat =
    expectJson &&
    (config.provider === 'openai' ||
      config.provider === 'openrouter' ||
      config.provider === 'ollama') &&
    !isParamUnsupported(capKey, 'response_format');
  let withTemperature = !isParamUnsupported(capKey, 'temperature');
  let withReasoningEffort =
    effort !== 'auto' && !isParamUnsupported(capKey, 'reasoning_effort');

  const sendRequest = async () => {
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          makePayload({ withJsonFormat, withTemperature, withReasoningEffort }),
        ),
        signal: config.signal,
      });
      const rawBody = await res.text();
      return { res, rawBody };
    } catch (err) {
      throw wrapNetworkError(err, config.provider);
    }
  };

  let { res, rawBody } = await sendRequest();
  for (let attempt = 0; attempt < 3 && !res.ok && (res.status === 400 || res.status === 422); attempt += 1) {
    let adjusted = false;
    if (withJsonFormat && /response_format|json_object/i.test(rawBody)) {
      withJsonFormat = false;
      markParamUnsupported(capKey, 'response_format');
      adjusted = true;
    }
    if (withTemperature && /temperature/i.test(rawBody)) {
      withTemperature = false;
      markParamUnsupported(capKey, 'temperature');
      adjusted = true;
    }
    if (withReasoningEffort && /reasoning_effort|reasoning/i.test(rawBody)) {
      withReasoningEffort = false;
      markParamUnsupported(capKey, 'reasoning_effort');
      adjusted = true;
    }
    if (!adjusted && withJsonFormat && /unsupported/i.test(rawBody)) {
      withJsonFormat = false;
      markParamUnsupported(capKey, 'response_format');
      adjusted = true;
    }
    if (!adjusted) break;
    ({ res, rawBody } = await sendRequest());
  }

  if (!res.ok) {
    throw classifyHttpError(res.status, rawBody, config.provider, apiKey, baseUrl);
  }

  let data: {
    choices?: Array<{
      finish_reason?: string | null;
      message?: {
        content?: unknown;
        refusal?: string | null;
      };
    }>;
  };
  try {
    data = JSON.parse(rawBody);
  } catch (err) {
    throw new VlmError('invalid_response', 'VLM 응답 JSON을 해석하지 못했습니다.', {
      provider: config.provider,
      cause: err,
    });
  }

  const choice = data.choices?.[0];
  if (choice?.message?.refusal) {
    throw new VlmError(
      'refusal',
      sanitizeErrorSnippet(choice.message.refusal, apiKey) ||
        '모델이 안전 정책으로 요청을 거절했습니다.',
      { provider: config.provider },
    );
  }
  if (choice?.finish_reason === 'content_filter') {
    throw new VlmError('refusal', '콘텐츠 필터로 인해 응답이 차단되었습니다.', {
      provider: config.provider,
    });
  }

  const text = extractOpenAiMessageText(choice?.message?.content);
  if (!text) {
    throw new VlmError('invalid_response', 'VLM 응답 본문이 비어 있습니다.', {
      provider: config.provider,
    });
  }

  return { text };
}

/** 0~N장 이미지와 커스텀 온도·JSON 스키마를 지원하는 범용 멀티모달/LLM 호출 진입점 */
export async function callVlmMultimodal(
  config: ProviderCallConfig,
  request: MultimodalCallRequest,
): Promise<ProviderRawResponse> {
  const meta = VLM_PROVIDER_METAS[config.provider];
  if (meta.apiFormat === 'gemini') {
    return callGeminiMultimodal(config, request);
  }
  return callOpenAiCompatibleMultimodal(config, request);
}

export async function callVlmVision(
  config: ProviderCallConfig,
  prompts: BuiltVlmPrompts,
  image: PreparedVlmImage,
): Promise<ProviderRawResponse> {
  return callVlmMultimodal(config, {
    systemPrompt: prompts.systemPrompt,
    userPrompt: prompts.userPrompt,
    images: [image],
    temperature: 0.3,
    expectJson: true,
    geminiResponseSchema: buildGeminiResponseSchema(Boolean(prompts.includeKorean)),
  });
}

/** 프로바이더에서 사용 가능한 모델 목록을 조회한다 (Ollama /api/tags, OpenAI /models, Gemini /models). */
export async function listVlmModels(
  config: Omit<ProviderCallConfig, 'model'>,
): Promise<string[]> {
  const meta = VLM_PROVIDER_METAS[config.provider];
  const baseUrl = normalizeVlmBaseUrl(config.baseUrl);
  if (!baseUrl) {
    throw new VlmError('invalid_config', '올바른 API Base URL을 입력해 주세요.', {
      provider: config.provider,
    });
  }
  const apiKey = (config.apiKey ?? '').trim();
  if (meta.requiresApiKey && !apiKey) {
    throw new VlmError('auth', `${meta.shortLabel} API 키를 먼저 입력해 주세요.`, {
      provider: config.provider,
    });
  }

  const fetchFn = config.fetchImpl ?? fetch;

  if (meta.apiFormat === 'gemini') {
    let res: Response;
    let raw: string;
    try {
      res = await fetchFn(`${baseUrl}/models`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: config.signal,
      });
      raw = await res.text();
    } catch (err) {
      throw wrapNetworkError(err, config.provider);
    }
    if (!res.ok) throw classifyHttpError(res.status, raw, config.provider, apiKey, baseUrl);
    const data = JSON.parse(raw) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (data.models ?? [])
      .filter((m) =>
        Array.isArray(m.supportedGenerationMethods)
          ? m.supportedGenerationMethods.includes('generateContent')
          : true,
      )
      .map((m) => (m.name ?? '').replace(/^models\//, '').trim())
      .filter(Boolean);
  }

  if (config.provider === 'ollama') {
    try {
      const origin = new URL(baseUrl).origin;
      const tagsRes = await fetchFn(`${origin}/api/tags`, {
        method: 'GET',
        signal: config.signal,
      });
      if (tagsRes.ok) {
        const data = (await tagsRes.json()) as { models?: Array<{ name?: string }> };
        const names = (data.models ?? [])
          .map((m) => (m.name ?? '').trim())
          .filter(Boolean);
        if (names.length > 0) return names;
      }
    } catch (err) {
      if (
        (err instanceof DOMException || err instanceof Error) &&
        err.name === 'AbortError'
      ) {
        throw wrapNetworkError(err, config.provider);
      }
      // /api/tags 실패 시 표준 /models로 폴백
    }
  }

  let res: Response;
  let raw: string;
  try {
    res = await fetchFn(`${baseUrl}/models`, {
      method: 'GET',
      headers: buildOpenAiHeaders(config.provider, apiKey),
      signal: config.signal,
    });
    raw = await res.text();
  } catch (err) {
    throw wrapNetworkError(err, config.provider);
  }
  if (!res.ok) throw classifyHttpError(res.status, raw, config.provider, apiKey, baseUrl);

  const data = JSON.parse(raw) as { data?: Array<{ id?: string }> };
  return (data.data ?? [])
    .map((m) => (m.id ?? '').trim())
    .filter(Boolean);
}

/** 설정된 엔드포인트·API 키·모델명의 실제 응답 가능 여부를 최소 비용 핑으로 검증한다. */
export async function testVlmConnection(
  config: ProviderCallConfig,
): Promise<{ ok: true; elapsedMs: number; model: string }> {
  const { baseUrl, model, apiKey } = validateConfig(config);
  const fetchFn = config.fetchImpl ?? fetch;
  const meta = VLM_PROVIDER_METAS[config.provider];
  const startedAt = Date.now();

  if (meta.apiFormat === 'gemini') {
    let res: Response;
    let raw: string;
    try {
      res = await fetchFn(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Reply OK.' }] }],
          generationConfig: { maxOutputTokens: 8, temperature: 0 },
        }),
        signal: config.signal,
      });
      raw = await res.text();
    } catch (err) {
      throw wrapNetworkError(err, config.provider);
    }
    if (!res.ok) throw classifyHttpError(res.status, raw, config.provider, apiKey, baseUrl);
    return { ok: true, elapsedMs: Date.now() - startedAt, model };
  }

  let useMaxCompletionTokens = false;
  let includeTemperature = true;
  const sendPing = async () => {
    try {
      const res = await fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildOpenAiHeaders(config.provider, apiKey),
        body: JSON.stringify({
          model,
          ...(useMaxCompletionTokens ? { max_completion_tokens: 16 } : { max_tokens: 8 }),
          ...(includeTemperature ? { temperature: 0 } : {}),
          messages: [{ role: 'user', content: 'Reply OK.' }],
        }),
        signal: config.signal,
      });
      const raw = await res.text();
      return { res, raw };
    } catch (err) {
      throw wrapNetworkError(err, config.provider);
    }
  };

  let { res, raw } = await sendPing();
  for (let attempt = 0; attempt < 2 && !res.ok && (res.status === 400 || res.status === 422); attempt += 1) {
    let adjusted = false;
    if (!useMaxCompletionTokens && /max_tokens|max_completion_tokens/i.test(raw)) {
      useMaxCompletionTokens = true;
      adjusted = true;
    }
    if (includeTemperature && /temperature/i.test(raw)) {
      includeTemperature = false;
      adjusted = true;
    }
    if (!adjusted) break;
    ({ res, raw } = await sendPing());
  }

  if (!res.ok) throw classifyHttpError(res.status, raw, config.provider, apiKey, baseUrl);
  return { ok: true, elapsedMs: Date.now() - startedAt, model };
}
