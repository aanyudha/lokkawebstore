ALTER TYPE sale_source ADD VALUE 'PRE_ORDER' BEFORE 'POS';
ALTER TYPE finance_category ADD VALUE 'PO_DEPOSIT' BEFORE 'WEBSTORE_ORDER';
ALTER TYPE finance_category ADD VALUE 'PO_FINAL_PAYMENT' BEFORE 'WEBSTORE_ORDER';
--> statement-breakpoint
CREATE TYPE pre_order_status AS ENUM ('DRAFT', 'AWAITING_DEPOSIT', 'DEPOSIT_PAID', 'IN_PRODUCTION', 'FINAL_INVOICE_ISSUED', 'FULLY_PAID', 'COMPLETED', 'CANCELLED');
CREATE TYPE pre_order_payment_kind AS ENUM ('DEPOSIT', 'FINAL');
CREATE TABLE pre_order_counters (
  date date PRIMARY KEY,
  next_sequence integer NOT NULL
);
CREATE TABLE pre_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  customer_name_snapshot text NOT NULL,
  customer_email_snapshot text NOT NULL,
  customer_phone_snapshot text,
  status pre_order_status NOT NULL DEFAULT 'DRAFT',
  agreed_total bigint NOT NULL,
  deposit_required bigint NOT NULL,
  target_date date,
  notes text,
  internal_notes text,
  created_by uuid NOT NULL REFERENCES admin_users(id),
  opened_at timestamptz,
  opened_by uuid REFERENCES admin_users(id),
  production_at timestamptz,
  production_by uuid REFERENCES admin_users(id),
  completed_at timestamptz,
  completed_by uuid REFERENCES admin_users(id),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pre_orders_deposit_check CHECK (deposit_required > 0 AND deposit_required <= agreed_total),
  CONSTRAINT pre_orders_completion_check CHECK (
    (status = 'COMPLETED' AND completed_at IS NOT NULL AND completed_by IS NOT NULL)
    OR (status <> 'COMPLETED' AND completed_at IS NULL AND completed_by IS NULL)
  )
);
CREATE INDEX pre_orders_customer_idx ON pre_orders(customer_id, created_at);
CREATE INDEX pre_orders_status_idx ON pre_orders(status, created_at);
CREATE INDEX pre_orders_completion_idx ON pre_orders(completed_at) WHERE status = 'COMPLETED';
--> statement-breakpoint
CREATE TABLE pre_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_order_id uuid NOT NULL REFERENCES pre_orders(id),
  position integer NOT NULL,
  description text NOT NULL,
  quantity integer NOT NULL,
  unit_price bigint NOT NULL,
  line_total bigint NOT NULL,
  unit_cost_snapshot bigint,
  cost_recorded_by uuid REFERENCES admin_users(id),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pre_order_items_amount_check CHECK (
    quantity > 0 AND unit_price > 0 AND line_total = quantity::numeric * unit_price
    AND (unit_cost_snapshot IS NULL OR unit_cost_snapshot >= 0)
  )
);
CREATE UNIQUE INDEX pre_order_items_position_uidx ON pre_order_items(pre_order_id, position);
CREATE TABLE pre_order_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_order_id uuid NOT NULL REFERENCES pre_orders(id),
  request_id uuid NOT NULL,
  receipt_number text NOT NULL UNIQUE,
  kind pre_order_payment_kind NOT NULL,
  amount_rupiah bigint NOT NULL,
  paid_total_after bigint NOT NULL,
  payment_method payment_method NOT NULL,
  reference text,
  paid_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pre_order_payments_amount_check CHECK (amount_rupiah > 0 AND paid_total_after >= amount_rupiah)
);
CREATE UNIQUE INDEX pre_order_payments_request_uidx ON pre_order_payments(pre_order_id, request_id);
CREATE TABLE pre_order_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_order_id uuid NOT NULL UNIQUE REFERENCES pre_orders(id),
  invoice_number text NOT NULL UNIQUE,
  total bigint NOT NULL,
  payment_credit bigint NOT NULL,
  amount_due bigint NOT NULL,
  issued_at timestamptz NOT NULL,
  due_date date,
  issued_by uuid NOT NULL REFERENCES admin_users(id),
  instructions text,
  CONSTRAINT pre_order_invoices_amount_check CHECK (
    payment_credit >= 0 AND amount_due >= 0 AND total::numeric = payment_credit::numeric + amount_due
  )
);
--> statement-breakpoint
ALTER TABLE financial_transactions
  ADD COLUMN pre_order_payment_id uuid UNIQUE REFERENCES pre_order_payments(id),
  DROP CONSTRAINT financial_transactions_type_enum,
  ADD CONSTRAINT financial_transactions_type_enum CHECK (type IN ('REVENUE', 'CASH_INFLOW', 'MANUAL', 'OPENING_BALANCE', 'SHIPPING_EXPENSE', 'PO_PAYMENT')),
  ADD CONSTRAINT financial_transactions_po_payment CHECK (
    (type = 'PO_PAYMENT' AND pre_order_payment_id IS NOT NULL AND source::text = 'PRE_ORDER'
      AND category::text IN ('PO_DEPOSIT', 'PO_FINAL_PAYMENT') AND direction = 'INCOME' AND sale_id IS NULL AND status = 'POSTED')
    OR (type <> 'PO_PAYMENT' AND pre_order_payment_id IS NULL AND source::text <> 'PRE_ORDER'
      AND category::text NOT IN ('PO_DEPOSIT', 'PO_FINAL_PAYMENT'))
  );
