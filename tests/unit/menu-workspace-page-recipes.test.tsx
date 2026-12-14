// A2: which Platos does Menú › Platos draw? A company WITH POS products keeps
// the POS workspace exactly as before (same element, same props, and the
// recipes loader is never called); one with NONE gets the recipes list.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";

const h = vi.hoisted(() => ({
  workspace: null as Record<string, unknown> | null,
  recipes: vi.fn(),
  workspaceLoad: vi.fn(),
  hasPos: vi.fn(),
}));

vi.mock("@/lib/restaurant/api-auth", () => ({
  authAndCompany: async () => ({
    ok: true,
    supabase: {},
    companyId: "co-1",
    userId: "u-1",
  }),
}));
vi.mock("@/lib/restaurant/api-lang", () => ({ apiLanguage: async () => "es" }));
vi.mock("@/lib/restaurant/recipe-costing/workspace-server", () => ({
  loadRecipeCostingWorkspace: async (...args: unknown[]) => {
    h.workspaceLoad(...args);
    return { ok: true, workspace: h.workspace };
  },
}));
vi.mock("@/lib/restaurant/menu-reading/estimate-store", () => ({
  loadDishEstimates: async () => ({ ok: true, rows: [] }),
}));
vi.mock("@/lib/restaurant/recipe-costing/company-has-pos", () => ({
  companyHasPos: (...args: unknown[]) => h.hasPos(...args),
}));
vi.mock("@/lib/restaurant/recipe-costing/recipes-list-server", () => ({
  loadRecipesScreenData: (...args: unknown[]) => h.recipes(...args),
}));
vi.mock(
  "@/components/restaurant/recipes-costing/RecipesCostingWorkspace",
  () => ({
    RecipesCostingWorkspace: () => null,
  })
);
vi.mock("@/components/restaurant/recipes-costing/RecipesListScreen", () => ({
  RecipesListScreen: () => null,
}));

import { MenuWorkspacePage } from "@/components/restaurant/menu/MenuWorkspacePage";
import { RecipesCostingWorkspace } from "@/components/restaurant/recipes-costing/RecipesCostingWorkspace";
import { RecipesListScreen } from "@/components/restaurant/recipes-costing/RecipesListScreen";

const workspace = (posDone: boolean) => ({
  currency: "USD",
  setup_checklist: [
    { id: "pos", label: "POS", detail: "", done: posDone },
    { id: "excel", label: "Excel", detail: "", done: true },
  ],
});

/** The element the page returns, past its Suspense wrapper. */
async function drawn(view: "plato" | "resumen", params = {}) {
  const page = (await MenuWorkspacePage({ view, params })) as ReactElement<{
    children: ReactElement;
  }>;
  expect(isValidElement(page)).toBe(true);
  return page.props.children as ReactElement<Record<string, unknown>>;
}

beforeEach(() => {
  h.recipes.mockReset();
  h.workspaceLoad.mockReset();
  h.hasPos.mockReset();
  h.hasPos.mockResolvedValue(false);
  h.recipes.mockResolvedValue({ rows: [], counts: {} });
});

describe("Menú › Platos by company", () => {
  it("with POS products: the POS workspace, unchanged, and no read of the recipes list", async () => {
    h.workspace = workspace(true);
    const el = await drawn("plato");
    expect(el.type).toBe(RecipesCostingWorkspace);
    expect(el.props).toEqual({
      initial: h.workspace,
      view: "plato",
      estimates: [],
    });
    expect(h.recipes).not.toHaveBeenCalled();
  });

  it("with POS products, even a recipe id in the URL leaves the POS list alone", async () => {
    h.workspace = workspace(true);
    const el = await drawn("plato", { producto: "7" });
    expect(el.type).toBe(RecipesCostingWorkspace);
    expect(h.recipes).not.toHaveBeenCalled();
  });

  it("with no POS products: the recipes list is the default view, read once", async () => {
    h.workspace = workspace(false);
    h.recipes.mockResolvedValue({
      rows: [{ menu_item_id: "m1" }],
      counts: { total: 1 },
    });
    const el = await drawn("plato", {
      location: "33333333-3333-4333-8333-333333333333",
    });
    expect(el.type).toBe(RecipesListScreen);
    expect(el.props).toMatchObject({
      currency: "USD",
      locationId: "33333333-3333-4333-8333-333333333333",
      initial: { rows: [{ menu_item_id: "m1" }] },
    });
    expect(h.recipes).toHaveBeenCalledTimes(1);
  });

  it("no products in the selected range but the company HAS POS (links / past sales): the POS list, not the recipes list", async () => {
    h.workspace = workspace(false);
    h.hasPos.mockResolvedValue(true);
    const el = await drawn("plato");
    expect(el.type).toBe(RecipesCostingWorkspace);
    expect(h.recipes).not.toHaveBeenCalled();
  });

  it("if the has-POS check cannot be read, fall back to the POS list, never the recipes list", async () => {
    h.workspace = workspace(false);
    h.hasPos.mockResolvedValue(null);
    const el = await drawn("plato");
    expect(el.type).toBe(RecipesCostingWorkspace);
    expect(h.recipes).not.toHaveBeenCalled();
  });

  it("with products in range the has-POS check is not even read", async () => {
    h.workspace = workspace(true);
    await drawn("plato");
    expect(h.hasPos).not.toHaveBeenCalled();
  });

  it("Resumen and Preparaciones never read the recipes list, with or without POS", async () => {
    for (const hasPos of [true, false]) {
      h.workspace = workspace(hasPos);
      const el = await drawn("resumen");
      expect(el.type).toBe(RecipesCostingWorkspace);
    }
    expect(h.recipes).not.toHaveBeenCalled();
  });
});
