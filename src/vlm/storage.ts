import { STORAGE_KEYS } from '../shared/constants';
import { normalizeVlmWeight } from '../shared/tag-format';
import {
  DEFAULT_VLM_SETTINGS,
  VLM_PROVIDER_METAS,
  VLM_PROVIDER_ORDER,
  type VlmDepth,
  type VlmMaxDimension,
  type VlmProviderId,
  type VlmProviderProfile,
  type VlmReasoningEffort,
  type VlmSecrets,
  type VlmSettings,
  type VlmStyle,
} from './types';

function isValidProviderId(value: unknown): value is VlmProviderId {
  return typeof value === 'string' && (VLM_PROVIDER_ORDER as readonly string[]).includes(value);
}

function isValidStyle(value: unknown): value is VlmStyle {
  return value === 'phrases' || value === 'sentences';
}

function isValidDepth(value: unknown): value is VlmDepth {
  return value === 'concise' || value === 'standard' || value === 'detailed';
}

function isValidMaxDimension(value: unknown): value is VlmMaxDimension {
  return value === 768 || value === 1024 || value === 1536;
}

function isValidReasoningEffort(value: unknown): value is VlmReasoningEffort {
  return value === 'auto' || value === 'low' || value === 'medium' || value === 'high';
}

/** http/https 스킴 및 기본 형식 검증. 쿼리·프래그먼트·자격증명 URL은 차단한다. */
export function normalizeVlmBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // 빈 구분자("...?", "...#")도 URL.search/hash는 빈 문자열이 되므로 원문에서 직접 차단한다.
  if (trimmed.includes('?') || trimmed.includes('#')) {
    return null;
  }
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  if (!withoutTrailingSlash) return null;
  try {
    const parsed = new URL(withoutTrailingSlash);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.search || parsed.hash) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function isLoopbackUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

export function isInsecureRemoteHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' && !isLoopbackUrl(raw);
  } catch {
    return false;
  }
}

export function mergeVlmSettings(raw: Partial<VlmSettings> | undefined): VlmSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_VLM_SETTINGS);
  }

  const profiles = {} as Record<VlmProviderId, VlmProviderProfile>;
  for (const id of VLM_PROVIDER_ORDER) {
    const fallback = DEFAULT_VLM_SETTINGS.profiles[id];
    const incoming = raw.profiles?.[id];
    profiles[id] = {
      baseUrl: typeof incoming?.baseUrl === 'string' ? incoming.baseUrl.trim() : fallback.baseUrl,
      model: typeof incoming?.model === 'string' ? incoming.model.trim() : fallback.model,
    };
  }

  return {
    activeProvider: isValidProviderId(raw.activeProvider)
      ? raw.activeProvider
      : DEFAULT_VLM_SETTINGS.activeProvider,
    profiles,
    style: isValidStyle(raw.style) ? raw.style : DEFAULT_VLM_SETTINGS.style,
    depth: isValidDepth(raw.depth) ? raw.depth : DEFAULT_VLM_SETTINGS.depth,
    maxDimension: isValidMaxDimension(raw.maxDimension)
      ? raw.maxDimension
      : DEFAULT_VLM_SETTINGS.maxDimension,
    reasoningEffort: isValidReasoningEffort(raw.reasoningEffort)
      ? raw.reasoningEffort
      : DEFAULT_VLM_SETTINGS.reasoningEffort,
    weight: normalizeVlmWeight(raw.weight),
    includeKorean:
      typeof raw.includeKorean === 'boolean'
        ? raw.includeKorean
        : DEFAULT_VLM_SETTINGS.includeKorean,
    customInstruction:
      typeof raw.customInstruction === 'string' ? raw.customInstruction.slice(0, 600) : '',
  };
}

export function mergeVlmSecrets(raw: VlmSecrets | undefined): VlmSecrets {
  if (!raw || typeof raw !== 'object') return {};
  const cleaned: VlmSecrets = {};
  for (const id of VLM_PROVIDER_ORDER) {
    const val = raw[id];
    if (typeof val === 'string' && val.trim()) {
      cleaned[id] = val.trim();
    }
  }
  return cleaned;
}

export async function loadVlmSettings(): Promise<VlmSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return structuredClone(DEFAULT_VLM_SETTINGS);
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.VLM_SETTINGS);
  return mergeVlmSettings(result[STORAGE_KEYS.VLM_SETTINGS] as Partial<VlmSettings> | undefined);
}

let vlmWriteChain: Promise<void> = Promise.resolve();

function enqueueVlmWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = vlmWriteChain.then(task, task);
  vlmWriteChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function saveVlmSettings(settings: VlmSettings): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const sanitized = mergeVlmSettings(settings);
  await enqueueVlmWrite(() =>
    chrome.storage.local.set({
      [STORAGE_KEYS.VLM_SETTINGS]: sanitized,
    }),
  );
}

