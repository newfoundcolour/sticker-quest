-- Staff can attach a short note to a proof version; the customer sees it next
-- to the version they are approving. Plain text, optional. "Proof" already has
-- RLS enabled with no policies, so nothing else is needed.
ALTER TABLE "Proof" ADD COLUMN "staffNote" TEXT;
