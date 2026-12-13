// @vitest-environment jsdom
// A2: Menú › Platos for a company with no POS: the recipes list and its side
// panel. Synthetic data only.
import { readFileSync } from "fs";
import { join } from "path";
import { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";

// --- a URL the screen can read and write -------------------------------------
const nav = vi.hoisted(() => {
  let search = "";
  const listeners = new Set<() => void>();
  const set = (href: string) => {
    search = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
    listeners.forEach((l) => l());
  };
  return {
    get: () => search,
    set,
    reset: (s = "") => {
      search = s;
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    pushes: [] as string[],
    replaces: [] as string[],
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => {
      nav.pushes.push(href);
      nav.set(href);
    },
    replace: (href: string) => {
      nav.replaces.push(href);
      nav.set(href);
    },
    refresh() {},
    back() {},
  }),
  usePathname: () => "/dashboard/restaurant/menu/platos",
  useSearchParams: () => {
    const s = useSyncExternalStore(nav.subscribe, nav.get, nav.get);
    return new URLSearchParams(s);
  },
}));

// The real editor is its own tested unit: a stub with a «save» that behaves
// like a saved edit (onEdited + the recipes-changed event).
const editor = vi.hoisted(() => ({
  props: [] as Array<Record<string, unknown>>,
}));
vi.mock(
  "@/components/restaurant/recipes-costing/RecipeLinesEditor",
  async () => {
    const React = await import("react");
    const cache =
      await import("@/lib/restaurant/recipe-costing/recipes-list-cache");
    return {
      RecipeLinesEditor: (props: {
        menuItemId?: string;
        onEdited: () => void;
        onState?: (s: unknown) => void;
      }) => {
        editor.props.push(props as never);
        React.useEffect(() => {
          props.onState?.({
            version_id: `v-${props.menuItemId}`,
            editable: true,
            total_cost: 19,
          });
        }, [props.menuItemId]); // eslint-disable-line react-hooks/exhaustive-deps
        return (
          <div data-testid="editor" data-id={props.menuItemId}>
            <input aria-label="cantidad" defaultValue="4" />
            <button
              onClick={() => {
                props.onEdited();
                cache.notifyRecipesChanged();
              }}
            >
              guardar-linea
            </button>
          </div>
        );
      },
    };
  }
);

import { RecipesListScreen } from "@/components/restaurant/recipes-costing/RecipesListScreen";
import { notifyRecipesChanged } from "@/lib/restaurant/recipe-costing/recipes-list-cache";
import { OPEN_COSTS_PICKER_EVENT } from "@/lib/restaurant/costs-picker";
import {
  countRecipes,
  type RecipeEstado,
  type RecipeListRow,
} from "@/lib/restaurant/recipe-costing/recipes-list";
import type { RecipesScreenData } from "@/lib/restaurant/recipe-costing/recipes-list-server";

// 39 imported recipes, no POS: 32 borrador, 5 en revisión, 2 aprobada; 8 with no price.
function makeRows(over: Partial<RecipeListRow>[] = []): RecipeListRow[] {
  return Array.from({ length: 39 }, (_, i) => {
    const n = i + 1;
    const estado: RecipeEstado =
      n > 37 ? "aprobada" : n > 32 ? "en_revision" : "borrador";
    const noPrice = n <= 8;
    const cost = 10 + n;
    const price = noPrice ? null : 100 + n;
    return {
      menu_item_id: `m${n}`,
      name: `Plato de ejemplo ${n}`,
      category: null,
      estado,
      recipe_version_id: `v${n}`,
      version_number: 1,
      cost_per_portion: cost,
      cost_complete: true,
      selling_price: price,
      no_price: noPrice,
      margin_pct: price === null ? null : ((price - cost) / price) * 100,
      margin_amount: price === null ? null : price - cost,
      margin_tone: price === null ? ("none" as const) : ("positive" as const),
      cost_issue: null,
      ingredient_count: 3 + (n % 4),
      source: {
        kind: "import" as const,
        filename: "costos-menu-ejemplo.xlsx",
        imported_at: "2026-12-11T10:00:00Z",
      },
      pos: { state: "sin_vincular" as const, product_count: 0 },
      ...(over[i] ?? {}),
    };
  });
}

