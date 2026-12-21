// 컨텍스트 메뉴 '태그 바로 복사' 스마트 하이브리드 오케스트레이션 (순수 주입형 모듈)
// 1) Booru 포스트 메인 이미지 -> 원본 Booru 태그로 즉시 복사
// 2) 일반 웹 이미지 -> 열려 있는 사이드 패널 모델 재사용 우선 -> 없으면 Offscreen 백그라운드 AI 추론
// 3) 현재 설정(프리셋·+ 소품·무기·NAI/로컬 문법·임계값·블랙리스트) 100% 반영 후 클립보드 복사
import { getPresetLabel } from './presets';
import { buildCopyText, filterTagsForCopy } from './tag-format';
import type { QuickInferErrorCode, QuickInferResponse } from './messages';
import type {
  BooruExtractResult,
  FormatSettings,
  TagClassificationMap,
  TagItem,
} from './types';

const EMPTY_DISABLED_SET: ReadonlySet<string> = new Set<string>();

export interface ContextQuickCopyRequest {
  imageUrl: string;
  pageUrl?: string;
}

export interface ContextQuickCopyDeps {
  loadSettings: () => Promise<FormatSettings>;
  tryExtractBooruPost: () => Promise<BooruExtractResult | null>;
  fetchImageDataUrl: (imageUrl: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  inferViaSidePanel: (
    dataUrl: string,
    settings: FormatSettings,
  ) => Promise<QuickInferResponse | null>;
  inferViaOffscreen: (
    dataUrl: string,
    settings: FormatSettings,
  ) => Promise<QuickInferResponse>;
  classifyTags: (
    tags: readonly TagItem[],
  ) => Promise<{ packLoaded: boolean; classifications: TagClassificationMap }>;
  copyText: (text: string) => Promise<{ ok: boolean; error?: string }>;
  onProgress?: (text: string) => Promise<void> | void;
  /** 연속 우클릭 시 오래된 요청이 최신 클립보드를 덮어쓰지 않도록 확인하는 세대 가드 */
  isStale?: () => boolean;
}

export interface ContextQuickCopyOutcome {
  ok: boolean;
  stale?: boolean;
  copiedCount: number;
  copiedText?: string;
  origin?: 'booru' | 'sidepanel-ai' | 'offscreen-ai';
  presetLabel: string;
  packFallback?: boolean;
  badgeText: string;
  badgeColor: string;
  toastText: string;
  code?: QuickInferErrorCode | 'FETCH_FAILED' | 'EMPTY_RESULT' | 'COPY_FAILED' | 'STALE';
}

function urlBasename(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const seg = u.pathname.split('/').filter(Boolean).pop() ?? '';
    return seg.toLowerCase();
  } catch {
    return '';
  }
}

function sameOriginAndFilename(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    if (ua.href === ub.href) return true;
    const baseA = urlBasename(a);
    const baseB = urlBasename(b);
    if (!baseA || !baseB || baseA !== baseB) return false;
    // CDN 도메인(예: cdn.donmai.us) 또는 같은 루트 호스트의 샘플/원본 파일명 일치
    return ua.hostname === ub.hostname;
  } catch {
    return false;
  }
}

/** 우클릭한 이미지 URL이 현재 Booru 포스트의 메인/프리뷰 이미지와 일치하는지 판별한다. */
export function isSameBooruPostImageUrl(
  srcUrl: string,
  booru: Pick<BooruExtractResult, 'imageUrl' | 'previewUrl'>,
): boolean {
  if (!srcUrl || srcUrl.startsWith('data:')) return false;
  const candidates = [booru.imageUrl, booru.previewUrl].filter(
    (u): u is string => typeof u === 'string' && u.length > 0,
  );
  return candidates.some((cand) => sameOriginAndFilename(srcUrl, cand));
}

export const CONTEXT_MENU_IDS = {
  QUICK_COPY_IMAGE: 'booru-tagger-quick-copy-image',
  TAG_IMAGE: 'booru-tagger-extract-image',
  SCAN_PAGE: 'booru-tagger-scan-page',
} as const;

