import type {
  BooruExtractResult,
  ExecutionBackend,
  PendingAction,
  ScannedImage,
  TagCategory,
  TagClassificationMap,
  TagItem,
} from './types';

export interface ClassifyTagInput {
  name: string;
  category: TagCategory;
}

// Side Panel <-> Service Worker <-> Content Script 메시지 계약
export type RuntimeMessage =
  | { type: 'PING' }
  | { type: 'EXTRACT_BOORU' }
  | { type: 'SCAN_PAGE_IMAGES' }
  | { type: 'CAPTURE_IMG_AS_DATA_URL'; imageUrl: string }
  | { type: 'CAPTURE_CANVAS_AS_DATA_URL'; canvasToken: string }
  | { type: 'REQUEST_CANVAS_CAPTURE'; canvasToken: string; tabId?: number }
  | { type: 'SHOW_TOAST'; text: string }
  | { type: 'FETCH_IMAGE_DATA_URL'; imageUrl: string; pageUrl?: string }
  | { type: 'GET_ACTIVE_TAB_INFO' }
  | { type: 'INSPECT_ACTIVE_TAB' }
  | { type: 'REQUEST_PAGE_SCAN'; tabId?: number }
  | { type: 'CONSUME_PENDING_ACTION'; windowId?: number }
  | { type: 'PENDING_ACTION_READY'; action: PendingAction }
  | { type: 'ACTIVE_TAB_CHANGED'; tabId: number; windowId: number; url: string }
  | { type: 'CLASSIFY_TAGS'; tags: ClassifyTagInput[] }
  | {
      type: 'OFFSCREEN_INFER_IMAGE';
      target: 'offscreen';
      dataUrl: string;
      presetId: string;
      preferredBackend: ExecutionBackend;
    }
  | {
      type: 'OFFSCREEN_COPY_TEXT';
      target: 'offscreen';
      text: string;
    }
  | {
      type: 'PANEL_QUICK_INFER';
      target: 'sidepanel';
      windowId: number;
      dataUrl: string;
      presetId: string;
      preferredBackend: ExecutionBackend;
    };

export type QuickInferErrorCode = 'MODEL_NOT_READY' | 'BUSY' | 'INFER_FAILED';

export interface QuickInferResponse {
  ok: boolean;
  tags?: TagItem[];
  elapsedMs?: number;
  backend?: 'webgpu' | 'wasm';
  code?: QuickInferErrorCode;
  error?: string;
}

export interface OffscreenCopyResponse {
  ok: boolean;
  error?: string;
}

export interface ClassifyTagsResponse {
  ok: boolean;
  packLoaded: boolean;
  classifications: TagClassificationMap;
  error?: string;
}

export interface ActiveTabInfoResponse {
  ok: boolean;
  tabId?: number;
  url?: string;
  title?: string;
  error?: string;
}

export interface InspectTabResponse {
  ok: boolean;
  tabId?: number;
  url?: string;
  booru?: BooruExtractResult | null;
  error?: string;
}

export interface ScanImagesResponse {
  ok: boolean;
  tabId?: number;
  url?: string;
  images: ScannedImage[];
  error?: string;
}

export interface FetchImageResponse {
  ok: boolean;
  dataUrl?: string;
  mimeType?: string;
  error?: string;
}
