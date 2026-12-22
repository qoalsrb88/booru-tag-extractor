import { describe, expect, it } from 'vitest';
import {
  buildGelbooruSearchUrl,
  clearManagedFilters,
  hasActiveManagedFilters,
  isSfwPresetActive,
  parseGelbooruQuery,
  serializeGelbooruQuery,
  setScoreFilter,
  setSortFilter,
  toggleQuickTagFilter,
  toggleRatingFilter,
  toggleSfwPreset,
  tokenizeGelbooruQuery,
} from '../src/booru/gelbooru-query';
import {
  detectGelbooruSearchPageKind,
  GELBOORU_SEARCH_BAR_STYLE_ID,
  initGelbooruSearchBar,
} from '../src/booru/gelbooru-search-bar';
import { DEFAULT_GELBOORU_SEARCH_PREFS, DEFAULT_SETTINGS } from '../src/shared/constants';
import { mergeGelbooruSearchPrefs, mergeSettings } from '../src/shared/storage';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Gelbooru 쿼리 파서 · 직렬화 순수 로직', () => {
  it('중괄호 OR 그룹과 괄호 태그를 깨지 않고 토큰화한다', () => {
    const tokens = tokenizeGelbooruQuery(
      '1girl e.g.o_(project_moon) { blue_eyes ~ green_eyes } rating:g sort:score:desc',
    );
    expect(tokens).toEqual([
      '1girl',
      'e.g.o_(project_moon)',
      '{ blue_eyes ~ green_eyes }',
      'rating:g',
      'sort:score:desc',
    ]);
  });

  it('등급 약어(g/s/q/e/safe)와 대소문자를 파싱하고 풀네임으로 직렬화한다', () => {
    const parsed = parseGelbooruQuery('hatsune_miku RATING:g -rating:e sort:score score:>=50');
    expect(parsed.baseTokens).toEqual(['hatsune_miku']);
    expect(parsed.ratings.general).toBe('include');
    expect(parsed.ratings.explicit).toBe('exclude');
    expect(parsed.sort).toBe('score:desc');
    expect(parsed.score).toBe('>=50');

    expect(serializeGelbooruQuery(parsed)).toBe(
      'hatsune_miku rating:general -rating:explicit sort:score:desc score:>=50',
    );

    const safeLegacy = parseGelbooruQuery('rating:safe');
    expect(safeLegacy.ratings.general).toBe('include');
    expect(serializeGelbooruQuery(safeLegacy)).toBe('rating:general');
  });

  it('직접 입력한 복수 포함 등급(rating:e rating:g)도 파싱 시 단일 포함 불변식을 유지한다', () => {
    const parsed = parseGelbooruQuery('rating:e rating:g');
    expect(parsed.ratings.explicit).toBe('off');
    expect(parsed.ratings.general).toBe('include');
    expect(serializeGelbooruQuery(parsed)).toBe('rating:general');
  });

  it('OR 중괄호 내부의 rating/animated 토큰은 뜯어내지 않고 원문 그대로 보존한다', () => {
    const raw = '1girl { rating:general ~ rating:sensitive } { animated ~ video }';
    const parsed = parseGelbooruQuery(raw);
    expect(parsed.ratings.general).toBe('off');
    expect(parsed.ratings.sensitive).toBe('off');
    expect(parsed.quickTags.animated).toBe('off');
    expect(parsed.baseTokens).toEqual([
      '1girl',
      '{ rating:general ~ rating:sensitive }',
      '{ animated ~ video }',
    ]);
    expect(serializeGelbooruQuery(parsed)).toBe(raw);
  });

  it('등급은 단일 포함(+) + 다중 제외(−) 규칙과 SFW 프리셋을 정확히 지킨다', () => {
    let st = parseGelbooruQuery('1girl');

    st = toggleRatingFilter(st, 'general', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:general');

    st = toggleRatingFilter(st, 'sensitive', 'cycle');
    expect(st.ratings.general).toBe('off');
    expect(st.ratings.sensitive).toBe('include');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:sensitive');

    st = toggleRatingFilter(st, 'sensitive', 'cycle');
    expect(st.ratings.sensitive).toBe('exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:sensitive');

    st = toggleRatingFilter(st, 'explicit', 'exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:sensitive -rating:explicit');

    st = toggleRatingFilter(st, 'general', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:general');

    st = toggleRatingFilter(st, 'explicit', 'exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:explicit');

    st = toggleSfwPreset(st);
    expect(isSfwPresetActive(st)).toBe(true);
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:questionable -rating:explicit');

    st = toggleSfwPreset(st);
    expect(isSfwPresetActive(st)).toBe(false);
    expect(serializeGelbooruQuery(st)).toBe('1girl');
  });

  it('복수 점수 범위(score:>=10 score:<=100)와 복수 sort 원문을 유실 없이 보존하고 드롭다운 변경 시 교체한다', () => {
    let st = parseGelbooruQuery('solo score:>=10 score:<=100 sort:user:asc sort:id:desc animated_gif');
    expect(st.score).toBe('');
    expect(st.customScores).toEqual(['score:>=10', 'score:<=100']);
    expect(st.sort).toBe('');
    expect(st.customSorts).toEqual(['sort:user:asc', 'sort:id:desc']);
    expect(st.quickTags.animated).toBe('off');

    // 다른 칩을 토글해도 복수 score/sort 원문이 그대로 유지된다
    st = toggleQuickTagFilter(st, 'ai-generated', 'exclude');
    expect(serializeGelbooruQuery(st)).toBe(
      'solo animated_gif sort:user:asc sort:id:desc score:>=10 score:<=100 -ai-generated',
    );

    // 드롭다운에서 명시적 변경 시 custom 배열이 깔끔히 교체된다
    st = setSortFilter(st, 'random');
    st = setScoreFilter(st, '>=100');
    expect(st.customSorts).toEqual([]);
    expect(st.customScores).toEqual([]);
    expect(serializeGelbooruQuery(st)).toBe('solo animated_gif sort:random score:>=100 -ai-generated');
  });

  it('AI 공식 태그(ai-generated)로 출력하며 밑줄 표기(ai_generated)도 호환 파싱한다', () => {
    const legacy = parseGelbooruQuery('1girl -ai_generated');
    expect(legacy.quickTags['ai-generated']).toBe('exclude');
    expect(serializeGelbooruQuery(legacy)).toBe('1girl -ai-generated');

    const official = parseGelbooruQuery('1girl ai-generated');
    expect(official.quickTags['ai-generated']).toBe('include');
    expect(serializeGelbooruQuery(official)).toBe('1girl ai-generated');
  });

  it('단일 커스텀 sort/score 및 Object.prototype 상속 키(constructor 등) 일반 태그를 손실 없이 보존한다', () => {
    const singleCustom = parseGelbooruQuery('solo constructor toString sort:user:asc score:10..80');
    expect(singleCustom.baseTokens).toEqual(['solo', 'constructor', 'toString']);
    expect(singleCustom.customSorts).toEqual(['sort:user:asc']);
    expect(singleCustom.customScores).toEqual(['score:10..80']);
    const next = toggleQuickTagFilter(singleCustom, 'highres', 'cycle');
    expect(serializeGelbooruQuery(next)).toBe(
      'solo constructor toString sort:user:asc score:10..80 highres',
    );
  });

  it('all 플레이스홀더 단독 상태에 필터 추가 시 all을 제거하고, 초기화 시 일반 태그는 보존한다', () => {
    let st = parseGelbooruQuery('all');
    st = toggleQuickTagFilter(st, 'ai-generated', 'exclude');
    st = toggleQuickTagFilter(st, 'highres', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('-ai-generated highres');
    expect(hasActiveManagedFilters(st)).toBe(true);

    const mixed = parseGelbooruQuery(
      'hatsune_miku { blue_eyes ~ teal_eyes } -rating:explicit sort:score:desc score:>=50 -animated',
    );
    const cleared = clearManagedFilters(mixed);
    expect(hasActiveManagedFilters(cleared)).toBe(false);
    expect(serializeGelbooruQuery(cleared)).toBe('hatsune_miku { blue_eyes ~ teal_eyes }');
  });

  it('buildGelbooruSearchUrl은 page=post&s=list&tags=...로 생성하고 pid를 포함하지 않는다', () => {
    const url1 = buildGelbooruSearchUrl(
      'https://gelbooru.com/index.php?page=post&s=list&tags=old&pid=84',
      '1girl -rating:explicit sort:score:desc',
    );
    const parsed1 = new URL(url1);
    expect(parsed1.pathname).toBe('/index.php');
    expect(parsed1.searchParams.get('page')).toBe('post');
    expect(parsed1.searchParams.get('s')).toBe('list');
    expect(parsed1.searchParams.get('tags')).toBe('1girl -rating:explicit sort:score:desc');
    expect(parsed1.searchParams.has('pid')).toBe(false);

    const urlEmpty = buildGelbooruSearchUrl('https://gelbooru.com/', '   ');
    expect(new URL(urlEmpty).searchParams.get('tags')).toBe('all');
  });
});

describe('Gelbooru 검색 퀵 필터 바 DOM 주입 및 양방향 동기화', () => {
  it('노출 대상 페이지(목록·홈)와 비노출 페이지(상세·위키·타 Booru)를 정확히 구분한다', () => {
    expect(
      detectGelbooruSearchPageKind('https://gelbooru.com/index.php?page=post&s=list&tags=all'),
    ).toBe('list');
    expect(detectGelbooruSearchPageKind('https://gelbooru.com/')).toBe('home');
    expect(detectGelbooruSearchPageKind('https://gelbooru.com/index.php?page=main')).toBe('home');
    expect(
      detectGelbooruSearchPageKind('https://gelbooru.com/index.php?page=post&s=view&id=12345'),
    ).toBeNull();
    expect(
      detectGelbooruSearchPageKind('https://gelbooru.com/index.php?page=help&topic=cheatsheet'),
    ).toBeNull();
    expect(detectGelbooruSearchPageKind('https://danbooru.donmai.us/posts')).toBeNull();
  });

  it('목록 페이지 썸네일 그리드 상단에 1줄 바를 주입하고 양방향 동기화·URL 제출·초기화가 동작한다', async () => {
    const doc = makeDoc(`
      <html><body>
        <aside class="aside">
          <form action="index.php?page=post&s=list" method="get">
            <input id="tags-search" name="tags" value="1girl -rating:explicit sort:score:desc" />
            <input type="submit" value="Search" />
          </form>
        </aside>
        <main>
          <div class="thumbnail-container">
            <article class="thumbnail-preview"><a href="index.php?page=post&s=view&id=1"></a></article>
          </div>
        </main>
      </body></html>
    `);

    const navigated: string[] = [];
    const savedPrefs: boolean[] = [];
    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=1girl+-rating%3Aexplicit+sort%3Ascore%3Adesc&pid=42',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      loadSearchPrefsFn: async () => ({ ...DEFAULT_GELBOORU_SEARCH_PREFS }),
      saveSearchPrefsFn: async (p) => {
        savedPrefs.push(p.instantSearch);
      },
      navigateFn: (u) => navigated.push(u),
    });

    expect(ctrl).not.toBeNull();
    await flushMicrotasks();

    const thumbGrid = doc.querySelector('.thumbnail-container');
    const bar = thumbGrid?.previousElementSibling as HTMLElement | null;
    expect(bar?.classList.contains('bte-gb-bar')).toBe(true);
    expect(bar?.dataset.bteLayout).toBe('list');

    const btnE = bar!.querySelector<HTMLButtonElement>('button[data-rating="explicit"]')!;
    const selectSort = bar!.querySelector<HTMLSelectElement>('select[aria-label="정렬 기준"]')!;
    const btnSearch = bar!.querySelector<HTMLButtonElement>('.bte-gb-btn-search')!;
    const input = doc.querySelector<HTMLInputElement>('#tags-search')!;

    expect(btnE.dataset.state).toBe('exclude');
    expect(selectSort.value).toBe('score:desc');
    expect(btnSearch.dataset.dirty).toBe('0');

    // AI 버튼 우클릭 -> -ai-generated 즉시 제외 반영 (조합 모드라 아직 이동 안 함, 자동완성 유발 input 이벤트 미발사)
    let inputEventCount = 0;
    input.addEventListener('input', () => {
      inputEventCount++;
    });
    const btnAi = bar!.querySelector<HTMLButtonElement>('button[data-quick-tag="ai-generated"]')!;
    btnAi.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(btnAi.dataset.state).toBe('exclude');
    expect(input.value).toBe('1girl -rating:explicit sort:score:desc -ai-generated');
    expect(inputEventCount).toBe(0);
    expect(btnSearch.dataset.dirty).toBe('1');
    expect(navigated).toEqual([]);

    // 검색 버튼 클릭 -> 실제 URL 이동(page=post&s=list&tags=... / pid 초기화)
    btnSearch.click();
    expect(navigated).toHaveLength(1);
    const firstNav = new URL(navigated[0]);
    expect(firstNav.searchParams.get('page')).toBe('post');
    expect(firstNav.searchParams.get('s')).toBe('list');
    expect(firstNav.searchParams.get('tags')).toBe(
      '1girl -rating:explicit sort:score:desc -ai-generated',
    );
    expect(firstNav.searchParams.has('pid')).toBe(false);
    expect(btnSearch.dataset.dirty).toBe('0');

    // 사용자가 검색창에 직접 입력(input 이벤트) -> 퀵 바 등급·점수 UI 양방향 동기화
    input.value = 'solo rating:general score:>=100';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btnG = bar!.querySelector<HTMLButtonElement>('button[data-rating="general"]')!;
    const selectScore = bar!.querySelector<HTMLSelectElement>('select[aria-label="최소 점수 필터"]')!;
    expect(btnG.dataset.state).toBe('include');
    expect(btnE.dataset.state).toBe('off');
    expect(selectScore.value).toBe('>=100');

    // 자동완성 스크립트가 이벤트 없이 검색창 값을 변경한 뒤 고화질 칩 클릭 -> 새 입력값이 유실되지 않음
    input.value = 'hatsune_miku';
    const btnHighres = bar!.querySelector<HTMLButtonElement>('button[data-quick-tag="highres"]')!;
    btnHighres.click();
    expect(input.value).toBe('hatsune_miku highres');

    // ⚡즉시 토글 ON -> 독립 저장소 저장 + 초기화 클릭 즉시 이동
    const chkInstant = bar!.querySelector<HTMLInputElement>('.bte-gb-instant input')!;
    chkInstant.checked = true;
    chkInstant.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();
    expect(savedPrefs).toEqual([true]);

    const btnReset = bar!.querySelector<HTMLButtonElement>('.bte-gb-btn-reset')!;
    btnReset.click();
    expect(input.value).toBe('hatsune_miku');
    expect(navigated).toHaveLength(2);
    expect(new URL(navigated[1]).searchParams.get('tags')).toBe('hatsune_miku');

    ctrl!.setEnabled(false);
    expect(doc.querySelector('.bte-gb-bar')).toBeNull();
    ctrl!.destroy();
    expect(doc.getElementById(GELBOORU_SEARCH_BAR_STYLE_ID)).toBeNull();
  });

  it('검색창 요소가 교체된 직후 refresh() 전에도 새 입력을 즉시 재연결해 이전 상태로 덮어쓰지 않는다', async () => {
    const doc = makeDoc(`
      <html><body>
        <form id="search-form">
          <input id="tags-search" name="tags" value="solo" />
        </form>
        <div class="thumbnail-container"></div>
      </body></html>
    `);

    const navigated: string[] = [];
    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=solo',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      loadSearchPrefsFn: async () => ({ instantSearch: false }),
      navigateFn: (u) => navigated.push(u),
    });

    await flushMicrotasks();

    // 페이지가 검색창을 새 input으로 교체한 직후(옵저버 150ms 디바운스 이전) 바로 검색 클릭
    const form = doc.querySelector('#search-form')!;
    const newInput = doc.createElement('input');
    newInput.id = 'tags-search';
    newInput.name = 'tags';
    newInput.value = '1girl rating:general';
    form.replaceChildren(newInput);

    const btnSearch = doc.querySelector<HTMLButtonElement>('.bte-gb-btn-search')!;
    btnSearch.click();
    expect(new URL(navigated[0]).searchParams.get('tags')).toBe('1girl rating:general');

    // 이후 자동완성(무이벤트) 후 blur 시에도 초기화 버튼 등 UI가 최신화된다
    newInput.value = '1girl animated';
    newInput.dispatchEvent(new Event('blur'));
    const btnReset = doc.querySelector<HTMLButtonElement>('.bte-gb-btn-reset')!;
    expect(btnReset.disabled).toBe(false);

    ctrl!.destroy();
  });

  it('초기 검색창이 비어 있고 URL tags에만 조건이 있을 때 첫 칩 클릭으로도 URL 조건이 유실되지 않는다', async () => {
    const doc = makeDoc(`
      <html><body>
        <form><input id="tags-search" name="tags" value="" /></form>
        <div class="thumbnail-container"></div>
      </body></html>
    `);

    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=solo+-rating%3Aexplicit',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      loadSearchPrefsFn: async () => ({ instantSearch: false }),
    });

    await flushMicrotasks();

    const input = doc.querySelector<HTMLInputElement>('#tags-search')!;
    expect(input.value).toBe('solo -rating:explicit');

    const btnHighres = doc.querySelector<HTMLButtonElement>('button[data-quick-tag="highres"]')!;
    btnHighres.click();
    expect(input.value).toBe('solo -rating:explicit highres');

    ctrl!.destroy();
  });

  it('실사이트 #container > .searchArea 그리드 구조에서는 검색창 바로 아래(list-top)에 배치된다', async () => {
    const doc = makeDoc(`
      <html><body>
        <div id="container">
          <div class="searchArea">
            <form action="index.php?page=post&s=list" method="get">
              <input id="tags-search" name="tags" value="rating:general" />
            </form>
          </div>
          <section class="aside"></section>
          <main><div class="thumbnail-container"></div></main>
        </div>
      </body></html>
    `);

    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=rating%3Ageneral',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      loadSearchPrefsFn: async () => ({ instantSearch: false }),
    });

    await flushMicrotasks();

    const searchArea = doc.querySelector('.searchArea');
    const bar = doc.querySelector<HTMLElement>('.bte-gb-bar');
    expect(bar).not.toBeNull();
    expect(bar?.previousElementSibling).toBe(searchArea);
    expect(bar?.dataset.bteLayout).toBe('list-top');
    ctrl!.destroy();
  });

  it('메인 홈 페이지에서는 검색 폼 바로 아래에 home 레이아웃으로 배치되고 body 배경 위치를 보정·원복한다', async () => {
    const doc = makeDoc(`
      <html><body style="background: url('layout/index_back.png') repeat-x;">
        <div id="static-index">
          <form action="index.php?page=post&s=list" method="get">
            <input id="tags-search" name="tags" value="" />
          </form>
        </div>
      </body></html>
    `);

    const prevBgY = doc.body.style.backgroundPositionY;
    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      loadSearchPrefsFn: async () => ({ instantSearch: false }),
    });

    expect(ctrl).not.toBeNull();
    await flushMicrotasks();

    const form = doc.querySelector('form');
    const bar = doc.querySelector<HTMLElement>('.bte-gb-bar');
    expect(bar).not.toBeNull();
    expect(bar?.previousElementSibling).toBe(form);
    expect(bar?.dataset.bteLayout).toBe('home');
    expect(doc.body.style.backgroundPositionY).toBe('30px');
    ctrl!.destroy();
    expect(doc.body.style.backgroundPositionY).toBe(prevBgY);
  });

  it('mergeSettings와 mergeGelbooruSearchPrefs가 설정을 독립적으로 안전하게 병합한다', () => {
    const fallbackSettings = mergeSettings({});
    expect(fallbackSettings.showGelbooruSearchBar).toBe(true);

    const customSettings = mergeSettings({ showGelbooruSearchBar: false });
    expect(customSettings.showGelbooruSearchBar).toBe(false);

    expect(mergeGelbooruSearchPrefs(undefined)).toEqual({ instantSearch: false });
    expect(mergeGelbooruSearchPrefs({ instantSearch: true })).toEqual({ instantSearch: true });
  });
});
