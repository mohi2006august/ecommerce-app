-- Shop the look: a product whose photo shows a whole outfit lists the other products in it (the top
-- under the coat, the jeans, the bag), each sold on its own with its own price and stock.
-- The same piece can be in many looks.
CREATE TABLE look_items (
  business_id uuid NOT NULL REFERENCES businesses,
  product_id uuid NOT NULL REFERENCES products,
  item_product_id uuid NOT NULL REFERENCES products,
  position int NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, item_product_id),
  CHECK (product_id <> item_product_id)
);
CREATE INDEX look_items_item ON look_items (item_product_id);

ALTER TABLE look_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE look_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON look_items USING (business_id = app_business() OR app_system())
  WITH CHECK (business_id = app_business() OR app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON look_items TO retail_app;
