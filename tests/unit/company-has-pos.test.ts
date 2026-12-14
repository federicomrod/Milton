// companyHasPos: links or sales EVER decide it; a read error is "unknown".
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { companyHasPos } from "@/lib/restaurant/recipe-costing/company-has-pos";

type Answer = { rows?: unknown[]; error?: boolean; throws?: boolean };

/** Minimal stub: each table answers once per read, and the reads are logged. */
function stub(answers: Record<string, Answer>) {
  const reads: string[] = [];
  const client = {
    from(table: string) {
      reads.push(table);
      const a = answers[table] ?? { rows: [] };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        limit: async () => {
          if (a.throws) throw new Error("network");
          return a.error
            ? { data: null, error: { message: "boom" } }
            : { data: a.rows ?? [], error: null };
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { client, reads };
}

describe("companyHasPos", () => {
  it("links but no sales at all (or none in range): has POS, sales not even read", async () => {
    const { client, reads } = stub({
      pos_product_links: { rows: [{ id: "l1" }] },
      pos_sales_items: { rows: [] },
    });
    expect(await companyHasPos(client, "co-1")).toBe(true);
    expect(reads).toEqual(["pos_product_links"]);
  });

  it("no links but a sale ever: has POS", async () => {
    const { client } = stub({ pos_sales_items: { rows: [{ id: "s1" }] } });
    expect(await companyHasPos(client, "co-1")).toBe(true);
  });

  it("no links and no sales: no POS", async () => {
    const { client } = stub({});
    expect(await companyHasPos(client, "co-1")).toBe(false);
  });

  it("a read error is unknown (null), not «no POS»", async () => {
    expect(
      await companyHasPos(
        stub({ pos_product_links: { error: true } }).client,
        "co-1"
      )
    ).toBeNull();
    expect(
      await companyHasPos(
        stub({ pos_sales_items: { error: true } }).client,
        "co-1"
      )
    ).toBeNull();
    expect(
      await companyHasPos(
        stub({ pos_sales_items: { throws: true } }).client,
        "co-1"
      )
    ).toBeNull();
  });

  it("a failed links read still says yes if sales exist", async () => {
    const { client } = stub({
      pos_product_links: { error: true },
      pos_sales_items: { rows: [{ id: "s1" }] },
    });
    expect(await companyHasPos(client, "co-1")).toBe(true);
  });
});
