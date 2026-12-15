// lib/restaurant/recipe-costing/recipes-list-server.ts
//
// Every recipe of the company, with or without a POS product (A1). One cost
// context read for the whole list (the engine that costs the dishes), no
// per-row queries, and never `pos_product_links.evidence`. Company comes from
// auth, never from the request. Never throws: a failed read is `ok: false`.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  costingAsOf,
  loadDishCostContextWith,
} from "@/lib/restaurant/costing/dish-economics-server";
import { totalOfLines } from "@/lib/restaurant/costing/dish-economics";
import { pickDishVersions } from "@/lib/restaurant/costing/dish-state";
import { fetchAllRows } from "@/lib/restaurant/paginated-read";
import {
  FLAG_PENDING_UNIT,
  hydrateLines,
  latestPrice,
  type EditorLine,
  type PriceMeta,
} from "./editor";
import { can, resolveActor } from "@/lib/auth/permissions";
import {
  buildRecipesList,
  withoutMoney,
  type RecipeListCounts,
  type RecipeListMenuItem,
  type RecipeListRow,
  type CostIssue,
  type RecipeVersionCost,
} from "./recipes-list";

export type CompanyRecipesLoad =
  | {
      ok: true;
      rows: RecipeListRow[];
      counts: RecipeListCounts;
      /** pos_product_links rows of the company (the read already made). */
      posLinkCount: number;
    }
  | { ok: false; error: string };

const ITEM_SELECT =
  "id, name, category, selling_price, location_id, status, source_type, source_id";
/** NEVER the evidence column: the list does not need it. */
const LINK_SELECT =
  "id, menu_item_id, odoo_product_id, location_id, link_state";

const asNumberOrNull = (v: unknown): number | null =>
  v == null || Number.isNaN(Number(v)) ? null : Number(v);

/**
 * Why a version has no cost, read from the SAME costed lines (no extra
 * query): pending lines whose unit cannot be converted go to `unit`, every
 * other pending line (no price) to `missing_price`. Names are de-duplicated,
 * in line order.
 */
export function collectCostBlockers(
  lines: ReadonlyArray<
    Pick<EditorLine, "name" | "raw_name" | "pending" | "flags" | "amount">
  >
): CostIssue {
  const missing = new Set<string>();
  const unit = new Set<string>();
  for (const line of lines) {
    if (!line.pending && line.amount !== null) continue;
    const name = (line.name ?? line.raw_name ?? "").trim();
    if (!name) continue;
    if (line.flags.includes(FLAG_PENDING_UNIT)) unit.add(name);
    else missing.add(name);
  }
  return { missing_price: [...missing], unit: [...unit] };
}

