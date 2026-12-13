"use client";

import { NEW_PRICE_KEEPS_HISTORY } from "@/lib/restaurant/ui-copy";
import Link from "next/link";
import { ingredientHref } from "@/lib/restaurant/menu-links";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ConversionHint,
  EditorState,
} from "@/lib/restaurant/recipe-costing/editor-service";
import {
  FLAG_MILTON_ESTIMATE,
  FLAG_NEW_SUGGESTED,
  FLAG_PENDING_UNIT,
  SAVING_LINE_PREFIX,
  needsTypedQuantity,
  recipeLinesTotal,
  optimisticAddLine,
  optimisticLine,
  searchPickerOptions,
  type EditorLine,
  type PickerOption,
} from "@/lib/restaurant/recipe-costing/editor";
import {
  pickerUnit,
  unitsLike,
} from "@/lib/restaurant/recipe-costing/picker-units";
import {
  CATALOG_CHANGING_ACTIONS,
  cachedPickerOptions,
  invalidatePickerOptions,
  patchPickerOptionPrice,
  pickerOptionsFor,
  rememberPickerOptions,
} from "@/lib/restaurant/recipe-costing/picker-cache";
import {
  clearEditors,
  dropEditor,
  editorQuery,
  getCachedEditor,
  putEditor,
} from "@/lib/restaurant/recipe-costing/editor-cache";
import { notifyRecipesChanged } from "@/lib/restaurant/recipe-costing/recipes-list-cache";
import { formatMoneyEs } from "@/lib/restaurant/recipe-costing/format";
import { useT } from "@/lib/i18n/client";
import { formatTypedNumber, inputNumber } from "@/lib/restaurant/locale-number";
import { fmt, getDictionary, type Dictionary } from "@/lib/i18n";
import { localeFor, type PreferredLanguage } from "@/lib/restaurant/language";
import { Chip, GhostBtn, PrimaryBtn } from "./ui";
import { UnitConversionForm } from "./UnitConversionForm";
import { KITCHEN_UNITS, mapKitchenUnit } from "@/lib/restaurant/kitchen-units";

/** What another screen asks of this editor: open a line's price or unit question. */
export interface EditorFocusRequest {
  lineKey: string;
  what: "price" | "unit_question";
  nonce: number;
}

type EditorDict = Dictionary["menu"]["editor"];

/** Kitchen units whose label is a word (the rest are symbols: g, kg, oz…). */
const WORD_UNITS = new Set(["pza", "unidad", "orden"]);

/** The one list of units for a line and for a price. */
function unitOptions(
  current: string | null | undefined,
  d: EditorDict
): Array<{
  value: string;
  label: string;
}> {
  const UNIT_LABEL: Record<string, string> = d.units;
  const list: Array<{ value: string; label: string }> = KITCHEN_UNITS.map(
    (u) => ({
      value: u.value,
      label: WORD_UNITS.has(u.value)
        ? (UNIT_LABEL[u.value] ?? u.label)
        : u.label,
    })
  );
  if (current && !list.some((u) => u.value === current)) {
    list.push({ value: current, label: UNIT_LABEL[current] ?? current });
  }
  return list;
}

/** Bold the {placeholders} of a dictionary line (names, units). */
function rich(template: string, vars: Record<string, string>): React.ReactNode {
  return template.split(/(\{\w+\})/g).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key && key in vars ? <b key={i}>{vars[key]}</b> : part;
  });
}

/** The dropdown value for a unit as the editor stores it («unit» is «unidad»). */
function unitValue(raw: string): string {
  return mapKitchenUnit(raw) ?? raw;
}
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { sameUnit } from "@/lib/restaurant/units";
import { userErrorMessage } from "@/lib/restaurant/user-error";

const MASS = ["oz", "lb", "g", "kg"];
/** "Ninguna / Pendiente": none of the readings is right. */
const NO_PRICE = "none";
const VOLUME = ["ml", "l", "gal"];

/** Why a line has no amount, in one short chip. */
export function pendingReasonOf(
  line: EditorLine,
  prepUnitProblem = false,
  lang: PreferredLanguage = "es"
): string {
  const d = getDictionary(lang).menu.editor.lines;
  if (line.unit_question) return d.reasonUnitToConfirm;
  if (line.kind === "component") {
    // «Unidad distinta» is UNIT_MISMATCH_LABEL of recipe-costing/format.
    return prepUnitProblem ? d.reasonDifferentUnit : d.reasonPrepNoCost;
  }
  if (
    line.price !== null &&
    line.price.unit != null &&
    line.flags.includes(FLAG_PENDING_UNIT)
  ) {
    return d.reasonDifferentUnit;
  }
  return d.reasonMissingPrice;
}

function money(value: number): string {
  const text = value >= 1 ? value.toFixed(2) : value.toPrecision(3);
  return `$${Number(text)}`;
}

/** «Precio estimado ≈ $X / unidad…»: Milton's estimate, never the line's cost. */
export function estimatedPriceMessage(
  estimate: { unit_price: number; unit: string },
  currency: string,
  lang: PreferredLanguage = "es"
): string {
  const d = getDictionary(lang).menu.editor;
  const UNIT_LABEL: Record<string, string> = d.units;
  const decimals = estimate.unit_price >= 1 ? 2 : 4;
  return fmt(d.lines.estimatedPrice, {
    price: formatMoneyEs(estimate.unit_price, currency, { decimals }),
    unit: UNIT_LABEL[estimate.unit] ?? estimate.unit,
  });
}

function monthLabel(date: string | null, locale: string): string | null {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(locale, { month: "short", year: "numeric" });
}

/** Where a price came from, in the owner's words. */
function sourceLabel(source: string | null, d: EditorDict): string | null {
  if (!source) return null;
  if (source === "lista") return d.lines.sourceList;
  if (source === "recetas" || source === "importada")
    return d.lines.sourceExcel;
  if (source === "preparación") return d.lines.sourcePreparation;
  return source;
}

function priceLabel(
  option: {
    unit: string | null;
    unit_cost: number | null;
    price_date: string | null;
    price_source: string | null;
  },
  d: EditorDict,
  locale: string
): string {
  const UNIT_LABEL: Record<string, string> = d.units;
  if (option.unit_cost === null) return d.lines.noPriceLower;
  const parts = [
    `${money(option.unit_cost)}/${UNIT_LABEL[option.unit ?? ""] ?? option.unit ?? ""}`,
  ];
  const month = monthLabel(option.price_date, locale);
  if (month) parts.push(month);
  if (option.price_source) parts.push(sourceLabel(option.price_source, d)!);
  return parts.join(" · ");
}

async function call(
  url: string,
  d: EditorDict,
  init?: RequestInit
): Promise<
  | { ok: true; state: EditorState }
  | { ok: false; error: string; conversion?: ConversionHint }
> {
  try {
    const res = await fetch(url, init);
    const json = (await res.json()) as EditorState & {
      error?: string;
      conversion?: ConversionHint;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: userErrorMessage(json, d.lines.saveFailed),
        conversion: json.conversion,
      };
    }
    return { ok: true, state: json };
  } catch {
    return { ok: false, error: d.lines.connectFailed };
  }
}

/** Quantity a person typed on a menu line, sent with how it is resolved. */
interface TypedAmount {
  quantity: number;
  line_unit: string;
}

type PickTarget =
  | { mode: "add" }
  | { mode: "resolve"; line: EditorLine; amount?: TypedAmount }
  | { mode: "change"; line: EditorLine };

