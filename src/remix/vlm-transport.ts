/**
 * booru-tag-extractor VLM 프로바이더 계층을 RemixTransport 포트에 연결하는 어댑터
 */
import type { RemixTransport, RemixTransportInput, RemixTransportResult } from '../remix-core';
import type { PreparedVlmImage } from '../vlm/image-prepare';
import { callVlmMultimodal } from '../vlm/providers';
import type { VlmProviderId, VlmSecrets, VlmSettings } from '../vlm/types';

export interface VlmTransportSource {
  getSettings(): VlmSettings;
  getSecrets(): VlmSecrets;
  getProviderOverride?(): VlmProviderId | undefined;
  fetchImpl?: typeof fetch;
}

export function createVlmRemixTransport(source: VlmTransportSource): RemixTransport {
  return {
    async complete(input: RemixTransportInput): Promise<RemixTransportResult> {
      const settingsSnapshot = structuredClone(source.getSettings());
      const secretsSnapshot = source.getSecrets();
      const provider = source.getProviderOverride?.() ?? settingsSnapshot.activeProvider;
      const profile = settingsSnapshot.profiles[provider];
      const apiKey = secretsSnapshot[provider];
      const startedAt = Date.now();

      const preparedImages: PreparedVlmImage[] = input.images.map((img) => ({
        mimeType: img.mimeType,
        base64: img.base64,
        width: 0,
        height: 0,
        originalBytes: 0,
        preparedBytes: 0,
      }));

      const res = await callVlmMultimodal(
        {
          provider,
          baseUrl: profile.baseUrl,
          model: profile.model,
          apiKey,
          reasoningEffort: settingsSnapshot.reasoningEffort,
          signal: input.signal as AbortSignal | undefined,
          fetchImpl: source.fetchImpl,
        },
        {
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          images: preparedImages,
          temperature: input.temperature,
          expectJson: true,
          geminiResponseSchema: input.geminiResponseSchema,
        },
      );

      return {
        text: res.text,
        provider,
        model: profile.model.trim(),
        elapsedMs: Date.now() - startedAt,
      };
    },
  };
}
