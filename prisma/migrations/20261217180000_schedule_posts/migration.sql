-- AlterEnum
ALTER TYPE "PostStatus" ADD VALUE 'SCHEDULED' BEFORE 'PENDING';

-- CreateIndex
CREATE INDEX "Post_status_scheduledFor_idx" ON "Post"("status", "scheduledFor");
