// POST /api/restaurant/recipes/plato/confirm
// Body: { odoo_product_id, odoo_name?, recipe_version_id?, location_id?,
//         confirmed_how?, yield_confirmed? }
//   or: { menu_item_id, recipe_version_id, ... } (no odoo_product_id): a recipe
//       by its own id, no POS product needed; its POS link (if any) is not
//       touched (`link: "sin_cambio"`).
//
// "Aprobar y siguiente" / "Enviar a aprobación y siguiente": confirms the POS
// link, then approves (owner / admin; Milton staff with the client's
// confirmation) or submits (manager) the recipe version. Two separate
// states, each with its own record. Company and user come from auth.

import { NextRequest, NextResponse } from "next/server";
import { authAndCompany } from "@/lib/restaurant/api-auth";
import { loadRecipeActor } from "@/lib/restaurant/recipe-costing/actor-server";
import {
  confirmPlato,
  confirmRecipeByMenuItem,
} from "@/lib/restaurant/recipe-costing/plato-server";
import { apiDictionary, apiLanguage } from "@/lib/restaurant/api-lang";

const apiMsg = async () => (await apiDictionary()).menu.workspace.api;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await authAndCompany();
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: (await apiMsg()).bodyNotJson },
      { status: 400 }
    );
  }
  const menuItemId =
    body.odoo_product_id === undefined &&
    typeof body.menu_item_id === "string" &&
    body.menu_item_id.trim()
      ? body.menu_item_id.trim()
      : null;
  const odooProductId = Number(body.odoo_product_id);
  if (menuItemId && !UUID.test(menuItemId)) {
    return NextResponse.json(
      { error: (await apiMsg()).platoMissingProduct },
      { status: 400 }
    );
  }
  if (!menuItemId && (!Number.isInteger(odooProductId) || odooProductId <= 0)) {
    return NextResponse.json(
      { error: (await apiMsg()).platoMissingProduct },
      { status: 400 }
    );
  }
  const actor = await loadRecipeActor(
    auth.supabase,
    auth.companyId,
    auth.userId
  );
  try {
    if (menuItemId) {
      const result = await confirmRecipeByMenuItem({
        supabase: auth.supabase,
        companyId: auth.companyId,
        actor,
        menuItemId,
        recipeVersionId:
          typeof body.recipe_version_id === "string" &&
          body.recipe_version_id.trim()
            ? body.recipe_version_id.trim()
            : null,
        locationId:
          typeof body.location_id === "string" ? body.location_id : null,
        confirmedHow:
          typeof body.confirmed_how === "string" ? body.confirmed_how : null,
        yieldConfirmed: body.yield_confirmed === true,
        lang: await apiLanguage(),
      });
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error, link_confirmed: false },
          { status: result.status }
        );
      }
      return NextResponse.json(result);
    }
    const result = await confirmPlato({
      supabase: auth.supabase,
      companyId: auth.companyId,
      actor,
      odooProductId,
      odooName: typeof body.odoo_name === "string" ? body.odoo_name : undefined,
      recipeVersionId:
        typeof body.recipe_version_id === "string" &&
        body.recipe_version_id.trim()
          ? body.recipe_version_id.trim()
          : null,
      locationId:
        typeof body.location_id === "string" ? body.location_id : null,
      confirmedHow:
        typeof body.confirmed_how === "string" ? body.confirmed_how : null,
      yieldConfirmed: body.yield_confirmed === true,
      lang: await apiLanguage(),
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, link_confirmed: result.link_confirmed ?? false },
        { status: result.status }
      );
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[recipes/plato/confirm]", err);
    return NextResponse.json(
      { error: (await apiMsg()).platoSaveFailed },
      { status: 500 }
    );
  }
}
