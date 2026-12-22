ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "tax_deduction_category" varchar(10);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "work_use_percent" numeric(5, 2) DEFAULT '100.00' NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tax_profiles" (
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
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tax_assets" (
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
);--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "tax_assets" ADD CONSTRAINT "tax_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tax_profiles_user_fy_idx" ON "tax_profiles" USING btree ("user_id","financial_year");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_profiles_user_idx" ON "tax_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_assets_user_idx" ON "tax_assets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_assets_fy_idx" ON "tax_assets" USING btree ("financial_year");
