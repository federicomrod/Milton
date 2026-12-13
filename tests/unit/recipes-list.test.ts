// A1: the pure recipes list (estado, cost, price, margin, source, POS status,
// filters, counts). Synthetic data only.
import { describe, expect, it } from "vitest";
import {
  buildRecipesList,
  countRecipes,
  estadoOf,
  filterRecipes,
  recipesListLayout,
  type RecipeListRow,
  withoutMoney,
  type RecipeListInput,
  type RecipeListMenuItem,
  type RecipeListVersion,
} from "@/lib/restaurant/recipe-costing/recipes-list";

const item = (
  id: string,
  name: string,
  price: number | null = 10,
  over: Partial<RecipeListMenuItem> = {}
): RecipeListMenuItem => ({
  id,
  name,
  category: "bebidas",
  selling_price: price,
  status: "active",
  source_type: "import",
  source_id: "b1",
  ...over,
});
const ver = (
  id: string,
  menu: string,
  over: Partial<RecipeListVersion> = {}
): RecipeListVersion => ({
  id,
  menu_item_id: menu,
  version_number: 1,
  status: "in_review",
  effective_date: null,
  notes: "Importada del Excel",
  ...over,
});

function input(over: Partial<RecipeListInput> = {}): RecipeListInput {
  return {
    menuItems: [item("m1", "Plato de ejemplo 1")],
    versions: [ver("v1", "m1")],
    costs: new Map([["v1", { total: 4, line_count: 3 }]]),
    links: [],
    batches: new Map(),
    ...over,
  };
}

describe("estado", () => {
  it("approved → aprobada; «Lista para aprobar» → en_revision; other draft → borrador", () => {
    expect(estadoOf({ status: "approved", notes: "Aprobada" })).toBe(
      "aprobada"
    );
    expect(estadoOf({ status: "in_review", notes: "Lista para aprobar" })).toBe(
      "en_revision"
    );
    expect(
      estadoOf({ status: "in_review", notes: "Importada del Excel" })
    ).toBe("borrador");
  });

  it("an approved recipe with a newer draft shows the approved one", () => {
    const { rows } = buildRecipesList(
      input({
        versions: [
          ver("v1", "m1", { status: "approved", notes: "Aprobada" }),
          ver("v2", "m1", { version_number: 2 }),
        ],
        costs: new Map([
          ["v1", { total: 4, line_count: 3 }],
          ["v2", { total: 9, line_count: 5 }],
        ]),
      })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      estado: "aprobada",
      recipe_version_id: "v1",
      cost_per_portion: 4,
      ingredient_count: 3,
    });
  });
});

describe("cost", () => {
  it("every line priced → the sum; a pending line → null, never a partial sum", () => {
    const { rows } = buildRecipesList(
      input({
        menuItems: [item("m1", "A"), item("m2", "B")],
        versions: [ver("v1", "m1"), ver("v2", "m2")],
        costs: new Map([
          ["v1", { total: 4.5, line_count: 3 }],
          ["v2", { total: null, line_count: 3 }],
        ]),
      })
    );
    expect(rows[0]).toMatchObject({
      cost_per_portion: 4.5,
      cost_complete: true,
    });
    expect(rows[1]).toMatchObject({
      cost_per_portion: null,
      cost_complete: false,
    });
  });
});

describe("price and margin", () => {
  it("price 0 and null → null and counted in sin_precio; margin null without price or cost", () => {
    const { rows, counts } = buildRecipesList(
      input({
        menuItems: [
          item("m1", "A", 0),
          item("m2", "B", null),
          item("m3", "C", 10),
          item("m4", "D", 10),
        ],
        versions: [
          ver("v1", "m1"),
          ver("v2", "m2"),
          ver("v3", "m3"),
          ver("v4", "m4"),
        ],
        costs: new Map([
          ["v1", { total: 4, line_count: 1 }],
          ["v2", { total: 4, line_count: 1 }],
          ["v3", { total: 4, line_count: 1 }],
          ["v4", { total: null, line_count: 1 }],
        ]),
      })
    );
    const by = (id: string) => rows.find((r) => r.menu_item_id === id)!;
    expect(by("m1")).toMatchObject({ selling_price: null, margin_pct: null });
    expect(by("m2")).toMatchObject({ selling_price: null, margin_pct: null });
    expect(by("m3")).toMatchObject({ selling_price: 10, margin_pct: 60 });
    expect(by("m4")).toMatchObject({ selling_price: 10, margin_pct: null });
    expect(counts.sin_precio).toBe(2);
  });
});

