import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import {
  buildCombinedCopyText,
  buildCopyGroups,
  buildCopyText,
  buildVlmOnlyCopyText,
  buildVlmOutputSegments,
  compareBooruAndAiTags,
  formatSingleTag,
  formatVlmWeightValue,
  normalizeVlmWeight,
  parseBlacklistInput,
  resolveEffectiveVlmWeight,
  selectDisplayTags,
  type WeightedVlmEntry,
} from '../src/shared/tag-format';
import type { FormatSettings, TagItem } from '../src/shared/types';

describe('태그 포맷팅·필터링·비교 로직', () => {
  it('밑줄→공백 변환 시 카오모지를 보호하고 괄호를 중복 없이 이스케이프한다', () => {
    expect(
      formatSingleTag('alice_(blue_archive)', {
        replaceUnderscores: true,
        escapeParens: true,
      }),
    ).toBe('alice \\(blue archive\\)');

    expect(
      formatSingleTag('^_^', {
        replaceUnderscores: true,
        escapeParens: true,
      }),
    ).toBe('^_^');

    expect(
      formatSingleTag('o_o', {
        replaceUnderscores: true,
        escapeParens: false,
      }),
    ).toBe('o_o');

    // 이미 이스케이프된 괄호는 중복 처리하지 않음
    expect(
      formatSingleTag('tag_\\(escaped\\)', {
        replaceUnderscores: true,
        escapeParens: true,
      }),
    ).toBe('tag \\(escaped\\)');
  });

  it('AI 태그의 General/Character 임계값과 Rating 최고 확률 1개 선택을 적용한다', () => {
    const aiTags: TagItem[] = [
      { name: 'general', category: 'rating', confidence: 0.92, source: 'ai' },
      { name: 'sensitive', category: 'rating', confidence: 0.08, source: 'ai' },
      { name: 'hatsune_miku', category: 'character', confidence: 0.9, source: 'ai' },
      { name: 'weak_char', category: 'character', confidence: 0.6, source: 'ai' },
      { name: '1girl', category: 'general', confidence: 0.98, source: 'ai' },
      { name: 'weak_gen', category: 'general', confidence: 0.2, source: 'ai' },
    ];

    const selected = selectDisplayTags(aiTags, {
      generalThreshold: 0.35,
      characterThreshold: 0.85,
    });
    expect(selected.map((t) => t.name)).toEqual(['hatsune_miku', '1girl', 'general']);
  });

  it('전체 원본 프리셋에서 카테고리 필터·블랙리스트·개별 해제를 반영해 복사 텍스트를 생성한다', () => {
    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'raw-all',
      escapeParens: true,
      blacklist: ['watermark', 'long hair'],
      enabledCategories: {
        artist: true,
        copyright: false,
        character: true,
        general: true,
        meta: false,
        rating: false,
      },
    };

    const tags: TagItem[] = [
      { name: 'artist_a', category: 'artist' },
      { name: 'some_series', category: 'copyright' },
      { name: 'alice_(blue_archive)', category: 'character' },
      { name: '1girl', category: 'general' },
      { name: 'long_hair', category: 'general' },
      { name: 'watermark', category: 'general' },
      { name: 'smile', category: 'general' },
      { name: 'highres', category: 'meta' },
    ];

    const disabled = new Set(['smile']);
    // 기본값: 카테고리별 줄바꿈 ON + 마지막 쉼표 ON
    expect(buildCopyText(tags, settings, disabled)).toBe(
      'artist a,\nalice \\(blue archive\\),\n1girl,',
    );

    // 줄바꿈 OFF + 마지막 쉼표 ON
    expect(
      buildCopyText(tags, { ...settings, lineBreakByCategory: false }, disabled),
    ).toBe('artist a, alice \\(blue archive\\), 1girl,');

    // 줄바꿈 ON + 마지막 쉼표 OFF (중간 줄 끝 쉼표는 유지하고 마지막 줄 끝만 제거)
    expect(
      buildCopyText(tags, { ...settings, trailingComma: false }, disabled),
    ).toBe('artist a,\nalice \\(blue archive\\),\n1girl');

    // 줄바꿈 OFF + 마지막 쉼표 OFF
    expect(
      buildCopyText(
        tags,
        { ...settings, lineBreakByCategory: false, trailingComma: false },
        disabled,
      ),
    ).toBe('artist a, alice \\(blue archive\\), 1girl');

    // 공백 구분자에서는 trailingComma가 켜져 있어도 쉼표를 붙이지 않는다
    expect(
      buildCopyText(tags, { ...settings, separator: 'space', trailingComma: true }, disabled),
    ).toBe('artist a\nalice \\(blue archive\\)\n1girl');
  });

  it('Booru 원본과 AI 태그 비교(일치/원본전용/AI전용/합집합)를 정확히 산출한다', () => {
    const booru: TagItem[] = [
      { name: '1girl', category: 'general', source: 'booru' },
      { name: 'solo', category: 'general', source: 'booru' },
    ];
    const ai: TagItem[] = [
      { name: '1girl', category: 'general', confidence: 0.99, source: 'ai' },
      { name: 'smile', category: 'general', confidence: 0.72, source: 'ai' },
    ];

    const cmp = compareBooruAndAiTags(booru, ai);
    expect(cmp.both.map((t) => t.name)).toEqual(['1girl']);
    expect(cmp.both[0].confidence).toBe(0.99);
    expect(cmp.booruOnly.map((t) => t.name)).toEqual(['solo']);
    expect(cmp.aiOnly.map((t) => t.name)).toEqual(['smile']);
    expect(cmp.union.map((t) => t.name)).toEqual(['1girl', 'smile', 'solo']);
  });

  it('블랙리스트 입력 문자열을 정규화·중복 제거해 파싱한다', () => {
    expect(parseBlacklistInput('watermark, Low Res\nsignature, watermark')).toEqual([
      'watermark',
      'low_res',
      'signature',
    ]);
  });

  it('기존 태그 그룹과 VLM 자연어 보강을 NAI V5 하이브리드 포맷으로 정확히 결합한다', () => {
    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'raw-all',
      escapeParens: false,
      lineBreakByCategory: true,
      trailingComma: true,
    };
    const tags: TagItem[] = [
      { name: 'alice_(blue_archive)', category: 'character' },
      { name: '1girl', category: 'general' },
    ];
    const groups = buildCopyGroups(tags, settings, new Set());
    const details = [
      'sheer lace sleeves (delicate trim)',
      'warm afternoon rim light across her cheek.',
    ];

    // VLM 비어있으면 기존 출력과 완전 동일
    expect(buildCombinedCopyText(groups, [], settings, 'phrases')).toBe(
      'alice (blue archive),\n1girl,',
    );

    // 줄바꿈 ON + 구문형 + 마지막 쉼표 ON
    expect(buildCombinedCopyText(groups, details, settings, 'phrases')).toBe(
      'alice (blue archive),\n1girl,\nsheer lace sleeves (delicate trim), warm afternoon rim light across her cheek,',
    );

    // 줄바꿈 OFF + 로컬 괄호 이스케이프 ON + 문장형
    expect(
      buildCombinedCopyText(
        groups,
        details,
        { ...settings, lineBreakByCategory: false, escapeParens: true },
        'sentences',
      ),
    ).toBe(
      'alice (blue archive), 1girl, sheer lace sleeves \\(delicate trim\\). warm afternoon rim light across her cheek.',
    );

    // 태그 0개 단독 VLM 보강
    expect(buildVlmOnlyCopyText(details, settings, 'phrases')).toBe(
      'sheer lace sleeves (delicate trim), warm afternoon rim light across her cheek,',
    );
    expect(buildCombinedCopyText([], details, settings, 'sentences')).toBe(
      'sheer lace sleeves (delicate trim). warm afternoon rim light across her cheek.',
    );
  });

  it('V5 보강 전체 가중치(기본 1.0 · 0.1 단위)를 NAI 및 로컬 문법으로 정확히 래핑하고 경계값을 정규화한다', () => {
    expect(normalizeVlmWeight(undefined)).toBe(1.0);
    expect(normalizeVlmWeight(Number.NaN)).toBe(1.0);
    expect(normalizeVlmWeight(0.0)).toBe(0.1);
    expect(normalizeVlmWeight(-0.5)).toBe(0.1);
    expect(normalizeVlmWeight(3.5)).toBe(2.0);
    expect(normalizeVlmWeight(0.7 + 0.1)).toBe(0.8);
    expect(formatVlmWeightValue(0.7)).toBe('0.7');
    expect(formatVlmWeightValue(2)).toBe('2.0');

    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'raw-all',
      escapeParens: false,
      lineBreakByCategory: true,
      trailingComma: true,
    };
    const tags: TagItem[] = [
      { name: 'android', category: 'general' },
      { name: 'cyborg', category: 'general' },
    ];
    const groups = buildCopyGroups(tags, settings, new Set());
    const details = [
      'paired swept-back black blade-shaped horns',
      'forked cyan blade tip',
    ];

    // 기본값 1.0에서는 가중치 구문을 붙이지 않는다
    expect(buildCombinedCopyText(groups, details, settings, 'phrases', 1.0)).toBe(
      'android, cyborg,\npaired swept-back black blade-shaped horns, forked cyan blade tip,',
    );

    // NAI 모드 + 가중치 0.7: 0.7::... ::, 형태
    expect(buildCombinedCopyText(groups, details, settings, 'phrases', 0.7)).toBe(
      'android, cyborg,\n0.7::paired swept-back black blade-shaped horns, forked cyan blade tip ::,',
    );

    // 마지막 쉼표 OFF + 가중치 1.3
    expect(
      buildVlmOnlyCopyText(details, { ...settings, trailingComma: false }, 'phrases', 1.3),
    ).toBe('1.3::paired swept-back black blade-shaped horns, forked cyan blade tip ::');

    // 문장형 + NAI 가중치 0.8
    expect(buildVlmOnlyCopyText(details, settings, 'sentences', 0.8)).toBe(
      '0.8::paired swept-back black blade-shaped horns. forked cyan blade tip. ::',
    );

    // 로컬(괄호 이스케이프 ON) 모드 + 가중치 0.7: 내부 괄호는 이스케이프 유지, 외곽은 (...:0.7),
    expect(
      buildVlmOnlyCopyText(
        ['sheer sleeves (lace trim)', 'soft rim light'],
        { ...settings, escapeParens: true },
        'phrases',
        0.7,
      ),
    ).toBe('(sheer sleeves \\(lace trim\\), soft rim light:0.7),');

    // VLM 항목이 비어있으면 가중치가 1.0이 아니어도 빈 래퍼를 출력하지 않는다
    expect(buildCombinedCopyText(groups, [], settings, 'phrases', 0.7)).toBe('android, cyborg,');
    expect(buildVlmOnlyCopyText([], settings, 'phrases', 0.7)).toBe('');
  });

  it('V5 개별 문장 가중치(상속+오버라이드·연속 동일 가중치 병합·1.0 기호 생략)와 3종 줄바꿈 정책을 정확히 직렬화한다', () => {
    expect(resolveEffectiveVlmWeight(null, 0.6)).toEqual({ weight: 0.6, isOverride: false });
    expect(resolveEffectiveVlmWeight(0.6, 0.6)).toEqual({ weight: 0.6, isOverride: false });
    expect(resolveEffectiveVlmWeight(1.2, 0.6)).toEqual({ weight: 1.2, isOverride: true });

    const settings: FormatSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      extractionPreset: 'raw-all',
      escapeParens: false,
      lineBreakByCategory: true,
      trailingComma: true,
    };

    const entries: WeightedVlmEntry[] = [
      { text: 'First detail', weight: 1.2 },
      { text: 'Second detail', weight: null },
      { text: 'Third detail', weight: undefined },
      { text: 'Fourth detail', weight: 1.0 },
    ];

    // 1) weight 모드 (기본값): 인접한 동일 유효 가중치(0.6) 문장 2개는 자동 병합, 1.0은 기호 생략, 가중치 변경 지점마다 줄바꿈
    const weightSegs = buildVlmOutputSegments(entries, settings, 'sentences', 0.6, 'weight');
    expect(weightSegs).toHaveLength(3);
    expect(weightSegs[0]).toMatchObject({ weight: 1.2, isOverride: true, count: 1 });
    expect(weightSegs[1]).toMatchObject({ weight: 0.6, isOverride: false, count: 2 });
    expect(weightSegs[2]).toMatchObject({ weight: 1.0, isOverride: true, count: 1 });

    expect(buildVlmOnlyCopyText(entries, settings, 'sentences', 0.6, 'weight')).toBe(
      '1.2::First detail. ::\n0.6::Second detail. Third detail. ::\nFourth detail.',
    );

    // 2) sentence 모드: 모든 문장이 개별 줄로 분리됨
    expect(buildVlmOnlyCopyText(entries, settings, 'sentences', 0.6, 'sentence')).toBe(
      '1.2::First detail. ::\n0.6::Second detail. ::\n0.6::Third detail. ::\nFourth detail.',
    );

    // 3) block 모드: 인접 동일 가중치는 병합하되 한 줄로 연결
    expect(buildVlmOnlyCopyText(entries, settings, 'sentences', 0.6, 'block')).toBe(
      '1.2::First detail. :: 0.6::Second detail. Third detail. :: Fourth detail.',
    );

    // 4) 구문형(phrases) + 로컬(escapeParens: true) + weight 모드: 쉼표 구분 및 로컬 () 문법 변환
    expect(
      buildVlmOnlyCopyText(
        [
          { text: 'sheer sleeves (lace)', weight: 1.2 },
          { text: 'soft rim light' },
        ],
        { ...settings, escapeParens: true },
        'phrases',
        0.6,
        'weight',
      ),
    ).toBe('(sheer sleeves \\(lace\\):1.2),\n(soft rim light:0.6),');

    // 5) 카테고리 줄바꿈이 OFF이면 V5 문장도 줄바꿈 없이 한 줄로 출력된다
    const groups = buildCopyGroups(
      [{ name: '1girl', category: 'general' }],
      settings,
      new Set(),
    );
    expect(
      buildCombinedCopyText(
        groups,
        entries,
        { ...settings, lineBreakByCategory: false },
        'sentences',
        0.6,
        'sentence',
      ),
    ).toBe(
      '1girl, 1.2::First detail. :: 0.6::Second detail. Third detail. :: Fourth detail.',
    );
  });
});
