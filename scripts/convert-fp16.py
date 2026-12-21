#!/usr/bin/env python3
"""
WD14 등 ONNX 태거 모델을 FP16으로 경량화하는 선택 보조 스크립트.
용량을 약 절반(예: 446MB -> ~223MB)으로 줄여 포터블 배포·브라우저 로딩 속도를 개선한다.

필요 패키지:
  pip install onnx onnxconverter-common

사용 예:
  python scripts/convert-fp16.py model.onnx dist/models/wd-swinv2-tagger-v3/model.onnx
"""

import argparse
from pathlib import Path
import sys


def main() -> int:
    parser = argparse.ArgumentParser(
        description="ONNX 태거 모델을 FP16으로 변환 (입출력 float32 유지로 브라우저 호환성 확보)"
    )
    parser.add_argument("input_onnx", type=Path, help="원본 FP32 model.onnx 경로")
    parser.add_argument("output_onnx", type=Path, help="저장할 FP16 model.onnx 경로")
    args = parser.parse_args()

    if not args.input_onnx.is_file():
        print(f"오류: 입력 파일이 없습니다: {args.input_onnx}", file=sys.stderr)
        return 1

    try:
        import onnx
        from onnxconverter_common import float16
    except ImportError:
        print(
            "필요한 패키지가 설치되어 있지 않습니다.\n"
            "다음 명령으로 설치하세요:\n"
            "  pip install onnx onnxconverter-common",
            file=sys.stderr,
        )
        return 2

    print(f"로딩 중: {args.input_onnx} ({args.input_onnx.stat().st_size / (1024 * 1024):.1f} MB)")
    model = onnx.load(str(args.input_onnx))

    # keep_io_types=True: 브라우저 전처리/후처리(Float32Array)와 그대로 호환
    model_fp16 = float16.convert_float_to_float16(
        model,
        keep_io_types=True,
        disable_shape_infer=False,
    )

    args.output_onnx.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model_fp16, str(args.output_onnx))
    out_mb = args.output_onnx.stat().st_size / (1024 * 1024)
    print(f"완료: {args.output_onnx} ({out_mb:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
