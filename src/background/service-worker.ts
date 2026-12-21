import { detectBooruSite, isBooruPostUrl } from '../booru/parsers';
import { STORAGE_KEYS } from '../shared/constants';
import type {
  ActiveTabInfoResponse,
  ClassifyTagsResponse,
  FetchImageResponse,
  InspectTabResponse,
  OffscreenCopyResponse,
  QuickInferResponse,
  RuntimeMessage,
  ScanImagesResponse,
} from '../shared/messages';
import {
  buildContextMenuQuickCopyTitle,
  buildContextMenuSpecs,
  CONTEXT_MENU_IDS,
  executeContextQuickCopy,
} from '../shared/quick-copy-runner';
import {
  consumePendingAction,
  loadSettings,
  mergeSettings,
  setPendingAction,
} from '../shared/storage';
import { classifyTagsWithPack, loadBundledTagPack } from '../shared/tagorg-engine';
import type {
  BooruExtractResult,
  FormatSettings,
  PendingAction,
  ScannedImage,
} from '../shared/types';

const MENU_QUICK_COPY_IMAGE = CONTEXT_MENU_IDS.QUICK_COPY_IMAGE;
const MENU_TAG_IMAGE = CONTEXT_MENU_IDS.TAG_IMAGE;
const MENU_SCAN_PAGE = CONTEXT_MENU_IDS.SCAN_PAGE;
const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';

const REFERER_RULE_SPECS = [
  { id: 101, domains: ['pximg.net'], referer: 'https://www.pixiv.net/' },
  { id: 102, domains: ['donmai.us'], referer: 'https://danbooru.donmai.us/' },
  { id: 103, domains: ['gelbooru.com'], referer: 'https://gelbooru.com/' },
  { id: 104, domains: ['yande.re'], referer: 'https://yande.re/' },
  { id: 105, domains: ['konachan.com', 'konachan.net'], referer: 'https://konachan.com/' },
] as const;

// 아이콘 클릭 시 사이드 패널 자동 열기 (openPanelOnActionClick 속성명 정확히 준수)
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const LOCAL_VLM_ORIGIN_RULE_ID = 106;

// 확장 프로그램 자체 요청(initiatorDomains: [chrome.runtime.id])에만 Referer/로컬 Origin 보정 규칙 등록
async function registerExtensionRefererRules(): Promise<void> {
  const extDomain = chrome.runtime.id;
  if (!extDomain || !chrome.declarativeNetRequest?.updateDynamicRules) return;

  const removeRuleIds = [...REFERER_RULE_SPECS.map((r) => r.id), LOCAL_VLM_ORIGIN_RULE_ID];
  const addRules: chrome.declarativeNetRequest.Rule[] = [
    ...REFERER_RULE_SPECS.map((spec) => ({
      id: spec.id,
      priority: 1,
      action: {
        type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
        requestHeaders: [
          {
            header: 'Referer',
            operation: chrome.declarativeNetRequest.HeaderOperation.SET,
            value: spec.referer,
          },
        ],
      },
      condition: {
        initiatorDomains: [extDomain],
        requestDomains: [...spec.domains],
        resourceTypes: [
          chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
          chrome.declarativeNetRequest.ResourceType.IMAGE,
          chrome.declarativeNetRequest.ResourceType.OTHER,
        ],
      },
    })),
    {
      // 로컬 Ollama/LM Studio 기본 설정에서 chrome-extension:// Origin 헤더로 403 차단되는 문제 방지
      id: LOCAL_VLM_ORIGIN_RULE_ID,
      priority: 1,
      action: {
        type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
        requestHeaders: [
          {
            header: 'Origin',
            operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
          },
        ],
      },
      condition: {
        initiatorDomains: [extDomain],
        requestDomains: ['localhost', '127.0.0.1'],
        resourceTypes: [
          chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
          chrome.declarativeNetRequest.ResourceType.OTHER,
        ],
      },
    },
  ];

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules,
    });
  } catch (err) {
    console.warn('동적 Referer 규칙 등록 실패:', err);
  }
}

let menuUpdateChain: Promise<void> = Promise.resolve();
let creatingOffscreenPromise: Promise<void> | null = null;
let quickCopySeq = 0;

