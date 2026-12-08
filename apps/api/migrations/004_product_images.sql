-- Product photos. The files live in storage (core/storage.ts); this table is the index.
-- The first photo (lowest position) is the one the storefront shows on the shelf.
CREATE TABLE product_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses,
  product_id uuid NOT NULL REFERENCES products,
  file_key text NOT NULL UNIQUE,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes int NOT NULL,
  width int NOT NULL,
  height int NOT NULL,
  position int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_images_product ON product_images (product_id, position);

ALTER TABLE product_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON product_images USING (business_id = app_business() OR app_system())
  WITH CHECK (business_id = app_business() OR app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON product_images TO retail_app;
