// A1: open, edit, approve and set the yield of a recipe BY ITS OWN ID, with no
// POS product; and the same recipe with a POS link behaves as through the
// POS product. Synthetic data only.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { confirmRecipeByMenuItem } from "@/lib/restaurant/recipe-costing/plato-server";
import { confirmDishYield } from "@/lib/restaurant/recipe-costing/dish-yield-server";
import type { RecipeActor } from "@/lib/restaurant/recipe-costing/approval";
import {
  dish,
  fixtureDb,
  line,
  link,
  recipe,
  version,
} from "./helpers/recipes-list-fixture";
import type { FakeDb } from "./helpers/fake-supabase";

const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";
const MX = "99999999-9999-4999-8999-999999999999";

const state = vi.hoisted(() => ({
  db: null as unknown as { client: unknown },
  role: "owner" as string | null,
}));

vi.mock("@/lib/restaurant/api-auth", () => ({
  authAndCompany: async () => ({
    ok: true,
    supabase: state.db.client,
    companyId: "co-1",
    userId: "u-1",
  }),
}));
vi.mock("@/lib/auth/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/permissions")>()),
  resolveActor: async () => ({
    userId: "u-1",
    companyId: "co-1",
    role: state.role,
    isMiltonStaff: false,
  }),
}));
vi.mock("@/lib/restaurant/recipe-costing/actor-server", () => ({
  loadRecipeActor: async () => ({
    user_id: "u-1",
    role: state.role,
    is_milton_staff: false,
  }),
}));

import {
  GET as editorGet,
  POST as editorPost,
} from "@/app/api/restaurant/recipes/editor/route";
import { POST as confirmPost } from "@/app/api/restaurant/recipes/plato/confirm/route";
import { POST as yieldPost } from "@/app/api/restaurant/recipes/dish-yield/route";

/** A link-less imported draft (café ×2 = 6, leche ×2 = 2 → 8) + a foreign recipe. */
function linkless(extra: Record<string, never[]> = {}): FakeDb {
  return fixtureDb({
    menu_items: [
      dish(M1, "Plato de ejemplo 1", 10),
      { ...dish(MX, "Plato ajeno", 10), company_id: "co-2" },
    ],
    recipes: [recipe("r1", M1)],
    recipe_versions: [version("v1", "r1", M1)],
    recipe_version_inputs: [
      line("a1", "v1", "i-cafe"),
      line("b1", "v1", "i-leche"),
    ],
    ...extra,
  });
}

const get = (query: string) =>
  editorGet(
    new NextRequest(`http://localhost/api/restaurant/recipes/editor?${query}`)
  );
const post = (body: Record<string, unknown>) =>
  editorPost(
    new NextRequest("http://localhost/api/restaurant/recipes/editor", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    })
  );
const json = async (res: Response) => (await res.json()) as Record<string, any>;

beforeEach(() => {
  state.role = "owner";
  state.db = linkless();
});

describe("editor by menu_item_id (no POS link)", () => {
  it("loads the lines, saves a quantity to the input, and returns the new total", async () => {
    const res = await get(`menu_item_id=${M1}`);
    expect(res.status).toBe(200);
    const before = await json(res);
    expect(before).toMatchObject({
      editable: true,
      version_id: "v1",
      total_cost: 8,
    });
    expect(before.lines.map((l: { name: string }) => l.name)).toEqual([
      "Café de prueba",
      "Leche de prueba",
    ]);

    const saved = await post({
      menu_item_id: M1,
      action: "update",
      input_id: "a1",
      quantity: 4,
    });
    expect(saved.status).toBe(200);
    expect((await json(saved)).total_cost).toBe(14);
    const db = state.db as FakeDb;
    expect(
      db.tables.recipe_version_inputs.find((r) => r.id === "a1")
    ).toMatchObject({ quantity: 4 });
    // No POS link is created or changed by editing a link-less recipe.
    expect(db.writes.some((w) => w.table === "pos_product_links")).toBe(false);
  });

  it("with a POS link: the same lines and the same evidence holder as through the POS product", async () => {
    const withLink = () =>
      fixtureDb({
        menu_items: [dish(M1, "Plato de ejemplo 1", 10)],
        recipes: [recipe("r1", M1)],
        recipe_versions: [version("v1", "r1", M1)],
        recipe_version_inputs: [
          line("a1", "v1", "i-cafe"),
          line("b1", "v1", "i-leche"),
        ],
        pos_product_links: [
          link("L1", 101, M1, {
            evidence: {
              source: "manual_pick",
              yield: { value: 1, source: "confirmed" },
            },
          }),
        ],
      });
    state.db = withLink();
    const byProduct = await json(await get("odoo_product_id=101"));
    state.db = withLink();
    const byRecipe = await json(await get(`menu_item_id=${M1}`));
    expect(byRecipe).toEqual(byProduct);

    // An edit writes the cached evidence to THE SAME link, as today.
    state.db = withLink();
    await post({
      menu_item_id: M1,
      action: "update",
      input_id: "a1",
      quantity: 3,
    });
    const db = state.db as FakeDb;
    expect(
      db.writes.filter((w) => w.table === "pos_product_links").length
    ).toBeGreaterThan(0);
    expect(db.tables.pos_product_links).toHaveLength(1);
    expect(db.tables.pos_product_links[0].id).toBe("L1");
  });

  it("both ids, neither, or a bad id → 400; another company's recipe → 404", async () => {
    expect((await get(`menu_item_id=${M1}&odoo_product_id=101`)).status).toBe(
      400
    );
    expect((await get("location_id=x")).status).toBe(400);
    expect((await get("menu_item_id=not-a-uuid")).status).toBe(400);
    expect(
      (
        await post({
          menu_item_id: M1,
          odoo_product_id: 101,
          action: "update",
          input_id: "a1",
          quantity: 1,
        })
      ).status
    ).toBe(400);
    expect((await get(`menu_item_id=${MX}`)).status).toBe(404);
    expect(
      (
        await post({
          menu_item_id: MX,
          action: "update",
          input_id: "a1",
          quantity: 9,
        })
      ).status
    ).toBe(404);
    // Nothing of the other company was touched.
    expect((state.db as FakeDb).writes).toEqual([]);
  });

  it("a role that cannot edit recipes is refused before any write", async () => {
    state.role = "viewer";
    const res = await post({
      menu_item_id: M1,
      action: "update",
      input_id: "a1",
      quantity: 9,
    });
    expect(res.status).toBe(403);
    expect((state.db as FakeDb).tables.recipe_version_inputs[0].quantity).toBe(
      2
    );
  });
});