function registerContextMenus(settingsOverride?: FormatSettings): void {
  menuUpdateChain = menuUpdateChain
    .then(async () => {
      const settings =
        settingsOverride ?? (await loadSettings().catch(() => mergeSettings(undefined)));
      const specs = buildContextMenuSpecs(settings);
      await new Promise<void>((resolve) => {
        chrome.contextMenus.removeAll(() => {
          for (const spec of specs) {
            chrome.contextMenus.create({
              id: spec.id,
              title: spec.title,
              contexts: spec.contexts,
            });
          }
          resolve();
        });
      });
    })
    .catch(() => {
      // 메뉴 등록 오류 무시
    });
}

function updateQuickCopyMenuTitle(settings: FormatSettings): void {
  if (settings.imageContextMenuMode === 'sidepanel') return;
  const title = buildContextMenuQuickCopyTitle(settings);
  menuUpdateChain = menuUpdateChain
    .then(async () => {
      try {
        await chrome.contextMenus.update(MENU_QUICK_COPY_IMAGE, { title });
      } catch {
        registerContextMenus(settings);
      }
    })
    .catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  void registerExtensionRefererRules();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
  void registerExtensionRefererRules();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  const change = changes[STORAGE_KEYS.SETTINGS];
  if (!change) return;
  const prev = mergeSettings(change.oldValue as Partial<FormatSettings> | undefined);
  const next = mergeSettings(change.newValue as Partial<FormatSettings> | undefined);
  if (prev.imageContextMenuMode !== next.imageContextMenuMode) {
    registerContextMenus(next);
  } else {
    updateQuickCopyMenuTitle(next);
  }
});

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }
  creatingOffscreenPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.CLIPBOARD],
        justification: '로컬 ONNX AI 이미지 태거 백그라운드 추론 및 결과 클립보드 복사',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/single offscreen document/i.test(msg)) {
        throw err;
      }
    } finally {
      creatingOffscreenPromise = null;
    }
  })();
  await creatingOffscreenPromise;
}

