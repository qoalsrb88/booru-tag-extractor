import type { SelectedTagEntry, TagCategory } from './types';

function mapCategoryCode(code: number): TagCategory {
  switch (code) {
    case 1:
      return 'artist';
    case 3:
      return 'copyright';
    case 4:
      return 'character';
    case 5:
      return 'meta';
    case 9:
      return 'rating';
    case 0:
    default:
      return 'general';
  }
}

/**
 * RFC 4180 호환 한 줄 CSV 파서 (따옴표 내부 쉼표 및 "" 이스케이프 지원)
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * WD14 selected_tags.csv 파서
 * 헤더 형식: tag_id,name,category,count
 */
export function parseSelectedTagsCsv(csvText: string): SelectedTagEntry[] {
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: SelectedTagEntry[] = [];
  let rowIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const cols = parseCsvLine(raw);

    // 첫 데이터 줄이 헤더면 스킵
    if (rowIndex === 0 && cols[0]?.trim().toLowerCase() === 'tag_id') {
      continue;
    }

    const lineNumber = i + 1;
    if (cols.length < 3) {
      throw new Error(`selected_tags.csv ${lineNumber}행 형식 오류: 컬럼이 3개 미만입니다.`);
    }

    const tagId = Number.parseInt(cols[0].trim(), 10);
    const name = cols[1].trim();
    const categoryCode = Number.parseInt(cols[2].trim(), 10);
    const count = cols[3] ? Number.parseInt(cols[3].trim(), 10) : 0;

    if (!name || Number.isNaN(categoryCode)) {
      throw new Error(
        `selected_tags.csv ${lineNumber}행 형식 오류: 태그명 또는 카테고리 코드가 유효하지 않습니다.`,
      );
    }

    entries.push({
      index: rowIndex,
      tagId: Number.isNaN(tagId) ? rowIndex : tagId,
      name,
      category: mapCategoryCode(categoryCode),
      count: Number.isNaN(count) ? 0 : count,
    });
    rowIndex++;
  }

  return entries;
}
