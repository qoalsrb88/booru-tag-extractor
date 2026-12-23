import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  PROMPT_FONT_SIZE_DEFAULT,
  PROMPT_FONT_SIZE_MAX,
  PROMPT_FONT_SIZE_MIN,
  UI_FONT_SCALE_DEFAULT,
  UI_FONT_SCALE_MAX,
  UI_FONT_SCALE_MIN,
} from '../src/shared/constants';
import {
  clampPromptFontSize,
  clampUiFontScale,
  mergeSettings,
  resolvePromptFontSize,
} from '../src/shared/storage';

describe('타이포그래피·글꼴 크기 설정 클램핑 및 병합', () => {
  it('전체 UI 글자 크기 배율을 85~125% · 5% 단위로 보정한다', () => {
    expect(clampUiFontScale(undefined)).toBe(UI_FONT_SCALE_DEFAULT);
    expect(clampUiFontScale(Number.NaN)).toBe(UI_FONT_SCALE_DEFAULT);
    expect(clampUiFontScale(60)).toBe(UI_FONT_SCALE_MIN);
    expect(clampUiFontScale(180)).toBe(UI_FONT_SCALE_MAX);
    expect(clampUiFontScale(103)).toBe(105);
    expect(clampUiFontScale(92)).toBe(90);
    expect(clampUiFontScale('115')).toBe(115);
  });

  it('복사 프롬프트 전용 글자 크기를 null(UI 연동) 또는 10.5~18px · 0.5px 단위로 보정한다', () => {
    expect(clampPromptFontSize(null)).toBeNull();
    expect(clampPromptFontSize(undefined)).toBeNull();
    expect(clampPromptFontSize('')).toBeNull();
    expect(clampPromptFontSize(Number.NaN)).toBeNull();
    expect(clampPromptFontSize(8)).toBe(PROMPT_FONT_SIZE_MIN);
    expect(clampPromptFontSize(24)).toBe(PROMPT_FONT_SIZE_MAX);
    expect(clampPromptFontSize(12.7)).toBe(12.5);
    expect(clampPromptFontSize(13.8)).toBe(14);
  });

  it('UI 연동 모드(promptFontSize=null)에서는 기본 12.5px에 UI 배율을 0.5px 단위로 연동한다', () => {
    expect(resolvePromptFontSize(100, null)).toBe(PROMPT_FONT_SIZE_DEFAULT);
    expect(resolvePromptFontSize(85, null)).toBe(10.5);
    expect(resolvePromptFontSize(110, null)).toBe(14);
    expect(resolvePromptFontSize(120, null)).toBe(15);
    expect(resolvePromptFontSize(125, null)).toBe(15.5);
  });

  it('독립 모드(promptFontSize 지정)에서는 UI 배율과 무관하게 지정된 크기를 반환한다', () => {
    expect(resolvePromptFontSize(120, 12.5)).toBe(12.5);
    expect(resolvePromptFontSize(85, 15)).toBe(15);
  });

  it('기존 저장 설정에 글꼴 필드가 없어도 하위 호환 기본값으로 안전하게 병합한다', () => {
    const merged = mergeSettings({
      settingsVersion: DEFAULT_SETTINGS.settingsVersion,
      blacklist: ['lowres'],
    });
    expect(merged.uiFontScale).toBe(100);
    expect(merged.promptFontSize).toBeNull();
    expect(merged.blacklist).toEqual(['lowres']);
  });

  it('비정상 범위로 저장된 글꼴 설정도 병합 시 안전하게 보정한다', () => {
    const merged = mergeSettings({
      settingsVersion: DEFAULT_SETTINGS.settingsVersion,
      uiFontScale: 999,
      promptFontSize: 13.3,
    });
    expect(merged.uiFontScale).toBe(125);
    expect(merged.promptFontSize).toBe(13.5);
  });
});
