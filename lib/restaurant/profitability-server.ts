// lib/restaurant/profitability-server.ts
//
// Server-only aggregator for the Cockpit's profitability sections.
//
// Single round-trip: load every table the cockpit needs in parallel, then
// fan out the math in memory. The costing engine (lib/restaurant/costing.ts)
// is the single source of truth for per-menu-item cost; this file never
// fabricates a cost — when the engine returns null, the dashboard renders
// "—" and surfaces the issue.
//
// Important honesty rule:
//   * COGS / gross profit / gross margin are computed ONLY over revenue from
//     menu items whose cost.status === 'complete'.
//   * `cost_coverage_pct` reports the fraction of revenue included.
//   * Items with incomplete cost are NEVER coerced to 0; they show up in
//     margin-risk tables and the data-quality checklist instead.

import { loadUnitConversions } from "@/lib/restaurant/unit-conversions-server";
import {
  isPurchaseCostEntry,
  loadPriceUpdateRefs,
} from "@/lib/restaurant/price-update-refs";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type CostingData,
  type CostingMenuRecipe,
  type CostingRecipeInput,
  calculateAllComponentCosts,
  calculateAllMenuItemCosts,
  calculateDraftMenuItemCost,
  type MenuDraftCost,
  parseWorkbookCostMatch,
} from "@/lib/restaurant/costing";
import { fetchCostingRecipeVersions } from "@/lib/restaurant/costing-versions";
import { computeIngredientUsage } from "@/lib/restaurant/ingredient-usage";
import type {
  IngredientCostEntry,
  MenuItemCostResult,
  CostStatus,
} from "@/types/restaurant-costing";
import {
  buildScopedNameIndex,
  resolveScopedName,
} from "@/lib/restaurant/scoped-matching";
import {
  fetchAllRows,
  succeededRows,
  warnIfTruncated,
} from "@/lib/restaurant/paginated-read";
import {
  isSameCurrency,
  resolveCompanyCurrency,
} from "@/lib/restaurant/currency";
import { classifySaleLine } from "@/lib/restaurant/sales-revenue";
import { evaluateIngredientPriceTrend } from "@/lib/restaurant/price-trends";
import { fetchAllRowsRetryingWithoutColumn } from "@/lib/restaurant/missing-schema-column";
import {
  fetchCockpitPosProductRollup,
  type CockpitPosProductRollup,
} from "@/lib/restaurant/cockpit-pos-product-rollup";
import { logCockpitTiming } from "@/lib/restaurant/cockpit-timing";
import { loadDishEconomicsWith } from "@/lib/restaurant/costing/dish-economics-server";
import {
  dishesUsingIngredient,
  type DishEconomicsResult,
} from "@/lib/restaurant/costing/dish-economics";
import { legacyMarginRows } from "@/lib/restaurant/costing/dish-economics-adapter";

// ---------------------------------------------------------------------------
// Public DTOs
// ---------------------------------------------------------------------------

export interface MenuMarginRow {
  /** Menu item id, or `pos:<odoo_product_id>` for an unlinked POS dish. */
  menu_item_id: string;
  /** The POS product this row is (dish-economics rows only). */
  odoo_product_id?: number;
  name: string;
  category: string | null;
  selling_price: number | null;
  /** Total units sold across all POS rows mapped to this menu item. */
  units_sold: number;
  /** Sum of net sales (tips excluded) across POS rows mapped to this item. */
  revenue: number;
  /** Raw POS item names mapped to this menu item; useful for surfacing the
   *  joins in the table. */
  raw_pos_names: string[];
  cost: MenuItemCostResult;
  /** cost.cost × units_sold. null when cost.cost is null. */
  estimated_total_cost: number | null;
  /** revenue − estimated_total_cost. null when estimated_total_cost is null. */
  estimated_gross_profit: number | null;
  /**
   * DISPLAY ONLY. For a dish whose only recipe is a draft (in review): its
   * estimated cost, or «pending». Never used in margins, KPIs or totals.
   */
  draft?: MenuDraftCost | null;
}

export interface ProfitabilityKpis {
  revenue_total: number;
  /** Revenue from rows that mapped to a menu item with cost.status==='complete' */
  revenue_with_known_cost: number;
  /** cost × units_sold summed across complete-cost items only. */
  estimated_cogs: number;
  /** revenue_with_known_cost − estimated_cogs. */
  estimated_gross_profit: number;
  /** (estimated_gross_profit / revenue_with_known_cost) × 100. */
  estimated_gross_margin_pct: number | null;
  /** (estimated_cogs / revenue_with_known_cost) × 100. */
  food_cost_pct: number | null;
  /** revenue_with_known_cost / revenue_total × 100. */
  cost_coverage_pct: number;
  /** Total menu items that have a non-complete cost status (excludes
   *  missing_recipe — surfaced separately under "menu items without recipe"). */
  menu_items_with_issues: number;
  /** Menu items that have NO recipe (missing_recipe). */
  menu_items_without_recipe: number;
  /** Currency code (for formatting). */
  currency: string;
}

export interface IngredientPriceTrendRow {
  ingredient_id: string;
  ingredient_name: string;
  latest_supplier_name: string | null;
  previous_cost: number;
  latest_cost: number;
  pct_change: number;
  latest_date: string;
  previous_date: string;
  unit: string;
  currency: string;
  /** Sold dishes whose recipe uses this ingredient directly (R1-09a). */
  affected_dishes?: Array<{ odoo_product_id: number; name: string }>;
}

export interface SupplierSpendRow {
  supplier_id: string;
  supplier_name: string;
  total_spend: number;
  /** Distinct ingredients linked via cost entries. */
  ingredient_count: number;
  pct_of_total: number;
}

