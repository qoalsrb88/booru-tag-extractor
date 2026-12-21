import type { PreprocessProfile } from '../shared/types';

export type TensorLayout = 'nhwc' | 'nchw';

export interface LetterboxRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface PreprocessConfig {
  size: number;
  channelOrder: 'bgr' | 'rgb';
  normalize: 'none-255' | 'imagenet';
  defaultLayout: TensorLayout;
}

export const PREPROCESS_CONFIGS: Record<PreprocessProfile, PreprocessConfig> = {
  'wd14-bgr-448': {
    size: 448,
    channelOrder: 'bgr',
    normalize: 'none-255',
    defaultLayout: 'nhwc',
  },
  'imagenet-rgb-448': {
    size: 448,
    channelOrder: 'rgb',
    normalize: 'imagenet',
    defaultLayout: 'nchw',
  },
  'imagenet-rgb-512': {
    size: 512,
    channelOrder: 'rgb',
    normalize: 'imagenet',
    defaultLayout: 'nchw',
  },
};

const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

/**
 * 원본 이미지를 정사각형(targetSize x targetSize) 안에 비율 유지로 중앙 배치할 좌표 계산
 * (WD14 표준: 남은 여백은 흰색 #FFFFFF 패딩)
 */
export function computeLetterboxRect(
  srcWidth: number,
  srcHeight: number,
  targetSize: number,
): LetterboxRect {
  if (srcWidth <= 0 || srcHeight <= 0 || targetSize <= 0) {
    return { dx: 0, dy: 0, dw: targetSize, dh: targetSize };
  }
  const scale = targetSize / Math.max(srcWidth, srcHeight);
  const dw = Math.max(1, Math.round(srcWidth * scale));
  const dh = Math.max(1, Math.round(srcHeight * scale));
  const dx = Math.floor((targetSize - dw) / 2);
  const dy = Math.floor((targetSize - dh) / 2);
  return { dx, dy, dw, dh };
}

/**
 * RGBA 픽셀 버퍼(이미 targetSize x targetSize로 흰색 패딩된 상태)를
 * ONNX 모델 입력용 Float32Array 텐서로 변환한다.
 */
export function preprocessRgbaToTensor(
  rgba: Uint8ClampedArray,
  size: number,
  profile: PreprocessProfile,
  layoutOverride?: TensorLayout,
): { data: Float32Array; dims: [number, number, number, number] } {
  const cfg = PREPROCESS_CONFIGS[profile];
  const layout = layoutOverride ?? cfg.defaultLayout;
  const pixelCount = size * size;
  if (rgba.length < pixelCount * 4) {
    throw new Error(
      `RGBA 버퍼 크기가 부족합니다. 기대: ${pixelCount * 4}, 실제: ${rgba.length}`,
    );
  }

  const out = new Float32Array(pixelCount * 3);

  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4;
    const alpha = rgba[p + 3] / 255;

    // 투명 픽셀이 남아 있더라도 흰색(255) 배경에 합성
    const r = rgba[p] * alpha + 255 * (1 - alpha);
    const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
    const b = rgba[p + 2] * alpha + 255 * (1 - alpha);

    let c0: number;
    let c1: number;
    let c2: number;

    if (cfg.channelOrder === 'bgr') {
      c0 = b;
      c1 = g;
      c2 = r;
    } else {
      c0 = r;
      c1 = g;
      c2 = b;
    }

    if (cfg.normalize === 'imagenet') {
      c0 = (c0 / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
      c1 = (c1 / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
      c2 = (c2 / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
    }

    if (layout === 'nhwc') {
      const dst = i * 3;
      out[dst] = c0;
      out[dst + 1] = c1;
      out[dst + 2] = c2;
    } else {
      out[i] = c0;
      out[pixelCount + i] = c1;
      out[pixelCount * 2 + i] = c2;
    }
  }

  const dims: [number, number, number, number] =
    layout === 'nhwc' ? [1, size, size, 3] : [1, 3, size, size];
  return { data: out, dims };
}

/**
 * 출력 텐서가 이미 [0, 1] 확률이면 그대로 반환하고,
 * raw logits(음수 또는 >1 포함)로 판단되면 sigmoid를 적용한다.
 */
export function applySigmoidIfNeeded(values: Float32Array): Float32Array {
  let looksLikeLogits = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v < -1e-4 || v > 1 + 1e-4) {
      looksLikeLogits = true;
      break;
    }
  }
  if (!looksLikeLogits) return values;

  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const x = values[i];
    out[i] = x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
  }
  return out;
}
