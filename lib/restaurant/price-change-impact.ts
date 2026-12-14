// lib/restaurant/price-change-impact.ts
//
// What an ingredient's price change did to each dish that uses it: the change
// in the dish's cost and its margin before → after. Pure: no React, no I/O.
// It reads the dish economics the Ingredientes page already loads and never
// changes a stored cost.
//
// For a price P0 → P1 (same price unit) the ratio is r = P0 / P1. A recipe
// line costed from the ingredient's price record cost `amount × r` before, so
// its change is `amount × (1 − r)`. Scaling the line's current amount keeps
// whatever yield / merma the costing applied and needs no new conversion.

import { convertUnitStr } from "@/lib/restaurant/units";
import type { PrepDef } from "@/lib/restaurant/merma-visibility";
import type {
  DishEconomics,
  DishLineEconomics,
} from "@/lib/restaurant/costing/dish-economics";

/** Why a dish has no computed change: shown as «—» with a tooltip. */
export type ImpactUnknownReason = "prep" | "excel" | "pending";

export interface DishPriceImpact {
  odooProductId: number;
  /** Change in the dish's cost caused by the price change (+ = dearer); null = unknown. */
  costChange: number | null;
  /** Set when costChange is null. */
  unknownReason: ImpactUnknownReason | null;
  /** Margin % before the change and now; null = unknown (never 0). */
  marginBefore: number | null;
  marginAfter: number | null;
}

type Line = Pick<
  DishLineEconomics,
  | "kind"
  | "ingredient_id"
  | "component_id"
  | "qty"
  | "unit"
  | "amount"
  | "own_cost"
>;

/** A preparation's batch output share: qty (in the output's unit) ÷ output. */
function share(
  qty: number | null,
  unit: string | null,
  def: Pick<PrepDef, "outputQty" | "outputUnit">
): number | null {
  if (!qty || !(qty > 0) || !def.outputQty || !(def.outputQty > 0)) return null;
  if (!unit || !def.outputUnit) return null;
  const c = convertUnitStr(qty, unit, def.outputUnit);
  return c.ok ? c.value / def.outputQty : null;
}

/**
 * What the ingredient costs inside ONE batch of a preparation at the current
 * price (quantity × price, own lines plus nested preparations by batch share).
 * Null when any share or unit conversion cannot be computed. Zero when the
 * preparation does not reach the ingredient.
 */
function batchCost(
  ingredientId: string,
  prepId: string,
  defs: Readonly<Record<string, PrepDef>>,
  price: number,
  priceUnit: string,
  seen: ReadonlySet<string>
): number | null {
  const def = defs[prepId];
  if (!def || seen.has(prepId)) return null;
  const next = new Set(seen).add(prepId);
  let total = 0;
  for (const line of def.lines) {
    if (line.kind === "ingredient") {
      if (line.ingredientId !== ingredientId) continue;
      if (!line.qty || !(line.qty > 0) || !line.unit) return null;
      const c = convertUnitStr(line.qty, line.unit, priceUnit);
      if (!c.ok) return null;
      total += c.value * price;
    } else {
      const child = defs[line.componentId];
      if (!child) continue;
      const inner = batchCost(
        ingredientId,
        line.componentId,
        defs,
        price,
        priceUnit,
        next
      );
      if (inner === null) return null;
      if (inner === 0) continue;
      const s = share(line.qty, line.unit, child);
      if (s === null) return null;
      total += inner * s;
    }
  }
  return total;
}

/** Does this preparation (or one below it) use the ingredient? */
function reaches(
  ingredientId: string,
  prepId: string,
  defs: Readonly<Record<string, PrepDef>>,
  seen: Set<string>
): boolean {
  if (seen.has(prepId)) return false;
  seen.add(prepId);
  const def = defs[prepId];
  if (!def) return false;
  return def.lines.some((l) =>
    l.kind === "ingredient"
      ? l.ingredientId === ingredientId
      : reaches(ingredientId, l.componentId, defs, seen)
  );
}

function margin(price: number | null, cost: number | null): number | null {
  if (price === null || !(price > 0) || cost === null) return null;
  return ((price - cost) / price) * 100;
}

export type DishInput = Pick<
  DishEconomics,
  "odoo_product_id" | "unit_cost" | "avg_net_price"
> & { lines: readonly Line[] };

/**
 * The impact of the ingredient's price change on every dish that uses it, the
 * biggest absolute cost change first (unknown ones last). Empty when the price
 * did not change or is unusable.
 */
export function priceChangeImpact(input: {
  ingredientId: string;
  price: number | null;
  previousPrice: number | null;
  priceUnit: string | null;
  dishes: readonly DishInput[];
  prepDefs: Readonly<Record<string, PrepDef>>;
}): DishPriceImpact[] {
  const { price, previousPrice, priceUnit } = input;
  if (
    price === null ||
    previousPrice === null ||
    !priceUnit ||
    !(price > 0) ||
    !(previousPrice > 0) ||
    price === previousPrice
  )
    return [];
  const ratio = previousPrice / price;
  const out: DishPriceImpact[] = [];

  for (const dish of input.dishes) {
    let change = 0;
    let used = false;
    let unknown: ImpactUnknownReason | null = null;
    for (const line of dish.lines) {
      if (
        line.kind === "ingredient" &&
        line.ingredient_id === input.ingredientId
      ) {
        used = true;
        if (line.own_cost) unknown ??= "excel";
        else if (line.amount === null) unknown ??= "pending";
        else change += line.amount * (1 - ratio);
      } else if (line.kind === "component" && line.component_id) {
        if (
          !reaches(
            input.ingredientId,
            line.component_id,
            input.prepDefs,
            new Set()
          )
        )
          continue;
        used = true;
        if (line.own_cost) {
          unknown ??= "excel";
          continue;
        }
        const def = input.prepDefs[line.component_id];
        const batch = batchCost(
          input.ingredientId,
          line.component_id,
          input.prepDefs,
          price,
          priceUnit,
          new Set()
        );
        const s = def ? share(line.qty, line.unit, def) : null;
        if (batch === null || s === null) unknown ??= "prep";
        else change += batch * s * (1 - ratio);
      }
    }
    if (!used) continue;
    const known = unknown === null;
    const after = dish.unit_cost;
    const before = known && after !== null ? after - change : null;
    out.push({
      odooProductId: dish.odoo_product_id,
      costChange: known ? change : null,
      unknownReason: unknown,
      marginBefore: known ? margin(dish.avg_net_price, before) : null,
      marginAfter: known ? margin(dish.avg_net_price, after) : null,
    });
  }
  return out.sort(
    (a, b) =>
      (b.costChange === null ? -1 : Math.abs(b.costChange)) -
      (a.costChange === null ? -1 : Math.abs(a.costChange))
  );
}