async function sendToOffscreen<T>(
  message: RuntimeMessage,
  isStale?: () => boolean,
): Promise<T> {
  const delays = [0, 60, 140];
  let lastErr: unknown = null;
  for (const delay of delays) {
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    if (isStale?.()) {
      throw new Error('STALE_REQUEST');
    }
    // 직전 유휴 종료(window.close)와 겹친 경우 재시도 시 문서를 다시 생성한다.
    await ensureOffscreenDocument();
    if (isStale?.()) {
      throw new Error('STALE_REQUEST');
    }
    try {
      const res = (await chrome.runtime.sendMessage(message)) as T | undefined;
      if (res !== undefined) return res;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/receiving end does not exist|message port closed/i.test(msg)) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Offscreen 문서가 응답하지 않았습니다.');
}

async function hasOpenSidePanel(windowId?: number): Promise<boolean> {
  if (typeof chrome.runtime.getContexts !== 'function') return false;
  try {
    const filter: chrome.runtime.ContextFilter = {
      contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
      ...(windowId !== undefined ? { windowIds: [windowId] } : {}),
    };
    const contexts = await chrome.runtime.getContexts(filter);
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function fetchImageWithTabFallback(
  imageUrl: string,
  targetTab?: { id?: number; url?: string } | null,
  frameId?: number,
): Promise<FetchImageResponse> {
  const direct = await fetchImageAsDataUrl(imageUrl);
  if (direct.ok) return direct;

  const tab = targetTab?.id ? targetTab : await getActiveTab();
  if (tab?.id && !isRestrictedUrl(tab.url)) {
    const targetFrameId = frameId ?? 0;
    const ready = await ensureContentScript(tab.id, targetFrameId);
    if (ready) {
      try {
        const fallback = (await chrome.tabs.sendMessage(
          tab.id,
          {
            type: 'CAPTURE_IMG_AS_DATA_URL',
            imageUrl,
          } satisfies RuntimeMessage,
          { frameId: targetFrameId },
        )) as FetchImageResponse | undefined;
        if (fallback?.ok && fallback.dataUrl) {
          return fallback;
        }
      } catch {
        // 폴백 실패 시 원래 오류 반환
      }
    }
  }
  return direct;
}

async function handleContextQuickCopyClick(
  imageUrl: string,
  pageUrl: string | undefined,
  tab: chrome.tabs.Tab,
  frameId?: number,
): Promise<void> {
  const tabId = tab.id;
  const windowId = tab.windowId;
  const reqSeq = ++quickCopySeq;
  const isStale = () => reqSeq !== quickCopySeq;
  const showPageToast = async (text: string): Promise<void> => {
    if (tabId !== undefined && !isRestrictedUrl(tab.url)) {
      await notifyToast(tabId, text);
    }
  };

  try {
    const outcome = await executeContextQuickCopy(
      { imageUrl, pageUrl },
      {
        loadSettings,
        isStale,
        tryExtractBooruPost: async () => {
          if (tabId === undefined || !tab.url || !isBooruPostUrl(tab.url)) return null;
          const ready = await ensureContentScript(tabId, 0);
          if (!ready) return null;
          try {
            return (await chrome.tabs.sendMessage(
              tabId,
              { type: 'EXTRACT_BOORU' } satisfies RuntimeMessage,
              { frameId: 0 },
            )) as BooruExtractResult | null;
          } catch {
            return null;
          }
        },
        fetchImageDataUrl: (url) => fetchImageWithTabFallback(url, tab, frameId),
        inferViaSidePanel: async (dataUrl, settings) => {
          if (windowId === undefined || !(await hasOpenSidePanel(windowId))) return null;
          try {
            const res = (await chrome.runtime.sendMessage({
              type: 'PANEL_QUICK_INFER',
              target: 'sidepanel',
              windowId,
              dataUrl,
              presetId: settings.selectedPresetId,
              preferredBackend: settings.preferredBackend,
            } satisfies RuntimeMessage)) as QuickInferResponse | undefined;
            return res?.ok ? res : null;
          } catch {
            return null;
          }
        },
        inferViaOffscreen: async (dataUrl, settings) =>
          sendToOffscreen<QuickInferResponse>(
            {
              type: 'OFFSCREEN_INFER_IMAGE',
              target: 'offscreen',
              dataUrl,
              presetId: settings.selectedPresetId,
              preferredBackend: settings.preferredBackend,
            },
            isStale,
          ),
        classifyTags: async (tags) => {
          const pack = await loadBundledTagPack();
          if (!pack) return { packLoaded: false, classifications: {} };
          return { packLoaded: true, classifications: classifyTagsWithPack(tags, pack) };
        },
        copyText: async (text) =>
          sendToOffscreen<OffscreenCopyResponse>(
            {
              type: 'OFFSCREEN_COPY_TEXT',
              target: 'offscreen',
              text,
            },
            isStale,
          ),
        onProgress: async (text) => {
          if (isStale()) return;
          await flashBadge('…', '#2563eb');
          await showPageToast(text);
        },
      },
    );

    if (outcome.stale || isStale()) return;
    await flashBadge(outcome.badgeText, outcome.badgeColor);
    await showPageToast(outcome.toastText);
  } catch (err) {
    if (isStale()) return;
    const msg = err instanceof Error ? err.message : String(err);
    await flashBadge('ERR', '#dc2626');
    await showPageToast(`태그 바로 복사 실패: ${msg}`);
  }
}

async function flashBadge(text: string, color: string): Promise<void> {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
    setTimeout(() => {
      void chrome.action.setBadgeText({ text: '' });
    }, 1500);
  } catch {
    // 배지 표시 실패는 치명적이지 않으므로 무시
  }
}

async function ensureContentScript(tabId: number, frameId = 0): Promise<boolean> {
  try {
    const pong = (await chrome.tabs.sendMessage(tabId, { type: 'PING' }, { frameId })) as
      | { ok?: boolean }
      | undefined;
    if (pong?.ok) return true;
  } catch {
    // 아직 주입되지 않은 탭/프레임이므로 아래에서 동적 주입 시도
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['content/content-script.js'],
    });
    return true;
  } catch {
    return false;
  }
}

async function notifyToast(tabId: number, text: string): Promise<void> {
  const ready = await ensureContentScript(tabId, 0);
  if (!ready) return;
  try {
    await chrome.tabs.sendMessage(
      tabId,
      {
        type: 'SHOW_TOAST',
        text,
      } satisfies RuntimeMessage,
      { frameId: 0 },
    );
  } catch {
    // 토스트 전송 불가 페이지(chrome:// 등) 무시
  }
}

