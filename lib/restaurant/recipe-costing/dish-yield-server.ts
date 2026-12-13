// Confirm how many portions a dish's recipe yields. Only the yield in the
// dish's cached evidence changes (what the checklist reads); recipe lines
// are edited through the ingredient editor, never here.

import type { SupabaseClient } from "@supabase/supabase-js";
import { actorCanSubmitForApproval, type RecipeActor } from "./approval";
import { loadPosProductLink } from "./link-actions-server";
import { getDictionary } from "@/lib/i18n";
import type { PreferredLanguage } from "@/lib/restaurant/language";

export async function confirmDishYield(input: {
  supabase: SupabaseClient;
  companyId: string;
  actor: RecipeActor;
  odooProductId?: number;
  /**
   * A recipe by its own id. With a POS link the yield evidence path below is
   * used as today; without one the yield is the recipe's own
   * (recipes.serving_quantity), which already exists: no migration.
   */
  menuItemId?: string;
  locationId?: string | null;
  yieldValue: number;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const api = getDictionary(input.lang ?? "es").menu.editor;
  if (!actorCanSubmitForApproval(input.actor)) {
    return { ok: false, error: api.api.roleCannotEdit, status: 403 };
  }
  if (!(input.yieldValue > 0) || !Number.isFinite(input.yieldValue)) {
    return {
      ok: false,
      error: api.api.yieldPositive,
      status: 400,
    };
  }
  let link: Awaited<ReturnType<typeof loadPosProductLink>> = null;
  if (input.menuItemId) {
    const item = await input.supabase
      .from("menu_items")
      .select("id")
      .eq("company_id", input.companyId)
      .eq("id", input.menuItemId)
      .maybeSingle();
    if (item.error) throw new Error(item.error.message);
    if (!item.data) {
      return { ok: false, error: api.service.recipeNotFound, status: 404 };
    }
    const links = await input.supabase
      .from("pos_product_links")
      .select("id, evidence")
      .eq("company_id", input.companyId)
      .eq("menu_item_id", input.menuItemId);
    if (links.error) throw new Error(links.error.message);
    const first = (links.data ?? [])[0] as
      | { id: string; evidence: unknown }
      | undefined;
    if (!first) {
      // No POS link, so no cached evidence: the recipe's own portions.
      const recipe = await input.supabase
        .from("recipes")
        .select("id, serving_unit")
        .eq("company_id", input.companyId)
        .eq("menu_item_id", input.menuItemId)
        .maybeSingle();
      if (recipe.error) throw new Error(recipe.error.message);
      if (!recipe.data) {
        return { ok: false, error: api.service.recipeNotFound, status: 404 };
      }
      const { error } = await input.supabase
        .from("recipes")
        .update({
          serving_quantity: input.yieldValue,
          serving_unit: recipe.data.serving_unit ?? "portion",
        })
        .eq("company_id", input.companyId)
        .eq("id", recipe.data.id);
      if (error) throw new Error(error.message);
      return { ok: true };
    }
    link = {
      id: first.id,
      evidence:
        first.evidence &&
        typeof first.evidence === "object" &&
        !Array.isArray(first.evidence)
          ? (first.evidence as Record<string, unknown>)
          : {},
    } as NonNullable<typeof link>;
  } else {
    link = await loadPosProductLink(
      input.supabase,
      input.companyId,
      input.odooProductId as number,
      input.locationId
    );
  }
  if (!link?.id) {
    return {
      ok: false,
      error: api.service.noLink,
      status: 404,
    };
  }
  const prev =
    link.evidence.yield && typeof link.evidence.yield === "object"
      ? (link.evidence.yield as Record<string, unknown>)
      : {};
  const evidence = {
    ...link.evidence,
    yield: { ...prev, value: input.yieldValue, source: "confirmed" },
  };
  const { error } = await input.supabase
    .from("pos_product_links")
    .update({ evidence, updated_at: new Date().toISOString() })
    .eq("company_id", input.companyId)
    .eq("id", link.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}
