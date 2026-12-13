"use client";
// TEMPORARY (A1): unstyled test page, replaced by the A2 screen. Do not style.

import Link from "next/link";
import { useState } from "react";
import { RecipeLinesEditor } from "@/components/restaurant/recipes-costing/RecipeLinesEditor";
import { useT } from "@/lib/i18n/client";
import { notifyRecipesChanged } from "@/lib/restaurant/recipe-costing/recipes-list-cache";
import type { EditorState } from "@/lib/restaurant/recipe-costing/editor-service";

export function RecipeEditTemp({ menuItemId }: { menuItemId: string }) {
  const { d } = useT();
  const t = d.menu.editor.recipesList;
  const [state, setState] = useState<EditorState | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  async function approve() {
    if (!state?.version_id) return;
    setMessage(null);
    const res = await fetch("/api/restaurant/recipes/plato/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        menu_item_id: menuItemId,
        recipe_version_id: state.version_id,
      }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      setMessage(json.error ?? "");
      return;
    }
    setReloadKey((n) => n + 1);
    notifyRecipesChanged();
    setMessage(t.approved);
  }

  return (
    <div>
      <p>
        <Link href="/dashboard/restaurant/menu/platos/recetas">{t.title}</Link>
      </p>
      <RecipeLinesEditor
        menuItemId={menuItemId}
        portionCostLabel={null}
        reloadKey={reloadKey}
        onEdited={() => {}}
        onState={setState}
      />
      {state?.editable ? (
        <button type="button" onClick={() => void approve()}>
          {t.approve}
        </button>
      ) : null}
      {message ? <p>{message}</p> : null}
    </div>
  );
}
