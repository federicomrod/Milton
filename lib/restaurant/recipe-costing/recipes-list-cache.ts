// lib/restaurant/recipe-costing/recipes-list-cache.ts
//
// A tiny client-side event: «a recipe changed» (saved or approved). The
// editor calls notifyRecipesChanged(); a recipes list subscribes and reads
// the API again, so the list is current without a page reload. A no-op when
// nobody is subscribed. Client-only; nothing is stored.

type Listener = () => void;

const listeners = new Set<Listener>();

export function subscribeRecipesChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function notifyRecipesChanged(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch (err) {
      console.error("[recipes-list-cache]", err);
    }
  }
}
