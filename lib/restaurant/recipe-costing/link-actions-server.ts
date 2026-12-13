import { getDictionary } from "@/lib/i18n";
import {
  RESTAURANT_COCKPIT_DEFAULT_LANGUAGE,
  type PreferredLanguage,
} from "@/lib/restaurant/language";
import { CAPABILITY_MESSAGES } from "@/lib/auth/capabilities";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  TREATMENT_EVIDENCE_KEY,
  classificationFromStored,
  isPosProductLinkState,
  matchPosProductLink,
  unlinkedPosProduct,
  type PosProductClassification,
  type PosProductLinkRecord,
} from "@/lib/restaurant/pos-product-links";
import { PICKABLE_TREATMENTS } from "@/lib/restaurant/pos-treatments";
import { resolveCompanyCurrency } from "@/lib/restaurant/currency";
import { fetchAllRows } from "@/lib/restaurant/paginated-read";
import { normalizeMatchName } from "@/lib/restaurant/cost-workbook/names";
import {
  changeLinkResult,
  confirmLinkResult,
  undoConfirmedLinkResult,
} from "./link-actions";
import type { RecipeActor } from "./approval";
import {
  actorCanApprove,
  actorCanConfirmLink,
  actorCanLinkProducts,
  actorNeedsClientConfirmation,
  actorCanSubmitForApproval,
} from "./approval";
import { isConfirmedHow } from "./copy";

function asLink(row: Record<string, unknown>): PosProductLinkRecord | null {
  const odooProductId = row.odoo_product_id;
  if (typeof odooProductId !== "number" || !Number.isInteger(odooProductId)) {
    return null;
  }
  if (typeof row.company_id !== "string" || typeof row.odoo_name !== "string") {
    return null;
  }
  return {
    id: typeof row.id === "string" ? row.id : undefined,
    company_id: row.company_id,
    location_id: typeof row.location_id === "string" ? row.location_id : null,
    odoo_product_id: odooProductId,
    odoo_name: row.odoo_name,
    classification: classificationFromStored(row.classification),
    menu_item_id:
      typeof row.menu_item_id === "string" ? row.menu_item_id : null,
    link_state: isPosProductLinkState(row.link_state)
      ? row.link_state
      : "sin_vincular",
    confirmed_by:
      typeof row.confirmed_by === "string" ? row.confirmed_by : null,
    confirmed_at:
      typeof row.confirmed_at === "string" ? row.confirmed_at : null,
    confirmed_how:
      typeof row.confirmed_how === "string" ? row.confirmed_how : null,
    evidence:
      row.evidence &&
      typeof row.evidence === "object" &&
      !Array.isArray(row.evidence)
        ? (row.evidence as Record<string, unknown>)
        : {},
  };
}

export async function loadPosProductLink(
  supabase: SupabaseClient,
  companyId: string,
  odooProductId: number,
  locationId?: string | null
): Promise<PosProductLinkRecord | null> {
  const { data, error } = await supabase
    .from("pos_product_links")
    .select(
      "id, company_id, location_id, odoo_product_id, odoo_name, classification, menu_item_id, link_state, confirmed_by, confirmed_at, confirmed_how, evidence"
    )
    .eq("company_id", companyId)
    .eq("odoo_product_id", odooProductId);
  if (error) throw new Error(error.message);
  const links = ((data ?? []) as Record<string, unknown>[])
    .map(asLink)
    .filter((row): row is PosProductLinkRecord => row !== null);
  return matchPosProductLink(
    links,
    companyId,
    odooProductId,
    locationId ?? null
  );
}

