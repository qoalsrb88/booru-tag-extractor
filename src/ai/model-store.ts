import { DEFAULT_SETTINGS } from '../shared/constants';
import type { ModelPreset, ModelSourceKind } from '../shared/types';

const OPFS_ROOT_DIR = 'booru-tagger-models';

export interface LoadedModelPayload {
  id: string;
  label: string;
  source: ModelSourceKind;
  modelBytes: ArrayBuffer;
  tagsCsv: string;
}

export interface DownloadProgress {
  phase: 'tags' | 'model' | 'saving';
  loaded: number;
  total: number;
  percent: number | null;
}

export interface PresetAvailability {
  presetId: string;
  bundled: boolean;
  cached: boolean;
  cachedBytes?: number;
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_ROOT_DIR, { create: true });
  } catch {
    return null;
  }
}

async function getPresetOpfsDir(
  presetId: string,
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  const root = await getOpfsRoot();
  if (!root) return null;
  try {
    return await root.getDirectoryHandle(presetId, { create });
  } catch {
    return null;
  }
}

/**
 * 프리셋별 동봉 후보 경로 목록을 반환한다.
 * 루트 models/model.onnx 폴백은 기본 프리셋(wd-swinv2-tagger-v3)에만 허용해
 * 다른 프리셋 선택 시 잘못된 모델이 가로채지 않도록 방지한다.
 */
export function getBundledCandidatePaths(
  presetId: string,
): Array<{ modelPath: string; tagsPath: string }> {
  const list = [
    {
      modelPath: `models/${presetId}/model.onnx`,
      tagsPath: `models/${presetId}/selected_tags.csv`,
    },
  ];
  if (presetId === DEFAULT_SETTINGS.selectedPresetId) {
    list.push({
      modelPath: 'models/model.onnx',
      tagsPath: 'models/selected_tags.csv',
    });
  }
  return list;
}

/**
 * 1순위: 확장 폴더 내 dist/models/<presetId>/ (기본 프리셋은 dist/models/ 폴백 포함) 동봉 파일 확인
 */
export async function probeBundledModel(
  presetId: string,
): Promise<{ modelUrl: string; tagsUrl: string } | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return null;

  const candidates = getBundledCandidatePaths(presetId).map((c) => ({
    modelUrl: chrome.runtime.getURL(c.modelPath),
    tagsUrl: chrome.runtime.getURL(c.tagsPath),
  }));

  for (const cand of candidates) {
    try {
      const tagsRes = await fetch(cand.tagsUrl);
      if (!tagsRes.ok) continue;
      const modelRes = await fetch(cand.modelUrl, { method: 'HEAD' }).catch(() => null);
      if (modelRes?.ok) {
        return cand;
      }
      const probeRes = await fetch(cand.modelUrl, {
        headers: { Range: 'bytes=0-0' },
      }).catch(() => null);
      if (probeRes?.ok) {
        await probeRes.body?.cancel();
        return cand;
      }
    } catch {
      // 다음 후보 계속 탐색
    }
  }

  return null;
}

export async function loadBundledModel(
  preset: ModelPreset,
): Promise<LoadedModelPayload | null> {
  const found = await probeBundledModel(preset.id);
  if (!found) return null;

  const [tagsRes, modelRes] = await Promise.all([
    fetch(found.tagsUrl),
    fetch(found.modelUrl),
  ]);
  if (!tagsRes.ok || !modelRes.ok) return null;

  const [tagsCsv, modelBytes] = await Promise.all([
    tagsRes.text(),
    modelRes.arrayBuffer(),
  ]);

  return {
    id: preset.id,
    label: `${preset.label} (동봉)`,
    source: 'bundled',
    modelBytes,
    tagsCsv,
  };
}

/**
 * 2순위: OPFS 영구 캐시 확인·로드·저장·정리
 */
export async function getCachedPresetInfo(
  presetId: string,
): Promise<{ cached: boolean; byteLength?: number }> {
  const dir = await getPresetOpfsDir(presetId, false);
  if (!dir) return { cached: false };
  try {
    await dir.getFileHandle('ready.json');
    const modelHandle = await dir.getFileHandle('model.onnx');
    const modelFile = await modelHandle.getFile();
    await dir.getFileHandle('selected_tags.csv');
    if (modelFile.size === 0) return { cached: false };
    return { cached: true, byteLength: modelFile.size };
  } catch {
    return { cached: false };
  }
}

export async function loadCachedModel(
  preset: ModelPreset,
): Promise<LoadedModelPayload | null> {
  const info = await getCachedPresetInfo(preset.id);
  if (!info.cached) return null;

  const dir = await getPresetOpfsDir(preset.id, false);
  if (!dir) return null;

  const [modelHandle, tagsHandle] = await Promise.all([
    dir.getFileHandle('model.onnx'),
    dir.getFileHandle('selected_tags.csv'),
  ]);
  const [modelFile, tagsFile] = await Promise.all([
    modelHandle.getFile(),
    tagsHandle.getFile(),
  ]);
  const [modelBytes, tagsCsv] = await Promise.all([
    modelFile.arrayBuffer(),
    tagsFile.text(),
  ]);

  return {
    id: preset.id,
    label: preset.label,
    source: 'opfs',
    modelBytes,
    tagsCsv,
  };
}

async function writeOpfsFile(
  dir: FileSystemDirectoryHandle,
  filename: string,
  data: BlobPart,
): Promise<void> {
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => undefined);
    throw err;
  }
}

