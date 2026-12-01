-- AlterEnum
ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';
ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'REJECTED';

-- AlterTable
ALTER TABLE "events"
ADD COLUMN IF NOT EXISTS "reviewedById" UUID,
ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMPTZ(6),
ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'events_reviewedById_fkey'
  ) THEN
    ALTER TABLE "events"
      ADD CONSTRAINT "events_reviewedById_fkey"
      FOREIGN KEY ("reviewedById") REFERENCES "users"("id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;
