/**
 * 현재 '태그 결과' 탭의 상태를 재료 카드 스냅샷 + 사전 변환된 경량 이미지 에셋으로 조립하는 팩토리
 */
import { createNodeId, type RemixCardSourceKind, type RemixNaturalDetail } from '../remix-core';
import { prepareImageForVlm } from '../vlm/image-prepare';
import type { StoredRemixAsset } from './idb-store';

export interface ExtractSnapshotInput {
  tags: readonly string[];
  v5Details: readonly RemixNaturalDetail[];
  rawText: string;
  sourceKind: RemixCardSourceKind;
  suggestedTitle?: string;
  sourceMeta?: string;
  imageDataUrl?: string | null;
}

export interface PreparedCardAssets {
  thumbAsset?: StoredRemixAsset;
  sourceImageAsset?: StoredRemixAsset;
}

/**
 * 이미지 Data URL을 DB 쓰기 전에 먼저 메모리에서 변환해 반환한다.
 * 이후 호출자가 카드와 함께 단일 IndexedDB 트랜잭션으로 저장하므로 부분 실패 시 고아 에셋이 남지 않는다.
 */
export async function prepareCardImageAssets(
  imageDataUrl: string | null | undefined,
): Promise<PreparedCardAssets> {
  if (!imageDataUrl || !imageDataUrl.startsWith('data:image/')) {
    return {};
  }

  const now = Date.now();
  // SVG 데모 이미지 등은 리사이징 생략하고 그대로 경량 저장
  if (imageDataUrl.startsWith('data:image/svg+xml')) {
    return {
      thumbAsset: {
        id: createNodeId('thumb', now),
        mimeType: 'image/svg+xml',
        dataUrl: imageDataUrl,
        byteLength: imageDataUrl.length,
        createdAt: now,
      },
    };
  }

  try {
    const thumb = await prepareImageForVlm(imageDataUrl, 256 as never, 0.78);
    const thumbAsset: StoredRemixAsset = {
      id: createNodeId('thumb', now),
      mimeType: thumb.mimeType,
      dataUrl: `data:${thumb.mimeType};base64,${thumb.base64}`,
      byteLength: thumb.preparedBytes,
      createdAt: now,
    };

    const refImg = await prepareImageForVlm(imageDataUrl, 768, 0.85);
    const sourceImageAsset: StoredRemixAsset = {
      id: createNodeId('ref', now),
      mimeType: refImg.mimeType,
      dataUrl: `data:${refImg.mimeType};base64,${refImg.base64}`,
      byteLength: refImg.preparedBytes,
      createdAt: now,
    };

    return { thumbAsset, sourceImageAsset };
  } catch {
    return {};
  }
}

export function deriveCardTitle(input: ExtractSnapshotInput): string {
  if (input.suggestedTitle?.trim()) {
    return input.suggestedTitle.trim().slice(0, 48);
  }
  const meaningful = input.tags
    .map((t) => t.replace(/_/g, ' ').trim())
    .filter((t) => t && !/^(1girl|1boy|solo|highres|absurdres)$/i.test(t));
  if (meaningful.length > 0) {
    return meaningful.slice(0, 3).join(', ').slice(0, 48);
  }
  if (input.v5Details[0]?.text) {
    return input.v5Details[0].text.slice(0, 48);
  }
  return '추출 프롬프트 카드';
}
