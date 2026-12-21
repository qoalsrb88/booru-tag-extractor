import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { initBooruQuickCopy } from '../src/booru/quick-copy';
import { DEFAULT_SETTINGS, SETTINGS_VERSION } from '../src/shared/constants';
import { mergeSettings, needsSettingsMigration } from '../src/shared/storage';
import { buildCopyGroups, buildCopyText, filterTagsForCopy } from '../src/shared/tag-format';
import { classifyTagsWithPack, createTagPackFromData } from '../src/shared/tagorg-engine';
import type { FormatSettings, TagItem } from '../src/shared/types';

function createMiniTestPack() {
  return createTagPackFromData({
    format: 'tagorg-pack',
    schema: 1,
    version: 'test-mini',
    columns: [
      'key',
      'type',
      'count',
      'primary',
      'rating',
      'secondary',
      'regions',
      'identity',
      'status',
      'display',
    ],
    taxonomy: {
      categories: [
        { id: 'meta', subs: [{ id: 'quality' }, { id: 'technical' }, { id: 'rating_tag' }] },
        { id: 'style', subs: [{ id: 'artist' }, { id: 'art_style' }] },
        { id: 'subject', subs: [{ id: 'count' }, { id: 'species' }, { id: 'character' }] },
        { id: 'series', subs: [] },
        { id: 'text', subs: [{ id: 'mark' }] },
        { id: 'composition', subs: [{ id: 'framing' }] },
        { id: 'action', subs: [{ id: 'posture' }, { id: 'expression' }, { id: 'gaze' }] },
        {
          id: 'clothes',
          subs: [{ id: 'hair_acc' }, { id: 'onepiece' }, { id: 'legwear' }, { id: 'accessory' }],
        },
        { id: 'body', subs: [{ id: 'hair' }, { id: 'eyes' }, { id: 'features' }] },
        { id: 'object', subs: [{ id: 'weapon' }, { id: 'prop' }, { id: 'food' }] },
        { id: 'effect', subs: [{ id: 'lighting' }] },
        { id: 'background', subs: [{ id: 'bg_type' }] },
      ],
    },
    rules: {},
    layouts: { default: { label: '기본', sections: [] } },
    presets: { sort_only: { label: '정렬만', exclude: [] } },
    guess: {
      head_categories: ['composition', 'action', 'clothes', 'body', 'object', 'effect', 'background'],
      patterns: [
        { pattern: '* hair', primary: 'body/hair', identity: true },
        { pattern: '* dress', primary: 'clothes/onepiece' },
      ],
    },
    kaomoji: ['^_^', 'o_o'],
    aliases: { 'school uniform alias': 'school uniform' },
    tags: [
      ['1girl', 0, 500000, 'subject/count'],
      ['solo', 0, 400000, 'subject/count'],
      ['cat girl', 0, 100000, 'subject/species'],
      ['alice (blue archive)', 4, 20000, 'subject/character'],
      ['blue archive', 3, 150000, 'series'],
      ['mika pikazo', 1, 5000, 'style/artist'],
      ['anime coloring', 0, 10000, 'style/art_style'],
      ['long hair', 0, 300000, 'body/hair', '', [], [], 1],
      ['blue eyes', 0, 250000, 'body/eyes', '', [], [], 1],
      ['halo', 0, 90000, 'body/features'],
      ['hair ribbon', 0, 120000, 'clothes/hair_acc'],
      ['school uniform', 0, 200000, 'clothes/onepiece'],
      ['thighhighs', 0, 180000, 'clothes/legwear'],
      ['dress', 0, 190000, 'clothes/onepiece'],
      ['sword', 0, 80000, 'object/weapon'],
      ['bag', 0, 70000, 'object/prop'],
      ['cake', 0, 50000, 'object/food'],
      ['standing', 0, 160000, 'action/posture'],
      ['smile', 0, 220000, 'action/expression'],
      ['looking at viewer', 0, 260000, 'action/gaze'],
      ['upper body', 0, 210000, 'composition/framing'],
      ['simple background', 0, 170000, 'background/bg_type'],
      ['sunlight', 0, 60000, 'effect/lighting'],
      ['highres', 5, 300000, 'meta/quality'],
      ['watermark', 0, 90000, 'text/mark'],
      ['unclassified_etc_tag', 0, 100, 'etc'],
    ],
  });
}

