import { describe, expect, it, vi } from 'vitest';
import {
  extractFallbackTagsFromThumb,
  findBooruPostActionAnchor,
  findBooruThumbCards,
  parseDanbooruPostJson,
} from '../src/booru/parsers';
import { initBooruQuickCopy } from '../src/booru/quick-copy';
import {
  DEFAULT_SETTINGS,
  PREVIEW_HEIGHT_DEFAULT,
  PREVIEW_HEIGHT_MAX,
  PREVIEW_HEIGHT_MIN,
} from '../src/shared/constants';
import { clampPreviewHeight, mergeSettings } from '../src/shared/storage';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('사이드 패널 높이 설정 및 Booru 퀵 복사 파서/주입기', () => {
  it('previewHeight 클램핑과 기존 설정 병합이 안전하게 동작한다', () => {
    expect(clampPreviewHeight(20)).toBe(PREVIEW_HEIGHT_MIN);
    expect(clampPreviewHeight(999)).toBe(PREVIEW_HEIGHT_MAX);
    expect(clampPreviewHeight(Number.NaN)).toBe(PREVIEW_HEIGHT_DEFAULT);
    expect(clampPreviewHeight(180.6)).toBe(181);

    const merged = mergeSettings({ separator: 'space', previewHeight: 240 });
    expect(merged.separator).toBe('space');
    expect(merged.previewHeight).toBe(240);
    expect(merged.showPageQuickCopy).toBe(true);
    expect(merged.enabledCategories.general).toBe(true);
  });

  it('Danbooru JSON 응답을 카테고리별 태그와 레이팅으로 파싱한다', () => {
    const res = parseDanbooruPostJson(
      {
        id: 12812305,
        tag_string_artist: 'wakatsuma_bbps4',
        tag_string_copyright: 'project_moon lobotomy_corporation',
        tag_string_character: 'tono_hanna',
        tag_string_general: '1girl black_shirt e.g.o_(project_moon)',
        tag_string_meta: 'highres absurdres',
        rating: 'g',
        file_url: 'https://cdn.donmai.us/original/a.jpg',
        large_file_url: 'https://cdn.donmai.us/sample/a.jpg',
      },
      'https://danbooru.donmai.us/posts/12812305',
    );

    expect(res).not.toBeNull();
    expect(res!.postId).toBe('12812305');
    expect(res!.rating).toBe('general');
    expect(res!.tags.map((t) => `${t.category}:${t.name}`)).toEqual([
      'artist:wakatsuma_bbps4',
      'copyright:lobotomy_corporation',
      'copyright:project_moon',
      'character:tono_hanna',
      'general:1girl',
      'general:black_shirt',
      'general:e.g.o_(project_moon)',
      'meta:absurdres',
      'meta:highres',
      'rating:general',
    ]);
  });

  it('각 Booru 계열 썸네일 카드와 폴백 태그를 정확히 탐색한다', () => {
    const danDoc = makeDoc(`
      <div class="posts-container">
        <article class="post-preview" data-id="101" data-tags="1girl blonde_hair" data-rating="g">
          <div class="post-preview-container">
            <a class="post-preview-link" href="/posts/101"><img src="/thumb/101.jpg" /></a>
          </div>
        </article>
      </div>
    `);
    const danCards = findBooruThumbCards(danDoc, 'danbooru', 'https://danbooru.donmai.us/posts');
    expect(danCards).toHaveLength(1);
    expect(danCards[0].postUrl).toBe('https://danbooru.donmai.us/posts/101');
    expect(extractFallbackTagsFromThumb(danCards[0].card, 'danbooru').map((t) => t.name)).toEqual([
      '1girl',
      'blonde_hair',
      'general',
    ]);

    const gelDoc = makeDoc(`
      <article class="thumbnail-preview">
        <a id="p202" href="index.php?page=post&s=view&id=202">
          <img title="1girl twintails score:15 rating:sensitive" />
        </a>
      </article>
    `);
    const gelCards = findBooruThumbCards(
      gelDoc,
      'gelbooru',
      'https://gelbooru.com/index.php?page=post&s=list',
    );
    expect(gelCards).toHaveLength(1);
    expect(extractFallbackTagsFromThumb(gelCards[0].card, 'gelbooru').map((t) => t.name)).toEqual([
      '1girl',
      'twintails',
      'sensitive',
    ]);

    const moeDoc = makeDoc(`
      <ul id="post-list-posts">
        <li id="p303">
          <div class="inner">
            <a class="thumb" href="/post/show/303">
              <img title="Rating: Safe Score: 42 Tags: hakurei_reimu red_ribbon User: tester" />
            </a>
          </div>
        </li>
      </ul>
    `);
    const moeCards = findBooruThumbCards(moeDoc, 'yandere', 'https://yande.re/post');
    expect(moeCards).toHaveLength(1);
    expect(extractFallbackTagsFromThumb(moeCards[0].card, 'yandere').map((t) => t.name)).toEqual([
      'hakurei_reimu',
      'red_ribbon',
      'general',
    ]);
  });

  it('Danbooru 포스트 상세 화면에서 메인 이미지 바로 위 좌측(.image-container 앞)에 퀵 복사 버튼을 배치하고 설정대로 복사한다', async () => {
    const doc = makeDoc(`
      <html><body>
        <section id="tag-list">
          <ul class="artist-tag-list"><li data-tag-name="wakatsuma_bbps4"><a class="search-tag">wakatsuma bbps4</a></li></ul>
          <ul class="character-tag-list"><li data-tag-name="tono_hanna"><a class="search-tag">tono hanna</a></li></ul>
          <ul class="general-tag-list">
            <li data-tag-name="1girl"><a class="search-tag">1girl</a></li>
            <li data-tag-name="e.g.o_(project_moon)"><a class="search-tag">e.g.o (project moon)</a></li>
            <li data-tag-name="banned_tag"><a class="search-tag">banned tag</a></li>
          </ul>
          <ul class="meta-tag-list"><li data-tag-name="highres"><a class="search-tag">highres</a></li></ul>
        </section>
        <li id="post-info-rating">Rating: General</li>
        <section class="image-container"><img id="image" src="/data/sample.jpg" /></section>
        <div class="fav-buttons"><a id="add-to-favorites">♡</a></div>
      </body></html>
    `);

    const anchor = findBooruPostActionAnchor(doc, 'danbooru');
    expect(anchor?.mode).toBe('before');

    const copied: string[] = [];
    const toasts: string[] = [];
    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://danbooru.donmai.us/posts/12812305',
      syncBatch: true,
      loadSettingsFn: async () => ({
        ...structuredClone(DEFAULT_SETTINGS),
        extractionPreset: 'raw-all',
        escapeParens: true,
        blacklist: ['banned_tag'],
      }),
      copyTextFn: async (text) => {
        copied.push(text);
      },
      showToast: (msg) => toasts.push(msg),
    });

    expect(ctrl).not.toBeNull();
    await flushMicrotasks();

    // 중복 refresh 후에도 버튼은 정확히 1개만 유지되며 이미지 컨테이너 바로 앞에 위치
    ctrl!.refresh();
    const btns = doc.querySelectorAll('.bte-post-btn');
    expect(btns).toHaveLength(1);
    const imageContainer = doc.querySelector('section.image-container');
    expect(imageContainer?.previousElementSibling?.classList.contains('bte-post-bar')).toBe(true);
    expect(imageContainer?.previousElementSibling?.querySelector('.bte-post-btn')).not.toBeNull();

    (btns[0] as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(copied).toEqual([
      'wakatsuma bbps4,\ntono hanna,\n1girl, e.g.o \\(project moon\\),',
    ]);
    expect((btns[0] as HTMLButtonElement).dataset.state).toBe('done');
    expect(toasts[0]).toContain('4개 태그 복사됨 · 전체 원본');

    // 비활성화 시 DOM에서 깔끔히 제거됨
    ctrl!.setEnabled(false);
    expect(doc.querySelectorAll('.bte-post-btn')).toHaveLength(0);
    ctrl!.destroy();
  });

  it('검색 목록 썸네일 아래 퀵 복사 버튼은 JSON 조회·캐시·폴백을 모두 지원한다', async () => {
    const doc = makeDoc(`
      <html><body>
        <div class="posts-container">
          <article class="post-preview" data-id="501" data-tags="1girl fallback_tag" data-rating="g">
            <a class="post-preview-link" href="/posts/501"><img src="/t/501.jpg" /></a>
          </article>
          <article class="post-preview" data-id="502" data-tags="1girl offline_fallback" data-rating="g">
            <a class="post-preview-link" href="/posts/502"><img src="/t/502.jpg" /></a>
          </article>
        </div>
      </body></html>
    `);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/posts/501.json')) {
        return new Response(
          JSON.stringify({
            id: 501,
            tag_string_artist: 'mika_pikazo',
            tag_string_general: '1girl smile',
            tag_string_meta: 'highres',
            rating: 'g',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('rate limited', { status: 429 });
    });

    const copied: string[] = [];
    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://danbooru.donmai.us/posts?tags=1girl',
      syncBatch: true,
      fetchFn: fetchMock as unknown as typeof fetch,
      loadSettingsFn: async () => ({
        ...structuredClone(DEFAULT_SETTINGS),
        extractionPreset: 'raw-all',
      }),
      copyTextFn: async (text) => {
        copied.push(text);
      },
    });

    await flushMicrotasks();

    const cardBtns = doc.querySelectorAll<HTMLButtonElement>('.bte-card-btn');
    expect(cardBtns).toHaveLength(2);

    // 1) 첫 번째 카드 클릭 -> JSON API로 카테고리 구분 조회 (meta/rating 자동 제외)
    cardBtns[0].click();
    await flushMicrotasks();
    expect(copied[0]).toBe('mika pikazo,\n1girl, smile,');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2) 같은 카드 재클릭 -> 캐시 적중으로 추가 fetch 0회
    cardBtns[0].click();
    await flushMicrotasks();
    expect(copied[1]).toBe('mika pikazo,\n1girl, smile,');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3) 두 번째 카드 클릭 -> 네트워크 429 시 data-tags 폴백 복사 성공
    cardBtns[1].click();
    await flushMicrotasks();
    expect(copied[2]).toBe('1girl, offline fallback,');

    ctrl!.destroy();
  });

  it('Gelbooru 검색 목록 카드에 세로 정렬 CSS 규칙과 주입 속성이 적용된다', async () => {
    const doc = makeDoc(`
      <html><body>
        <div class="thumbnail-container">
          <article class="thumbnail-preview">
            <a id="p701" href="index.php?page=post&s=view&id=701">
              <img title="1girl blue_eyes score:10 rating:general" />
            </a>
          </article>
          <article class="thumbnail-preview">
            <a id="p702" href="index.php?page=post&s=view&id=702">
              <img title="1girl smile score:5 rating:general" />
            </a>
          </article>
        </div>
      </body></html>
    `);

    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=-rating%3ae',
      syncBatch: true,
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
    });

    await flushMicrotasks();

    const styleEl = doc.getElementById('__bte-quick-copy-style');
    expect(styleEl?.textContent).toContain('article.thumbnail-preview[data-bte-injected="1"]');
    expect(styleEl?.textContent).toContain('flex-direction: column !important');

    const cards = doc.querySelectorAll('article.thumbnail-preview');
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute('data-bte-injected')).toBe('1');
    expect(cards[0].querySelector('.bte-card-bar .bte-card-btn')).not.toBeNull();
    expect(cards[1].getAttribute('data-bte-injected')).toBe('1');

    ctrl!.destroy();
  });

  it('비-Booru 페이지에서는 퀵 복사 주입기가 동작하지 않는다', () => {
    const doc = makeDoc('<html><body><img src="/a.png" /></body></html>');
    const ctrl = initBooruQuickCopy({
      doc,
      url: 'https://example.com/gallery',
      syncBatch: true,
    });
    expect(ctrl).toBeNull();
  });
});
