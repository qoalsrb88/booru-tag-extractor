/**
 * 멀티 레퍼런스 이미지 사전 검증·압축·6장 합산 가드 및 VLM 전송 페이로드 조립 어댑터
 */
import {
  MAX_REMIX_REFERENCE_IMAGES,
  createNodeId,
  type MaterialCard,
  type PreparedReferenceImage,
  type ReferenceImageMeta,
  type ReferenceImageRole,
  type RemixCardRole,
  type SelectedCardInput,
} from '../remix-core';
import { parseBase64DataUrl, prepareImageForVlm } from '../vlm/image-prepare';
import type { ExtendedRemixStore, StoredRemixAsset } from './idb-store';

export const MAX_RAW_REF_IMAGE_BYTES = 25 * 1024 * 1024;
export const REMIX_REF_IMAGE_MAX_DIM = 768 as const;

export const REFERENCE_IMAGE_ROLES: readonly ReferenceImageRole[] = [
  'free',
  'style-color',
  'outfit-material',
  'pose-composition',
  'background-mood',
] as const;

/** 카드의 역할을 레퍼런스 이미지 역할로 자연스럽게 매핑한다. */
export function mapCardRoleToRefImageRole(role: RemixCardRole): ReferenceImageRole {
  switch (role) {
    case 'outfit':
      return 'outfit-material';
    case 'pose':
      return 'pose-composition';
    case 'background':
      return 'background-mood';
    case 'style':
      return 'style-color';
    case 'appearance':
    case 'all':
    default:
      return 'free';
  }
}

export interface CardImageSelectionLike {
  selected: boolean;
  includeImage: boolean;
}

/** 현재 선택되어 있고 이미지 참조가 켜진(원본 이미지 보유) 카드 수를 계산한다. */
export function countSelectedCardImages(
  cards: readonly MaterialCard[],
  selectionMap: ReadonlyMap<string, CardImageSelectionLike>,
): number {
  let count = 0;
  for (const card of cards) {
    if (!card.sourceImageAssetId) continue;
    const sel = selectionMap.get(card.id);
    if (sel?.selected && sel.includeImage) {
      count += 1;
    }
  }
  return count;
}

/** 카드 이미지 참조 + 별도 첨부 레퍼런스 이미지의 합산 개수를 반환한다. */
export function countTotalReferenceImages(
  cards: readonly MaterialCard[],
  selectionMap: ReadonlyMap<string, CardImageSelectionLike>,
  attachedRefs: readonly ReferenceImageMeta[],
): number {
  return countSelectedCardImages(cards, selectionMap) + attachedRefs.length;
}

/** 현재 합산 수 기준으로 추가 가능한 남은 이미지 슬롯 수를 반환한다. */
export function remainingReferenceImageSlots(currentTotal: number): number {
  return Math.max(0, MAX_REMIX_REFERENCE_IMAGES - Math.max(0, currentTotal));
}

export async function readImageBlobAsDataUrl(file: Blob): Promise<string> {
  if (file.size === 0) {
    throw new Error('비어 있는 이미지 파일입니다.');
  }
  if (file.size > MAX_RAW_REF_IMAGE_BYTES) {
    throw new Error('이미지 파일이 너무 큽니다 (최대 25MB).');
  }
  if (file.type && !file.type.toLowerCase().startsWith('image/')) {
    throw new Error(`이미지 파일만 첨부할 수 있습니다 (${file.type}).`);
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
        resolve(reader.result);
      } else {
        reject(new Error('이미지 파일을 읽지 못했습니다.'));
      }
    };
    reader.onerror = () => reject(new Error('이미지 파일 읽기 중 오류가 발생했습니다.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Data URL 이미지를 사전 디코딩 검증(`createImageBitmap` / Canvas) + 768px JPEG 압축해
 * IndexedDB 저장용 에셋과 메타데이터로 변환한다.
 */
export async function prepareReferenceImageAsset(
  dataUrl: string,
  opts?: {
    role?: ReferenceImageRole;
    label?: string;
    now?: number;
  },
): Promise<{ meta: ReferenceImageMeta; asset: StoredRemixAsset }> {
  const prepared = await prepareImageForVlm(dataUrl, REMIX_REF_IMAGE_MAX_DIM, 0.85);
  const now = opts?.now ?? Date.now();
  const id = createNodeId('refimg', now);
  const compressedUrl = `data:${prepared.mimeType};base64,${prepared.base64}`;

  const asset: StoredRemixAsset = {
    id,
    mimeType: prepared.mimeType,
    dataUrl: compressedUrl,
    byteLength: prepared.preparedBytes,
    createdAt: now,
  };

  const label = opts?.label?.trim().slice(0, 60) || undefined;
  const meta: ReferenceImageMeta = {
    id,
    role: opts?.role ?? 'free',
    ...(label ? { label } : {}),
    mimeType: prepared.mimeType,
    width: prepared.width,
    height: prepared.height,
    byteLength: prepared.preparedBytes,
    createdAt: now,
  };

  return { meta, asset };
}

export interface AssembleReferenceImagesResult {
  images: PreparedReferenceImage[];
  missingCount: number;
  truncatedCount: number;
}

/**
 * 실행 직전 카드 이미지 참조(includeImage=true) + 별도 첨부 레퍼런스 이미지를
 * IndexedDB에서 로드해 VLM 전송용 `PreparedReferenceImage[]`(최대 6장)로 조립한다.
 */
export async function assembleRunReferenceImages(params: {
  selectedCards: readonly SelectedCardInput[];
  cards: readonly MaterialCard[];
  attachedRefs: readonly ReferenceImageMeta[];
  store: Pick<ExtendedRemixStore, 'getAsset'>;
}): Promise<AssembleReferenceImagesResult> {
  const cardById = new Map(params.cards.map((c) => [c.id, c]));
  const images: PreparedReferenceImage[] = [];
  let missingCount = 0;
  let truncatedCount = 0;

  // 1) 이미지 참조가 켜진 선택 카드의 원본 이미지 먼저 수집
  for (const sel of params.selectedCards) {
    if (!sel.includeImage) continue;
    const card = cardById.get(sel.cardId);
    if (!card?.sourceImageAssetId) continue;

    if (images.length >= MAX_REMIX_REFERENCE_IMAGES) {
      truncatedCount += 1;
      continue;
    }

    const asset = await params.store.getAsset(card.sourceImageAssetId);
    if (!asset?.dataUrl) {
      missingCount += 1;
      continue;
    }

    try {
      const parsed = parseBase64DataUrl(asset.dataUrl);
      images.push({
        id: asset.id,
        role: mapCardRoleToRefImageRole(sel.role),
        label: sel.displayCode ? `카드 ${sel.displayCode} 원본` : card.title,
        mimeType: parsed.mimeType,
        base64: parsed.base64,
        sourceCardTitle: card.title,
      });
    } catch {
      missingCount += 1;
    }
  }

  // 2) 별도 첨부 레퍼런스 이미지 수집
  for (const ref of params.attachedRefs) {
    if (images.length >= MAX_REMIX_REFERENCE_IMAGES) {
      truncatedCount += 1;
      continue;
    }

    const asset = await params.store.getAsset(ref.id);
    if (!asset?.dataUrl) {
      missingCount += 1;
      continue;
    }

    try {
      const parsed = parseBase64DataUrl(asset.dataUrl);
      images.push({
        id: ref.id,
        role: ref.role,
        ...(ref.label ? { label: ref.label } : {}),
        mimeType: parsed.mimeType,
        base64: parsed.base64,
      });
    } catch {
      missingCount += 1;
    }
  }

  return { images, missingCount, truncatedCount };
}
