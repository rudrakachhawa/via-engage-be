-- CreateTable
CREATE TABLE "FollowerGain" (
    "id" TEXT NOT NULL,
    "igUserId" TEXT NOT NULL,
    "followerIgId" TEXT NOT NULL,
    "automationId" TEXT,
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "followedAt" TIMESTAMP(3),

    CONSTRAINT "FollowerGain_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FollowerGain_igUserId_followedAt_idx" ON "FollowerGain"("igUserId", "followedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FollowerGain_igUserId_followerIgId_key" ON "FollowerGain"("igUserId", "followerIgId");

-- AddForeignKey
ALTER TABLE "FollowerGain" ADD CONSTRAINT "FollowerGain_igUserId_fkey" FOREIGN KEY ("igUserId") REFERENCES "InstaAccount"("igUserId") ON DELETE CASCADE ON UPDATE CASCADE;