export function RecipeLinesEditor({
  odooProductId,
  menuItemId,
  componentId,
  locationId,
  reloadKey,
  onEdited,
  onState,
  onOpenPreparation,
  forceLocked = false,
  focusRequest = null,
  currency = "USD",
  sourceButtons = null,
  sourceHelper = null,
}: {
  /** «Usar la receta de otro plato» + «Copiar receta de…», next to «+ Agregar ingrediente». */
  sourceButtons?: React.ReactNode;
  /** The one helper line that explains both buttons. */
  sourceHelper?: React.ReactNode;
  /** The company currency (for «Precio estimado ≈ …»). */
  currency?: string;
  /** Another screen asks to open a line's price editor or unit question. */
  focusRequest?: EditorFocusRequest | null;
  /** A dish, by POS product… */
  odooProductId?: number;
  /** …or by its own recipe id (menu_items.id), with or without a POS link… */
  menuItemId?: string;
  /** …or a preparation. */
  componentId?: string;
  locationId?: string | null;
  portionCostLabel: string | null;
  /** Bump to reload (for example after the parent approved something). */
  reloadKey?: number;
  /** Called after every saved change so the checklist and margin refresh. */
  onEdited: () => void;
  onState?: (state: EditorState) => void;
  onOpenPreparation?: (componentId: string) => void;
  /** The parent already shows this recipe as approved (R1-13): read-only now. */
  forceLocked?: boolean;
}) {
  const { d: dict } = useT();
  const d = dict.menu.editor;
  // R1-12: a dish seen (or read ahead) a moment ago opens with its lines
  // already on screen; the server's answer still replaces them below.
  const [state, setState] = useState<EditorState | null>(() => {
    const hit = getCachedEditor(
      editorQuery({ odooProductId, menuItemId, componentId, locationId })
    );
    if (!hit) return null;
    if (!hit.state.options_omitted) return hit.state;
    const picker = cachedPickerOptions();
    return picker
      ? { ...hit.state, options: pickerOptionsFor(picker, componentId) }
      : null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The price error that «Definir conversión» can fix. */
  const [conversionHint, setConversionHint] = useState<ConversionHint | null>(
    null
  );
  const [defining, setDefining] = useState(false);
  /** The line whose save needs the unit question, and the save to repeat. */
  const [hintLineKey, setHintLineKey] = useState<string | null>(null);
  const retryBody = useRef<Record<string, unknown> | null>(null);
  const [picking, setPicking] = useState<PickTarget | null>(null);
  /** The item just added, to show "✓ guardado" for a moment. */
  const [justAdded, setJustAdded] = useState<string | null>(null);

  const target = useMemo(
    () =>
      componentId
        ? { component_id: componentId }
        : odooProductId == null && menuItemId
          ? { menu_item_id: menuItemId, location_id: locationId ?? undefined }
          : {
              odoo_product_id: odooProductId,
              location_id: locationId ?? undefined,
            },
    [componentId, odooProductId, menuItemId, locationId]
  );
  const query = useMemo(
    () => editorQuery({ odooProductId, menuItemId, componentId, locationId }),
    [odooProductId, menuItemId, componentId, locationId]
  );

  useEffect(() => {
    if (state && onState) onState(state);
  }, [state, onState]);

  // The line opens its own editor on a new nonce (see LineRow); here only the
  // scroll, so no state is set inside the effect.
  const focusedLine: EditorFocusRequest | null = state ? focusRequest : null;
  const lastFocusNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest || lastFocusNonce.current === focusRequest.nonce) return;
    if (!state) return;
    lastFocusNonce.current = focusRequest.nonce;
    const el =
      typeof document !== "undefined"
        ? document.getElementById(`linea-${focusRequest.lineKey}`)
        : null;
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [focusRequest, state]);

  /** Use the session's picker list when the server left it out. */
  const withOptions = useCallback(
    (next: EditorState): EditorState => {
      if (next.options_omitted) {
        const cached = cachedPickerOptions();
        return cached
          ? { ...next, options: pickerOptionsFor(cached, componentId) }
          : next;
      }
      // A preparation's list leaves itself out: only a dish's is shared.
      if (!componentId) rememberPickerOptions(next.options);
      return next;
    },
    [componentId]
  );

  const lastReloadKey = useRef(reloadKey);
  /** Counts saves, so a background re-read that started before a save
   *  never overwrites that save's newer answer. */
  const editSeq = useRef(0);
  useEffect(() => {
    let cancelled = false;
    // A reload asked by the parent (it approved something) skips the cache.
    if (lastReloadKey.current !== reloadKey) {
      lastReloadKey.current = reloadKey;
      dropEditor(query);
      // The parent changed something (it approved): a recipes list re-reads.
      notifyRecipesChanged();
    }
    const hit = getCachedEditor(query);
    const seqAtStart = editSeq.current;
    void (async () => {
      if (hit) {
        setState(withOptions(hit.state));
        setError(null);
        // Fresh: shown with no request. Older: shown now, re-read below.
        if (hit.fresh) return;
      }
      const omit = cachedPickerOptions() ? "&omit_options=1" : "";
      const res = await call(
        `/api/restaurant/recipes/editor?${query}${omit}`,
        d
      );
      if (cancelled || editSeq.current !== seqAtStart) return;
      if (res.ok) {
        putEditor(query, res.state, { productId: odooProductId ?? null });
        setState(withOptions(res.state));
        setError(null);
      } else if (!hit) {
        setError(res.error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [query, reloadKey, withOptions, odooProductId, d]);

  /** A conversion was saved: every dish using the ingredient costs differently. */
  async function refresh() {
    editSeq.current++;
    dropEditor(query);
    clearEditors();
    invalidatePickerOptions();
    const res = await call(`/api/restaurant/recipes/editor?${query}`, d);
    if (res.ok) {
      putEditor(query, res.state, { productId: odooProductId ?? null });
      setState(withOptions(res.state));
      setError(null);
      setConversionHint(null);
      setHintLineKey(null);
      setDefining(false);
      onEdited();
    } else {
      setError(res.error);
    }
  }

  /** The conversion is saved: costs refresh, and the price that asked is saved. */
  async function afterConversion() {
    const again = retryBody.current;
    retryBody.current = null;
    await refresh();
    if (again) await send(again);
  }

  async function send(
    body: Record<string, unknown>,
    /** Show the change right away (quantity, line price); no lock. */
    optimistic?:
      | { inputId: string; qty?: number; unit_cost?: number | null }
      | { add: PickerOption; qty: number; unit: string },
    /** The line this save belongs to: its unit question opens under it. */
    lineKey?: string
  ): Promise<boolean> {
    const before = state;
    editSeq.current++;
    if (optimistic && state) {
      setState(
        "add" in optimistic
          ? optimisticAddLine(
              state,
              optimistic.add,
              optimistic.qty,
              optimistic.unit
            )
          : optimisticLine(state, optimistic.inputId, optimistic)
      );
    } else {
      setBusy(true);
    }
    setError(null);
    setConversionHint(null);
    setHintLineKey(null);
    const changesCatalog = CATALOG_CHANGING_ACTIONS.has(String(body.action));
    // A price in the ingredient's own unit moves ONE option: patch it, keep
    // the list (the server then leaves it out of the answer).
    const patchedList =
      body.action === "set_price" &&
      patchPickerOptionPrice(
        String(body.ingredient_id),
        String(body.unit),
        Number(body.unit_cost)
      );
    if (changesCatalog && !patchedList) invalidatePickerOptions();
    const res = await call("/api/restaurant/recipes/editor", d, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...target,
        ...body,
        // Only the changed line comes back, not the whole picker list.
        omit_options:
          (!changesCatalog || patchedList) && cachedPickerOptions() !== null,
      }),
    });
    setBusy(false);
    if (!res.ok) {
      if (optimistic && before) setState(before);
      if (patchedList) invalidatePickerOptions();
      // Units that do not convert are a question, never a dead end.
      if (res.conversion) {
        setError(null);
        setConversionHint(res.conversion);
        setHintLineKey(lineKey ?? null);
        retryBody.current = body;
      } else {
        setError(res.error);
        setConversionHint(null);
        setHintLineKey(null);
      }
      setDefining(false);
      return false;
    }
    // The server's answer for this dish is the freshest copy; a catalog
    // change (a price, a new ingredient) moves other dishes' costs too.
    if (changesCatalog) clearEditors();
    putEditor(query, res.state, { productId: odooProductId ?? null });
    setState(withOptions(res.state));
    setPicking(null);
    if (optimistic && "add" in optimistic) {
      const id = optimistic.add.id;
      setJustAdded(id);
      setTimeout(() => setJustAdded((now) => (now === id ? null : now)), 2000);
    }
    onEdited();
    // A recipes list (if one is open) re-reads: no page reload needed.
    notifyRecipesChanged();
    return true;
  }

  if (!state) {
    return (
      <p className="py-3 text-xs text-[#5b6476]">{error ?? d.lines.loading}</p>
    );
  }

  const editable = state.editable && !busy && !forceLocked;
  // Roles without prices.view get quantities only: no price, amount or total.
  const hideMoney = state.money_hidden === true;
  const roleReadOnly = state.role_read_only === true;

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-semibold">{d.lines.title}</h2>
        <span className="text-[12px] text-[#8a92a3]">
          {state.editable
            ? d.lines.hintEditable
            : state.version_id && !roleReadOnly
              ? d.lines.hintApproved
              : (state.locked_reason ?? "")}
        </span>
        {state.editable || sourceButtons ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {sourceButtons}
            {state.editable ? (
              <GhostBtn
                disabled={busy}
                onClick={() => setPicking({ mode: "add" })}
              >
                {d.lines.addIngredient}
              </GhostBtn>
            ) : null}
          </div>
        ) : null}
        {!state.editable &&
        state.version_id &&
        !forceLocked &&
        !roleReadOnly ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={d.lines.moreActions}
                className={`${sourceButtons ? "" : "ml-auto "}rounded-md p-1.5 text-[#6b7385] hover:bg-[#f1f3f7]`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem
                disabled={busy}
                onClick={() => void send({ action: "new_version" })}
              >
                {d.lines.newVersion}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {sourceHelper ? <div className="mb-2">{sourceHelper}</div> : null}
      {state.version_note ? (
        <p
          className="mb-2 text-[12px] text-[#6b7385]"
          data-testid="version-note"
        >
          {state.version_note}
        </p>
      ) : null}
      {error ? (
        <div className="mb-2 rounded-md border border-[#f1c0c0] bg-[#fdecec] px-3 py-2 text-xs text-[#c03535]">
          {error}
        </div>
      ) : null}
      {conversionHint && !hintLineKey ? (
        <div className="mb-2">
          <UnitConversionForm
            asQuestion
            ingredientId={conversionHint.ingredient_id}
            ingredientName={conversionHint.ingredient_name}
            unitA={conversionHint.from_unit}
            unitB={conversionHint.to_unit}
            onSaved={() => void afterConversion()}
            onCancel={() => setConversionHint(null)}
          />
        </div>
      ) : null}

      {picking ? (
        <Picker
          key={
            picking.mode === "add"
              ? "add"
              : `${picking.mode}-${picking.line.key}`
          }
          target={picking}
          options={state.options}
          busy={busy}
          onCancel={() => setPicking(null)}
          onPick={(option, quantity, unit) => {
            if (picking.mode === "add") {
              // The line shows at once ("guardando…"); the picker closes.
              setPicking(null);
              void send(
                {
                  action: "add",
                  kind: option.kind,
                  id: option.id,
                  quantity,
                  unit,
                },
                { add: option, qty: quantity, unit }
              );
            } else if (picking.mode === "resolve") {
              void send({
                action: "resolve",
                line_key: picking.line.key,
                kind: option.kind,
                id: option.id,
                ...(picking.amount ?? {}),
              });
            } else {
              void send({
                action: "change_item",
                input_id: picking.line.input_id,
                kind: option.kind,
                id: option.id,
              });
            }
          }}
          onCreate={(draft) =>
            void send({
              action: "create_ingredient",
              name: draft.name,
              unit: draft.unit,
              unit_cost: draft.unit_cost,
              ...(picking.mode === "resolve"
                ? { line_key: picking.line.key, ...(picking.amount ?? {}) }
                : picking.mode === "add"
                  ? { quantity: draft.quantity, line_unit: draft.line_unit }
                  : {}),
            })
          }
          onCreatePreparation={(draft) =>
            void send({
              action: "create_preparation",
              name: draft.name,
              yield_quantity: draft.yield_quantity,
              yield_unit: draft.yield_unit,
              ...(picking.mode === "resolve"
                ? { line_key: picking.line.key, ...(picking.amount ?? {}) }
                : picking.mode === "add"
                  ? { quantity: draft.quantity, line_unit: draft.line_unit }
                  : {}),
            })
          }
        />
      ) : null}

      <table className="w-full text-[12px]">
        <thead>
          <tr className="text-left text-[12px] font-semibold text-[#8a92a3]">
            <th className="pb-1.5">{d.lines.colIngredient}</th>
            <th className="pb-1.5 text-right">{d.lines.colQuantity}</th>
            <th className="pb-1.5">{d.lines.colUnit}</th>
            {hideMoney ? null : (
              <>
                <th className="pb-1.5 text-right">{d.lines.colPrice}</th>
                <th className="pb-1.5 text-right">{d.lines.colContribution}</th>
              </>
            )}
            <th className="pb-1.5" />
          </tr>
        </thead>
        <tbody>
          {state.lines.length === 0 ? (
            <tr>
              <td
                colSpan={hideMoney ? 4 : 6}
                className="py-4 text-sm text-[#5b6476]"
              >
                {d.lines.empty}
              </td>
            </tr>
          ) : null}
          {state.lines.map((line) => (
            <Row
              key={line.key}
              line={line}
              currency={currency}
              hideMoney={hideMoney}
              editable={editable && !line.key.startsWith(SAVING_LINE_PREFIX)}
              saveNote={
                line.key.startsWith(SAVING_LINE_PREFIX)
                  ? d.lines.saving
                  : justAdded &&
                      (line.ingredient_id === justAdded ||
                        line.component_id === justAdded)
                    ? d.lines.saved
                    : null
              }
              onResolve={(option, amount) =>
                void send({
                  action: "resolve",
                  line_key: line.key,
                  kind: option.kind,
                  id: option.id,
                  ...(amount ?? {}),
                })
              }
              onPick={(amount) => setPicking({ mode: "resolve", line, amount })}
              onChange={() => setPicking({ mode: "change", line })}
              onRemove={() =>
                void send({ action: "remove", line_key: line.key })
              }
              onQty={(qty) =>
                void send(
                  {
                    action: "update",
                    input_id: line.input_id,
                    quantity: qty,
                  },
                  line.input_id ? { inputId: line.input_id, qty } : undefined
                )
              }
              onUnit={(unit) =>
                void send(
                  { action: "update", input_id: line.input_id, unit },
                  undefined,
                  line.key
                )
              }
              onAnswerUnit={(unit) =>
                void send({
                  action: "answer_unit",
                  input_id: line.input_id,
                  unit,
                })
              }
              onOpenPreparation={
                onOpenPreparation && line.component_id
                  ? () => onOpenPreparation(line.component_id!)
                  : undefined
              }
              onCatalogUnit={(itemId, unit, lineKey) =>
                void send({
                  action: "answer_catalog_unit",
                  item_id: itemId,
                  unit,
                  ...(lineKey ? { line_key: lineKey } : {}),
                })
              }
              onPrice={(unit, cost) =>
                void send(
                  {
                    action: "set_price",
                    ingredient_id: line.ingredient_id,
                    unit,
                    unit_cost: cost,
                  },
                  // Only the affected line and the dish total change at once, and
                  // only when the price is in the line's own unit.
                  line.input_id && sameUnit(unit, line.unit)
                    ? { inputId: line.input_id, unit_cost: cost }
                    : undefined,
                  line.key
                )
              }
              canFixPrice={!busy}
              onCorrectUnit={(unit, cost) =>
                void send(
                  {
                    action: "set_price",
                    ingredient_id: line.ingredient_id,
                    unit,
                    unit_cost: cost,
                    correct_unit: true,
                  },
                  undefined,
                  line.key
                )
              }
              onConversionSaved={() => void refresh()}
              conversionQuestion={
                conversionHint && hintLineKey === line.key
                  ? {
                      ingredient_id: conversionHint.ingredient_id,
                      ingredient_name: conversionHint.ingredient_name,
                      from_unit: conversionHint.from_unit,
                      to_unit: conversionHint.to_unit,
                      onSaved: () => void afterConversion(),
                    }
                  : null
              }
              focus={focusedLine?.lineKey === line.key ? focusedLine : null}
              onAdoptLegacy={(unit, cost) =>
                void send({
                  action: "set_price",
                  ingredient_id: line.ingredient_id,
                  unit,
                  unit_cost: cost,
                  adopt_legacy: true,
                })
              }
              onLineCost={(cost) =>
                void send(
                  {
                    action: "set_line_cost",
                    input_id: line.input_id,
                    unit_cost: cost,
                  },
                  line.input_id
                    ? { inputId: line.input_id, unit_cost: cost }
                    : undefined
                )
              }
            />
          ))}
          {componentId && state.lines.length > 0 && !hideMoney ? (
            <PreparationTotalRow lines={state.lines} />
          ) : null}
          {!componentId && state.lines.length > 0 && !hideMoney ? (
            <DishTotalRow lines={state.lines} />
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** The dish's cost per portion: the LIVE sum of the lines above (never a stored snapshot). */
export function DishTotalRow({ lines }: { lines: EditorLine[] }) {
  const { d: dict } = useT();
  const d = dict.menu.editor;
  const { total, missing } = recipeLinesTotal(lines);
  return (
    <tr className="border-t border-[#f2f3f6]" data-testid="dish-total-row">
      <td colSpan={4} className="py-2 text-right font-semibold">
        {d.lines.dishTotal}
      </td>
      <td className="py-2 text-right text-sm font-bold">
        {total !== null ? (
          money(total)
        ) : (
          <span className="text-[#6b7280]">
            {fmt(
              missing === 1 ? d.lines.dishPendingOne : d.lines.dishPendingOther,
              { count: missing }
            )}
          </span>
        )}
      </td>
      <td />
    </tr>
  );
}

/** R1-15a: the preparation's total cost under "Aporte" (sum of its lines). */
function PreparationTotalRow({ lines }: { lines: EditorLine[] }) {
  const { d: dict } = useT();
  const d = dict.menu.editor;
  const { total, missing } = recipeLinesTotal(lines);
  return (
    <tr
      className="border-t border-[#dfe3ea]"
      data-testid="preparation-total-row"
    >
      <td colSpan={4} className="py-2 text-right font-semibold">
        {d.lines.prepTotal}
        {total === null ? (
          <span className="ml-2 rounded-md bg-[#f9fafb] px-1.5 py-0.5 text-[12px] font-semibold text-[#6b7280]">
            {missing === 1
              ? d.lines.prepIncompleteOne
              : fmt(d.lines.prepIncompleteOther, { count: missing })}
          </span>
        ) : null}
      </td>
      <td className="py-2 text-right text-sm font-bold">
        {total === null ? d.lines.noPrice : money(total)}
      </td>
      <td />
    </tr>
  );
}

function Row({
  line,
  currency = "USD",
  hideMoney = false,
  editable,
  saveNote,
  onResolve,
  onPick,
  onChange,
  onRemove,
  onQty,
  onUnit,
  onAnswerUnit,
  onOpenPreparation,
  onPrice,
  onCatalogUnit,
  onLineCost,
  onConversionSaved,
  onAdoptLegacy,
  canFixPrice,
  onCorrectUnit,
  openFix = false,
  conversionQuestion = null,
  focus = null,
}: {
  line: EditorLine;
  currency?: string;
  /** No price or amount cells: the role has no prices.view. */
  hideMoney?: boolean;
  editable: boolean;
  /** "guardando…" while a just-added line saves, then "✓ guardado". */
  saveNote?: string | null;
  onResolve: (
    option: { kind: "ingredient" | "component"; id: string },
    amount?: TypedAmount
  ) => void;
  onPick: (amount?: TypedAmount) => void;
  onChange: () => void;
  onRemove: () => void;
  onQty: (qty: number) => void;
  onUnit: (unit: string) => void;
  onAnswerUnit: (unit: string) => void;
  onOpenPreparation?: () => void;
  onPrice: (unit: string, cost: number) => void;
  onCatalogUnit: (itemId: string, unit: string, lineKey?: string) => void;
  /** This line's own price per its unit; null = back to the list's. */
  onLineCost: (cost: number | null) => void;
  /** «Definir conversión» saved: re-read this dish. */
  onConversionSaved: () => void;
  /** «Usar como precio del ingrediente»: the old price copy of this line. */
  onAdoptLegacy: (unit: string, cost: number) => void;
  /** The price unit is ingredient data, not recipe data: fixable on an approved recipe too. */
  canFixPrice: boolean;
  /** «Corregir unidad del precio»: the same price in another unit, as a new entry. */
  onCorrectUnit: (unit: string, cost: number) => void;
  /** «Corregir precio» of the banner points at this line: open its fix. */
  openFix?: boolean;
  /** A save failed because the units do not convert: ask it under this line. */
  conversionQuestion?: {
    ingredient_id: string;
    ingredient_name: string;
    from_unit: string;
    to_unit: string;
    onSaved: () => void;
  } | null;
  /** Another screen asked to open this line's price or unit question. */
  focus?: EditorFocusRequest | null;
}) {
  const { d: dict, locale, lang } = useT();
  const d = dict.menu.editor;
  const UNIT_LABEL: Record<string, string> = d.units;
  const [correcting, setCorrecting] = useState(false);
  const [correctUnit, setCorrectUnit] = useState("");
  const [fixOpened, setFixOpened] = useState(false);
  const [priceUnit, setPriceUnit] = useState(
    unitValue(line.price?.unit ?? line.unit)
  );
  const [questionForced, setQuestionForced] = useState(false);
  const [editingPrice, setEditingPrice] = useState(false);
  // A new request (new nonce) opens this line's price editor or its unit
  // question. Adjusted while rendering, not in an effect.
  const [seenFocus, setSeenFocus] = useState<number | null>(null);
  if (focus && focus.nonce !== seenFocus) {
    setSeenFocus(focus.nonce);
    if (focus.what === "price") setEditingPrice(true);
    else setQuestionForced(true);
  }
  const [qty, setQty] = useState(
    line.qty ? formatTypedNumber(line.qty, lang) : ""
  );
  const [price, setPrice] = useState("");
  /** One click on a price opens the field to type a new one. */
  // An INGREDIENT's price is ingredient data, not recipe data: it can be set on
  // an approved recipe too (set_price never touches the version). Quantity,
  // unit, add / remove stay locked there.
  const priceEditable = line.kind === "ingredient" ? canFixPrice : editable;
  const editPrice = (content: React.ReactNode) =>
    priceEditable ? (
      <span
        role="button"
        tabIndex={0}
        title={d.lines.clickToChangePrice}
        onClick={() => setEditingPrice(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setEditingPrice(true);
          }
        }}
        className="cursor-pointer rounded px-0.5 text-right hover:bg-[#eef3ff] hover:underline"
      >
        {content}
      </span>
    ) : (
      content
    );
  const [linePrice, setLinePrice] = useState(
    line.unit_cost !== null ? String(Number(line.unit_cost.toFixed(5))) : ""
  );
  const unresolved = line.kind === "unresolved";
  /** A preparation not approved yet and no price of its own: it waits. */
  // R1-15a: a preparation line with no cost is either waiting for the
  // preparation to be approved, or the line's unit does not match the unit
  // the preparation yields in. Say which: an approved preparation must never
  // be reported as "not approved".
  const prepUnitProblem =
    line.kind === "component" &&
    line.amount === null &&
    line.flags.includes(FLAG_PENDING_UNIT);
  // The ingredient HAS a price, but in a unit this line cannot be read in: it
  // still counts as missing (never $0), and says why.
  const priceUnitMismatch =
    line.kind === "ingredient" &&
    line.amount === null &&
    line.price !== null &&
    line.price.unit != null &&
    line.flags.includes(FLAG_PENDING_UNIT);
  const waitingPrep =
    line.kind === "component" && line.amount === null && !prepUnitProblem;
  if (openFix && !fixOpened) {
    setFixOpened(true);
    if (priceUnitMismatch) {
      setCorrecting(true);
      setCorrectUnit(unitValue(line.unit));
    } else if (line.kind === "ingredient" && line.amount === null) {
      setEditingPrice(true);
    }
  }
  if (!openFix && fixOpened) setFixOpened(false);
  // A line from the menu says what, not how much: the person types both
  // before it is matched or created. Never an assumed quantity.
  const fromMenu = unresolved && needsTypedQuantity(line);
  const [menuUnit, setMenuUnit] = useState("");
  const typedQty = inputNumber(qty, lang);
  const typed: TypedAmount | undefined =
    fromMenu && Number.isFinite(typedQty) && typedQty > 0 && menuUnit
      ? { quantity: typedQty, line_unit: menuUnit }
      : undefined;
  const waitingForAmount = fromMenu && !typed;
  // One fixed Spanish list for the line and for the price; a unit outside it
  // (a preparation's own label, galón…) is added so nothing is lost.
  const lineUnitValue = unitValue(line.unit);
  const shownUnits = unitOptions(
    line.component_unit && !mapKitchenUnit(line.component_unit)
      ? lineUnitValue === line.component_unit
        ? lineUnitValue
        : (line.component_unit ?? lineUnitValue)
      : lineUnitValue,
    d
  );
  if (!shownUnits.some((u) => u.value === lineUnitValue)) {
    shownUnits.push({
      value: lineUnitValue,
      label: UNIT_LABEL[lineUnitValue] ?? lineUnitValue,
    });
  }
  const priceUnitOptions = unitOptions(priceUnit, d);

  return (
    <tr
      id={`linea-${line.key}`}
      className={
        "border-t border-[#f2f3f6] " +
        (unresolved || waitingPrep ? "bg-[#f9fafb]" : "")
      }
    >
      <td className="py-1.5 pr-2 align-top">
        {unresolved ? (
          <>
            <b>{line.raw_name}</b>
            {line.catalog_question ? (
              <div className="mt-1 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-2 py-1 text-[12px]">
                {d.lines.catalogQuestion}
                {editable ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {line.catalog_question.options.map((option) => (
                      <GhostBtn
                        key={option.unit}
                        onClick={() =>
                          onCatalogUnit(
                            line.catalog_question!.item_id,
                            option.unit,
                            line.key
                          )
                        }
                      >
                        {fmt(d.lines.catalogOption, {
                          price: money(option.unit_cost),
                          unit: UNIT_LABEL[option.unit] ?? option.unit,
                        })}
                      </GhostBtn>
                    ))}
                    <GhostBtn
                      onClick={() =>
                        onCatalogUnit(
                          line.catalog_question!.item_id,
                          NO_PRICE,
                          line.key
                        )
                      }
                    >
                      {d.lines.catalogNone}
                    </GhostBtn>
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* C5: one combobox per line (search, create or choose) and a
                chip, instead of a sentence and three buttons. */}
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {fromMenu ? <Chip tone="sug">{d.lines.fromMenu}</Chip> : null}
              {line.possible_match ||
              line.flags.includes(FLAG_NEW_SUGGESTED) ? (
                <Chip tone="pur">{d.lines.suggested}</Chip>
              ) : null}
              {editable ? (
                <button
                  type="button"
                  disabled={waitingForAmount}
                  title={
                    waitingForAmount ? d.lines.typeQuantityFirst : undefined
                  }
                  onClick={() => onPick(typed)}
                  className="inline-flex min-w-44 items-center justify-between gap-2 rounded-md border border-[#e5e7eb] bg-white px-2 py-0.5 text-left text-[12px] disabled:opacity-45"
                >
                  <span className="truncate">
                    {line.possible_match
                      ? line.possible_match.name
                      : d.lines.searchCreateChoose}
                  </span>
                  <span aria-hidden>▾</span>
                </button>
              ) : null}
              {editable && line.possible_match ? (
                <button
                  type="button"
                  disabled={waitingForAmount}
                  title={fmt(d.lines.useMatch, {
                    name: line.possible_match.name,
                  })}
                  aria-label={fmt(d.lines.useMatch, {
                    name: line.possible_match.name,
                  })}
                  onClick={() =>
                    onResolve(
                      {
                        kind: line.possible_match!.kind,
                        id: line.possible_match!.id,
                      },
                      typed
                    )
                  }
                  className="rounded-md border border-[#1f9d55] px-1.5 text-[12px] font-semibold text-[#1f7a45] disabled:opacity-45"
                >
                  ✓
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <b>{line.name}</b>
            {saveNote ? (
              <span className="ml-1.5 text-[12px] font-normal text-[#1f9d55]">
                {saveNote}
              </span>
            ) : null}
            <div className="text-[12px] text-[#8a92a3]">
              {line.kind === "component" ? (
                <>
                  {d.lines.preparation}
                  {line.yield_missing ? (
                    <>
                      {" · "}
                      <span
                        data-testid="yield-missing"
                        className="inline-block rounded-full bg-[#FDE68A] px-2 py-0.5 text-[12px] font-semibold text-[#0F172A]"
                      >
                        {d.lines.yieldMissing}
                      </span>
                    </>
                  ) : null}
                  {onOpenPreparation && !waitingPrep ? (
                    <>
                      {" · "}
                      <button
                        type="button"
                        className="font-semibold text-[#3557c9]"
                        onClick={onOpenPreparation}
                      >
                        {d.lines.review}
                      </button>
                    </>
                  ) : null}
                </>
              ) : null}
              {line.raw_name &&
              line.name &&
              line.raw_name.trim().toLowerCase() !==
                line.name.trim().toLowerCase()
                ? `${line.kind === "component" ? " · " : ""}${fmt(d.lines.fromExcel, { name: line.raw_name })}`
                : null}
            </div>
            {waitingPrep ? (
              <div
                className="mt-1 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-2 py-1 text-[12px] text-[#6b7280]"
                data-testid="prep-without-cost"
              >
                {line.component_missing && line.component_missing.length > 0 ? (
                  <>
                    {rich(d.lines.prepNoCostMissing, {
                      name: line.name ?? "",
                      missing: line.component_missing.join(", "),
                    })}
                  </>
                ) : (
                  <>{rich(d.lines.prepNoCostYet, { name: line.name ?? "" })}</>
                )}
                {onOpenPreparation ? (
                  <div className="mt-1">
                    <GhostBtn onClick={onOpenPreparation}>
                      {fmt(d.lines.openPrep, { name: line.name ?? "" })}
                    </GhostBtn>
                  </div>
                ) : null}
                <div className="mt-1 text-[#6b7280]">{d.lines.orTypePrice}</div>
              </div>
            ) : null}
            {line.name_hint ? (
              <div
                className="mt-1 text-[12px] text-[#6b7385]"
                data-testid="name-hint"
              >
                {rich(
                  line.name_hint.kind === "component"
                    ? d.lines.nameHintPreparation
                    : d.lines.nameHintIngredient,
                  { name: line.name_hint.name }
                )}{" "}
                {line.name_hint.kind === "component" ? (
                  <>{d.lines.nameHintUseNew} </>
                ) : null}
                {line.ingredient_id ? (
                  <Link
                    href={ingredientHref(line.ingredient_id)}
                    className="font-semibold text-[#1b40c8] underline"
                  >
                    {d.lines.viewIngredient}
                  </Link>
                ) : null}
              </div>
            ) : null}
            {prepUnitProblem ? (
              <div
                className="mt-1 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-2 py-1 text-[12px] text-[#6b7280]"
                data-testid="prep-unit-problem"
              >
                {rich(d.lines.prepUnitProblem, {
                  name: line.name ?? "",
                  lineUnit: UNIT_LABEL[line.unit] ?? line.unit,
                  yieldUnit:
                    UNIT_LABEL[line.component_unit ?? ""] ??
                    line.component_unit ??
                    d.lines.otherUnit,
                })}
              </div>
            ) : null}
            {line.unit_question ? (
              <div className="mt-1 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-2 py-1 text-[12px]">
                {fmt(d.lines.unitQuestion, {
                  written:
                    UNIT_LABEL[line.unit_question.written] ??
                    line.unit_question.written,
                  suggested:
                    UNIT_LABEL[line.unit_question.suggested] ??
                    line.unit_question.suggested,
                })}
                {editable ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {[
                      line.unit_question.suggested,
                      line.unit_question.written,
                    ].map((unit) => (
                      <GhostBtn key={unit} onClick={() => onAnswerUnit(unit)}>
                        {line.qty} {UNIT_LABEL[unit] ?? unit}
                      </GhostBtn>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </td>
      <td className="py-1.5 pr-2 text-right align-top">
        {fromMenu ? (
          <input
            value={qty}
            disabled={!editable}
            placeholder={d.lines.pending}
            onChange={(event) => setQty(event.target.value)}
            className="inline-block w-20 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-1.5 py-0.5 text-right"
          />
        ) : unresolved ? (
          <span className="text-[#6b7385]">{line.qty}</span>
        ) : (
          <input
            value={qty}
            disabled={!editable}
            onChange={(event) => setQty(event.target.value)}
            onBlur={() => {
              const n = inputNumber(qty, lang);
              if (Number.isFinite(n) && n > 0 && n !== line.qty) onQty(n);
            }}
            className="inline-block min-w-11 rounded-md border border-[#d5dae3] bg-white px-1.5 py-0.5 text-right"
          />
        )}
        {line.flags.includes(FLAG_MILTON_ESTIMATE) ? (
          <div className="mt-1" data-testid="milton-estimate-badge">
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ai-lavender)] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-[var(--brand-ink)]">
              <svg
                className="h-3 w-3 text-[var(--brand-blue)]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"
                />
              </svg>
              {d.lines.miltonEstimate}
            </span>
          </div>
        ) : null}
      </td>
      <td className="py-1.5 pr-2 align-top">
        {fromMenu ? (
          <select
            value={menuUnit}
            disabled={!editable}
            onChange={(event) => setMenuUnit(event.target.value)}
            className="rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-1 py-0.5"
          >
            <option value="">—</option>
            {ALL_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {UNIT_LABEL[unit] ?? unit}
              </option>
            ))}
          </select>
        ) : unresolved ? (
          <span className="text-[#6b7385]">
            {UNIT_LABEL[line.unit] ?? line.unit}
          </span>
        ) : (
          <select
            value={lineUnitValue}
            disabled={!editable}
            aria-label={d.lines.lineUnitLabel}
            onChange={(event) => onUnit(event.target.value)}
            className="rounded-md border border-[#d5dae3] bg-white px-1 py-0.5"
          >
            {shownUnits.map((unit) => (
              <option key={unit.value} value={unit.value}>
                {unit.label}
              </option>
            ))}
          </select>
        )}
      </td>
      {hideMoney ? null : (
        <>
          <td className="py-1.5 text-right align-top">
            {!unresolved && editingPrice ? (
              <div className="flex items-center justify-end gap-1">
                <input
                  value={linePrice}
                  autoFocus
                  placeholder={d.lines.price}
                  onChange={(event) => setLinePrice(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setEditingPrice(false);
                  }}
                  className="w-16 rounded-md border border-[#d5dae3] px-1.5 py-0.5 text-right"
                />
                {line.kind === "ingredient" ? (
                  <PriceUnitSelect
                    value={priceUnit}
                    options={priceUnitOptions}
                    onChange={setPriceUnit}
                  />
                ) : (
                  <span className="text-[12px] text-[#8a92a3]">
                    /{UNIT_LABEL[line.unit] ?? line.unit}
                  </span>
                )}
                <GhostBtn
                  onClick={() => {
                    const n = Number(linePrice);
                    // Empty is not zero: only a typed 0 is a $0 price.
                    if (
                      linePrice.trim() !== "" &&
                      Number.isFinite(n) &&
                      n >= 0
                    ) {
                      setEditingPrice(false);
                      // An ingredient's price is the ingredient's (one price,
                      // everywhere); a preparation line keeps its own cost.
                      if (line.kind === "ingredient") onPrice(priceUnit, n);
                      else onLineCost(n);
                    }
                  }}
                >
                  {d.lines.save}
                </GhostBtn>
                {line.own_cost ? (
                  <button
                    type="button"
                    className="text-[12px] font-semibold text-[#3557c9]"
                    onClick={() => {
                      setEditingPrice(false);
                      onLineCost(null);
                    }}
                  >
                    {d.lines.useList}
                  </button>
                ) : null}
              </div>
            ) : unresolved ? (
              "—"
            ) : line.own_cost && line.unit_cost !== null ? (
              editPrice(
                <span>
                  {money(line.unit_cost)}/{UNIT_LABEL[line.unit] ?? line.unit}
                  <div className="text-[12px] text-[#8a92a3]">
                    {line.cost_source === "manual"
                      ? d.lines.lineOwnPrice
                      : d.lines.fromExcelShort}
                  </div>
                </span>
              )
            ) : line.kind === "ingredient" &&
              !line.price &&
              line.catalog_question ? (
              <div className="text-left text-[12px]">
                <div className="text-[#6b7280]">{d.lines.listUnclear}</div>
                <div className="mt-1 flex flex-wrap justify-end gap-1">
                  {line.catalog_question.options.map((option) => (
                    <GhostBtn
                      key={option.unit}
                      disabled={!canFixPrice}
                      onClick={() =>
                        onCatalogUnit(
                          line.catalog_question!.item_id,
                          option.unit
                        )
                      }
                    >
                      {fmt(d.lines.catalogOption, {
                        price: money(option.unit_cost),
                        unit: UNIT_LABEL[option.unit] ?? option.unit,
                      })}
                    </GhostBtn>
                  ))}
                  <GhostBtn
                    disabled={!canFixPrice}
                    onClick={() =>
                      onCatalogUnit(line.catalog_question!.item_id, NO_PRICE)
                    }
                  >
                    {d.lines.catalogNone}
                  </GhostBtn>
                </div>
              </div>
            ) : line.kind === "ingredient" && !line.price ? (
              <div className="flex items-center justify-end gap-1">
                <input
                  value={price}
                  placeholder={d.lines.price}
                  disabled={!canFixPrice}
                  onChange={(event) => setPrice(event.target.value)}
                  className="w-16 rounded-md border border-[#e5e7eb] bg-[#f9fafb] px-1.5 py-0.5 text-right font-bold"
                />
                <PriceUnitSelect
                  value={priceUnit}
                  options={priceUnitOptions}
                  disabled={!canFixPrice}
                  onChange={setPriceUnit}
                />
                <GhostBtn
                  disabled={!canFixPrice}
                  onClick={() => {
                    const n = inputNumber(price, lang);
                    if (Number.isFinite(n) && n > 0) onPrice(priceUnit, n);
                  }}
                >
                  {d.lines.addPrice}
                </GhostBtn>
              </div>
            ) : line.price ? (
              editPrice(
                <span
                  title={priceLabel(
                    {
                      ...line.price,
                      unit: line.price.unit,
                      unit_cost: line.price.unit_cost,
                      price_date: line.price.date,
                      price_source: line.price.source,
                    },
                    d,
                    locale
                  )}
                >
                  {money(line.price.unit_cost)}/
                  {UNIT_LABEL[line.price.unit] ?? line.price.unit}
                  {line.ingredient_id ? (
                    // Source and date link to the ingredient's one price record.
                    <Link
                      href={ingredientHref(line.ingredient_id)}
                      onClick={(event) => event.stopPropagation()}
                      className="block text-[12px] text-[#8a92a3] hover:text-[#3557c9] hover:underline"
                    >
                      {[
                        sourceLabel(line.price.source, d),
                        monthLabel(line.price.date, locale),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Link>
                  ) : (
                    <div className="text-[12px] text-[#8a92a3]">
                      {[
                        sourceLabel(line.price.source, d),
                        monthLabel(line.price.date, locale),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  )}
                  {line.excel_unit_cost !== null ? (
                    <div className="text-[12px] text-[#8a92a3]">
                      {fmt(d.lines.inYourExcel, {
                        price: money(line.excel_unit_cost),
                      })}
                    </div>
                  ) : null}
                </span>
              )
            ) : line.unit_cost !== null ? (
              editPrice(
                `${money(line.unit_cost)}/${UNIT_LABEL[line.unit] ?? line.unit}`
              )
            ) : (
              editPrice(d.lines.pending)
            )}
          </td>
          <td className="py-1.5 text-right align-top font-semibold">
            {line.amount !== null ? (
              money(line.amount)
            ) : priceUnitMismatch ? (
              <span
                title={fmt(d.lines.unitMismatchHint, {
                  priceUnit: UNIT_LABEL[line.price!.unit] ?? line.price!.unit,
                  lineUnit: UNIT_LABEL[line.unit] ?? line.unit,
                })}
                className="text-[#6b7280]"
              >
                {d.lines.reasonDifferentUnit}
              </span>
            ) : (
              <span
                className="rounded-md bg-[#f9fafb] px-1.5 py-0.5 text-[12px] font-semibold text-[#6b7280]"
                data-testid="pending-reason"
              >
                {line.milton_price_estimate &&
                pendingReasonOf(line, prepUnitProblem, lang) ===
                  d.lines.reasonMissingPrice
                  ? d.lines.noPrice
                  : pendingReasonOf(line, prepUnitProblem, lang)}
              </span>
            )}
            {line.amount === null &&
            line.unit_cost === null &&
            line.milton_price_estimate ? (
              <div
                className="text-left text-[12px] font-normal text-[#6b7280]"
                data-testid="milton-price-estimate"
              >
                {estimatedPriceMessage(
                  line.milton_price_estimate,
                  currency,
                  lang
                )}
              </div>
            ) : null}
            {line.amount !== null && line.unit_question ? (
              <div>
                <span
                  className="rounded-md bg-[#f9fafb] px-1.5 py-0.5 text-[12px] font-semibold text-[#6b7280]"
                  data-testid="pending-reason"
                >
                  {d.lines.reasonUnitToConfirm}
                </span>
              </div>
            ) : null}
            {line.legacy_price && line.ingredient_id ? (
              <div
                className="text-left text-[12px] font-normal text-[#6b7280]"
                data-testid="legacy-line-price"
              >
                {fmt(d.lines.inYourExcelUnit, {
                  price: money(line.legacy_price.unit_cost),
                  unit:
                    UNIT_LABEL[line.legacy_price.unit] ??
                    line.legacy_price.unit,
                })}
                {canFixPrice ? (
                  <>
                    {" · "}
                    <button
                      type="button"
                      onClick={() =>
                        onAdoptLegacy(
                          line.legacy_price!.unit,
                          line.legacy_price!.unit_cost
                        )
                      }
                      className="font-semibold text-[#1b40c8] underline"
                    >
                      {d.lines.adoptLegacy}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            {priceUnitMismatch && canFixPrice && line.ingredient_id ? (
              <div className="flex flex-col items-end gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setCorrecting((v) => !v);
                    setCorrectUnit(line.unit);
                  }}
                  className="rounded-md border border-[#c6d3f5] bg-white px-2 py-0.5 text-[12px] font-semibold text-[#1B40C8] hover:bg-[#f6f8fe]"
                >
                  {d.lines.correctPriceUnit}
                </button>
              </div>
            ) : null}
            {correcting && priceUnitMismatch && canFixPrice && line.price ? (
              <div
                className="mt-1 text-left text-[12px] font-normal"
                data-testid="correct-price-unit"
              >
                {fmt(d.lines.pricePer, { price: money(line.price.unit_cost) })}{" "}
                <select
                  value={correctUnit}
                  aria-label={d.lines.priceUnitLabel}
                  onChange={(e) => setCorrectUnit(e.target.value)}
                  className="rounded border border-[#c6d3f5] bg-white px-1 py-0.5"
                >
                  {unitOptions(unitValue(correctUnit || line.unit), d).map(
                    (u) => (
                      <option key={u.value} value={u.value}>
                        {u.label}
                      </option>
                    )
                  )}
                </select>{" "}
                <button
                  type="button"
                  disabled={!correctUnit}
                  onClick={() => {
                    setCorrecting(false);
                    onCorrectUnit(correctUnit, line.price!.unit_cost);
                  }}
                  className="rounded bg-[#1b40c8] px-2 py-0.5 font-semibold text-white"
                >
                  {d.lines.save}
                </button>
                <div className="text-[#8a92a3]">{NEW_PRICE_KEEPS_HISTORY}</div>
              </div>
            ) : null}
            {(priceUnitMismatch || questionForced) &&
            canFixPrice &&
            line.ingredient_id &&
            line.price?.unit &&
            !conversionQuestion ? (
              <div className="text-left font-normal">
                <UnitConversionForm
                  asQuestion
                  ingredientId={line.ingredient_id}
                  ingredientName={line.name ?? ""}
                  unitA={line.unit}
                  unitB={line.price.unit}
                  onSaved={() => {
                    setQuestionForced(false);
                    onConversionSaved();
                  }}
                />
              </div>
            ) : null}
            {conversionQuestion ? (
              <div className="text-left font-normal">
                <UnitConversionForm
                  asQuestion
                  ingredientId={conversionQuestion.ingredient_id}
                  ingredientName={conversionQuestion.ingredient_name}
                  unitA={conversionQuestion.from_unit}
                  unitB={conversionQuestion.to_unit}
                  onSaved={conversionQuestion.onSaved}
                />
              </div>
            ) : null}
            {line.amount !== null && line.unit_cost !== null && line.qty > 0 ? (
              // The cost chain (do not remove): price × quantity = cost.
              <div className="text-[12px] font-normal text-[#8a92a3]">
                {money(line.unit_cost)}/{UNIT_LABEL[line.unit] ?? line.unit} ×{" "}
                {line.qty} {UNIT_LABEL[line.unit] ?? line.unit}
              </div>
            ) : null}
            {line.amount !== null &&
            line.effective &&
            line.effective.effective !== null &&
            line.effective.factor !== "none" ? (
              <div
                data-testid="effective-cost"
                className="text-[12px] font-normal text-[#4a5a85]"
              >
                {d.lines.rawCost} {money(line.amount)} → {d.lines.effectiveCost}{" "}
                <span className="font-semibold text-[#0F172A]">
                  {money(line.effective.effective)}
                </span>{" "}
                ·{" "}
                {line.effective.factor === "own_yield"
                  ? fmt(d.lines.factorOwnYield, {
                      pct: String(line.effective.pct),
                    })
                  : line.effective.factor === "measured_prep"
                    ? d.lines.factorMeasuredPrep
                    : fmt(d.lines.factorKitchenBuffer, {
                        pct: String(line.effective.pct),
                      })}
              </div>
            ) : null}
            {priceEditable && !unresolved && !editingPrice ? (
              <button
                type="button"
                className="block w-full text-right text-[12px] font-normal text-[#3557c9]"
                onClick={() => setEditingPrice(true)}
              >
                {d.lines.editPrice}
              </button>
            ) : null}
          </td>
        </>
      )}
      <td className="py-1.5 pl-2 text-right align-top">
        {editable ? (
          <div className="flex justify-end gap-2 text-[12px]">
            {!unresolved ? (
              <button
                type="button"
                className="font-semibold text-[#3557c9]"
                onClick={onChange}
              >
                {d.lines.change}
              </button>
            ) : null}
            <button
              type="button"
              className="font-semibold text-[#c03535]"
              onClick={onRemove}
            >
              {d.lines.remove}
            </button>
          </div>
        ) : null}
      </td>
    </tr>
  );
}

function PriceUnitSelect({
  value,
  options,
  onChange,
  disabled = false,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (unit: string) => void;
  disabled?: boolean;
}) {
  const { d: dict } = useT();
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={dict.menu.editor.lines.priceUnitLabel}
      onChange={(event) => onChange(event.target.value)}
      className="rounded-md border border-[#d5dae3] bg-white px-1 py-0.5 text-[12px]"
    >
      {options.map((u) => (
        <option key={u.value} value={u.value}>
          {u.label}
        </option>
      ))}
    </select>
  );
}

interface CreateDraft {
  name: string;
  unit: string;
  unit_cost?: number;
  quantity?: number;
  line_unit?: string;
}

interface PreparationDraft {
  name: string;
  yield_quantity: number;
  yield_unit: string;
  quantity?: number;
  line_unit?: string;
}

const ALL_UNITS = [...MASS, ...VOLUME, "unit", "portion"];

function Picker({
  target,
  options,
  busy,
  onCancel,
  onPick,
  onCreate,
  onCreatePreparation,
}: {
  target: PickTarget;
  options: PickerOption[];
  busy: boolean;
  onCancel: () => void;
  onPick: (option: PickerOption, quantity: number, unit: string) => void;
  onCreate: (draft: CreateDraft) => void;
  onCreatePreparation: (draft: PreparationDraft) => void;
}) {
  const { d: dict, locale, lang } = useT();
  const d = dict.menu.editor;
  const UNIT_LABEL: Record<string, string> = d.units;
  const startQuery =
    target.mode === "resolve"
      ? (target.line.possible_match?.name ?? target.line.raw_name)
      : "";
  const [query, setQuery] = useState(startQuery);
  const [chosen, setChosen] = useState<PickerOption | null>(null);
  const [qty, setQty] = useState("1");
  /** The unit the person picked, for which highlighted option. */
  const [unitChoice, setUnitChoice] = useState<{
    key: string;
    unit: string;
  } | null>(null);
  const [creating, setCreating] = useState<null | "ingredient" | "preparation">(
    null
  );
  const [newName, setNewName] = useState(
    target.mode === "resolve" ? target.line.raw_name : ""
  );
  const [newUnit, setNewUnit] = useState("oz");
  const [newPrice, setNewPrice] = useState("");
  // How much of it this recipe uses (only when adding a new line).
  const [lineQty, setLineQty] = useState("1");
  const [lineUnit, setLineUnit] = useState("oz");
  const [yieldQty, setYieldQty] = useState("");
  const [yieldUnit, setYieldUnit] = useState("oz");

  // Filtered on the client as the person types: no server round trip.
  const shown = useMemo(
    () => searchPickerOptions(options, query).slice(0, 60),
    [options, query]
  );
  // The highlighted row: the one clicked, else the closest match.
  const active = chosen ?? shown[0] ?? null;
  // The unit shown is the unit used (bug a: a unit changed without
  // clicking a row was ignored).
  const unit = pickerUnit(active, unitChoice);

  function choose(option: PickerOption) {
    setChosen(option);
  }

  function add() {
    if (!active || busy) return;
    if (target.mode === "add" && !(inputNumber(qty, lang) > 0)) return;
    onPick(active, inputNumber(qty, lang) || 1, unit);
  }

  function move(step: number) {
    if (shown.length === 0) return;
    const at = active ? shown.indexOf(active) : -1;
    const next = shown[Math.min(shown.length - 1, Math.max(0, at + step))];
    if (next) choose(next);
  }

  return (
    <div className="mb-2 space-y-2 rounded-[10px] border border-[#e5e7eb] bg-[#f9fafb] p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setChosen(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              add();
            } else if (event.key === "Escape") {
              onCancel();
            }
          }}
          placeholder={d.picker.searchPlaceholder}
          className="min-w-56 flex-1 rounded-md border border-[#d5dae3] bg-white px-2 py-1"
        />
        <GhostBtn onClick={onCancel}>{d.picker.cancel}</GhostBtn>
      </div>

      {creating === null ? (
        <>
          <div
            role="listbox"
            className="max-h-56 overflow-auto rounded-md border border-[#d5dae3] bg-white"
          >
            {shown.map((o) => {
              const selected =
                active !== null && active.kind === o.kind && active.id === o.id;
              return (
                <button
                  key={`${o.kind}:${o.id}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(o)}
                  onDoubleClick={() => {
                    choose(o);
                    onPick(
                      o,
                      inputNumber(qty, lang) || 1,
                      unitsLike(o.unit)[0] ?? "unit"
                    );
                  }}
                  className={
                    "flex w-full items-center gap-2 border-b border-slate-100 px-2 py-1 text-left last:border-b-0 " +
                    (selected
                      ? "bg-[#3557c9] text-white"
                      : "hover:bg-[#eef3ff]")
                  }
                >
                  <span className="flex-1 truncate font-semibold">
                    {o.name}
                  </span>
                  <span
                    className={
                      "text-[12px] " +
                      (selected ? "text-white/80" : "text-[#8a92a3]")
                    }
                  >
                    {o.kind === "component" ? d.picker.preparationPrefix : ""}
                    {priceLabel(o, d, locale)}
                  </span>
                </button>
              );
            })}
          </div>
          {shown.length === 0 ? (
            <p className="text-[#6b7385]">{d.picker.nothingFound}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {active && target.mode === "add" ? (
              <>
                <span className="font-semibold">{active.name}</span>
                <input
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  className="w-16 rounded-md border border-[#d5dae3] bg-white px-2 py-1 text-right"
                />
                <select
                  value={unit}
                  onChange={(event) =>
                    setUnitChoice({
                      key: `${active.kind}:${active.id}`,
                      unit: event.target.value,
                    })
                  }
                  className="rounded-md border border-[#d5dae3] bg-white px-1 py-1"
                >
                  {unitsLike(active.unit).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABEL[u] ?? u}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <PrimaryBtn
              disabled={
                busy ||
                !active ||
                (target.mode === "add" && !(inputNumber(qty, lang) > 0))
              }
              onClick={add}
            >
              {target.mode === "add" ? d.picker.add : d.picker.useThis}
            </PrimaryBtn>
            <span className="text-[12px] text-[#8a92a3]">
              {d.picker.orEnter}
            </span>
            <span className="ml-auto flex flex-wrap gap-3">
              <button
                type="button"
                className="font-semibold text-[#3557c9]"
                onClick={() => setCreating("ingredient")}
              >
                {d.picker.notThere}
              </button>
              <button
                type="button"
                className="font-semibold text-[#3557c9]"
                onClick={() => setCreating("preparation")}
              >
                {d.picker.createPreparation}
              </button>
            </span>
          </div>
        </>
      ) : creating === "ingredient" ? (
        <div className="space-y-2">
          <p className="text-[#6b7385]">{d.picker.checkDuplicates}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={d.picker.name}
              className="min-w-48 flex-1 rounded-md border border-[#d5dae3] bg-white px-2 py-1"
            />
            <label className="inline-flex items-center gap-1">
              {d.picker.buyBy}
              <select
                value={newUnit}
                onChange={(event) => {
                  setNewUnit(event.target.value);
                  setLineUnit(unitsLike(event.target.value)[0] ?? "unit");
                }}
                className="rounded-md border border-[#d5dae3] bg-white px-1 py-1"
              >
                {[...MASS, ...VOLUME, "unit"].map((u) => (
                  <option key={u} value={u}>
                    {UNIT_LABEL[u] ?? u}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-flex items-center gap-1">
              {d.picker.pricePerUnit}
              <input
                value={newPrice}
                onChange={(event) => setNewPrice(event.target.value)}
                className="w-20 rounded-md border border-[#d5dae3] bg-white px-2 py-1 text-right"
              />
            </label>
          </div>
          {target.mode === "add" ? (
            <LineAmount
              qty={lineQty}
              unit={lineUnit}
              units={unitsLike(newUnit)}
              onQty={setLineQty}
              onUnit={setLineUnit}
            />
          ) : null}
          <div className="flex gap-2">
            <GhostBtn
              disabled={
                busy ||
                !newName.trim() ||
                (newPrice.trim() !== "" && !(Number(newPrice) >= 0)) ||
                (target.mode === "add" && !(Number(lineQty) > 0))
              }
              onClick={() => {
                const price = Number(newPrice);
                onCreate({
                  name: newName.trim(),
                  unit: newUnit,
                  unit_cost: newPrice.trim() && price >= 0 ? price : undefined,
                  quantity: Number(lineQty) || 1,
                  line_unit: lineUnit,
                });
              }}
            >
              {d.picker.addAndUse}
            </GhostBtn>
            <GhostBtn onClick={() => setCreating(null)}>
              {d.picker.backToList}
            </GhostBtn>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-[#6b7385]">{d.picker.draftNote}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={d.picker.preparationName}
              className="min-w-48 flex-1 rounded-md border border-[#d5dae3] bg-white px-2 py-1"
            />
            <label className="inline-flex items-center gap-1">
              {d.picker.batchYields}
              <input
                value={yieldQty}
                onChange={(event) => setYieldQty(event.target.value)}
                className="w-16 rounded-md border border-[#d5dae3] bg-white px-2 py-1 text-right"
              />
              <select
                value={yieldUnit}
                onChange={(event) => {
                  setYieldUnit(event.target.value);
                  setLineUnit(unitsLike(event.target.value)[0] ?? "unit");
                }}
                className="rounded-md border border-[#d5dae3] bg-white px-1 py-1"
              >
                {ALL_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {UNIT_LABEL[u] ?? u}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {target.mode === "add" ? (
            <LineAmount
              qty={lineQty}
              unit={lineUnit}
              units={unitsLike(yieldUnit)}
              onQty={setLineQty}
              onUnit={setLineUnit}
            />
          ) : null}
          <div className="flex gap-2">
            <GhostBtn
              disabled={
                busy ||
                !newName.trim() ||
                !(Number(yieldQty) > 0) ||
                (target.mode === "add" && !(Number(lineQty) > 0))
              }
              onClick={() =>
                onCreatePreparation({
                  name: newName.trim(),
                  yield_quantity: Number(yieldQty),
                  yield_unit: yieldUnit,
                  quantity: Number(lineQty) || 1,
                  line_unit: lineUnit,
                })
              }
            >
              {d.picker.createAndUse}
            </GhostBtn>
            <GhostBtn onClick={() => setCreating(null)}>
              {d.picker.backToList}
            </GhostBtn>
          </div>
        </div>
      )}
    </div>
  );
}

function LineAmount({
  qty,
  unit,
  units,
  onQty,
  onUnit,
}: {
  qty: string;
  unit: string;
  units: string[];
  onQty: (value: string) => void;
  onUnit: (value: string) => void;
}) {
  const { d: dict } = useT();
  const d = dict.menu.editor;
  const UNIT_LABEL: Record<string, string> = d.units;
  const shown = units.includes(unit) ? units : [unit, ...units];
  return (
    <label className="flex flex-wrap items-center gap-1">
      {d.picker.recipeUses}
      <input
        value={qty}
        onChange={(event) => onQty(event.target.value)}
        className="w-16 rounded-md border border-[#d5dae3] bg-white px-2 py-1 text-right"
      />
      <select
        value={unit}
        onChange={(event) => onUnit(event.target.value)}
        className="rounded-md border border-[#d5dae3] bg-white px-1 py-1"
      >
        {shown.map((u) => (
          <option key={u} value={u}>
            {UNIT_LABEL[u] ?? u}
          </option>
        ))}
      </select>
    </label>
  );
}