const SAMPLE_TAGS: TagItem[] = [
  { name: 'mika_pikazo', category: 'artist' },
  { name: 'blue_archive', category: 'copyright' },
  { name: 'alice_(blue_archive)', category: 'character' },
  { name: 'brand_new_char_2026', category: 'character' },
  { name: '1girl', category: 'general' },
  { name: 'solo', category: 'general' },
  { name: 'thighhighs', category: 'general' },
  { name: 'long_hair', category: 'general' },
  { name: 'cat_girl', category: 'general' },
  { name: 'blue_eyes', category: 'general' },
  { name: 'halo', category: 'general' },
  { name: 'hair_ribbon', category: 'general' },
  { name: 'school_uniform', category: 'general' },
  { name: 'neon_cyber_dress', category: 'general' },
  { name: 'sword', category: 'general' },
  { name: 'bag', category: 'general' },
  { name: 'cake', category: 'general' },
  { name: 'standing', category: 'general' },
  { name: 'smile', category: 'general' },
  { name: 'looking_at_viewer', category: 'general' },
  { name: 'upper_body', category: 'general' },
  { name: 'simple_background', category: 'general' },
  { name: 'sunlight', category: 'general' },
  { name: 'anime_coloring', category: 'general' },
  { name: 'watermark', category: 'general' },
  { name: 'unclassified_etc_tag', category: 'general' },
  { name: 'totally_unknown_xyz', category: 'general' },
  { name: 'highres', category: 'meta' },
  { name: 'general', category: 'rating' },
];

