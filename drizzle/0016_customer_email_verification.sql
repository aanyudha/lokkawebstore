CREATE TABLE "customer_email_challenges" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "customer_id" uuid NOT NULL REFERENCES "public"."customers"("id") ON DELETE cascade,
  "purpose" text NOT NULL,
  "flow_token_hash" text NOT NULL UNIQUE,
  "code_hash" text NOT NULL,
  "return_to" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "attempts_remaining" integer NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_sent_at" timestamp with time zone NOT NULL,
  "delivered_at" timestamp with time zone,
  CONSTRAINT "customer_email_challenge_purpose" CHECK ("purpose" IN ('REGISTER_VERIFY', 'LOGIN_VERIFY')),
  CONSTRAINT "customer_email_challenge_attempts" CHECK ("attempts_remaining" BETWEEN 0 AND 5)
);
--> statement-breakpoint
CREATE INDEX "customer_email_challenges_customer_sent_idx" ON "customer_email_challenges" ("customer_id", "last_sent_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "customer_email_challenges_active_unique" ON "customer_email_challenges" ("customer_id", "purpose") WHERE "consumed_at" IS NULL;
