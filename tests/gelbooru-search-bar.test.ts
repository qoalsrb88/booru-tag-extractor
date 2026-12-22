import { describe, expect, it } from 'vitest';
import {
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
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { mergeSettings } from '../src/shared/storage';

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

    // G 좌클릭 -> 포함(+)
    st = toggleRatingFilter(st, 'general', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:general');

    // S 좌클릭 -> 단일 포함 규칙으로 G 자동 해제 후 S만 포함
    st = toggleRatingFilter(st, 'sensitive', 'cycle');
    expect(st.ratings.general).toBe('off');
    expect(st.ratings.sensitive).toBe('include');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:sensitive');

    // S 좌클릭 한 번 더 -> 제외(−)
    st = toggleRatingFilter(st, 'sensitive', 'cycle');
    expect(st.ratings.sensitive).toBe('exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:sensitive');

    // E 우클릭 -> 다중 제외 누적
    st = toggleRatingFilter(st, 'explicit', 'exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:sensitive -rating:explicit');

    // G 좌클릭 -> 포함(+) 진입 시 기존 제외들 정리하여 단일 포함으로 전환
    st = toggleRatingFilter(st, 'general', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('1girl rating:general');

    // 포함 상태에서 E 우클릭 -> 기존 포함(G) 해제 후 E 제외로 전환
    st = toggleRatingFilter(st, 'explicit', 'exclude');
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:explicit');

    // SFW 원클릭 ON / OFF
    st = toggleSfwPreset(st);
    expect(isSfwPresetActive(st)).toBe(true);
    expect(serializeGelbooruQuery(st)).toBe('1girl -rating:questionable -rating:explicit');

    st = toggleSfwPreset(st);
    expect(isSfwPresetActive(st)).toBe(false);
    expect(serializeGelbooruQuery(st)).toBe('1girl');
  });

  it('정렬·점수 커스텀 원문은 보존하고 프리셋 선택 시 깔끔히 교체한다', () => {
    let st = parseGelbooruQuery('solo sort:user:asc score:10..80 animated_gif');
    expect(st.customSort).toBe('sort:user:asc');
    expect(st.customScore).toBe('score:10..80');
    expect(st.quickTags.animated).toBe('off'); // 부분 일치 태그 무손상
    expect(serializeGelbooruQuery(st)).toBe('solo animated_gif sort:user:asc score:10..80');

    st = setSortFilter(st, 'random');
    st = setScoreFilter(st, '>=100');
    expect(st.customSort).toBeNull();
    expect(st.customScore).toBeNull();
    expect(serializeGelbooruQuery(st)).toBe('solo animated_gif sort:random score:>=100');
  });

  it('all 플레이스홀더 단독 상태에 필터 추가 시 all을 제거하고, 초기화 시 일반 태그는 보존한다', () => {
    let st = parseGelbooruQuery('all');
    st = toggleQuickTagFilter(st, 'ai_generated', 'exclude');
    st = toggleQuickTagFilter(st, 'highres', 'cycle');
    expect(serializeGelbooruQuery(st)).toBe('-ai_generated highres');
    expect(hasActiveManagedFilters(st)).toBe(true);

    const mixed = parseGelbooruQuery(
      'hatsune_miku { blue_eyes ~ teal_eyes } -rating:explicit sort:score:desc score:>=50 -animated',
    );
    const cleared = clearManagedFilters(mixed);
    expect(hasActiveManagedFilters(cleared)).toBe(false);
    expect(serializeGelbooruQuery(cleared)).toBe('hatsune_miku { blue_eyes ~ teal_eyes }');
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

  it('목록 페이지 썸네일 그리드 상단에 1줄 바를 주입하고 양방향 동기화·검색·초기화가 동작한다', async () => {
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

    const submitted: string[] = [];
    const savedSettings: boolean[] = [];
    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/index.php?page=post&s=list&tags=1girl+-rating%3Aexplicit+sort%3Ascore%3Adesc',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
      saveSettingsFn: async (s) => {
        savedSettings.push(s.gelbooruInstantSearch);
      },
      submitQueryFn: (q) => submitted.push(q),
    });

    expect(ctrl).not.toBeNull();
    await flushMicrotasks();

    const thumbGrid = doc.querySelector('.thumbnail-container');
    const bar = thumbGrid?.previousElementSibling as HTMLElement | null;
    expect(bar?.classList.contains('bte-gb-bar')).toBe(true);
    expect(bar?.dataset.bteLayout).toBe('list');

    // 초기 상태 반영 확인
    const btnE = bar!.querySelector<HTMLButtonElement>('button[data-rating="explicit"]')!;
    const selectSort = bar!.querySelector<HTMLSelectElement>('select[aria-label="정렬 기준"]')!;
    const btnSearch = bar!.querySelector<HTMLButtonElement>('.bte-gb-btn-search')!;
    const input = doc.querySelector<HTMLInputElement>('#tags-search')!;

    expect(btnE.dataset.state).toBe('exclude');
    expect(selectSort.value).toBe('score:desc');
    expect(btnSearch.dataset.dirty).toBe('0');

    // AI 버튼 우클릭 -> -ai_generated 즉시 제외 반영 (조합 모드라 아직 자동 제출 안 됨)
    const btnAi = bar!.querySelector<HTMLButtonElement>('button[data-quick-tag="ai_generated"]')!;
    btnAi.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(btnAi.dataset.state).toBe('exclude');
    expect(input.value).toBe('1girl -rating:explicit sort:score:desc -ai_generated');
    expect(btnSearch.dataset.dirty).toBe('1');
    expect(submitted).toEqual([]);

    // 검색 버튼 클릭 -> 제출 실행 및 dirty 해제
    btnSearch.click();
    expect(submitted).toEqual(['1girl -rating:explicit sort:score:desc -ai_generated']);
    expect(btnSearch.dataset.dirty).toBe('0');

    // 사용자가 검색창에 직접 입력 -> 퀵 바 상태 양방향 동기화
    input.value = 'solo rating:general score:>=100';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btnG = bar!.querySelector<HTMLButtonElement>('button[data-rating="general"]')!;
    const selectScore = bar!.querySelector<HTMLSelectElement>('select[aria-label="최소 점수 필터"]')!;
    expect(btnG.dataset.state).toBe('include');
    expect(btnE.dataset.state).toBe('off');
    expect(selectScore.value).toBe('>=100');

    // ⚡즉시 토글 ON -> 버튼 클릭 즉시 제출 + 설정 저장
    const chkInstant = bar!.querySelector<HTMLInputElement>('.bte-gb-instant input')!;
    chkInstant.checked = true;
    chkInstant.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();
    expect(savedSettings).toEqual([true]);

    const btnReset = bar!.querySelector<HTMLButtonElement>('.bte-gb-btn-reset')!;
    btnReset.click();
    expect(input.value).toBe('solo');
    expect(submitted).toEqual([
      '1girl -rating:explicit sort:score:desc -ai_generated',
      'solo',
    ]);

    // 비활성화 및 정리
    ctrl!.setEnabled(false);
    expect(doc.querySelector('.bte-gb-bar')).toBeNull();
    ctrl!.destroy();
    expect(doc.getElementById(GELBOORU_SEARCH_BAR_STYLE_ID)).toBeNull();
  });

  it('메인 홈 페이지에서는 검색 폼 바로 아래에 home 레이아웃으로 배치된다', async () => {
    const doc = makeDoc(`
      <html><body>
        <div id="static-index">
          <form action="index.php?page=post&s=list" method="get">
            <input id="tags-search" name="tags" value="" />
          </form>
        </div>
      </body></html>
    `);

    const ctrl = initGelbooruSearchBar({
      doc,
      url: 'https://gelbooru.com/',
      loadSettingsFn: async () => structuredClone(DEFAULT_SETTINGS),
    });

    expect(ctrl).not.toBeNull();
    await flushMicrotasks();

    const form = doc.querySelector('form');
    const bar = doc.querySelector<HTMLElement>('.bte-gb-bar');
    expect(bar).not.toBeNull();
    expect(bar?.previousElementSibling).toBe(form);
    expect(bar?.dataset.bteLayout).toBe('home');
    ctrl!.destroy();
  });

  it('mergeSettings가 신규 Gelbooru 검색 바 설정 기본값과 저장값을 안전하게 병합한다', () => {
    const fallback = mergeSettings({});
    expect(fallback.showGelbooruSearchBar).toBe(true);
    expect(fallback.gelbooruInstantSearch).toBe(false);

    const custom = mergeSettings({
      showGelbooruSearchBar: false,
      gelbooruInstantSearch: true,
    });
    expect(custom.showGelbooruSearchBar).toBe(false);
    expect(custom.gelbooruInstantSearch).toBe(true);
  });
});
