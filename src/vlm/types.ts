import { VLM_WEIGHT_DEFAULT } from '../shared/constants';
import type { ExtractionPresetId } from '../shared/types';

export type VlmProviderId =
  | 'gemini'
  | 'openai'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'custom';

export type VlmStyle = 'phrases' | 'sentences';
export type VlmDepth = 'concise' | 'standard' | 'detailed';
export type VlmMaxDimension = 768 | 1024 | 1536;
export type VlmReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export type VlmDetailCategory =
  | 'appearance'
  | 'outfit'
  | 'pose'
  | 'expression'
  | 'lighting'
  | 'background'
  | 'object'
  | 'style'
  | 'general';

export interface VlmDetailItem {
  id: string;
  category: VlmDetailCategory;
  text: string;
  /** 자연스러운 한국어 번역 (VLM 동시 수신 또는 온디맨드 번역으로 채워짐) */
  ko?: string;
}

export interface VlmProviderMeta {
  id: VlmProviderId;
  label: string;
  shortLabel: string;
  kind: 'cloud' | 'local' | 'custom';
  apiFormat: 'gemini' | 'openai-compatible';
  defaultBaseUrl: string;
  defaultModel: string;
  modelPlaceholder: string;
  requiresApiKey: boolean;
  description: string;
}

export interface VlmProviderProfile {
  baseUrl: string;
  model: string;
}

/** 일반 VLM 설정 (API 키 미포함, chrome.storage.local의 VLM_SETTINGS에 저장) */
export interface VlmSettings {
  activeProvider: VlmProviderId;
  profiles: Record<VlmProviderId, VlmProviderProfile>;
  style: VlmStyle;
  depth: VlmDepth;
  maxDimension: VlmMaxDimension;
  reasoningEffort: VlmReasoningEffort;
  /** V5 보강 블록 전체 가중치 (0.1~2.0, 0.1 단위, 기본값 1.0 = 가중치 구문 미적용) */
  weight: number;
  /** V5 보강 생성 시 JSON에 한국어 번역(ko)을 함께 수신할지 여부 (기본값: true) */
  includeKorean: boolean;
  customInstruction: string;
}

/** 프로바이더별 API 키 전용 저장소 (chrome.storage.local의 VLM_SECRETS에만 격리 저장) */
export type VlmSecrets = Partial<Record<VlmProviderId, string>>;

export interface VlmEnrichRequest {
  imageDataUrl: string;
  anchorTags: readonly string[];
  extractionPreset: ExtractionPresetId;
  includeDesignProps: boolean;
  providerOverride?: VlmProviderId;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface VlmEnrichResult {
  items: VlmDetailItem[];
  provider: VlmProviderId;
  model: string;
  style: VlmStyle;
  depth: VlmDepth;
  extractionPreset: ExtractionPresetId;
  elapsedMs: number;
  fromCache?: boolean;
  fallbackParsed?: boolean;
  preparedWidth?: number;
  preparedHeight?: number;
}

export type VlmErrorCode =
  | 'refusal'
  | 'auth'
  | 'network'
  | 'rate_limit'
  | 'invalid_config'
  | 'invalid_response'
  | 'aborted'
  | 'server';

export class VlmError extends Error {
  readonly code: VlmErrorCode;
  readonly status?: number;
  readonly provider?: VlmProviderId;

