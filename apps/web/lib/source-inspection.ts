import { createHash, randomBytes } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { allowedHost, fetchArticle, normalizeUrl, parseSelectorProfile, type SelectorProfile } from '@presspell/sources';

export class SourceInspectionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export function selectorProfile(input: unknown): SelectorProfile {
  try { return parseSelectorProfile(input); }
  catch { throw new SourceInspectionError(422, 'INVALID_SELECTOR', 'Yalnızca basit etiket, sınıf, kimlik, özellik ve alt/çocuk CSS seçicileri kullanılabilir.'); }
}
export async function inspectSource(source: { siteBase: string }, allowedHosts: string[], rawUrl: string, profile: SelectorProfile) {
  let url: string; let sourceHost: string;
  try { url = normalizeUrl(rawUrl); sourceHost = new URL(source.siteBase).hostname; }
  catch { throw new SourceInspectionError(422, 'URL_INVALID', 'Haber bağlantısı geçersiz.'); }
  const sourceHosts = [sourceHost, sourceHost.startsWith('www.') ? sourceHost.slice(4) : `www.${sourceHost}`].filter(host => allowedHost(host, allowedHosts));
  if (!allowedHost(new URL(url).hostname, sourceHosts)) throw new SourceInspectionError(422, 'HOST_NOT_ALLOWED', 'Seçilen kaynağın izinli haber adresini girin.');
  try { return await fetchArticle(url, sourceHosts, profile); }
  catch { throw new SourceInspectionError(422, 'ARTICLE_TEST_FAILED', 'Örnek haber alınamadı. Adresi ve kaynağın erişilebilirliğini kontrol edin.'); }
}
export function sourcePreview(result: Awaited<ReturnType<typeof inspectSource>>) {
  return { title: result.title, canonicalUrl: result.canonicalUrl, characters: result.bodyText.length, excerpt: result.bodyText.slice(0, 360), category: result.category, credit: result.credit, leadImageUrl: result.leadImageUrl, imageCredit: result.imageCredit, selector: result.selector, selectorChecks: result.selectorChecks ?? [], quality: result.quality, reasons: result.qualityReasons };
}
export async function saveSelectors(workspaceId: string, userId: string, sourceId: string, revision: number, profile: SelectorProfile, result: Awaited<ReturnType<typeof inspectSource>>) {
  const configured = Object.keys(profile).length;
  if (result.selectorChecks.length !== configured || result.selectorChecks.some(check => !check.matches || !check.valueFound) || (profile.body && result.bodyText.length < 100) || result.qualityReasons.includes('TITLE_MISMATCH')) throw new SourceInspectionError(422, 'SELECTOR_SAMPLE_INVALID', 'Seçicilerin tümü örnek haberde anlamlı içerik bulmalı ve başlık kaynakla uyuşmalıdır.');
  return prisma.$transaction(async tx => {
    const changed = await tx.source.updateMany({ where: { id: sourceId, workspaceId, revision }, data: { selectorProfile: profile as Prisma.InputJsonObject, revision: { increment: 1 } } });
    if (!changed.count) throw new SourceInspectionError(409, 'REVISION_CONFLICT', 'Kaynak ayarları değişti; yeniden yükleyin.');
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'SOURCE_SELECTORS_UPDATED', entityType: 'Source', entityId: sourceId, safeDetails: { revision: revision + 1, fields: Object.keys(profile), selectors: profile as Prisma.InputJsonObject, sampleUrlHash: createHash('sha256').update(result.canonicalUrl).digest('hex') }, correlationId: randomBytes(12).toString('hex') } });
    return { revision: revision + 1, selectorProfile: profile, preview: sourcePreview(result) };
  });
}