const dataOf = (
  rows: RecipeListRow[],
  extra: Partial<RecipesScreenData> = {}
): RecipesScreenData => ({
  rows,
  counts: countRecipes(rows),
  // 1 = the screen as it looks for a company that has POS links.
  posLinkCount: 1,
  canSeeMoney: true,
  canApprove: true,
  canEdit: true,
  ...extra,
});

const draw = (data: RecipesScreenData | null, currency = "USD") =>
  render(
    <RecipesListScreen initial={data} currency={currency} locationId={null} />
  );

let fetchMock: Mock;
beforeEach(() => {
  nav.reset();
  nav.pushes.length = 0;
  nav.replaces.length = 0;
  editor.props.length = 0;
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ rows: [], counts: countRecipes([]) }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true)
  );
  window.confirm = vi.fn(() => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rowsShown = () => screen.queryAllByTestId("recipe-row");

describe("a. 39 drafts and no POS", () => {
  it("is the default view: header, banner, counts, 15 rows per page, footer", () => {
    draw(dataOf(makeRows()));
    expect(screen.getByRole("heading", { name: "Platos" })).toBeTruthy();
    expect(
      screen.getByText("39 platos importados desde tu archivo de costos")
    ).toBeTruthy();
    expect(screen.getByText(/Aún no conectas tu punto de venta/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Conectar punto de venta →" })
    ).toBeTruthy();
    expect(rowsShown()).toHaveLength(15);
    expect(
      screen.getByText("Mostrando 15 de 39 platos · costos en USD por porción")
    ).toBeTruthy();
    const chips = within(screen.getByRole("group", { name: "Filtros" }));
    for (const [label, count] of [
      ["Todos", "39"],
      ["Borrador", "32"],
      ["En revisión", "5"],
      ["Aprobada", "2"],
      ["Sin precio", "8"],
      ["Sin vincular", "39"],
    ]) {
      const button = chips.getByRole("button", {
        name: new RegExp(`^${label}\\s*${count}$`),
      });
      expect(button).toBeTruthy();
    }
    // The POS list never renders here, and the lie is never printed.
    expect(document.body.textContent).not.toMatch(
      /Todos tus platos tienen receta|platillo/i
    );
  });

  it("pages through all 39 rows (3 pages)", () => {
    draw(dataOf(makeRows()));
    fireEvent.click(screen.getByRole("button", { name: "Página 3" }));
    expect(rowsShown()).toHaveLength(9);
    expect(
      screen.getByText("Mostrando 9 de 39 platos · costos en USD por porción")
    ).toBeTruthy();
    expect(nav.get()).toContain("p=3");
  });
});

describe("b. price and margin", () => {
  it("8 rows with no price say «Sin precio» and «—»; the other 31 show price and margin", () => {
    draw(dataOf(makeRows()));
    // first page: rows 1..15 → 8 without price, 7 with
    const rows = rowsShown();
    const noPrice = rows.filter((r) => within(r).queryByText("Sin precio"));
    expect(noPrice).toHaveLength(8);
    for (const r of noPrice) {
      expect(within(r).getAllByText("—").length).toBeGreaterThan(0);
    }
    const priced = rows[8];
    expect(within(priced).getByText("$109.00")).toBeTruthy();
    expect(within(priced).getByText("$19.00")).toBeTruthy();
    expect(within(priced).getByText(/^\d+\.\d%$/)).toBeTruthy();
    expect(within(priced).getByText("costos-menu-ejemplo.xlsx")).toBeTruthy();
    expect(within(priced).getByText("11 dic 2026")).toBeTruthy();
    expect(within(priced).getByText("Sin vincular")).toBeTruthy();
  });
});

describe("c. filters, search and the URL", () => {
  it("estado is one choice; Sin precio and Sin vincular combine; counts never change", () => {
    draw(dataOf(makeRows()));
    const group = within(screen.getByRole("group", { name: "Filtros" }));
    fireEvent.click(group.getByRole("button", { name: /^Borrador/ }));
    expect(nav.get()).toContain("estado=borrador");
    expect(
      screen.getByText("Mostrando 15 de 32 platos · costos en USD por porción")
    ).toBeTruthy();
    fireEvent.click(group.getByRole("button", { name: /^Sin precio/ }));
    expect(nav.get()).toContain("sin_precio=1");
    expect(
      screen.getByText("Mostrando 8 de 8 platos · costos en USD por porción")
    ).toBeTruthy();
    fireEvent.click(group.getByRole("button", { name: /^Sin vincular/ }));
    expect(nav.get()).toContain("sin_vincular=1");
    // a second estado click replaces the first (one choice)
    fireEvent.click(group.getByRole("button", { name: /^Aprobada/ }));
    expect(nav.get()).toContain("estado=aprobada");
    expect(nav.get()).not.toContain("estado=borrador");
    expect(
      screen.getByText("Mostrando 0 de 0 platos · costos en USD por porción", {
        exact: false,
      })
    ).toBeTruthy();
    // the counts on the chips are the same as at the start
    expect(group.getByRole("button", { name: /^Todos\s*39$/ })).toBeTruthy();
    expect(group.getByRole("button", { name: /^Borrador\s*32$/ })).toBeTruthy();
    // turning a toggle off, and «Todos» clearing only the estado
    fireEvent.click(group.getByRole("button", { name: /^Sin precio/ }));
    expect(nav.get()).not.toContain("sin_precio");
    fireEvent.click(group.getByRole("button", { name: /^Todos/ }));
    expect(nav.get()).not.toContain("estado");
    expect(nav.get()).toContain("sin_vincular=1");
  });

  it("search matches the plato name, ignoring accents and case, and lives in the URL", async () => {
    const rows = makeRows([
      { name: "Café de prueba" },
      { name: "Té de prueba" },
    ]);
    draw(dataOf(rows));
    fireEvent.change(screen.getByPlaceholderText("Buscar plato"), {
      target: { value: "CAFE" },
    });
    await waitFor(() => expect(nav.get()).toContain("q=CAFE"));
    expect(rowsShown()).toHaveLength(1);
    expect(screen.getByText("Café de prueba")).toBeTruthy();
  });

  it("starts from the URL (a link or a reload keeps the filters)", () => {
    nav.reset("estado=en_revision&sin_vincular=1");
    draw(dataOf(makeRows()));
    expect(rowsShown()).toHaveLength(5);
    const group = within(screen.getByRole("group", { name: "Filtros" }));
    expect(
      group
        .getByRole("button", { name: /^En revisión/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
  });
});

describe("d. a row opens the editor by recipe id; saving refreshes the list", () => {
  it("clicking a row opens the panel with ?receta= and the editor for that id", () => {
    draw(dataOf(makeRows()));
    fireEvent.click(rowsShown()[2]);
    expect(nav.pushes.at(-1)).toContain("receta=m3");
    expect(screen.getByTestId("recipe-panel")).toBeTruthy();
    expect(screen.getByTestId("editor").getAttribute("data-id")).toBe("m3");
    expect(editor.props.at(-1)).toMatchObject({ menuItemId: "m3" });
  });

  it("a saved edit re-reads the list through the API and the row's cost updates", async () => {
    const rows = makeRows();
    draw(dataOf(rows));
    fireEvent.click(rowsShown()[0]);
    const updated = makeRows([{ cost_per_portion: 99.5 }]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ rows: updated, counts: countRecipes(updated) }),
    });
    await act(async () => {
      fireEvent.click(screen.getByText("guardar-linea"));
    });
    await waitFor(() =>
      expect(within(rowsShown()[0]).getByText("$99.50")).toBeTruthy()
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/restaurant/recipes/list",
      expect.anything()
    );
  });

  it("«Aprobar receta» posts menu_item_id and the version, and the list refreshes", async () => {
    draw(dataOf(makeRows()));
    fireEvent.click(rowsShown()[0]);
    const all = makeRows();
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.includes("plato/confirm")
          ? { ok: true, recipe: "aprobada" }
          : { rows: all, counts: countRecipes(all) },
    }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Aprobar receta" }));
    });
    const call = fetchMock.mock.calls.find(
      (c) => c[0] === "/api/restaurant/recipes/plato/confirm"
    )!;
    expect(JSON.parse((call[1] as { body: string }).body)).toEqual({
      menu_item_id: "m1",
      recipe_version_id: "v-m1",
    });
    expect(await screen.findByText("Receta aprobada.")).toBeTruthy();
  });

  it("a role that can only submit sees «Enviar a aprobación»; an approved recipe has no approve button", () => {
    draw(dataOf(makeRows(), { canApprove: false }));
    fireEvent.click(rowsShown()[0]);
    expect(
      screen.getByRole("button", { name: "Enviar a aprobación" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aprobar receta" })).toBeNull();
    cleanup();
    nav.reset("receta=m39");
    draw(dataOf(makeRows()));
    expect(screen.queryByRole("button", { name: "Aprobar receta" })).toBeNull();
    // «Descartar borrador» is not built
    expect(document.body.textContent).not.toMatch(/Descartar/);
  });
});

describe("e. empty states", () => {
  it("0 recipes: the truthful text and a working upload link (the picker path)", () => {
    draw(dataOf([]));
    expect(
      screen.getByText(
        "Todavía no hay platos. Sube tu archivo de costos para importar tus recetas."
      )
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: /Subir archivo de costos/ });
    expect(link.getAttribute("href")).toContain("costos-ultimo-archivo");
    expect(document.body.textContent).not.toMatch(
      /Todos tus platos tienen receta/
    );
  });

  it("the upload link asks the Costos picker to open when Costos is already the page", () => {
    // EmptyActionLink dispatches OPEN_COSTS_PICKER_EVENT (the same path as the
    // Costos banner); here the page is Platos, so it navigates with the anchor.
    const seen = vi.fn();
    window.addEventListener(OPEN_COSTS_PICKER_EVENT, seen);
    draw(dataOf(makeRows()));
    fireEvent.click(
      screen.getByRole("link", { name: /Subir archivo de costos/ })
    );
    window.removeEventListener(OPEN_COSTS_PICKER_EVENT, seen);
    expect(seen).not.toHaveBeenCalled(); // not on Costos: it navigates instead
  });

  it("no match: the text and «Ver todos» clears filters and search", () => {
    nav.reset("estado=aprobada&sin_precio=1");
    draw(dataOf(makeRows()));
    expect(
      screen.getByText("Ningún plato coincide con estos filtros.")
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver todos" }));
    expect(nav.get()).toBe("");
    expect(rowsShown()).toHaveLength(15);
  });

  it("a failed load says so and «Reintentar» reads again", async () => {
    draw(null);
    expect(
      screen.getByText("No pudimos cargar tus platos. Inténtalo de nuevo.")
    ).toBeTruthy();
    const rows = makeRows();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ rows, counts: countRecipes(rows) }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    });
    await waitFor(() => expect(rowsShown()).toHaveLength(15));
  });
});