describe('TagOrganizer 시맨틱 프리셋 · 정렬 · 설정 마이그레이션', () => {
  it('기본값은 캐릭터 디자인 프리셋 + NAI 문법 + 마지막 쉼표 ON + 카테고리 줄바꿈 ON이다', () => {
    expect(DEFAULT_SETTINGS.settingsVersion).toBe(SETTINGS_VERSION);
    expect(DEFAULT_SETTINGS.extractionPreset).toBe('character-design');
    expect(DEFAULT_SETTINGS.includeDesignProps).toBe(false);
    expect(DEFAULT_SETTINGS.escapeParens).toBe(false);
    expect(DEFAULT_SETTINGS.separator).toBe('comma');
    expect(DEFAULT_SETTINGS.trailingComma).toBe(true);
    expect(DEFAULT_SETTINGS.lineBreakByCategory).toBe(true);
    expect(DEFAULT_SETTINGS.replaceUnderscores).toBe(true);
  });

  it('v1 -> v2 마이그레이션은 기존 사용자 설정을 보존하면서 프리셋과 NAI 문법만 1회 전환한다', () => {
    const legacyV1: Partial<FormatSettings> = {
      separator: 'space',
      replaceUnderscores: false,
      escapeParens: true,
      blacklist: ['watermark', 'signature'],
      previewHeight: 260,
      generalThreshold: 0.42,
      showPageQuickCopy: false,
    };

    expect(needsSettingsMigration(legacyV1)).toBe(true);
    const migrated = mergeSettings(legacyV1);
    expect(migrated.settingsVersion).toBe(SETTINGS_VERSION);
    expect(migrated.extractionPreset).toBe('character-design');
    expect(migrated.includeDesignProps).toBe(false);
    expect(migrated.escapeParens).toBe(false);
    // 기존 사용자 설정 보존
    expect(migrated.separator).toBe('space');
    expect(migrated.replaceUnderscores).toBe(false);
    expect(migrated.blacklist).toEqual(['watermark', 'signature']);
    expect(migrated.previewHeight).toBe(260);
    expect(migrated.generalThreshold).toBe(0.42);
    expect(migrated.showPageQuickCopy).toBe(false);

    // v2 이후 사용자가 직접 선택한 문법·프리셋·줄바꿈·마지막 쉼표 설정은 유지된다
    const userV2: Partial<FormatSettings> = {
      settingsVersion: SETTINGS_VERSION,
      extractionPreset: 'full-scene',
      includeDesignProps: true,
      escapeParens: true,
      trailingComma: false,
      lineBreakByCategory: false,
    };
    expect(needsSettingsMigration(userV2)).toBe(false);
    const kept = mergeSettings(userV2);
    expect(kept.extractionPreset).toBe('full-scene');
    expect(kept.includeDesignProps).toBe(true);
    expect(kept.escapeParens).toBe(true);
    expect(kept.trailingComma).toBe(false);
    expect(kept.lineBreakByCategory).toBe(false);

    // 기존 v2 저장값에 새 필드가 없으면 기본값(true)으로 채워진다
    const olderV2: Partial<FormatSettings> = {
      settingsVersion: SETTINGS_VERSION,
      extractionPreset: 'character-design',
    };
    const upgraded = mergeSettings(olderV2);
    expect(upgraded.trailingComma).toBe(true);
    expect(upgraded.lineBreakByCategory).toBe(true);
  });

  it('캐릭터 디자인 프리셋은 외형·의상·종족(+guess 추정)만 의미 순서로 추출하고, + 소품·무기 토글을 반영한다', () => {
    const pack = createMiniTestPack();
    const classifications = classifyTagsWithPack(SAMPLE_TAGS, pack);

    // guess로 추정된 신조어 의상 태그 확인
    expect(classifications['general:neon_cyber_dress']?.primary).toBe('clothes/onepiece');
    expect(classifications['general:neon_cyber_dress']?.guessed).toBe(true);
    // DB에 없는 신작 캐릭터도 Booru 1차 카테고리로 보호
    expect(classifications['character:brand_new_char_2026']?.primary).toBe('subject/character');

    const baseDesign = buildCopyText(SAMPLE_TAGS, structuredClone(DEFAULT_SETTINGS), new Set(), {
      classifications,
    });
    // TagOrganizer 기본 레이아웃 세부 섹션별 줄바꿈 + 마지막 쉼표 기본 적용
    // (종족 -> 의상 -> 신체 -> 눈 -> 머리카락·머리장식)
    expect(baseDesign).toBe(
      [
        'cat girl,',
        'neon cyber dress, school uniform, thighhighs,',
        'halo,',
        'blue eyes,',
        'long hair, hair ribbon,',
      ].join('\n'),
    );

    // 세부 섹션별 그룹핑과 색상 메타 검증 (의상/신체/눈/머리카락이 서로 다른 RGB 틴트를 가짐)
    const groups = buildCopyGroups(SAMPLE_TAGS, structuredClone(DEFAULT_SETTINGS), new Set(), {
      classifications,
    });
    expect(groups.map((g) => g.id)).toEqual(['character', 'clothes', 'body', 'eyes', 'hair']);
    expect(new Set(groups.map((g) => g.rgb)).size).toBe(5);

    // 줄바꿈 OFF 시에도 TagOrganizer 레이아웃 순서를 유지하며 한 줄 + 마지막 쉼표로 출력
    const singleLineDesign = buildCopyText(
      SAMPLE_TAGS,
      { ...structuredClone(DEFAULT_SETTINGS), lineBreakByCategory: false },
      new Set(),
      { classifications },
    );
    expect(singleLineDesign).toBe(
      'cat girl, neon cyber dress, school uniform, thighhighs, halo, blue eyes, long hair, hair ribbon,',
    );

    // + 소품·무기 토글 ON 시 object/weapon, object/prop만 별도 사물 줄로 추가 (object/food=cake는 제외 유지)
    const withProps = buildCopyText(
      SAMPLE_TAGS,
      { ...structuredClone(DEFAULT_SETTINGS), includeDesignProps: true },
      new Set(),
      { classifications },
    );
    expect(withProps).toBe(
      [
        'cat girl,',
        'neon cyber dress, school uniform, thighhighs,',
        'halo,',
        'blue eyes,',
        'long hair, hair ribbon,',
        'sword, bag,',
      ].join('\n'),
    );

    // 예외 포함(includedNames)으로 제외된 smile만 추가 가능
    const withOverride = filterTagsForCopy(
      SAMPLE_TAGS,
      structuredClone(DEFAULT_SETTINGS),
      new Set(),
      { classifications, includedNames: new Set(['smile']) },
    );
    expect(withOverride.map((t) => t.name)).toContain('smile');
  });

  it('씬 전체 프리셋은 메타·텍스트·그림체·캐릭터·작품만 제외하고 미분류·장면 태그는 유지한다', () => {
    const pack = createMiniTestPack();
    const classifications = classifyTagsWithPack(SAMPLE_TAGS, pack);
    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'full-scene',
    };

    const names = filterTagsForCopy(SAMPLE_TAGS, settings, new Set(), { classifications }).map(
      (t) => t.name,
    );

    expect(names).toContain('1girl');
    expect(names).toContain('standing');
    expect(names).toContain('upper_body');
    expect(names).toContain('simple_background');
    expect(names).toContain('sunlight');
    expect(names).toContain('unclassified_etc_tag');
    expect(names).toContain('totally_unknown_xyz');

    expect(names).not.toContain('mika_pikazo');
    expect(names).not.toContain('blue_archive');
    expect(names).not.toContain('alice_(blue_archive)');
    expect(names).not.toContain('brand_new_char_2026');
    expect(names).not.toContain('anime_coloring');
    expect(names).not.toContain('watermark');
    expect(names).not.toContain('highres');
    expect(names).not.toContain('general');
  });

  it('포즈 · 구도 프리셋은 인원·구도·행동·배경·이펙트만 유지한다', () => {
    const pack = createMiniTestPack();
    const classifications = classifyTagsWithPack(SAMPLE_TAGS, pack);
    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'pose-composition',
    };

    const names = filterTagsForCopy(SAMPLE_TAGS, settings, new Set(), { classifications }).map(
      (t) => t.name,
    );
    expect(names).toEqual([
      '1girl',
      'solo',
      'upper_body',
      'looking_at_viewer',
      'standing',
      'smile',
      'sunlight',
      'simple_background',
    ]);
  });

  it('Booru 포스트 퀵 복사 버튼은 프리패치된 분류로 캐릭터 디자인 프리셋을 동기 복사하고 토스트에 프리셋명을 표시한다', async () => {
    const pack = createMiniTestPack();
    const doc = new DOMParser().parseFromString(
      `<html><body>
        <section id="tag-list">
          <ul class="artist-tag-list"><li data-tag-name="mika_pikazo"><a class="search-tag">mika pikazo</a></li></ul>
          <ul class="character-tag-list"><li data-tag-name="alice_(blue_archive)"><a class="search-tag">alice (blue archive)</a></li></ul>
          <ul class="general-tag-list">
            <li data-tag-name="1girl"><a class="search-tag">1girl</a></li>
            <li data-tag-name="standing"><a class="search-tag">standing</a></li>
            <li data-tag-name="long_hair"><a class="search-tag">long hair</a></li>
            <li data-tag-name="school_uniform"><a class="search-tag">school uniform</a></li>
            <li data-tag-name="sword"><a class="search-tag">sword</a></li>
          </ul>
        </section>
        <section class="image-container"><img id="image" src="/a.jpg" /></section>
      </body></html>`,
      'text/html',
    );

    const copied: string[] = [];
    const toasts: string[] = [];
    const classifyMock = vi.fn(async (tags: readonly TagItem[]) =>
      classifyTagsWithPack(tags, pack),
    );

    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://danbooru.donmai.us/posts/999',
      syncBatch: true,
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      classifyTagsFn: classifyMock,
      copyTextFn: async (text) => {
        copied.push(text);
      },
      showToast: (msg) => toasts.push(msg),
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(classifyMock).toHaveBeenCalledTimes(1);

    const btn = doc.querySelector<HTMLButtonElement>('.bte-post-btn')!;
    expect(btn.title).toContain('캐릭터 디자인');
    // 프리패치 완료 상태에서는 await 없이 클릭 반환 직후(동기 틱) 즉시 copyTextFn이 호출되어야 한다
    btn.click();
    expect(copied).toEqual(['school uniform,\nlong hair,']);
    await new Promise((r) => setTimeout(r, 0));
    expect(toasts[0]).toContain('2개 태그 복사됨 · 캐릭터 디자인 (#999)');

    // DOM에 새 디자인 태그(blue_eyes)가 동적으로 추가된 직후 클릭해도 재분류 후 정상 포함된다
    const newLi = doc.createElement('li');
    newLi.setAttribute('data-tag-name', 'blue_eyes');
    const newA = doc.createElement('a');
    newA.className = 'search-tag';
    newA.textContent = 'blue eyes';
    newLi.appendChild(newA);
    doc.querySelector('.general-tag-list')!.appendChild(newLi);

    btn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(classifyMock).toHaveBeenCalledTimes(2);
    expect(copied[1]).toBe('school uniform,\nblue eyes,\nlong hair,');
    ctrl!.destroy();
  });

  it('constructor/toString 프로토타입 키 태그와 동일 이름의 다중 카테고리 충돌을 안전하게 처리한다', () => {
    const pack = createMiniTestPack();
    const edgeTags: TagItem[] = [
      { name: 'constructor', category: 'general' },
      { name: 'toString', category: 'general' },
      { name: 'long_hair', category: 'character' },
      { name: 'long_hair', category: 'general' },
      { name: 'school_uniform', category: 'general' },
    ];
    const classifications = classifyTagsWithPack(edgeTags, pack);
    expect(classifications['character:long_hair']?.primary).toBe('subject/character');
    expect(classifications['general:long_hair']?.primary).toBe('body/hair');

    // 프로토타입 키가 들어와도 예외 없이 필터링
    const out = buildCopyText(edgeTags, structuredClone(DEFAULT_SETTINGS), new Set(), {
      classifications,
      packAvailable: true,
    });
    expect(out).toBe('school uniform,\nlong hair,');

    // packAvailable=true에서 분류 맵에 없는 신규 general 태그는 캐릭터 디자인에서 누출되지 않는다
    const partial = filterTagsForCopy(
      [
        { name: 'long_hair', category: 'general' },
        { name: 'unfetched_standing_tag', category: 'general' },
      ],
      structuredClone(DEFAULT_SETTINGS),
      new Set(),
      { classifications, packAvailable: true },
    );
    expect(partial.map((t) => t.name)).toEqual(['long_hair']);
  });

  it('검색 썸네일 퀵 복사 버튼도 시맨틱 프리셋(캐릭터 디자인)과 분류 캐시를 적용한다', async () => {
    const pack = createMiniTestPack();
    const doc = new DOMParser().parseFromString(
      `<html><body>
        <div class="posts-container">
          <article class="post-preview" data-id="701" data-tags="1girl long_hair school_uniform" data-rating="g">
            <a class="post-preview-link" href="/posts/701"><img src="/t/701.jpg" /></a>
          </article>
        </div>
      </body></html>`,
      'text/html',
    );
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 701,
          tag_string_artist: 'mika_pikazo',
          tag_string_general: '1girl standing long_hair school_uniform',
          rating: 'g',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const classifyMock = vi.fn(async (tags: readonly TagItem[]) =>
      classifyTagsWithPack(tags, pack),
    );
    const copied: string[] = [];

    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://danbooru.donmai.us/posts',
      syncBatch: true,
      fetchFn: fetchMock as unknown as typeof fetch,
      classifyTagsFn: classifyMock,
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      copyTextFn: async (text) => {
        copied.push(text);
      },
    });
    await new Promise((r) => setTimeout(r, 0));

    const btn = doc.querySelector<HTMLButtonElement>('.bte-card-btn')!;
    btn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(copied[0]).toBe('school uniform,\nlong hair,');
    expect(classifyMock).toHaveBeenCalledTimes(1);

    // 재클릭 시 태그·분류 모두 캐시 적중으로 동기 틱 복사 + 추가 분류 요청 0회
    btn.click();
    expect(copied[1]).toBe('school uniform,\nlong hair,');
    expect(classifyMock).toHaveBeenCalledTimes(1);
    ctrl!.destroy();
  });

  const realPackPath = resolve(process.cwd(), 'public/data/tagpack.json.gz');
  it.skipIf(!existsSync(realPackPath))(
    '실제 동기화된 public/data/tagpack.json.gz로 실데이터 분류와 프리셋 추출을 검증한다',
    () => {
      const json = JSON.parse(gunzipSync(readFileSync(realPackPath)).toString('utf8'));
      const realPack = createTagPackFromData(json);
      const classifications = classifyTagsWithPack(SAMPLE_TAGS, realPack);

      const text = buildCopyText(SAMPLE_TAGS, structuredClone(DEFAULT_SETTINGS), new Set(), {
        classifications,
        packAvailable: true,
      });
      expect(text).toContain('cat girl');
      expect(text).toContain('long hair');
      expect(text).toContain('blue eyes');
      expect(text).toContain('hair ribbon');
      expect(text).toContain('school uniform');
      expect(text).toContain('thighhighs');
      expect(text).not.toContain('1girl');
      expect(text).not.toContain('solo');
      expect(text).not.toContain('standing');
      expect(text).not.toContain('upper body');
      expect(text).not.toContain('smile');
      expect(text).not.toContain('mika pikazo');
      expect(text).not.toContain('alice');
      expect(text).not.toContain('highres');
    },
  );
});
