import { describe, expect, it, vi } from 'vitest';
import { VlmClient } from '../src/vlm/client';
import { computeScaledDimensions, parseBase64DataUrl } from '../src/vlm/image-prepare';
import { buildVlmPrompts, parseVlmDetailsResponse } from '../src/vlm/prompt-builder';
import { callVlmVision, listVlmModels, testVlmConnection } from '../src/vlm/providers';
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
  it('안전한 http/https URL만 허용하고 위험 스킴·자격증명 URL을 차단한다', () => {
    expect(normalizeVlmBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(normalizeVlmBaseUrl('http://localhost:11434/v1///')).toBe('http://localhost:11434/v1');
    expect(normalizeVlmBaseUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeVlmBaseUrl('file:///C:/secret')).toBeNull();
    expect(normalizeVlmBaseUrl('chrome-extension://abc/page')).toBeNull();
    expect(normalizeVlmBaseUrl('https://user:pass@api.example.com/v1')).toBeNull();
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
  });

  it('이미지 리사이징 계산과 Data URL 파싱이 경계값을 안전하게 처리한다', () => {
    expect(computeScaledDimensions(2048, 1024, 1024)).toEqual({ width: 1024, height: 512 });
    expect(computeScaledDimensions(640, 480, 1024)).toEqual({ width: 640, height: 480 });
    expect(parseBase64DataUrl(SAMPLE_PNG_DATA_URL).mimeType).toBe('image/png');
    expect(() => parseBase64DataUrl('https://example.com/a.png')).toThrow(VlmError);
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

  it('소형 로컬 모델의 비정형 불릿 응답을 폴백 파싱하고, 거절 문구는 refusal로 분류한다', () => {
    const bulletText = [
      '- outfit: pleated satin skirt with crisp hem folds',
      '- lighting: cool moonlight rim along the shoulders',
    ].join('\n');
    const fallback = parseVlmDetailsResponse(bulletText, { style: 'sentences' });
    expect(fallback.fallbackParsed).toBe(true);
    expect(fallback.items).toHaveLength(2);
    expect(fallback.items[0].category).toBe('outfit');
    expect(fallback.items[0].text.endsWith('.')).toBe(true);

    expect(() =>
      parseVlmDetailsResponse("I'm sorry, I cannot assist with describing this image.", {
        style: 'phrases',
      }),
    ).toThrowError(expect.objectContaining({ code: 'refusal' }));
  });
});

describe('VLM 프로바이더 어댑터 및 클라이언트 캐시', () => {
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
});
