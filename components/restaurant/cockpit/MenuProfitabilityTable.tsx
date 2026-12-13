// components/restaurant/cockpit/MenuProfitabilityTable.tsx
//
// Compact, interactive menu profitability table.
//
// Status column is replaced with a small color-coded dot:
//   * green  → costing complete
//   * gray → missing setup (no recipe, missing cost, etc.)
//   * red    → costing blocked (unit mismatch, circular reference)
//
// Hovering or focusing the dot reveals the full explanation via a native
// title attribute — no popover library dependency. A small legend sits
// above the table.
//
// Filters: category dropdown, status filter, "only issues" toggle.
// Sort: click any sortable header to toggle asc/desc.

"use client";

import { useTableSort } from "@/components/restaurant/sort/use-table-sort";
import { sortRows } from "@/lib/restaurant/table-sort";
import { useMemo, useState } from "react";
import Link from "next/link";
import { dishHref } from "@/lib/restaurant/menu-links";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ArrowUpDown, ArrowDown, ArrowUp } from "lucide-react";
import type { MenuMarginRow } from "@/lib/restaurant/profitability-server";
import type { CostStatus } from "@/types/restaurant-costing";
import {
  RESTAURANT_COCKPIT_DEFAULT_LANGUAGE,
  localeFor,
  t,
  type PreferredLanguage,
} from "@/lib/restaurant/language";

// ---------------------------------------------------------------------------
// Status color mapping
// ---------------------------------------------------------------------------

type StatusTone = "green" | "gray" | "red";

const STATUS_TONE: Record<string, StatusTone> = {
  complete: "green",
  missing_recipe: "gray",
  missing_component_recipe: "gray",
  missing_input_cost: "gray",
  no_cost_entries: "gray",
  inactive_recipe: "gray",
  missing_unit_conversion: "red",
  circular_component_reference: "red",
  workbook_mismatch: "red",
};

const TONE_BG: Record<StatusTone, string> = {
  green: "bg-green-500",
  gray: "bg-gray-400",
  red: "bg-red-500",
};

const STATUS_LABEL: Record<string, string> = {
  complete: "Completo",
  missing_recipe: "Sin receta",
  missing_component_recipe: "Falta receta del componente",
  missing_input_cost: "Falta el costo del ingrediente",
  missing_unit_conversion: "Unidades que no coinciden",
  circular_component_reference: "Referencia circular",
  no_cost_entries: "Sin costos",
  inactive_recipe: "Receta inactiva",
  workbook_mismatch: "No cuadra con el Excel",
};