describe("f. a linked recipe", () => {
  it("is one row and says «Vinculado»", () => {
    const rows = makeRows([{ pos: { state: "vinculado", product_count: 1 } }]);
    draw(dataOf(rows));
    const first = rowsShown()[0];
    expect(within(first).getByText("Vinculado")).toBeTruthy();
    expect(screen.getAllByText("Plato de ejemplo 1")).toHaveLength(1);
    expect(
      within(screen.getByRole("group", { name: "Filtros" })).getByRole(
        "button",
        {
          name: /^Sin vincular\s*38$/,
        }
      )
    ).toBeTruthy();
  });
});

describe("i. a role without prices.view", () => {
  it("shows «—» in cost, price and margin, never a zero, in the rows and the panel", () => {
    const hidden = makeRows().map((r) => ({
      ...r,
      cost_per_portion: null,
      selling_price: null,
      margin_pct: null,
      margin_amount: null,
      margin_tone: "none" as const,
    }));
    draw(dataOf(hidden, { canSeeMoney: false }));
    const body = rowsShown()
      .map((r) => r.textContent)
      .join(" ");
    expect(body).not.toMatch(/\$\s?0|0\.00|Sin precio/);
    expect(within(rowsShown()[0]).getAllByText("—")).toHaveLength(3);
    // the «Sin precio» filter still works, from the flag
    fireEvent.click(
      within(screen.getByRole("group", { name: "Filtros" })).getByRole(
        "button",
        {
          name: /^Sin precio/,
        }
      )
    );
    expect(rowsShown()).toHaveLength(8);
    fireEvent.click(rowsShown()[0]);
    const panel = within(screen.getByTestId("recipe-panel"));
    expect(panel.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });
});

describe("j. the side panel", () => {
  it("breadcrumb follows the filtered list; ↓ steps; × and Escape close and keep the filters", () => {
    nav.reset("estado=en_revision&receta=m34");
    draw(dataOf(makeRows()));
    const panel = within(screen.getByTestId("recipe-panel"));
    expect(panel.getByText("Menú › Platos · 2 de 5")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Plato siguiente" }));
    expect(nav.get()).toContain("receta=m35");
    expect(nav.get()).toContain("estado=en_revision");
    expect(
      within(screen.getByTestId("recipe-panel")).getByText(
        "Menú › Platos · 3 de 5"
      )
    ).toBeTruthy();
    // ArrowUp steps back (not typing in a field)
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(nav.get()).toContain("receta=m34");
    fireEvent.click(
      within(screen.getByTestId("recipe-panel")).getByRole("button", {
        name: "Cerrar",
      })
    );
    expect(screen.queryByTestId("recipe-panel")).toBeNull();
    expect(nav.get()).toBe("estado=en_revision");
    nav.set("?estado=en_revision&receta=m33");
    cleanup();
    draw(dataOf(makeRows()));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(nav.get()).toBe("estado=en_revision");
  });

  it("the arrows are disabled at the ends and the dimmed list closes it", () => {
    nav.reset("receta=m1");
    draw(dataOf(makeRows()));
    const panel = within(screen.getByTestId("recipe-panel"));
    expect(
      (
        panel.getByRole("button", {
          name: "Plato anterior",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    fireEvent.click(screen.getByTestId("panel-dim"));
    expect(screen.queryByTestId("recipe-panel")).toBeNull();
  });

  it("unsaved edits ask before leaving; saving clears the question", () => {
    nav.reset("receta=m1");
    draw(dataOf(makeRows()));
    fireEvent.input(screen.getByLabelText("cantidad"), {
      target: { value: "9" },
    });
    const ask = window.confirm as Mock;
    ask.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Plato siguiente" }));
    expect(ask).toHaveBeenCalledWith(
      "Tienes cambios sin guardar. ¿Salir sin guardar?"
    );
    expect(nav.get()).toContain("receta=m1");
    fireEvent.click(screen.getByText("guardar-linea"));
    fireEvent.click(screen.getByRole("button", { name: "Plato siguiente" }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(nav.get()).toContain("receta=m2");
  });

  it("shows the cards, the file and the unlinked status", () => {
    nav.reset("receta=m9");
    draw(dataOf(makeRows()));
    const panel = within(screen.getByTestId("recipe-panel"));
    expect(
      panel.getByRole("heading", { name: "Plato de ejemplo 9" })
    ).toBeTruthy();
    expect(
      panel.getByText("Importado de costos-menu-ejemplo.xlsx · 11 dic 2026")
    ).toBeTruthy();
    expect(panel.getAllByText("$19.00")).toHaveLength(2); // card + total row
    expect(panel.getByText("$109.00")).toBeTruthy(); // price
    expect(panel.getByText("$90.00 por porción")).toBeTruthy(); // margin amount
    expect(panel.getByText("Costo total por porción")).toBeTruthy();
    expect(
      panel.getByText(/Las cantidades y los costos vienen de tu archivo/)
    ).toBeTruthy();
    expect(panel.getByRole("button", { name: "Guardar cambios" })).toBeTruthy();
  });
});

describe("margin card tone", () => {
  it("positive is green, negative is red, no price is a neutral «—»; the amount is the server's", () => {
    const rows = makeRows([
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      // 9: positive (default), 10: negative, 1: no price
      {},
      {
        cost_per_portion: 150,
        selling_price: 100,
        margin_pct: -50,
        margin_amount: -50,
        margin_tone: "negative",
      },
    ]);
    nav.reset("receta=m10");
    draw(dataOf(rows));
    const panel = within(screen.getByTestId("recipe-panel"));
    const pctEl = panel.getByText("-50.0%");
    expect(pctEl.className).toContain("#c03535");
    expect(pctEl.className).not.toContain("#1d7a45");
    expect(panel.getByText("-$50.00 por porción")).toBeTruthy();
    cleanup();
    nav.reset("receta=m9");
    draw(dataOf(rows));
    const ok = within(screen.getByTestId("recipe-panel")).getByText(
      /^\d+\.\d%$/
    );
    expect(ok.className).toContain("#1d7a45");
    cleanup();
    nav.reset("receta=m1");
    draw(dataOf(rows));
    const none = within(screen.getByTestId("recipe-panel"));
    const dash = none
      .getAllByText("—")
      .find((el) => el.className.includes("text-[22px]"))!;
    expect(dash.className).toContain("#9aa3b5");
    expect(dash.className).not.toContain("#1d7a45");
    expect(dash.className).not.toContain("#c03535");
  });

  it("the list row shows a negative margin in red", () => {
    const rows = makeRows([
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      { margin_pct: -50, margin_amount: -50, margin_tone: "negative" },
    ]);
    draw(dataOf(rows));
    const cell = within(rowsShown()[9]).getByText("-50.0%");
    expect(cell.className).toContain("#c03535");
  });

  it("React does no margin maths: the screen has no price − cost", () => {
    const src = readFileSync(
      join(
        process.cwd(),
        "components/restaurant/recipes-costing/RecipesListScreen.tsx"
      ),
      "utf8"
    );
    expect(src).not.toMatch(/price\s*-\s*cost|selling_price\s*-|\*\s*100/);
  });
});

describe("why a dish has no cost, and the «Sin costo» chip", () => {
  const noCost = (
    issue: RecipeListRow["cost_issue"]
  ): Partial<RecipeListRow> => ({
    cost_per_portion: null,
    cost_complete: false,
    margin_pct: null,
    margin_amount: null,
    margin_tone: "none",
    cost_issue: issue,
  });
  const withIssues = () =>
    makeRows([
      noCost({ missing_price: ["agua", "servilleta"], unit: [] }),
      noCost({ missing_price: ["agua", "servilleta", "sal"], unit: [] }),
      noCost({ missing_price: [], unit: ["Agua COCO"] }),
      noCost({ missing_price: ["agua"], unit: ["Agua COCO"] }),
    ]);
  const chipBtn = (name: RegExp) =>
    within(screen.getByRole("group", { name: "Filtros" })).queryByRole(
      "button",
      { name }
    );

  it("shows «—» plus one grey line with the reason; +N after two names; the title has them all", () => {
    draw(dataOf(withIssues()));
    const r = rowsShown();
    expect(
      within(r[0]).getByText("Falta precio: agua, servilleta")
    ).toBeTruthy();
    const more = within(r[1]).getByText("Falta precio: agua, servilleta +1");
    expect(more.getAttribute("title")).toBe(
      "Falta precio: agua, servilleta, sal"
    );
    expect(within(r[2]).getByText("Unidad distinta: Agua COCO")).toBeTruthy();
    const both = within(r[3]).getByText(
      "Falta precio: agua · Unidad distinta: Agua COCO"
    );
    expect(both.className).toContain("truncate");
    expect(both.className).toContain("#9aa3b5");
    // a costed row has no extra line
    expect(within(r[4]).queryByText(/Falta precio|Unidad distinta/)).toBeNull();
  });

  it("the chip shows only with n > 0; clicking filters, sets sin_costo=1, other numbers stay", () => {
    draw(dataOf(withIssues()));
    const chip = chipBtn(/^Sin costo/)!;
    expect(chip.textContent).toContain("4");
    const before = chipBtn(/^Sin precio/)!.textContent;
    fireEvent.click(chip);
    expect(nav.get()).toContain("sin_costo=1");
    expect(rowsShown()).toHaveLength(4);
    expect(chipBtn(/^Sin precio/)!.textContent).toBe(before);
    expect(chipBtn(/^Sin costo/)!.getAttribute("aria-pressed")).toBe("true");
    expect(chipBtn(/^Sin costo/)!.textContent).toContain("4");
  });

  it("no chip and no extra line when every dish has a cost", () => {
    draw(dataOf(makeRows()));
    expect(chipBtn(/^Sin costo/)).toBeNull();
    expect(screen.queryByText(/Falta precio|Unidad distinta/)).toBeNull();
  });

  it("a reload with ?sin_costo=1 starts filtered; «Ver todos» clears it", () => {
    nav.reset("sin_costo=1&q=zzz");
    draw(dataOf(withIssues()));
    expect(rowsShown()).toHaveLength(0);
    fireEvent.click(screen.getByText("Ver todos"));
    expect(nav.get()).not.toContain("sin_costo");
    cleanup();
    nav.reset("sin_costo=1");
    draw(dataOf(withIssues()));
    expect(rowsShown()).toHaveLength(4);
  });

  it("a role without prices.view sees no chip and no reason", () => {
    const hidden = withIssues().map((r) => ({
      ...r,
      cost_per_portion: null,
      selling_price: null,
      margin_pct: null,
      margin_amount: null,
      margin_tone: "none" as const,
      cost_issue: null,
    }));
    draw(dataOf(hidden, { canSeeMoney: false }));
    expect(chipBtn(/^Sin costo/)).toBeNull();
    expect(screen.queryByText(/Falta precio|Unidad distinta/)).toBeNull();
  });
});

describe("no POS: hide the POS column, «Sin vincular» and a repeated Origen", () => {
  const header = (name: string) => screen.queryByRole("columnheader", { name });
  const chipBtn = (name: RegExp) =>
    within(screen.getByRole("group", { name: "Filtros" })).queryByRole(
      "button",
      { name }
    );
  const noPos = (rows = makeRows()) => dataOf(rows, { posLinkCount: 0 });

  it("same source: no POS, no Sin vincular, no Origen; file and date once in the subtitle; banner and panel still work", () => {
    draw(noPos());
    expect(header("POS")).toBeNull();
    expect(header("Origen")).toBeNull();
    expect(chipBtn(/^Sin vincular/)).toBeNull();
    expect(chipBtn(/^Sin precio/)).toBeTruthy();
    const sub = screen.getByText(/platos importados desde tu archivo/);
    expect(sub.textContent).toContain(
      "39 platos importados desde tu archivo de costos · costos-menu-ejemplo.xlsx · 11 dic 2026"
    );
    expect(screen.getAllByText(/costos-menu-ejemplo\.xlsx/)).toHaveLength(1);
    expect(screen.getByText(/Conectar punto de venta/)).toBeTruthy();
    fireEvent.click(rowsShown()[0]);
    expect(screen.getByTestId("recipe-panel")).toBeTruthy();
  });

  it("mixed sources: no POS or Sin vincular, Origen stays, subtitle unchanged", () => {
    const rows = makeRows([
      {
        source: {
          kind: "import",
          filename: "otro-archivo.xlsx",
          imported_at: "2026-12-12T10:00:00Z",
        },
      },
    ]);
    draw(noPos(rows));
    expect(header("POS")).toBeNull();
    expect(chipBtn(/^Sin vincular/)).toBeNull();
    expect(header("Origen")).toBeTruthy();
    expect(
      screen.getByText(/platos importados desde tu archivo/).textContent
    ).not.toContain("xlsx");
  });

  it("with POS links everything is shown as before", () => {
    draw(dataOf(makeRows(), { posLinkCount: 4 }));
    expect(header("POS")).toBeTruthy();
    expect(header("Origen")).toBeTruthy();
    expect(chipBtn(/^Sin vincular/)).toBeTruthy();
    expect(
      screen.getByText(/platos importados desde tu archivo/).textContent
    ).not.toContain("xlsx");
  });

  it("?sin_vincular=1 cannot hide rows when the chip is hidden", () => {
    nav.reset("sin_vincular=1");
    draw(noPos());
    expect(rowsShown()).toHaveLength(15);
    expect(screen.getByText(/de 39/)).toBeTruthy();
  });

  it("the «Sin costo» chip is still there with no POS links", () => {
    const rows = makeRows([
      {
        cost_per_portion: null,
        cost_complete: false,
        margin_pct: null,
        margin_amount: null,
        margin_tone: "none",
        cost_issue: { missing_price: ["agua"], unit: [] },
      },
    ]);
    draw(noPos(rows));
    expect(chipBtn(/^Sin costo/)).toBeTruthy();
    expect(screen.getByText("Falta precio: agua")).toBeTruthy();
  });

  it("a role without prices.view gets the same hiding", () => {
    draw(dataOf(makeRows(), { posLinkCount: 0, canSeeMoney: false }));
    expect(header("POS")).toBeNull();
    expect(header("Origen")).toBeNull();
    expect(chipBtn(/^Sin vincular/)).toBeNull();
  });

  it("the re-read keeps the layout when pos_link_count is missing, and follows it when present", async () => {
    draw(noPos());
    expect(header("POS")).toBeNull();
    const rows = makeRows();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ rows, counts: countRecipes(rows) }),
    });
    act(() => notifyRecipesChanged());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(header("POS")).toBeNull();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        rows,
        counts: countRecipes(rows),
        pos_link_count: 2,
      }),
    });
    act(() => notifyRecipesChanged());
    await waitFor(() => expect(header("POS")).toBeTruthy());
  });
});