async function persistLink(
  supabase: SupabaseClient,
  companyId: string,
  link: PosProductLinkRecord
): Promise<PosProductLinkRecord> {
  const payload = {
    company_id: companyId,
    location_id: link.location_id,
    odoo_product_id: link.odoo_product_id,
    odoo_name: link.odoo_name,
    classification: link.classification,
    menu_item_id: link.menu_item_id,
    link_state: link.link_state,
    confirmed_by: link.confirmed_by,
    confirmed_at: link.confirmed_at,
    confirmed_how: link.confirmed_how,
    evidence: link.evidence,
    updated_at: new Date().toISOString(),
  };
  if (link.id) {
    const { error } = await supabase
      .from("pos_product_links")
      .update(payload)
      .eq("company_id", companyId)
      .eq("id", link.id);
    if (error) throw new Error(error.message);
    return link;
  }
  const { data, error } = await supabase
    .from("pos_product_links")
    .insert(payload)
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(error?.message ?? "No pude guardar el vínculo.");
  }
  return { ...link, id: String(data.id) };
}

function confirmationFromActor(
  actor: RecipeActor,
  how: string | null | undefined
): { confirmed_by: string; confirmed_at: string; confirmed_how: string } {
  return {
    confirmed_by: actor.user_id,
    confirmed_at: new Date().toISOString(),
    confirmed_how: (how?.trim() ||
      (actorNeedsSelfHow(actor) ? "" : "en_pantalla")) as string,
  };
}

function actorNeedsSelfHow(actor: RecipeActor): boolean {
  return actorNeedsClientConfirmation(actor);
}

