// A1 characterization: what a company WITH POS products gets today, and what a
// company with 0 POS and 0 recipes gets. Written before any A1 code change;
// it must pass unchanged at the end. Synthetic data only.
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildMenuSummary } from "@/lib/restaurant/costing/menu-summary";
import { loadEditor } from "@/lib/restaurant/recipe-costing/editor-service";
import { createSupabaseEditorStore } from "@/lib/restaurant/recipe-costing/editor-store";
import { confirmPlato } from "@/lib/restaurant/recipe-costing/plato-server";
import type { RecipeActor } from "@/lib/restaurant/recipe-costing/approval";
import {
  buildRecipeCostingWorkspace,
  type WorkspaceVersion,
} from "@/lib/restaurant/recipe-costing/workspace";
import type { RankedPosProduct } from "@/lib/restaurant/pos-product-list";
import { TREATMENT_RULES } from "@/lib/restaurant/pos-treatments";
import {
  CO,
  dish,
  fixtureDb,
  line,
  link,
  recipe,
  version,
} from "./helpers/recipes-list-fixture";

const owner: RecipeActor = {
  user_id: "u-owner",
  role: "owner",
  is_milton_staff: false,
};
const manager: RecipeActor = {
  user_id: "u-manager",
  role: "manager",
  is_milton_staff: false,
};

/** 3 POS products: 101 approved, 102 in review, 103 with no recipe. */
function posCompany() {
  return fixtureDb({
    menu_items: [
      dish("m1", "Plato de ejemplo 1", 10),
      dish("m2", "Plato de ejemplo 2", 8),
    ],
    recipes: [recipe("r1", "m1"), recipe("r2", "m2")],
    recipe_versions: [
      version("v1", "r1", "m1", {
        status: "approved",
        notes: "Aprobada",
        approved_at: "2026-05-02T00:00:00Z",
      }),
      version("v2", "r2", "m2"),
    ],
    recipe_version_inputs: [
      line("l1", "v1", "i-cafe"),
      line("l2", "v1", "i-leche"),
      line("l3", "v2", "i-cafe"),
      line("l4", "v2", "i-leche", 3),
    ],
    pos_product_links: [
      link("L1", 101, "m1", { link_state: "confirmado" }),
      link("L2", 102, "m2", { evidence: { source: "manual_pick" } }),
      link("L3", 103, null),
    ],
  });
}

const editorCtx = (db: ReturnType<typeof posCompany>, odoo: number) => ({
  store: createSupabaseEditorStore(db.client as SupabaseClient),
  companyId: CO,
  odooProductId: odoo,
  locationId: null,
  userId: "u-owner",
  omitOptions: true,
});