export interface ContextMenuSpec {
  id: string;
  title: string;
  contexts: ['image' | 'page', ...('image' | 'page')[]];
}

export function buildContextMenuQuickCopyTitle(settings: Pick<FormatSettings, 'extractionPreset'>): string {
  return `태그 바로 복사 (${getPresetLabel(settings.extractionPreset)})`;
}

/**
 * 현재 설정에 따라 등록할 우클릭 컨텍스트 메뉴 항목 목록을 생성한다.
 * - Chrome은 같은 컨텍스트('image')에 1개만 매칭될 때 메인 뎁스(1단계)에 바로 표시한다.
 */
export function buildContextMenuSpecs(
  settings: Pick<FormatSettings, 'extractionPreset' | 'imageContextMenuMode'>,
): ContextMenuSpec[] {
  const mode = settings.imageContextMenuMode;
  const specs: ContextMenuSpec[] = [];

  if (mode === 'quick-copy' || mode === 'both') {
    specs.push({
      id: CONTEXT_MENU_IDS.QUICK_COPY_IMAGE,
      title: buildContextMenuQuickCopyTitle(settings),
      contexts: ['image'],
    });
  }
  if (mode === 'sidepanel' || mode === 'both') {
    specs.push({
      id: CONTEXT_MENU_IDS.TAG_IMAGE,
      title: '사이드 패널에서 상세 추출',
      contexts: ['image'],
    });
  }
  specs.push({
    id: CONTEXT_MENU_IDS.SCAN_PAGE,
    title: '이 페이지 이미지 스캔',
    contexts: ['page'],
  });

  return specs;
}

