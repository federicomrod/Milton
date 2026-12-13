// The A1 test URL: a recipe now opens in the side panel of Menú › Platos.

import { redirect } from "next/navigation";
import { recipeHref } from "@/lib/restaurant/menu-links";

export const dynamic = "force-dynamic";

export default async function OldRecipeUrl({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(recipeHref(id));
}
