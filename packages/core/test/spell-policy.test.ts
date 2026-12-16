import { describe, expect, it } from 'vitest';
import { spellApprovalAuthority } from '../src/spell-policy';

describe('standing Spell screenshot approval', () => {
  const actor = 'bb54ab34-ae30-48cf-80b9-2650672aaf41';
  const sourceId = '5fbe6340-ce42-43b8-a68f-4d2c3868a769';
  const input = {
    settings: { spell: { enabled: true, sourceRights: [sourceId], authorizedBy: actor, authorizedAt: '2026-12-16T06:00:00.000Z' } },
    sourceId, createdAt: new Date('2026-12-16T07:00:00.000Z'), now: new Date('2026-12-16T08:00:00.000Z'),
    mode: 'ASSISTED_LINK', channel: 'INSTAGRAM_STORY', sourceRemoved: false,
  };
  it('approves a real capture but leaves an unrequested fallback for review even when capture is disabled', () => {
    expect(spellApprovalAuthority({ ...input, policy: { rightsConfirmed: true, fallback: false } })).toBe(actor);
    expect(spellApprovalAuthority({ ...input, policy: { rightsConfirmed: true, fallback: true } })).toBeNull();
    expect(spellApprovalAuthority({ ...input, policy: { rightsConfirmed: true, fallback: true, captureFallback: true } })).toBeNull();
  });
  it('allows an explicitly selected template and still respects editorial review', () => {
    const policy = { rightsConfirmed: true, fallback: true, templateVersionId: 'selected-template-version' };
    expect(spellApprovalAuthority({ ...input, policy })).toBe(actor);
    expect(spellApprovalAuthority({ ...input, policy: { ...policy, ruleDecision: { requireApproval: true } } })).toBeNull();
  });
});
