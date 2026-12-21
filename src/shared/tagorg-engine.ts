// TagOrganizer-Public JS 코어(src/vendor/tagorg-core.js) + tagpack.json.gz 로더 및 분류 어댑터
// Service Worker와 Side Panel/테스트에서만 import하며, Content Script에는 번들하지 않는다.
import { normalizeKey, organize, TagPack } from '../vendor/tagorg-core.js';
import { fallbackClassifyTag, toSemanticMain } from './presets';
import { normalizeTagName } from './tag-format';
import type { TagClassificationMap, TagItem, TagSemanticInfo } from './types';

let packPromise: Promise<TagPack | null> | null = null;
let loadedPackCache: TagPack | null = null;

/** 브라우저 확장 패키지 내 data/tagpack.json.gz를 1회 지연 로드·캐시한다. */
export async function loadBundledTagPack(): Promise<TagPack | null> {
  if (loadedPackCache) return loadedPackCache;
  if (packPromise) return packPromise;

  packPromise = (async (): Promise<TagPack | null> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) {
      return null;
    }
    try {
      const url = chrome.runtime.getURL('data/tagpack.json.gz');
      const res = await fetch(url);
      if (!res.ok || !res.body) return null;

      let jsonText: string;
      if (typeof DecompressionStream !== 'undefined') {
        const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
        jsonText = await new Response(stream).text();
      } else {
        return null;
      }

      const data = JSON.parse(jsonText) as unknown;
      const pack = new TagPack(data);
      loadedPackCache = pack;
      return pack;
    } catch {
      return null;
    }
  })().finally(() => {
    if (!loadedPackCache) {
      packPromise = null;
    }
  });

  return packPromise;
}

export function createTagPackFromData(data: unknown): TagPack {
  return new TagPack(data);
}

export function isTagPackLoaded(): boolean {
  return loadedPackCache !== null;
}

/**
 * 단일 태그를 TagPack + Booru 1차 카테고리 힌트 + guess 규칙으로 분류한다.
 */
export function classifySingleTagWithPack(
  tag: Pick<TagItem, 'name' | 'category'>,
  pack: TagPack,
): TagSemanticInfo {
  // Booru/WD14가 확정적으로 알고 있는 1차 카테고리는 최신 신작 캐릭터·작가까지 100% 보호한다.
  if (tag.category === 'artist') {
    return { primary: 'style/artist', main: 'style' };
  }
  if (tag.category === 'copyright') {
    return { primary: 'series', main: 'series' };
  }
  if (tag.category === 'character') {
    return { primary: 'subject/character', main: 'subject' };
  }
  if (tag.category === 'rating') {
    return { primary: 'meta/rating_tag', main: 'meta' };
  }

  const key = normalizeKey(tag.name, pack.kaomoji);
  if (!key) {
    return fallbackClassifyTag(tag.category);
  }

  const [info] = pack.resolve(key);
  if (info) {
    if (info.primary && info.primary !== 'etc') {
      return {
        primary: info.primary,
        main: toSemanticMain(info.primary),
      };
    }
    if (tag.category === 'meta') {
      return { primary: 'meta/technical', main: 'meta' };
    }
    return { primary: 'etc', main: 'etc' };
  }

  if (tag.category === 'meta') {
    return { primary: 'meta/technical', main: 'meta' };
  }

  // DB에 없는 general 태그만 TagOrganizer guess(패턴·끝말·종족 추정) 실행
  if (!key.includes(',') && !key.includes('\n')) {
    try {
      const res = organize(key, pack, {
        guess: true,
        dedupe: false,
        rules: 'off',
        input_dialect: 'nai',
        output_dialect: 'nai',
        sentences: false,
      });
      if (res.tokens.length === 1) {
        const tok = res.tokens[0];
        if (tok.primary && tok.primary !== 'unknown' && tok.primary !== 'etc') {
          return {
            primary: tok.primary,
            main: toSemanticMain(tok.primary),
            guessed: Boolean(tok.guess),
          };
        }
      }
    } catch {
      // 추정 오류 시 unknown 폴백
    }
  }

  return { primary: 'unknown', main: 'unknown' };
}

/**
 * 태그 배열을 일괄 분류해 normalizeTagName(name) -> TagSemanticInfo 맵을 반환한다.
 */
export function classifyTagsWithPack(
  tags: readonly Pick<TagItem, 'name' | 'category'>[],
  pack: TagPack,
): TagClassificationMap {
  const result: TagClassificationMap = {};
  for (const tag of tags) {
    const norm = normalizeTagName(tag.name);
    if (!norm || norm in result) continue;
    result[norm] = classifySingleTagWithPack(tag, pack);
  }
  return result;
}
