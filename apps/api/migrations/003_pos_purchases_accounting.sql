-- POS billing, purchases, returns, shifts, counters, 2FA, accounting and reports.

-- ── Settings, 2FA, password reset ──────────────────────────────────────────
ALTER TABLE businesses ADD COLUMN settings jsonb NOT NULL DEFAULT '{}', ADD COLUMN address text, ADD COLUMN locked_until date;
ALTER TABLE users ADD COLUMN totp_secret_enc text, ADD COLUMN totp_enabled_at timestamptz;
ALTER TABLE memberships ADD COLUMN pin_hash text, ADD COLUMN pin_failures int NOT NULL DEFAULT 0;

-- Short-lived single-use tokens: password reset links and the second step of a 2FA login.
CREATE TABLE auth_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('password_reset', 'totp_login')),
  user_id uuid NOT NULL REFERENCES users,
  business_id uuid REFERENCES businesses,
  token_hash text NOT NULL UNIQUE,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Counters, registered devices, manager overrides ────────────────────────
CREATE TABLE counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  location_id uuid NOT NULL REFERENCES locations,
  name text NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{1,4}$'),
  device_key_hash text UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT counters_code UNIQUE (business_id, code)
);

CREATE TABLE overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  granted_by uuid NOT NULL REFERENCES users,
  permission text NOT NULL,
  max_value numeric NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by uuid
);

-- ── Catalog extras ─────────────────────────────────────────────────────────
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  name text NOT NULL,
  CONSTRAINT categories_name UNIQUE (business_id, name)
);
ALTER TABLE products ADD COLUMN category_id uuid REFERENCES categories, ADD COLUMN unit text NOT NULL DEFAULT 'pcs';
ALTER TABLE product_variants ADD COLUMN reorder_level numeric(14,3) NOT NULL DEFAULT 0;

CREATE TABLE barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  variant_id uuid NOT NULL REFERENCES product_variants,
  code text NOT NULL,
  is_internal boolean NOT NULL DEFAULT false,
  CONSTRAINT barcodes_code UNIQUE (business_id, code)
);

CREATE TABLE price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  variant_id uuid NOT NULL REFERENCES product_variants,
  field text NOT NULL,
  old_paise bigint,
  new_paise bigint,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE parties ADD COLUMN credit_limit_paise bigint, ADD COLUMN address text;

-- ── Shifts ─────────────────────────────────────────────────────────────────
CREATE TABLE cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  counter_id uuid NOT NULL REFERENCES counters,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  opening_float_paise bigint NOT NULL CHECK (opening_float_paise >= 0),
  closed_by uuid,
  closed_at timestamptz,
  expected_paise bigint,
  counted_paise bigint,
  variance_paise bigint
);
CREATE UNIQUE INDEX cash_sessions_one_open ON cash_sessions (counter_id) WHERE status = 'open';

CREATE TABLE cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  session_id uuid NOT NULL REFERENCES cash_sessions,
  kind text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  note text,
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Sales ──────────────────────────────────────────────────────────────────
CREATE TABLE sales_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  location_id uuid NOT NULL REFERENCES locations,
  counter_id uuid REFERENCES counters,
  cash_session_id uuid REFERENCES cash_sessions,
  number text NOT NULL,
  invoice_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  channel text NOT NULL CHECK (channel IN ('pos', 'online')),
  doc_type text NOT NULL CHECK (doc_type IN ('tax_invoice', 'bill_of_supply')),
  party_id uuid REFERENCES parties,
  customer_snapshot jsonb,
  inter_state boolean NOT NULL DEFAULT false,
  subtotal_paise bigint NOT NULL,
  discount_paise bigint NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  round_off_paise bigint NOT NULL,
  total_paise bigint NOT NULL,
  credit_paise bigint NOT NULL DEFAULT 0,  -- part of the bill sold on credit (udhaar)
  balance_paise bigint NOT NULL DEFAULT 0, -- of which still unpaid
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
  void_reason text,
  voided_by uuid,
  voided_at timestamptz,
  order_id uuid REFERENCES orders,
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number)
);

CREATE TABLE sales_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  invoice_id uuid NOT NULL REFERENCES sales_invoices,
  variant_id uuid NOT NULL REFERENCES product_variants,
  description text NOT NULL,
  hsn_code text,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price_paise bigint NOT NULL,
  discount_paise bigint NOT NULL,
  taxable_paise bigint NOT NULL,
  tax_rate_bps int NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  total_paise bigint NOT NULL,
  unit_cost_paise numeric(18,4) NOT NULL
);
CREATE INDEX sales_invoice_lines_invoice ON sales_invoice_lines (invoice_id);

