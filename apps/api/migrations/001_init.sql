-- Core schema: tenancy, staff, customers, ledger (journal + stock), catalog, online orders, payments.
-- Money is bigint paise. Quantities numeric(14,3). See docs/DATA_MODEL.md.

CREATE FUNCTION app_business() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.business_id', true), '')::uuid $$;
CREATE FUNCTION app_system() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(current_setting('app.system', true), '') = 'on' $$;

-- ── Global tables (no tenant) ──────────────────────────────────────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL CONSTRAINT businesses_slug UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  gstin text,
  state_code text,
  gst_scheme text NOT NULL DEFAULT 'regular' CHECK (gst_scheme IN ('regular', 'composition')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Staff ──────────────────────────────────────────────────────────────────
CREATE TABLE locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  name text NOT NULL,
  state_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  name text NOT NULL,
  permissions text[] NOT NULL,
  limits jsonb NOT NULL DEFAULT '{}',
  UNIQUE (business_id, name)
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  user_id uuid NOT NULL REFERENCES users,
  role_id uuid NOT NULL REFERENCES roles,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, user_id)
);

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  role_id uuid NOT NULL REFERENCES roles,
  name text NOT NULL,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL REFERENCES users,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Parties (customers & suppliers) ────────────────────────────────────────
CREATE TABLE parties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  type text NOT NULL CHECK (type IN ('customer', 'supplier', 'both')),
  name text NOT NULL DEFAULT '',
  phone text,
  email text,
  gstin text,
  state_code text,
  phone_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX parties_phone ON parties (business_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE otp_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  phone text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_codes_lookup ON otp_codes (business_id, phone, created_at DESC);

-- Sessions are global: looked up by token before the business is known.
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('staff', 'customer')),
  business_id uuid NOT NULL REFERENCES businesses,
  user_id uuid REFERENCES users,
  party_id uuid REFERENCES parties,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK ((kind = 'staff') = (user_id IS NOT NULL) AND (kind = 'customer') = (party_id IS NOT NULL))
);
CREATE INDEX sessions_user ON sessions (user_id, business_id) WHERE revoked_at IS NULL;

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  user_id uuid,
  action text NOT NULL,
  entity_type text,
  entity_id uuid,
  data jsonb,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Accounting ─────────────────────────────────────────────────────────────
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  is_system boolean NOT NULL DEFAULT false,
  UNIQUE (business_id, code)
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  entry_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  source_type text NOT NULL,
  source_id uuid,
  narration text NOT NULL,
  reversal_of uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES journal_entries,
  business_id uuid NOT NULL REFERENCES businesses,
  account_id uuid NOT NULL REFERENCES accounts,
  party_id uuid REFERENCES parties,
  debit_paise bigint NOT NULL DEFAULT 0,
  credit_paise bigint NOT NULL DEFAULT 0,
  CHECK (debit_paise >= 0 AND credit_paise >= 0 AND (debit_paise = 0) <> (credit_paise = 0))
);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX journal_lines_account ON journal_lines (account_id);
CREATE INDEX journal_lines_party ON journal_lines (party_id) WHERE party_id IS NOT NULL;

-- An unbalanced entry can never commit, whatever the app does.
CREATE FUNCTION check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint;
BEGIN
  SELECT coalesce(sum(debit_paise), 0), coalesce(sum(credit_paise), 0) INTO d, c
  FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced (debit %, credit %)', NEW.entry_id, d, c USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

-- ── Catalog ────────────────────────────────────────────────────────────────
CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  name text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  hsn_code text,
  tax_rate_bps int NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  is_online boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_slug UNIQUE (business_id, slug)
);

CREATE TABLE product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  product_id uuid NOT NULL REFERENCES products,
  sku text NOT NULL,
  option_values jsonb NOT NULL DEFAULT '{}',
  price_paise bigint NOT NULL CHECK (price_paise >= 0),
  mrp_paise bigint CHECK (mrp_paise IS NULL OR mrp_paise >= price_paise),
  archived_at timestamptz,
  CONSTRAINT variants_sku UNIQUE (business_id, sku)
);

