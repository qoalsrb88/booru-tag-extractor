import type {
  ExecutionBackend,
  LoadedModelInfo,
  ModelSourceKind,
  PreprocessProfile,
  TagItem,
} from '../shared/types';
import type { WorkerRequest, WorkerResponse } from './inference.worker';

interface PendingCall {
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
}

export class InferenceWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const workerUrl =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('ai/inference.worker.js')
        : '../ai/inference.worker.js';

    const worker = new Worker(workerUrl, { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const res = ev.data;
      const call = this.pending.get(res.id);
      if (!call) return;
      this.pending.delete(res.id);
      call.resolve(res);
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || '추론 워커에서 치명적 오류가 발생했습니다.');
      for (const call of this.pending.values()) {
        call.reject(err);
      }
      this.pending.clear();
      this.worker?.terminate();
      this.worker = null;
    };
    this.worker = worker;
    return worker;
  }

  private call(req: WorkerRequest, transfer: Transferable[] = []): Promise<WorkerResponse> {
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(req.id, { resolve, reject });
      worker.postMessage(req, transfer);
    });
  }

  async loadModel(params: {
    modelId: string;
    label: string;
    source: ModelSourceKind;
    preprocess: PreprocessProfile;
    preferredBackend: ExecutionBackend;
    modelBytes: ArrayBuffer;
    tagsCsv: string;
  }): Promise<{ info: LoadedModelInfo; warning?: string }> {
    const id = this.nextId++;
    const wasmBaseUrl =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('ort/')
        : '/ort/';

    const res = await this.call(
      {
        id,
        type: 'LOAD_MODEL',
        wasmBaseUrl,
        ...params,
      },
      [params.modelBytes],
    );

    if (!res.ok) {
      throw new Error(res.error);
    }
    if (res.type !== 'MODEL_LOADED') {
      throw new Error('예기치 않은 워커 응답 유형입니다.');
    }
    return { info: res.info, warning: res.warning };
  }

  async runInference(
    imageDataUrl: string,
    minStoreThreshold = 0.05,
  ): Promise<{ tags: TagItem[]; elapsedMs: number; backend: 'webgpu' | 'wasm' }> {
    const id = this.nextId++;
    const res = await this.call({
      id,
      type: 'RUN_INFERENCE',
      imageDataUrl,
      minStoreThreshold,
    });
    if (!res.ok) {
      throw new Error(res.error);
    }
    if (res.type !== 'INFERENCE_RESULT') {
      throw new Error('예기치 않은 추론 응답 유형입니다.');
    }
    return { tags: res.tags, elapsedMs: res.elapsedMs, backend: res.backend };
  }

  async unloadModel(): Promise<void> {
    if (!this.worker) return;
    const id = this.nextId++;
    await this.call({ id, type: 'UNLOAD_MODEL' });
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}