function buildStatusTitle(row: MenuMarginRow): string {
  const label = STATUS_LABEL[row.cost.status] ?? row.cost.status;
  // Prefer the engine's first issue message (which already includes the
  // recipe path), and fall back to the bare label.
  const detail = row.cost.issues[0]?.message;
  return detail ? `${label}: ${detail}` : label;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function makeFmt(currency: string, lang: PreferredLanguage) {
  const safe = /^[A-Z]{3}$/.test(currency) ? currency : "USD";
  const locale =
    lang === "de" ? localeFor(lang) : safe === "MXN" ? "es-MX" : "en-US";
  return {
    money: new Intl.NumberFormat(locale, {
      style: "currency",
      currency: safe,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }),
    money2: new Intl.NumberFormat(locale, {
      style: "currency",
      currency: safe,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    num: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
  };
}

function pct(n: number | null, digits = 1): string {
  return n !== null && Number.isFinite(n) ? n.toFixed(digits) + "%" : "—";
}

// ---------------------------------------------------------------------------
// Sort logic
// ---------------------------------------------------------------------------

type SortKey =
  | "name"
  | "revenue"
  | "units"
  | "price"
  | "cost"
  | "gp"
  | "gm"
  | "fc";

function sortValue(row: MenuMarginRow, key: SortKey): number | string | null {
  switch (key) {
    case "name":
      return row.name.toLowerCase();
    case "revenue":
      return row.revenue;
    case "units":
      return row.units_sold;
    case "price":
      return row.selling_price;
    case "cost":
      return row.cost.cost;
    case "gp":
      return row.estimated_gross_profit;
    case "gm":
      return row.cost.gross_margin_pct;
    case "fc":
      return row.cost.food_cost_pct;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function MenuProfitabilityTable({
  rows,
  currency,
  lang = RESTAURANT_COCKPIT_DEFAULT_LANGUAGE,
}: {
  rows: MenuMarginRow[];
  currency: string;
  lang?: PreferredLanguage;
}) {
  const fmt = makeFmt(currency, lang);

  const [category, setCategory] = useState<string>("__all__");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "complete" | "issues"
  >("all");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const { sort, toggle: toggleSort } = useTableSort("menu-rentabilidad", {
    key: "revenue",
    dir: "desc",
  });
  const sortKey = sort?.key;
  const sortDir = sort?.dir;

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.category) set.add(r.category);
    return Array.from(set).sort();
  }, [rows]);

  const filtered = useMemo(() => {
    const effectiveStatus = onlyIssues ? "issues" : statusFilter;
    const f = rows.filter((r) => {
      if (category !== "__all__" && r.category !== category) return false;
      const hasIssue = r.cost.status !== "complete";
      if (effectiveStatus === "complete" && hasIssue) return false;
      if (effectiveStatus === "issues" && !hasIssue) return false;
      return true;
    });
    return sortRows(f, sort, (r, k) => sortValue(r, k as SortKey));
  }, [rows, category, statusFilter, onlyIssues, sort]);

  const sortIcon = (k: SortKey) => {
    if (sortKey !== k) return <ArrowUpDown className="h-3 w-3 opacity-40" />;
    return sortDir === "desc" ? (
      <ArrowDown className="h-3 w-3" />
    ) : (
      <ArrowUp className="h-3 w-3" />
    );
  };

  // Issue count for the filter chip.
  const totalIssues = rows.filter((r) => r.cost.status !== "complete").length;

  return (
    <div className="space-y-3">
      {/* Filter bar + legend */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between flex-wrap">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              {t(lang, "Category", "Categoría", "Kategorie")}
            </span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="__all__">{t(lang, "All", "Todas", "Alle")}</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              {t(lang, "Status", "Estado", "Status")}
            </span>
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "all" | "complete" | "issues")
              }
              disabled={onlyIssues}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs disabled:opacity-50"
            >
              <option value="all">{t(lang, "All", "Todos", "Alle")}</option>
              <option value="complete">
                {t(lang, "Complete only", "Solo completos", "Nur vollständige")}
              </option>
              <option value="issues">
                {t(
                  lang,
                  "Issues only",
                  "Solo con problemas",
                  "Nur mit Problemen"
                )}
              </option>
            </select>
          </label>
          <Button
            size="sm"
            variant={onlyIssues ? "default" : "outline"}
            className="h-8 text-xs gap-1.5"
            onClick={() => setOnlyIssues((v) => !v)}
          >
            <Dot tone="gray" />
            {t(lang, "Only show issues", "Solo problemas", "Nur Probleme")}
            <span className="tabular-nums opacity-80">({totalIssues})</span>
          </Button>
        </div>
        <Legend lang={lang} />
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            {t(
              lang,
              "No menu items match the current filters.",
              "Ningún plato coincide con estos filtros.",
              "Kein Gericht passt zu den aktuellen Filtern."
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40">
                  <tr className="text-left text-xs text-muted-foreground">
                    <SortableTh
                      active={sortKey === "name"}
                      onClick={() => toggleSort("name")}
                      icon={sortIcon("name")}
                    >
                      {t(lang, "Menu item", "Plato", "Gericht")}
                    </SortableTh>
                    <th className="px-3 py-3 font-medium">
                      {t(lang, "POS mapping", "Ligue del POS", "POS-Zuordnung")}
                    </th>
                    <SortableTh
                      active={sortKey === "units"}
                      onClick={() => toggleSort("units")}
                      icon={sortIcon("units")}
                      align="right"
                    >
                      {t(lang, "Units", "Unidades", "Einheiten")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "revenue"}
                      onClick={() => toggleSort("revenue")}
                      icon={sortIcon("revenue")}
                      align="right"
                    >
                      {t(lang, "Revenue", "Ventas", "Umsatz")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "price"}
                      onClick={() => toggleSort("price")}
                      icon={sortIcon("price")}
                      align="right"
                    >
                      {t(lang, "Price", "Precio", "Preis")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "cost"}
                      onClick={() => toggleSort("cost")}
                      icon={sortIcon("cost")}
                      align="right"
                    >
                      {t(lang, "Est. cost", "Costo est.", "Gesch. Kosten")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "gp"}
                      onClick={() => toggleSort("gp")}
                      icon={sortIcon("gp")}
                      align="right"
                    >
                      {t(lang, "Gross profit", "Utilidad bruta", "Rohertrag")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "gm"}
                      onClick={() => toggleSort("gm")}
                      icon={sortIcon("gm")}
                      align="right"
                    >
                      {t(lang, "GM %", "Margen %", "Marge %")}
                    </SortableTh>
                    <SortableTh
                      active={sortKey === "fc"}
                      onClick={() => toggleSort("fc")}
                      icon={sortIcon("fc")}
                      align="right"
                    >
                      {t(lang, "FC %", "Costo %", "Wareneinsatz %")}
                    </SortableTh>
                    <th className="px-3 py-3 font-medium">
                      {t(lang, "Recipe", "Receta", "Rezept")}
                    </th>
                    <th
                      className="px-3 py-3 font-medium text-center w-10"
                      title={t(lang, "Status", "Estado", "Status")}
                    >
                      <span className="sr-only">
                        {t(lang, "Status", "Estado", "Status")}
                      </span>
                      <span aria-hidden>•</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, 100).map((r, i) => {
                    const tone = STATUS_TONE[r.cost.status] ?? "gray";
                    const showCostNumbers =
                      r.cost.status === "complete" && r.cost.cost !== null;
                    return (
                      <tr
                        key={`${r.menu_item_id}:${r.odoo_product_id ?? ""}`}
                        className={
                          (i % 2 === 1 ? "bg-muted/20" : "bg-background") +
                          " border-b border-border hover:bg-muted/30 align-middle"
                        }
                      >
                        <td className="px-3 py-2 font-medium">
                          <div>{r.name}</div>
                          {r.category && (
                            <div className="text-xs text-muted-foreground">
                              {r.category}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground max-w-[200px] truncate">
                          {r.raw_pos_names.length === 0 ? (
                            r.draft ? (
                              // A draft recipe (in review): display only,
                              // never counted in margins or totals.
                              <span
                                data-testid="draft-chip"
                                className="rounded-md bg-[#eef2fd] px-1.5 py-0.5 text-[12px] font-semibold text-[#1B40C8]"
                              >
                                {r.draft.state === "estimated" &&
                                r.draft.cost !== null
                                  ? t(
                                      lang,
                                      `Draft · estimated cost ${fmt.money2.format(r.draft.cost)}`,
                                      `Borrador · costo estimado ${fmt.money2.format(r.draft.cost)}`,
                                      `Entwurf · geschätzte Kosten ${fmt.money2.format(r.draft.cost)}`
                                    )
                                  : t(
                                      lang,
                                      "Draft · cost pending",
                                      "Borrador · costo pendiente",
                                      "Entwurf · Kosten ausstehend"
                                    )}
                              </span>
                            ) : (
                              // D2: the status chip, not a sentence.
                              <span className="rounded-md bg-[#f1f3f7] px-1.5 py-0.5 text-[12px] font-semibold text-[#5b6476]">
                                {t(
                                  lang,
                                  "No recipe",
                                  "Sin receta",
                                  "Kein Rezept"
                                )}
                              </span>
                            )
                          ) : r.raw_pos_names.length === 1 ? (
                            r.raw_pos_names[0]
                          ) : (
                            <>
                              {r.raw_pos_names[0]}
                              <span className="text-muted-foreground">
                                {" "}
                                +{r.raw_pos_names.length - 1}
                              </span>
                            </>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {fmt.num.format(r.units_sold)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {fmt.money.format(r.revenue)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {hasPrice(r) ? (
                            fmt.money2.format(r.selling_price!)
                          ) : (
                            // 0 or none = no menu price (never «$0.00»).
                            <span
                              data-testid="no-price"
                              className="text-gray-700 dark:text-gray-400"
                            >
                              {t(lang, "No price", "Sin precio", "Kein Preis")}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {showCostNumbers ? (
                            r.odoo_product_id != null ? (
                              <Link
                                href={dishHref(r.odoo_product_id)}
                                className="hover:underline"
                              >
                                {fmt.money2.format(r.cost.cost!)}
                              </Link>
                            ) : (
                              fmt.money2.format(r.cost.cost!)
                            )
                          ) : r.cost.status === "no_cost_entries" ? (
                            <span className="text-gray-700 dark:text-gray-400">
                              {t(lang, "No price", "Sin precio", "Kein Preis")}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {showCostNumbers &&
                          hasPrice(r) &&
                          r.estimated_gross_profit !== null
                            ? fmt.money.format(r.estimated_gross_profit)
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums font-medium">
                          {showCostNumbers && hasPrice(r)
                            ? pct(r.cost.gross_margin_pct)
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {showCostNumbers && hasPrice(r)
                            ? pct(r.cost.food_cost_pct)
                            : "—"}
                        </td>
                        <td className="px-3 py-2">
                          {r.odoo_product_id != null ? (
                            <Link
                              href={dishHref(r.odoo_product_id)}
                              className="text-xs font-medium text-[#1B40C8] hover:underline"
                            >
                              {r.cost.status === "missing_recipe"
                                ? t(
                                    lang,
                                    "Add recipe",
                                    "Agregar receta",
                                    "Rezept hinzufügen"
                                  )
                                : t(
                                    lang,
                                    "View recipe",
                                    "Ver receta",
                                    "Rezept ansehen"
                                  )}
                            </Link>
                          ) : (
                            // No POS product linked: there is no dish page to open.
                            <span className="text-xs text-[#8a92a3]">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <StatusDot
                            lang={lang}
                            tone={tone}
                            title={buildStatusTitle(r)}
                            status={r.cost.status}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filtered.length > 100 && (
              <p className="text-xs text-muted-foreground px-4 py-2 border-t">
                {t(
                  lang,
                  `Showing first 100 of ${filtered.length} matching items.`,
                  `Mostrando los primeros 100 de ${filtered.length} platos.`,
                  `Die ersten 100 von ${filtered.length} passenden Gerichten.`
                )}
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

/** A stored price of 0 (or none) means «Sin precio». */
function hasPrice(r: { selling_price: number | null }): boolean {
  return r.selling_price !== null && r.selling_price > 0;
}

function Dot({ tone }: { tone: StatusTone }) {
  return (
    <span
      className={`inline-block h-2 w-2 rounded-full ${TONE_BG[tone]}`}
      aria-hidden
    />
  );
}

function StatusDot({
  lang,
  tone,
  title,
  status,
}: {
  lang: PreferredLanguage;
  tone: StatusTone;
  title: string;
  status: CostStatus;
}) {
  return (
    <span
      className="inline-flex items-center justify-center group cursor-help"
      title={title}
      tabIndex={0}
      role="img"
      aria-label={`${t(lang, "Status", "Estado", "Status")}: ${STATUS_LABEL[status] ?? status}`}
    >
      <span
        className={`inline-block h-2.5 w-2.5 rounded-full ${TONE_BG[tone]} ring-2 ring-background group-hover:ring-muted transition-shadow`}
      />
    </span>
  );
}

function Legend({ lang }: { lang: PreferredLanguage }) {
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <Dot tone="green" /> {t(lang, "Complete", "Completo", "Vollständig")}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Dot tone="gray" />{" "}
        {t(lang, "Missing setup", "Falta configuración", "Einrichtung fehlt")}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Dot tone="red" />{" "}
        {t(
          lang,
          "Costing blocked",
          "Costeo bloqueado",
          "Kalkulation blockiert"
        )}
      </span>
      <span className="text-muted-foreground/70 hidden md:inline">
        ·{" "}
        {t(
          lang,
          "hover the dot for details",
          "pasa el mouse por el punto",
          "Mauszeiger auf den Punkt für Details"
        )}
      </span>
    </div>
  );
}

function SortableTh({
  children,
  onClick,
  active,
  icon,
  align = "left",
}: {
  children: React.ReactNode;
  onClick: () => void;
  active: boolean;
  icon: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className={`px-3 py-3 font-medium ${align === "right" ? "text-right" : ""}`}
    >
      <button
        type="button"
        onClick={onClick}
        className={
          "inline-flex items-center gap-1 hover:text-foreground transition-colors " +
          (active ? "text-foreground" : "")
        }
      >
        <span>{children}</span>
        {icon}
      </button>
    </th>
  );
}
