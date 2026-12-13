// The A1 test URL: the list now lives in Menú › Platos.

import { redirect } from "next/navigation";
import { recipesListHref } from "@/lib/restaurant/menu-links";

export const dynamic = "force-dynamic";

export default function OldRecipesListUrl() {
  redirect(recipesListHref());
}
