// A1: /dashboard/restaurant/menu/[id] opens a recipe with no POS link by its own
// id; with a link it lands where it did before.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown } }));
vi.mock("@/lib/restaurant/api-auth", () => ({
  authAndCompany: async () => ({
    ok: true,
    supabase: h.db.client,
    companyId: "co-1",
    userId: "u-1",
  }),
}));
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  })
);
vi.mock("next/navigation", () => ({ redirect }));

import MenuItemRedirect from "@/app/dashboard/restaurant/menu/[id]/page";
import { recipeHref } from "@/lib/restaurant/menu-links";
import { recetasHref } from "@/lib/restaurant/recetas-redirect";

const run = async (id: string) => {
  try {
    await MenuItemRedirect({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({}),
    });
  } catch (err) {
    return (err as Error).message.replace("REDIRECT:", "");
  }
  return null;
};

describe("/menu/[id]", () => {
  beforeEach(() => {
    h.db = createFakeDb({
      pos_product_links: [
        {
          id: "L1",
          company_id: "co-1",
          menu_item_id: "m-linked",
          odoo_product_id: 101,
        },
        {
          id: "L2",
          company_id: "co-2",
          menu_item_id: "m-other",
          odoo_product_id: 202,
        },
      ],
    });
  });

  it("no POS link → the recipe by its own id", async () => {
    expect(await run("m-free")).toBe(recipeHref("m-free"));
    // another company's link does not count as ours
    expect(await run("m-other")).toBe(recipeHref("m-other"));
  });

  it("with a link → unchanged (Plato por plato on that product)", async () => {
    expect(await run("m-linked")).toBe(
      recetasHref({ vista: "plato", producto: 101 })
    );
  });
});

import OldList from "@/app/dashboard/restaurant/menu/platos/recetas/page";
import OldRecipe from "@/app/dashboard/restaurant/menu/platos/recetas/[id]/page";
import { recipesListHref } from "@/lib/restaurant/menu-links";

describe("the A1 test URLs still land somewhere", () => {
  const target = async (fn: () => unknown) => {
    try {
      await fn();
    } catch (err) {
      return (err as Error).message.replace("REDIRECT:", "");
    }
    return null;
  };
  it("/platos/recetas → the list; /platos/recetas/[id] → the panel", async () => {
    expect(await target(() => OldList())).toBe(recipesListHref());
    expect(
      await target(() => OldRecipe({ params: Promise.resolve({ id: "m1" }) }))
    ).toBe("/dashboard/restaurant/menu/platos?receta=m1");
  });
});
