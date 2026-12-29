<script lang="ts">
  // Responsive overlay container: a native modal <dialog> (showModal()) on narrow viewports (<= 719px)
  // so the browser handles top-layer stacking, background inertness and Tab trapping; a non-modal
  // positioned <dialog> (show()) on desktop with explicit focus entry, natural Tab exit (opt-in trapTab)
  // and focus return.
  // Keeping a single <dialog> element preserves child DOM and component state across 719px resizes and
  // modal/non-modal transitions (such as TripPlanner folding or map picking).
  import { untrack, type Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";

  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

  let {
    open = true,
    modal = true,
    hidden = false,
    trapTab = false,
    id,
    label,
    labelledby,
    initialFocus,
    onclose,
    oncancel,
    children,
  }: {
    open?: boolean;
    modal?: boolean;
    hidden?: boolean;
    trapTab?: boolean;
    id?: string;
    label?: string;
    labelledby?: string;
    initialFocus?: (dlg: HTMLDialogElement) => void;
    onclose: () => void;
    oncancel?: () => void;
    children: Snippet;
  } = $props();

  const narrow = new MediaQuery("(max-width: 719px)");
  const isModal = $derived(modal && narrow.current);

  let dlg = $state<HTMLDialogElement>();
  let prevFocus: HTMLElement | null = null;
  let wasOpen = false;
  let mode: "closed" | "modal" | "popover" = "closed";

  function focusables(root: HTMLElement): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => {
      if (el.closest("[hidden], [inert]")) return false;
      const details = el.closest("details:not([open])");
      if (details && el.closest("summary")?.parentElement !== details) return false;
      return el.getClientRects().length > 0;
    });
  }

  function enterFocus(d: HTMLDialogElement) {
    if (initialFocus) {
      initialFocus(d);
      if (d.contains(document.activeElement)) return;
    }
    if (!d.contains(document.activeElement)) d.focus();
  }

  function restoreFocus(d?: HTMLDialogElement) {
    const target = prevFocus;
    prevFocus = null;
    if (!target?.isConnected) return;
    // Do not steal focus if another dialog or control has already claimed it.
    if (document.querySelector("dialog[open]")) return;
    const active = document.activeElement;
    if (active && active !== document.body && (!d || !d.contains(active))) return;
    target.focus();
  }

  $effect(() => {
    const d = dlg;
    const shouldOpen = open && !hidden;
    const wantMode: "closed" | "modal" | "popover" = !shouldOpen ? "closed" : isModal ? "modal" : "popover";
    if (!d || !d.isConnected) return;

    untrack(() => {
      if (wantMode === "closed") {
        if (d.open) d.close();
        mode = "closed";
        if (!open && wasOpen) {
          wasOpen = false;
          restoreFocus(d);
        }
        return;
      }

      const firstOpen = !wasOpen;
      if (firstOpen) {
        prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        wasOpen = true;
      }

      if (mode === wantMode && d.open) return;

      // Preserve focus inside the sheet when switching between modal and non-modal (e.g. viewport resize).
      const activeInside =
        !firstOpen && document.activeElement instanceof HTMLElement && d.contains(document.activeElement)
          ? document.activeElement
          : null;

      if (d.open) d.close();
      if (wantMode === "modal") d.showModal();
      else d.show();
      mode = wantMode;

      if (activeInside?.isConnected) {
        activeInside.focus();
      } else if (firstOpen) {
        enterFocus(d);
      } else if (!d.contains(document.activeElement)) {
        d.focus();
      }
    });
  });

  // Cleanup on unmount: close dialog and restore focus if nothing else claimed it.
  $effect(() => {
    const d = dlg;
    return () => {
      if (d?.open) d.close();
      mode = "closed";
      if (wasOpen) {
        wasOpen = false;
        restoreFocus(d);
      }
    };
  });

  function handleCancel(e: Event) {
    e.preventDefault();
    if (oncancel) oncancel();
    else onclose();
  }

  function handleKeydown(e: KeyboardEvent) {
    const d = dlg;
    if (!d) return;
    if (e.key === "Escape") {
      if (isModal) {
        e.stopPropagation();
        e.preventDefault();
        if (oncancel) oncancel();
        else onclose();
      }
      return;
    }
    if (e.key !== "Tab" || (!isModal && !trapTab)) return;
    const list = focusables(d);
    if (!list.length) {
      e.preventDefault();
      d.focus();
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === d || !d.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !d.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dlg}
  {id}
  class="modal-sheet"
  tabindex="-1"
  aria-label={label}
  aria-labelledby={labelledby}
  oncancel={handleCancel}
  onkeydown={handleKeydown}
>
  {@render children()}
</dialog>

<style>
  dialog.modal-sheet {
    position: static;
    inset: auto;
    display: flex;
    flex-direction: column;
    width: 100%;
    min-height: 0;
    max-width: none;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    overflow: visible;
  }
  dialog.modal-sheet:not([open]) {
    display: none;
  }
  dialog.modal-sheet:focus {
    outline: none;
  }
  dialog.modal-sheet:modal {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100dvh;
    max-width: none;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: var(--bg);
    color: var(--fg);
    overscroll-behavior: contain;
    overflow: hidden;
  }
  dialog.modal-sheet::backdrop {
    background: var(--bg);
  }
</style>
