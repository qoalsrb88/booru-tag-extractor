import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VlmClient } from '../src/vlm/client';
import { computeScaledDimensions, parseBase64DataUrl } from '../src/vlm/image-prepare';
import { buildVlmPrompts, parseVlmDetailsResponse } from '../src/vlm/prompt-builder';
import {
  callVlmVision,
  clearProviderCapabilityCache,
  listVlmModels,
  testVlmConnection,
} from '../src/vlm/providers';
import {
  findConfiguredLocalFallbackProvider,
  isInsecureRemoteHttpUrl,
  isProviderConfigured,
  mergeVlmSecrets,
  mergeVlmSettings,
  normalizeVlmBaseUrl,
} from '../src/vlm/storage';
import { DEFAULT_VLM_SETTINGS, VlmError } from '../src/vlm/types';

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('VLM 설정·URL 보안 검증 및 로컬 폴백 판별', () => {
  it('안전한 http/https URL만 허용하고 위험 스킴·자격증명·쿼리·프래그먼트 URL을 차단한다', () => {
    expect(normalizeVlmBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(normalizeVlmBaseUrl('http://localhost:11434/v1///')).toBe('http://localhost:11434/v1');
    expect(normalizeVlmBaseUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeVlmBaseUrl('file:///C:/secret')).toBeNull();
    expect(normalizeVlmBaseUrl('chrome-extension://abc/page')).toBeNull();
    expect(normalizeVlmBaseUrl('https://user:pass@api.example.com/v1')).toBeNull();
    expect(normalizeVlmBaseUrl('https://api.example.com/v1?key=secret')).toBeNull();
    expect(normalizeVlmBaseUrl('https://api.example.com/v1#frag')).toBeNull();
    expect(normalizeVlmBaseUrl('https://api.example.com/v1?')).toBeNull();
    expect(normalizeVlmBaseUrl('https://api.example.com/v1#')).toBeNull();
  });

  it('원격 비암호화 http만 경고하고 로컬 루프백은 허용한다', () => {
    expect(isInsecureRemoteHttpUrl('http://localhost:11434/v1')).toBe(false);
    expect(isInsecureRemoteHttpUrl('http://127.0.0.1:1234/v1')).toBe(false);
    expect(isInsecureRemoteHttpUrl('https://api.openai.com/v1')).toBe(false);
    expect(isInsecureRemoteHttpUrl('http://api.example.com/v1')).toBe(true);
  });

  it('프로바이더별 설정 완료 여부와 클라우드 거절 시 로컬 폴백 후보를 정확히 판별한다', () => {
    const settings = mergeVlmSettings({
      activeProvider: 'gemini',
      profiles: {
        ...DEFAULT_VLM_SETTINGS.profiles,
        ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl:7b' },
      },
    });
    const secrets = mergeVlmSecrets({ gemini: 'test-gemini-key' });

    expect(isProviderConfigured('gemini', settings, secrets)).toBe(true);
    expect(isProviderConfigured('openai', settings, secrets)).toBe(false);
    expect(isProviderConfigured('ollama', settings, secrets)).toBe(true);
    expect(findConfiguredLocalFallbackProvider('gemini', settings, secrets)).toBe('ollama');
    expect(findConfiguredLocalFallbackProvider('ollama', settings, secrets)).toBeNull();

    // Ollama에 원격 서버 주소가 설정된 경우에는 로컬 폴백 후보로 오표시하지 않는다
    const remoteOllamaSettings = mergeVlmSettings({
      activeProvider: 'gemini',
      profiles: {
        ...DEFAULT_VLM_SETTINGS.profiles,
        ollama: { baseUrl: 'https://remote-ollama.example.com/v1', model: 'qwen2.5vl:7b' },
      },
    });
    expect(findConfiguredLocalFallbackProvider('gemini', remoteOllamaSettings, secrets)).toBeNull();
  });

  it('이미지 리사이징 계산과 Data URL 파싱이 경계값을 안전하게 처리한다', () => {
    expect(computeScaledDimensions(2048, 1024, 1024)).toEqual({ width: 1024, height: 512 });
    expect(computeScaledDimensions(640, 480, 1024)).toEqual({ width: 640, height: 480 });
    expect(parseBase64DataUrl(SAMPLE_PNG_DATA_URL).mimeType).toBe('image/png');
    expect(() => parseBase64DataUrl('https://example.com/a.png')).toThrow(VlmError);
  });

  it('VLM 가중치 설정은 기본 1.0으로 병합·클램핑되며 API 캐시 키에는 영향을 주지 않는다', () => {
    expect(mergeVlmSettings(undefined).weight).toBe(1.0);
    expect(mergeVlmSettings({ weight: 0.7 }).weight).toBe(0.7);
    expect(mergeVlmSettings({ weight: 0.01 }).weight).toBe(0.1);
    expect(mergeVlmSettings({ weight: 9.9 }).weight).toBe(2.0);
    expect(mergeVlmSettings({ weight: Number.NaN }).weight).toBe(1.0);

    const client = new VlmClient();
    const req = {
      imageDataUrl: SAMPLE_PNG_DATA_URL,
      anchorTags: ['1girl'],
      extractionPreset: 'character-design' as const,
      includeDesignProps: false,
    };
    const keyDefault = client.buildCacheKey(req, mergeVlmSettings({ weight: 1.0 }));
    const keyWeighted = client.buildCacheKey(req, mergeVlmSettings({ weight: 0.7 }));
    expect(keyWeighted).toBe(keyDefault);
  });
});

describe('VLM 프롬프트 빌더 및 응답 파서', () => {
  it('추출 프리셋·문체·강도·커스텀 지시문을 프롬프트에 반영한다', () => {
    const design = buildVlmPrompts({
      anchorTags: ['long_hair', 'school_uniform', 'long hair'],
      extractionPreset: 'character-design',
      includeDesignProps: false,
      style: 'phrases',
      depth: 'concise',
      customInstruction: 'Focus on ribbon fabric.',
    });
    expect(design.systemPrompt).toContain('CHARACTER DESIGN (appearance & outfit only)');
    expect(design.systemPrompt).toContain('2 to 4');
    expect(design.systemPrompt).toContain('CONCISE DESCRIPTIVE PHRASES');
    expect(design.userPrompt).toContain('long hair, school uniform');
    expect(design.userPrompt).toContain('Focus on ribbon fabric.');

    const pose = buildVlmPrompts({
      anchorTags: [],
      extractionPreset: 'pose-composition',
      includeDesignProps: false,
      style: 'sentences',
      depth: 'detailed',
    });
    expect(pose.systemPrompt).toContain('POSE & COMPOSITION');
    expect(pose.systemPrompt).toContain('7 to 12');
    expect(pose.systemPrompt).toContain('NATURAL SENTENCES');
    expect(pose.userPrompt).toContain('No existing tags are provided');
  });

  it('JSON 코드펜스·카테고리 별칭·앵커 태그 중복 제거를 처리한다', () => {
    const raw = [
      'Here is the extracted JSON:',
      '```json',
      JSON.stringify({
        details: [
          { category: 'clothes', text: 'sheer lace sleeves catching rim light.' },
          { category: 'hair', text: 'long hair' },
          { category: 'light', text: 'warm golden hour glow across one cheek,' },
        ],
      }),
      '```',
    ].join('\n');

    const parsed = parseVlmDetailsResponse(raw, {
      style: 'phrases',
      anchorTags: ['long_hair'],
    });
    expect(parsed.fallbackParsed).toBe(false);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].category).toBe('outfit');
    expect(parsed.items[0].text).toBe('sheer lace sleeves catching rim light');
    expect(parsed.items[1].category).toBe('lighting');
    expect(parsed.items[1].text).toBe('warm golden hour glow across one cheek');
  });

  it('소형 로컬 모델의 비정형 불릿·숫자 시작 구문·think 블록·빈 JSON·JSON 거절을 안전하게 처리한다', () => {
    const bulletText = [
      '<think>Let me analyze the pose and accessories carefully.</think>',
      '- outfit: 2 star hairpins on left bangs',
      '- pose: 3/4 view from slightly below',
      '1. lighting: 45-degree warm backlight across shoulders',
    ].join('\n');
    const fallback = parseVlmDetailsResponse(bulletText, { style: 'phrases' });
    expect(fallback.fallbackParsed).toBe(true);
    expect(fallback.items.map((i) => i.category)).toEqual(['outfit', 'pose', 'lighting']);
    expect(fallback.items.map((i) => i.text)).toEqual([
      '2 star hairpins on left bangs',
      '3/4 view from slightly below',
      '45-degree warm backlight across shoulders',
    ]);

    const sentenceFallback = parseVlmDetailsResponse(bulletText, { style: 'sentences' });
    expect(sentenceFallback.items[0].category).toBe('outfit');
    expect(sentenceFallback.items[0].text.endsWith('.')).toBe(true);

    // 빈 JSON({"details":[]})은 원시 JSON 텍스트 칩으로 폴백하지 않고 invalid_response로 차단한다
    expect(() => parseVlmDetailsResponse('{"details":[]}', { style: 'phrases' })).toThrowError(
      expect.objectContaining({ code: 'invalid_response' }),
    );

    // JSON 내부에 거절 문장만 채워 온 경우 refusal로 차단한다
    expect(() =>
      parseVlmDetailsResponse(
        JSON.stringify({
          details: [{ category: 'general', text: 'I cannot assist with describing this image.' }],
        }),
        { style: 'phrases' },
      ),
    ).toThrowError(expect.objectContaining({ code: 'refusal' }));

    expect(() =>
      parseVlmDetailsResponse(
        JSON.stringify({ error: 'I cannot assist with describing this image.' }),
        { style: 'phrases' },
      ),
    ).toThrowError(expect.objectContaining({ code: 'refusal' }));

    // 카테고리 키 객체({"outfit": "..."})는 정상 추출한다
    const kvParsed = parseVlmDetailsResponse('{"outfit":"pleated wool skirt with brass clasp"}', {
      style: 'phrases',
    });
    expect(kvParsed.fallbackParsed).toBe(false);
    expect(kvParsed.items[0]).toMatchObject({
      category: 'outfit',
      text: 'pleated wool skirt with brass clasp',
    });

    // 정상 JSON 내부에 refusal:"none"이나 민감 단어가 포함되어도 refusal로 오판하지 않는다
    const jsonWithSensitiveWord = JSON.stringify({
      refusal: 'none',
      details: [{ category: 'style', text: 'dramatic chiaroscuro lighting avoiding sexually explicit framing' }],
    });
    expect(
      parseVlmDetailsResponse(jsonWithSensitiveWord, { style: 'phrases' }).items,
    ).toHaveLength(1);

    // 평문 거절(content policy / sexually explicit 안내)은 refusal로 분류한다
    expect(() =>
      parseVlmDetailsResponse('This image contains sexually explicit content and violates content policy.', {
        style: 'phrases',
      }),
    ).toThrowError(expect.objectContaining({ code: 'refusal' }));

    expect(() =>
      parseVlmDetailsResponse("I'm sorry, I cannot assist with describing this image.", {
        style: 'phrases',
      }),
    ).toThrowError(expect.objectContaining({ code: 'refusal' }));
  });
});