describe("margin amount and tone (computed here, not in React)", () => {
  it("amount = price − cost, pct from the same numbers, tone positive / negative / none", () => {
    const { rows } = buildRecipesList(
      input({
        menuItems: [
          item("m1", "A", 10),
          item("m2", "B", 10),
          item("m3", "C", 0),
          item("m4", "D", 10),
          item("m5", "E", 10),
        ],
        versions: [
          ver("v1", "m1"),
          ver("v2", "m2"),
          ver("v3", "m3"),
          ver("v4", "m4"),
          ver("v5", "m5"),
        ],
        costs: new Map([
          ["v1", { total: 4, line_count: 1 }],
          ["v2", { total: 15, line_count: 1 }],
          ["v3", { total: 4, line_count: 1 }],
          ["v4", { total: null, line_count: 1 }],
          ["v5", { total: 10, line_count: 1 }],
        ]),
      })
    );
    const by = (id: string) => rows.find((r) => r.menu_item_id === id)!;
    expect(by("m1")).toMatchObject({
      margin_amount: 6,
      margin_pct: 60,
      margin_tone: "positive",
    });
    expect(by("m2")).toMatchObject({
      margin_amount: -5,
      margin_pct: -50,
      margin_tone: "negative",
    });
    // no price → neutral, never a number
    expect(by("m3")).toMatchObject({
      margin_amount: null,
      margin_pct: null,
      margin_tone: "none",
    });
    // no cost → neutral
    expect(by("m4")).toMatchObject({
      margin_amount: null,
      margin_pct: null,
      margin_tone: "none",
    });
    // exactly zero is not a warning
    expect(by("m5")).toMatchObject({
      margin_amount: 0,
      margin_pct: 0,
      margin_tone: "positive",
    });
  });

  it("a role without prices.view gets no amount and a neutral tone", () => {
    const { rows } = buildRecipesList(
      input({
        menuItems: [item("m1", "A", 10)],
        versions: [ver("v1", "m1")],
        costs: new Map([["v1", { total: 15, line_count: 1 }]]),
      })
    );
    expect(withoutMoney(rows[0])).toMatchObject({
      margin_amount: null,
      margin_pct: null,
      margin_tone: "none",
    });
  });
});

