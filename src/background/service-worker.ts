import { detectBooruSite } from '../booru/parsers';
import type {
  ActiveTabInfoResponse,
  ClassifyTagsResponse,
  FetchImageResponse,
  InspectTabResponse,
  RuntimeMessage,
  ScanImagesResponse,
} from '../shared/messages';
import { consumePendingAction, setPendingAction } from '../shared/storage';
import { classifyTagsWithPack, loadBundledTagPack } from '../shared/tagorg-engine';
import type { BooruExtractResult, PendingAction, ScannedImage } from '../shared/types';

const MENU_TAG_IMAGE = 'booru-tagger-extract-image';
const MENU_SCAN_PAGE = 'booru-tagger-scan-page';

const REFERER_RULE_SPECS = [
  { id: 101, domains: ['pximg.net'], referer: 'https://www.pixiv.net/' },
  { id: 102, domains: ['donmai.us'], referer: 'https://danbooru.donmai.us/' },
  { id: 103, domains: ['gelbooru.com'], referer: 'https://gelbooru.com/' },
  { id: 104, domains: ['yande.re'], referer: 'https://yande.re/' },
  { id: 105, domains: ['konachan.com', 'konachan.net'], referer: 'https://konachan.com/' },
] as const;

// 아이콘 클릭 시 사이드 패널 자동 열기 (openPanelOnActionClick 속성명 정확히 준수)
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// 확장 프로그램 자체 요청(initiatorDomains: [chrome.runtime.id])에만 Referer 보정 규칙 등록
async function registerExtensionRefererRules(): Promise<void> {
  const extDomain = chrome.runtime.id;
  if (!extDomain || !chrome.declarativeNetRequest?.updateDynamicRules) return;

  const removeRuleIds = REFERER_RULE_SPECS.map((r) => r.id);
  const addRules: chrome.declarativeNetRequest.Rule[] = REFERER_RULE_SPECS.map((spec) => ({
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
  }));

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules,
    });
  } catch (err) {
    console.warn('동적 Referer 규칙 등록 실패:', err);
  }
}

function registerContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_TAG_IMAGE,
      title: '이미지 태그 추출 (Booru Tag Extractor)',
      contexts: ['image'],
    });
    chrome.contextMenus.create({
      id: MENU_SCAN_PAGE,
      title: '이 페이지 이미지 스캔 (Booru Tag Extractor)',
      contexts: ['page'],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  void registerExtensionRefererRules();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
  void registerExtensionRefererRules();
});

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

async function ensureContentScript(tabId: number): Promise<boolean> {
  try {
    const pong = (await chrome.tabs.sendMessage(tabId, { type: 'PING' })) as
      | { ok?: boolean }
      | undefined;
    if (pong?.ok) return true;
  } catch {
    // 아직 주입되지 않은 탭이므로 아래에서 동적 주입 시도
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/content-script.js'],
    });
    return true;
  } catch {
    return false;
  }
}

async function notifyToast(tabId: number, text: string): Promise<void> {
  const ready = await ensureContentScript(tabId);
  if (!ready) return;
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'SHOW_TOAST',
      text,
    } satisfies RuntimeMessage);
  } catch {
    // 토스트 전송 불가 페이지(chrome:// 등) 무시
  }
}

// 우클릭 컨텍스트 메뉴 핸들러
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || tab.windowId === undefined) return;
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
          const direct = await fetchImageAsDataUrl(message.imageUrl);
          if (direct.ok) {
            sendResponse(direct);
            return;
          }
          const tab = await getActiveTab();
          if (tab?.id && !isRestrictedUrl(tab.url)) {
            const ready = await ensureContentScript(tab.id);
            if (ready) {
              try {
                const fallback = (await chrome.tabs.sendMessage(tab.id, {
                  type: 'CAPTURE_IMG_AS_DATA_URL',
                  imageUrl: message.imageUrl,
                } satisfies RuntimeMessage)) as FetchImageResponse | undefined;
                if (fallback?.ok && fallback.dataUrl) {
                  sendResponse(fallback);
                  return;
                }
              } catch {
                // 폴백 실패 시 원래 오류 반환
              }
            }
          }
          sendResponse(direct);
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
          const cap = (await chrome.tabs.sendMessage(tab.id, {
            type: 'CAPTURE_CANVAS_AS_DATA_URL',
            canvasToken: message.canvasToken,
          } satisfies RuntimeMessage)) as FetchImageResponse | undefined;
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
          const booru = (await chrome.tabs.sendMessage(tab.id, {
            type: 'EXTRACT_BOORU',
          } satisfies RuntimeMessage)) as BooruExtractResult | null;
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
          const images = (await chrome.tabs.sendMessage(tab.id, {
            type: 'SCAN_PAGE_IMAGES',
          } satisfies RuntimeMessage)) as ScannedImage[] | undefined;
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
