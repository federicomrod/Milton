// @vitest-environment jsdom
// A stored menu price of 0 (or none) means «Sin precio»: never «$0.00», margin
// and gross profit «—», never -cost; and with 0 POS products the menu reader
// never says «Todos tus platos tienen receta». Synthetic data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  calculateAllMenuItemCosts,
  calculateMenuItemCost,
  type CostingData,
} from "@/lib/restaurant/costing";
import { calculateRestaurantMenuItemMargin } from "@/lib/restaurant/calculations";
import { MenuProfitabilityTable } from "@/components/restaurant/cockpit/MenuProfitabilityTable";
import { MenuReaderCard } from "@/components/restaurant/menu/MenuReaderCard";
import { invalidateEstimateProbe } from "@/lib/restaurant/menu-estimate-probe-cache";
import type { MenuMarginRow } from "@/lib/restaurant/profitability-server";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invalidateEstimateProbe();
});

function data(prices: Record<string, number | null>): CostingData {
  const menuItemsById = new Map(
    Object.entries(prices).map(([id, selling_price]) => [
      id,
      { id, name: id, selling_price, currency: "USD" },
    ])
  );
  const menuRecipesByMenuItemId = new Map(
    Object.keys(prices).map((id) => [
      id,
      { id: `rec-${id}`, menu_item_id: id, status: "active" },
    ])
  );
  const menuRecipeInputsByRecipeId = new Map(
    Object.keys(prices).map((id) => [
      `rec-${id}`,
      [
        {
          input_type: "ingredient" as const,
          ingredient_id: "ing",
          component_id: null,
          quantity: 2,
          unit: "lb",
        },
      ],
    ])
  );
  return {
    ingredientsById: new Map([
      ["ing", { id: "ing", name: "Queso", default_unit: "lb" }],
    ]),
    componentsById: new Map(),
    componentRecipesByComponentId: new Map(),
    componentRecipeInputsByRecipeId: new Map(),
    menuItemsById,
    menuRecipesByMenuItemId,
    menuRecipeInputsByRecipeId,
    costEntriesByIngredientId: new Map([
      [
        "ing",
        [
          {
            id: "ce",
            company_id: "c",
            ingredient_id: "ing",
            supplier_id: null,
            source_type: "import" as const,
            source_id: null,
            cost_date: "2026-04-01",
            quantity: 1,
            unit: "lb",
            total_cost: 3,
            unit_cost: 3,
            normalized_unit: "lb",
            normalized_unit_cost: 3,
            currency: "USD",
            created_at: "2026-04-01T00:00:00Z",
          },
        ],
      ],
    ]),
  };
}

describe("price 0 = «Sin precio» in the math", () => {
  it("gross profit is null (never -cost); a real price is unchanged", () => {
    const d = data({ free: 0, none: null, real: 10 });
    const costs = calculateAllMenuItemCosts(d);
    for (const id of ["free", "none"]) {
      const c = costs.get(id)!;
      expect(c.cost).toBe(6);
      expect(c.gross_profit).toBeNull();
      expect(c.gross_margin_pct).toBeNull();
      expect(c.food_cost_pct).toBeNull();
    }
    const real = calculateMenuItemCost("real", d);
    expect(real.gross_profit).toBe(4);
    expect(real.gross_margin_pct).toBeCloseTo(40);
    expect(real.food_cost_pct).toBeCloseTo(60);
  });

  it("calculateRestaurantMenuItemMargin: no margin amount at price 0", () => {
    const d = data({ free: 0, real: 10 });
    const cost = (id: string) => calculateMenuItemCost(id, d);
    const item = (id: string, price: number) =>
      ({ id, name: id, selling_price: price }) as never;
    expect(
      calculateRestaurantMenuItemMargin(item("free", 0), cost("free") as never)
        .gross_margin_amount
    ).toBeNull();
    expect(
      calculateRestaurantMenuItemMargin(item("real", 10), cost("real") as never)
        .gross_margin_amount
    ).toBe(4);
  });
});

const row = (id: string, price: number | null): MenuMarginRow => {
  const cost = calculateMenuItemCost(id, data({ [id]: price }));
  return {
    menu_item_id: id,
    name: `Plato ${id}`,
    category: null,
    selling_price: price,
    units_sold: 0,
    revenue: 0,
    raw_pos_names: [],
    cost,
    estimated_total_cost: 0,
    estimated_gross_profit: 0,
  };
};

