import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { validSpellSignature, readSpellBody } from './spell-webhook';
import { spellApprovalAuthority } from '../../../packages/core/src/spell-policy';
it('authenticates exact bytes and rejects expired or altered requests', () => {
  const now = 1800000000000, timestamp = String(now / 1000), raw = '{"url":"https://news.example/a"}';
  const signature = 'sha256=' + createHmac('sha256', 'secret').update(timestamp + '.' + raw).digest('hex');
  expect(validSpellSignature('secret', timestamp, signature, raw, now)).toBe(true);
  expect(validSpellSignature('secret', timestamp, signature, raw + ' ', now)).toBe(false);
  expect(validSpellSignature('wrong', timestamp, signature, raw, now)).toBe(false);
  expect(validSpellSignature('secret', timestamp, signature, raw, now + 301000)).toBe(false);
});
it('rejects oversized bodies', async () => {
  await expect(readSpellBody(new Request('https://example.test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'a'.repeat(17000) }))).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' });
});
it('standing permission covers owned new jobs but never backlog or explicit editorial rules', () => {
  const sourceId = '00000000-0000-4000-8000-000000000001', actor = '00000000-0000-4000-8000-000000000002';
  const input = { settings: { spell: { enabled: true, sourceRights: [sourceId], authorizedBy: actor, authorizedAt: '2026-12-15T00:00:00.000Z' } }, sourceId, createdAt: new Date('2026-12-15T01:00:00Z'), now: new Date('2026-12-15T02:00:00Z'), mode: 'AUTO', channel: 'INSTAGRAM_FEED', sourceRemoved: false, policy: { rightsConfirmed: true, qualityReasons: [] } };
  expect(spellApprovalAuthority(input)).toBe(actor);
  expect(spellApprovalAuthority({ ...input, sourceId: 'other' })).toBeNull();
  expect(spellApprovalAuthority({ ...input, createdAt: new Date('2026-12-14T23:00:00Z') })).toBeNull();
  expect(spellApprovalAuthority({ ...input, policy: { ...input.policy, ruleDecision: { requireApproval: true } } })).toBeNull();
  expect(spellApprovalAuthority({ ...input, policy: { ...input.policy, qualityReasons: ['SENSITIVE_REVIEW'] } })).toBeNull();
});
