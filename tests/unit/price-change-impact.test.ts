// #226: the dish cost / margin impact of an ingredient's price change.
// Synthetic data only.
import { describe, expect, it } from "vitest";
import {
  priceChangeImpact,
  type DishInput,
} from "@/lib/restaurant/price-change-impact";
import type { PrepDef } from "@/lib/restaurant/merma-visibility";

const ING = "ing-1";

const line = (over: Record<string, unknown> = {}) =>
  ({
    kind: "ingredient",
    ingredient_id: ING,
    component_id: null,
    qty: 1,
    unit: "kg",
    amount: 1,
    own_cost: false,
    ...over,
  }) as DishInput["lines"][number];

const dish = (
  id: number,
  lines: DishInput["lines"][number][],
  over: Partial<DishInput> = {}
): DishInput => ({
  odoo_product_id: id,
  unit_cost: 4,
  avg_net_price: 10,
  lines,
  ...over,
});

const run = (
  dishes: DishInput[],
  over: Partial<Parameters<typeof priceChangeImpact>[0]> = {},
  prepDefs: Record<string, PrepDef> = {}
) =>
  priceChangeImpact({
    ingredientId: ING,
    price: 12,
    previousPrice: 10,
    priceUnit: "kg",
    dishes,
    prepDefs,
    ...over,
  });

const prep = (
  id: string,
  lines: PrepDef["lines"],
  outputQty: number | null = 10,
  outputUnit: string | null = "kg"
): PrepDef => ({ id, outputQty, outputUnit, measured: true, lines });

describe("direct use", () => {
  it("price up: cost change positive, margin down", () => {
    const [r] = run([dish(1, [line({ amount: 1 })])]);
    // 1.00 now, 10/12 of it before: change = 1 × (1 − 10/12)
    expect(r.costChange).toBeCloseTo(0.1667, 4);
    expect(r.unknownReason).toBeNull();
    // cost now 4, before 3.8333; price 10
    expect(r.marginAfter).toBeCloseTo(60, 6);
    expect(r.marginBefore).toBeCloseTo(61.667, 3);
    expect(r.marginAfter!).toBeLessThan(r.marginBefore!);
  });

  it("price down: cost change negative, margin up", () => {
    const [r] = run([dish(1, [line({ amount: 1 })])], {
      price: 8,
      previousPrice: 10,
    });
    expect(r.costChange).toBeCloseTo(-0.25, 6);
    expect(r.marginAfter!).toBeGreaterThan(r.marginBefore!);
  });

  it("nothing when the price did not change or has no previous price", () => {
    const d = [dish(1, [line()])];
    expect(run(d, { previousPrice: 12 })).toEqual([]);
    expect(run(d, { previousPrice: null })).toEqual([]);
    expect(run(d, { price: null })).toEqual([]);
    expect(run(d, { price: 0 })).toEqual([]);
  });

  it("dishes that do not use it are left out; the biggest absolute change first", () => {
    const out = run([
      dish(1, [line({ amount: 0.5 })]),
      dish(2, [line({ ingredient_id: "other" })]),
      dish(3, [line({ amount: 3 })]),
    ]);
    expect(out.map((r) => r.odooProductId)).toEqual([3, 1]);
  });
});

describe("through preparations", () => {
  const comp = (over: Record<string, unknown> = {}) =>
    line({
      kind: "component",
      ingredient_id: null,
      component_id: "P1",
      qty: 2,
      unit: "kg",
      amount: 1.5,
      ...over,
    });

  it("one preparation: the ingredient's cost in the batch × the share used", () => {
    // P1 batch = 10 kg and holds 5 kg of the ingredient (5 × $12 = $60).
    // The dish uses 2 kg of it = 20% of the batch = $12 now.
    const defs = {
      P1: prep("P1", [
        { kind: "ingredient", ingredientId: ING, qty: 5, unit: "kg" },
      ]),
    };
    const [r] = run([dish(1, [comp()])], {}, defs);
    expect(r.costChange).toBeCloseTo(12 * (1 - 10 / 12), 6);
  });

  it("a nested preparation", () => {
    // P2 (batch 4 kg) holds 2 kg of it; P1 (batch 10 kg) uses 1 kg of P2.
    const defs = {
      P1: prep("P1", [
        { kind: "component", componentId: "P2", qty: 1, unit: "kg" },
      ]),
      P2: prep(
        "P2",
        [{ kind: "ingredient", ingredientId: ING, qty: 2, unit: "kg" }],
        4
      ),
    };
    // P2 batch cost 2 × 12 = 24; in P1: ×(1/4) = 6; dish uses 2/10 of P1 = 1.2
    const [r] = run([dish(1, [comp()])], {}, defs);
    expect(r.costChange).toBeCloseTo(1.2 * (1 - 10 / 12), 6);
  });

  it("a share that cannot be computed is unknown («vía preparación»), never 0", () => {
    const defs = {
      P1: prep(
        "P1",
        [{ kind: "ingredient", ingredientId: ING, qty: 5, unit: "kg" }],
        null,
        null
      ),
    };
    const [r] = run([dish(1, [comp()])], {}, defs);
    expect(r.costChange).toBeNull();
    expect(r.unknownReason).toBe("prep");
    expect(r.marginBefore).toBeNull();
    expect(r.marginAfter).toBeNull();
  });

  it("a unit that does not convert is unknown too", () => {
    const defs = {
      P1: prep("P1", [
        { kind: "ingredient", ingredientId: ING, qty: 5, unit: "unit" },
      ]),
    };
    expect(run([dish(1, [comp()])], {}, defs)[0].costChange).toBeNull();
  });
});

describe("unknowns", () => {
  it("an own_cost (Excel) line is not moved by the price: «—» with the Excel reason", () => {
    const [r] = run([dish(1, [line({ own_cost: true })])]);
    expect(r.costChange).toBeNull();
    expect(r.unknownReason).toBe("excel");
  });

  it("an ingredient line with amount null is «pending», not an Excel cost", () => {
    const [r] = run([dish(1, [line({ amount: null })])]);
    expect(r.costChange).toBeNull();
    expect(r.unknownReason).toBe("pending");
  });

  it("unit_cost null or avg_net_price null / 0: margin «—», never 0", () => {
    const a = run([dish(1, [line()], { unit_cost: null })])[0];
    expect(a.costChange).toBeCloseTo(0.1667, 4);
    expect(a.marginBefore).toBeNull();
    expect(a.marginAfter).toBeNull();
    for (const avg of [null, 0]) {
      const r = run([dish(1, [line()], { avg_net_price: avg })])[0];
      expect(r.marginBefore).toBeNull();
      expect(r.marginAfter).toBeNull();
      expect(r.costChange).not.toBeNull();
    }
  });
});

describe("one dish, several paths", () => {
  it("the changes are summed into ONE row per dish", () => {
    const defs = {
      P1: prep("P1", [
        { kind: "ingredient", ingredientId: ING, qty: 5, unit: "kg" },
      ]),
    };
    const out = run(
      [
        dish(1, [
          line({ amount: 1 }),
          line({
            kind: "component",
            ingredient_id: null,
            component_id: "P1",
            qty: 2,
            unit: "kg",
            amount: 1.5,
          }),
        ]),
      ],
      {},
      defs
    );
    expect(out).toHaveLength(1);
    expect(out[0].costChange).toBeCloseTo((1 + 12) * (1 - 10 / 12), 6);
  });
});