export async function downloadAndCachePreset(
  preset: ModelPreset,
  onProgress?: (progress: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<LoadedModelPayload> {
  // 1) selected_tags.csv 다운로드
  onProgress?.({ phase: 'tags', loaded: 0, total: 0, percent: 0 });
  const tagsRes = await fetch(preset.tagsUrl, { signal });
  if (!tagsRes.ok) {
    throw new Error(`태그 CSV 다운로드 실패: HTTP ${tagsRes.status}`);
  }
  const tagsCsv = await tagsRes.text();

  // 2) model.onnx 스트리밍 다운로드
  const modelRes = await fetch(preset.modelUrl, { signal });
  if (!modelRes.ok) {
    throw new Error(`ONNX 모델 다운로드 실패: HTTP ${modelRes.status}`);
  }

  const total = Number.parseInt(modelRes.headers.get('content-length') ?? '0', 10) || 0;
  let loaded = 0;

  // OPFS 지원 환경에서는 청크를 디스크로 직접 스트리밍해 메모리 피크(2x)를 방지
  // 단, 저장 용량 부족 등 OPFS 쓰기 오류 시에는 취소(AbortError)가 아니면 메모리 폴백으로 복구한다.
  const dir = await getPresetOpfsDir(preset.id, true);
  if (dir && modelRes.body) {
    let writable: FileSystemWritableFileStream | null = null;
    const reader = modelRes.body.getReader();
    let opfsFailed = false;

    try {
      await dir.removeEntry('ready.json').catch(() => undefined);
      const modelHandle = await dir.getFileHandle('model.onnx', { create: true });
      writable = await modelHandle.createWritable();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        try {
          await writable.write(value);
        } catch (writeErr) {
          if (signal?.aborted || (writeErr instanceof DOMException && writeErr.name === 'AbortError')) {
            throw writeErr;
          }
          console.warn('OPFS 스트리밍 쓰기 실패 — 메모리 폴백으로 전환합니다:', writeErr);
          opfsFailed = true;
          await writable.abort().catch(() => undefined);
          writable = null;
          await reader.cancel().catch(() => undefined);
          break;
        }

        loaded += value.byteLength;
        onProgress?.({
          phase: 'model',
          loaded,
          total,
          percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null,
        });
      }

      if (!opfsFailed && writable) {
        onProgress?.({ phase: 'saving', loaded, total: loaded, percent: 100 });
        await writable.close();
        writable = null;
        await writeOpfsFile(dir, 'selected_tags.csv', tagsCsv);
        await writeOpfsFile(
          dir,
          'ready.json',
          JSON.stringify({
            id: preset.id,
            byteLength: loaded,
            savedAt: new Date().toISOString(),
          }),
        );

        const savedFile = await modelHandle.getFile();
        const modelBytes = await savedFile.arrayBuffer();
        return {
          id: preset.id,
          label: preset.label,
          source: 'opfs',
          modelBytes,
          tagsCsv,
        };
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      if (writable) await writable.abort().catch(() => undefined);
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      console.warn('OPFS 저장 실패 — 메모리 다운로드 폴백으로 재시도합니다:', err);
    }

    // OPFS 쓰기 실패 시 메모리 전용 다운로드로 복구 (현재 세션 추론 보장)
    const retryRes = await fetch(preset.modelUrl, { signal });
    if (!retryRes.ok) {
      throw new Error(`ONNX 모델 메모리 폴백 다운로드 실패: HTTP ${retryRes.status}`);
    }
    const retryBytes = await retryRes.arrayBuffer();
    onProgress?.({
      phase: 'model',
      loaded: retryBytes.byteLength,
      total: retryBytes.byteLength,
      percent: 100,
    });
    return {
      id: preset.id,
      label: preset.label,
      source: 'local',
      modelBytes: retryBytes,
      tagsCsv,
    };
  }

  // OPFS 미지원 환경 폴백: 메모리 스트리밍
  let modelBytes: ArrayBuffer;
  if (modelRes.body) {
    const reader = modelRes.body.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.({
          phase: 'model',
          loaded,
          total,
          percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null,
        });
      }
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    modelBytes = merged.buffer;
  } else {
    modelBytes = await modelRes.arrayBuffer();
    loaded = modelBytes.byteLength;
    onProgress?.({ phase: 'model', loaded, total: loaded, percent: 100 });
  }

  return {
    id: preset.id,
    label: preset.label,
    source: 'opfs',
    modelBytes,
    tagsCsv,
  };
}

export async function deleteCachedPreset(presetId: string): Promise<void> {
  const root = await getOpfsRoot();
  if (!root) return;
  try {
    await root.removeEntry(presetId, { recursive: true });
  } catch {
    // 존재하지 않으면 무시
  }
}

export async function inspectAllPresets(
  presets: readonly ModelPreset[],
): Promise<PresetAvailability[]> {
  return Promise.all(
    presets.map(async (preset) => {
      const [bundled, cachedInfo] = await Promise.all([
        probeBundledModel(preset.id),
        getCachedPresetInfo(preset.id),
      ]);
      return {
        presetId: preset.id,
        bundled: Boolean(bundled),
        cached: cachedInfo.cached,
        cachedBytes: cachedInfo.byteLength,
      };
    }),
  );
}

/**
 * 3순위: 사용자가 직접 선택한 로컬 .onnx + .csv 파일 읽기
 */
export async function readLocalModelFiles(
  onnxFile: File,
  csvFile: File,
): Promise<LoadedModelPayload> {
  const [modelBytes, tagsCsv] = await Promise.all([
    onnxFile.arrayBuffer(),
    csvFile.text(),
  ]);
  return {
    id: `local:${onnxFile.name}`,
    label: onnxFile.name.replace(/\.onnx$/i, ''),
    source: 'local',
    modelBytes,
    tagsCsv,
  };
}
