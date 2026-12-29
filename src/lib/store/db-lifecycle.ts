import path from "path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, checkDbConnection } from "@/db";

let migratePromise: Promise<void> | null = null;
let hasMigratedDb = false;

/**
 * Ensures PostgreSQL schema migrations are applied when a fresh database is started.
 * Intentionally does NOT auto-insert a default user so first-run /setup handles admin creation.
 */
export async function ensureMigrated(): Promise<void> {
  if (hasMigratedDb) return;
  if (migratePromise) return migratePromise;

  migratePromise = (async () => {
    const reg = (await db.execute(
      sql`SELECT to_regclass('public.users') AS users_tbl, to_regclass('drizzle.__drizzle_migrations') AS mig_tbl`
    )) as unknown as Array<{ users_tbl?: string | null; mig_tbl?: string | null }>;

    const hasUsersTable = Boolean(reg[0]?.users_tbl);
    const hasMigrationsTable = Boolean(reg[0]?.mig_tbl);

    if (!hasUsersTable || hasMigrationsTable) {
      await migrate(db, {
        migrationsFolder: path.join(process.cwd(), "src/db/migrations"),
      });
    } else {
      // Legacy db:push databases without __drizzle_migrations table: apply idempotent schema extensions
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "goal_name" varchar(150) DEFAULT 'Mortgage Deposit Goal' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "target_date" date DEFAULT '2029-07-01' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "location_code" varchar(20) DEFAULT 'SA' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "custom_location_name" varchar(150)`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "is_first_home_buyer" boolean DEFAULT true NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "custom_stamp_duty" numeric(12, 2)`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "use_live_liquid_savings" boolean DEFAULT true NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "use_fhss" boolean DEFAULT false NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "fhss_marginal_tax_rate_pct" numeric(5, 2) DEFAULT '32.50' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "use_dhoas" boolean DEFAULT false NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_mode" varchar(20) DEFAULT 'auto' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_enlistment_date" date`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_service_type" varchar(20) DEFAULT 'permanent' NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_monthly_subsidy" numeric(12, 2)`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_loan_cap" numeric(12, 2)`
      );
      await db.execute(
        sql`ALTER TABLE "property_goals" ADD COLUMN IF NOT EXISTS "dhoas_lump_sum_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL`
      );
      await db.execute(
        sql`UPDATE "property_goals" SET "location_code" = 'VIC' WHERE "target_city" = 'Melbourne' AND "location_code" = 'SA'`
      );
      await db.execute(
        sql`UPDATE "property_goals" SET "target_date" = make_date("target_year", 7, 1) WHERE "target_year" <> 2029`
      );
      await db.execute(
        sql`ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cloud_config" jsonb DEFAULT '{}'::jsonb NOT NULL`
      );
      await db.execute(
        sql`ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "tax_deduction_category" varchar(10)`
      );
      await db.execute(
        sql`ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "work_use_percent" numeric(5, 2) DEFAULT '100.00' NOT NULL`
      );
      await db.execute(sql`CREATE TABLE IF NOT EXISTS "tax_profiles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "user_id" uuid NOT NULL,
        "financial_year" varchar(10) NOT NULL,
        "gross_income_override" numeric(12, 2),
        "tax_withheld" numeric(12, 2) DEFAULT '0.00' NOT NULL,
        "franking_credits" numeric(12, 2) DEFAULT '0.00' NOT NULL,
        "fito_offset" numeric(12, 2) DEFAULT '0.00' NOT NULL,
        "medicare_exempt" boolean DEFAULT false NOT NULL,
        "medicare_days_not_exempt" integer DEFAULT 365 NOT NULL,
        "home_office_method" varchar(20) DEFAULT 'fixedRate' NOT NULL,
        "wfh_hours" numeric(8, 2) DEFAULT '0.00' NOT NULL,
        "home_office_actual_cost" numeric(12, 2) DEFAULT '0.00' NOT NULL,
        "home_office_work_percent" numeric(5, 2) DEFAULT '0.00' NOT NULL,
        "laundry_loads" integer DEFAULT 0 NOT NULL,
        "laundry_mixed" boolean DEFAULT false NOT NULL,
        "super_notice_submitted" boolean DEFAULT false NOT NULL,
        "include_fhss_concessional" boolean DEFAULT true NOT NULL,
        "notes" text,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
      )`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS "tax_assets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "user_id" uuid NOT NULL,
        "purchase_date" date NOT NULL,
        "financial_year" varchar(10) NOT NULL,
        "cost" numeric(12, 2) NOT NULL,
        "effective_life_years" numeric(5, 2) NOT NULL,
        "method" varchar(20) DEFAULT 'diminishing' NOT NULL,
        "work_use_percent" numeric(5, 2) DEFAULT '100.00' NOT NULL,
        "description" varchar(255) NOT NULL,
        "notes" text,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
      )`);
      await db.execute(sql`DO $$ BEGIN
        ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$`);
      await db.execute(sql`DO $$ BEGIN
        ALTER TABLE "tax_assets" ADD CONSTRAINT "tax_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$`);
      await db.execute(
        sql`CREATE UNIQUE INDEX IF NOT EXISTS "tax_profiles_user_fy_idx" ON "tax_profiles" USING btree ("user_id","financial_year")`
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS "tax_profiles_user_idx" ON "tax_profiles" USING btree ("user_id")`
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS "tax_assets_user_idx" ON "tax_assets" USING btree ("user_id")`
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS "tax_assets_fy_idx" ON "tax_assets" USING btree ("financial_year")`
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS "transactions_user_date_created_idx" ON "transactions" USING btree ("user_id","date","created_at","id")`
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS "ledger_tx_cat_entry_idx" ON "ledger_entries" USING btree ("transaction_id","category_id","entry_type","is_reversal")`
      );
    }
    hasMigratedDb = true;
  })().finally(() => {
    migratePromise = null;
  });

  return migratePromise;
}

export async function isDbReady(): Promise<boolean> {
  if (
    process.env.CORECAPITAL_USE_IN_MEMORY === "true" ||
    (process.env.NODE_ENV === "test" && !process.env.TEST_DATABASE_URL)
  ) {
    return false;
  }

  const isStrictProduction =
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build";

  const connected = await checkDbConnection();
  if (!connected) {
    if (isStrictProduction) {
      throw new Error(
        "PostgreSQL database is unavailable. Check database connectivity and retry."
      );
    }
    return false;
  }
  try {
    await ensureMigrated();
    return true;
  } catch (error) {
    console.error("[CoreCapital] Database migration check failed:", error);
    if (isStrictProduction) {
      throw new Error(
        "PostgreSQL database migration failed. Check server logs before continuing."
      );
    }
    return false;
  }
}