export async function executeContextQuickCopy(
  req: ContextQuickCopyRequest,
  deps: ContextQuickCopyDeps,
): Promise<ContextQuickCopyOutcome> {
  const settings = await deps.loadSettings();
  const basePresetLabel = getPresetLabel(settings.extractionPreset);

  let rawTags: TagItem[] = [];
  let origin: 'booru' | 'sidepanel-ai' | 'offscreen-ai' = 'offscreen-ai';
  let elapsedMs: number | undefined;
  let backend: 'webgpu' | 'wasm' | undefined;

  const makeStaleOutcome = (): ContextQuickCopyOutcome => ({
    ok: false,
    stale: true,
    copiedCount: 0,
    presetLabel: basePresetLabel,
    badgeText: '',
    badgeColor: '',
    toastText: '',
    code: 'STALE',
  });

  // 1) Booru 포스트 페이지에서 메인 이미지를 우클릭했다면 원본 태그로 즉시 처리
  const booru = await deps.tryExtractBooruPost().catch(() => null);
  if (deps.isStale?.()) return makeStaleOutcome();
  if (booru && booru.tags.length > 0 && isSameBooruPostImageUrl(req.imageUrl, booru)) {
    rawTags = booru.tags;
    origin = 'booru';
  } else {
    await deps.onProgress?.(`AI 태그 분석 중… (${basePresetLabel})`);
    if (deps.isStale?.()) return makeStaleOutcome();

    const fetched = await deps.fetchImageDataUrl(req.imageUrl);
    if (deps.isStale?.()) return makeStaleOutcome();
    if (!fetched.ok || !fetched.dataUrl) {
      return {
        ok: false,
        copiedCount: 0,
        presetLabel: basePresetLabel,
        badgeText: 'ERR',
        badgeColor: '#dc2626',
        toastText: `이미지를 가져오지 못했습니다: ${fetched.error || '네트워크 오류'}`,
        code: 'FETCH_FAILED',
      };
    }

    // 2) 열려 있는 사이드 패널에 모델이 이미 로드되어 있으면 재사용 (VRAM 2중 점유 방지)
    let inferRes = await deps.inferViaSidePanel(fetched.dataUrl, settings).catch(() => null);
    if (deps.isStale?.()) return makeStaleOutcome();
    if (inferRes?.ok && Array.isArray(inferRes.tags)) {
      rawTags = inferRes.tags;
      origin = 'sidepanel-ai';
      elapsedMs = inferRes.elapsedMs;
      backend = inferRes.backend;
    } else {
      // 3) 사이드 패널이 닫혀 있거나 모델 미로드/바쁨이면 Offscreen 백그라운드 추론
      inferRes = await deps.inferViaOffscreen(fetched.dataUrl, settings);
      if (deps.isStale?.()) return makeStaleOutcome();
      if (!inferRes.ok || !Array.isArray(inferRes.tags)) {
        const isNotReady = inferRes.code === 'MODEL_NOT_READY';
        return {
          ok: false,
          copiedCount: 0,
          presetLabel: basePresetLabel,
          badgeText: isNotReady ? '모델' : 'ERR',
          badgeColor: isNotReady ? '#d97706' : '#dc2626',
          toastText:
            inferRes.error ||
            (isNotReady
              ? 'AI 모델이 아직 설치되지 않았습니다. 사이드 패널의 [모델 · 설정]에서 1회 다운로드해 주세요.'
              : 'AI 태그 추론에 실패했습니다.'),
          code: inferRes.code ?? 'INFER_FAILED',
        };
      }
      rawTags = inferRes.tags;
      origin = 'offscreen-ai';
      elapsedMs = inferRes.elapsedMs;
      backend = inferRes.backend;
    }
  }

  // 4) TagOrganizer 시맨틱 분류 + 현재 프리셋/포맷/블랙리스트 적용
  let classifications: TagClassificationMap | undefined;
  let packAvailable = false;
  if (settings.extractionPreset !== 'raw-all') {
    const cls = await deps.classifyTags(rawTags);
    if (deps.isStale?.()) return makeStaleOutcome();
    packAvailable = cls.packLoaded;
    classifications = cls.packLoaded ? cls.classifications : undefined;
  }

  const filterOpts =
    settings.extractionPreset === 'raw-all'
      ? undefined
      : { classifications, packAvailable };

  const filtered = filterTagsForCopy(rawTags, settings, EMPTY_DISABLED_SET, filterOpts);
  const copyText = buildCopyText(rawTags, settings, EMPTY_DISABLED_SET, filterOpts);
  const packFallback = settings.extractionPreset !== 'raw-all' && !packAvailable;
  const displayPresetLabel = packFallback ? `${basePresetLabel} (폴백)` : basePresetLabel;

  if (!copyText || filtered.length === 0) {
    return {
      ok: false,
      copiedCount: 0,
      origin,
      presetLabel: displayPresetLabel,
      packFallback,
      badgeText: '0',
      badgeColor: '#d97706',
      toastText: `'${displayPresetLabel}' 프리셋으로 추출된 태그가 없습니다.`,
      code: 'EMPTY_RESULT',
    };
  }

  // 5) 클립보드 복사 직전 최신 요청 여부를 다시 검증해 stale 덮어쓰기 차단
  if (deps.isStale?.()) return makeStaleOutcome();
  const copyRes = await deps.copyText(copyText);
  if (!copyRes.ok) {
    return {
      ok: false,
      copiedCount: 0,
      origin,
      presetLabel: displayPresetLabel,
      packFallback,
      badgeText: 'ERR',
      badgeColor: '#dc2626',
      toastText: `클립보드 복사 실패: ${copyRes.error || '접근 오류'}`,
      code: 'COPY_FAILED',
    };
  }

  const metaSuffix =
    origin === 'booru'
      ? '원본'
      : backend && elapsedMs !== undefined
        ? `${backend.toUpperCase()} ${elapsedMs}ms`
        : 'AI';

  return {
    ok: true,
    copiedCount: filtered.length,
    copiedText: copyText,
    origin,
    presetLabel: displayPresetLabel,
    packFallback,
    badgeText: String(filtered.length),
    badgeColor: '#16a34a',
    toastText: `✓ ${filtered.length}개 태그 복사됨 · ${displayPresetLabel} (${metaSuffix})`,
  };
}
