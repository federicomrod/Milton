"use client";

// «Lee tu menú y estima costos»: the menu reader and «Estimar con Milton» as a
// normal card on Menú › Resumen (above Top platos). It reuses MenuReaderPanel
// and EstimateWithMilton: same endpoints, same chunking, same overlay.
// Estimates never change the real numbers. The card is always visible; without
// recipes.edit its button is disabled and says why.

import { useState } from "react";
import { fmt, getDictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/client";
import type { PreferredLanguage } from "@/lib/restaurant/language";
import { MenuReaderPanel } from "@/components/restaurant/recipes-costing/MenuReaderPanel";
import {
  GhostBtn,
  PrimaryBtn,
} from "@/components/restaurant/recipes-costing/ui";
import { MENU_READER_ANCHOR } from "@/lib/restaurant/menu-links";
import { NoRecipeEditNotice } from "./EstimateWithMilton";

const ES_READER = getDictionary("es").menu.screens.reader;
export const MENU_READER_TITLE = ES_READER.title;
export const MENU_READER_INTRO = ES_READER.intro;

export function noRecipeDishesLabel(
  n: number,
  lang: PreferredLanguage = "es"
): string {
  const r = getDictionary(lang).menu.screens.reader;
  return n === 1 ? r.noRecipeOne : fmt(r.noRecipeOther, { n });
}

export function MenuReaderCard({
  canEdit,
  companyId,
  noRecipeDishes,
  usesPosProducts = true,
  locationId,
  onDone,
}: {
  /** capabilities["recipes.edit"] (canEditRecipes). */
  canEdit: boolean;
  /** The active company (keys the cached estimate check). */
  companyId?: string | null;
  /** Dishes with no recipe; null when the page does not know. */
  noRecipeDishes: number | null;
  /** false = no POS products: 0 dishes without recipe is not «all have one». */
  usesPosProducts?: boolean;
  locationId: string | null;
  /** Refresh the page data after a reading / an estimate run. */
  onDone: () => void;
}) {
  const { d, lang } = useT();
  const rd = d.menu.screens.reader;
  const [open, setOpen] = useState(false);
  const [estimateLive, setEstimateLive] = useState(false);
  const allDone = usesPosProducts && noRecipeDishes === 0 && !open;

  if (allDone) {
    return (
      <section
        id={MENU_READER_ANCHOR}
        data-testid="menu-reader-card-done"
        className="scroll-mt-4 rounded-[14px] border border-[#eef0f4] bg-white px-4 py-2.5 text-[13px] text-[#6b7280]"
      >
        <span aria-hidden="true">✓</span> {rd.allDone} ·{" "}
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => setOpen(true)}
          className="font-semibold text-[#1B40C8] disabled:text-[#6b7280] disabled:opacity-100"
        >
          {rd.readAgain}
        </button>
        {canEdit ? null : <NoRecipeEditNotice className="mt-1" />}
      </section>
    );
  }

  return (
    <section
      id={MENU_READER_ANCHOR}
      data-testid="menu-reader-card"
      className="scroll-mt-4 space-y-2.5 rounded-[14px] border border-[#eef0f4] bg-white px-4 py-3"
    >
      <h2 className="text-[15px] font-semibold text-[#151c2c]">{rd.title}</h2>
      <p className="text-[13px] text-[#6b7280]">{rd.intro}</p>
      {noRecipeDishes != null && noRecipeDishes > 0 ? (
        <p className="text-[13px] font-semibold text-[#151c2c]">
          {noRecipeDishesLabel(noRecipeDishes, lang)}
        </p>
      ) : null}
      {!canEdit ? (
        <>
          <PrimaryBtn disabled>{rd.readMenu}</PrimaryBtn>
          <NoRecipeEditNotice />
        </>
      ) : (
        <>
          {open ? null : estimateLive ? (
            <GhostBtn onClick={() => setOpen(true)}>{rd.readMenu}</GhostBtn>
          ) : (
            <PrimaryBtn onClick={() => setOpen(true)}>{rd.readMenu}</PrimaryBtn>
          )}
          <MenuReaderPanel
            embedded
            canEdit
            companyId={companyId}
            hideReader={!open}
            busyExternal={false}
            locationId={locationId}
            onDone={onDone}
            onEstimated={onDone}
            estimateVariant="primary"
            onEstimateVisible={setEstimateLive}
          />
        </>
      )}
    </section>
  );
}