export async function loadVlmSecrets(): Promise<VlmSecrets> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return {};
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.VLM_SECRETS);
  return mergeVlmSecrets(result[STORAGE_KEYS.VLM_SECRETS] as VlmSecrets | undefined);
}

export async function saveVlmSecrets(secrets: VlmSecrets): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const sanitized = mergeVlmSecrets(secrets);
  await enqueueVlmWrite(() =>
    chrome.storage.local.set({
      [STORAGE_KEYS.VLM_SECRETS]: sanitized,
    }),
  );
}

/** VLM 일반 설정과 API 키를 단일 chrome.storage.local.set 호출로 원자 저장한다. */
export async function saveVlmSettingsAndSecrets(
  settings: VlmSettings,
  secrets: VlmSecrets,
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const sanitizedSettings = mergeVlmSettings(settings);
  const sanitizedSecrets = mergeVlmSecrets(secrets);
  await enqueueVlmWrite(() =>
    chrome.storage.local.set({
      [STORAGE_KEYS.VLM_SETTINGS]: sanitizedSettings,
      [STORAGE_KEYS.VLM_SECRETS]: sanitizedSecrets,
    }),
  );
}

/**
 * 다중 창 환경에서 다른 창이 변경한 profiles/secrets를 덮어쓰지 않도록
 * 최신 저장값을 다시 읽어 일반 옵션 필드만 직렬 병합해 저장한다.
 */
export async function patchVlmPreferences(
  patch: Partial<
    Pick<
      VlmSettings,
      | 'activeProvider'
      | 'style'
      | 'depth'
      | 'maxDimension'
      | 'reasoningEffort'
      | 'weight'
      | 'includeKorean'
      | 'customInstruction'
    >
  >,
): Promise<VlmSettings> {
  return enqueueVlmWrite(async () => {
    const latest = await loadVlmSettings();
    const next = mergeVlmSettings({
      ...latest,
      ...patch,
      profiles: latest.profiles,
    });
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.VLM_SETTINGS]: next,
      });
    }
    return next;
  });
}

/**
 * 특정 프로바이더 1건의 URL·모델·API 키와 추가 지시문만 최신 저장값에 직렬 병합해
 * 단일 chrome.storage.local.set() 호출로 원자 저장한다.
 */
export async function saveVlmProviderAtomic(params: {
  providerId: VlmProviderId;
  profile: VlmProviderProfile;
  apiKey?: string;
  customInstruction?: string;
}): Promise<{ settings: VlmSettings; secrets: VlmSecrets }> {
  return enqueueVlmWrite(async () => {
    const [latestSettings, latestSecrets] = await Promise.all([
      loadVlmSettings(),
      loadVlmSecrets(),
    ]);
    const nextSettings = mergeVlmSettings({
      ...latestSettings,
      activeProvider: params.providerId,
      ...(params.customInstruction !== undefined
        ? { customInstruction: params.customInstruction }
        : {}),
      profiles: {
        ...latestSettings.profiles,
        [params.providerId]: {
          baseUrl: params.profile.baseUrl.trim(),
          model: params.profile.model.trim(),
        },
      },
    });
    const nextSecrets: VlmSecrets = { ...latestSecrets };
    const trimmedKey = (params.apiKey ?? '').trim();
    if (trimmedKey) {
      nextSecrets[params.providerId] = trimmedKey;
    } else {
      delete nextSecrets[params.providerId];
    }
    const sanitizedSecrets = mergeVlmSecrets(nextSecrets);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.VLM_SETTINGS]: nextSettings,
        [STORAGE_KEYS.VLM_SECRETS]: sanitizedSecrets,
      });
    }
    return { settings: nextSettings, secrets: sanitizedSecrets };
  });
}

export function isProviderConfigured(
  providerId: VlmProviderId,
  settings: VlmSettings,
  secrets: VlmSecrets,
): boolean {
  const meta = VLM_PROVIDER_METAS[providerId];
  const profile = settings.profiles[providerId];
  if (!profile) return false;
  if (!normalizeVlmBaseUrl(profile.baseUrl)) return false;
  if (!profile.model.trim()) return false;
  if (meta.requiresApiKey && !(secrets[providerId] ?? '').trim()) {
    return false;
  }
  return true;
}

/** 클라우드 안전 필터 거절 시 재시도할 수 있는 실제 로컬(루프백) 백엔드 후보를 찾는다. */
export function findConfiguredLocalFallbackProvider(
  currentProvider: VlmProviderId,
  settings: VlmSettings,
  secrets: VlmSecrets,
): VlmProviderId | null {
  const currentUrl = settings.profiles[currentProvider]?.baseUrl ?? '';
  if (isLoopbackUrl(currentUrl)) return null;

  const candidates: VlmProviderId[] = ['ollama', 'lmstudio', 'custom'];
  for (const id of candidates) {
    if (id === currentProvider) continue;
    const url = settings.profiles[id]?.baseUrl ?? '';
    if (!isLoopbackUrl(url)) continue;
    if (isProviderConfigured(id, settings, secrets)) {
      return id;
    }
  }
  return null;
}
