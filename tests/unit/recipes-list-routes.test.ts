// A1: loadCompanyRecipes (39 imported drafts, 0 POS links) and the list route
// (roles, company isolation). Synthetic data only.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadCompanyRecipes,
  loadRecipesScreenData,
} from "@/lib/restaurant/recipe-costing/recipes-list-server";
import {
  dish,
  fixtureDb,
  line,
  link,
  recipe,
  version,
} from "./helpers/recipes-list-fixture";
import type { FakeDb } from "./helpers/fake-supabase";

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

import { GET } from "@/app/api/restaurant/recipes/list/route";

/** 39 imported drafts: 8 with price 0, none linked to a POS product. */
function imported(n = 39, zeroPrice = 8): FakeDb {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  return fixtureDb({
    cost_import_batches: [
      {
        id: "batch-1",
        company_id: "co-1",
        filename: "costos de prueba.xlsx · recetas",
        created_at: "2026-05-01T10:00:00Z",
      },
    ],
    menu_items: ids.map((i) =>
      dish(`m${i}`, `Plato de ejemplo ${i}`, i <= zeroPrice ? 0 : 5 + i)
    ),
    recipes: ids.map((i) => recipe(`r${i}`, `m${i}`)),
    recipe_versions: ids.map((i) => version(`v${i}`, `r${i}`, `m${i}`)),
    recipe_version_inputs: ids.flatMap((i) => [
      line(`a${i}`, `v${i}`, "i-cafe"),
      line(`b${i}`, `v${i}`, "i-leche"),
    ]),
  });
}

/** Wraps the client to log every table read and the columns it selected. */
function spied(db: FakeDb) {
  const reads: Array<{ table: string; cols: unknown }> = [];
  const orig = db.client.from.bind(db.client);
  db.client.from = (table: string) => {
    const q = orig(table);
    const select = q.select.bind(q);
    q.select = (...args: unknown[]) => {
      reads.push({ table, cols: args[0] });
      return select(...args);
    };
    return q;
  };
  return reads;
}

describe("loadCompanyRecipes — posLinkCount", () => {
  const tables = (links: Record<string, unknown>[]) =>
    fixtureDb({
      menu_items: [dish("m1", "Plato de ejemplo 1", 10)],
      recipes: [recipe("r1", "m1")],
      recipe_versions: [version("v1", "r1", "m1")],
      recipe_version_inputs: [line("a1", "v1", "i-cafe")],
      pos_product_links: links as never,
    });

  it("is 0 without links and the number of link rows with them, with no extra read", async () => {
    const none = tables([]);
    const readsNone = spied(none);
    const a = await loadCompanyRecipes(none.client as SupabaseClient, {
      companyId: "co-1",
    });
    expect(a.ok && a.posLinkCount).toBe(0);

    const some = tables([
      link("L1", 101, "m1"),
      link("L2", 102, null),
      { ...link("L3", 103, "mx"), company_id: "co-2" },
    ]);
    const readsSome = spied(some);
    const b = await loadCompanyRecipes(some.client as SupabaseClient, {
      companyId: "co-1",
    });
    expect(b.ok && b.posLinkCount).toBe(2);
    expect(readsSome.map((r) => r.table).sort()).toEqual(
      readsNone.map((r) => r.table).sort()
    );
  });
});