CREATE TABLE held_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  counter_id uuid REFERENCES counters,
  user_id uuid NOT NULL,
  label text,
  cart jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  invoice_id uuid NOT NULL REFERENCES sales_invoices,
  number text NOT NULL,
  note_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  party_id uuid REFERENCES parties,
  reason text NOT NULL,
  refund_method text NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  total_paise bigint NOT NULL,
  cash_session_id uuid REFERENCES cash_sessions,
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number)
);

CREATE TABLE credit_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  credit_note_id uuid NOT NULL REFERENCES credit_notes,
  invoice_line_id uuid NOT NULL REFERENCES sales_invoice_lines,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  restock boolean NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  total_paise bigint NOT NULL
);

-- ── Purchases ──────────────────────────────────────────────────────────────
CREATE TABLE purchase_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  location_id uuid NOT NULL REFERENCES locations,
  party_id uuid NOT NULL REFERENCES parties,
  supplier_invoice_no text NOT NULL,
  bill_date date NOT NULL,
  inter_state boolean NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  total_paise bigint NOT NULL,
  balance_paise bigint NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  posted_by uuid,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_bills_supplier_no UNIQUE (business_id, party_id, supplier_invoice_no)
);

CREATE TABLE purchase_bill_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  bill_id uuid NOT NULL REFERENCES purchase_bills,
  variant_id uuid NOT NULL REFERENCES product_variants,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  returned_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK (returned_qty <= qty),
  unit_cost_paise bigint NOT NULL,
  discount_paise bigint NOT NULL,
  taxable_paise bigint NOT NULL,
  tax_rate_bps int NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  igst_paise bigint NOT NULL,
  total_paise bigint NOT NULL
);

-- ── Payments: counter tenders, party payments, partial refunds, UPI QR ─────
ALTER TABLE payments
  ADD COLUMN invoice_id uuid REFERENCES sales_invoices,
  ADD COLUMN cash_session_id uuid REFERENCES cash_sessions,
  ADD COLUMN status text NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded', 'void')),
  ADD COLUMN note text,
  ADD COLUMN created_by uuid;
DROP INDEX refunds_one_active; -- partial refunds: the sum is checked under a row lock instead
ALTER TABLE refunds ADD COLUMN credit_note_id uuid REFERENCES credit_notes;

CREATE TABLE upi_qr_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  counter_id uuid REFERENCES counters,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  provider_qr_id text UNIQUE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'closed')),
  payment_id uuid REFERENCES payments,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Online fulfilment ──────────────────────────────────────────────────────
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
  'pending_payment', 'placed', 'payment_review', 'expired', 'cancelled', 'packed', 'ready_for_pickup', 'collected', 'returned'));
ALTER TABLE orders ADD COLUMN invoice_id uuid REFERENCES sales_invoices;

-- ── Accounting ─────────────────────────────────────────────────────────────
CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  expense_date date NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  gst_paise bigint NOT NULL DEFAULT 0,
  paid_from text NOT NULL,
  party_id uuid REFERENCES parties,
  note text,
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  provider_ref text NOT NULL UNIQUE,
  amount_paise bigint NOT NULL,
  fees_paise bigint NOT NULL,
  tax_paise bigint NOT NULL,
  utr text,
  settled_at timestamptz,
  journal_entry_id uuid REFERENCES journal_entries
);

-- ── Stock counts and notifications ─────────────────────────────────────────
CREATE TABLE stock_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  location_id uuid NOT NULL REFERENCES locations,
  status text NOT NULL DEFAULT 'counting' CHECK (status IN ('counting', 'posted', 'cancelled')),
  note text,
  started_by uuid,
  posted_by uuid,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_count_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  count_id uuid NOT NULL REFERENCES stock_counts,
  variant_id uuid NOT NULL REFERENCES product_variants,
  system_qty numeric(14,3) NOT NULL,
  counted_qty numeric(14,3) NOT NULL CHECK (counted_qty >= 0),
  counted_by uuid,
  counted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (count_id, variant_id)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  type text NOT NULL,
  title text NOT NULL,
  data jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Row-level security and grants for the new tables ───────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['counters', 'overrides', 'categories', 'barcodes', 'price_history', 'cash_sessions',
    'cash_movements', 'sales_invoices', 'sales_invoice_lines', 'held_bills', 'credit_notes', 'credit_note_lines',
    'purchase_bills', 'purchase_bill_lines', 'upi_qr_requests', 'expenses', 'settlements', 'stock_counts',
    'stock_count_lines', 'notifications']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (business_id = app_business() OR app_system())
      WITH CHECK (business_id = app_business() OR app_system())', t);
  END LOOP;
END $$;
ALTER TABLE auth_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_only ON auth_tickets TO retail_app USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO retail_app;
REVOKE UPDATE, DELETE ON audit_logs, journal_entries, journal_lines, stock_movements FROM retail_app;
REVOKE ALL ON schema_migrations FROM retail_app;