// 우클릭 컨텍스트 메뉴 핸들러
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || tab.windowId === undefined) return;

  // 1) '태그 바로 복사 (현재 프리셋명)' — 사이드 패널을 열지 않고 백그라운드 추론·복사
  if (info.menuItemId === MENU_QUICK_COPY_IMAGE && info.srcUrl) {
    void handleContextQuickCopyClick(info.srcUrl, info.pageUrl ?? tab.url, tab, info.frameId);
    return;
  }

  const isImageAction = info.menuItemId === MENU_TAG_IMAGE && Boolean(info.srcUrl);
  const isScanAction = info.menuItemId === MENU_SCAN_PAGE;
  if (!isImageAction && !isScanAction) return;

  // user gesture를 잃지 않도록 await 이전에 사이드 패널 open을 즉시 호출
  const openPromise = chrome.sidePanel.open({ windowId: tab.windowId });
  const actionId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const action: PendingAction = isImageAction
    ? {
        id: actionId,
        windowId: tab.windowId,
        type: 'TAG_IMAGE_URL',
        imageUrl: info.srcUrl,
        pageUrl: info.pageUrl ?? tab.url,
        tabId: tab.id,
        timestamp: Date.now(),
      }
    : {
        id: actionId,
        windowId: tab.windowId,
        type: 'SCAN_PAGE_IMAGES',
        pageUrl: info.pageUrl ?? tab.url,
        tabId: tab.id,
        timestamp: Date.now(),
      };

  void (async () => {
    await setPendingAction(action);
    try {
      await openPromise;
    } catch {
      // 이미 열려 있거나 열기 실패 시에도 메시지는 계속 전달 시도
    }
    try {
      await chrome.runtime.sendMessage({
        type: 'PENDING_ACTION_READY',
        action,
      } satisfies RuntimeMessage);
    } catch {
      // 사이드 패널이 방금 열려 아직 리스너 등록 전이면 초기화 시 storage.session에서 소비함
    }
    await flashBadge('TAG', '#2563eb');
    await notifyToast(
      tab.id!,
      isImageAction
        ? '사이드 패널로 이미지를 보냈습니다.'
        : '현재 페이지 이미지를 스캔합니다.',
    );
  })();
});

// 활성 탭 변경 시 사이드 패널에 알림 (창 ID 포함)
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url) return;
    await chrome.runtime.sendMessage({
      type: 'ACTIVE_TAB_CHANGED',
      tabId,
      windowId,
      url: tab.url,
    } satisfies RuntimeMessage);
  } catch {
    // 사이드 패널이 닫혀 있을 때 정상적으로 무시
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.active || !tab.url) return;
  try {
    await chrome.runtime.sendMessage({
      type: 'ACTIVE_TAB_CHANGED',
      tabId,
      windowId: tab.windowId,
      url: tab.url,
    } satisfies RuntimeMessage);
  } catch {
    // 사이드 패널 닫힘 상태 무시
  }
});

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