export interface DataQualityCounts {
  unmapped_pos_items: number;
  menu_items_without_recipe: number;
  recipes_with_unit_mismatch: number;
  ingredients_without_cost_entries: number;
  components_without_recipe: number;
  supplier_linked_ingredients: number;
  /** POS / cost / menu rows whose currency differs from the company currency. */
  currency_mismatch_rows: number;
}

/** Row counts used by the first-time setup checklist on the cockpit. */
export interface SetupCounts {
  pos_sales_count: number;
  cost_entries_count: number;
  menu_items_count: number;
  mappings_count: number;
  recipe_inputs_count: number;
  supplier_invoices_count: number;
  ingredients_count: number;
}

export interface ProfitabilityData {
  kpis: ProfitabilityKpis;
  marginRows: MenuMarginRow[];
  lowMargin: MenuMarginRow[];
  highFoodCost: MenuMarginRow[];
  highRevenueIncomplete: MenuMarginRow[];
  missingRecipeHighVolume: MenuMarginRow[];
  ingredientPriceTrends: IngredientPriceTrendRow[];
  /** Implausible jumps (tiny previous price, huge %): « revisar precio », never an alert. Optional so older fixtures stay valid. */
  ingredientPriceReview?: IngredientPriceTrendRow[];
  topSupplierSpend: SupplierSpendRow[];
  dataQuality: DataQualityCounts;
  /**
   * Total purchase spend across supplier cost entries (Telegram price updates
   * excluded) — used by the supplier-spend chart. null = could not be
   * computed safely (never render it as 0).
   */
  total_supplier_spend: number | null;
  setupCounts: SetupCounts;
  /**
   * Distinct check_id/order_id values in the POS read. Used by the
   * briefing so it does not page pos_sales_items a second time.
   */
  distinct_check_count: number;
  /** True when any paged fact-table read hit the safety cap. */
  truncated: boolean;
  /**
   * True when a paged POS read failed. KPIs must not be treated as a
   * complete (or smaller) total — the cockpit shows a warning instead.
   */
  readError: boolean;
  /** How POS totals were loaded. Tabs log this as `source`. */
  posSource?: "product-rpc" | "rows" | "error" | "preloaded";
  /**
   * The shared dish-economics load these numbers came from (R1-09a).
   * Null for a company with no Odoo products/links (legacy name-mapped
   * path, CSV uploads).
   */
  dishEconomics?: DishEconomicsResult | null;
}

/** Slim POS shape the profitability aggregator needs. */
export interface ProfitabilityPosRow {
  raw_item_name: string | null;
  quantity: number | null;
  gross_revenue: number | null;
  net_revenue: number | null;
  currency: string | null;
  location_id: string | null;
  is_tip?: boolean | null;
  discount_amount?: number | null;
  check_id?: string | null;
  order_id?: string | null;
}

export interface FetchProfitabilityOptions {
  /**
   * Reuse POS rows already loaded in this request (cockpit sales fetch)
   * so we do not page `pos_sales_items` a second time.
   */
  posRows?: ProfitabilityPosRow[];
  /**
   * Per-product rollup from `cockpit_pos_product_rollup`. When set, the
   * aggregator does not page POS rows. Tests inject this directly.
   */
  posProductRollup?: CockpitPosProductRollup;
  /** Fail-closed: skip POS reads and return empty sales totals. */
  posReadError?: boolean;
  /**
   * Dish side already loaded in this request (dish-economics). Pass null
   * to force the legacy name-mapped path (tests). Undefined: load it.
   */
  dishEconomics?: DishEconomicsResult | null;
  /**
   * Trusted server job with NO user session (the briefing cron uses the
   * service role). The membership-gated rollup RPC answers an EMPTY payload
   * to a non-member, so it is skipped and `pos_sales_items` is read directly,
   * always scoped by company_id (the only guard: the service role bypasses
   * RLS). Never set from a user-facing route.
   */
  serverTrusted?: boolean;
}

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

const LOW_MARGIN_THRESHOLD_PCT = 60;
const HIGH_FOOD_COST_THRESHOLD_PCT = 35;
const PRICE_INCREASE_MIN_PCT = 0; // surface any increase; UI can highlight large ones

// ---------------------------------------------------------------------------
// Aggregator
// ---------------------------------------------------------------------------

export interface ProfitabilitySelection {
  locationId: string;
  /** The selected location's brand, or null for a legacy brand-less location. */
  brandId: string | null;
}

/**
 * Pure brand-scoping rule for menu items — no I/O, directly unit-testable.
 * A location's own brand's items are visible, plus legacy brand_id-NULL
 * items (compatibility fallback); a DIFFERENT brand's items are never
 * shown. Consolidated (selected null/undefined) returns every item
 * unchanged — today's behavior.
 */
export function filterMenuItemsForSelection<
  T extends { brand_id: string | null; location_id?: string | null },
>(menuItems: T[], selected: ProfitabilitySelection | null | undefined): T[] {
  if (!selected) return menuItems;
  const scoped = menuItems.filter((m) => {
    if (m.location_id && m.location_id !== selected.locationId) return false;
    return true;
  });
  if (selected.brandId) {
    const brandId = selected.brandId;
    return scoped.filter((m) => m.brand_id === brandId || m.brand_id === null);
  }
  return scoped.filter((m) => m.brand_id === null);
}

/**
 * Loads every table the cockpit profitability section needs, runs the
 * costing engine, and aggregates per-menu-item revenue from POS sales.
 *
 * @param selected Multi-Restaurant UX v1: when set, scopes `pos_sales_items`
 *   to the given location and `menu_items` to that location's brand (plus
 *   legacy brand_id-NULL items, for compatibility) via
 *   `filterMenuItemsForSelection`. Must already be validated by the caller
 *   against the resolved company — see lib/restaurant/restaurant-context-server.ts.
 *   null/undefined preserves today's company-wide consolidated behavior.
 *   Ingredients/cost entries/suppliers remain company-wide regardless (out
 *   of scope for v1).
 */
