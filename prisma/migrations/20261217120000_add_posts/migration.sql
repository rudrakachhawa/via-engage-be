-- CreateEnum
CREATE TYPE "PostType" AS ENUM ('IMAGE', 'CAROUSEL', 'REEL');

-- CreateEnum
CREATE TYPE "PostStatus" AS ENUM ('PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "Post" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "igUserId" TEXT NOT NULL,
    "type" "PostType" NOT NULL,
    "caption" TEXT,
    "items" JSONB NOT NULL,
    "thumbnailFile" TEXT,
    "shareToFeed" BOOLEAN NOT NULL DEFAULT true,
    "status" "PostStatus" NOT NULL DEFAULT 'PENDING',
    "containerId" TEXT,
    "igMediaId" TEXT,
    "permalink" TEXT,
    "errorLog" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Post_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Post_userId_createdAt_idx" ON "Post"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "Post" ADD CONSTRAINT "Post_igUserId_fkey" FOREIGN KEY ("igUserId") REFERENCES "InstaAccount"("igUserId") ON DELETE CASCADE ON UPDATE CASCADE;