  constructor(
    code: VlmErrorCode,
    message: string,
    opts?: { status?: number; provider?: VlmProviderId; cause?: unknown },
  ) {
    super(message);
    this.name = 'VlmError';
    this.code = code;
    this.status = opts?.status;
    this.provider = opts?.provider;
    if (opts?.cause !== undefined) {
      (this as { cause?: unknown }).cause = opts.cause;
    }
  }
}

export const VLM_PROVIDER_ORDER: readonly VlmProviderId[] = [
  'gemini',
  'openai',
  'openrouter',
  'ollama',
  'lmstudio',
  'custom',
] as const;

export const VLM_PROVIDER_METAS: Record<VlmProviderId, VlmProviderMeta> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini (클라우드)',
    shortLabel: 'Gemini',
    kind: 'cloud',
    apiFormat: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    modelPlaceholder: '예: gemini-2.5-flash',
    requiresApiKey: true,
    description: '빠르고 저렴한 공식 Gemini 비전 API (Structured Output 지원)',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (클라우드)',
    shortLabel: 'OpenAI',
    kind: 'cloud',
    apiFormat: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    modelPlaceholder: '예: gpt-4o-mini, gpt-4.1-mini',
    requiresApiKey: true,
    description: 'OpenAI 공식 비전 Chat Completions API',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (클라우드)',
    shortLabel: 'OpenRouter',
    kind: 'cloud',
    apiFormat: 'openai-compatible',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    modelPlaceholder: '예: google/gemini-2.5-flash, qwen/qwen2.5-vl-72b-instruct',
    requiresApiKey: true,
    description: '단일 키로 다양한 비전 모델(Gemini·Qwen-VL·Claude 등)을 전환 호출',
  },
  ollama: {
    id: 'ollama',
    label: '로컬 Ollama (무료 · 비검열)',
    shortLabel: 'Ollama',
    kind: 'local',
    apiFormat: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    modelPlaceholder: '예: qwen2.5vl:7b, llama3.2-vision',
    requiresApiKey: false,
    description: '내 PC Ollama 서버에 직접 연결 (API 키 불필요 · 안전 필터 없음)',
  },
  lmstudio: {
    id: 'lmstudio',
    label: '로컬 LM Studio (무료 · 비검열)',
    shortLabel: 'LM Studio',
    kind: 'local',
    apiFormat: 'openai-compatible',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: '',
    modelPlaceholder: '예: qwen2.5-vl-7b-instruct (모델 목록에서 선택 가능)',
    requiresApiKey: false,
    description: 'LM Studio 로컬 서버(OpenAI 호환)에 직접 연결',
  },
  custom: {
    id: 'custom',
    label: '커스텀 OpenAI 호환 엔드포인트',
    shortLabel: 'Custom',
    kind: 'custom',
    apiFormat: 'openai-compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    modelPlaceholder: '모델 ID 입력',
    requiresApiKey: false,
    description: 'vLLM · llama.cpp · 사설 게이트웨이 등 OpenAI 호환 API',
  },
};

export const VLM_DETAIL_CATEGORY_LABELS: Record<VlmDetailCategory, string> = {
  appearance: '외형',
  outfit: '의상·재질',
  pose: '포즈·구도',
  expression: '표정·시선',
  lighting: '조명·색감',
  background: '배경',
  object: '소품',
  style: '질감·연출',
  general: '디테일',
};

export const VLM_DETAIL_CATEGORY_RGB: Record<VlmDetailCategory, string> = {
  appearance: '132, 204, 22',
  outfit: '20, 184, 166',
  pose: '59, 130, 246',
  expression: '236, 72, 153',
  lighting: '245, 158, 11',
  background: '16, 185, 129',
  object: '249, 115, 22',
  style: '168, 85, 247',
  general: '56, 189, 248',
};

export const VLM_PREVIEW_RGB = '192, 132, 252';

export const DEFAULT_VLM_SETTINGS: VlmSettings = {
  activeProvider: 'gemini',
  profiles: {
    gemini: {
      baseUrl: VLM_PROVIDER_METAS.gemini.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.gemini.defaultModel,
    },
    openai: {
      baseUrl: VLM_PROVIDER_METAS.openai.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.openai.defaultModel,
    },
    openrouter: {
      baseUrl: VLM_PROVIDER_METAS.openrouter.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.openrouter.defaultModel,
    },
    ollama: {
      baseUrl: VLM_PROVIDER_METAS.ollama.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.ollama.defaultModel,
    },
    lmstudio: {
      baseUrl: VLM_PROVIDER_METAS.lmstudio.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.lmstudio.defaultModel,
    },
    custom: {
      baseUrl: VLM_PROVIDER_METAS.custom.defaultBaseUrl,
      model: VLM_PROVIDER_METAS.custom.defaultModel,
    },
  },
  style: 'phrases',
  depth: 'standard',
  maxDimension: 1024,
  reasoningEffort: 'auto',
  weight: VLM_WEIGHT_DEFAULT,
  includeKorean: true,
  customInstruction: '',
};
