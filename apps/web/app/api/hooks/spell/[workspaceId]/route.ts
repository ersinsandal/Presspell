import { acceptSpellWebhook } from '../../../../../lib/spell-webhook';
import { SpellSettingsError } from '../../../../../lib/spell-settings';
export const runtime = 'nodejs';
export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  try {
    const result = await acceptSpellWebhook(request, (await context.params).workspaceId);
    return Response.json({ data: result }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const known = error instanceof SpellSettingsError;
    return Response.json({ error: { code: known ? error.code : 'SERVICE_UNAVAILABLE', message: known ? error.message : 'Webhook şu anda işlenemedi.' } }, { status: known ? error.status : 503, headers: { 'Cache-Control': 'no-store', ...(known && error.status === 429 ? { 'Retry-After': '60' } : {}) } });
  }
}
