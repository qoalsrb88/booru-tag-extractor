import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import {
  buildContextMenuQuickCopyTitle,
  buildContextMenuSpecs,
  CONTEXT_MENU_IDS,
  executeContextQuickCopy,
  isSameBooruPostImageUrl,
  type ContextQuickCopyDeps,
} from '../src/shared/quick-copy-runner';
import type { FormatSettings, TagClassificationMap, TagItem } from '../src/shared/types';

const SAMPLE_CLASSIFICATIONS: TagClassificationMap = Object.assign(Object.create(null), {
  'artist:mika_pikazo': { primary: 'style/artist', main: 'style' },
  'character:alice_(blue_archive)': { primary: 'subject/character', main: 'subject' },
  'general:1girl': { primary: 'subject/count', main: 'subject' },
  'general:cat_girl': { primary: 'subject/species', main: 'subject' },
  'general:long_hair': { primary: 'body/hair', main: 'body' },
  'general:school_uniform': { primary: 'clothes/onepiece', main: 'clothes' },
  'general:sword': { primary: 'object/weapon', main: 'object' },
  'general:standing': { primary: 'action/posture', main: 'action' },
  'general:e.g.o_(project_moon)': { primary: 'clothes', main: 'clothes' },
  'rating:general': { primary: 'meta/rating_tag', main: 'meta' },
});

const SAMPLE_AI_TAGS: TagItem[] = [
  { name: 'alice_(blue_archive)', category: 'character', confidence: 0.94, source: 'ai' },
  { name: '1girl', category: 'general', confidence: 0.99, source: 'ai' },
  { name: 'cat_girl', category: 'general', confidence: 0.85, source: 'ai' },
  { name: 'long_hair', category: 'general', confidence: 0.91, source: 'ai' },
  { name: 'school_uniform', category: 'general', confidence: 0.88, source: 'ai' },
  { name: 'e.g.o_(project_moon)', category: 'general', confidence: 0.72, source: 'ai' },
  { name: 'sword', category: 'general', confidence: 0.79, source: 'ai' },
  { name: 'standing', category: 'general', confidence: 0.83, source: 'ai' },
  { name: 'weak_tag', category: 'general', confidence: 0.12, source: 'ai' },
  { name: 'general', category: 'rating', confidence: 0.98, source: 'ai' },
];

function createBaseDeps(
  settings: FormatSettings = structuredClone(DEFAULT_SETTINGS),
  overrides: Partial<ContextQuickCopyDeps> = {},
): ContextQuickCopyDeps {
  return {
    loadSettings: async () => settings,
    tryExtractBooruPost: async () => null,
    fetchImageDataUrl: async () => ({ ok: true, dataUrl: 'data:image/png;base64,AA==' }),
    inferViaSidePanel: async () => null,
    inferViaOffscreen: async () => ({
      ok: true,
      tags: SAMPLE_AI_TAGS,
      elapsedMs: 185,
      backend: 'webgpu',
    }),
    classifyTags: async () => ({
      packLoaded: true,
      classifications: SAMPLE_CLASSIFICATIONS,
    }),
    copyText: async () => ({ ok: true }),
    onProgress: vi.fn(),
    ...overrides,
  };
}