// --- approve by recipe id -----------------------------------------------------

const actor = (role: string, staff = false): RecipeActor => ({
  user_id: "u-1",
  role,
  is_milton_staff: staff,
});
const approve = (
  db: FakeDb,
  who: RecipeActor,
  over: Record<string, unknown> = {}
) =>
  confirmRecipeByMenuItem({
    supabase: db.client as SupabaseClient,
    companyId: "co-1",
    actor: who,
    menuItemId: M1,
    recipeVersionId: "v1",
    ...over,
  } as never);

describe("approve by menu_item_id", () => {
  it("owner and admin approve and the audit fields are written; no POS link is created", async () => {
    for (const role of ["owner", "admin"]) {
      const db = linkless();
      const r = await approve(db, actor(role));
      expect(r).toEqual({ ok: true, link: "sin_cambio", recipe: "aprobada" });
      const v = db.tables.recipe_versions.find((x) => x.id === "v1")!;
      expect(v).toMatchObject({ status: "approved", notes: "Aprobada" });
      expect(v.approved_by ?? v.approved_at).toBeTruthy();
      expect(db.tables.pos_product_links ?? []).toHaveLength(0);
      expect(db.writes.some((w) => w.table === "pos_product_links")).toBe(
        false
      );
    }
  });

  it("a manager sends it for approval; a cook is denied", async () => {
    const db = linkless();
    expect(await approve(db, actor("manager"))).toEqual({
      ok: true,
      link: "sin_cambio",
      recipe: "enviada",
    });
    expect(db.tables.recipe_versions[0]).toMatchObject({
      status: "in_review",
      notes: "Lista para aprobar",
    });
    const denied = await approve(linkless(), actor("member"));
    expect(denied).toMatchObject({ ok: false, status: 403 });
  });

  it("is blocked while a line has no price, and writes nothing", async () => {
    const db = fixtureDb({
      menu_items: [dish(M1, "Plato de ejemplo 1", 10)],
      recipes: [recipe("r1", M1)],
      recipe_versions: [version("v1", "r1", M1)],
      recipe_version_inputs: [
        line("a1", "v1", "i-cafe"),
        line("b1", "v1", "i-sin"),
      ],
    });
    const r = await approve(db, actor("owner"));
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(db.tables.recipe_versions[0]).toMatchObject({ status: "in_review" });
    expect(db.writes).toEqual([]);
  });

  it("with a POS link: approves the version only and leaves the link exactly as it was", async () => {
    const db = fixtureDb({
      menu_items: [dish(M1, "Plato de ejemplo 1", 10)],
      recipes: [recipe("r1", M1)],
      recipe_versions: [version("v1", "r1", M1)],
      recipe_version_inputs: [line("a1", "v1", "i-cafe")],
      pos_product_links: [
        link("L1", 101, M1, { evidence: { source: "manual_pick" } }),
      ],
    });
    const before = JSON.stringify(db.tables.pos_product_links);
    const r = await approve(db, actor("owner"));
    expect(r).toEqual({ ok: true, link: "sin_cambio", recipe: "aprobada" });
    expect(JSON.stringify(db.tables.pos_product_links)).toBe(before);
    expect(db.tables.pos_product_links[0].link_state).toBe("sugerido");
  });

  it("refuses a version of another recipe, and another company's recipe (404)", async () => {
    const other = fixtureDb({
      menu_items: [dish(M1, "A", 10), dish(M2, "B", 10)],
      recipes: [recipe("r1", M1), recipe("r2", M2)],
      recipe_versions: [version("v1", "r1", M1), version("v2", "r2", M2)],
      recipe_version_inputs: [
        line("a1", "v1", "i-cafe"),
        line("a2", "v2", "i-cafe"),
      ],
    });
    expect(
      await approve(other, actor("owner"), { recipeVersionId: "v2" })
    ).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(
      await approve(linkless(), actor("owner"), {
        menuItemId: MX,
        recipeVersionId: null,
      })
    ).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("through the route: body menu_item_id calls the new path; odoo_product_id is unchanged", async () => {
    const res = await confirmPost(
      new NextRequest("http://localhost/api/restaurant/recipes/plato/confirm", {
        method: "POST",
        body: JSON.stringify({ menu_item_id: M1, recipe_version_id: "v1" }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      ok: true,
      link: "sin_cambio",
      recipe: "aprobada",
    });
    const bad = await confirmPost(
      new NextRequest("http://localhost/api/restaurant/recipes/plato/confirm", {
        method: "POST",
        body: JSON.stringify({ recipe_version_id: "v1" }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(bad.status).toBe(400);
  });
});

// --- yield --------------------------------------------------------------------

describe("yield by menu_item_id", () => {
  const yieldFor = (db: FakeDb, over: Record<string, unknown>) =>
    confirmDishYield({
      supabase: db.client as SupabaseClient,
      companyId: "co-1",
      actor: actor("owner"),
      yieldValue: 4,
      ...over,
    } as never);

  it("link-less: writes recipes.serving_quantity (and the unit when empty)", async () => {
    const db = linkless();
    expect(await yieldFor(db, { menuItemId: M1 })).toEqual({ ok: true });
    expect(db.tables.recipes[0]).toMatchObject({
      serving_quantity: 4,
      serving_unit: "portion",
    });
    expect(db.writes.some((w) => w.table === "pos_product_links")).toBe(false);
  });

  it("a POS dish (by product, or by recipe id with a link) still writes the link evidence", async () => {
    const make = () =>
      fixtureDb({
        menu_items: [dish(M1, "Plato de ejemplo 1", 10)],
        recipes: [recipe("r1", M1)],
        recipe_versions: [version("v1", "r1", M1)],
        pos_product_links: [
          link("L1", 101, M1, { evidence: { source: "manual_pick" } }),
        ],
      });
    for (const target of [{ odooProductId: 101 }, { menuItemId: M1 }]) {
      const db = make();
      expect(await yieldFor(db, target)).toEqual({ ok: true });
      expect(db.tables.pos_product_links[0].evidence).toMatchObject({
        source: "manual_pick",
        yield: { value: 4, source: "confirmed" },
      });
      expect(db.tables.recipes[0].serving_quantity).toBeNull();
    }
  });

  it("several POS links on one recipe: every link gets the new yield", async () => {
    const db = fixtureDb({
      menu_items: [dish(M1, "Plato de ejemplo 1", 10)],
      recipes: [recipe("r1", M1)],
      recipe_versions: [version("v1", "r1", M1)],
      pos_product_links: [
        link("L1", 101, M1, {
          evidence: { source: "manual_pick", yield: { value: 1 } },
        }),
        link("L2", 102, M1, { evidence: { source: "create_recipe" } }),
        link("L3", 103, M1, { evidence: { source: "manual_pick" } }),
        { ...link("L9", 999, "other"), company_id: "co-2" },
      ],
    });
    expect(await yieldFor(db, { menuItemId: M1 })).toEqual({ ok: true });
    for (const id of ["L1", "L2", "L3"]) {
      const row = db.tables.pos_product_links.find((l) => l.id === id)!;
      expect(row.evidence).toMatchObject({
        yield: { value: 4, source: "confirmed" },
      });
    }
    expect(
      db.tables.pos_product_links.find((l) => l.id === "L1")!.evidence
    ).toMatchObject({
      source: "manual_pick",
    });
    // Another company's link is untouched.
    expect(
      db.tables.pos_product_links.find((l) => l.id === "L9")!.evidence
    ).toEqual({});
    expect(db.tables.recipes[0].serving_quantity).toBeNull();
  });

  it("another company's recipe is 404 and a cook is refused", async () => {
    expect(await yieldFor(linkless(), { menuItemId: MX })).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(
      await yieldFor(linkless(), { menuItemId: M1, actor: actor("member") })
    ).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("the route takes exactly one id", async () => {
    const call = (body: Record<string, unknown>) =>
      yieldPost(
        new NextRequest("http://localhost/api/restaurant/recipes/dish-yield", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        })
      );
    expect((await call({ menu_item_id: M1, yield_value: 2 })).status).toBe(200);
    expect(
      (await call({ menu_item_id: M1, odoo_product_id: 101, yield_value: 2 }))
        .status
    ).toBe(400);
    expect((await call({ yield_value: 2 })).status).toBe(400);
  });
});