describe("characterization: company WITH POS products", () => {
  it("loadEditor: an approved dish is read-only and costed on its own lines", async () => {
    const r = await loadEditor(editorCtx(posCompany(), 101));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect({
      editable: r.state.editable,
      version_id: r.state.version_id,
      total_cost: r.state.total_cost,
      pending: r.state.pending,
      lines: r.state.lines.map((l) => [l.name, l.amount]),
    }).toEqual({
      editable: false,
      version_id: "v1",
      total_cost: 8,
      pending: 0,
      lines: [
        ["Café de prueba", 6],
        ["Leche de prueba", 2],
      ],
    });
  });

  it("loadEditor: a draft dish is editable; a product with no link answers 404", async () => {
    const r = await loadEditor(editorCtx(posCompany(), 102));
    expect(r.ok && r.state.editable).toBe(true);
    expect(r.ok && r.state.total_cost).toBe(9);
    const none = await loadEditor(editorCtx(posCompany(), 999));
    expect(none.ok).toBe(false);
    expect(!none.ok && none.status).toBe(404);
  });

  it("confirmPlato: a manager confirms the link and sends the draft for approval", async () => {
    const db = posCompany();
    const result = await confirmPlato({
      supabase: db.client as SupabaseClient,
      companyId: CO,
      actor: manager,
      odooProductId: 102,
      recipeVersionId: "v2",
    });
    expect(result).toEqual({ ok: true, link: "confirmado", recipe: "enviada" });
    expect(
      db.tables.pos_product_links.find((l) => l.id === "L2")
    ).toMatchObject({ link_state: "confirmado", confirmed_by: "u-manager" });
    expect(db.tables.recipe_versions.find((v) => v.id === "v2")).toMatchObject({
      status: "in_review",
      notes: "Lista para aprobar",
    });
  });

  it("confirmPlato: an owner confirms the link and approves the version", async () => {
    const db = posCompany();
    const result = await confirmPlato({
      supabase: db.client as SupabaseClient,
      companyId: CO,
      actor: owner,
      odooProductId: 102,
      recipeVersionId: "v2",
    });
    expect(result).toEqual({
      ok: true,
      link: "confirmado",
      recipe: "aprobada",
    });
    expect(db.tables.recipe_versions.find((v) => v.id === "v2")).toMatchObject({
      status: "approved",
      notes: "Aprobada",
    });
  });

  it("confirmPlato: a product with no recipe answers «sin receta» (400)", async () => {
    const result = await confirmPlato({
      supabase: posCompany().client as SupabaseClient,
      companyId: CO,
      actor: owner,
      odooProductId: 103,
      recipeVersionId: null,
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
  });
});

// --- Confirmar platos / queue (pure) ----------------------------------------

const dishRow = (
  id: number,
  name: string,
  status: string,
  over: Record<string, unknown> = {}
) => ({
  odoo_product_id: id,
  name,
  share_of_food_sales: 0.3,
  unit_cost: status === "aprobado" ? 4 : null,
  food_cost_pct: status === "aprobado" ? 40 : null,
  unit_margin: status === "aprobado" ? 6 : null,
  in_cogs: status === "aprobado",
  covered: status === "aprobado",
  status,
  status_label: status,
  excel_total: null,
  excel_diff_flag: false,
  recipe_version_id: status === "sin_receta" ? null : `v-${id}`,
  lines: [],
  ...over,
});
const totals = {
  food_cost_pct: 40,
  avg_unit_margin: 6,
  coverage_pct: 30,
  dish_count: 3,
};

describe("characterization: Confirmar platos (buildMenuSummary)", () => {
  it("3 POS dishes, one approved: the step counts them as today", () => {
    const summary = buildMenuSummary(
      {
        dishes: [
          dishRow(101, "Plato de ejemplo 1", "aprobado"),
          dishRow(102, "Plato de ejemplo 2", "borrador"),
          dishRow(103, "Plato de ejemplo 3", "sin_receta"),
        ],
        totals,
      } as never,
      { excelUploaded: true }
    );
    const platos = summary.setup.steps.find((s) => s.id === "platos")!;
    expect(platos).toEqual({
      id: "platos",
      label: "Confirmar platos (1 de 3)",
      done: false,
      href: expect.stringContaining("/dashboard/restaurant/menu"),
      action: "Continuar: revisar 2 platos",
    });
    expect({
      done: summary.setup.done,
      total: summary.setup.total,
      kpis: summary.kpis,
    }).toMatchInlineSnapshot(`
      {
        "done": 3,
        "kpis": {
          "avg_unit_margin": 6,
          "coverage_pct": 30,
          "covered_dishes": 1,
          "dish_count": 3,
          "food_cost_pct": 40,
          "low_margin_count": 0,
        },
        "total": 4,
      }
    `);
  });

  it("0 POS dishes and 0 recipes: the step is plain and not done", () => {
    const summary = buildMenuSummary(
      { dishes: [], totals: { ...totals, dish_count: 0 } } as never,
      { excelUploaded: false }
    );
    const platos = summary.setup.steps.find((s) => s.id === "platos")!;
    expect(platos).toMatchInlineSnapshot(`
      {
        "action": "Continuar: revisar 0 platos",
        "done": false,
        "href": "/dashboard/restaurant/menu/platos?estado=falta_precio,borrador,sin_receta",
        "id": "platos",
        "label": "Confirmar platos",
      }
    `);
    expect(summary.setup.complete).toBe(false);
  });
});

function product(
  id: number,
  name: string,
  net: number,
  partial: Partial<RankedPosProduct> = {}
): RankedPosProduct {
  const classification = partial.classification ?? "plato_preparado";
  return {
    odoo_product_id: id,
    odoo_name: name,
    net_sales: net,
    share_of_net_sales: net / 100,
    share_of_food_sales: net / 100,
    units_sold: 10,
    category: null,
    is_combo: false,
    components: [],
    excluded_parts: [],
    classification_label: "",
    suggested_treatment: null,
    in_food_sales: TREATMENT_RULES[classification].in_food_sales,
    link_state: "sin_vincular",
    link_state_label: "",
    menu_item_id: null,
    counts_toward_coverage: false,
    ...partial,
    classification,
    treatment: partial.treatment ?? classification,
  };
}
const wv = (
  menu: string,
  status: "approved" | "in_review",
  notes: string | null = null
): WorkspaceVersion => ({
  id: `v-${menu}`,
  recipe_id: `r-${menu}`,
  menu_item_id: menu,
  version_number: 1,
  status,
  effective_date: null,
  source_type: "import",
  notes,
});

describe("characterization: workspace platoQueue", () => {
  const build = (products: RankedPosProduct[], versions: WorkspaceVersion[]) =>
    buildRecipeCostingWorkspace({
      companyId: "co",
      companyName: null,
      currency: "USD",
      periodLabel: null,
      view: "resumen",
      actor: owner,
      products,
      links: [],
      versions,
      menuItems: [],
      batches: [],
      coveragePct: 0,
      netSales: 97,
      coveredNetSales: 40,
      selectedOdooProductId: null,
    });

  it("3 POS products: queue, progress and setup checklist", () => {
    const w = build(
      [
        product(1, "Pollo", 40, {
          link_state: "confirmado",
          menu_item_id: "m1",
        }),
        product(2, "Sopa", 30, { link_state: "sugerido", menu_item_id: "m2" }),
        product(3, "Taco", 2),
      ],
      [wv("m1", "approved"), wv("m2", "in_review")]
    );
    expect({
      queue: w.plato_queue.map((r) => [r.odoo_name, r.status]),
      progress: w.plato_progress,
      setup: w.setup_checklist.map((s) => [s.id, s.done, s.detail]),
    }).toMatchInlineSnapshot(`
      {
        "progress": {
          "done": 1,
          "label": "1 de 3 platos aprobados",
          "total": 3,
        },
        "queue": [
          [
            "Pollo",
            "listo",
          ],
          [
            "Sopa",
            "borrador",
          ],
          [
            "Taco",
            "sin_receta",
          ],
        ],
        "setup": [
          [
            "pos",
            true,
            "3 productos de Odoo con ventas",
          ],
          [
            "excel",
            true,
            "Recetas importadas del archivo",
          ],
          [
            "platos",
            false,
            "1 de 3 confirmados · 1 sugeridos · 1 aprobados",
          ],
        ],
      }
    `);
  });

  it("0 POS products and 0 recipes: empty queue, setup not done", () => {
    const w = build([], []);
    expect({
      queue: w.plato_queue,
      progress: w.plato_progress,
      setup: w.setup_checklist.map((s) => [s.id, s.done, s.detail]),
    }).toMatchInlineSnapshot(`
      {
        "progress": {
          "done": 0,
          "label": "0 de 0 platos aprobados",
          "total": 0,
        },
        "queue": [],
        "setup": [
          [
            "pos",
            false,
            "Todavía no llegan ventas de Odoo. Conecta tu POS en Datos.",
          ],
          [
            "excel",
            false,
            "Sube tu archivo de costos.",
          ],
          [
            "platos",
            false,
            "0 de 0 confirmados · 0 sugeridos · 0 aprobados",
          ],
        ],
      }
    `);
  });
});
