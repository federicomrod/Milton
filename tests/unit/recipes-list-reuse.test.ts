// A1: linking a POS product to a recipe that came from the recipe import reuses
// that recipe instead of creating a second one. Synthetic data only.
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  changePosLinkForCompany,
  createRecipeAndLink,
  findReusableImportedRecipe,
} from "@/lib/restaurant/recipe-costing/link-actions-server";
import { loadCompanyRecipes } from "@/lib/restaurant/recipe-costing/recipes-list-server";
import { buildPosProductList } from "@/lib/restaurant/pos-product-list";
import type { PosProductLinkRecord } from "@/lib/restaurant/pos-product-links";
import {
  buildDishEconomics,
  type DishVersion,
} from "@/lib/restaurant/costing/dish-economics";
import { evidenceLinesOf } from "@/lib/restaurant/recipe-costing/editor-service";
import { latestPrice } from "@/lib/restaurant/recipe-costing/editor";
import { loadDishCostContextWith } from "@/lib/restaurant/costing/dish-economics-server";
import {
  dish,
  fixtureDb,
  line,
  link,
  recipe,
  version,
} from "./helpers/recipes-list-fixture";
import type { FakeDb } from "./helpers/fake-supabase";

const owner = { user_id: "u-1", role: "owner", is_milton_staff: false };

/** An imported draft «Café de prueba» (the recipe import made it; no POS link). */
function imported(extra: Record<string, never[]> = {}): FakeDb {
  return fixtureDb({
    menu_items: [dish("m1", "Café de prueba", 0)],
    recipes: [recipe("r1", "m1")],
    recipe_versions: [version("v1", "r1", "m1")],
    recipe_version_inputs: [
      line("a1", "v1", "i-cafe"),
      line("b1", "v1", "i-leche"),
    ],
    ...extra,
  });
}

const sb = (db: FakeDb) => db.client as SupabaseClient;
const rows = async (db: FakeDb) => {
  const res = await loadCompanyRecipes(sb(db), { companyId: "co-1" });
  if (!res.ok) throw new Error(res.error);
  return res.rows;
};
const create = (db: FakeDb, name: string, odooProductId = 101) =>
  createRecipeAndLink({
    supabase: sb(db),
    companyId: "co-1",
    actor: owner,
    odooProductId,
    odooName: name,
  });

