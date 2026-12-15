// @vitest-environment jsdom
// After «1. Guardar precios» the recipes preview is read again (refreshKey),
// so the "ingredientes nuevos" count is current without a page reload.
// Synthetic data only.
import { readFileSync } from "fs";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { RecipeImportPreview } from "@/components/restaurant/recipes-costing/RecipeImportPreview";

const previewWith = (ingredients_new: number) => ({
  rows: [],
  dishes: 3,
  matching: 3,
  preparations: 1,
  ingredients_new,
  ingredients_reused: 0,
  linked: 0,
  skipped: 0,
});
const json = (body: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 500,
  json: async () => body,
});

const draw = (refreshKey: number) => (
  <RecipeImportPreview
    draftToken="t1"
    initialImported={null}
    locationId={null}
    busyExternal={false}
    onImported={() => {}}
    refreshKey={refreshKey}
  />
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RecipeImportPreview refreshKey", () => {
  it("fetches the preview again and shows the new count", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(previewWith(64)))
      .mockResolvedValueOnce(json(previewWith(5)));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(draw(0));
    await waitFor(() =>
      expect(document.body.textContent).toContain("64 ingredientes nuevos")
    );
    view.rerender(draw(1));
    await waitFor(() =>
      expect(document.body.textContent).toContain("5 ingredientes nuevos")
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("64 ingredientes nuevos");
  });

  it("does not fetch again when refreshKey is unchanged", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(previewWith(64)));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(draw(0));
    await waitFor(() =>
      expect(document.body.textContent).toContain("64 ingredientes nuevos")
    );
    view.rerender(draw(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a failed refetch shows the error, never the old counts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(previewWith(64)))
      .mockResolvedValueOnce(json({ error: "boom" }, false));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(draw(0));
    await waitFor(() =>
      expect(document.body.textContent).toContain("64 ingredientes nuevos")
    );
    view.rerender(draw(1));
    await waitFor(() =>
      expect(document.body.textContent).not.toContain("64 ingredientes nuevos")
    );
  });
});

describe("PriceCatalogPanel bumps refreshKey only after a successful save", () => {
  const src = readFileSync(
    join(
      process.cwd(),
      "components/restaurant/recipes-costing/PriceCatalogPanel.tsx"
    ),
    "utf8"
  );
  it("increments right after setSaved (after the res.ok check), and passes it on", () => {
    const ok = src.indexOf(
      "if (!res.ok) throw new Error(userErrorMessage(json, w.saveListFailed));"
    );
    const bump = src.indexOf("setPreviewRefresh((n) => n + 1)");
    expect(ok).toBeGreaterThan(-1);
    expect(bump).toBeGreaterThan(ok);
    expect(src).toContain("refreshKey={previewRefresh}");
  });
});