describe('우클릭 컨텍스트 메뉴 태그 바로 복사 (스마트 하이브리드)', () => {
  it('현재 선택된 프리셋명을 컨텍스트 메뉴 제목에 반영한다', () => {
    expect(buildContextMenuQuickCopyTitle({ extractionPreset: 'character-design' })).toBe(
      '태그 바로 복사 (캐릭터 디자인)',
    );
    expect(buildContextMenuQuickCopyTitle({ extractionPreset: 'full-scene' })).toBe(
      '태그 바로 복사 (씬 전체)',
    );
    expect(buildContextMenuQuickCopyTitle({ extractionPreset: 'pose-composition' })).toBe(
      '태그 바로 복사 (포즈 · 구도)',
    );
    expect(buildContextMenuQuickCopyTitle({ extractionPreset: 'raw-all' })).toBe(
      '태그 바로 복사 (전체 원본)',
    );
  });

  it('이미지 우클릭 컨텍스트 메뉴 모드별로 1뎁스(1항목) 또는 서브메뉴(2항목) 구성을 정확히 생성한다', () => {
    expect(DEFAULT_SETTINGS.imageContextMenuMode).toBe('quick-copy');

    const quickOnly = buildContextMenuSpecs({
      extractionPreset: 'character-design',
      imageContextMenuMode: 'quick-copy',
    });
    expect(quickOnly.filter((m) => m.contexts.includes('image')).map((m) => m.id)).toEqual([
      CONTEXT_MENU_IDS.QUICK_COPY_IMAGE,
    ]);
    expect(quickOnly.find((m) => m.id === CONTEXT_MENU_IDS.SCAN_PAGE)?.contexts).toEqual(['page']);

    const panelOnly = buildContextMenuSpecs({
      extractionPreset: 'full-scene',
      imageContextMenuMode: 'sidepanel',
    });
    expect(panelOnly.filter((m) => m.contexts.includes('image')).map((m) => m.id)).toEqual([
      CONTEXT_MENU_IDS.TAG_IMAGE,
    ]);

    const both = buildContextMenuSpecs({
      extractionPreset: 'pose-composition',
      imageContextMenuMode: 'both',
    });
    expect(both.filter((m) => m.contexts.includes('image')).map((m) => m.id)).toEqual([
      CONTEXT_MENU_IDS.QUICK_COPY_IMAGE,
      CONTEXT_MENU_IDS.TAG_IMAGE,
    ]);
    expect(both[0].title).toBe('태그 바로 복사 (포즈 · 구도)');
  });

  it('Booru 포스트 메인/프리뷰 이미지 URL 일치 여부를 안전하게 판별한다', () => {
    const booru = {
      imageUrl: 'https://cdn.donmai.us/original/ab/cd/sample_123.png',
      previewUrl: 'https://cdn.donmai.us/sample/ab/cd/sample_123.jpg',
    };
    expect(
      isSameBooruPostImageUrl('https://cdn.donmai.us/sample/ab/cd/sample_123.jpg', booru),
    ).toBe(true);
    expect(
      isSameBooruPostImageUrl('https://cdn.donmai.us/180x180/other_999.jpg', booru),
    ).toBe(false);
    expect(isSameBooruPostImageUrl('data:image/png;base64,AAA', booru)).toBe(false);
  });

  it('일반 웹 이미지(Pinterest 등)에서 사이드 패널이 닫혀 있으면 Offscreen 백그라운드 AI 추론 후 현재 프리셋·NAI 문법으로 복사한다', async () => {
    const copied: string[] = [];
    const inferPanel = vi.fn(async () => null);
    const inferOffscreen = vi.fn(async () => ({
      ok: true,
      tags: SAMPLE_AI_TAGS,
      elapsedMs: 185,
      backend: 'webgpu' as const,
    }));

    const outcome = await executeContextQuickCopy(
      { imageUrl: 'https://i.pinimg.com/736x/aa/bb/pin.jpg', pageUrl: 'https://www.pinterest.com/pin/1/' },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        inferViaSidePanel: inferPanel,
        inferViaOffscreen: inferOffscreen,
        copyText: async (text) => {
          copied.push(text);
          return { ok: true };
        },
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.origin).toBe('offscreen-ai');
    expect(outcome.copiedCount).toBe(4);
    expect(copied).toEqual([
      'cat girl,\nschool uniform, e.g.o (project moon),\nlong hair,',
    ]);
    expect(outcome.toastText).toBe('✓ 4개 태그 복사됨 · 캐릭터 디자인 (WEBGPU 185ms)');
    expect(inferPanel).toHaveBeenCalledTimes(1);
    expect(inferOffscreen).toHaveBeenCalledTimes(1);
  });

  it('사이드 패널에 모델이 이미 로드되어 있으면 패널 모델을 재사용하고 Offscreen 추론을 호출하지 않는다', async () => {
    const copied: string[] = [];
    const inferOffscreen = vi.fn(async () => ({ ok: true, tags: [] }));
    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      includeDesignProps: true,
      escapeParens: true,
    };

    const outcome = await executeContextQuickCopy(
      { imageUrl: 'https://pbs.twimg.com/media/test.jpg' },
      createBaseDeps(settings, {
        inferViaSidePanel: async () => ({
          ok: true,
          tags: SAMPLE_AI_TAGS,
          elapsedMs: 92,
          backend: 'webgpu',
        }),
        inferViaOffscreen: inferOffscreen,
        copyText: async (text) => {
          copied.push(text);
          return { ok: true };
        },
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.origin).toBe('sidepanel-ai');
    expect(inferOffscreen).not.toHaveBeenCalled();
    expect(copied).toEqual([
      'cat girl,\nschool uniform, e.g.o \\(project moon\\),\nlong hair,\nsword,',
    ]);
    expect(outcome.toastText).toContain('WEBGPU 92ms');
  });

  it('Booru 포스트 메인 이미지 우클릭 시 AI 추론 없이 원본 Booru 태그로 즉시 복사한다', async () => {
    const copied: string[] = [];
    const fetchMock = vi.fn();
    const inferOffscreen = vi.fn();

    const outcome = await executeContextQuickCopy(
      {
        imageUrl: 'https://cdn.donmai.us/sample/ab/cd/sample_123.jpg',
        pageUrl: 'https://danbooru.donmai.us/posts/123',
      },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        tryExtractBooruPost: async () => ({
          site: 'danbooru',
          postUrl: 'https://danbooru.donmai.us/posts/123',
          postId: '123',
          previewUrl: 'https://cdn.donmai.us/sample/ab/cd/sample_123.jpg',
          tags: [
            { name: 'mika_pikazo', category: 'artist', source: 'booru' },
            { name: '1girl', category: 'general', source: 'booru' },
            { name: 'long_hair', category: 'general', source: 'booru' },
            { name: 'school_uniform', category: 'general', source: 'booru' },
            { name: 'standing', category: 'general', source: 'booru' },
          ],
        }),
        fetchImageDataUrl: fetchMock,
        inferViaOffscreen: inferOffscreen,
        copyText: async (text) => {
          copied.push(text);
          return { ok: true };
        },
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.origin).toBe('booru');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inferOffscreen).not.toHaveBeenCalled();
    expect(copied).toEqual(['school uniform,\nlong hair,']);
    expect(outcome.toastText).toBe('✓ 2개 태그 복사됨 · 캐릭터 디자인 (원본)');
  });

  it('Booru 포스트 페이지에서 다른 추천 썸네일을 우클릭하면 원본 태그 대신 AI 추론 경로를 탄다', async () => {
    const inferOffscreen = vi.fn(async () => ({
      ok: true,
      tags: SAMPLE_AI_TAGS,
      elapsedMs: 140,
      backend: 'wasm' as const,
    }));

    const outcome = await executeContextQuickCopy(
      {
        imageUrl: 'https://cdn.donmai.us/180x180/other_post.jpg',
        pageUrl: 'https://danbooru.donmai.us/posts/123',
      },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        tryExtractBooruPost: async () => ({
          site: 'danbooru',
          postUrl: 'https://danbooru.donmai.us/posts/123',
          previewUrl: 'https://cdn.donmai.us/sample/ab/cd/sample_123.jpg',
          tags: [{ name: 'long_hair', category: 'general', source: 'booru' }],
        }),
        inferViaOffscreen: inferOffscreen,
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.origin).toBe('offscreen-ai');
    expect(inferOffscreen).toHaveBeenCalledTimes(1);
  });

  it('AI 모델이 설치되지 않았을 때 명확한 안내와 모델 배지를 반환한다', async () => {
    const outcome = await executeContextQuickCopy(
      { imageUrl: 'https://i.pinimg.com/736x/aa/bb/pin.jpg' },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        inferViaOffscreen: async () => ({
          ok: false,
          code: 'MODEL_NOT_READY',
          error: 'AI 모델이 아직 준비되지 않았습니다.',
        }),
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe('MODEL_NOT_READY');
    expect(outcome.badgeText).toBe('모델');
    expect(outcome.toastText).toContain('준비되지 않았습니다');
  });

  it('분류 팩이 없을 때 폴백 표기를 토스트에 명시하고, 결과가 0개면 복사를 건너뛴다', async () => {
    const copyMock = vi.fn(async () => ({ ok: true }));
    const fallbackOutcome = await executeContextQuickCopy(
      { imageUrl: 'https://example.com/a.png' },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        classifyTags: async () => ({ packLoaded: false, classifications: {} }),
        copyText: copyMock,
      }),
    );
    expect(fallbackOutcome.ok).toBe(true);
    expect(fallbackOutcome.packFallback).toBe(true);
    expect(fallbackOutcome.toastText).toContain('캐릭터 디자인 (폴백)');

    const emptyCopyMock = vi.fn(async () => ({ ok: true }));
    const emptyOutcome = await executeContextQuickCopy(
      { imageUrl: 'https://example.com/b.png' },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        inferViaOffscreen: async () => ({
          ok: true,
          tags: [{ name: '1girl', category: 'general', confidence: 0.99, source: 'ai' }],
          elapsedMs: 100,
          backend: 'webgpu',
        }),
        copyText: emptyCopyMock,
      }),
    );
    expect(emptyOutcome.ok).toBe(false);
    expect(emptyOutcome.code).toBe('EMPTY_RESULT');
    expect(emptyCopyMock).not.toHaveBeenCalled();
  });

  it('연속 우클릭 시 오래된 요청은 클립보드를 덮어쓰지 않고 stale로 조용히 종료한다', async () => {
    const copied: string[] = [];
    let staleFlag = false;
    const outcome = await executeContextQuickCopy(
      { imageUrl: 'https://i.pinimg.com/736x/slow.jpg' },
      createBaseDeps(structuredClone(DEFAULT_SETTINGS), {
        isStale: () => staleFlag,
        inferViaOffscreen: async () => {
          // 추론 도중 사용자가 다른 이미지를 새로 우클릭한 상황 시뮬레이션
          staleFlag = true;
          return {
            ok: true,
            tags: SAMPLE_AI_TAGS,
            elapsedMs: 250,
            backend: 'webgpu',
          };
        },
        copyText: async (text) => {
          copied.push(text);
          return { ok: true };
        },
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.stale).toBe(true);
    expect(outcome.code).toBe('STALE');
    expect(copied).toHaveLength(0);
  });
});
