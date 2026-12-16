import { z } from 'zod';

const grantSchema = z.object({
  enabled: z.boolean(),
  sourceRights: z.array(z.string().uuid()).max(100),
  authorizedBy: z.string().uuid(),
  authorizedAt: z.string().datetime(),
});
export type SpellSourceGrant = z.infer<typeof grantSchema>;

/** A standing grant belongs to specific sources, never to an arbitrary URL. */
export function spellSourceGrant(settings: unknown): SpellSourceGrant | null {
  const raw = settings && typeof settings === 'object' && !Array.isArray(settings) && 'spell' in settings ? settings.spell : null;
  const parsed = grantSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
export function hasSourceRights(settings: unknown, sourceId: string): boolean {
  return spellSourceGrant(settings)?.sourceRights.includes(sourceId) ?? false;
}
export function spellSourceEnabled(settings: unknown, sourceId: string): boolean {
  const grant = spellSourceGrant(settings);
  return grant?.enabled === true && grant.sourceRights.includes(sourceId);
}
