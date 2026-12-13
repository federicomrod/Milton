"use client";
// TEMPORARY (A1): unstyled test page, replaced by the A2 screen. Do not style.

import Link from "next/link";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { recipeHref } from "@/lib/restaurant/menu-links";
import { subscribeRecipesChanged } from "@/lib/restaurant/recipe-costing/recipes-list-cache";
import type {
  RecipeListCounts,
  RecipeListRow,
} from "@/lib/restaurant/recipe-costing/recipes-list";

type Estado = "" | "borrador" | "en_revision" | "aprobada";

export function RecipesListTemp() {
  const { d } = useT();
  const t = d.menu.editor.recipesList;
  const [rows, setRows] = useState<RecipeListRow[] | null>(null);
  const [counts, setCounts] = useState<RecipeListCounts | null>(null);
  const [estado, setEstado] = useState<Estado>("");
  const [sinPrecio, setSinPrecio] = useState(false);
  const [sinVincular, setSinVincular] = useState(false);
  const [q, setQ] = useState("");

  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const p = new URLSearchParams();
      if (estado) p.set("estado", estado);
      if (sinPrecio) p.set("sin_precio", "1");
      if (sinVincular) p.set("sin_vincular", "1");
      if (q.trim()) p.set("q", q.trim());
      const res = await fetch(`/api/restaurant/recipes/list?${p}`, {
        cache: "no-store",
      });
      if (!res.ok || cancelled) return;
      const json = (await res.json()) as {
        rows: RecipeListRow[];
        counts: RecipeListCounts;
      };
      if (cancelled) return;
      setRows(json.rows);
      setCounts(json.counts);
    })();
    return () => {
      cancelled = true;
    };
  }, [estado, sinPrecio, sinVincular, q, tick]);

  // A recipe was saved or approved somewhere: read the list again.
  useEffect(() => subscribeRecipesChanged(() => setTick((n) => n + 1)), []);

  return (
    <div>
      <h1>{t.title}</h1>
      <p>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t.search}
        />{" "}
        <select
          value={estado}
          onChange={(e) => setEstado(e.target.value as Estado)}
        >
          <option value="">{`${t.all} (${counts?.total ?? 0})`}</option>
          <option value="borrador">{`${t.borrador} (${counts?.borrador ?? 0})`}</option>
          <option value="en_revision">{`${t.en_revision} (${counts?.en_revision ?? 0})`}</option>
          <option value="aprobada">{`${t.aprobada} (${counts?.aprobada ?? 0})`}</option>
        </select>{" "}
        <label>
          <input
            type="checkbox"
            checked={sinPrecio}
            onChange={(e) => setSinPrecio(e.target.checked)}
          />
          {`${t.sinPrecio} (${counts?.sin_precio ?? 0})`}
        </label>{" "}
        <label>
          <input
            type="checkbox"
            checked={sinVincular}
            onChange={(e) => setSinVincular(e.target.checked)}
          />
          {`${t.sinVincular} (${counts?.sin_vincular ?? 0})`}
        </label>
      </p>
      {rows === null ? (
        <p>{t.loading}</p>
      ) : rows.length === 0 ? (
        <p>{t.none}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t.name}</th>
              <th>{t.status}</th>
              <th>{t.cost}</th>
              <th>{t.price}</th>
              <th>{t.margin}</th>
              <th>{t.lines}</th>
              <th>{t.source}</th>
              <th>{t.pos}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.menu_item_id}>
                <td>
                  <Link href={recipeHref(r.menu_item_id)}>{r.name}</Link>
                </td>
                <td>{t[r.estado]}</td>
                <td>{r.cost_per_portion ?? ""}</td>
                <td>{r.selling_price ?? t.sinPrecio}</td>
                <td>{r.margin_pct ?? ""}</td>
                <td>{r.ingredient_count}</td>
                <td>
                  {[r.source.filename, r.source.imported_at?.slice(0, 10)]
                    .filter(Boolean)
                    .join(" · ")}
                </td>
                <td>
                  {r.pos.state === "vinculado" ? t.linked : t.sinVincular}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
