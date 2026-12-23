/**
 * 모델 · 설정 탭(#panel-model) 내부 4단 서브탭 정의 및 딥링크 라우팅 헬퍼.
 * DOM 의존성이 없는 순수 모듈로 유지해 단위 테스트로 회귀를 방지한다.
 */

export type ModelSubTabId = 'ai' | 'vlm' | 'prefs' | 'integrations';

export type ModelDeeplinkTarget = 'model-preset' | 'vlm-settings' | 'update';

export const MODEL_SUBTAB_ORDER: readonly ModelSubTabId[] = [
  'ai',
  'vlm',
  'prefs',
  'integrations',
] as const;

export const DEFAULT_MODEL_SUBTAB: ModelSubTabId = 'ai';

const DEEPLINK_TO_SUBTAB: Record<ModelDeeplinkTarget, ModelSubTabId> = {
  'model-preset': 'ai',
  'vlm-settings': 'vlm',
  update: 'integrations',
};

const DEEPLINK_TO_CARD_ID: Record<ModelDeeplinkTarget, string> = {
  'model-preset': 'preset-model-card',
  'vlm-settings': 'vlm-settings-card',
  update: 'update-card',
};

export function isModelSubTabId(value: string | null | undefined): value is ModelSubTabId {
  return (
    value === 'ai' || value === 'vlm' || value === 'prefs' || value === 'integrations'
  );
}

/** 쿼리 파라미터나 외부 입력을 유효한 모델·설정 서브탭 ID로 보정한다. */
export function normalizeModelSubTab(value: string | null | undefined): ModelSubTabId {
  if (isModelSubTabId(value)) return value;
  return DEFAULT_MODEL_SUBTAB;
}

/** 외부 딥링크 대상이 속한 서브탭 ID를 반환한다. */
export function resolveDeeplinkSubTab(target: ModelDeeplinkTarget): ModelSubTabId {
  return DEEPLINK_TO_SUBTAB[target];
}

/** 외부 딥링크 대상의 포커스 대상 카드 DOM ID를 반환한다. */
export function resolveDeeplinkCardId(target: ModelDeeplinkTarget): string {
  return DEEPLINK_TO_CARD_ID[target];
}
