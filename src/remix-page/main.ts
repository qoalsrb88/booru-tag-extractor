/**
 * 풀사이즈 새 탭 Prompt Remix Workspace (remix/remix.html) 진입점
 * 사이드패널과 동일 IndexedDB + chrome.storage.local + BroadcastChannel로 실시간 동기화된다.
 */
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import type { ClassifyTagsResponse, RuntimeMessage } from '../shared/messages';
import { createEmptyClassificationMap } from '../shared/presets';
import {
  clampUiFontScale,
  loadSettings,
  resolvePromptFontSize,
} from '../shared/storage';
import type { FormatSettings } from '../shared/types';
import { RemixPanelController } from '../sidepanel/remix/remix-panel';
import {
  isProviderConfigured,
  loadVlmSecrets,
  loadVlmSettings,
  mergeVlmSecrets,
  mergeVlmSettings,
} from '../vlm/storage';
import {
  DEFAULT_VLM_SETTINGS,
  VLM_PROVIDER_METAS,
  type VlmSecrets,
  type VlmSettings,
} from '../vlm/types';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`필수 워크스페이스 UI 요소 누락: #${id}`);
  return node as T;
}

const dom = {
  root: el<HTMLElement>('remix-workspace-root'),
  cardCountPill: el<HTMLSpanElement>('ws-card-count-pill'),
  vlmStatusPill: el<HTMLSpanElement>('ws-vlm-status-pill'),
  btnSync: el<HTMLButtonElement>('btn-ws-sync'),
  btnVlmSettings: el<HTMLButtonElement>('btn-ws-vlm-settings'),
  toast: el<HTMLDivElement>('ws-toast'),
};

const state = {
  settings: structuredClone(DEFAULT_SETTINGS) as FormatSettings,
  vlmSettings: structuredClone(DEFAULT_VLM_SETTINGS) as VlmSettings,
  vlmSecrets: {} as VlmSecrets,
  classifications: createEmptyClassificationMap(),
};

let toastTimer: number | null = null;
function showToast(text: string): void {
  dom.toast.textContent = text;
  dom.toast.classList.remove('is-hidden');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    dom.toast.classList.add('is-hidden');
  }, 2000);
}

function applyTypographySettings(): void {
  const scale = clampUiFontScale(state.settings.uiFontScale);
  const promptSize = resolvePromptFontSize(scale, state.settings.promptFontSize);
  document.documentElement.style.setProperty('--ui-font-scale', (scale / 100).toFixed(2));
  document.documentElement.style.setProperty('--prompt-size', `${promptSize.toFixed(1)}px`);
}

function updateVlmStatusPill(): void {
  const activeId = state.vlmSettings.activeProvider;
  const ready = isProviderConfigured(activeId, state.vlmSettings, state.vlmSecrets);
  const meta = VLM_PROVIDER_METAS[activeId];
  const modelName = state.vlmSettings.profiles[activeId]?.model?.trim() || '';
  if (ready) {
    dom.vlmStatusPill.className = 'badge badge-vlm-ready';
    dom.vlmStatusPill.textContent = modelName
      ? `${meta.shortLabel} · ${modelName}`
      : `${meta.shortLabel} 준비됨`;
  } else {
    dom.vlmStatusPill.className = 'badge badge-vlm-warn';
    dom.vlmStatusPill.textContent = 'VLM 미설정';
  }
}

function updateCardCountPill(count: number): void {
  dom.cardCountPill.textContent = `재료 카드 ${count}개`;
}

function openVlmSettingsPage(): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
    void chrome.tabs.create({
      url: chrome.runtime.getURL('sidepanel/sidepanel.html?open=vlm'),
    });
    return;
  }
  showToast('확장 프로그램 사이드패널의 [모델 · 설정 > VLM] 탭에서 백엔드를 설정해 주세요.');
}

