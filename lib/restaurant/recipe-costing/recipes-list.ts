// lib/restaurant/recipe-costing/recipes-list.ts
//
// The company's recipes as ONE flat list, with or without a POS product.
// A recipe is a menu_items row with at least one recipe_versions row; the POS
// link is optional and separate. Pure: no I/O. The server loader
// (recipes-list-server.ts) reads the rows and the costed lines; nothing here
// adds cost maths, it only picks, labels and counts.

import { normalizeMatchName } from "@/lib/restaurant/cost-workbook/names";
import { pickDishVersions } from "@/lib/restaurant/costing/dish-state";
import { recipeStatusOf } from "./workspace";

/** Labels (owned by the A2 screen): Borrador / En revisión / Aprobada. */
export type RecipeEstado = "borrador" | "en_revision" | "aprobada";

export interface CostIssue {
  missing_price: string[];
  unit: string[];
}

export interface RecipeListRow {
  menu_item_id: string;
  name: string;
  category: string | null;
  estado: RecipeEstado;
  recipe_version_id: string;
  version_number: number;
  /** Null when any line is pending or unpriced: never a partial sum. */
  cost_per_portion: number | null;
  cost_complete: boolean;
  /** Null when the price is null or <= 0 (the screen says «Sin precio»). */
  selling_price: number | null;
  /**
   * The menu has no price for it (missing or 0). Kept when money is hidden, so
   * «Sin precio» filters and counts work for every role.
   */
  no_price: boolean;
  /** (price − cost) / price × 100; null without a price or a cost. */
  margin_pct: number | null;
  /** price − cost per portion; null without a price or a cost. */
  margin_amount: number | null;
  /**
   * How the margin is shown: negative = warning, none = no price or no cost
   * (a neutral «—»), positive otherwise. Decided here, never in React.
   */
  margin_tone: "positive" | "negative" | "none";
  /**
   * Why the cost is «—»: names of the lines without a price and of the lines
   * whose unit cannot be converted. Null when the cost exists or the version
   * has no lines. Hidden with the other money.
   */
  cost_issue: CostIssue | null;
  /** Lines of the shown version. */
  ingredient_count: number;
  source: {
    kind: "import" | "manual" | "menu" | "other";
    filename: string | null;
    imported_at: string | null;
  };
  pos: {
    state: "vinculado" | "sin_vincular";
    product_count: number;
  };
}

export interface RecipeListCounts {
  total: number;
  borrador: number;
  en_revision: number;
  aprobada: number;
  sin_precio: number;
  sin_vincular: number;
  /** Rows whose cost is «—» (no cost per portion). */
  sin_costo: number;
}

export interface RecipeListMenuItem {
  id: string;
  name: string;
  category: string | null;
  selling_price: number | null;
  status: string | null;
  source_type: string | null;
  source_id: string | null;
}

export interface RecipeListVersion {
  id: string;
  menu_item_id: string;
  version_number: number;
  status: string;
  effective_date: string | null;
  notes?: string | null;
}

/** What the costed lines of one version add up to (from the cost engine). */
export interface RecipeVersionCost {
  total: number | null;
  line_count: number;
  /** Names behind a null total (from the same lines; no extra read). */
  blockers?: CostIssue;
}

export interface RecipeListInput {
  menuItems: readonly RecipeListMenuItem[];
  versions: readonly RecipeListVersion[];
  /** By recipe_versions.id. */
  costs: ReadonlyMap<string, RecipeVersionCost>;
  /** One entry per pos_product_links row that points at a menu item. */
  links: ReadonlyArray<{
    menu_item_id: string | null;
    odoo_product_id: number;
  }>;
  /** cost_import_batches by id (menu_items.source_id). */
  batches: ReadonlyMap<string, { filename: string; created_at: string }>;
  asOfDate?: string | null;
}

/** The SAME rule as the Plato workspace (`recipeStatusOf`), in three states. */
export function estadoOf(
  version: { status: string; notes?: string | null } | null
): RecipeEstado {
  const status = recipeStatusOf(
    version
      ? {
          status: version.status === "approved" ? "approved" : "in_review",
          notes: version.notes,
        }
      : undefined
  );
  if (status === "aprobada") return "aprobada";
  if (status === "por_aprobar") return "en_revision";
  return "borrador";
}

export function sourceKindOf(
  sourceType: string | null
): RecipeListRow["source"]["kind"] {
  if (sourceType === "import") return "import";
  if (sourceType === "manual") return "manual";
  if (sourceType === "menu") return "menu";
  return "other";
}

