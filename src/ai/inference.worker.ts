/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import { parseSelectedTagsCsv } from '../shared/csv-parser';
import type {
  ExecutionBackend,
  LoadedModelInfo,
  ModelSourceKind,
  PreprocessProfile,
  SelectedTagEntry,
  TagItem,
} from '../shared/types';
import {
  applySigmoidIfNeeded,
  computeLetterboxRect,
  PREPROCESS_CONFIGS,
  preprocessRgbaToTensor,
  type TensorLayout,
} from './preprocess';

export type WorkerRequest =
  | {
      id: number;
      type: 'LOAD_MODEL';
      wasmBaseUrl: string;
      modelId: string;
      label: string;
      source: ModelSourceKind;
      preprocess: PreprocessProfile;
      preferredBackend: ExecutionBackend;
      modelBytes: ArrayBuffer;
      tagsCsv: string;
    }
  | {
      id: number;
      type: 'RUN_INFERENCE';
      imageDataUrl: string;
      minStoreThreshold?: number;
    }
  | {
      id: number;
      type: 'UNLOAD_MODEL';
    };

export type WorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'MODEL_LOADED';
      info: LoadedModelInfo;
      warning?: string;
    }
  | {
      id: number;
      ok: true;
      type: 'INFERENCE_RESULT';
      tags: TagItem[];
      elapsedMs: number;
      backend: 'webgpu' | 'wasm';
    }
  | {
      id: number;
      ok: true;
      type: 'UNLOADED';
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

let currentSession: ort.InferenceSession | null = null;
let currentTags: SelectedTagEntry[] = [];
let currentInfo: LoadedModelInfo | null = null;
let currentLayout: TensorLayout = 'nhwc';
let currentInputName = '';
let currentOutputName = '';

// 모든 워커 요청을 직렬화해 동시 세션 생성·해제·추론 경합과 메모리 누수를 방지한다.
let taskQueue: Promise<void> = Promise.resolve();

async function canUseWebGpu(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (!nav.gpu) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function detectInputLayout(
  session: ort.InferenceSession,
  inputName: string,
  fallback: TensorLayout,
): TensorLayout {
  try {
    const metaList = (
      session as unknown as {
        inputMetadata?: Array<{ name?: string; shape?: Array<number | string> }>;
      }
    ).inputMetadata;
    const meta = metaList?.find((m) => m.name === inputName) ?? metaList?.[0];
    const shape = meta?.shape;
    if (Array.isArray(shape) && shape.length === 4) {
      if (shape[1] === 3 && shape[3] !== 3) return 'nchw';
      if (shape[3] === 3 && shape[1] !== 3) return 'nhwc';
    }
  } catch {
    // 메타데이터 미지원 환경은 프리셋 기본값 사용
  }
  return fallback;
}

async function releaseSession(session: ort.InferenceSession | null): Promise<void> {
  if (!session) return;
  try {
    await session.release();
  } catch {
    // 해제 실패 무시
  }
}

async function handleLoadModel(
  req: Extract<WorkerRequest, { type: 'LOAD_MODEL' }>,
): Promise<WorkerResponse> {
  // 1) 기존 세션을 해제하기 전에 CSV 파싱·검증을 먼저 수행 (실패 시 기존 세션 유지)
  const tags = parseSelectedTagsCsv(req.tagsCsv);
  if (tags.length === 0) {
    return {
      id: req.id,
      ok: false,
      error: 'selected_tags.csv에서 유효한 태그를 파싱하지 못했습니다.',
    };
  }

  // MV3 확장 환경에서 로컬 WASM 경로 강제 지정 + 비-COOP/COEP 스레드 안전 설정
  // 무해한 ORT WebGPU shape 노드 CPU 배치 경고([W:onnxruntime:])가 chrome://extensions 오류로 잡히지 않도록 error 이상만 출력
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmPaths = req.wasmBaseUrl;
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 2)
    : 1;

  const modelUint8 = new Uint8Array(req.modelBytes);
  const byteLength = modelUint8.byteLength;

  let backend: 'webgpu' | 'wasm' = 'wasm';
  let warning: string | undefined;
  let newSession: ort.InferenceSession | null = null;

  const tryWebGpu =
    req.preferredBackend === 'webgpu' ||
    (req.preferredBackend === 'auto' && (await canUseWebGpu()));

  if (tryWebGpu) {
    try {
      newSession = await ort.InferenceSession.create(modelUint8, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
        logSeverityLevel: 3,
      });
      backend = 'webgpu';
    } catch (gpuErr) {
      const msg = gpuErr instanceof Error ? gpuErr.message : String(gpuErr);
      if (req.preferredBackend === 'webgpu') {
        warning = `WebGPU 초기화 실패로 WASM(CPU)으로 자동 전환했습니다 (${msg})`;
      } else {
        warning = `WebGPU 폴백 → WASM(CPU) 사용 (${msg})`;
      }
    }
  }

  if (!newSession) {
    newSession = await ort.InferenceSession.create(modelUint8, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      logSeverityLevel: 3,
    });
    backend = 'wasm';
  }

  const inputName = newSession.inputNames[0];
  const outputName = newSession.outputNames[0];
  if (!inputName || !outputName) {
    await releaseSession(newSession);
    return {
      id: req.id,
      ok: false,
      error: 'ONNX 모델의 입출력 텐서 이름을 찾을 수 없습니다.',
    };
  }

  // 2) 새 세션이 완전히 준비된 뒤에만 이전 세션을 교체·해제 (실패 시 기존 상태 보전)
  const previousSession = currentSession;
  const cfg = PREPROCESS_CONFIGS[req.preprocess];
  currentSession = newSession;
  currentTags = tags;
  currentInputName = inputName;
  currentOutputName = outputName;
  currentLayout = detectInputLayout(newSession, inputName, cfg.defaultLayout);
  currentInfo = {
    id: req.modelId,
    label: req.label,
    source: req.source,
    backend,
    preprocess: req.preprocess,
    tagCount: tags.length,
    byteLength,
  };

  await releaseSession(previousSession);

  return {
    id: req.id,
    ok: true,
    type: 'MODEL_LOADED',
    info: currentInfo,
    warning,
  };
}

