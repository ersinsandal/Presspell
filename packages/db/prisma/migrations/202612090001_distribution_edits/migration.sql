CREATE TABLE "DistributionEdit" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "revision" INTEGER NOT NULL,
  "previousCaption" TEXT NOT NULL,
  "newCaption" TEXT NOT NULL,
  "previousRunAt" TIMESTAMPTZ(3) NOT NULL,
  "newRunAt" TIMESTAMPTZ(3) NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DistributionEdit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DistributionEdit_jobId_revision_key" ON "DistributionEdit"("jobId", "revision");
CREATE INDEX "DistributionEdit_workspaceId_createdAt_idx" ON "DistributionEdit"("workspaceId", "createdAt");
ALTER TABLE "DistributionEdit" ADD CONSTRAINT "DistributionEdit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DistributionEdit" ADD CONSTRAINT "DistributionEdit_jobId_workspaceId_fkey" FOREIGN KEY ("jobId", "workspaceId") REFERENCES "PublishJob"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DistributionEdit" ADD CONSTRAINT "DistributionEdit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