export async function fetchProfitabilityData(
  supabase: SupabaseClient,
  companyId: string,
  selected?: ProfitabilitySelection | null,
  options?: FetchProfitabilityOptions
): Promise<ProfitabilityData> {
  type PosRow = ProfitabilityPosRow;
  type MappingRow = {
    raw_pos_item_name: string;
    menu_item_id: string;
    location_id: string | null;
  };
  type MenuItemRow = {
    id: string;
    name: string;
    category: string | null;
    selling_price: number | null;
    currency: string | null;
    brand_id: string | null;
    location_id: string | null;
  };

  const preloadedPos = options?.posRows;
  // One source of truth for every dish's cost, status and coverage
  // (R1-09a). Companies with no Odoo product or link (CSV uploads) keep
  // the legacy name-mapped path below until they are migrated.
  const [companyCurrency, dishSide] = await Promise.all([
    resolveCompanyCurrency(supabase, companyId),
    options?.dishEconomics !== undefined
      ? Promise.resolve(options.dishEconomics)
      : loadDishEconomicsWith(supabase, {
          companyId,
          locationId: selected?.locationId ?? null,
        }).then((load) => {
          if (!load.ok) {
            console.error("[profitability] dish-economics:", load.error);
            return null;
          }
          return load.result.uses_pos_products ? load.result : null;
        }),
  ]);
  const skipLegacyDishTables = dishSide !== null;
  const emptyRows = <T>() =>
    Promise.resolve({ rows: [] as T[], truncated: false, error: null });

  const loadPos = async (): Promise<{
    rows: PosRow[];
    truncated: boolean;
    error: { message?: string } | null;
    productRollup: CockpitPosProductRollup | null;
    posSource: NonNullable<ProfitabilityData["posSource"]>;
  }> => {
    if (options?.posReadError) {
      return {
        rows: [],
        truncated: false,
        error: { message: "pos read failed" },
        productRollup: null,
        posSource: "error",
      };
    }
    if (options?.posProductRollup) {
      return {
        rows: [],
        truncated: false,
        error: null,
        productRollup: options.posProductRollup,
        posSource: "product-rpc",
      };
    }
    if (preloadedPos) {
      return {
        rows: preloadedPos,
        truncated: false,
        error: null,
        productRollup: null,
        posSource: "preloaded",
      };
    }
    // serverTrusted: no auth.uid(), the RPC would answer "empty" (not an
    // error). Walk the rows instead. A rollup with no rows is not final
    // either: the walk below finds nothing for a real member with no sales.
    const rpc = options?.serverTrusted
      ? { rollup: null, missing: true, error: null }
      : await fetchCockpitPosProductRollup(supabase, companyId, {
          locationId: selected?.locationId ?? null,
          currency: companyCurrency,
        });
    if (rpc.rollup && rpc.rollup.row_count > 0) {
      return {
        rows: [],
        truncated: false,
        error: null,
        productRollup: rpc.rollup,
        posSource: "product-rpc",
      };
    }
    if (!rpc.missing && !rpc.rollup) {
      return {
        rows: [],
        truncated: false,
        error: rpc.error ?? { message: "product rollup failed" },
        productRollup: null,
        posSource: "error",
      };
    }
    const walked = await fetchAllRowsRetryingWithoutColumn<PosRow>(
      "is_tip",
      (select) => {
        let q = supabase
          .from("pos_sales_items")
          .select(select)
          .eq("company_id", companyId);
        if (selected) {
          q = q.eq("location_id", selected.locationId);
        }
        return q;
      },
      "raw_item_name, quantity, gross_revenue, net_revenue, currency, location_id, is_tip, discount_amount, check_id, order_id"
    );
    return {
      rows: walked.rows,
      truncated: walked.truncated,
      error: walked.error,
      productRollup: null,
      posSource: walked.error ? "error" : "rows",
    };
  };

  // menu_items is intentionally fetched unfiltered and scoped in-memory via
  // filterMenuItemsForSelection below — see that function's docstring.
  const conversionsPromise = loadUnitConversions(supabase, companyId);
  const [
    posFetched,
    mappingsRes,
    menuItemsRes,
    recipesRes,
    recipeInputsRes,
    componentsRes,
    componentRecipesRes,
    componentRecipeInputsRes,
    ingredientsRes,
    costEntriesRes,
    suppliersRes,
    supplierIngredientsRes,
    supplierInvoicesCountRes,
    priceUpdateRefs,
  ] = await Promise.all([
    loadPos(),
    // Intentionally NOT filtered by location: resolveScopedName below
    // already applies the correct exact-scope-then-company-wide-fallback
    // precedence per POS row once pos_sales_items itself is location-
    // filtered. Pre-filtering this query would break that fallback for
    // legacy/unscoped mappings.
    skipLegacyDishTables
      ? emptyRows<MappingRow>()
      : fetchAllRows<MappingRow>(() =>
          supabase
            .from("pos_item_mappings")
            .select("raw_pos_item_name, menu_item_id, location_id")
            .eq("company_id", companyId)
        ),
    skipLegacyDishTables
      ? emptyRows<MenuItemRow>()
      : fetchAllRows<MenuItemRow>(() =>
          supabase
            .from("menu_items")
            .select(
              "id, name, category, selling_price, currency, brand_id, location_id"
            )
            .eq("company_id", companyId)
        ),
    skipLegacyDishTables
      ? emptyRows<{
          id: string;
          menu_item_id: string;
          status: string | null;
          source_type?: string | null;
          workbook_cost_match?: string | null;
        }>()
      : fetchAllRowsRetryingWithoutColumn<{
          id: string;
          menu_item_id: string;
          status: string | null;
          source_type?: string | null;
          workbook_cost_match?: string | null;
        }>(
          "workbook_cost_match",
          (select) =>
            supabase.from("recipes").select(select).eq("company_id", companyId),
          "id, menu_item_id, status, source_type, workbook_cost_match"
        ),
    skipLegacyDishTables
      ? emptyRows<{
          id: string;
          recipe_id: string;
          input_type: "ingredient" | "component";
          ingredient_id: string | null;
          component_id: string | null;
          quantity: number;
          unit: string;
        }>()
      : fetchAllRows<{
          id: string;
          recipe_id: string;
          input_type: "ingredient" | "component";
          ingredient_id: string | null;
          component_id: string | null;
          quantity: number;
          unit: string;
        }>(() =>
          supabase
            .from("menu_recipe_inputs")
            .select(
              "id, recipe_id, input_type, ingredient_id, component_id, quantity, unit"
            )
            .eq("company_id", companyId)
        ),
    fetchAllRows<{
      id: string;
      name: string;
      status: string | null;
      output_unit: string | null;
    }>(() =>
      supabase
        .from("prepared_components")
        .select(
          "id, company_id, name, category, output_unit, status, notes, created_at, updated_at"
        )
        .eq("company_id", companyId)
    ),
    fetchAllRows<{
      id: string;
      component_id: string;
      output_quantity: number;
      output_unit: string;
      status: string | null;
    }>(() =>
      supabase
        .from("component_recipes")
        .select("id, component_id, output_quantity, output_unit, status")
        .eq("company_id", companyId)
    ),
    fetchAllRows<{
      id: string;
      component_recipe_id: string;
      input_type: "ingredient" | "component";
      ingredient_id: string | null;
      component_id: string | null;
      quantity: number;
      unit: string;
    }>(() =>
      supabase
        .from("component_recipe_inputs")
        .select(
          "id, component_recipe_id, input_type, ingredient_id, component_id, quantity, unit"
        )
        .eq("company_id", companyId)
    ),
    fetchAllRows<{ id: string; name: string; default_unit: string | null }>(
      () =>
        supabase
          .from("ingredients")
          .select("id, name, default_unit")
          .eq("company_id", companyId)
    ),
    fetchAllRows<IngredientCostEntry>(() =>
      supabase
        .from("ingredient_cost_entries")
        .select(
          "id, ingredient_id, supplier_id, source_type, source_id, cost_date, quantity, unit, total_cost, unit_cost, normalized_unit, normalized_unit_cost, currency, notes, created_at"
        )
        .eq("company_id", companyId)
    ),
    fetchAllRows<{ id: string; name: string }>(() =>
      supabase.from("suppliers").select("id, name").eq("company_id", companyId)
    ),
    fetchAllRows<{ supplier_id: string; ingredient_id: string }>(() =>
      supabase
        .from("supplier_ingredients")
        .select("supplier_id, ingredient_id")
        .eq("company_id", companyId)
    ),
    // Lightweight count-only queries for the setup checklist.
    supabase
      .from("supplier_invoices")
      .select("*", { count: "exact", head: true })
      .eq("company_id", companyId),
    // A Telegram price update is a price, not a purchase (#313): its ids are
    // excluded from every purchase total / count below (price-update-refs.ts).
    loadPriceUpdateRefs(supabase, companyId),
  ]);

  const posRes = posFetched;

  // Soft-fail per table. A failed page yields no rows (fetchAllRows fail-closes),
  // matching the old single-query `data ?? []`. POS failures also set
  // `readError` so the cockpit can show a warning instead of $0 as a total.
  const errLog = (name: string, e: { message?: string } | null) =>
    e?.message && console.error(`[profitability] ${name}:`, e.message);
  errLog("pos_sales_items", posRes.error);
  errLog("pos_item_mappings", mappingsRes.error);
  errLog("menu_items", menuItemsRes.error);
  errLog("recipes", recipesRes.error);
  errLog("menu_recipe_inputs", recipeInputsRes.error);
  errLog("prepared_components", componentsRes.error);
  errLog("component_recipes", componentRecipesRes.error);
  errLog("component_recipe_inputs", componentRecipeInputsRes.error);
  errLog("ingredients", ingredientsRes.error);
  errLog("ingredient_cost_entries", costEntriesRes.error);
  errLog("suppliers", suppliersRes.error);
  errLog("supplier_ingredients", supplierIngredientsRes.error);
  errLog("supplier_invoices_count", supplierInvoicesCountRes.error);
  warnIfTruncated("profitability pos_sales_items", posRes);
  warnIfTruncated("profitability pos_item_mappings", mappingsRes);
  warnIfTruncated("profitability menu_recipe_inputs", recipeInputsRes);
  warnIfTruncated("profitability ingredient_cost_entries", costEntriesRes);
  warnIfTruncated(
    "profitability component_recipe_inputs",
    componentRecipeInputsRes
  );

  // ----- Costing engine setup -----
  const menuItems = filterMenuItemsForSelection(
    succeededRows(menuItemsRes),
    selected
  );
  const recipes = succeededRows(recipesRes);
  const recipeInputs = succeededRows(recipeInputsRes);
  const components = succeededRows(componentsRes);
  const componentRecipes = succeededRows(componentRecipesRes);
  const componentRecipeInputs = succeededRows(componentRecipeInputsRes);
  const ingredients = succeededRows(ingredientsRes);
  const costEntries = succeededRows(costEntriesRes);
  const suppliers = succeededRows(suppliersRes);
  const supplierLinks = succeededRows(supplierIngredientsRes);

  const versions = skipLegacyDishTables
    ? {
        menuRecipeVersionsByMenuItemId: new Map(),
        menuRecipeVersionInputsByVersionId: new Map(),
        componentRecipeVersionsByComponentId: new Map(),
        componentRecipeVersionInputsByVersionId: new Map(),
        recipeVersionsError: undefined as string | undefined,
        componentVersionsError: undefined as string | undefined,
      }
    : await fetchCostingRecipeVersions(supabase, companyId);
  errLog(
    "recipe_versions",
    versions.recipeVersionsError
      ? { message: versions.recipeVersionsError }
      : null
  );
  errLog(
    "component_recipe_versions",
    versions.componentVersionsError
      ? { message: versions.componentVersionsError }
      : null
  );

  // Index for the engine.
  const menuInputsByRecipeId = new Map<string, CostingRecipeInput[]>();
  for (const ri of recipeInputs) {
    const list = menuInputsByRecipeId.get(ri.recipe_id) ?? [];
    list.push({
      input_type: ri.input_type,
      ingredient_id: ri.ingredient_id,
      component_id: ri.component_id,
      quantity: ri.quantity,
      unit: ri.unit,
    });
    menuInputsByRecipeId.set(ri.recipe_id, list);
  }
  const componentInputsByRecipeId = new Map<string, CostingRecipeInput[]>();
  for (const ci of componentRecipeInputs) {
    const list = componentInputsByRecipeId.get(ci.component_recipe_id) ?? [];
    list.push({
      input_type: ci.input_type,
      ingredient_id: ci.ingredient_id,
      component_id: ci.component_id,
      quantity: ci.quantity,
      unit: ci.unit,
    });
    componentInputsByRecipeId.set(ci.component_recipe_id, list);
  }
  const unitConversionsByIngredientId = await conversionsPromise;
  const ingredientsById = new Map(ingredients.map((i) => [i.id, i]));
  const componentsById = new Map(
    components.map((c) => [
      c.id,
      { ...c, status: c.status ?? "draft", output_unit: c.output_unit ?? "" },
    ])
  );
  const componentRecipesByComponentId = new Map(
    componentRecipes.map((r) => [
      r.component_id,
      { ...r, status: r.status ?? "draft" },
    ])
  );
  const menuItemsByIdForEngine = new Map(
    menuItems.map((m) => [
      m.id,
      {
        id: m.id,
        name: m.name,
        selling_price: m.selling_price,
        currency: m.currency,
      },
    ])
  );
  const menuRecipesByMenuItemId = new Map<string, CostingMenuRecipe>(
    recipes.map((r) => [
      r.menu_item_id,
      {
        id: r.id,
        menu_item_id: r.menu_item_id,
        status: r.status ?? "draft",
        source_type: r.source_type ?? null,
        workbook_cost_match: parseWorkbookCostMatch(r.workbook_cost_match),
      },
    ])
  );
  const costEntriesByIngredientId = new Map<string, IngredientCostEntry[]>();
  for (const e of costEntries) {
    const list = costEntriesByIngredientId.get(e.ingredient_id) ?? [];
    list.push(e);
    costEntriesByIngredientId.set(e.ingredient_id, list);
  }
  const costingData: CostingData = {
    ingredientsById,
    componentsById,
    componentRecipesByComponentId,
    componentRecipeInputsByRecipeId: componentInputsByRecipeId,
    menuItemsById: menuItemsByIdForEngine,
    menuRecipesByMenuItemId,
    menuRecipeInputsByRecipeId: menuInputsByRecipeId,
    costEntriesByIngredientId,
    unitConversionsByIngredientId,
    menuRecipeVersionsByMenuItemId: versions.menuRecipeVersionsByMenuItemId,
    menuRecipeVersionInputsByVersionId:
      versions.menuRecipeVersionInputsByVersionId,
    componentRecipeVersionsByComponentId:
      versions.componentRecipeVersionsByComponentId,
    componentRecipeVersionInputsByVersionId:
      versions.componentRecipeVersionInputsByVersionId,
  };
  calculateAllComponentCosts(costingData);
  const menuItemCosts = calculateAllMenuItemCosts(costingData);

  // ----- POS revenue aggregation per menu item -----
  // Mappings are exact-match on trimmed raw_item_name, scoped by location
  // (Multi-Restaurant v1, migration 015): a location-specific mapping
  // takes precedence; a company-wide (location_id NULL) mapping is the
  // fallback for legacy/unscoped rows. Same precedence rule as ingest-time
  // menu-item matching — see lib/restaurant/scoped-matching.ts.
  const mappings = succeededRows(mappingsRes);
  const mappingIndex = buildScopedNameIndex(
    mappings.map((m) => ({
      id: m.menu_item_id,
      name: m.raw_pos_item_name,
      scopeId: m.location_id,
    })),
    (s) => s
  );

  type PosAggregate = {
    units_sold: number;
    revenue: number;
    raw_names: Set<string>;
  };
  const posByMenuItem = new Map<string, PosAggregate>();
  const unmappedRawNames = new Set<string>();
  let revenueTotal = 0;
  let mismatchedPosRows = 0;
  let distinctCheckCount = 0;
  let posSalesCount = 0;

  const addMappedLine = (
    raw: string,
    locationId: string | null,
    units: number,
    net: number
  ) => {
    revenueTotal += net;
    const menuItemId = resolveScopedName(mappingIndex, locationId, raw);
    if (!menuItemId) {
      unmappedRawNames.add(raw.toLowerCase());
      return;
    }
    let agg = posByMenuItem.get(menuItemId);
    if (!agg) {
      agg = { units_sold: 0, revenue: 0, raw_names: new Set<string>() };
      posByMenuItem.set(menuItemId, agg);
    }
    agg.units_sold += units;
    agg.revenue += net;
    agg.raw_names.add(raw);
  };

  const posRows = succeededRows(posRes);
  const productRollup = posFetched.productRollup;
  if (productRollup && !posRes.error) {
    posSalesCount = productRollup.row_count;
    distinctCheckCount = productRollup.distinct_check_count;
    mismatchedPosRows = productRollup.currency_mismatch_rows;
    for (const product of productRollup.products) {
      if (product.is_tip) continue;
      const raw = product.raw_item_name.trim();
      if (!raw) continue;
      addMappedLine(raw, product.location_id, product.units, product.net);
    }
  } else {
    const distinctChecks = new Set<string>();
    for (const r of posRows) {
      const check = r.check_id ?? r.order_id ?? null;
      if (check) distinctChecks.add(check);
      const raw = (r.raw_item_name ?? "").trim();
      if (!raw) continue;
      if (r.currency && !isSameCurrency(r.currency, companyCurrency)) {
        mismatchedPosRows++;
        continue;
      }
      const line = classifySaleLine(r);
      if (line.isTip) continue;
      const qty =
        typeof r.quantity === "number" && Number.isFinite(r.quantity)
          ? r.quantity
          : 0;
      addMappedLine(raw, r.location_id, qty, line.net);
    }
    posSalesCount = posRows.length;
    distinctCheckCount = distinctChecks.size;
  }

  // ----- Build per-menu-item margin rows -----
  let marginRows: MenuMarginRow[] = menuItems.map((mi) => {
    const cost = menuItemCosts.get(mi.id) ?? {
      menu_item_id: mi.id,
      cost: null,
      selling_price: mi.selling_price ?? null,
      gross_profit: null,
      gross_margin_pct: null,
      food_cost_pct: null,
      status: "missing_recipe" as CostStatus,
      issues: [],
    };
    const pos = posByMenuItem.get(mi.id);
    const units_sold = pos?.units_sold ?? 0;
    const revenue = pos?.revenue ?? 0;
    const raw_pos_names = pos ? Array.from(pos.raw_names).sort() : [];
    const estimated_total_cost =
      cost.cost !== null && Number.isFinite(cost.cost)
        ? cost.cost * units_sold
        : null;
    const estimated_gross_profit =
      estimated_total_cost !== null ? revenue - estimated_total_cost : null;
    return {
      menu_item_id: mi.id,
      name: mi.name,
      category: mi.category,
      selling_price: mi.selling_price,
      units_sold,
      revenue,
      raw_pos_names,
      cost,
      estimated_total_cost,
      estimated_gross_profit,
      draft:
        cost.status === "missing_recipe"
          ? calculateDraftMenuItemCost(mi.id, costingData)
          : null,
    };
  });
  marginRows.sort((a, b) => b.revenue - a.revenue);

  // ----- KPIs -----
  let revenueWithKnownCost = 0;
  let estimatedCogs = 0;
  for (const r of marginRows) {
    if (r.cost.status === "complete" && r.estimated_total_cost !== null) {
      revenueWithKnownCost += r.revenue;
      estimatedCogs += r.estimated_total_cost;
    }
  }
  const estimatedGrossProfit = revenueWithKnownCost - estimatedCogs;
  const estimatedGrossMarginPct =
    revenueWithKnownCost > 0
      ? (estimatedGrossProfit / revenueWithKnownCost) * 100
      : null;
  const foodCostPct =
    revenueWithKnownCost > 0
      ? (estimatedCogs / revenueWithKnownCost) * 100
      : null;
  const costCoveragePct =
    revenueTotal > 0 ? (revenueWithKnownCost / revenueTotal) * 100 : 0;

  let menuItemsWithoutRecipe = marginRows.filter(
    (m) => m.cost.status === "missing_recipe"
  ).length;
  let menuItemsWithIssues = marginRows.filter(
    (m) => m.cost.status !== "complete" && m.cost.status !== "missing_recipe"
  ).length;

  const currency = companyCurrency;

  let kpis: ProfitabilityKpis = {
    revenue_total: revenueTotal,
    revenue_with_known_cost: revenueWithKnownCost,
    estimated_cogs: estimatedCogs,
    estimated_gross_profit: estimatedGrossProfit,
    estimated_gross_margin_pct: estimatedGrossMarginPct,
    food_cost_pct: foodCostPct,
    cost_coverage_pct: costCoveragePct,
    menu_items_with_issues: menuItemsWithIssues,
    menu_items_without_recipe: menuItemsWithoutRecipe,
    currency,
  };

  // ----- Margin risk slices -----
  let lowMargin = marginRows
    .filter(
      (r) =>
        r.cost.status === "complete" &&
        r.cost.gross_margin_pct !== null &&
        r.cost.gross_margin_pct < LOW_MARGIN_THRESHOLD_PCT
    )
    .sort(
      (a, b) => (a.cost.gross_margin_pct ?? 0) - (b.cost.gross_margin_pct ?? 0)
    )
    .slice(0, 10);

  let highFoodCost = marginRows
    .filter(
      (r) =>
        r.cost.status === "complete" &&
        r.cost.food_cost_pct !== null &&
        r.cost.food_cost_pct > HIGH_FOOD_COST_THRESHOLD_PCT
    )
    .sort((a, b) => (b.cost.food_cost_pct ?? 0) - (a.cost.food_cost_pct ?? 0))
    .slice(0, 10);

  let highRevenueIncomplete = marginRows
    .filter((r) => r.revenue > 0 && r.cost.status !== "complete")
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 10);

  let missingRecipeHighVolume = marginRows
    .filter((r) => r.cost.status === "missing_recipe" && r.units_sold > 0)
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 10);

  // ----- Dish side from the shared loader (R1-09a) -----
  let unmappedCount = unmappedRawNames.size;
  if (dishSide) {
    const t = dishSide.totals;
    marginRows = legacyMarginRows(dishSide);
    menuItemsWithoutRecipe = t.no_recipe_count;
    menuItemsWithIssues = t.missing_price_count;
    unmappedCount = dishSide.dishes.filter((d) => !d.menu_item_id).length;
    kpis = {
      revenue_total: t.food_net_sales,
      revenue_with_known_cost: t.cost_known_net_sales,
      estimated_cogs: t.estimated_cogs,
      estimated_gross_profit: t.gross_margin ?? 0,
      estimated_gross_margin_pct: t.gross_margin_pct,
      food_cost_pct: t.food_cost_pct,
      cost_coverage_pct: t.coverage_pct,
      menu_items_with_issues: t.missing_price_count,
      menu_items_without_recipe: t.no_recipe_count,
      currency: dishSide.currency || companyCurrency,
    };
    const complete = (r: MenuMarginRow) =>
      r.cost.status === "complete" && r.cost.cost !== null;
    lowMargin = marginRows
      .filter(
        (r) =>
          complete(r) &&
          r.cost.gross_margin_pct !== null &&
          r.cost.gross_margin_pct < LOW_MARGIN_THRESHOLD_PCT
      )
      .sort(
        (a, b) =>
          (a.cost.gross_margin_pct ?? 0) - (b.cost.gross_margin_pct ?? 0)
      )
      .slice(0, 10);
    highFoodCost = marginRows
      .filter(
        (r) =>
          complete(r) &&
          r.cost.food_cost_pct !== null &&
          r.cost.food_cost_pct > HIGH_FOOD_COST_THRESHOLD_PCT
      )
      .sort((a, b) => (b.cost.food_cost_pct ?? 0) - (a.cost.food_cost_pct ?? 0))
      .slice(0, 10);
    highRevenueIncomplete = marginRows
      .filter((r) => r.revenue > 0 && r.cost.status !== "complete")
      .slice(0, 10);
    missingRecipeHighVolume = marginRows
      .filter((r) => r.cost.status === "missing_recipe" && r.units_sold > 0)
      .slice(0, 10);
  }

  // ----- Supplier price trends -----
  const supplierNameById = new Map(suppliers.map((s) => [s.id, s.name]));
  const ingredientNameById = new Map(ingredients.map((i) => [i.id, i.name]));

  const ingredientPriceTrends: IngredientPriceTrendRow[] = [];
  const ingredientPriceReview: IngredientPriceTrendRow[] = [];
  for (const [ingredientId, entries] of costEntriesByIngredientId) {
    if (entries.length < 2) continue;
    // One final price per day (latest created_at), latest day vs the previous
    // day with the same unit — see lib/restaurant/price-trends.ts.
    const outcome = evaluateIngredientPriceTrend(entries);
    if (outcome.kind === "none") continue;
    const { latest, previous, pct_change: pctChange } = outcome;
    if (Math.abs(pctChange) < PRICE_INCREASE_MIN_PCT) continue;
    if (
      (latest.currency && !isSameCurrency(latest.currency, companyCurrency)) ||
      (previous.currency && !isSameCurrency(previous.currency, companyCurrency))
    ) {
      continue;
    }
    const row: IngredientPriceTrendRow = {
      ingredient_id: ingredientId,
      ingredient_name: ingredientNameById.get(ingredientId) ?? "(unknown)",
      latest_supplier_name: latest.supplier_id
        ? (supplierNameById.get(latest.supplier_id) ?? null)
        : null,
      previous_cost: previous.normalized_unit_cost,
      latest_cost: latest.normalized_unit_cost,
      pct_change: pctChange,
      latest_date: latest.cost_date,
      previous_date: previous.cost_date,
      unit: latest.normalized_unit,
      currency: latest.currency,
    };
    if (outcome.kind === "review") ingredientPriceReview.push(row);
    else ingredientPriceTrends.push(row);
  }
  ingredientPriceTrends.sort((a, b) => b.pct_change - a.pct_change);
  const topPriceTrends = ingredientPriceTrends.slice(0, 12);
  if (dishSide) {
    for (const trend of topPriceTrends) {
      trend.affected_dishes = dishesUsingIngredient(
        dishSide,
        trend.ingredient_id
      ).map(({ dish }) => ({
        odoo_product_id: dish.odoo_product_id,
        name: dish.name,
      }));
    }
  }

  // ----- Top supplier spend -----
  // Group all cost entries by supplier_id; sum total_cost; count distinct
  // ingredients per supplier.
  const spendBySupplier = new Map<
    string,
    { spend: number; ingredients: Set<string> }
  >();
  let totalSupplierSpend = 0;
  let mismatchedCostEntries = 0;
  for (const e of costEntries) {
    if (e.currency && !isSameCurrency(e.currency, companyCurrency)) {
      mismatchedCostEntries++;
      continue;
    }
    if (!e.supplier_id) continue;
    // A price update is a price, not spend (price-update-refs.ts). When the
    // refs could not be read, no spend is summed at all (shown as «—»).
    if (!priceUpdateRefs || !isPurchaseCostEntry(e, priceUpdateRefs)) continue;
    totalSupplierSpend += e.total_cost ?? 0;
    let agg = spendBySupplier.get(e.supplier_id);
    if (!agg) {
      agg = { spend: 0, ingredients: new Set<string>() };
      spendBySupplier.set(e.supplier_id, agg);
    }
    agg.spend += e.total_cost ?? 0;
    agg.ingredients.add(e.ingredient_id);
  }
  const topSupplierSpend: SupplierSpendRow[] = (
    priceUpdateRefs ? Array.from(spendBySupplier.entries()) : []
  )
    .map(([supplierId, agg]) => ({
      supplier_id: supplierId,
      supplier_name: supplierNameById.get(supplierId) ?? "(unknown)",
      total_spend: agg.spend,
      ingredient_count: agg.ingredients.size,
      pct_of_total:
        totalSupplierSpend > 0 ? (agg.spend / totalSupplierSpend) * 100 : 0,
    }))
    .sort((a, b) => b.total_spend - a.total_spend)
    .slice(0, 12);

  // ----- Data quality checklist -----
  const ingredientsWithEntries = new Set(
    costEntries.map((e) => e.ingredient_id)
  );
  const componentsWithRecipe = new Set(
    componentRecipes.map((cr) => cr.component_id)
  );
  const recipesWithUnitMismatch = marginRows.filter(
    (m) => m.cost.status === "missing_unit_conversion"
  ).length;
  const supplierLinkedIngredients = new Set(
    supplierLinks.map((l) => l.ingredient_id)
  ).size;

  const recipesRead = versions.menuRecipeVersionsByMenuItemId.size > 0;
  const ingredientUsage = computeIngredientUsage({
    menuVersionsByMenuItemId: versions.menuRecipeVersionsByMenuItemId,
    menuInputsByVersionId: versions.menuRecipeVersionInputsByVersionId,
    componentVersionsByComponentId:
      versions.componentRecipeVersionsByComponentId,
    componentInputsByVersionId:
      versions.componentRecipeVersionInputsByVersionId,
  });

  const dataQuality: DataQualityCounts = {
    unmapped_pos_items: unmappedCount,
    menu_items_without_recipe: menuItemsWithoutRecipe,
    recipes_with_unit_mismatch: recipesWithUnitMismatch,
    // R1-15i: an ingredient no active recipe uses never counts as «sin costo»
    // (it is not asked for a price). If the recipes were not read, count all.
    ingredients_without_cost_entries: ingredients.filter(
      (i) =>
        !ingredientsWithEntries.has(i.id) &&
        (!recipesRead || ingredientUsage.inUse.has(i.id))
    ).length,
    components_without_recipe: components.filter(
      (c) => !componentsWithRecipe.has(c.id)
    ).length,
    supplier_linked_ingredients: supplierLinkedIngredients,
    currency_mismatch_rows:
      mismatchedPosRows +
      mismatchedCostEntries +
      menuItems.filter(
        (m) => m.currency && !isSameCurrency(m.currency, companyCurrency)
      ).length,
  };

  const setupCounts: SetupCounts = {
    pos_sales_count: posSalesCount,
    cost_entries_count: costEntries.length,
    menu_items_count: dishSide
      ? new Set(dishSide.dishes.map((d) => d.menu_item_id).filter(Boolean)).size
      : menuItems.length,
    mappings_count: dishSide
      ? dishSide.dishes.filter((d) => d.menu_item_id).length
      : mappings.length,
    recipe_inputs_count: dishSide
      ? dishSide.dishes.reduce((sum, d) => sum + d.lines.length, 0)
      : recipeInputs.length,
    // Real invoices only: a Telegram price update is not an invoice
    // (price-update-refs.ts). Unknown (refs failed) with a non-zero raw count
    // is treated like the error path: 0.
    supplier_invoices_count: purchaseInvoicesCount(
      supplierInvoicesCountRes.error
        ? 0
        : (supplierInvoicesCountRes.count ?? 0),
      priceUpdateRefs
    ),
    ingredients_count: ingredients.length,
  };

  logCockpitTiming("tabs-pos", {
    source: posFetched.posSource,
    rows: posSalesCount,
    products: productRollup?.products.length ?? posRows.length,
  });

  const result: ProfitabilityData = {
    kpis,
    marginRows,
    lowMargin,
    highFoodCost,
    highRevenueIncomplete,
    missingRecipeHighVolume,
    ingredientPriceTrends: topPriceTrends,
    ingredientPriceReview: ingredientPriceReview.slice(0, 12),
    topSupplierSpend,
    dataQuality,
    total_supplier_spend: priceUpdateRefs ? totalSupplierSpend : null,
    setupCounts,
    distinct_check_count: distinctCheckCount,
    posSource: posFetched.posSource,
    truncated:
      posRes.truncated ||
      mappingsRes.truncated ||
      menuItemsRes.truncated ||
      recipesRes.truncated ||
      recipeInputsRes.truncated ||
      componentsRes.truncated ||
      componentRecipesRes.truncated ||
      componentRecipeInputsRes.truncated ||
      ingredientsRes.truncated ||
      costEntriesRes.truncated ||
      suppliersRes.truncated ||
      supplierIngredientsRes.truncated,
    readError: Boolean(posRes.error),
    dishEconomics: dishSide,
  };
  rememberCostingData(result, costingData);
  return result;
}

const costingDataByProfitability = new WeakMap<
  ProfitabilityData,
  CostingData
>();

function rememberCostingData(data: ProfitabilityData, costing: CostingData) {
  costingDataByProfitability.set(data, costing);
}

export function costingDataFromProfitability(
  data: ProfitabilityData
): CostingData | null {
  return costingDataByProfitability.get(data) ?? null;
}

/** Raw invoice count minus price-update invoices; 0 if that cannot be known. */
export function purchaseInvoicesCount(
  rawCount: number,
  refs: { invoiceIds: ReadonlySet<string> } | null
): number {
  if (rawCount === 0) return 0;
  if (!refs) return 0;
  return Math.max(0, rawCount - refs.invoiceIds.size);
}