/** «archivo.xlsx · recetas» → «archivo.xlsx» (as workspace-server does). */
export function batchFilename(filename: string): string {
  return filename.replace(/ · recetas$/, "");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function buildRecipesList(input: RecipeListInput): {
  rows: RecipeListRow[];
  counts: RecipeListCounts;
} {
  const versionsByItem = new Map<string, RecipeListVersion[]>();
  for (const v of input.versions) {
    const list = versionsByItem.get(v.menu_item_id) ?? [];
    list.push(v);
    versionsByItem.set(v.menu_item_id, list);
  }
  const productsByItem = new Map<string, Set<number>>();
  for (const link of input.links) {
    if (!link.menu_item_id) continue;
    const set = productsByItem.get(link.menu_item_id) ?? new Set<number>();
    set.add(link.odoo_product_id);
    productsByItem.set(link.menu_item_id, set);
  }

  const seen = new Set<string>();
  const rows: RecipeListRow[] = [];
  for (const item of input.menuItems) {
    if (seen.has(item.id)) continue; // one row per menu_item, never twice
    seen.add(item.id);
    if (item.status === "inactive") continue;
    const versions = versionsByItem.get(item.id) ?? [];
    // The SAME pick Platos uses: the approved version in force, else the newest.
    const { version } = pickDishVersions(versions, input.asOfDate ?? null);
    if (!version) continue;

    const cost = input.costs.get(version.id) ?? {
      total: null,
      line_count: 0,
    };
    const price =
      item.selling_price !== null && item.selling_price > 0
        ? item.selling_price
        : null;
    const total = cost.total;
    const margin =
      price !== null && total !== null
        ? round2(((price - total) / price) * 100)
        : null;
    const marginAmount =
      price !== null && total !== null ? round2(price - total) : null;
    const batch = item.source_id ? input.batches.get(item.source_id) : null;
    const products = productsByItem.get(item.id)?.size ?? 0;
    rows.push({
      menu_item_id: item.id,
      name: item.name,
      category: item.category,
      estado: estadoOf(version),
      recipe_version_id: version.id,
      version_number: version.version_number,
      cost_per_portion: total,
      cost_complete: total !== null,
      selling_price: price,
      no_price: price === null,
      margin_pct: margin,
      margin_amount: marginAmount,
      margin_tone:
        margin === null ? "none" : margin < 0 ? "negative" : "positive",
      cost_issue:
        total === null && cost.line_count > 0 && cost.blockers
          ? {
              missing_price: [...cost.blockers.missing_price],
              unit: [...cost.blockers.unit],
            }
          : null,
      ingredient_count: cost.line_count,
      source: {
        kind: sourceKindOf(item.source_type),
        filename: batch ? batchFilename(batch.filename) : null,
        imported_at: batch ? batch.created_at : null,
      },
      pos: {
        state: products > 0 ? "vinculado" : "sin_vincular",
        product_count: products,
      },
    });
  }
  rows.sort((a, b) => {
    const ka = normalizeMatchName(a.name);
    const kb = normalizeMatchName(b.name);
    return ka < kb
      ? -1
      : ka > kb
        ? 1
        : a.menu_item_id < b.menu_item_id
          ? -1
          : 1;
  });
  return { rows, counts: countRecipes(rows) };
}

/** Counts over ALL rows, never over a filtered list. */
export function countRecipes(rows: readonly RecipeListRow[]): RecipeListCounts {
  const counts: RecipeListCounts = {
    total: rows.length,
    borrador: 0,
    en_revision: 0,
    aprobada: 0,
    sin_precio: 0,
    sin_vincular: 0,
    sin_costo: 0,
  };
  for (const row of rows) {
    counts[row.estado] += 1;
    if (row.no_price) counts.sin_precio += 1;
    if (row.pos.state === "sin_vincular") counts.sin_vincular += 1;
    if (row.cost_per_portion === null) counts.sin_costo += 1;
  }
  return counts;
}

export interface RecipeFilters {
  estado?: RecipeEstado | null;
  sinPrecio?: boolean;
  sinVincular?: boolean;
  /** Only rows whose cost is «—». */
  sinCosto?: boolean;
  /** Plato name, accent- and case-insensitive. */
  q?: string | null;
}

export function filterRecipes(
  rows: readonly RecipeListRow[],
  filters: RecipeFilters
): RecipeListRow[] {
  const q = filters.q ? normalizeMatchName(filters.q) : "";
  return rows.filter(
    (row) =>
      (!filters.estado || row.estado === filters.estado) &&
      (!filters.sinPrecio || row.no_price) &&
      (!filters.sinCosto || row.cost_per_portion === null) &&
      (!filters.sinVincular || row.pos.state === "sin_vincular") &&
      (!q || normalizeMatchName(row.name).includes(q))
  );
}

export const ESTADO_LABELS: Record<RecipeEstado, string> = {
  borrador: "Borrador",
  en_revision: "En revisión",
  aprobada: "Aprobada",
};

/** A role without prices.view never gets a cost, a price or a margin. */
export function withoutMoney(row: RecipeListRow): RecipeListRow {
  return {
    ...row,
    cost_per_portion: null,
    selling_price: null,
    margin_pct: null,
    margin_amount: null,
    margin_tone: "none",
    cost_issue: null,
  };
}

export interface RecipesListLayout {
  /** false when the company has no POS link: hide the POS column and the «Sin vincular» chip. */
  showPos: boolean;
  /** false when showPos is false AND every listed row has the same source file and the same import date. */
  showSource: boolean;
  /** The one shared source, only when showSource is false and there is a file name; otherwise null. */
  sharedSource: { filename: string; imported_at: string | null } | null;
}

/**
 * Which columns the list needs. Looks at ALL rows (never a filtered or paged
 * list), so filtering never changes the layout. «Same source» = same file name
 * and same UTC calendar day.
 */
export function recipesListLayout(
  rows: readonly RecipeListRow[],
  posLinkCount: number
): RecipesListLayout {
  const showPos = posLinkCount > 0;
  if (showPos || rows.length === 0) {
    return { showPos, showSource: true, sharedSource: null };
  }
  const keyOf = (r: RecipeListRow) =>
    `${r.source.filename ?? ""}|${(r.source.imported_at ?? "").slice(0, 10)}`;
  const first = rows[0].source;
  const same = rows.every((r) => keyOf(r) === keyOf(rows[0]));
  if (!same) return { showPos, showSource: true, sharedSource: null };
  return {
    showPos,
    showSource: false,
    sharedSource: first.filename
      ? { filename: first.filename, imported_at: first.imported_at }
      : null,
  };
}