async function fetchImageAsDataUrl(imageUrl: string): Promise<FetchImageResponse> {
  if (imageUrl.startsWith('data:')) {
    const mimeMatch = imageUrl.match(/^data:([^;,]+)/);
    return { ok: true, dataUrl: imageUrl, mimeType: mimeMatch?.[1] ?? 'image/png' };
  }
  try {
    const res = await fetch(imageUrl, {
      credentials: 'include',
      cache: 'force-cache',
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status} (${res.statusText})` };
    }
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png';
    if (!mimeType.startsWith('image/') && mimeType !== 'application/octet-stream') {
      return { ok: false, error: `이미지가 아닌 응답 형식: ${mimeType}` };
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) {
      return { ok: false, error: '빈 이미지 응답입니다.' };
    }
    return {
      ok: true,
      dataUrl: arrayBufferToDataUrl(buf, mimeType.startsWith('image/') ? mimeType : 'image/png'),
      mimeType,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('https://chromewebstore.google.com/')
  );
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  // Offscreen / Side Panel 전용 메시지는 Service Worker가 가로채지 않도록 즉시 무시한다.
  if (
    'target' in message &&
    (message.target === 'offscreen' || message.target === 'sidepanel')
  ) {
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'GET_ACTIVE_TAB_INFO': {
          const tab = await getActiveTab();
          const res: ActiveTabInfoResponse = tab?.id
            ? { ok: true, tabId: tab.id, url: tab.url, title: tab.title }
            : { ok: false, error: '활성 탭을 찾을 수 없습니다.' };
          sendResponse(res);
          return;
        }

        case 'CONSUME_PENDING_ACTION': {
          const action = await consumePendingAction(message.windowId);
          sendResponse({ ok: true, action });
          return;
        }

        case 'FETCH_IMAGE_DATA_URL': {
          const res = await fetchImageWithTabFallback(message.imageUrl);
          sendResponse(res);
          return;
        }

        case 'REQUEST_CANVAS_CAPTURE': {
          const tab =
            message.tabId !== undefined
              ? await chrome.tabs.get(message.tabId).catch(() => null)
              : await getActiveTab();
          if (!tab?.id || isRestrictedUrl(tab.url)) {
            sendResponse({ ok: false, error: '대상 탭에서 캔버스를 읽을 수 없습니다.' });
            return;
          }
          const ready = await ensureContentScript(tab.id);
          if (!ready) {
            sendResponse({ ok: false, error: '캔버스 캡처 스크립트를 주입할 수 없습니다.' });
            return;
          }
          const cap = (await chrome.tabs.sendMessage(
            tab.id,
            {
              type: 'CAPTURE_CANVAS_AS_DATA_URL',
              canvasToken: message.canvasToken,
            } satisfies RuntimeMessage,
            { frameId: 0 },
          )) as FetchImageResponse | undefined;
          sendResponse(cap ?? { ok: false, error: '캔버스 캡처 응답이 없습니다.' });
          return;
        }

        case 'INSPECT_ACTIVE_TAB': {
          const tab = await getActiveTab();
          if (!tab?.id || !tab.url) {
            sendResponse({
              ok: false,
              error: '활성 탭 정보가 없습니다.',
            } satisfies InspectTabResponse);
            return;
          }
          if (isRestrictedUrl(tab.url) || !detectBooruSite(tab.url)) {
            sendResponse({
              ok: true,
              tabId: tab.id,
              url: tab.url,
              booru: null,
            } satisfies InspectTabResponse);
            return;
          }
          const ready = await ensureContentScript(tab.id);
          if (!ready) {
            sendResponse({
              ok: false,
              tabId: tab.id,
              url: tab.url,
              error: '페이지 스크립트에 접근할 수 없습니다.',
            } satisfies InspectTabResponse);
            return;
          }
          const booru = (await chrome.tabs.sendMessage(
            tab.id,
            {
              type: 'EXTRACT_BOORU',
            } satisfies RuntimeMessage,
            { frameId: 0 },
          )) as BooruExtractResult | null;
          sendResponse({
            ok: true,
            tabId: tab.id,
            url: tab.url,
            booru: booru ?? null,
          } satisfies InspectTabResponse);
          return;
        }

        case 'REQUEST_PAGE_SCAN': {
          const tab =
            message.tabId !== undefined
              ? await chrome.tabs.get(message.tabId).catch(() => null)
              : await getActiveTab();
          if (!tab?.id || !tab.url) {
            sendResponse({
              ok: false,
              images: [],
              error: '활성 탭을 찾을 수 없습니다.',
            } satisfies ScanImagesResponse);
            return;
          }
          if (isRestrictedUrl(tab.url)) {
            sendResponse({
              ok: false,
              tabId: tab.id,
              url: tab.url,
              images: [],
              error: '브라우저 내부 페이지에서는 이미지를 스캔할 수 없습니다.',
            } satisfies ScanImagesResponse);
            return;
          }
          const ready = await ensureContentScript(tab.id);
          if (!ready) {
            sendResponse({
              ok: false,
              tabId: tab.id,
              url: tab.url,
              images: [],
              error: '이 페이지에 스캔 스크립트를 주입할 수 없습니다.',
            } satisfies ScanImagesResponse);
            return;
          }
          const images = (await chrome.tabs.sendMessage(
            tab.id,
            {
              type: 'SCAN_PAGE_IMAGES',
            } satisfies RuntimeMessage,
            { frameId: 0 },
          )) as ScannedImage[] | undefined;
          sendResponse({
            ok: true,
            tabId: tab.id,
            url: tab.url,
            images: Array.isArray(images) ? images : [],
          } satisfies ScanImagesResponse);
          return;
        }

        case 'CLASSIFY_TAGS': {
          const tags = Array.isArray(message.tags) ? message.tags : [];
          const pack = await loadBundledTagPack();
          if (!pack) {
            sendResponse({
              ok: true,
              packLoaded: false,
              classifications: {},
            } satisfies ClassifyTagsResponse);
            return;
          }
          const classifications = classifyTagsWithPack(tags, pack);
          sendResponse({
            ok: true,
            packLoaded: true,
            classifications,
          } satisfies ClassifyTagsResponse);
          return;
        }

        default:
          sendResponse({ ok: false, error: '알 수 없는 메시지 유형입니다.' });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