-- ── Inventory ──────────────────────────────────────────────────────────────
CREATE TABLE stock_levels (
  business_id uuid NOT NULL REFERENCES businesses,
  variant_id uuid NOT NULL REFERENCES product_variants,
  location_id uuid NOT NULL REFERENCES locations,
  on_hand numeric(14,3) NOT NULL DEFAULT 0,
  reserved numeric(14,3) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  avg_cost_paise numeric(18,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (variant_id, location_id)
);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  variant_id uuid NOT NULL REFERENCES product_variants,
  location_id uuid NOT NULL REFERENCES locations,
  qty numeric(14,3) NOT NULL CHECK (qty <> 0),
  type text NOT NULL,
  unit_cost_paise numeric(18,4) NOT NULL,
  ref_type text,
  ref_id uuid,
  reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_variant ON stock_movements (variant_id, location_id, created_at);

CREATE TABLE doc_counters (
  business_id uuid NOT NULL REFERENCES businesses,
  name text NOT NULL,
  next_value bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (business_id, name)
);

-- ── Online orders ──────────────────────────────────────────────────────────
-- Reserved stock = lines of orders in pending_payment / placed / payment_review.
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  number text NOT NULL,
  party_id uuid NOT NULL REFERENCES parties,
  location_id uuid NOT NULL REFERENCES locations,
  status text NOT NULL CHECK (status IN ('pending_payment', 'placed', 'payment_review', 'expired', 'cancelled')),
  fulfilment_type text NOT NULL DEFAULT 'pickup' CHECK (fulfilment_type IN ('pickup')),
  total_paise bigint NOT NULL CHECK (total_paise > 0),
  razorpay_order_id text UNIQUE,
  payment_id uuid,
  expires_at timestamptz,
  placed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number)
);
CREATE INDEX orders_pending ON orders (created_at) WHERE status = 'pending_payment';

CREATE TABLE order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  order_id uuid NOT NULL REFERENCES orders,
  variant_id uuid NOT NULL REFERENCES product_variants,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price_paise bigint NOT NULL,
  total_paise bigint NOT NULL
);

-- ── Payments ───────────────────────────────────────────────────────────────
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  method text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  party_id uuid REFERENCES parties,
  order_id uuid REFERENCES orders,
  provider_ref text,
  journal_entry_id uuid REFERENCES journal_entries,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_provider_ref UNIQUE (method, provider_ref)
);
ALTER TABLE orders ADD FOREIGN KEY (payment_id) REFERENCES payments;

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  payment_id uuid NOT NULL REFERENCES payments,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL CHECK (status IN ('pending', 'processed', 'failed')),
  provider_ref text UNIQUE,
  reason text,
  journal_entry_id uuid REFERENCES journal_entries,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- shortcut: one full refund per payment; partial refunds arrive with credit notes (Phase 3)
CREATE UNIQUE INDEX refunds_one_active ON refunds (payment_id) WHERE status <> 'failed';

-- Global: the business is unknown until the payload is parsed.
CREATE TABLE gateway_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error text,
  UNIQUE (provider, event_id)
);

CREATE TABLE idempotency_keys (
  business_id uuid NOT NULL REFERENCES businesses,
  key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, key)
);

-- ── Row-level security: every tenant row is visible only to its business ───
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['locations', 'roles', 'memberships', 'invites', 'parties', 'otp_codes',
    'audit_logs', 'accounts', 'journal_entries', 'journal_lines', 'products', 'product_variants',
    'stock_levels', 'stock_movements', 'doc_counters', 'orders', 'order_lines', 'payments', 'refunds',
    'idempotency_keys']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (business_id = app_business() OR app_system())
      WITH CHECK (business_id = app_business() OR app_system())', t);
  END LOOP;
END $$;
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON businesses USING (id = app_business() OR app_system())
  WITH CHECK (id = app_business() OR app_system());

-- ── Runtime role: posted ledgers and the audit log are append-only ─────────
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO retail_app;
REVOKE UPDATE, DELETE ON audit_logs, journal_entries, journal_lines, stock_movements FROM retail_app;
REVOKE ALL ON schema_migrations FROM retail_app;
