// TEMPORARY (A1): unstyled test page, replaced by the A2 screen. Do not style.

import { RecipeEditTemp } from "./RecipeEditTemp";

export const dynamic = "force-dynamic";

export default async function RecipePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RecipeEditTemp menuItemId={id} />;
}
