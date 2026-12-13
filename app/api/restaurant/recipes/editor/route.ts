// GET  /api/restaurant/recipes/editor?odoo_product_id=&location_id=  (a dish)
// GET  /api/restaurant/recipes/editor?menu_item_id=&location_id=    (a recipe by its own id, POS link optional)
// GET  /api/restaurant/recipes/editor?component_id=                  (a preparation)
// POST /api/restaurant/recipes/editor   { odoo_product_id, location_id?, action, ... }
//
// The Validar line editor. Reads and edits go through the recipe version's
// inputs by id; the cached evidence is rebuilt after each edit. Company and
// user come from auth, never from the request. Editing needs the same role
// that may prepare a recipe (owner, admin, manager, Milton staff).

import { attachEffectiveCosts } from "@/lib/restaurant/effective-cost-server";
import { NextRequest, NextResponse } from "next/server";
import { authAndCompany } from "@/lib/restaurant/api-auth";
import { apiLanguage } from "@/lib/restaurant/api-lang";
import { getDictionary } from "@/lib/i18n";
import { can, resolveActor } from "@/lib/auth/permissions";
import { createSupabaseEditorStore } from "@/lib/restaurant/recipe-costing/editor-store";
import {
  applyEdit,
  loadEditor,
} from "@/lib/restaurant/recipe-costing/editor-service";
import { restrictEditorState } from "@/lib/restaurant/recipe-costing/editor-redact";
import { parseEditorAction } from "@/lib/restaurant/recipe-costing/editor-actions";
import { loadPriceEstimates } from "@/lib/restaurant/menu-reading/estimate-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function productId(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Which dish: a POS product OR a recipe id, exactly one. `ok: false` is the
 * same 400 as «neither» (both given, or an id that is not a UUID).
 */
function dishTarget(
  rawProduct: unknown,
  rawMenuItem: unknown
): { ok: true; odooProductId: number; menuItemId?: string } | { ok: false } {
  const product = productId(rawProduct);
  const menuItem = str(rawMenuItem);
  if (menuItem) {
    if (product !== null || !UUID.test(menuItem)) return { ok: false };
    return { ok: true, odooProductId: 0, menuItemId: menuItem };
  }
  return product === null
    ? { ok: false }
    : { ok: true, odooProductId: product };
}

function str(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export async function GET(req: NextRequest) {
  const auth = await authAndCompany();
  if (!auth.ok) return auth.response;
  const lang = await apiLanguage();
  const msg = getDictionary(lang).menu.editor.api;
  const componentId = str(req.nextUrl.searchParams.get("component_id"));
  const target = componentId
    ? ({ ok: true, odooProductId: 0 } as const)
    : dishTarget(
        req.nextUrl.searchParams.get("odoo_product_id"),
        req.nextUrl.searchParams.get("menu_item_id")
      );
  if (!target.ok) {
    return NextResponse.json({ error: msg.productRequired }, { status: 400 });
  }
  const started = Date.now();
  try {
    const result = await loadEditor({
      store: createSupabaseEditorStore(auth.supabase, lang),
      lang,
      companyId: auth.companyId,
      odooProductId: target.odooProductId,
      menuItemId: "menuItemId" in target ? target.menuItemId : undefined,
      componentId: componentId ?? undefined,
      locationId: str(req.nextUrl.searchParams.get("location_id")),
      userId: auth.userId,
      omitOptions: req.nextUrl.searchParams.get("omit_options") === "1",
      // «Precio estimado» hint on lines with no real price (never a price).
      priceEstimates: async () => {
        const read = await loadPriceEstimates(auth.supabase, auth.companyId);
        return read.ok ? read.rows : [];
      },
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, conversion: result.conversion },
        { status: result.status ?? 400 }
      );
    }
    // Raw vs effective cost per line (display only). The merma values are
    // money: kitchen roles (cooks) never get them, not even in the payload.
    const actor = await resolveActor(auth.supabase, auth.userId, {
      companyId: auth.companyId,
    });
    const canViewPrices = can(actor, "prices.view");
    if (canViewPrices) {
      await attachEffectiveCosts(
        auth.supabase,
        auth.companyId,
        str(req.nextUrl.searchParams.get("location_id")),
        result.state
      );
    }
    // Quantities stay for everyone; money only for roles with prices.view, and
    // only recipes.edit roles may edit.
    const state = restrictEditorState(
      result.state,
      { canEdit: can(actor, "recipes.edit"), canViewPrices },
      msg.roleCannotEdit
    );
    const ms = Date.now() - started;
    // One line per read, to measure it in the logs (no client data).
    console.info(`[recipes/editor] load ${ms}ms`);
    return NextResponse.json(state, {
      headers: { "Server-Timing": `load;dur=${ms}` },
    });
  } catch (err) {
    console.error("[recipes/editor GET]", err);
    return NextResponse.json({ error: msg.loadFailed }, { status: 500 });
  }
}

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
  const componentId = str(body.component_id);
  const target = componentId
    ? ({ ok: true, odooProductId: 0 } as const)
    : dishTarget(body.odoo_product_id, body.menu_item_id);
  const action = parseEditorAction(body);
  if (!target.ok || !action) {
    return NextResponse.json({ error: msg.missingData }, { status: 400 });
  }

  // R1-12: the role check runs while the dish and catalog are read;
  // applyEdit waits for it before its first write.
  const guard = resolveActor(auth.supabase, auth.userId, {
    companyId: auth.companyId,
  }).then((actor) =>
    can(actor, "recipes.edit")
      ? null
      : {
          ok: false as const,
          error: msg.roleCannotEdit,
          status: 403,
        }
  );
  // A failed role read must answer like the other errors, not leave an
  // unhandled rejection behind.
  guard.catch(() => undefined);

  // Who confirmed «1 unidad» is shown in the yield history (decoration only).
  let actorName: string | null = null;
  if (
    action.action === "confirm_yield" ||
    action.action === "unconfirm_yield"
  ) {
    try {
      const { data } = await auth.supabase.auth.getUser();
      const meta = data.user?.user_metadata ?? {};
      const pick = (v: unknown) =>
        typeof v === "string" && v.trim() ? v.trim() : null;
      actorName =
        pick(meta.full_name) ?? pick(meta.name) ?? pick(data.user?.email);
    } catch {
      actorName = null;
    }
  }

  const started = Date.now();
  try {
    const result = await applyEdit(
      {
        store: createSupabaseEditorStore(auth.supabase, lang),
        lang,
        companyId: auth.companyId,
        odooProductId: target.odooProductId,
        menuItemId: "menuItemId" in target ? target.menuItemId : undefined,
        componentId: componentId ?? undefined,
        locationId: str(body.location_id),
        userId: auth.userId,
        actorName,
        omitOptions: body.omit_options === true,
        guard,
      },
      action
    );
    const ms = Date.now() - started;
    // One line per save, to measure it in the logs (no client data).
    console.info(`[recipes/editor] ${action.action} ${ms}ms`);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status ?? 400 }
      );
    }
    return NextResponse.json(result.state, {
      headers: { "Server-Timing": `edit;dur=${ms}` },
    });
  } catch (err) {
    console.error("[recipes/editor POST]", err);
    return NextResponse.json({ error: msg.saveFailed }, { status: 500 });
  }
}
