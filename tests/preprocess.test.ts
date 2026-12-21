import { describe, expect, it } from 'vitest';
import {
  applySigmoidIfNeeded,
  computeLetterboxRect,
  preprocessRgbaToTensor,
} from '../src/ai/preprocess';

describe('WD14 및 ImageNet 이미지 전처리', () => {
  it('비율 유지 정사각형 중앙 패딩(letterbox) 좌표를 계산한다', () => {
    // 가로가 긴 이미지 (800x400 -> 448x224, y offset 112)
    expect(computeLetterboxRect(800, 400, 448)).toEqual({
      dx: 0,
      dy: 112,
      dw: 448,
      dh: 224,
    });
    // 세로가 긴 이미지 (400x800 -> 224x448, x offset 112)
    expect(computeLetterboxRect(400, 800, 448)).toEqual({
      dx: 112,
      dy: 0,
      dw: 224,
      dh: 448,
    });
  });

  it('WD14 전처리는 NHWC [1,H,W,3], BGR 순서, 0~255 범위, 알파 흰색 합성을 수행한다', () => {
    // 2x2 RGBA 픽셀:
    // (0,0): 빨강 (200, 50, 10, 255) -> BGR = [10, 50, 200]
    // (1,0): 완전 투명 (0, 0, 0, 0) -> 흰색 합성 [255, 255, 255]
    // (0,1): 반투명 검정 (0, 0, 0, 128) -> ~127.0
    // (1,1): 파랑 (10, 20, 240, 255) -> BGR = [240, 20, 10]
    const rgba = new Uint8ClampedArray([
      200, 50, 10, 255,
      0, 0, 0, 0,
      0, 0, 0, 128,
      10, 20, 240, 255,
    ]);

    const { data, dims } = preprocessRgbaToTensor(rgba, 2, 'wd14-bgr-448');
    expect(dims).toEqual([1, 2, 2, 3]);
    expect(Array.from(data.slice(0, 3))).toEqual([10, 50, 200]);
    expect(Array.from(data.slice(3, 6))).toEqual([255, 255, 255]);
    expect(data[6]).toBeCloseTo(127, 0);
    expect(Array.from(data.slice(9, 12))).toEqual([240, 20, 10]);
  });

  it('ImageNet RGB 프로필은 NCHW [1,3,H,W] 및 평균/표준편차 정규화를 수행한다', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255]);
    const { data, dims } = preprocessRgbaToTensor(rgba, 1, 'imagenet-rgb-448');
    expect(dims).toEqual([1, 3, 1, 1]);
    expect(data[0]).toBeCloseTo((1 - 0.485) / 0.229, 4);
    expect(data[1]).toBeCloseTo((0 - 0.456) / 0.224, 4);
    expect(data[2]).toBeCloseTo((0 - 0.406) / 0.225, 4);
  });

  it('출력이 이미 [0,1] 확률이면 유지하고 logits이면 sigmoid를 적용한다', () => {
    const probs = new Float32Array([0.1, 0.5, 0.95]);
    expect(applySigmoidIfNeeded(probs)).toBe(probs);

    const logits = new Float32Array([-2, 0, 2]);
    const out = applySigmoidIfNeeded(logits);
    expect(out[0]).toBeCloseTo(1 / (1 + Math.exp(2)), 5);
    expect(out[1]).toBeCloseTo(0.5, 5);
    expect(out[2]).toBeCloseTo(1 / (1 + Math.exp(-2)), 5);
  });
});
