import { VlmError, type VlmMaxDimension } from './types';

export interface PreparedVlmImage {
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  originalBytes: number;
  preparedBytes: number;
}

const DATA_URL_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/;

export function parseBase64DataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = dataUrl.trim().match(DATA_URL_RE);
  if (!match) {
    throw new VlmError('invalid_config', '지원하지 않는 이미지 데이터 형식입니다.');
  }
  const mimeType = match[1].toLowerCase();
  if (!mimeType.startsWith('image/')) {
    throw new VlmError('invalid_config', `이미지가 아닌 데이터 형식입니다: ${mimeType}`);
  }
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64) {
    throw new VlmError('invalid_config', '이미지 데이터가 비어 있습니다.');
  }
  return { mimeType, base64 };
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) {
    return { width: maxDimension, height: maxDimension };
  }
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxDimension) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function hasCanvas2dSupport(): boolean {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const c = new OffscreenCanvas(1, 1);
      if (c.getContext('2d')) return true;
    } catch {
      // fall through
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const c = document.createElement('canvas');
      if (typeof c.getContext === 'function' && c.getContext('2d')) return true;
    } catch {
      // fall through
    }
  }
  return false;
}

async function decodeImageSource(
  dataUrl: string,
): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void } | null> {
  if (!hasCanvas2dSupport()) {
    return null;
  }

  if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      // SVG data URL 등 createImageBitmap 미지원 형식은 Image 엘리먼트로 폴백
    }
  }

  if (typeof Image !== 'undefined') {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const node = new Image();
        const timer = setTimeout(() => {
          node.onload = null;
          node.onerror = null;
          reject(new Error('이미지 디코딩 시간 초과'));
        }, 2500);
        node.onload = () => {
          clearTimeout(timer);
          resolve(node);
        };
        node.onerror = () => {
          clearTimeout(timer);
          reject(new Error('이미지 디코딩 실패'));
        };
        node.src = dataUrl;
      });
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width > 0 && height > 0) {
        return { source: img, width, height };
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * VLM API 전송 전 이미지를 장변 maxDimension 이하 JPEG(q=0.85)로 축소·압축한다.
 * 실제 2D Canvas 지원 브라우저에서는 디코딩/재인코딩 실패 시 원본 무제한 전송을 차단하고 오류를 던진다.
 * 2D Canvas 미지원 테스트 환경(Node/happy-dom)에서만 원본 base64로 폴백한다.
 */
export async function prepareImageForVlm(
  dataUrl: string,
  maxDimension: VlmMaxDimension = 1024,
  quality = 0.85,
): Promise<PreparedVlmImage> {
  const raw = parseBase64DataUrl(dataUrl);
  const originalBytes = estimateBase64Bytes(raw.base64);

  if (!hasCanvas2dSupport()) {
    return {
      base64: raw.base64,
      mimeType: raw.mimeType,
      width: 0,
      height: 0,
      originalBytes,
      preparedBytes: originalBytes,
    };
  }

  const decoded = await decodeImageSource(dataUrl);
  if (!decoded) {
    throw new VlmError(
      'invalid_config',
      '이미지를 디코딩하지 못해 전송을 중단했습니다. 지원되는 이미지 형식인지 확인해 주세요.',
    );
  }

  try {
    const { width, height } = computeScaledDimensions(
      decoded.width,
      decoded.height,
      maxDimension,
    );

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        // 투명 PNG가 검은 배경으로 변색되지 않도록 흰색으로 채운 뒤 합성
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(decoded.source, 0, 0, width, height);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
        const buf = new Uint8Array(await blob.arrayBuffer());
        if (buf.byteLength > 0) {
          return {
            base64: uint8ToBase64(buf),
            mimeType: 'image/jpeg',
            width,
            height,
            originalBytes,
            preparedBytes: buf.byteLength,
          };
        }
      }
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(decoded.source, 0, 0, width, height);
        const outUrl = canvas.toDataURL('image/jpeg', quality);
        const parsed = parseBase64DataUrl(outUrl);
        return {
          base64: parsed.base64,
          mimeType: parsed.mimeType,
          width,
          height,
          originalBytes,
          preparedBytes: estimateBase64Bytes(parsed.base64),
        };
      }
    }

    throw new VlmError(
      'invalid_config',
      '이미지 리사이징·JPEG 인코딩에 실패해 전송을 중단했습니다.',
    );
  } finally {
    decoded.close?.();
  }
}
