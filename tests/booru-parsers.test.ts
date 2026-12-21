import { describe, expect, it } from 'vitest';
import {
  detectBooruSite,
  isBooruPostUrl,
  parseBooruDocument,
} from '../src/booru/parsers';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('Booru URL 감지 및 6종 DOM 파서', () => {
  it('6종 Booru 호스트와 포스트 URL을 정확히 판별한다', () => {
    expect(detectBooruSite('https://danbooru.donmai.us/posts/12345')).toBe('danbooru');
    expect(isBooruPostUrl('https://danbooru.donmai.us/posts/12345')).toBe(true);
    expect(isBooruPostUrl('https://danbooru.donmai.us/posts?tags=1girl')).toBe(false);

    expect(detectBooruSite('https://gelbooru.com/index.php?page=post&s=view&id=999')).toBe(
      'gelbooru',
    );
    expect(isBooruPostUrl('https://gelbooru.com/index.php?page=post&s=view&id=999')).toBe(
      true,
    );

    expect(detectBooruSite('https://safebooru.org/index.php?page=post&s=view&id=77')).toBe(
      'safebooru',
    );
    expect(detectBooruSite('https://yande.re/post/show/555')).toBe('yandere');
    expect(isBooruPostUrl('https://yande.re/post/show/555')).toBe(true);
    expect(detectBooruSite('https://konachan.com/post/show/888')).toBe('konachan');
    expect(detectBooruSite('https://rule34.xxx/index.php?page=post&s=view&id=333')).toBe(
      'rule34',
    );
    expect(detectBooruSite('https://example.com/posts/1')).toBeNull();
  });

  it('Danbooru DOM에서 카테고리별 태그·레이팅·원본 이미지 URL을 추출한다', () => {
    const doc = makeDoc(`
      <html><body>
        <section id="tag-list">
          <ul class="artist-tag-list"><li data-tag-name="mika_pikazo"><a class="search-tag">mika pikazo</a></li></ul>
          <ul class="copyright-tag-list"><li data-tag-name="blue_archive"><a class="search-tag">blue archive</a></li></ul>
          <ul class="character-tag-list"><li data-tag-name="alice_(blue_archive)"><a class="search-tag">alice (blue archive)</a></li></ul>
          <ul class="general-tag-list">
            <li data-tag-name="1girl"><a class="search-tag">1girl</a></li>
            <li data-tag-name="long_hair"><a class="search-tag">long hair</a></li>
          </ul>
          <ul class="meta-tag-list"><li data-tag-name="highres"><a class="search-tag">highres</a></li></ul>
        </section>
        <li id="post-info-rating">Rating: General</li>
        <li id="post-info-size"><a href="/data/original/abc.png">2000x3000</a></li>
        <img id="image" src="/data/sample/sample-abc.jpg" />
      </body></html>
    `);

    const res = parseBooruDocument(doc, 'https://danbooru.donmai.us/posts/7654321');
    expect(res).not.toBeNull();
    expect(res!.site).toBe('danbooru');
    expect(res!.postId).toBe('7654321');
    expect(res!.rating).toBe('general');
    expect(res!.imageUrl).toBe('https://danbooru.donmai.us/data/original/abc.png');
    expect(res!.previewUrl).toBe('https://danbooru.donmai.us/data/sample/sample-abc.jpg');
    expect(res!.tags.map((t) => `${t.category}:${t.name}`)).toEqual([
      'artist:mika_pikazo',
      'copyright:blue_archive',
      'character:alice_(blue_archive)',
      'general:1girl',
      'general:long_hair',
      'meta:highres',
      'rating:general',
    ]);
  });

  it('Gelbooru / Safebooru / Rule34 DOM에서 위키 링크(?)를 제외하고 태그를 추출한다', () => {
    const doc = makeDoc(`
      <html><body>
        <ul id="tag-list">
          <li class="tag-type-artist"><a href="?page=wiki">?</a> <a href="?tags=kantoku">kantoku</a> <span>120</span></li>
          <li class="tag-type-character"><a href="?page=wiki">?</a> <a href="?tags=hatsune_miku">hatsune miku</a></li>
          <li class="tag-type-general"><a href="?page=wiki">?</a> <a href="?tags=twintails">twintails</a></li>
          <li class="tag-type-metadata"><a href="?page=wiki">?</a> <a href="?tags=absurdres">absurdres</a></li>
          <li>Rating: Sensitive</li>
        </ul>
        <img id="image" src="https://img3.gelbooru.com/samples/1.jpg" />
        <a href="https://img3.gelbooru.com/images/1.png">Original image</a>
      </body></html>
    `);

    const res = parseBooruDocument(doc, 'https://gelbooru.com/index.php?page=post&s=view&id=999');
    expect(res).not.toBeNull();
    expect(res!.site).toBe('gelbooru');
    expect(res!.rating).toBe('sensitive');
    expect(res!.imageUrl).toBe('https://img3.gelbooru.com/images/1.png');
    expect(res!.tags.map((t) => `${t.category}:${t.name}`)).toEqual([
      'artist:kantoku',
      'character:hatsune_miku',
      'general:twintails',
      'meta:absurdres',
      'rating:sensitive',
    ]);
  });

  it('Yande.re / Konachan (Moebooru) DOM에서 태그와 highres 링크를 추출한다', () => {
    const doc = makeDoc(`
      <html><body>
        <ul id="tag-sidebar">
          <li class="tag-type-copyright"><a href="#">?</a><a href="#">+</a><a href="#">-</a><a href="/post?tags=touhou">touhou</a></li>
          <li class="tag-type-character"><a href="#">?</a><a href="/post?tags=hakurei_reimu">hakurei reimu</a></li>
          <li class="tag-type-general"><a href="#">?</a><a href="/post?tags=red_ribbon">red ribbon</a></li>
        </ul>
        <div id="stats">Rating: Safe</div>
        <img id="image" src="https://files.yande.re/sample/sample.jpg" />
        <a id="highres" href="https://files.yande.re/image/full.png">Download PNG</a>
      </body></html>
    `);

    const res = parseBooruDocument(doc, 'https://yande.re/post/show/555');
    expect(res).not.toBeNull();
    expect(res!.site).toBe('yandere');
    expect(res!.postId).toBe('555');
    expect(res!.rating).toBe('general');
    expect(res!.imageUrl).toBe('https://files.yande.re/image/full.png');
    expect(res!.tags.map((t) => `${t.category}:${t.name}`)).toEqual([
      'copyright:touhou',
      'character:hakurei_reimu',
      'general:red_ribbon',
      'rating:general',
    ]);
  });
});