describe("why a dish has no cost (cost_issue, sin_costo)", () => {
  const issue = { missing_price: ["agua"], unit: ["Agua COCO"] };
  const build = () =>
    buildRecipesList(
      input({
        menuItems: [
          item("m1", "A", 10),
          item("m2", "B", 0),
          item("m3", "C", 10),
          item("m4", "D", 10),
        ],
        versions: [
          ver("v1", "m1"),
          ver("v2", "m2"),
          ver("v3", "m3"),
          ver("v4", "m4"),
        ],
        costs: new Map([
          ["v1", { total: null, line_count: 2, blockers: issue }],
          ["v2", { total: null, line_count: 1, blockers: issue }],
          ["v3", { total: 5, line_count: 2, blockers: issue }],
          ["v4", { total: null, line_count: 0, blockers: issue }],
        ]),
      })
    );

  it("is set only for a null cost with at least one line", () => {
    const { rows } = build();
    const by = (id: string) => rows.find((r) => r.menu_item_id === id)!;
    expect(by("m1")).toMatchObject({
      cost_per_portion: null,
      cost_issue: issue,
    });
    expect(by("m3").cost_issue).toBeNull();
    expect(by("m4").cost_issue).toBeNull();
  });

  it("sin_costo counts every null-cost row over ALL rows", () => {
    const { rows, counts } = build();
    expect(counts.sin_costo).toBe(3);
    filterRecipes(rows, { sinPrecio: true });
    expect(countRecipes(rows).sin_costo).toBe(3);
  });

  it("filterRecipes({ sinCosto }) keeps null-cost rows and ANDs with the others", () => {
    const { rows } = build();
    expect(
      filterRecipes(rows, { sinCosto: true }).map((r) => r.menu_item_id)
    ).toEqual(["m1", "m2", "m4"]);
    expect(
      filterRecipes(rows, { sinCosto: true, sinPrecio: true }).map(
        (r) => r.menu_item_id
      )
    ).toEqual(["m2"]);
    expect(
      filterRecipes(rows, { sinCosto: true, q: "a" }).map((r) => r.menu_item_id)
    ).toEqual(["m1"]);
  });

  it("withoutMoney clears cost_issue", () => {
    const { rows } = build();
    expect(withoutMoney(rows[0]).cost_issue).toBeNull();
  });
});

describe("source", () => {
  it("batch filename without « · recetas» and the batch date; no batch → kind from source_type", () => {
    const { rows } = buildRecipesList(
      input({
        menuItems: [
          item("m1", "A", 10, { source_id: "b1" }),
          item("m2", "B", 10, { source_type: "manual", source_id: null }),
        ],
        versions: [ver("v1", "m1"), ver("v2", "m2")],
        batches: new Map([
          [
            "b1",
            {
              filename: "costos.xlsx · recetas",
              created_at: "2026-05-01T10:00:00Z",
            },
          ],
        ]),
      })
    );
    expect(rows[0].source).toEqual({
      kind: "import",
      filename: "costos.xlsx",
      imported_at: "2026-05-01T10:00:00Z",
    });
    expect(rows[1].source).toEqual({
      kind: "manual",
      filename: null,
      imported_at: null,
    });
  });
});

describe("POS status", () => {
  it("two POS products linked to one menu item → ONE row, product_count 2, vinculado", () => {
    const { rows, counts } = buildRecipesList(
      input({
        links: [
          { menu_item_id: "m1", odoo_product_id: 101 },
          { menu_item_id: "m1", odoo_product_id: 102 },
          { menu_item_id: "m1", odoo_product_id: 102 },
        ],
      })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].pos).toEqual({ state: "vinculado", product_count: 2 });
    expect(counts.sin_vincular).toBe(0);
  });

  it("a menu item listed twice is still one row", () => {
    const { rows } = buildRecipesList(
      input({ menuItems: [item("m1", "A"), item("m1", "A")] })
    );
    expect(rows).toHaveLength(1);
  });
});

describe("filters and counts", () => {
  const data = buildRecipesList(
    input({
      menuItems: [
        item("m1", "Café de prueba", 0),
        item("m2", "Té de ejemplo", 5),
        item("m3", "Jugo de ejemplo", 6),
      ],
      versions: [
        ver("v1", "m1"),
        ver("v2", "m2", { status: "approved", notes: "Aprobada" }),
        ver("v3", "m3", { notes: "Lista para aprobar" }),
      ],
      costs: new Map([
        ["v1", { total: 1, line_count: 1 }],
        ["v2", { total: 1, line_count: 1 }],
        ["v3", { total: 1, line_count: 1 }],
      ]),
      links: [{ menu_item_id: "m2", odoo_product_id: 9 }],
    })
  );

  it("counts are over all rows", () => {
    expect(data.counts).toEqual({
      total: 3,
      borrador: 1,
      en_revision: 1,
      aprobada: 1,
      sin_precio: 1,
      sin_vincular: 2,
      sin_costo: 0,
    });
  });

  it("filters by estado, sin precio, sin vincular; sorted by name", () => {
    expect(data.rows.map((r) => r.name)).toEqual([
      "Café de prueba",
      "Jugo de ejemplo",
      "Té de ejemplo",
    ]);
    expect(
      filterRecipes(data.rows, { estado: "aprobada" }).map((r) => r.name)
    ).toEqual(["Té de ejemplo"]);
    expect(filterRecipes(data.rows, { sinPrecio: true })).toHaveLength(1);
    expect(filterRecipes(data.rows, { sinVincular: true })).toHaveLength(2);
    // The counts do not change with a filter.
    expect(data.counts.total).toBe(3);
  });

  it("search ignores accents and case («cafe» finds «Café de prueba»)", () => {
    expect(filterRecipes(data.rows, { q: "cafe" }).map((r) => r.name)).toEqual([
      "Café de prueba",
    ]);
    expect(filterRecipes(data.rows, { q: "JUGO" })).toHaveLength(1);
    expect(filterRecipes(data.rows, { q: "zzz" })).toHaveLength(0);
  });
});

