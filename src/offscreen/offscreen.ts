// MV3 Offscreen Document: 사이드 패널이 닫혀 있을 때 백그라운드 AI 추론 및 클립보드 복사를 전담한다.
// 마지막 작업 완료 후 3분(IDLE_CLOSE_MS) 동안 요청이 없으면 ONNX 세션을 해제하고 스스로 닫아 VRAM/RAM을 반환한다.
import { loadBundledModel, loadCachedModel } from '../ai/model-store';
import { InferenceWorkerClient } from '../ai/worker-client';
import { MODEL_PRESETS } from '../shared/constants';
import type {
  OffscreenCopyResponse,
  QuickInferResponse,
  RuntimeMessage,
} from '../shared/messages';
import type { ExecutionBackend, LoadedModelInfo } from '../shared/types';

const IDLE_CLOSE_MS = 3 * 60 * 1000;

const workerClient = new InferenceWorkerClient();
let loadedModel: LoadedModelInfo | null = null;
let loadedPreferredBackend: ExecutionBackend | null = null;
let activeModelLoadPromise: Promise<{
  ok: boolean;
  error?: string;
  code?: 'MODEL_NOT_READY' | 'INFER_FAILED';
}> | null = null;
let activeTaskCount = 0;
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
let inferenceChain: Promise<unknown> = Promise.resolve();

function clearIdleTimer(): void {
  if (idleCloseTimer !== null) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

function scheduleIdleClose(): void {
  clearIdleTimer();
  if (activeTaskCount > 0) return;
  idleCloseTimer = setTimeout(() => {
    if (activeTaskCount > 0) return;
    // 언로드도 inferenceChain에 직렬화하고 loadedModel을 먼저 비워 유휴 종료-새 요청 경합을 방지한다.
    inferenceChain = inferenceChain
      .then(async () => {
        if (activeTaskCount > 0) return;
        const hadModel = loadedModel !== null;
        loadedModel = null;
        loadedPreferredBackend = null;
        if (hadModel) {
          try {
            await workerClient.unloadModel();
          } catch {
            // 종료 직전 언로드 실패 무시
          }
        }
        if (activeTaskCount === 0) {
          workerClient.terminate();
          window.close();
        }
      })
      .catch(() => {});
  }, IDLE_CLOSE_MS);
}

function resolveModelPreset(presetId: string) {
  return MODEL_PRESETS.find((p) => p.id === presetId) ?? MODEL_PRESETS[0];
}

async function ensureModelLoaded(
  presetId: string,
  preferredBackend: ExecutionBackend,
): Promise<{ ok: boolean; error?: string; code?: 'MODEL_NOT_READY' | 'INFER_FAILED' }> {
  const preset = resolveModelPreset(presetId);

  if (activeModelLoadPromise) {
    await activeModelLoadPromise;
  }

  if (
    loadedModel &&
    loadedModel.id === preset.id &&
    loadedPreferredBackend === preferredBackend
  ) {
    return { ok: true };
  }

  const job = (async (): Promise<{
    ok: boolean;
    error?: string;
    code?: 'MODEL_NOT_READY' | 'INFER_FAILED';
  }> => {
    try {
      let payload = await loadBundledModel(preset);
      if (!payload) {
        payload = await loadCachedModel(preset);
      }
      if (!payload) {
        return {
          ok: false,
          code: 'MODEL_NOT_READY',
          error: `AI 모델(${preset.label})이 아직 준비되지 않았습니다. 사이드 패널의 [모델 · 설정] 탭에서 1회 다운로드하거나 models/ 폴더에 동봉해 주세요.`,
        };
      }

      const { info } = await workerClient.loadModel({
        modelId: payload.id,
        label: payload.label,
        source: payload.source,
        preprocess: preset.preprocess,
        preferredBackend,
        modelBytes: payload.modelBytes,
        tagsCsv: payload.tagsCsv,
      });
      loadedModel = info;
      loadedPreferredBackend = preferredBackend;
      return { ok: true };
    } catch (err) {
      loadedModel = null;
      loadedPreferredBackend = null;
      return {
        ok: false,
        code: 'INFER_FAILED',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      activeModelLoadPromise = null;
    }
  })();

  activeModelLoadPromise = job;
  return job;
}

async function handleOffscreenInfer(
  dataUrl: string,
  presetId: string,
  preferredBackend: ExecutionBackend,
): Promise<QuickInferResponse> {
  // 워커 추론·모델 교체를 직렬화해 동시 우클릭 시에도 상태 일관성을 보장한다.
  const run = inferenceChain.then(async (): Promise<QuickInferResponse> => {
    const loadRes = await ensureModelLoaded(presetId, preferredBackend);
    if (!loadRes.ok) {
      return {
        ok: false,
        code: loadRes.code ?? 'INFER_FAILED',
        error: loadRes.error,
      };
    }

    try {
      const result = await workerClient.runInference(dataUrl, 0.05);
      return {
        ok: true,
        tags: result.tags,
        elapsedMs: result.elapsedMs,
        backend: result.backend,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 이미지 입력/디코딩 오류가 아닌 워커 크래시·세션 소실·GPU 오류일 때만 세션을 초기화한다.
      const isInputDecodeError = /image|bitmap|decode|canvas|dataurl|이미지를/i.test(msg);
      if (!isInputDecodeError) {
        loadedModel = null;
        loadedPreferredBackend = null;
        try {
          await workerClient.unloadModel();
        } catch {
          workerClient.terminate();
        }
      }
      return {
        ok: false,
        code: 'INFER_FAILED',
        error: msg,
      };
    }
  });

  inferenceChain = run.catch(() => {});
  return run;
}

async function handleOffscreenCopy(text: string): Promise<OffscreenCopyResponse> {
  const buffer = document.getElementById('clipboard-buffer') as HTMLTextAreaElement | null;
  if (buffer) {
    buffer.value = text;
    buffer.focus();
    buffer.select();
    buffer.setSelectionRange(0, text.length);
    try {
      const ok = document.execCommand('copy');
      buffer.value = '';
      if (ok) return { ok: true };
    } catch {
      buffer.value = '';
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '클립보드 복사에 실패했습니다.',
      };
    }
  }

  return { ok: false, error: '클립보드에 쓸 수 없습니다.' };
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  // 보안 경계: 웹페이지 Content Script(sender.tab 존재)나 외부 확장에서 온 요청은 차단한다.
  if (sender.tab || (sender.id && sender.id !== chrome.runtime.id)) {
    return false;
  }
  if (!('target' in message) || message.target !== 'offscreen') {
    return false;
  }

  activeTaskCount += 1;
  clearIdleTimer();

  void (async () => {
    try {
      if (message.type === 'OFFSCREEN_INFER_IMAGE') {
        const res = await handleOffscreenInfer(
          message.dataUrl,
          message.presetId,
          message.preferredBackend,
        );
        sendResponse(res);
        return;
      }

      if (message.type === 'OFFSCREEN_COPY_TEXT') {
        const res = await handleOffscreenCopy(message.text);
        sendResponse(res);
        return;
      }

      sendResponse({ ok: false, error: '지원하지 않는 Offscreen 메시지입니다.' });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      activeTaskCount = Math.max(0, activeTaskCount - 1);
      scheduleIdleClose();
    }
  })();

  return true;
});

scheduleIdleClose();
