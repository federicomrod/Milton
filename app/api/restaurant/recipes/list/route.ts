// GET /api/restaurant/recipes/list
//     ?location_id=&estado=&sin_precio=1&sin_vincular=1&q=
//
// Every recipe of the company, with or without a POS product, as one flat
// list (A1). Company and user come from auth, never from the request. Money
// (cost, price, margin) is null for roles without prices.view. This JSON is
// the contract the recipes screen reads: keep the field names.

import { NextRequest, NextResponse } from "next/server";
import { authAndCompany } from "@/lib/restaurant/api-auth";
import { can, resolveActor } from "@/lib/auth/permissions";
import { loadCompanyRecipes } from "@/lib/restaurant/recipe-costing/recipes-list-server";
import {
  filterRecipes,
  withoutMoney,
  type RecipeEstado,
} from "@/lib/restaurant/recipe-costing/recipes-list";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ESTADOS: readonly RecipeEstado[] = [
  "borrador",
  "en_revision",
  "aprobada",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (raw: string | null): string | null =>
  raw && raw.trim() ? raw.trim() : null;

export async function GET(req: NextRequest) {
  const auth = await authAndCompany();
  if (!auth.ok) return auth.response;
  const params = req.nextUrl.searchParams;
  const estadoParam = str(params.get("estado"));
  const estado = ESTADOS.find((e) => e === estadoParam) ?? null;
  if (estadoParam && !estado) {
    return NextResponse.json({ error: "estado" }, { status: 400 });
  }
  // The id goes into a PostgREST filter string: only a UUID gets in.
  const locationId = str(params.get("location_id"));
  if (locationId && !UUID.test(locationId)) {
    return NextResponse.json({ error: "location_id" }, { status: 400 });
  }
  try {
    const [loaded, actor] = await Promise.all([
      loadCompanyRecipes(auth.supabase, {
        companyId: auth.companyId,
        locationId,
      }),
      resolveActor(auth.supabase, auth.userId, { companyId: auth.companyId }),
    ]);
    if (!loaded.ok) {
      return NextResponse.json({ error: loaded.error }, { status: 500 });
    }
    const showMoney = can(actor, "prices.view");
    // Filter on the real values, then hide money: the counts and the filters
    // stay the same for every role.
    const filtered = filterRecipes(loaded.rows, {
      estado,
      sinPrecio: params.get("sin_precio") === "1",
      sinVincular: params.get("sin_vincular") === "1",
      q: str(params.get("q")),
    });
    return NextResponse.json({
      rows: showMoney ? filtered : filtered.map(withoutMoney),
      counts: loaded.counts,
      pos_link_count: loaded.posLinkCount,
    });
  } catch (err) {
    console.error("[recipes/list GET]", err);
    return NextResponse.json({ error: "list" }, { status: 500 });
  }
}