describe("exclusions", () => {
  it("inactive menu items and menu items with no version are left out", () => {
    const { rows } = buildRecipesList(
      input({
        menuItems: [
          item("m1", "Activo"),
          item("m2", "Inactivo", 10, { status: "inactive" }),
          item("m3", "Sin versión"),
        ],
        versions: [ver("v1", "m1"), ver("v2", "m2")],
      })
    );
    expect(rows.map((r) => r.name)).toEqual(["Activo"]);
  });
});

describe("recipesListLayout", () => {
  const rowWith = (
    id: string,
    filename: string | null,
    imported_at: string | null
  ) =>
    ({
      menu_item_id: id,
      source: { kind: "import", filename, imported_at },
    }) as unknown as RecipeListRow;
  const day = "2026-12-13T10:00:00Z";

  it("no POS link, same file and same day: nothing repeated, the source is shared", () => {
    const rows = [1, 2, 3].map((i) => rowWith(`m${i}`, "costos.xlsx", day));
    expect(recipesListLayout(rows, 0)).toEqual({
      showPos: false,
      showSource: false,
      sharedSource: { filename: "costos.xlsx", imported_at: day },
    });
  });

  it("same UTC day at different times is the same source", () => {
    const rows = [
      rowWith("m1", "costos.xlsx", "2026-12-13T00:05:00Z"),
      rowWith("m2", "costos.xlsx", "2026-12-13T23:55:00Z"),
    ];
    expect(recipesListLayout(rows, 0).showSource).toBe(false);
  });

  it("different days, different files, or a row without a file keep Origen", () => {
    expect(
      recipesListLayout(
        [
          rowWith("m1", "costos.xlsx", day),
          rowWith("m2", "costos.xlsx", "2026-12-14T10:00:00Z"),
        ],
        0
      )
    ).toMatchObject({ showPos: false, showSource: true, sharedSource: null });
    expect(
      recipesListLayout(
        [rowWith("m1", "a.xlsx", day), rowWith("m2", "b.xlsx", day)],
        0
      ).showSource
    ).toBe(true);
    expect(
      recipesListLayout(
        [rowWith("m1", "a.xlsx", day), rowWith("m2", null, null)],
        0
      ).showSource
    ).toBe(true);
  });

  it("all rows without a file: no Origen, nothing to show in the subtitle", () => {
    const rows = [rowWith("m1", null, null), rowWith("m2", null, null)];
    expect(recipesListLayout(rows, 0)).toEqual({
      showPos: false,
      showSource: false,
      sharedSource: null,
    });
  });

  it("with POS links the layout is unchanged; an empty list keeps Origen", () => {
    const rows = [1, 2].map((i) => rowWith(`m${i}`, "costos.xlsx", day));
    expect(recipesListLayout(rows, 3)).toEqual({
      showPos: true,
      showSource: true,
      sharedSource: null,
    });
    expect(recipesListLayout([], 0)).toEqual({
      showPos: false,
      showSource: true,
      sharedSource: null,
    });
  });
});
