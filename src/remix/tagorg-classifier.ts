/**
 * TagOrganizer 16-섹션 로컬 시맨틱 분류기를 SlotClassifier 포트에 연결하는 어댑터
 */
import type { RemixSlotMap, SlotClassifier } from '../remix-core';
import { lookupClassification, resolveSemanticLayoutSection } from '../shared/presets';
import { normalizeTagName } from '../shared/tag-format';
import type { TagCategory, TagClassificationMap, TagItem } from '../shared/types';

export function buildSlotsFromClassificationMap(
  tags: readonly string[],
  classifications: TagClassificationMap,
  categoryHints?: ReadonlyMap<string, TagCategory>,
): RemixSlotMap {
  const slots: RemixSlotMap = {};
  const push = (key: string, tag: string) => {
    if (!slots[key]) slots[key] = [];
    slots[key].push(tag);
  };

  for (const rawTag of tags) {
    const cleaned = rawTag.trim();
    if (!cleaned) continue;
    const norm = normalizeTagName(cleaned);
    const hintCat = categoryHints?.get(norm) ?? 'general';
    const info =
      lookupClassification(classifications, hintCat, norm) ??
      lookupClassification(classifications, 'general', norm);
    const section = info ? resolveSemanticLayoutSection(info.primary) : 'rest';
    push(section, cleaned.replace(/_/g, ' '));
  }

  return slots;
}

export function createTagOrgSlotClassifier(opts: {
  getClassifications: () => TagClassificationMap;
  classifyMissing?: (tags: TagItem[]) => Promise<TagClassificationMap>;
  getCategoryHints?: () => ReadonlyMap<string, TagCategory>;
}): SlotClassifier {
  return {
    async classifyTags(tags: readonly string[]): Promise<RemixSlotMap> {
      let map = opts.getClassifications();
      const hints = opts.getCategoryHints?.();

      if (opts.classifyMissing) {
        const missing: TagItem[] = [];
        for (const raw of tags) {
          const norm = normalizeTagName(raw);
          if (!norm) continue;
          const cat = hints?.get(norm) ?? 'general';
          if (!lookupClassification(map, cat, norm)) {
            missing.push({ name: norm, category: cat });
          }
        }
        if (missing.length > 0) {
          try {
            map = await opts.classifyMissing(missing);
          } catch {
            // 분류 실패 시 기존 캐시 + rest 폴백으로 안전하게 진행
          }
        }
      }

      return buildSlotsFromClassificationMap(tags, map, hints);
    },
  };
}
