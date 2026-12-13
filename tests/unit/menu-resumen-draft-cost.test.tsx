// @vitest-environment jsdom
// Menú › Resumen without POS products: a dish whose only recipe is a draft
// (in_review) shows «Borrador · costo estimado $X» (or «costo pendiente»),
// never «Sin receta» or $0. Drafts are display only: KPIs, totals and the
// approved rows are identical with or without them. Synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchProfitabilityData } from "@/lib/restaurant/profitability-server";
import { MenuProfitabilityTable } from "@/components/restaurant/cockpit/MenuProfitabilityTable";
import { createCappedSupabase, type MockRow } from "./helpers/capped-supabase";

const CO = "co-draft";
afterEach(cleanup);

const dish = (id: string, name: string, price = 10): MockRow => ({
  id,
  company_id: CO,
  name,
  category: "platos",
  selling_price: price,
  currency: "USD",
  status: "active",
  is_live: true,
  brand_id: null,
  location_id: null,
});
const recipe = (id: string, menu: string): MockRow => ({
  id,
  company_id: CO,
  menu_item_id: menu,
  status: "active",
  source_type: "import",
  workbook_cost_match: null,
});
const line = (
  id: string,
  owner: string,
  key: string,
  ing: string
): MockRow => ({
  id,
  company_id: CO,
  [key]: owner,
  input_type: "ingredient",
  ingredient_id: ing,
  component_id: null,
  quantity: 2,
  unit: "lb",
});
const version = (
  id: string,
  rec: string,
  menu: string,
  status: string
): MockRow => ({
  id,
  company_id: CO,
  recipe_id: rec,
  menu_item_id: menu,
  version_number: 1,
  status,
  effective_date: null,
  source_type: "import",
});
const cost: MockRow = {
  id: "ce-1",
  company_id: CO,
  ingredient_id: "ing-priced",
  supplier_id: null,
  source_type: "import",
  source_id: null,
  cost_date: "2026-04-01",
  created_at: "2026-04-01T00:00:00Z",
  quantity: 1,
  unit: "lb",
  total_cost: 3,
  unit_cost: 3,
  normalized_unit: "lb",
  normalized_unit_cost: 3,
  currency: "USD",
  notes: null,
};

function client(withDrafts: boolean) {
  const drafts = withDrafts;
  return createCappedSupabase({
    userId: "u1",
    tables: {
      companies: [{ id: CO, name: "Casa Prueba", preferred_language: "es" }],
      restaurant_pos_connections: [],
      restaurant_locations: [{ id: "loc-1", company_id: CO, country: "SV" }],
      pos_sales_items: [],
      pos_item_mappings: [],
      agent_runs: [],
      suppliers: [],
      supplier_ingredients: [],
      supplier_invoices: [],
      prepared_components: [],
      component_recipes: [],
      component_recipe_inputs: [],
      component_recipe_versions: [],
      component_recipe_version_inputs: [],
      menu_items: [
        dish("mi-approved", "Plato aprobado"),
        dish("mi-draft", "Plato borrador"),
        dish("mi-pending", "Plato pendiente"),
        dish("mi-none", "Plato sin receta"),
      ],
      recipes: [
        recipe("rec-a", "mi-approved"),
        ...(drafts
          ? [recipe("rec-d", "mi-draft"), recipe("rec-p", "mi-pending")]
          : []),
      ],
      menu_recipe_inputs: [
        line("ri-a", "rec-a", "recipe_id", "ing-priced"),
        ...(drafts
          ? [
              line("ri-d", "rec-d", "recipe_id", "ing-priced"),
              line("ri-p", "rec-p", "recipe_id", "ing-unpriced"),
            ]
          : []),
      ],
      ingredients: [
        { id: "ing-priced", company_id: CO, name: "Queso", default_unit: "lb" },
        { id: "ing-unpriced", company_id: CO, name: "Sal", default_unit: "lb" },
      ],
      ingredient_cost_entries: [cost],
      recipe_versions: [
        version("rv-a", "rec-a", "mi-approved", "approved"),
        ...(drafts
          ? [
              version("rv-d", "rec-d", "mi-draft", "in_review"),
              version("rv-p", "rec-p", "mi-pending", "in_review"),
            ]
          : []),
      ],
      recipe_version_inputs: [
        line("rvi-a", "rv-a", "recipe_version_id", "ing-priced"),
        ...(drafts
          ? [
              line("rvi-d", "rv-d", "recipe_version_id", "ing-priced"),
              line("rvi-p", "rv-p", "recipe_version_id", "ing-unpriced"),
            ]
          : []),
      ],
    },
  }) as unknown as SupabaseClient;
}

describe("Menú › Resumen drafts (no POS products)", () => {
  it("computes a display-only draft cost, «pending» when it cannot, and none for no recipe", async () => {
    const data = await fetchProfitabilityData(client(true), CO);
    const by = (id: string) =>
      data.marginRows.find((r) => r.menu_item_id === id)!;
    expect(by("mi-draft").draft).toEqual({ state: "estimated", cost: 6 });
    expect(by("mi-pending").draft).toEqual({ state: "pending", cost: null });
    expect(by("mi-none").draft ?? null).toBeNull();
    expect(by("mi-approved").draft ?? null).toBeNull();
    // The calculation path is still approved-only.
    expect(by("mi-draft").cost.status).toBe("missing_recipe");
    expect(by("mi-draft").cost.cost).toBeNull();
  });

  it("KPIs, totals and the approved row are the same with or without drafts", async () => {
    const withDrafts = await fetchProfitabilityData(client(true), CO);
    const without = await fetchProfitabilityData(client(false), CO);
    expect(withDrafts.kpis).toEqual(without.kpis);
    const approved = (d: typeof withDrafts) =>
      d.marginRows.find((r) => r.menu_item_id === "mi-approved");
    expect(approved(withDrafts)).toEqual(approved(without));
  });

  it("the table shows «Borrador · costo estimado $X», «costo pendiente» and «Sin receta»", async () => {
    const data = await fetchProfitabilityData(client(true), CO);
    render(
      <MenuProfitabilityTable rows={data.marginRows} currency="USD" lang="es" />
    );
    const rowOf = (name: string) =>
      screen.getByText(name).closest("tr") as HTMLElement;
    expect(rowOf("Plato borrador").textContent).toContain(
      "Borrador · costo estimado $6.00"
    );
    expect(rowOf("Plato borrador").textContent).not.toContain("Sin receta");
    expect(rowOf("Plato pendiente").textContent).toContain(
      "Borrador · costo pendiente"
    );
    expect(
      within(rowOf("Plato sin receta")).getByText("Sin receta")
    ).toBeTruthy();
    // A draft never shows a margin.
    const cells = rowOf("Plato borrador").querySelectorAll("td");
    expect(cells[6].textContent).toBe("—");
  });
});