export async function confirmPosLinkForCompany(input: {
  supabase: SupabaseClient;
  companyId: string;
  actor: RecipeActor;
  odooProductId: number;
  odooName?: string;
  locationId?: string | null;
  confirmedHow?: string | null;
  menuItemId?: string | null;
  /** The link the caller already read (R1-12); undefined = read it here. */
  existingLink?: PosProductLinkRecord | null;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<
  { ok: true; link: PosProductLinkRecord } | { ok: false; error: string }
> {
  const lang = input.lang ?? RESTAURANT_COCKPIT_DEFAULT_LANGUAGE;
  const s = getDictionary(lang).menu.workspace.server;
  const how = input.confirmedHow?.trim() ?? "";
  if (how && !isConfirmedHow(how)) {
    return { ok: false, error: s.howClientConfirmed };
  }
  if (!actorCanLinkProducts(input.actor)) {
    return { ok: false, error: CAPABILITY_MESSAGES["links.confirm"] };
  }
  const confirmation = confirmationFromActor(input.actor, how || "en_pantalla");
  const allowed = actorCanConfirmLink(input.actor, confirmation, lang);
  if (!allowed.ok) return allowed;

  const existing =
    (input.existingLink !== undefined
      ? input.existingLink
      : await loadPosProductLink(
          input.supabase,
          input.companyId,
          input.odooProductId,
          input.locationId
        )) ??
    unlinkedPosProduct({
      company_id: input.companyId,
      odoo_product_id: input.odooProductId,
      odoo_name: input.odooName ?? `Odoo #${input.odooProductId}`,
      location_id: input.locationId ?? null,
    });
  const base = input.menuItemId
    ? { ...existing, menu_item_id: input.menuItemId }
    : existing;
  if (!base.menu_item_id) {
    return {
      ok: false,
      error: s.chooseRecipeFirst,
    };
  }
  const next = confirmLinkResult(base, confirmation, lang);
  if (!next.ok) return next;
  const saved = await persistLink(input.supabase, input.companyId, next.link);
  return { ok: true, link: saved };
}

export async function changePosLinkForCompany(input: {
  supabase: SupabaseClient;
  companyId: string;
  odooProductId: number;
  odooName?: string;
  locationId?: string | null;
  menuItemId: string;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<
  { ok: true; link: PosProductLinkRecord } | { ok: false; error: string }
> {
  const lang = input.lang ?? RESTAURANT_COCKPIT_DEFAULT_LANGUAGE;
  const { data: menu, error } = await input.supabase
    .from("menu_items")
    .select("id, name")
    .eq("company_id", input.companyId)
    .eq("id", input.menuItemId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!menu) {
    return {
      ok: false,
      error: getDictionary(lang).menu.workspace.server.notYourRecipe,
    };
  }
  const existing =
    (await loadPosProductLink(
      input.supabase,
      input.companyId,
      input.odooProductId,
      input.locationId
    )) ??
    unlinkedPosProduct({
      company_id: input.companyId,
      odoo_product_id: input.odooProductId,
      odoo_name:
        input.odooName ?? String(menu.name ?? `Odoo #${input.odooProductId}`),
      location_id: input.locationId ?? null,
    });
  const next = changeLinkResult(existing, {
    menu_item_id: input.menuItemId,
    evidence: { source: "manual_pick", block_name: menu.name },
  });
  if (!next.ok) return next;
  const saved = await persistLink(input.supabase, input.companyId, next.link);
  return { ok: true, link: saved };
}

/**
 * A recipe that came from the recipe import and that nothing else claims yet:
 * the one «Crear receta y vincular» should link instead of creating a second
 * recipe for the same dish (A1). Reused only when ALL of these hold; otherwise
 * the caller creates a recipe exactly as before:
 *   - the same name (normalizeMatchName) and an active menu item;
 *   - it came from the import (source_type = 'import');
 *   - its location is compatible (none, or the product's);
 *   - NO POS link points at it;
 *   - its newest version is still «in review», from the import, and no version
 *     of it was ever approved (nothing a person confirmed gets taken over).
 */
export async function findReusableImportedRecipe(
  supabase: SupabaseClient,
  input: { companyId: string; name: string; locationId?: string | null }
): Promise<string | null> {
  const wanted = normalizeMatchName(input.name);
  if (!wanted) return null;
  const read = await fetchAllRows<Record<string, unknown>>(() =>
    supabase
      .from("menu_items")
      .select("id, name, status, source_type, location_id")
      .eq("company_id", input.companyId)
      .eq("source_type", "import")
  );
  if (read.error) throw new Error(read.error.message ?? "menu_items");
  const items = read.rows;
  const candidates = items.filter(
    (row) =>
      row.status !== "inactive" &&
      normalizeMatchName(String(row.name ?? "")) === wanted &&
      (row.location_id == null ||
        row.location_id === (input.locationId ?? null))
  );
  for (const item of candidates.sort((a, b) =>
    String(a.id).localeCompare(String(b.id))
  )) {
    const id = String(item.id);
    const [links, versions] = await Promise.all([
      supabase
        .from("pos_product_links")
        .select("id")
        .eq("company_id", input.companyId)
        .eq("menu_item_id", id)
        .limit(1),
      supabase
        .from("recipe_versions")
        .select("id, status, source_type, approved_at, version_number")
        .eq("company_id", input.companyId)
        .eq("menu_item_id", id),
    ]);
    if (links.error) throw new Error(links.error.message);
    if (versions.error) throw new Error(versions.error.message);
    if ((links.data ?? []).length > 0) continue;
    const rows = (versions.data ?? []) as Record<string, unknown>[];
    if (rows.length === 0) continue;
    if (rows.some((row) => row.status === "approved" || row.approved_at)) {
      continue;
    }
    const newest = rows
      .slice()
      .sort(
        (a, b) => Number(b.version_number ?? 0) - Number(a.version_number ?? 0)
      )[0];
    if (newest.status === "in_review" && newest.source_type === "import") {
      return id;
    }
  }
  return null;
}

export async function createRecipeAndLink(input: {
  supabase: SupabaseClient;
  companyId: string;
  actor: RecipeActor;
  odooProductId: number;
  odooName: string;
  locationId?: string | null;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<
  | { ok: true; menu_item_id: string; link: PosProductLinkRecord }
  | { ok: false; error: string }
> {
  const lang = input.lang ?? RESTAURANT_COCKPIT_DEFAULT_LANGUAGE;
  const s = getDictionary(lang).menu.workspace.server;
  const name = input.odooName.trim();
  if (!name) return { ok: false, error: s.productNameMissing };
  // A recipe imported from the Excel for this same dish is linked, not copied.
  const reusable = await findReusableImportedRecipe(input.supabase, {
    companyId: input.companyId,
    name,
    locationId: input.locationId,
  });
  if (reusable) {
    const existing =
      (await loadPosProductLink(
        input.supabase,
        input.companyId,
        input.odooProductId,
        input.locationId
      )) ??
      unlinkedPosProduct({
        company_id: input.companyId,
        odoo_product_id: input.odooProductId,
        odoo_name: name,
        location_id: input.locationId ?? null,
      });
    const next = changeLinkResult(existing, {
      menu_item_id: reusable,
      evidence: { source: "create_recipe", block_name: name },
    });
    if (!next.ok) return next;
    const saved = await persistLink(input.supabase, input.companyId, next.link);
    return { ok: true, menu_item_id: reusable, link: saved };
  }
  const currency =
    (await resolveCompanyCurrency(input.supabase, input.companyId)) || "USD";
  const created = await input.supabase
    .from("menu_items")
    .insert({
      company_id: input.companyId,
      name,
      selling_price: 0,
      currency,
    })
    .select("id")
    .single();
  if (created.error || !created.data) {
    return {
      ok: false,
      error: created.error?.message ?? s.createRecipeFailed,
    };
  }
  const menuItemId = String(created.data.id);
  const recipe = await input.supabase
    .from("recipes")
    .insert({
      company_id: input.companyId,
      menu_item_id: menuItemId,
      name,
      status: "draft",
      serving_quantity: 1,
      serving_unit: "portion",
      source_type: "manual",
    })
    .select("id")
    .single();
  if (recipe.error || !recipe.data) {
    return {
      ok: false,
      error: recipe.error?.message ?? s.createdDishNoRecipe,
    };
  }
  await input.supabase.from("recipe_versions").insert({
    company_id: input.companyId,
    recipe_id: recipe.data.id,
    menu_item_id: menuItemId,
    version_number: 1,
    status: "in_review",
    effective_date: null,
    source_type: "manual",
    notes: "Borrador",
  });
  const existing =
    (await loadPosProductLink(
      input.supabase,
      input.companyId,
      input.odooProductId,
      input.locationId
    )) ??
    unlinkedPosProduct({
      company_id: input.companyId,
      odoo_product_id: input.odooProductId,
      odoo_name: name,
      location_id: input.locationId ?? null,
    });
  const next = changeLinkResult(existing, {
    menu_item_id: menuItemId,
    evidence: { source: "create_recipe", block_name: name },
  });
  if (!next.ok) return next;
  const saved = await persistLink(input.supabase, input.companyId, next.link);
  return { ok: true, menu_item_id: menuItemId, link: saved };
}

export async function undoConfirmedPosLink(input: {
  supabase: SupabaseClient;
  companyId: string;
  odooProductId: number;
  locationId?: string | null;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<
  { ok: true; link: PosProductLinkRecord } | { ok: false; error: string }
> {
  const existing = await loadPosProductLink(
    input.supabase,
    input.companyId,
    input.odooProductId,
    input.locationId
  );
  if (!existing) {
    return {
      ok: false,
      error: getDictionary(input.lang ?? RESTAURANT_COCKPIT_DEFAULT_LANGUAGE)
        .menu.workspace.server.noConfirmedLink,
    };
  }
  const next = undoConfirmedLinkResult(existing, input.lang);
  if (!next.ok) return next;
  const saved = await persistLink(input.supabase, input.companyId, next.link);
  return { ok: true, link: saved };
}

export const TREATMENT_MIGRATION_ERROR =
  "Falta aplicar la migración 040 en la base de datos para guardar cómo se costea cada producto.";
export const TREATMENT_ROLE_ERROR =
  "Solo el dueño, un admin, un gerente o el equipo de Milton puede clasificar productos.";
export const EXCLUDE_ROLE_ERROR =
  "Solo el dueño o un admin (o el equipo de Milton con la confirmación del cliente) puede marcar un producto como «no es comida», porque deja de contar en la cobertura. Elige otro tratamiento o pídeles que lo marquen. No se guardó nada.";
export const EXCLUDE_CLIENT_CONFIRMATION_ERROR =
  "Si marcas un producto como «no es comida» en nombre del cliente, registra cómo lo confirmó. No se guardó nada.";
export const MAX_TREATMENT_ITEMS = 300;

export interface TreatmentItem {
  odoo_product_id: number;
  odoo_name: string;
  treatment: PosProductClassification;
  /** Overrides the call's source for this item. */
  source?: "manual" | "sugerencia";
}

/**
 * A person saves how each product is costed (premise 8). Touches only
 * the classification and its audit note: never the link state, the
 * recipe or a confirmation.
 */
export async function setPosProductTreatments(input: {
  supabase: SupabaseClient;
  companyId: string;
  actor: RecipeActor;
  items: readonly TreatmentItem[];
  locationId?: string | null;
  /** "sugerencia" when the person accepted Milton's suggestion. */
  source: "manual" | "sugerencia";
  /** Milton staff: how the client confirmed an exclusion. */
  confirmedHow?: string | null;
  /** Language of the error messages (default Spanish). */
  lang?: PreferredLanguage;
}): Promise<{ ok: true; saved: number } | { ok: false; error: string }> {
  const lang = input.lang ?? RESTAURANT_COCKPIT_DEFAULT_LANGUAGE;
  const s = getDictionary(lang).menu.workspace.server;
  if (!actorCanSubmitForApproval(input.actor)) {
    return { ok: false, error: s.treatmentRole };
  }
  if (input.items.length === 0) return { ok: true, saved: 0 };
  if (input.items.length > MAX_TREATMENT_ITEMS) {
    return { ok: false, error: s.tooManyProducts };
  }
  for (const item of input.items) {
    if (!PICKABLE_TREATMENTS.includes(item.treatment)) {
      return { ok: false, error: s.unknownTreatment };
    }
  }
  // Excluding takes sales out of the coverage denominator, so it needs the
  // same roles as approving a recipe (premise 9).
  const how = input.confirmedHow?.trim() || null;
  if (input.items.some((item) => item.treatment === "excluido")) {
    const allowed = actorCanApprove(input.actor, {
      confirmed_by: input.actor.user_id,
      confirmed_at: new Date().toISOString(),
      confirmed_how: how ?? undefined,
    });
    if (!allowed.ok) {
      return {
        ok: false,
        error: input.actor.is_milton_staff
          ? s.excludeClientConfirmation
          : s.excludeRole,
      };
    }
  }

  const ids = [...new Set(input.items.map((item) => item.odoo_product_id))];
  const { data, error } = await input.supabase
    .from("pos_product_links")
    .select(
      "id, company_id, location_id, odoo_product_id, odoo_name, classification, menu_item_id, link_state, confirmed_by, confirmed_at, confirmed_how, evidence"
    )
    .eq("company_id", input.companyId)
    .in("odoo_product_id", ids);
  if (error) throw new Error(error.message);
  const links = ((data ?? []) as Record<string, unknown>[])
    .map(asLink)
    .filter((row): row is PosProductLinkRecord => row !== null);

  const at = new Date().toISOString();
  let saved = 0;
  for (const item of input.items) {
    const existing =
      matchPosProductLink(
        links,
        input.companyId,
        item.odoo_product_id,
        input.locationId ?? null
      ) ??
      unlinkedPosProduct({
        company_id: input.companyId,
        odoo_product_id: item.odoo_product_id,
        odoo_name: item.odoo_name.trim() || `Odoo #${item.odoo_product_id}`,
        location_id: input.locationId ?? null,
      });
    if (existing.classification === item.treatment) continue;
    try {
      await persistLink(input.supabase, input.companyId, {
        ...existing,
        classification: item.treatment,
        evidence: {
          ...existing.evidence,
          [TREATMENT_EVIDENCE_KEY]: {
            value: item.treatment,
            previous: existing.classification,
            by: input.actor.user_id,
            at,
            source: item.source ?? input.source,
            ...(item.treatment === "excluido" && how
              ? { confirmed_how: how }
              : {}),
          },
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("pos_product_links_classification_chk")) {
        return { ok: false, error: s.treatmentMigration };
      }
      throw err;
    }
    saved += 1;
  }
  return { ok: true, saved };
}
