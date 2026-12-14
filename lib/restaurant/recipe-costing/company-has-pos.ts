// Does the company have a POS at all? Answered from what the company HAS
// (any POS product link, or any sale ever), never from the sales inside the
// date range on screen: a company with a POS and a quiet month still has a POS.
//
// Returns true / false, or null when a read fails. The caller must treat null
// as "unknown" and keep the POS list: showing the recipes list to a company
// that has a POS would hide its dishes.

import type { SupabaseClient } from "@supabase/supabase-js";

async function hasAnyRow(
  supabase: SupabaseClient,
  table: "pos_product_links" | "pos_sales_items",
  companyId: string
): Promise<boolean | null> {
  try {
    const { data, error } = await supabase
      .from(table)
      .select("id")
      .eq("company_id", companyId)
      .limit(1);
    if (error) return null;
    return (data?.length ?? 0) > 0;
  } catch {
    return null;
  }
}

export async function companyHasPos(
  supabase: SupabaseClient,
  companyId: string
): Promise<boolean | null> {
  const links = await hasAnyRow(supabase, "pos_product_links", companyId);
  if (links === true) return true;
  const sales = await hasAnyRow(supabase, "pos_sales_items", companyId);
  if (sales === true) return true;
  // Both answered "none" is the only way to say the company has no POS.
  if (links === false && sales === false) return false;
  return null;
}