export async function loadCompanyRecipes(
  supabase: SupabaseClient,
  input: {
    companyId: string;
    locationId?: string | null;
    asOfDate?: string | null;
  }
): Promise<CompanyRecipesLoad> {
  const { companyId } = input;
  const locationId = input.locationId ?? null;
  try {
    const [itemsRes, linksRes, contextRes] = await Promise.all([
      fetchAllRows<Record<string, unknown>>(() => {
        const q = supabase
          .from("menu_items")
          .select(ITEM_SELECT)
          .eq("company_id", companyId);
        // Same location rule as the kitchen recipes: company-wide or this one.
        return locationId
          ? q.or(`location_id.is.null,location_id.eq.${locationId}`)
          : q;
      }),
      fetchAllRows<Record<string, unknown>>(() =>
        supabase
          .from("pos_product_links")
          .select(LINK_SELECT)
          .eq("company_id", companyId)
      ),
      loadDishCostContextWith(supabase, companyId),
    ]);
    if (itemsRes.error)
      return { ok: false, error: itemsRes.error.message ?? "menu_items" };
    if (linksRes.error)
      return { ok: false, error: linksRes.error.message ?? "links" };
    if (!contextRes.ok) return { ok: false, error: contextRes.error };
    const ctx = contextRes.context;

    const menuItems: RecipeListMenuItem[] = itemsRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name ?? ""),
      category: typeof r.category === "string" ? r.category : null,
      selling_price: asNumberOrNull(r.selling_price),
      status: typeof r.status === "string" ? r.status : null,
      source_type: typeof r.source_type === "string" ? r.source_type : null,
      source_id: typeof r.source_id === "string" ? r.source_id : null,
    }));
    const wanted = new Set(menuItems.map((m) => m.id));
    const versions = ctx.versions.filter((v) => wanted.has(v.menu_item_id));

    // Cost only the version each row shows (the SAME pick as Platos).
    const costingData = input.asOfDate
      ? costingAsOf(ctx.costing.data, input.asOfDate)
      : ctx.costing.data;
    const prices = new Map<string, PriceMeta | null>();
    const priceOf = (id: string): PriceMeta | null => {
      if (!prices.has(id)) {
        prices.set(id, latestPrice(costingData, id, ctx.costing.sourceOf));
      }
      return prices.get(id) ?? null;
    };
    const names = {
      ingredients: new Map(
        [...costingData.ingredientsById.values()].map((r) => [r.id, r.name])
      ),
      components: new Map(
        [...costingData.componentsById.values()].map((r) => [r.id, r.name])
      ),
    };
    const byItem = new Map<string, typeof versions>();
    for (const v of versions) {
      byItem.set(v.menu_item_id, [...(byItem.get(v.menu_item_id) ?? []), v]);
    }
    const costs = new Map<string, RecipeVersionCost>();
    for (const list of byItem.values()) {
      const { approved, version } = pickDishVersions(
        list,
        input.asOfDate ?? null
      );
      if (!version) continue;
      const lines = hydrateLines({
        data: costingData,
        evidenceLines: [],
        readOnly: !!approved,
        inputs: ctx.inputsByVersionId.get(version.id) ?? [],
        names: { ...names, priceOf, suggest: () => null },
      });
      costs.set(version.id, {
        total: totalOfLines(lines),
        line_count: lines.length,
        blockers: collectCostBlockers(lines),
      });
    }

    // The import batches the shown recipes came from (one read, distinct ids).
    const batchIds = [
      ...new Set(
        menuItems.map((m) => m.source_id).filter((x): x is string => !!x)
      ),
    ];
    const batches = new Map<string, { filename: string; created_at: string }>();
    if (batchIds.length > 0) {
      const batchRes = await fetchAllRows<Record<string, unknown>>(() =>
        supabase
          .from("cost_import_batches")
          .select("id, filename, created_at")
          .eq("company_id", companyId)
          .in("id", batchIds)
      );
      // A batch we cannot read only costs the file name: the list stays whole.
      if (!batchRes.error) {
        for (const b of batchRes.rows) {
          batches.set(String(b.id), {
            filename: String(b.filename ?? ""),
            created_at: String(b.created_at ?? ""),
          });
        }
      }
    }

    const { rows, counts } = buildRecipesList({
      menuItems,
      versions,
      costs,
      links: linksRes.rows.map((l) => ({
        menu_item_id:
          typeof l.menu_item_id === "string" ? l.menu_item_id : null,
        odoo_product_id: Number(l.odoo_product_id),
      })),
      batches,
      asOfDate: input.asOfDate ?? null,
    });
    return { ok: true, rows, counts, posLinkCount: linksRes.rows.length };
  } catch (err) {
    console.error(
      "[recipes-list] failed:",
      err instanceof Error ? (err.stack ?? err.message) : err
    );
    return {
      ok: false,
      error: err instanceof Error ? err.message : "No pude leer tus recetas.",
    };
  }
}

/**
 * How many recipes the company has and how many are approved: only for a
 * company with no POS products (Menú › Resumen counts them as its dishes).
 * Null when there are none or the read fails, so Resumen is then unchanged.
 */
export async function loadRecipeProgress(
  supabase: SupabaseClient,
  companyId: string
): Promise<{ total: number; approved: number } | null> {
  const res = await loadCompanyRecipes(supabase, { companyId });
  if (!res.ok || res.counts.total === 0) return null;
  return { total: res.counts.total, approved: res.counts.aprobada };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RecipesScreenData {
  rows: RecipeListRow[];
  counts: RecipeListCounts;
  /** POS links of the company: 0 hides the POS column and «Sin vincular». */
  posLinkCount: number;
  /** prices.view: without it the rows carry no cost, price or margin. */
  canSeeMoney: boolean;
  /** recipes.approve: «Aprobar receta»; otherwise «Enviar a aprobación». */
  canApprove: boolean;
  /** recipes.edit: the panel's editor is editable. */
  canEdit: boolean;
}

/**
 * Menú › Platos for a company with no POS product: the list with the role's
 * view of it, in one call. Null when the read fails (the screen then shows its
 * error state with «Reintentar»).
 */
export async function loadRecipesScreenData(
  supabase: SupabaseClient,
  input: { companyId: string; userId: string; locationId?: string | null }
): Promise<RecipesScreenData | null> {
  // The id goes into a PostgREST filter string: only a UUID gets in.
  const locationId =
    input.locationId && UUID.test(input.locationId) ? input.locationId : null;
  try {
    const [loaded, actor] = await Promise.all([
      loadCompanyRecipes(supabase, { companyId: input.companyId, locationId }),
      resolveActor(supabase, input.userId, { companyId: input.companyId }),
    ]);
    if (!loaded.ok) return null;
    const canSeeMoney = can(actor, "prices.view");
    return {
      rows: canSeeMoney ? loaded.rows : loaded.rows.map(withoutMoney),
      counts: loaded.counts,
      posLinkCount: loaded.posLinkCount,
      canSeeMoney,
      canApprove: can(actor, "recipes.approve"),
      canEdit: can(actor, "recipes.edit"),
    };
  } catch (err) {
    console.error("[loadRecipesScreenData]", err);
    return null;
  }
}
