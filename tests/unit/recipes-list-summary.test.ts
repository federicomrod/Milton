// A1: «Confirmar platos» counts the imported recipes when the company has no
// POS dish, and is byte-identical otherwise.
import { describe, expect, it } from "vitest";
import {
  buildMenuSummary,
  menuSetupProgress,
} from "@/lib/restaurant/costing/menu-summary";
import { recipesListHref } from "@/lib/restaurant/menu-links";

const empty = {
  dishes: [],
  totals: {
    food_cost_pct: null,
    avg_unit_margin: null,
    coverage_pct: 0,
    dish_count: 0,
    problem_count: 0,
  },
} as never;

const oneDish = {
  dishes: [
    {
      odoo_product_id: 1,
      name: "Plato de ejemplo 1",
      share_of_food_sales: 1,
      unit_cost: 2,
      food_cost_pct: 30,
      status: "borrador",
      in_cogs: false,
      unit_margin: null,
      recipe_version_id: "v1",
      covered: false,
      lines: [],
      excel_total: null,
      excel_diff_flag: false,
    },
  ],
  totals: {
    food_cost_pct: null,
    avg_unit_margin: null,
    coverage_pct: 0,
    dish_count: 1,
    problem_count: 1,
  },
} as never;

const platos = (s: ReturnType<typeof buildMenuSummary>) =>
  s.setup.steps.find((x) => x.id === "platos")!;

describe("buildMenuSummary with recipes (no POS dish)", () => {
  it("0 dishes + 39 recipes, none approved → «Confirmar platos (0 de 39)», not done, links to the list", () => {
    const step = platos(
      buildMenuSummary(empty, {
        excelUploaded: true,
        recipes: { total: 39, approved: 0 },
      })
    );
    expect(step).toMatchObject({
      label: "Confirmar platos (0 de 39)",
      done: false,
      href: recipesListHref("borrador"),
      action: "Continuar: revisar 39 platos",
    });
  });

  it("all approved → done", () => {
    const step = platos(
      buildMenuSummary(empty, {
        excelUploaded: true,
        recipes: { total: 39, approved: 39 },
      })
    );
    expect(step).toMatchObject({
      label: "Confirmar platos (39 de 39)",
      done: true,
    });
  });

  it("no recipes → the same output as before", () => {
    const without = buildMenuSummary(empty, { excelUploaded: false });
    expect(
      buildMenuSummary(empty, {
        excelUploaded: false,
        recipes: { total: 0, approved: 0 },
      })
    ).toEqual(without);
  });

  it("with at least one POS dish, `recipes` changes nothing", () => {
    const without = buildMenuSummary(oneDish, { excelUploaded: true });
    const withRecipes = buildMenuSummary(oneDish, {
      excelUploaded: true,
      recipes: { total: 39, approved: 5 },
    });
    expect(JSON.stringify(withRecipes)).toBe(JSON.stringify(without));
  });

  it("the Cockpit chip uses the same step", () => {
    const base = menuSetupProgress(empty);
    const withRecipes = menuSetupProgress(empty, { total: 3, approved: 3 });
    expect(withRecipes.done).toBeGreaterThan(base.done);
    expect(menuSetupProgress(oneDish)).toEqual(
      menuSetupProgress(oneDish, { total: 3, approved: 3 })
    );
  });
});