describe("A1 reuse on POS link", () => {
  it("e1: importing and then changing the POS link keeps ONE menu item, recipe and version", async () => {
    const db = imported();
    const before = await rows(db);
    expect(before[0].pos.state).toBe("sin_vincular");
    const res = await changePosLinkForCompany({
      supabase: sb(db),
      companyId: "co-1",
      odooProductId: 101,
      odooName: "Café de prueba",
      menuItemId: "m1",
    });
    expect(res.ok).toBe(true);
    for (const t of ["menu_items", "recipes", "recipe_versions"]) {
      expect(db.tables[t]).toHaveLength(1);
    }
    const after = await rows(db);
    expect(after).toHaveLength(1);
    expect(after[0].pos).toEqual({ state: "vinculado", product_count: 1 });
    expect(after[0].cost_per_portion).toBe(before[0].cost_per_portion);
  });

  it("e2: «Crear receta y vincular» with the same name reuses the untouched imported draft", async () => {
    const db = imported();
    const res = await create(db, "  CAFÉ de prueba ");
    expect(res).toMatchObject({ ok: true, menu_item_id: "m1" });
    expect(db.tables.menu_items).toHaveLength(1);
    expect(db.tables.recipes).toHaveLength(1);
    expect(db.tables.recipe_versions).toHaveLength(1);
    expect(db.tables.pos_product_links[0]).toMatchObject({
      menu_item_id: "m1",
      odoo_product_id: 101,
    });
    expect(await rows(db)).toHaveLength(1);
  });

  it("e2: a different name creates a new recipe, as before", async () => {
    const db = imported();
    const res = await create(db, "Té de prueba");
    expect(res.ok && res.menu_item_id).not.toBe("m1");
    expect(db.tables.menu_items).toHaveLength(2);
    expect(db.tables.recipes).toHaveLength(2);
    expect(db.tables.recipe_versions).toHaveLength(2);
  });

  it("e3: never reuses an approved, manual, already linked or inactive recipe", async () => {
    const cases: Array<[string, FakeDb]> = [
      [
        "approved",
        imported({
          // an approved orphan: somebody confirmed it
        } as never),
      ],
    ];
    cases[0][1].tables.recipe_versions[0] = {
      ...cases[0][1].tables.recipe_versions[0],
      status: "approved",
      approved_at: "2026-05-02T00:00:00Z",
    };
    const manual = imported();
    manual.tables.menu_items[0] = {
      ...manual.tables.menu_items[0],
      source_type: "manual",
    };
    cases.push(["manual item", manual]);
    const manualVersion = imported();
    manualVersion.tables.recipe_versions[0] = {
      ...manualVersion.tables.recipe_versions[0],
      source_type: "manual",
    };
    cases.push(["manual version", manualVersion]);
    cases.push([
      "already linked",
      imported({ pos_product_links: [link("L9", 777, "m1")] } as never),
    ]);
    const inactive = imported();
    inactive.tables.menu_items[0] = {
      ...inactive.tables.menu_items[0],
      status: "inactive",
    };
    cases.push(["inactive", inactive]);
    const otherPlace = imported();
    otherPlace.tables.menu_items[0] = {
      ...otherPlace.tables.menu_items[0],
      location_id: "loc-2",
    };
    cases.push(["another location", otherPlace]);

    for (const [label, db] of cases) {
      const found = await findReusableImportedRecipe(sb(db), {
        companyId: "co-1",
        name: "Café de prueba",
        locationId: "loc-1",
      });
      expect(found, label).toBeNull();
      const res = await create(db, "Café de prueba");
      expect(res.ok && res.menu_item_id, label).not.toBe("m1");
    }
  });

  it("e3: another company's recipe with the same name is never reused", async () => {
    const db = imported();
    db.tables.menu_items[0] = {
      ...db.tables.menu_items[0],
      company_id: "co-2",
    };
    expect(
      await findReusableImportedRecipe(sb(db), {
        companyId: "co-1",
        name: "Café de prueba",
      })
    ).toBeNull();
  });

  it("e4: re-running the recipe import after a POS product with the same name exists links to the existing menu item", async () => {
    // The import picks a dish's menu item by name before creating one
    // (pickMenuItemForLocation), so the imported recipe lands on the same item.
    const { pickMenuItemForLocation } =
      await import("@/lib/restaurant/cost-workbook/menu-item-pick");
    const db = imported();
    await create(db, "Café de prueba");
    const items = db.tables.menu_items as Array<{
      id: string;
      name: string;
      location_id: string | null;
    }>;
    expect(pickMenuItemForLocation(items, "Café de prueba", null)?.id).toBe(
      "m1"
    );
    expect(items).toHaveLength(1);
  });

  it("e5: the plato counts once in dish economics after linking", async () => {
    const db = imported();
    await create(db, "Café de prueba");
    const ctxRes = await loadDishCostContextWith(sb(db), "co-1");
    if (!ctxRes.ok) throw new Error(ctxRes.error);
    const ctx = ctxRes.context;
    const links = db.tables
      .pos_product_links as unknown as PosProductLinkRecord[];
    const versions = db.tables.recipe_versions as unknown as DishVersion[];
    const list = buildPosProductList({
      companyId: "co-1",
      sales: [
        {
          company_id: "co-1",
          raw_item_name: "Café de prueba",
          quantity: 10,
          gross_revenue: 100,
          net_revenue: 100,
          source_metadata: { product_id: 101 },
        },
      ],
      links,
      recipeVersions: versions.map((v) => ({
        menu_item_id: v.menu_item_id,
        status: v.status,
      })),
    });
    const econ = buildDishEconomics({
      companyId: "co-1",
      currency: "USD",
      list,
      links,
      versions,
      inputsByVersionId: ctx.inputsByVersionId,
      costing: ctx.costing.data,
      evidenceLinesOf,
      priceOf: (id) => latestPrice(ctx.costing.data, id, ctx.costing.sourceOf),
    });
    expect(econ.dishes).toHaveLength(1);
    expect(econ.totals.dish_count).toBe(1);
    expect(econ.dishes[0].menu_item_id).toBe("m1");
    expect(db.tables.menu_items).toHaveLength(1);
  });
});
