ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cloud_config" jsonb DEFAULT '{}'::jsonb NOT NULL;