describe("Menú › Resumen legacy table", () => {
  it("price 0 shows «Sin precio» and «—» for margin and gross profit, never $0.00", () => {
    render(
      <MenuProfitabilityTable
        rows={[row("a", 0), row("b", 10)]}
        currency="USD"
        lang="es"
      />
    );
    const a = screen.getByText("Plato a").closest("tr")!;
    expect(a.textContent).not.toContain("$0.00");
    expect(a.querySelector('[data-testid="no-price"]')?.textContent).toBe(
      "Sin precio"
    );
    const cells = a.querySelectorAll("td");
    expect(cells[5].textContent).toBe("$6.00"); // cost still shown
    expect(cells[6].textContent).toBe("—"); // gross profit
    expect(cells[7].textContent).toBe("—"); // margin
    expect(cells[8].textContent).toBe("—"); // food cost
    // A dish sold at a price is unchanged.
    const b = screen.getByText("Plato b").closest("tr")!;
    expect(b.querySelector('[data-testid="no-price"]')).toBeNull();
    expect(b.querySelectorAll("td")[4].textContent).toBe("$10.00");
    expect(b.querySelectorAll("td")[7].textContent).toBe("40.0%");
  });
});

const probe = (body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({ ok: true, status: 200, json: async () => body })
    )
  );
const card = (usesPosProducts: boolean) =>
  render(
    <MenuReaderCard
      canEdit
      companyId="co-1"
      noRecipeDishes={0}
      usesPosProducts={usesPosProducts}
      locationId={null}
      onDone={() => undefined}
    />
  );

describe("«Todos tus platos tienen receta»", () => {
  it("with 0 POS products it is never shown; imported recipes read as drafts", async () => {
    probe({
      available: true,
      eligible: 0,
      uses_pos_products: false,
      imported_recipes: true,
    });
    card(false);
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "Tus recetas importadas están como borrador."
      )
    );
    expect(document.body.textContent).not.toContain(
      "Todos tus platos tienen receta"
    );
  });

  it("with 0 POS products and no recipes at all it shows neither line", async () => {
    probe({
      available: true,
      eligible: 0,
      uses_pos_products: false,
      imported_recipes: false,
    });
    card(false);
    await screen.findByTestId("menu-reader-card");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(document.body.textContent).not.toContain(
      "Todos tus platos tienen receta"
    );
    expect(document.body.textContent).not.toContain("importadas");
  });

  it("with POS products and nothing left to estimate it keeps today's text", async () => {
    probe({ available: true, eligible: 0, uses_pos_products: true });
    card(true);
    expect(await screen.findByTestId("menu-reader-card-done")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Todos tus platos tienen receta"
    );
  });
});

// Regression («Los Ranchos», clients with POS): priced dishes with approved
// recipes keep the exact same cost, price, margin and totals. These numbers
// were taken from r1-staging before the change (this block passes there too).
describe("priced, approved dishes are unchanged (clients with POS)", () => {
  it("dish list, costs, prices, margins and totals", () => {
    const d = data({ taco: 10, bowl: 7.5, plato: 18 });
    const costs = calculateAllMenuItemCosts(d);
    const rows = [...costs.values()].map((c) => ({
      id: c.menu_item_id,
      cost: c.cost,
      price: c.selling_price,
      gp: c.gross_profit,
      gm: Number(c.gross_margin_pct?.toFixed(2)),
      fc: Number(c.food_cost_pct?.toFixed(2)),
      status: c.status,
    }));
    expect(rows).toEqual([
      {
        id: "taco",
        cost: 6,
        price: 10,
        gp: 4,
        gm: 40,
        fc: 60,
        status: "complete",
      },
      {
        id: "bowl",
        cost: 6,
        price: 7.5,
        gp: 1.5,
        gm: 20,
        fc: 80,
        status: "complete",
      },
      {
        id: "plato",
        cost: 6,
        price: 18,
        gp: 12,
        gm: 66.67,
        fc: 33.33,
        status: "complete",
      },
    ]);
    const totalGp = rows.reduce((s, r) => s + (r.gp ?? 0), 0);
    expect(totalGp).toBe(17.5);
    const margin = calculateRestaurantMenuItemMargin(
      { id: "taco", name: "taco", selling_price: 10 } as never,
      costs.get("taco")! as never
    );
    expect(margin.gross_margin_amount).toBe(4);
    expect(margin.gross_margin_pct).toBeCloseTo(40);
  });
});
