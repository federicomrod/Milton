// POST /api/restaurant/recipes/dish-yield
// Body: { odoo_product_id | menu_item_id, yield_value, location_id? }
// (exactly one of the two ids; a recipe with no POS link keeps its yield in
// recipes.serving_quantity)
//
// Confirms how many portions a dish's recipe yields. Owner, admin, manager
// or Milton staff. Company and user come from auth.

import { NextRequest, NextResponse } from "next/server";
import { authAndCompany } from "@/lib/restaurant/api-auth";
import { apiLanguage } from "@/lib/restaurant/api-lang";
import { getDictionary } from "@/lib/i18n";
import { loadRecipeActor } from "@/lib/restaurant/recipe-costing/actor-server";
import { confirmDishYield } from "@/lib/restaurant/recipe-costing/dish-yield-server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await authAndCompany();
  if (!auth.ok) return auth.response;
  const lang = await apiLanguage();
  const msg = getDictionary(lang).menu.editor.api;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: msg.bodyNotJson }, { status: 400 });
  }
  const menuItemId =
    typeof body.menu_item_id === "string" && body.menu_item_id.trim()
      ? body.menu_item_id.trim()
      : null;
  const odooProductId = Number(body.odoo_product_id);
  const yieldValue = Number(body.yield_value);
  const hasProduct = Number.isInteger(odooProductId) && odooProductId > 0;
  const validTarget = menuItemId
    ? !hasProduct && body.odoo_product_id === undefined && UUID.test(menuItemId)
    : hasProduct;
  if (!validTarget) {
    return NextResponse.json(
      { error: msg.odooProductRequired },
      { status: 400 }
    );
  }
  const actor = await loadRecipeActor(
    auth.supabase,
    auth.companyId,
    auth.userId
  );
  try {
    const result = await confirmDishYield({
      supabase: auth.supabase,
      companyId: auth.companyId,
      actor,
      odooProductId: menuItemId ? undefined : odooProductId,
      menuItemId: menuItemId ?? undefined,
      locationId:
        typeof body.location_id === "string" ? body.location_id : null,
      yieldValue,
      lang,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[recipes/dish-yield]", err);
    return NextResponse.json({ error: msg.yieldSaveFailed }, { status: 500 });
  }
}
