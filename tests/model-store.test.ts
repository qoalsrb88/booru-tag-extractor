import { describe, expect, it } from 'vitest';
import { getBundledCandidatePaths } from '../src/ai/model-store';

describe('포터블 동봉 모델 경로 매칭', () => {
  it('기본 프리셋(wd-swinv2-tagger-v3)은 전용 폴더와 루트 models/ 폴백을 모두 검사한다', () => {
    expect(getBundledCandidatePaths('wd-swinv2-tagger-v3')).toEqual([
      {
        modelPath: 'models/wd-swinv2-tagger-v3/model.onnx',
        tagsPath: 'models/wd-swinv2-tagger-v3/selected_tags.csv',
      },
      {
        modelPath: 'models/model.onnx',
        tagsPath: 'models/selected_tags.csv',
      },
    ]);
  });

  it('다른 프리셋은 루트 models/model.onnx에 가로채이지 않도록 자기 전용 폴더만 검사한다', () => {
    expect(getBundledCandidatePaths('wd-vit-tagger-v3')).toEqual([
      {
        modelPath: 'models/wd-vit-tagger-v3/model.onnx',
        tagsPath: 'models/wd-vit-tagger-v3/selected_tags.csv',
      },
    ]);
    expect(getBundledCandidatePaths('wd-convnext-tagger-v3')).toEqual([
      {
        modelPath: 'models/wd-convnext-tagger-v3/model.onnx',
        tagsPath: 'models/wd-convnext-tagger-v3/selected_tags.csv',
      },
    ]);
  });
});