describe("k. currency", () => {
  it("shows the company currency everywhere and hard-codes no MXN", () => {
    nav.reset("receta=m9");
    draw(dataOf(makeRows()), "USD");
    expect(document.body.textContent).toContain("costos en USD por porción");
    expect(document.body.textContent).not.toMatch(/MXN/);
    cleanup();
    draw(dataOf(makeRows()), "MXN");
    expect(document.body.textContent).toContain("costos en MXN por porción");
    const src = readFileSync(
      join(
        process.cwd(),
        "components/restaurant/recipes-costing/RecipesListScreen.tsx"
      ),
      "utf8"
    );
    expect(src).not.toMatch(/MXN/);
  });
});

describe("l. «Revisar borradores →»", () => {
  it("opens the first Borrador in the current list order", () => {
    const rows = makeRows([{ estado: "en_revision" }, { estado: "aprobada" }]);
    draw(dataOf(rows));
    fireEvent.click(
      screen.getByRole("button", { name: "Revisar borradores →" })
    );
    expect(nav.pushes.at(-1)).toContain("receta=m3");
  });

  it("is not shown when there is no draft", () => {
    const rows = makeRows().map((r) => ({ ...r, estado: "aprobada" as const }));
    draw(dataOf(rows));
    expect(
      screen.queryByRole("button", { name: "Revisar borradores →" })
    ).toBeNull();
  });
});

describe("h. i18n", () => {
  it("es, en and de all carry the recipesScreen keys, and no «platillo»", async () => {
    const es = (await import("@/lib/i18n/es/menu-screens")).menuScreens
      .recipesScreen;
    const en = (await import("@/lib/i18n/en/menu-screens")).menuScreens
      .recipesScreen;
    const de = (await import("@/lib/i18n/de/menu-screens")).menuScreens
      .recipesScreen;
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    expect(Object.keys(de).sort()).toEqual(Object.keys(es).sort());
    expect(JSON.stringify(es)).not.toMatch(/platillo/i);
    expect(JSON.stringify(es)).not.toMatch(/Descartar/);
  });
});
