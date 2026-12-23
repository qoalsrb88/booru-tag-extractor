import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearTagTranslateCaches,
  lookupOfflineTagKo,
  resolveCachedTagKo,
  translateMissingTagsOnline,
  translateVlmSentencesOnline,
} from '../src/shared/tag-translate';

describe('단부루 오프라인 한글 사전 · 복합 조합 · 온라인 폴백 번역', () => {
  beforeEach(() => {
    clearTagTranslateCaches();
  });

  it('고빈도 단부루 태그를 오프라인 사전으로 0ms 즉시 번역한다', () => {
    expect(lookupOfflineTagKo('bodysuit', 'general')).toBe('보디수트');
    expect(lookupOfflineTagKo('drill_hair', 'general')).toBe('드릴 머리');
    expect(lookupOfflineTagKo('twintails', 'general')).toBe('트윈테일');
    expect(lookupOfflineTagKo('heart_hair_ornament', 'general')).toBe('하트 머리장식');
    expect(lookupOfflineTagKo('mouth_mask', 'general')).toBe('입 마스크');
    expect(lookupOfflineTagKo('rabbit_ears', 'general')).toBe('토끼 귀');
    expect(lookupOfflineTagKo('highres', 'meta')).toBe('고해상도');
  });

  it('사전에 없는 복합 색상·재질·동작 태그를 수식어 분해 규칙으로 자동 조합한다', () => {
    expect(lookupOfflineTagKo('red_bodysuit', 'general')).toBe('빨간 보디수트');
    expect(lookupOfflineTagKo('black_jacket', 'general')).toBe('검은 재킷');
    expect(lookupOfflineTagKo('dark_blue_pleated_skirt', 'general')).toBe('남색 주름치마');
    expect(lookupOfflineTagKo('glowing_red_eyes', 'general')).toBe('빛나는 붉은 눈');
    expect(lookupOfflineTagKo('holding_silver_sword', 'general')).toBe('은색 검 들기');
  });

  it('작가·캐릭터·작품·등급 태그는 번역하지 않고 원문을 유지한다', () => {
    expect(lookupOfflineTagKo('mika_pikazo', 'artist')).toBeNull();
    expect(lookupOfflineTagKo('alice_(blue_archive)', 'character')).toBeNull();
    expect(lookupOfflineTagKo('blue_archive', 'copyright')).toBeNull();
    expect(lookupOfflineTagKo('general', 'rating')).toBeNull();
  });

  it('오프라인 사전에 없는 희귀 일반 태그만 선택적 온라인 번역 후 캐시한다', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const q = url.searchParams.get('q') ?? '';
      expect(q).toBe('unusual gadget');
      return new Response(JSON.stringify([[['특이한 장치', 'unusual gadget', null, null, 1]]]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const newly = await translateMissingTagsOnline(
      [
        { name: 'bodysuit', category: 'general' }, // 오프라인 히트 -> 요청 제외
        { name: 'mika_pikazo', category: 'artist' }, // 작가 -> 요청 제외
        { name: 'unusual_gadget', category: 'general' }, // 온라인 폴백 대상
      ],
      { fetchImpl: mockFetch },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(newly).toEqual({ unusual_gadget: '특이한 장치' });
    expect(resolveCachedTagKo('unusual_gadget', 'general')).toBe('특이한 장치');

    // 두 번째 호출에서는 캐시 히트로 fetch가 재실행되지 않는다
    const again = await translateMissingTagsOnline(
      [{ name: 'unusual_gadget', category: 'general' }],
      { fetchImpl: mockFetch },
    );
    expect(again).toEqual({});
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('V5 문장 온디맨드 번역은 배치로 처리되고 세션 캐시를 재사용한다', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify([
          [
            ['진홍색 스탠딩 칼라가 이어진다.\n', 'A glossy crimson collar.', null, null, 1],
            ['은색 지퍼가 내려간다.', 'A narrow silver zipper.', null, null, 1],
          ],
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const first = await translateVlmSentencesOnline(
      ['A glossy crimson collar.', 'A narrow silver zipper.'],
      { fetchImpl: mockFetch },
    );
    expect(first.get('A glossy crimson collar.')).toBe('진홍색 스탠딩 칼라가 이어진다.');
    expect(first.get('A narrow silver zipper.')).toBe('은색 지퍼가 내려간다.');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const second = await translateVlmSentencesOnline(['A glossy crimson collar.'], {
      fetchImpl: mockFetch,
    });
    expect(second.get('A glossy crimson collar.')).toBe('진홍색 스탠딩 칼라가 이어진다.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
