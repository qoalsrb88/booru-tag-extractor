import { describe, expect, it } from 'vitest';
import { parseCsvLine, parseSelectedTagsCsv } from '../src/shared/csv-parser';

describe('WD14 selected_tags.csv 파서', () => {
  it('따옴표와 내부 쉼표, 이스케이프 따옴표를 올바르게 분리한다', () => {
    expect(parseCsvLine('123,"hello, ""world""",0,42')).toEqual([
      '123',
      'hello, "world"',
      '0',
      '42',
    ]);
  });

  it('WD14 selected_tags.csv의 카테고리 코드를 정확히 매핑한다', () => {
    const csv = [
      '\uFEFFtag_id,name,category,count',
      '9999999,general,9,0',
      '9999998,sensitive,9,0',
      '1,1girl,0,5000000',
      '2,"alice_(blue_archive)",4,12000',
      '3,blue_archive,3,90000',
      '4,mika_pikazo,1,5000',
      '5,highres,5,1000000',
    ].join('\r\n');

    const entries = parseSelectedTagsCsv(csv);
    expect(entries).toHaveLength(7);
    expect(entries.map((e) => `${e.index}:${e.category}:${e.name}`)).toEqual([
      '0:rating:general',
      '1:rating:sensitive',
      '2:general:1girl',
      '3:character:alice_(blue_archive)',
      '4:copyright:blue_archive',
      '5:artist:mika_pikazo',
      '6:meta:highres',
    ]);
  });

  it('중간 행의 카테고리가 누락되거나 손상된 CSV는 오매핑을 막기 위해 오류를 던진다', () => {
    const brokenCsv = [
      'tag_id,name,category,count',
      '1,1girl,0,100',
      '2,broken_row,not_a_number,50',
      '3,solo,0,100',
    ].join('\n');

    expect(() => parseSelectedTagsCsv(brokenCsv)).toThrow(/3행 형식 오류/);
  });
});
