import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_SUBTAB,
  MODEL_SUBTAB_ORDER,
  isModelSubTabId,
  normalizeModelSubTab,
  resolveDeeplinkCardId,
  resolveDeeplinkSubTab,
  type ModelDeeplinkTarget,
} from '../src/sidepanel/model-subtabs';

describe('모델 · 설정 4단 서브탭 및 딥링크 라우팅', () => {
  it('유효하지 않은 서브탭 값은 기본값(ai)으로 안전하게 폴백한다', () => {
    expect(DEFAULT_MODEL_SUBTAB).toBe('ai');
    expect(MODEL_SUBTAB_ORDER).toEqual(['ai', 'vlm', 'prefs', 'integrations']);

    for (const id of MODEL_SUBTAB_ORDER) {
      expect(isModelSubTabId(id)).toBe(true);
      expect(normalizeModelSubTab(id)).toBe(id);
    }

    expect(isModelSubTabId('unknown')).toBe(false);
    expect(normalizeModelSubTab(null)).toBe('ai');
    expect(normalizeModelSubTab(undefined)).toBe('ai');
    expect(normalizeModelSubTab('')).toBe('ai');
    expect(normalizeModelSubTab('legacy')).toBe('ai');
  });

  it('외부 딥링크 3종이 올바른 서브탭과 대상 카드 ID로 매핑된다', () => {
    expect(resolveDeeplinkSubTab('model-preset')).toBe('ai');
    expect(resolveDeeplinkCardId('model-preset')).toBe('preset-model-card');

    expect(resolveDeeplinkSubTab('vlm-settings')).toBe('vlm');
    expect(resolveDeeplinkCardId('vlm-settings')).toBe('vlm-settings-card');

    expect(resolveDeeplinkSubTab('update')).toBe('integrations');
    expect(resolveDeeplinkCardId('update')).toBe('update-card');
  });

  it('sidepanel.html의 4단 서브탭 마크업·ARIA 연결·딥링크 대상 카드 위치가 일치한다', () => {
    const rawHtml = readFileSync(
      resolve(__dirname, '../src/sidepanel/sidepanel.html'),
      'utf8',
    );
    // happy-dom의 외부 리소스(stylesheet/script) 자동 fetch 경고를 방지하기 위해 제거 후 파싱
    const html = rawHtml
      .replace(/<link\b[^>]*>/gi, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const panelModel = doc.getElementById('panel-model');
    expect(panelModel).not.toBeNull();

    // 4개 서브탭 버튼과 4개 서브패널 ARIA 연동 확인
    for (const id of MODEL_SUBTAB_ORDER) {
      const btn = doc.getElementById(`subtab-btn-${id}`);
      const subpanel = doc.getElementById(`model-subpanel-${id}`);
      expect(btn).not.toBeNull();
      expect(subpanel).not.toBeNull();
      expect(btn?.getAttribute('data-model-subtab')).toBe(id);
      expect(btn?.getAttribute('aria-controls')).toBe(`model-subpanel-${id}`);
      expect(subpanel?.getAttribute('aria-labelledby')).toBe(`subtab-btn-${id}`);
    }

    // 딥링크 대상 카드가 각자 대응하는 서브패널 내부에 배치되어 있는지 검증
    const targets: ModelDeeplinkTarget[] = ['model-preset', 'vlm-settings', 'update'];
    for (const target of targets) {
      const subTab = resolveDeeplinkSubTab(target);
      const cardId = resolveDeeplinkCardId(target);
      const subpanel = doc.getElementById(`model-subpanel-${subTab}`);
      const card = subpanel?.querySelector(`#${cardId}`);
      expect(card).not.toBeNull();
    }

    // 로컬 커스텀 모델 카드는 기본 접힘 상태 + 기존 입력 요소 ID 보존 확인
    const foldBtn = doc.getElementById('btn-fold-local-model');
    const localBody = doc.getElementById('local-model-body');
    expect(foldBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(localBody?.classList.contains('is-hidden')).toBe(true);
    expect(localBody?.querySelector('#input-local-onnx')).not.toBeNull();
    expect(localBody?.querySelector('#input-local-csv')).not.toBeNull();
    expect(localBody?.querySelector('#btn-load-local')).not.toBeNull();

    // VLM 연결 설정 / V5 보강 생성 옵션 2카드 분리 확인
    const vlmSubpanel = doc.getElementById('model-subpanel-vlm');
    expect(vlmSubpanel?.querySelector('#vlm-settings-card #input-vlm-api-key')).not.toBeNull();
    expect(vlmSubpanel?.querySelector('#vlm-options-card #select-vlm-style')).not.toBeNull();
    expect(vlmSubpanel?.querySelector('#vlm-options-card #textarea-vlm-custom')).not.toBeNull();
  });
});
