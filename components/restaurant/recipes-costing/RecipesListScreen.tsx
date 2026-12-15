"use client";

// Menú › Platos for a company with no POS product (A2): every recipe the
// company has, with or without a POS link, and the recipe editor in a side
// panel over the list. All numbers come from the A1 API (the server loads the
// first read; saving or approving re-reads it through notifyRecipesChanged).
// Filters, search, page and the open recipe live in the URL.

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Info,
  Plug,
  Search,
  Upload,
  X,
} from "lucide-react";
import { fmt } from "@/lib/i18n";
import { useT } from "@/lib/i18n/client";
import { localeFor, type PreferredLanguage } from "@/lib/restaurant/language";
import { costsTabHref } from "@/lib/restaurant/costs-tabs";
import { COSTS_FILE_ANCHOR } from "@/lib/restaurant/costs-picker";
import { formatMoneyEs } from "@/lib/restaurant/recipe-costing/format";
import {
  filterRecipes,
  recipesListLayout,
  type RecipeEstado,
  type RecipeListCounts,
  type RecipeListRow,
} from "@/lib/restaurant/recipe-costing/recipes-list";
import {
  notifyRecipesChanged,
  subscribeRecipesChanged,
} from "@/lib/restaurant/recipe-costing/recipes-list-cache";
import type { EditorState } from "@/lib/restaurant/recipe-costing/editor-service";
import type { RecipesScreenData } from "@/lib/restaurant/recipe-costing/recipes-list-server";
import { ListDetailSkeleton } from "@/components/restaurant/menu/ListDetailSkeleton";
import { RecipeLinesEditor } from "./RecipeLinesEditor";
import { EmptyActionLink } from "@/components/restaurant/shell/EmptyActionLink";

export const RECIPES_PAGE_SIZE = 15;
const ESTADOS: readonly RecipeEstado[] = [
  "borrador",
  "en_revision",
  "aprobada",
];

/** What the URL says: ?estado=&sin_precio=1&sin_vincular=1&q=&p=&receta= */
export interface RecipesUrlState {
  estado: RecipeEstado | null;
  sinPrecio: boolean;
  sinCosto: boolean;
  sinVincular: boolean;
  q: string;
  page: number;
  receta: string | null;
}

export function parseRecipesUrl(params: URLSearchParams): RecipesUrlState {
  const estado = params.get("estado");
  const page = Number(params.get("p"));
  return {
    estado: ESTADOS.find((e) => e === estado) ?? null,
    sinPrecio: params.get("sin_precio") === "1",
    sinCosto: params.get("sin_costo") === "1",
    sinVincular: params.get("sin_vincular") === "1",
    q: params.get("q") ?? "",
    page: Number.isInteger(page) && page > 1 ? page : 1,
    receta: params.get("receta") || null,
  };
}

