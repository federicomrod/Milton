// @vitest-environment jsdom
// #226: Menú › Ingredientes shows, per dish, the cost change and the margin
// before → now when the price changed; nothing extra otherwise. Synthetic data.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, refresh() {}, replace() {} }),
  usePathname: () => "/dashboard/restaurant/menu/ingredientes",
  useSearchParams: () => new URLSearchParams(),
}));

import {
  IngredientesScreen,
  type IngredienteItem,
} from "@/components/restaurant/menu/IngredientesScreen";
import { PriceChangesTable } from "@/components/restaurant/costs/CostsArea";
import { ingredientHref } from "@/lib/restaurant/menu-links";
import { redactMermaInputs } from "@/lib/restaurant/merma-visibility";
import type { IngredientUseEntry } from "@/lib/restaurant/ingredient-uses";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const dishUse = (id: number, name: string): IngredientUseEntry => ({
  key: `plato:${id}`,
  kind: "plato",
  name,
  status: "aprobada",
  statusLabel: "Activo",
  qty: 1,
  unit: "kg",
  via: null,
  href: `/dashboard/restaurant/menu/platos?producto=${id}`,
});

const base: IngredienteItem = {
  id: "i1",
  name: "Aceite de prueba",
  category: null,
  default_unit: "kg",
  price: 12,
  price_unit: "kg",
  price_date: "2026-07-01",
  recipeCount: 3,
  lineCount: 3,
  previous_price: 10,
  source: "lista",
  supplier_id: null,
  supplier_name: null,
  inUse: true,
  archived: false,
  sold_net_sales: 0,
  usedIn: [
    dishUse(1, "Plato de ejemplo 1"),
    dishUse(2, "Plato de ejemplo 2"),
    dishUse(3, "Plato de ejemplo 3"),
  ],
  priceImpact: [
    {
      odooProductId: 2,
      costChange: 0.18,
      unknownReason: null,
      marginBefore: 62,
      marginAfter: 59,
    },
    {
      odooProductId: 1,
      costChange: -0.05,
      unknownReason: null,
      marginBefore: 50,
      marginAfter: 51,
    },
    {
      odooProductId: 3,
      costChange: null,
      unknownReason: "prep",
      marginBefore: null,
      marginAfter: null,
    },
  ],
};

const CAPS = {
  "ingredients.manage": true,
  "prices.edit": true,
  "prices.view": true,
};

function show(item: IngredienteItem, caps: Record<string, boolean> = CAPS) {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  render(
    <IngredientesScreen
      items={[item]}
      suppliers={[]}
      currency="USD"
      initialSelectedId="i1"
      initialFilter="todos"
      itemGroups={{ available: true, groups: [], members: [] }}
      capabilities={caps}
      bufferPct={5}
    />
  );
}

describe("Se usa en: dish cost and margin after a price change", () => {
  it("shows the two columns and the values, the biggest change first, and one price line", () => {
    show(base);
    expect(screen.getByText("Costo del plato")).toBeTruthy();
    expect(screen.getByText("Margen")).toBeTruthy();
    expect(screen.getByTestId("price-change-line").textContent).toBe(
      "Precio $10.00 → $12.00 (+20 %)"
    );
    const cost = screen
      .getAllByTestId("dish-cost-change")
      .map((c) => c.textContent);
    const margin = screen
      .getAllByTestId("dish-margin-change")
      .map((c) => c.textContent);
    expect(cost).toEqual(["+$0.18", "−$0.05", "—"]);
    expect(margin).toEqual(["62% → 59%", "50% → 51%", "—"]);
    // the unknown one says why
    expect(
      within(screen.getAllByTestId("dish-cost-change")[2]).getByLabelText(
        "vía preparación"
      )
    ).toBeTruthy();
    // dish names keep linking to the dish
    expect(
      screen.getByText("Plato de ejemplo 2").closest("a")?.getAttribute("href")
    ).toContain("producto=2");
  });

  it("unknown values are «—», never $0 or 0%", () => {
    show({
      ...base,
      priceImpact: [
        {
          odooProductId: 1,
          costChange: 0.18,
          unknownReason: null,
          marginBefore: null,
          marginAfter: null,
        },
        {
          odooProductId: 2,
          costChange: null,
          unknownReason: "excel",
          marginBefore: null,
          marginAfter: null,
        },
        {
          odooProductId: 3,
          costChange: null,
          unknownReason: "pending",
          marginBefore: null,
          marginAfter: null,
        },
      ],
    });
    const text = screen
      .getAllByTestId("dish-margin-change")
      .map((c) => c.textContent);
    expect(text).toEqual(["—", "—", "—"]);
    expect(screen.getAllByLabelText("Costo del Excel")).toHaveLength(2);
    expect(screen.getAllByLabelText("Falta precio o conversión")).toHaveLength(
      2
    );
    for (const c of screen.getAllByTestId("dish-margin-change"))
      expect(c.textContent).not.toMatch(/\$0|\b0%/);
  });

  it("no columns and no line when the price did not change", () => {
    show({ ...base, previous_price: 12, priceImpact: [] });
    expect(screen.queryByText("Costo del plato")).toBeNull();
    expect(screen.queryByTestId("price-change-line")).toBeNull();
    expect(screen.queryByTestId("dish-cost-change")).toBeNull();
  });

  it("no columns without a previous price", () => {
    show({ ...base, previous_price: null, priceImpact: undefined });
    expect(screen.queryByText("Margen")).toBeNull();
  });

  it("a role without prices.view gets no impact, and the redaction drops it", () => {
    const redacted = redactMermaInputs(base, false);
    expect(redacted.priceImpact).toBeUndefined();
    show(redacted, {
      "ingredients.manage": false,
      "prices.edit": false,
      "prices.view": false,
    });
    expect(screen.queryByText("Costo del plato")).toBeNull();
    expect(screen.queryByTestId("dish-cost-change")).toBeNull();
  });
});

describe("Costos › Cambios de precio", () => {
  const trend = (n: number) => ({
    ingredient_id: "i1",
    ingredient_name: "Aceite de prueba",
    latest_supplier_name: null,
    previous_cost: 10,
    latest_cost: 12,
    pct_change: 20,
    latest_date: "2026-07-01",
    previous_date: "2026-06-01",
    unit: "kg",
    currency: "USD",
    affected_dishes: Array.from({ length: n }, (_, i) => ({
      odoo_product_id: 100 + i,
      name: `Plato de ejemplo ${i + 1}`,
    })),
  });

  it("«Afecta 1 plato» and «Afecta N platos» both open the ingredient", () => {
    for (const [n, label] of [
      [1, "Afecta 1 plato"],
      [3, "Afecta 3 platos"],
    ] as const) {
      render(<PriceChangesTable trends={[trend(n)]} lang="es" />);
      const link = screen.getByText(label).closest("a")!;
      expect(link.getAttribute("href")).toBe(ingredientHref("i1"));
      if (n === 1)
        expect(link.getAttribute("title")).toBe("Plato de ejemplo 1");
      cleanup();
    }
  });
});
