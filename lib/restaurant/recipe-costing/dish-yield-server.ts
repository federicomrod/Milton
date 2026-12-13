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
    const all = (links.data ?? []) as Array<{ id: string; evidence: unknown }>;
    if (all.length === 0) {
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
    // Every POS product of this recipe shares its yield: write it to all of
    // them (never a random one, which would leave the others on the old value).
    for (const row of all) {
      const written = await writeYield(
        input.supabase,
        input.companyId,
        row.id,
        row.evidence,
        input.yieldValue
      );
      if (written) throw new Error(written);
    }
    return { ok: true };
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
  const failed = await writeYield(
    input.supabase,
    input.companyId,
    link.id,
    link.evidence,
    input.yieldValue
  );
  if (failed) throw new Error(failed);
  return { ok: true };
}

/** Sets evidence.yield on one POS link; returns an error message or null. */
async function writeYield(
  supabase: SupabaseClient,
  companyId: string,
  linkId: string,
  rawEvidence: unknown,
  yieldValue: number
): Promise<string | null> {
  const current =
    rawEvidence &&
    typeof rawEvidence === "object" &&
    !Array.isArray(rawEvidence)
      ? (rawEvidence as Record<string, unknown>)
      : {};
  const prev =
    current.yield && typeof current.yield === "object"
      ? (current.yield as Record<string, unknown>)
      : {};
  const evidence = {
    ...current,
    yield: { ...prev, value: yieldValue, source: "confirmed" },
  };
  const { error } = await supabase
    .from("pos_product_links")
    .update({ evidence, updated_at: new Date().toISOString() })
    .eq("company_id", companyId)
    .eq("id", linkId);
  return error ? error.message : null;
}