/** Writes the state onto the current query string (other params are kept). */
export function recipesUrl(
  pathname: string,
  current: URLSearchParams,
  next: Partial<RecipesUrlState>
): string {
  const merged = { ...parseRecipesUrl(current), ...next };
  const p = new URLSearchParams(current.toString());
  for (const k of [
    "estado",
    "sin_precio",
    "sin_costo",
    "sin_vincular",
    "q",
    "p",
    "receta",
  ])
    p.delete(k);
  if (merged.estado) p.set("estado", merged.estado);
  if (merged.sinPrecio) p.set("sin_precio", "1");
  if (merged.sinCosto) p.set("sin_costo", "1");
  if (merged.sinVincular) p.set("sin_vincular", "1");
  if (merged.q.trim()) p.set("q", merged.q.trim());
  if (merged.page > 1) p.set("p", String(merged.page));
  if (merged.receta) p.set("receta", merged.receta);
  const qs = p.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

const MAX_NAMES = 2;

function listNames(names: readonly string[], t: { moreNames: string }): string {
  const shown = names.slice(0, MAX_NAMES).join(", ");
  const more = names.length - MAX_NAMES;
  return more > 0 ? `${shown} ${fmt(t.moreNames, { n: more })}` : shown;
}

/** One grey line under the «—» saying why the dish has no cost. */
function CostIssueLine({
  issue,
  t,
}: {
  issue: { missing_price: string[]; unit: string[] };
  t: {
    missingPrice: string;
    unitMismatch: string;
    moreNames: string;
  };
}) {
  const parts: string[] = [];
  const full: string[] = [];
  if (issue.missing_price.length > 0) {
    parts.push(
      fmt(t.missingPrice, { names: listNames(issue.missing_price, t) })
    );
    full.push(fmt(t.missingPrice, { names: issue.missing_price.join(", ") }));
  }
  if (issue.unit.length > 0) {
    parts.push(fmt(t.unitMismatch, { names: listNames(issue.unit, t) }));
    full.push(fmt(t.unitMismatch, { names: issue.unit.join(", ") }));
  }
  if (parts.length === 0) return null;
  return (
    <div
      title={full.join(" · ")}
      className="ml-auto max-w-[260px] truncate text-[11px] leading-tight font-normal text-[#9aa3b5]"
    >
      {parts.join(" · ")}
    </div>
  );
}

/** Tailwind classes for the server's `margin_tone`. */
const MARGIN_TONE = {
  positive: "text-[#1d7a45]",
  negative: "text-[#c03535]",
  none: "text-[#9aa3b5]",
} as const;

const ESTADO_STYLE: Record<RecipeEstado, { badge: string; dot: string }> = {
  borrador: { badge: "bg-[#f1f3f7] text-[#4d5566]", dot: "bg-[#9aa3b5]" },
  en_revision: { badge: "bg-[#fdf3d8] text-[#8a6210]", dot: "bg-[#e0a92a]" },
  aprobada: { badge: "bg-[#dcf5e6] text-[#1d7a45]", dot: "bg-[#2fa864]" },
};

export function RecipesListScreen({
  initial,
  currency,
  locationId,
}: {
  /** Null: the first read failed (the screen shows the error and «Reintentar»). */
  initial: RecipesScreenData | null;
  currency: string;
  locationId: string | null;
}) {
  const { d, lang } = useT();
  const t = d.menu.screens.recipesScreen;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const url = useMemo(() => parseRecipesUrl(searchParams), [searchParams]);

  const [data, setData] = useState<RecipesScreenData | null>(initial);
  const [failed, setFailed] = useState(initial === null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = locationId
        ? `?location_id=${encodeURIComponent(locationId)}`
        : "";
      const res = await fetch(`/api/restaurant/recipes/list${qs}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as {
        rows: RecipeListRow[];
        counts: RecipeListCounts;
        pos_link_count?: unknown;
      };
      setData((prev) => ({
        posLinkCount: prev?.posLinkCount ?? 1,
        canSeeMoney: prev?.canSeeMoney ?? true,
        canApprove: prev?.canApprove ?? false,
        canEdit: prev?.canEdit ?? false,
        ...prev,
        rows: json.rows,
        counts: json.counts,
        // A missing field never flips the layout: keep what we had.
        ...(typeof json.pos_link_count === "number"
          ? { posLinkCount: json.pos_link_count }
          : {}),
      }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [locationId]);

  // A recipe was saved or approved: read the list again (no page reload).
  useEffect(() => subscribeRecipesChanged(() => void load()), [load]);

  async function retry() {
    setLoading(true);
    await load();
    setLoading(false);
  }

  const go = useCallback(
    (next: Partial<RecipesUrlState>, mode: "push" | "replace" = "replace") => {
      const href = recipesUrl(pathname, searchParams, next);
      if (mode === "push") router.push(href, { scroll: false });
      else router.replace(href, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  // Search is typed locally and written to the URL after a short pause.
  const [q, setQ] = useState(url.q);
  const lastUrlQ = useRef(url.q);
  useEffect(() => {
    if (url.q !== lastUrlQ.current) {
      lastUrlQ.current = url.q;
      setQ(url.q);
    }
  }, [url.q]);
  useEffect(() => {
    if (q === lastUrlQ.current) return;
    const timer = setTimeout(() => {
      lastUrlQ.current = q;
      go({ q, page: 1 });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, go]);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const counts = data?.counts;
  const money = data?.canSeeMoney ?? true;
  // Old data without the field: the safe default is today's layout (POS shown).
  const posLinkCount =
    typeof data?.posLinkCount === "number" ? data.posLinkCount : 1;
  const layout = useMemo(
    () => recipesListLayout(rows, posLinkCount),
    [rows, posLinkCount]
  );
  const filtered = useMemo(
    () =>
      filterRecipes(rows, {
        estado: url.estado,
        sinPrecio: url.sinPrecio,
        sinCosto: url.sinCosto && money,
        sinVincular: url.sinVincular && layout.showPos,
        q: url.q || null,
      }),
    [
      rows,
      url.estado,
      url.sinPrecio,
      url.sinCosto,
      url.sinVincular,
      url.q,
      money,
      layout.showPos,
    ]
  );
  const pages = Math.max(1, Math.ceil(filtered.length / RECIPES_PAGE_SIZE));
  const page = Math.min(url.page, pages);
  const shown = filtered.slice(
    (page - 1) * RECIPES_PAGE_SIZE,
    page * RECIPES_PAGE_SIZE
  );
  const fmtMoney = (n: number) =>
    formatMoneyEs(n, currency, { decimals: 2 }, lang);

  const openRow = url.receta
    ? (rows.find((r) => r.menu_item_id === url.receta) ?? null)
    : null;
  const firstDraft = filtered.find((r) => r.estado === "borrador") ?? null;

  const uploadHref = costsTabHref("precios", {}, COSTS_FILE_ANCHOR);

  if (loading) return <ListDetailSkeleton />;
  if (failed || !data || !counts) {
    return (
      <div role="alert" className="py-6 text-sm text-[#5b6476]">
        <p>{t.loadError}</p>
        <button
          type="button"
          onClick={() => void retry()}
          className="mt-2 rounded-lg border border-[#d9deea] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#1b40c8]"
        >
          {t.retry}
        </button>
      </div>
    );
  }

  const uploadButton = (
    <EmptyActionLink
      href={uploadHref}
      opensCostsPicker
      className="inline-flex items-center gap-2 rounded-lg border border-[#d9deea] bg-white px-3.5 py-2 text-[13px] font-semibold text-[#151c2c] hover:bg-[#f6f8fc]"
    >
      <Upload className="h-3.5 w-3.5" aria-hidden />
      {t.upload}
    </EmptyActionLink>
  );

  if (counts.total === 0) {
    return (
      <section className="py-6" data-testid="recipes-empty">
        <h2 className="text-lg font-bold text-[#151c2c]">{t.title}</h2>
        <p className="mt-2 text-sm text-[#5b6476]">{t.empty}</p>
        <div className="mt-3">{uploadButton}</div>
      </section>
    );
  }

  const chip = (
    label: string,
    count: number,
    active: boolean,
    onClick: () => void
  ) => (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold ${
        active
          ? "border-[#1b40c8] bg-[#1b40c8] text-white"
          : "border-[#d9deea] bg-white text-[#151c2c] hover:bg-[#f6f8fc]"
      }`}
    >
      {label}
      <span className={active ? "text-white/80" : "text-[#8a93a6]"}>
        {count}
      </span>
    </button>
  );

  const fileDate = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(localeFor(lang), {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        })
      : null;

  return (
    <section data-testid="recipes-list" className="w-full">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#151c2c]">{t.title}</h2>
          <p className="mt-1 text-sm text-[#5b6476]">
            <strong className="font-semibold text-[#151c2c]">
              {fmt(t.subtitleBold, { n: counts.total })}
              {layout.sharedSource
                ? ` · ${layout.sharedSource.filename}${
                    fileDate(layout.sharedSource.imported_at)
                      ? ` · ${fileDate(layout.sharedSource.imported_at)}`
                      : ""
                  }`
                : ""}
            </strong>
            {" · "}
            {t.subtitleRest}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {uploadButton}
          {firstDraft ? (
            <button
              type="button"
              onClick={() => go({ receta: firstDraft.menu_item_id }, "push")}
              className="rounded-lg bg-[#1b40c8] px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-[#1735a8]"
            >
              {t.reviewDrafts}
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#dbe4ff] bg-[#eef3ff] px-3.5 py-2.5 text-[13px] text-[#27324f]">
        <span className="flex items-center gap-2">
          <Info className="h-4 w-4 text-[#1b40c8]" aria-hidden />
          {t.banner}
        </span>
        <Link
          href="/dashboard/restaurant/connect-data"
          className="shrink-0 font-semibold text-[#1b40c8] hover:underline"
        >
          {t.bannerLink}
        </Link>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label={t.filtersLabel}
          className="flex flex-wrap items-center gap-2"
        >
          {chip(t.fAll, counts.total, url.estado === null, () =>
            go({ estado: null, page: 1 })
          )}
          {chip(t.fBorrador, counts.borrador, url.estado === "borrador", () =>
            go({ estado: "borrador", page: 1 })
          )}
          {chip(
            t.fEnRevision,
            counts.en_revision,
            url.estado === "en_revision",
            () => go({ estado: "en_revision", page: 1 })
          )}
          {chip(t.fAprobada, counts.aprobada, url.estado === "aprobada", () =>
            go({ estado: "aprobada", page: 1 })
          )}
          <span className="mx-1 h-5 w-px bg-[#d9deea]" aria-hidden />
          {chip(t.fSinPrecio, counts.sin_precio, url.sinPrecio, () =>
            go({ sinPrecio: !url.sinPrecio, page: 1 })
          )}
          {money && counts.sin_costo > 0
            ? chip(t.fSinCosto, counts.sin_costo, url.sinCosto, () =>
                go({ sinCosto: !url.sinCosto, page: 1 })
              )
            : null}
          {layout.showPos
            ? chip(t.fSinVincular, counts.sin_vincular, url.sinVincular, () =>
                go({ sinVincular: !url.sinVincular, page: 1 })
              )
            : null}
        </div>
        <label className="relative">
          <span className="sr-only">{t.search}</span>
          <Search
            className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-[#8a93a6]"
            aria-hidden
          />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t.search}
            className="w-64 rounded-lg border border-[#d9deea] bg-white py-2 pr-3 pl-8 text-[13px] text-[#151c2c] outline-none focus:border-[#1b40c8]"
          />
        </label>
      </div>

      <div className="mt-3 overflow-hidden rounded-xl border border-[#e3e7f0] bg-white">
        {filtered.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-[#5b6476]">
            <p>{t.noMatch}</p>
            <button
              type="button"
              onClick={() => {
                setQ("");
                go({
                  estado: null,
                  sinPrecio: false,
                  sinCosto: false,
                  sinVincular: false,
                  q: "",
                  page: 1,
                });
              }}
              className="mt-1 font-semibold text-[#1b40c8] hover:underline"
            >
              {t.viewAll}
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px] border-collapse text-[13px]">
              <thead>
                <tr className="bg-[#f4f6fb] text-left text-[12px] font-semibold text-[#3a4768]">
                  <th className="px-3 py-2.5">{t.colName}</th>
                  <th className="px-3 py-2.5">{t.colEstado}</th>
                  <th className="px-3 py-2.5 text-right">{t.colCost}</th>
                  <th className="px-3 py-2.5 text-right">{t.colPrice}</th>
                  <th className="px-3 py-2.5 text-right">{t.colMargin}</th>
                  <th className="px-3 py-2.5 text-right">{t.colIngredients}</th>
                  {layout.showSource ? (
                    <th className="px-3 py-2.5">{t.colSource}</th>
                  ) : null}
                  {layout.showPos ? (
                    <th className="px-3 py-2.5">{t.colPos}</th>
                  ) : null}
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const open = row.menu_item_id === url.receta;
                  const date = fileDate(row.source.imported_at);
                  return (
                    <tr
                      key={row.menu_item_id}
                      tabIndex={0}
                      data-testid="recipe-row"
                      aria-selected={open}
                      onClick={() => go({ receta: row.menu_item_id }, "push")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          go({ receta: row.menu_item_id }, "push");
                        }
                      }}
                      className={`h-[42px] cursor-pointer border-t border-[#eef0f6] hover:bg-[#f6f8fc] focus:bg-[#f6f8fc] focus:outline-none ${
                        open
                          ? "bg-[#e9efff] shadow-[inset_3px_0_0_#1b40c8]"
                          : ""
                      }`}
                    >
                      <td
                        title={row.name}
                        className="max-w-[260px] truncate px-3 font-semibold text-[#151c2c]"
                      >
                        {row.name}
                      </td>
                      <td className="px-3">
                        <EstadoBadge estado={row.estado} />
                      </td>
                      <td className="px-3 text-right tabular-nums">
                        {money && row.cost_per_portion !== null ? (
                          fmtMoney(row.cost_per_portion)
                        ) : (
                          <>
                            {t.noValue}
                            {money && row.cost_issue ? (
                              <CostIssueLine issue={row.cost_issue} t={t} />
                            ) : null}
                          </>
                        )}
                      </td>
                      <td className="px-3 text-right tabular-nums">
                        {!money ? (
                          t.noValue
                        ) : row.selling_price !== null ? (
                          fmtMoney(row.selling_price)
                        ) : (
                          <span className="text-[#9aa3b5]">{t.noPrice}</span>
                        )}
                      </td>
                      <td className="px-3 text-right tabular-nums">
                        {money && row.margin_pct !== null ? (
                          <span className={MARGIN_TONE[row.margin_tone]}>
                            {pct(row.margin_pct, lang)}
                          </span>
                        ) : (
                          <span className="text-[#9aa3b5]">{t.noValue}</span>
                        )}
                      </td>
                      <td className="px-3 text-right tabular-nums">
                        {row.ingredient_count}
                      </td>
                      {layout.showSource ? (
                        <td className="px-3 leading-tight">
                          {row.source.filename ? (
                            <>
                              <div className="text-[12.5px] text-[#151c2c]">
                                {row.source.filename}
                              </div>
                              {date ? (
                                <div className="text-[11px] text-[#8a93a6]">
                                  {date}
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-[#9aa3b5]">{t.noValue}</span>
                          )}
                        </td>
                      ) : null}
                      {layout.showPos ? (
                        <td className="px-3">
                          <PosStatus
                            linked={row.pos.state === "vinculado"}
                            t={t}
                          />
                        </td>
                      ) : null}
                      <td className="pr-2 text-[#9aa3b5]">
                        <ChevronRight className="h-4 w-4" aria-hidden />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between border-t border-[#eef0f6] px-4 py-2.5 text-[12.5px] text-[#5b6476]">
          <span>
            {fmt(t.footer, {
              x: shown.length,
              n: filtered.length,
              cur: currency,
            })}
          </span>
          {pages > 1 ? (
            <nav className="flex items-center gap-1" aria-label={t.colName}>
              <PageButton
                label={t.pagePrev}
                disabled={page <= 1}
                onClick={() => go({ page: page - 1 })}
              >
                ‹
              </PageButton>
              {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                <PageButton
                  key={n}
                  label={fmt(t.page, { n })}
                  current={n === page}
                  onClick={() => go({ page: n })}
                >
                  {n}
                </PageButton>
              ))}
              <PageButton
                label={t.pageNext}
                disabled={page >= pages}
                onClick={() => go({ page: page + 1 })}
              >
                ›
              </PageButton>
            </nav>
          ) : null}
        </div>
      </div>

      {url.receta ? (
        <RecipePanel
          key={url.receta}
          menuItemId={url.receta}
          row={openRow}
          list={
            filtered.some((r) => r.menu_item_id === url.receta)
              ? filtered
              : rows
          }
          data={data}
          currency={currency}
          onGo={(id) => go({ receta: id })}
          onClose={() => go({ receta: null })}
        />
      ) : null}
    </section>
  );
}

function pct(n: number, lang: PreferredLanguage): string {
  return `${new Intl.NumberFormat(localeFor(lang), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(n)}%`;
}

function EstadoBadge({ estado }: { estado: RecipeEstado }) {
  const { d } = useT();
  const t = d.menu.screens.recipesScreen;
  const style = ESTADO_STYLE[estado];
  const label =
    estado === "borrador"
      ? t.fBorrador
      : estado === "en_revision"
        ? t.fEnRevision
        : t.fAprobada;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-semibold whitespace-nowrap ${style.badge}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden />
      {label}
    </span>
  );
}

function PosStatus({
  linked,
  t,
}: {
  linked: boolean;
  t: { linked: string; unlinked: string };
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 ${
        linked ? "text-[#151c2c]" : "text-[#8a93a6]"
      }`}
    >
      <Plug className="h-3.5 w-3.5" aria-hidden />
      {linked ? t.linked : t.unlinked}
    </span>
  );
}

function PageButton({
  children,
  label,
  onClick,
  disabled,
  current,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  current?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={current ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={`h-7 min-w-7 rounded-md border px-2 text-[12.5px] disabled:opacity-40 ${
        current
          ? "border-[#bcc9f5] bg-[#e9efff] font-semibold text-[#1b40c8]"
          : "border-[#d9deea] bg-white text-[#151c2c]"
      }`}
    >
      {children}
    </button>
  );
}

function RecipePanel({
  menuItemId,
  row,
  list,
  data,
  currency,
  onGo,
  onClose,
}: {
  menuItemId: string;
  row: RecipeListRow | null;
  list: RecipeListRow[];
  data: RecipesScreenData;
  currency: string;
  onGo: (menuItemId: string) => void;
  onClose: () => void;
}) {
  const { d, lang } = useT();
  const t = d.menu.screens.recipesScreen;
  const money = data.canSeeMoney;
  const fmtMoney = (n: number) =>
    formatMoneyEs(n, currency, { decimals: 2 }, lang);
  const index = list.findIndex((r) => r.menu_item_id === menuItemId);
  const prev = index > 0 ? list[index - 1] : null;
  const next = index >= 0 && index < list.length - 1 ? list[index + 1] : null;

  const [state, setState] = useState<EditorState | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const leave = useCallback(
    (action: () => void) => {
      if (dirty && !window.confirm(t.unsaved)) return;
      action();
    },
    [dirty, t.unsaved]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (e.key === "Escape") {
        e.preventDefault();
        leave(onClose);
      } else if (!typing && e.key === "ArrowDown" && next) {
        e.preventDefault();
        leave(() => onGo(next.menu_item_id));
      } else if (!typing && e.key === "ArrowUp" && prev) {
        e.preventDefault();
        leave(() => onGo(prev.menu_item_id));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leave, onClose, onGo, next, prev]);

  const estado = row?.estado ?? null;
  const price = row?.selling_price ?? null;
  const cost = row?.cost_per_portion ?? null;
  const date = row?.source.imported_at
    ? new Date(row.source.imported_at).toLocaleDateString(localeFor(lang), {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : null;
  const k = row?.ingredient_count ?? 0;

  async function approve() {
    if (!state?.version_id || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/restaurant/recipes/plato/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          menu_item_id: menuItemId,
          recipe_version_id: state.version_id,
        }),
      });
      const json = (await res.json()) as { error?: string; recipe?: string };
      if (!res.ok) {
        setError(json.error ?? t.loadError);
        return;
      }
      setMessage(json.recipe === "enviada" ? t.submitted : t.approved);
      setReloadKey((n) => n + 1);
      notifyRecipesChanged();
    } catch {
      setError(t.loadError);
    } finally {
      setBusy(false);
    }
  }

  function save() {
    // Quantities are saved when the field is left: leaving it saves.
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  const canAct = estado !== "aprobada" && (data.canApprove || data.canEdit);

  return (
    <>
      <div
        data-testid="panel-dim"
        className="fixed inset-0 z-40 bg-[rgba(21,28,44,.16)]"
        onClick={() => leave(onClose)}
        aria-hidden
      />
      <aside
        role="dialog"
        aria-label={t.panelLabel}
        data-testid="recipe-panel"
        className="fixed top-0 right-0 z-50 flex h-full w-full flex-col border-l border-[#e3e7f0] bg-white shadow-[-8px_0_24px_rgba(21,28,44,.12)] lg:w-[580px]"
      >
        <div className="flex items-center justify-between px-6 pt-5">
          <span className="text-[12.5px] text-[#5b6476]">
            {index >= 0 ? fmt(t.crumb, { i: index + 1, n: list.length }) : ""}
          </span>
          <div className="flex items-center gap-1.5">
            <SquareButton
              label={t.prev}
              disabled={!prev}
              onClick={() => prev && leave(() => onGo(prev.menu_item_id))}
            >
              <ChevronUp className="h-4 w-4" aria-hidden />
            </SquareButton>
            <SquareButton
              label={t.next}
              disabled={!next}
              onClick={() => next && leave(() => onGo(next.menu_item_id))}
            >
              <ChevronDown className="h-4 w-4" aria-hidden />
            </SquareButton>
            <SquareButton label={t.close} onClick={() => leave(onClose)}>
              <X className="h-4 w-4" aria-hidden />
            </SquareButton>
          </div>
        </div>

        <div
          ref={bodyRef}
          className="flex-1 overflow-y-auto px-6 pb-4"
          onInput={() => setDirty(true)}
        >
          <h3 className="mt-2 text-[22px] font-bold text-[#151c2c]">
            {row?.name ?? ""}
          </h3>
          {row ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-[#5b6476]">
              <EstadoBadge estado={row.estado} />
              {row.source.filename ? (
                <span>
                  {fmt(t.importedFrom, {
                    file: row.source.filename,
                    date: date ?? "",
                  }).replace(/ · $/, "")}
                </span>
              ) : null}
              <PosStatus linked={row.pos.state === "vinculado"} t={t} />
            </div>
          ) : null}

          <div className="mt-4 grid grid-cols-3 gap-3">
            <Card title={t.costCard}>
              <div className="text-[22px] font-bold text-[#151c2c]">
                {money && cost !== null ? fmtMoney(cost) : t.noValue}
              </div>
              <div className="text-[12px] text-[#8a93a6]">
                {k === 1
                  ? t.ingredientsCountOne
                  : fmt(t.ingredientsCount, { k })}
              </div>
            </Card>
            <Card title={t.priceCard}>
              <div className="text-[22px] font-bold text-[#151c2c]">
                {!money ? (
                  t.noValue
                ) : price !== null ? (
                  fmtMoney(price)
                ) : (
                  <span className="text-[#9aa3b5]">{t.noPrice}</span>
                )}
              </div>
              <div className="text-[12px] text-[#8a93a6]">{t.perPortion}</div>
            </Card>
            <Card title={t.marginCard}>
              <div
                className={`text-[22px] font-bold ${MARGIN_TONE[money && row ? row.margin_tone : "none"]}`}
              >
                {money && row?.margin_pct != null
                  ? pct(row.margin_pct, lang)
                  : t.noValue}
              </div>
              <div className="text-[12px] text-[#8a93a6]">
                {money && row?.margin_amount != null
                  ? fmt(t.marginAmount, {
                      amount: fmtMoney(row.margin_amount),
                    })
                  : ""}
              </div>
            </Card>
          </div>

          <h4 className="mt-5 text-[14px] font-bold text-[#151c2c]">
            {t.ingredientsSection}
          </h4>
          <div className="mt-2">
            <RecipeLinesEditor
              menuItemId={menuItemId}
              currency={currency}
              portionCostLabel={null}
              reloadKey={reloadKey}
              onEdited={() => setDirty(false)}
              onState={setState}
            />
          </div>

          {money && state?.total_cost != null ? (
            <div className="mt-3 flex items-center justify-between rounded-lg bg-[#eef3ff] px-4 py-3 text-[14px] font-bold text-[#151c2c]">
              <span>{t.totalCost}</span>
              <span>{fmtMoney(state.total_cost)}</span>
            </div>
          ) : null}
          <p className="mt-3 flex gap-2 text-[12px] text-[#8a93a6]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {t.note}
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-[12.5px] text-[#c03535]">
              {error}
            </p>
          ) : null}
          {message ? (
            <p role="status" className="mt-2 text-[12.5px] text-[#1d7a45]">
              {message}
            </p>
          ) : null}
        </div>

        {canAct ? (
          <div className="flex items-center gap-3 border-t border-[#e3e7f0] px-6 py-4">
            <button
              type="button"
              onClick={() => void approve()}
              disabled={busy || !state?.version_id}
              className="rounded-lg bg-[#1b40c8] px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-[#1735a8] disabled:opacity-50"
            >
              {data.canApprove ? t.approve : t.submit}
            </button>
            <button
              type="button"
              onClick={save}
              disabled={!dirty}
              className="rounded-lg border border-[#d9deea] bg-white px-4 py-2 text-[13.5px] font-semibold text-[#151c2c] disabled:opacity-50"
            >
              {t.save}
            </button>
          </div>
        ) : null}
      </aside>
    </>
  );
}

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-[#e3e7f0] bg-white p-3">
      <div className="min-h-[30px] text-[11.5px] leading-tight text-[#5b6476]">
        {title}
      </div>
      {children}
    </div>
  );
}

function SquareButton({
  children,
  label,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-md border border-[#d9deea] bg-white text-[#151c2c] hover:bg-[#f6f8fc] disabled:opacity-40"
    >
      {children}
    </button>
  );
}