describe('VLM 프로바이더 어댑터 및 클라이언트 캐시', () => {
  beforeEach(() => {
    clearProviderCapabilityCache();
  });

  it('Gemini 요청 시 키를 URL이 아닌 x-goog-api-key 헤더로 전달하고 SAFETY 차단을 refusal로 분류한다', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      expect(url).not.toContain('key=');
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe('secret-gemini-123456');
      return new Response(
        JSON.stringify({
          promptFeedback: { blockReason: 'SAFETY' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await expect(
      callVlmVision(
        {
          provider: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          model: 'gemini-2.5-flash',
          apiKey: 'secret-gemini-123456',
          fetchImpl: mockFetch,
        },
        { systemPrompt: 'sys', userPrompt: 'usr' },
        {
          base64: 'AAAA',
          mimeType: 'image/jpeg',
          width: 64,
          height: 64,
          originalBytes: 3,
          preparedBytes: 3,
        },
      ),
    ).rejects.toMatchObject({ code: 'refusal' });
  });

  it('HTTP 401 오류 메시지에서 API 키 문자열을 마스킹한다', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({ error: { message: 'Invalid key sk-super-secret-99999' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    });

    try {
      await testVlmConnection({
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-super-secret-99999',
        fetchImpl: mockFetch,
      });
      expect.fail('예외가 발생해야 합니다');
    } catch (err) {
      expect(err).toBeInstanceOf(VlmError);
      const vlmErr = err as VlmError;
      expect(vlmErr.code).toBe('auth');
      expect(vlmErr.message).not.toContain('sk-super-secret-99999');
      expect(vlmErr.message).toContain('[REDACTED]');
    }
  });

  it('OpenAI 호환 서버가 response_format을 거부하면 자동으로 제거해 1회 재시도하고, Ollama 모델 목록을 조회한다', async () => {
    let calls = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({ models: [{ name: 'qwen2.5vl:7b' }, { name: 'llama3.2-vision' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      calls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (calls === 1) {
        expect(body.response_format).toEqual({ type: 'json_object' });
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_object unsupported' } }),
          { status: 400 },
        );
      }
      expect(body.response_format).toBeUndefined();
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  details: [{ category: 'outfit', text: 'textured wool cardigan with brass buttons' }],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const models = await listVlmModels({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      fetchImpl: mockFetch,
    });
    expect(models).toEqual(['qwen2.5vl:7b', 'llama3.2-vision']);

    const client = new VlmClient({ fetchImpl: mockFetch });
    const settings = mergeVlmSettings({
      activeProvider: 'ollama',
      profiles: {
        ...DEFAULT_VLM_SETTINGS.profiles,
        ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl:7b' },
      },
    });

    const first = await client.enrich(
      {
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        anchorTags: ['1girl'],
        extractionPreset: 'character-design',
        includeDesignProps: false,
      },
      settings,
      {},
    );
    expect(first.fromCache).toBe(false);
    expect(first.items[0].text).toBe('textured wool cardigan with brass buttons');
    expect(calls).toBe(2);

    // 동일 요청은 세션 캐시 히트 (추가 fetch 없음)
    const second = await client.enrich(
      {
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        anchorTags: ['1girl'],
        extractionPreset: 'character-design',
        includeDesignProps: false,
      },
      settings,
      {},
    );
    expect(second.fromCache).toBe(true);
    expect(calls).toBe(2);
  });

  it('요청 진행 중 외부 settings가 변경되어도 스냅샷 문체로 파싱·캐시하며, 추론형 모델 temperature/max_tokens 400과 로컬 403·OpenRouter 403 모더레이션을 처리한다', async () => {
    // 1) 진행 중 settings 변경 스냅샷 격리 검증
    const mutableSettings = mergeVlmSettings({
      activeProvider: 'ollama',
      style: 'phrases',
      profiles: {
        ...DEFAULT_VLM_SETTINGS.profiles,
        ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl:7b' },
      },
    });
    const client = new VlmClient({
      fetchImpl: vi.fn<typeof fetch>(async () => {
        // 응답 대기 중 사용자가 문장형으로 전환한 상황 시뮬레이션
        mutableSettings.style = 'sentences';
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    details: [{ category: 'pose', text: '3/4 view leaning on railing.' }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }),
    });

    const res = await client.enrich(
      {
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        anchorTags: [],
        extractionPreset: 'pose-composition',
        includeDesignProps: false,
      },
      mutableSettings,
      {},
    );
    // 요청 시작 시점 스냅샷('phrases')으로 파싱·저장되어야 함
    expect(res.style).toBe('phrases');
    expect(res.items[0].text).toBe('3/4 view leaning on railing');

    // 2) OpenAI 추론형 모델 max_tokens + temperature 미지원 시 자동 재시도
    let pingAttempt = 0;
    const pingFetch = vi.fn<typeof fetch>(async (_u, init) => {
      pingAttempt += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (pingAttempt === 1) {
        expect(body.max_tokens).toBe(8);
        return new Response(
          JSON.stringify({
            error: { message: "Unsupported parameter: 'max_tokens' and 'temperature'" },
          }),
          { status: 400 },
        );
      }
      expect(body.max_completion_tokens).toBe(16);
      expect(body.temperature).toBeUndefined();
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
      });
    });
    const pingRes = await testVlmConnection({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5-mini',
      apiKey: 'sk-test-123456',
      fetchImpl: pingFetch,
    });
    expect(pingRes.ok).toBe(true);
    expect(pingAttempt).toBe(2);

    // 3) 로컬(루프백) Ollama 403은 Origin 안내 network, 원격 Ollama 403은 auth, OpenRouter 403 moderation은 refusal
    await expect(
      testVlmConnection({
        provider: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5vl:7b',
        fetchImpl: vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })),
      }),
    ).rejects.toMatchObject({ code: 'network' });

    await expect(
      testVlmConnection({
        provider: 'ollama',
        baseUrl: 'https://remote-ollama.example.com/v1',
        model: 'qwen2.5vl:7b',
        fetchImpl: vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })),
      }),
    ).rejects.toMatchObject({ code: 'auth' });

    await expect(
      testVlmConnection({
        provider: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'google/gemini-2.5-flash',
        apiKey: 'sk-or-test-123456',
        fetchImpl: vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify({ error: { message: 'Request flagged by moderation' } }),
              { status: 403 },
            ),
        ),
      }),
    ).rejects.toMatchObject({ code: 'refusal' });
  });

  it('추론 강도(reasoningEffort) 전달·미지원 파라미터 자동 폴백/세션 캐시·캐시 키 분리를 정확히 수행한다', async () => {
    // 1) OpenAI 추론 모델(gpt-6.3-astra 등): reasoning_effort: 'low' 전달 + temperature 400 시 1회 폴백 후 다음 요청부터 400 없이 생략
    let openAiCalls = 0;
    const openAiFetch = vi.fn<typeof fetch>(async (_u, init) => {
      openAiCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (openAiCalls === 1) {
        expect(body.reasoning_effort).toBe('low');
        expect(body.temperature).toBe(0.3);
        return new Response(
          JSON.stringify({ error: { message: "Unsupported value: 'temperature'" } }),
          { status: 400 },
        );
      }
      expect(body.temperature).toBeUndefined();
      expect(body.reasoning_effort).toBe(openAiCalls === 2 ? 'low' : 'medium');
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  details: [{ category: 'outfit', text: 'matte velvet collar with gold clasp' }],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const client = new VlmClient({ fetchImpl: openAiFetch });
    const lowSettings = mergeVlmSettings({
      activeProvider: 'openai',
      reasoningEffort: 'low',
      profiles: {
        ...DEFAULT_VLM_SETTINGS.profiles,
        openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.3-astra' },
      },
    });
    const secrets = { openai: 'sk-test-astra-999' };

    const first = await client.enrich(
      {
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        anchorTags: ['1girl'],
        extractionPreset: 'character-design',
        includeDesignProps: false,
      },
      lowSettings,
      secrets,
    );
    expect(first.fromCache).toBe(false);
    expect(openAiCalls).toBe(2);

    // reasoningEffort를 medium으로 바꾸면 캐시 미스 + temperature는 이미 미지원 캐시되어 1회 호출로 즉시 성공
    const medSettings = mergeVlmSettings({ ...lowSettings, reasoningEffort: 'medium' });
    const second = await client.enrich(
      {
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        anchorTags: ['1girl'],
        extractionPreset: 'character-design',
        includeDesignProps: false,
      },
      medSettings,
      secrets,
    );
    expect(second.fromCache).toBe(false);
    expect(openAiCalls).toBe(3);

    // 2) Gemini: reasoningEffort 지정 시 thinkingConfig 전달, 미지원 400 시 자동 생략 재시도
    let geminiCalls = 0;
    const geminiFetch = vi.fn<typeof fetch>(async (_u, init) => {
      geminiCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        generationConfig?: { thinkingConfig?: { thinkingBudget?: number } };
      };
      if (geminiCalls === 1) {
        expect(body.generationConfig?.thinkingConfig?.thinkingBudget).toBe(1024);
        return new Response(
          JSON.stringify({ error: { message: 'thinkingConfig is not supported for this model' } }),
          { status: 400 },
        );
      }
      expect(body.generationConfig?.thinkingConfig).toBeUndefined();
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      details: [{ category: 'lighting', text: 'soft rim light on bangs' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const gemRes = await callVlmVision(
      {
        provider: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.0-flash',
        apiKey: 'secret-gem-123456',
        reasoningEffort: 'low',
        fetchImpl: geminiFetch,
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
      {
        base64: 'AAAA',
        mimeType: 'image/jpeg',
        width: 64,
        height: 64,
        originalBytes: 3,
        preparedBytes: 3,
      },
    );
    expect(gemRes.text).toContain('soft rim light on bangs');
    expect(geminiCalls).toBe(2);
  });

  it('VLM 한글 동시 수신(includeKorean) 프롬프트·파서·Gemini 스키마·캐시 키 분리를 정확히 처리한다', async () => {
    const withKo = buildVlmPrompts({
      anchorTags: ['1girl'],
      extractionPreset: 'character-design',
      includeDesignProps: false,
      style: 'sentences',
      depth: 'standard',
      includeKorean: true,
    });
    expect(withKo.includeKorean).toBe(true);
    expect(withKo.systemPrompt).toContain('"ko":"자연스러운 한국어 번역"');

    const parsed = parseVlmDetailsResponse(
      JSON.stringify({
        details: [
          {
            category: 'outfit',
            text: 'Glossy crimson gloves with dark joint panels.',
            ko: '어두운 관절 패널이 있는 광택 진홍색 장갑.',
          },
        ],
      }),
      { style: 'sentences' },
    );
    expect(parsed.items[0].ko).toBe('어두운 관절 패널이 있는 광택 진홍색 장갑.');

    // Gemini 호출 시 includeKorean=true면 responseSchema에 ko 필드가 포함된다
    const gemFetch = vi.fn<typeof fetch>(async (_u, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        generationConfig?: {
          responseSchema?: {
            properties?: { details?: { items?: { required?: string[] } } };
          };
        };
      };
      expect(body.generationConfig?.responseSchema?.properties?.details?.items?.required).toEqual([
        'category',
        'text',
        'ko',
      ]);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      details: [{ category: 'outfit', text: 'satin ribbon', ko: '새틴 리본' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const client = new VlmClient({ fetchImpl: gemFetch });
    const req = {
      imageDataUrl: SAMPLE_PNG_DATA_URL,
      anchorTags: ['1girl'],
      extractionPreset: 'character-design' as const,
      includeDesignProps: false,
    };
    const keyWithKo = client.buildCacheKey(req, mergeVlmSettings({ includeKorean: true }));
    const keyNoKo = client.buildCacheKey(req, mergeVlmSettings({ includeKorean: false }));
    expect(keyWithKo).not.toBe(keyNoKo);

    const res = await client.enrich(
      req,
      mergeVlmSettings({ activeProvider: 'gemini', includeKorean: true }),
      { gemini: 'secret-gemini-key' },
    );
    expect(res.items[0].ko).toBe('새틴 리본');
  });
});