async function decodeImageToRgba(
  dataUrl: string,
  targetSize: number,
): Promise<Uint8ClampedArray> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(targetSize, targetSize);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('OffscreenCanvas 2D 컨텍스트를 생성할 수 없습니다.');
    }
    // WD14 표준: 흰색(#FFFFFF) 배경에 비율 유지 중앙 패딩
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const rect = computeLetterboxRect(bitmap.width, bitmap.height, targetSize);
    ctx.drawImage(bitmap, rect.dx, rect.dy, rect.dw, rect.dh);
    return ctx.getImageData(0, 0, targetSize, targetSize).data;
  } finally {
    bitmap.close();
  }
}

async function handleRunInference(
  req: Extract<WorkerRequest, { type: 'RUN_INFERENCE' }>,
): Promise<WorkerResponse> {
  if (!currentSession || !currentInfo) {
    return {
      id: req.id,
      ok: false,
      error: '먼저 태거 모델을 로드해 주세요.',
    };
  }

  const t0 = performance.now();
  const cfg = PREPROCESS_CONFIGS[currentInfo.preprocess];
  const rgba = await decodeImageToRgba(req.imageDataUrl, cfg.size);
  const { data, dims } = preprocessRgbaToTensor(
    rgba,
    cfg.size,
    currentInfo.preprocess,
    currentLayout,
  );

  const inputTensor = new ort.Tensor('float32', data, dims);
  let outTensor: ort.Tensor | undefined;
  try {
    const outputs = await currentSession.run({ [currentInputName]: inputTensor });
    outTensor = outputs[currentOutputName];
    if (!outTensor) {
      return {
        id: req.id,
        ok: false,
        error: '추론 결과 텐서를 읽을 수 없습니다.',
      };
    }

    const rawData =
      outTensor.data instanceof Float32Array
        ? outTensor.data
        : Float32Array.from(outTensor.data as Iterable<number>);

    // 모델 출력 클래스 수와 CSV 태그 행 수가 다르면 잘못된 태그 오매핑을 방지하기 위해 오류 반환
    if (rawData.length !== currentTags.length) {
      return {
        id: req.id,
        ok: false,
        error: `모델 출력 클래스 수(${rawData.length})와 selected_tags.csv 항목 수(${currentTags.length})가 일치하지 않습니다. 짝이 맞는 CSV 파일을 사용해 주세요.`,
      };
    }

    const probs = applySigmoidIfNeeded(rawData);
    const minCut = req.minStoreThreshold ?? 0.05;
    const tags: TagItem[] = [];

    for (let i = 0; i < probs.length; i++) {
      const score = probs[i];
      const entry = currentTags[i];
      if (entry.category === 'rating' || score >= minCut) {
        tags.push({
          name: entry.name,
          category: entry.category,
          confidence: score,
          source: 'ai',
        });
      }
    }

    return {
      id: req.id,
      ok: true,
      type: 'INFERENCE_RESULT',
      tags,
      elapsedMs: Math.round(performance.now() - t0),
      backend: currentInfo.backend,
    };
  } finally {
    inputTensor.dispose();
    outTensor?.dispose();
  }
}

async function processRequest(req: WorkerRequest): Promise<void> {
  try {
    switch (req.type) {
      case 'LOAD_MODEL': {
        const res = await handleLoadModel(req);
        self.postMessage(res);
        return;
      }
      case 'RUN_INFERENCE': {
        const res = await handleRunInference(req);
        self.postMessage(res);
        return;
      }
      case 'UNLOAD_MODEL': {
        await releaseSession(currentSession);
        currentSession = null;
        currentTags = [];
        currentInfo = null;
        self.postMessage({ id: req.id, ok: true, type: 'UNLOADED' } satisfies WorkerResponse);
        return;
      }
    }
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerResponse);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  taskQueue = taskQueue.then(() => processRequest(req));
};