describe("loadCompanyRecipes — why a dish has no cost", () => {
  it("collects the unpriced and the unit-mismatch ingredients from the same lines, de-duplicated", async () => {
    const db = fixtureDb({
      menu_items: [
        dish("m1", "Plato de ejemplo 1", 10),
        dish("m2", "Plato de ejemplo 2", 10),
        dish("m3", "Plato de ejemplo 3", 10),
      ],
      recipes: [recipe("r1", "m1"), recipe("r2", "m2"), recipe("r3", "m3")],
      recipe_versions: [
        version("v1", "r1", "m1"),
        version("v2", "r2", "m2"),
        version("v3", "r3", "m3"),
      ],
      recipe_version_inputs: [
        // m1: a priced line, the same unpriced ingredient twice, a unit mismatch
        line("a1", "v1", "i-cafe"),
        line("a2", "v1", "i-sin"),
        line("a3", "v1", "i-sin"),
        { ...line("a4", "v1", "i-leche"), unit: "ml" },
        // m2: fully costed
        line("b1", "v2", "i-cafe"),
        line("b2", "v2", "i-leche"),
        // m3: no lines at all
      ],
    });
    const reads = spied(db);
    const res = await loadCompanyRecipes(db.client as SupabaseClient, {
      companyId: "co-1",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const by = (id: string) => res.rows.find((r) => r.menu_item_id === id)!;
    expect(by("m1").cost_per_portion).toBeNull();
    expect(by("m1").cost_issue).toEqual({
      missing_price: ["Insumo sin precio"],
      unit: ["Leche de prueba"],
    });
    expect(by("m2").cost_per_portion).not.toBeNull();
    expect(by("m2").cost_issue).toBeNull();
    expect(by("m3").cost_per_portion).toBeNull();
    expect(by("m3").cost_issue).toBeNull();
    // every null-cost row counts, with or without a reason
    expect(res.counts.sin_costo).toBe(2);
    // still one cost-context read
    expect(reads.filter((r) => r.table === "recipe_versions")).toHaveLength(1);
    expect(
      reads.filter((r) => r.table === "recipe_version_inputs")
    ).toHaveLength(1);
  });
});

describe("loadCompanyRecipes — 39 imported drafts and no POS link", () => {
  it("returns every recipe once, with the counts, and reads the cost context once", async () => {
    const db = imported();
    const reads = spied(db);
    const res = await loadCompanyRecipes(db.client as SupabaseClient, {
      companyId: "co-1",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows).toHaveLength(39);
    expect(new Set(res.rows.map((r) => r.menu_item_id)).size).toBe(39);
    expect(res.counts).toEqual({
      total: 39,
      borrador: 39,
      en_revision: 0,
      aprobada: 0,
      sin_precio: 8,
      sin_vincular: 39,
      sin_costo: 0,
    });
    expect(res.rows[0]).toMatchObject({
      estado: "borrador",
      cost_per_portion: 8,
      ingredient_count: 2,
      source: {
        kind: "import",
        filename: "costos de prueba.xlsx",
        imported_at: "2026-05-01T10:00:00Z",
      },
      pos: { state: "sin_vincular", product_count: 0 },
    });
    // The links are read, but never their evidence column.
    const linkReads = reads.filter((r) => r.table === "pos_product_links");
    expect(linkReads.length).toBeGreaterThan(0);
    for (const r of linkReads) expect(String(r.cols)).not.toContain("evidence");
    // One cost-context read for the whole list (no per-row queries).
    expect(reads.filter((r) => r.table === "recipe_versions")).toHaveLength(1);
    expect(
      reads.filter((r) => r.table === "recipe_version_inputs")
    ).toHaveLength(1);
  });

  it("a linked recipe is one row, vinculado; another company's recipes never appear", async () => {
    const db = fixtureDb({
      menu_items: [
        dish("m1", "Plato de ejemplo 1", 10),
        { ...dish("mx", "Plato ajeno", 10), company_id: "co-2" },
      ],
      recipes: [recipe("r1", "m1")],
      recipe_versions: [version("v1", "r1", "m1")],
      recipe_version_inputs: [line("a1", "v1", "i-cafe")],
      pos_product_links: [
        link("L1", 101, "m1"),
        link("L2", 102, "m1"),
        { ...link("L3", 103, "mx"), company_id: "co-2" },
      ],
    });
    const res = await loadCompanyRecipes(db.client as SupabaseClient, {
      companyId: "co-1",
    });
    expect(res.ok && res.rows.map((r) => r.name)).toEqual([
      "Plato de ejemplo 1",
    ]);
    expect(res.ok && res.rows[0].pos).toEqual({
      state: "vinculado",
      product_count: 2,
    });
  });

  it("a failed read is ok:false, never a throw", async () => {
    const res = await loadCompanyRecipes(
      {
        from() {
          throw new Error("boom");
        },
      } as unknown as SupabaseClient,
      { companyId: "co-1" }
    );
    expect(res).toMatchObject({ ok: false });
  });
});

const call = (query = "") =>
  GET(new NextRequest(`http://localhost/api/restaurant/recipes/list${query}`));

describe("GET /api/restaurant/recipes/list", () => {
  beforeEach(() => {
    state.db = imported();
    state.role = "owner";
  });

  it("returns { rows, counts } with the counts over all rows, whatever the filter", async () => {
    const res = await call("?sin_precio=1");
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      rows: Array<{ selling_price: number | null }>;
      counts: { total: number; sin_precio: number };
    };
    expect(json.rows).toHaveLength(8);
    expect(json.rows.every((r) => r.selling_price === null)).toBe(true);
    expect(json.counts).toMatchObject({
      total: 39,
      sin_precio: 8,
      sin_costo: 0,
    });
    expect(json.rows.every((r) => "cost_issue" in r)).toBe(true);
    expect((json as unknown as { pos_link_count: number }).pos_link_count).toBe(
      0
    );
  });

  it("search is accent- and case-insensitive", async () => {
    state.db = fixtureDb({
      menu_items: [
        dish("m1", "Café de prueba", 5),
        dish("m2", "Té de prueba", 5),
      ],
      recipes: [recipe("r1", "m1"), recipe("r2", "m2")],
      recipe_versions: [version("v1", "r1", "m1"), version("v2", "r2", "m2")],
      recipe_version_inputs: [
        line("a1", "v1", "i-cafe"),
        line("a2", "v2", "i-cafe"),
      ],
    });
    const json = (await (await call("?q=CAFE")).json()) as {
      rows: Array<{ name: string }>;
    };
    expect(json.rows.map((r) => r.name)).toEqual(["Café de prueba"]);
  });

  it("a role without prices.view gets null money fields, never the numbers", async () => {
    state.role = "member";
    const json = (await (await call()).json()) as {
      rows: Array<{
        cost_per_portion: number | null;
        selling_price: number | null;
        margin_pct: number | null;
        name: string;
      }>;
    };
    expect(json.rows).toHaveLength(39);
    for (const r of json.rows) {
      expect(r.cost_per_portion).toBeNull();
      expect(r.selling_price).toBeNull();
      expect(r.margin_pct).toBeNull();
    }
    expect(json.rows[0].name).toBe("Plato de ejemplo 1");
  });

  it("an owner gets the money fields", async () => {
    const json = (await (await call()).json()) as {
      rows: Array<{
        cost_per_portion: number | null;
        margin_pct: number | null;
      }>;
    };
    expect(json.rows.find((r) => r.cost_per_portion === 8)).toBeTruthy();
    expect(json.rows.some((r) => r.margin_pct !== null)).toBe(true);
  });

  it("a location_id that is not a UUID is a 400 and never reaches the filter", async () => {
    for (const bad of ["x", "),id.neq.", "1),or(id.neq.0"]) {
      const res = await call(`?location_id=${encodeURIComponent(bad)}`);
      expect(res.status).toBe(400);
    }
    const ok = await call("?location_id=33333333-3333-4333-8333-333333333333");
    expect(ok.status).toBe(200);
  });

  it("an unknown estado is a 400", async () => {
    expect((await call("?estado=otra")).status).toBe(400);
  });
});

describe("loadRecipesScreenData (Menú › Platos with no POS)", () => {
  beforeEach(() => {
    state.db = imported();
    state.role = "owner";
  });
  const load = (locationId: string | null = null) =>
    loadRecipesScreenData(state.db.client as SupabaseClient, {
      companyId: "co-1",
      userId: "u-1",
      locationId,
    });

  it("gives the rows, the counts and the role's powers", async () => {
    const data = await load();
    expect(data?.rows).toHaveLength(39);
    expect(data?.counts.total).toBe(39);
    expect(data).toMatchObject({
      canSeeMoney: true,
      canApprove: true,
      canEdit: true,
    });
  });

  it("a kitchen role gets no money but keeps the «Sin precio» flag and the counts", async () => {
    state.role = "member";
    const data = await load();
    expect(data?.canSeeMoney).toBe(false);
    expect(data?.canApprove).toBe(false);
    expect(
      data?.rows.every(
        (r) => r.cost_per_portion === null && r.selling_price === null
      )
    ).toBe(true);
    expect(data?.rows.filter((r) => r.no_price)).toHaveLength(8);
    expect(data?.counts.sin_precio).toBe(8);
  });

  it("a location that is not a UUID is dropped: the list still loads, unfiltered", async () => {
    const data = await load("),id.neq.");
    expect(data?.rows).toHaveLength(39);
  });
});