async function init(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const isDemo = params.get('demo') === '1';

  if (!isDemo) {
    const [loadedSettings, loadedVlmSettings, loadedVlmSecrets] = await Promise.all([
      loadSettings(),
      loadVlmSettings(),
      loadVlmSecrets(),
    ]);
    state.settings = loadedSettings;
    state.vlmSettings = loadedVlmSettings;
    state.vlmSecrets = loadedVlmSecrets;
  } else {
    state.vlmSettings = structuredClone(DEFAULT_VLM_SETTINGS);
    state.vlmSettings.activeProvider = 'gemini';
    state.vlmSettings.profiles.gemini.model = 'gemini-2.5-flash';
    state.vlmSecrets = { gemini: 'demo-preview-key' };
  }

  applyTypographySettings();
  updateVlmStatusPill();

  const controller = new RemixPanelController({
    container: dom.root,
    layoutMode: 'workspace',
    getVlmSettings: () => state.vlmSettings,
    getVlmSecrets: () => state.vlmSecrets,
    getFormatOptions: () => ({
      escapeParens: state.settings.escapeParens,
      trailingComma: state.settings.trailingComma,
    }),
    getClassifications: () => state.classifications,
    classifyMissingTags: async (tags) => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage && tags.length > 0) {
        try {
          const res = (await chrome.runtime.sendMessage({
            type: 'CLASSIFY_TAGS',
            tags: tags.map((t) => ({ name: t.name, category: t.category })),
          } satisfies RuntimeMessage)) as ClassifyTagsResponse | undefined;
          if (res?.ok && res.classifications) {
            Object.assign(state.classifications, res.classifications);
          }
        } catch {
          // 분류 실패 시 기존 맵 유지
        }
      }
      return state.classifications;
    },
    onOpenVlmSettings: openVlmSettingsPage,
    onShowToast: showToast,
    onCardsCountChange: updateCardCountPill,
    isDemoMode: isDemo,
  });

  await controller.init();

  if (isDemo) {
    const demoMode = params.get('mode') === 'simple' ? 'simple' : 'advanced';
    await controller.seedDemoData({ mode: demoMode });
  }

  dom.btnVlmSettings.addEventListener('click', openVlmSettingsPage);
  dom.btnSync.addEventListener('click', () => {
    void controller.reloadFromStore('all').then(() => {
      showToast('저장소와 최신 상태를 동기화했습니다.');
    });
  });

  if (!isDemo && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      let externalChanged = false;

      if (changes[STORAGE_KEYS.SETTINGS]) {
        void loadSettings().then((latest) => {
          state.settings = latest;
          applyTypographySettings();
        });
      }
      if (changes[STORAGE_KEYS.VLM_SETTINGS]) {
        state.vlmSettings = mergeVlmSettings(
          changes[STORAGE_KEYS.VLM_SETTINGS].newValue as Partial<VlmSettings> | undefined,
        );
        externalChanged = true;
      }
      if (changes[STORAGE_KEYS.VLM_SECRETS]) {
        state.vlmSecrets = mergeVlmSecrets(
          changes[STORAGE_KEYS.VLM_SECRETS].newValue as VlmSecrets | undefined,
        );
        externalChanged = true;
      }

      if (
        changes[STORAGE_KEYS.REMIX_PREFS] ||
        changes[STORAGE_KEYS.REMIX_RECIPES] ||
        changes[STORAGE_KEYS.REMIX_REF_IMAGES]
      ) {
        void controller.syncStorageChanges({
          prefsChanged: Boolean(changes[STORAGE_KEYS.REMIX_PREFS]),
          recipesChanged: Boolean(changes[STORAGE_KEYS.REMIX_RECIPES]),
          refImagesChanged: Boolean(changes[STORAGE_KEYS.REMIX_REF_IMAGES]),
        });
      }

      if (externalChanged) {
        updateVlmStatusPill();
        controller.syncExternalState();
      }
    });
  }

  window.addEventListener('beforeunload', () => {
    controller.destroy();
  });
}

void init();
