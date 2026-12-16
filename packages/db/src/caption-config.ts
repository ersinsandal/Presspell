import { prisma } from './index';
import { decryptSecret } from '../../auth/src/index';
import { captionProviderConfig, type CaptionProviderConfig } from '../../core/src/caption-provider';
import { isFreeGeminiModel } from '../../core/src/gemini-models';

export const GEMINI_SECRET_KIND = 'CAPTION_GEMINI_FREE';
type Ciphertext = Parameters<typeof decryptSecret>[0];
export function storedCaptionProvider(secret: Ciphertext, workspaceId: string): CaptionProviderConfig {
  try {
    const value: unknown = JSON.parse(decryptSecret(secret, `${workspaceId}:${GEMINI_SECRET_KIND}`));
    if (!value || typeof value !== 'object' || !('model' in value) || !isFreeGeminiModel(value.model) || !('apiKey' in value) || typeof value.apiKey !== 'string' || !/^[A-Za-z0-9_-]{20,256}$/.test(value.apiKey) || !('freeTierConfirmed' in value) || value.freeTierConfirmed !== true) return { provider: 'disabled' };
    return { provider: 'gemini_free', model: value.model, key: value.apiKey };
  } catch { return { provider: 'disabled' }; }
}
/** Stored workspace credentials take priority. Corruption never silently selects another provider. */
export async function loadCaptionProviderConfig(workspaceId: string, env: Record<string, string | undefined> = process.env): Promise<CaptionProviderConfig> {
  const secret = await prisma.secret.findFirst({ where: { workspaceId, kind: GEMINI_SECRET_KIND }, orderBy: { updatedAt: 'desc' } });
  return secret ? storedCaptionProvider(secret, workspaceId) : captionProviderConfig(env);
}
export function captionProviderSummary(config: CaptionProviderConfig) {
  return config.provider === 'disabled' ? { provider: config.provider } : { provider: config.provider, model: config.model };
}
