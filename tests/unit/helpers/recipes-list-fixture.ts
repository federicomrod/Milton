// Synthetic company for the recipes-list tests (A1). Made-up names only.
import { createFakeDb, type FakeDb, type Row } from "./fake-supabase";

export const CO = "co-1";

export const ING = [
  { id: "i-cafe", name: "Café de prueba", default_unit: "lb" },
  { id: "i-leche", name: "Leche de prueba", default_unit: "lb" },
  { id: "i-sin", name: "Insumo sin precio", default_unit: "lb" },
];

const entry = (id: string, unitCost: number): Row => ({
  id: `ce-${id}`,
  company_id: CO,
  ingredient_id: id,
  supplier_id: null,
  source_type: "import",
  source_id: null,
  cost_date: "2026-04-01",
  effective_date: "2026-04-01",
  date_source: "dated_price_list",
  quantity: 1,
  unit: "lb",
  total_cost: unitCost,
  unit_cost: unitCost,
  normalized_unit: "lb",
  normalized_unit_cost: unitCost,
  currency: "USD",
  created_at: "2026-04-01T00:00:00Z",
});

export const dish = (
  id: string,
  name: string,
  price: number | null,
  over: Row = {}
): Row => ({
  id,
  company_id: CO,
  name,
  category: "bebidas",
  selling_price: price,
  currency: "USD",
  status: "active",
  is_live: true,
  location_id: null,
  brand_id: null,
  source_type: "import",
  source_id: "batch-1",
  ...over,
});

export const recipe = (id: string, menu: string, over: Row = {}): Row => ({
  id,
  company_id: CO,
  menu_item_id: menu,
  name: id,
  status: "draft",
  serving_quantity: null,
  serving_unit: null,
  source_type: "import",
  source_id: "batch-1",
  ...over,
});

export const version = (
  id: string,
  rec: string,
  menu: string,
  over: Row = {}
): Row => ({
  id,
  company_id: CO,
  recipe_id: rec,
  menu_item_id: menu,
  version_number: 1,
  status: "in_review",
  effective_date: null,
  source_type: "import",
  notes: "Importada del Excel",
  created_at: "2026-05-01T00:00:00Z",
  approved_at: null,
  ...over,
});

export const line = (
  id: string,
  versionId: string,
  ingredient: string,
  quantity = 2
): Row => ({
  id,
  company_id: CO,
  recipe_version_id: versionId,
  input_type: "ingredient",
  ingredient_id: ingredient,
  component_id: null,
  quantity,
  unit: "lb",
  unit_cost: null,
  cost_source: "excel_line",
});

export const link = (
  id: string,
  odoo: number,
  menu: string | null,
  over: Row = {}
): Row => ({
  id,
  company_id: CO,
  location_id: null,
  odoo_product_id: odoo,
  odoo_name: `Producto ${odoo}`,
  classification: "plato_preparado",
  menu_item_id: menu,
  link_state: "sugerido",
  confirmed_by: null,
  confirmed_at: null,
  confirmed_how: null,
  evidence: {},
  ...over,
});

/** Base tables every test needs (prices: café 3, leche 1, «sin precio» none). */
export function baseTables(extra: Record<string, Row[]> = {}) {
  return {
    companies: [{ id: CO, name: "Casa Prueba", preferred_language: "es" }],
    ingredients: ING.map((i) => ({ ...i, company_id: CO })),
    ingredient_cost_entries: [entry("i-cafe", 3), entry("i-leche", 1)],
    ...extra,
  };
}

export function fixtureDb(extra: Record<string, Row[]> = {}): FakeDb {
  return createFakeDb(baseTables(extra));
}
