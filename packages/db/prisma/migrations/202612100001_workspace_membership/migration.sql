CREATE TABLE "MembershipToken" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "issuerId" UUID NOT NULL,
  "targetUserId" UUID,
  "tokenHash" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" "Role",
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "consumedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MembershipToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MembershipToken_purpose_check" CHECK (("purpose" = 'INVITE' AND "role" IS NOT NULL AND "role" IN ('ADMIN', 'EDITOR', 'VIEWER') AND "targetUserId" IS NULL) OR ("purpose" = 'RESET' AND "role" IS NULL AND "targetUserId" IS NOT NULL))
);
CREATE UNIQUE INDEX "MembershipToken_tokenHash_key" ON "MembershipToken"("tokenHash");
CREATE INDEX "MembershipToken_workspaceId_purpose_expiresAt_idx" ON "MembershipToken"("workspaceId", "purpose", "expiresAt");
ALTER TABLE "MembershipToken" ADD CONSTRAINT "MembershipToken_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MembershipToken" ADD CONSTRAINT "MembershipToken_issuerId_fkey" FOREIGN KEY ("issuerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MembershipToken" ADD CONSTRAINT "MembershipToken_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
