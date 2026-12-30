// A card opened from the area list takes the keyboard focus (the list row it was opened from is gone while
// the card shows). Cards opened any other way do not move the focus.
import type { AppState } from "../state.svelte";

export function cardFocus(node: HTMLElement, app: AppState) {
  if (!app.focusCard) return;
  app.focusCard = false;
  node.tabIndex = -1;
  node.focus({ preventScroll: true });
}
