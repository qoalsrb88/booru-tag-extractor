import { initGelbooruSearchBar } from '../booru/gelbooru-search-bar';
import { parseBooruDocument } from '../booru/parsers';
import { initBooruQuickCopy } from '../booru/quick-copy';
import type { FetchImageResponse, RuntimeMessage } from '../shared/messages';
import type { ScannedImage } from '../shared/types';

declare global {
  interface Window {
    __BOORU_TAG_EXTRACTOR_LOADED__?: boolean;
  }
}

const MIN_IMAGE_EDGE = 110;
const MAX_SCANNED_IMAGES = 40;
const CANVAS_THUMB_MAX_EDGE = 360;
const CANVAS_CAPTURE_MAX_EDGE = 1024;

// 스캔 시점의 캔버스 요소를 토큰으로 매핑해 DOM 순서 변경 시 잘못된 캔버스 캡처를 방지
const scannedCanvasMap = new Map<string, HTMLCanvasElement>();
let canvasTokenSeq = 1;

function extractBackgroundImageUrl(styleValue: string): string | null {
  const match = styleValue.match(/url\((["']?)(.*?)\1\)/i);
  if (!match?.[2]) return null;
  const raw = match[2].trim();
  if (!raw || raw.startsWith('data:image/svg')) return null;
  try {
    return new URL(raw, location.href).toString();
  } catch {
    return null;
  }
}

function captureCanvasScaled(
  source: HTMLCanvasElement,
  maxEdge: number,
  mime: 'image/jpeg' | 'image/png',
  quality?: number,
): string {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d');
  if (!ctx) throw new Error('2D 캔버스 컨텍스트를 열 수 없습니다.');
  if (mime === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(source, 0, 0, w, h);
  return tmp.toDataURL(mime, quality);
}

function scanPageImages(): ScannedImage[] {
  const map = new Map<string, ScannedImage>();

  // 1) 일반 <img> 태그
  const imgs = Array.from(document.querySelectorAll('img'));
  for (const img of imgs) {
    const src = img.currentSrc || img.src;
    if (!src || src.startsWith('data:image/svg')) continue;
    const rect = img.getBoundingClientRect();
    const w = Math.max(img.naturalWidth || 0, Math.round(rect.width));
    const h = Math.max(img.naturalHeight || 0, Math.round(rect.height));
    if (w < MIN_IMAGE_EDGE || h < MIN_IMAGE_EDGE) continue;

    let absUrl = src;
    try {
      absUrl = new URL(src, location.href).toString();
    } catch {
      continue;
    }

    const existing = map.get(absUrl);
    if (!existing || w * h > existing.width * existing.height) {
      map.set(absUrl, {
        url: absUrl,
        width: w,
        height: h,
        alt: (img.alt || img.title || '').trim().slice(0, 80),
        source: 'img',
      });
    }
  }

  // 2) CSS background-image를 가진 큰 컨테이너 요소
  const bgCandidates = document.querySelectorAll<HTMLElement>(
    'div, figure, a, section, article, span',
  );
  let inspectedBg = 0;
  for (const el of bgCandidates) {
    if (inspectedBg >= 400) break;
    inspectedBg++;
    const rect = el.getBoundingClientRect();
    if (rect.width < MIN_IMAGE_EDGE || rect.height < MIN_IMAGE_EDGE) continue;
    const bg = getComputedStyle(el).backgroundImage;
    if (!bg || bg === 'none' || !bg.includes('url(')) continue;
    const absUrl = extractBackgroundImageUrl(bg);
    if (!absUrl || map.has(absUrl)) continue;
    map.set(absUrl, {
      url: absUrl,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      alt: el.getAttribute('aria-label') || '',
      source: 'bg',
    });
  }

  // 3) 같은 출처 <canvas> 요소 (요소별 토큰 발급 + 소형 JPEG 썸네일 전송)
  scannedCanvasMap.clear();
  const canvases = Array.from(document.querySelectorAll('canvas'));
  for (let i = 0; i < canvases.length && i < 6; i++) {
    const canvas = canvases[i];
    if (canvas.width < MIN_IMAGE_EDGE || canvas.height < MIN_IMAGE_EDGE) continue;
    try {
      const thumbDataUrl = captureCanvasScaled(
        canvas,
        CANVAS_THUMB_MAX_EDGE,
        'image/jpeg',
        0.78,
      );
      const token = `c-${Date.now()}-${canvasTokenSeq++}`;
      scannedCanvasMap.set(token, canvas);
      const key = `canvas://${token}/${canvas.width}x${canvas.height}`;
      map.set(key, {
        url: key,
        width: canvas.width,
        height: canvas.height,
        alt: `Canvas #${i + 1}`,
        source: 'canvas',
        canvasToken: token,
        dataUrl: thumbDataUrl,
      });
    } catch {
      // tainted canvas 무시
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, MAX_SCANNED_IMAGES);
}

function captureCanvasByToken(canvasToken: string): FetchImageResponse {
  const target = scannedCanvasMap.get(canvasToken);
  if (!target || !target.isConnected || target.width === 0 || target.height === 0) {
    return {
      ok: false,
      error: '원래 스캔한 캔버스가 페이지에서 사라졌습니다. 다시 스캔해 주세요.',
    };
  }
  try {
    const dataUrl = captureCanvasScaled(target, CANVAS_CAPTURE_MAX_EDGE, 'image/png');
    return { ok: true, dataUrl, mimeType: 'image/png' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '캔버스 캡처 실패',
    };
  }
}

function captureImgElementAsDataUrl(targetUrl: string): FetchImageResponse {
  const imgs = Array.from(document.querySelectorAll('img'));
  const target = imgs.find((img) => {
    const cur = img.currentSrc || img.src;
    return cur === targetUrl || img.src === targetUrl;
  });

  if (!target || !target.complete || target.naturalWidth === 0) {
    return { ok: false, error: '페이지 내 대상 이미지를 찾지 못했습니다.' };
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = target.naturalWidth;
    canvas.height = target.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, error: '2D 캔버스 컨텍스트를 열 수 없습니다.' };
    ctx.drawImage(target, 0, 0);
    return { ok: true, dataUrl: canvas.toDataURL('image/png'), mimeType: 'image/png' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'CORS 캔버스 캡처 실패',
    };
  }
}

function showShadowToast(text: string): void {
  const hostId = '__booru-tag-extractor-toast-host';
  const existing = document.getElementById(hostId);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = hostId;
  host.style.cssText =
    'position:fixed;right:18px;bottom:18px;z-index:2147483647;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'open' });

  const box = document.createElement('div');
  box.textContent = text;
  box.style.cssText = [
    'font-family:system-ui,-apple-system,sans-serif',
    'font-size:13px',
    'font-weight:600',
    'color:#f8fafc',
    'background:rgba(15,23,42,0.92)',
    'border:1px solid rgba(148,163,184,0.3)',
    'border-radius:10px',
    'padding:10px 14px',
    'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
    'backdrop-filter:blur(8px)',
  ].join(';');

  shadow.appendChild(box);
  document.documentElement.appendChild(host);

  setTimeout(() => {
    host.remove();
  }, 2200);
}

if (!window.__BOORU_TAG_EXTRACTOR_LOADED__) {
  window.__BOORU_TAG_EXTRACTOR_LOADED__ = true;

  // Booru 사이트(포스트 상세 + 검색/목록 썸네일)에 퀵 복사 버튼 자동 주입
  initBooruQuickCopy({ showToast: showShadowToast });
  // Gelbooru 목록/메인 페이지에 검색 퀵 필터 바 자동 주입
  initGelbooruSearchBar({ showToast: showShadowToast });

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    switch (message.type) {
      case 'PING':
        sendResponse({ ok: true });
        return false;
      case 'EXTRACT_BOORU':
        sendResponse(parseBooruDocument(document, location.href));
        return false;
      case 'SCAN_PAGE_IMAGES':
        sendResponse(scanPageImages());
        return false;
      case 'CAPTURE_IMG_AS_DATA_URL':
        sendResponse(captureImgElementAsDataUrl(message.imageUrl));
        return false;
      case 'CAPTURE_CANVAS_AS_DATA_URL':
        sendResponse(captureCanvasByToken(message.canvasToken));
        return false;
      case 'SHOW_TOAST':
        showShadowToast(message.text);
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });
}
