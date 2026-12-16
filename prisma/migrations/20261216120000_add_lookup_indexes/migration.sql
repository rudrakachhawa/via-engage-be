-- CreateIndex
CREATE INDEX "Automation_igUserId_triggerType_isActive_idx" ON "Automation"("igUserId", "triggerType", "isActive");

-- CreateIndex
CREATE INDEX "Automation_userId_createdAt_idx" ON "Automation"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MetaEvents_automationId_idx" ON "MetaEvents"("automationId");

