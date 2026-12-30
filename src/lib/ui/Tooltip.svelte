<script module lang="ts">
  // At most one tooltip is visible at a time across all Tooltip instances.
  let closeActive: (() => void) | null = null;
</script>

<script lang="ts">
  // Accessible DOM tooltip (WCAG 2.2 SC 1.4.13, SCR39):
  // - Hoverable: pointer can move from the trigger onto the tooltip surface without closing it.
  // - Persistent: stays open until blur, mouseleave, or Escape.
  // - Dismissible: Escape closes it immediately without moving keyboard focus.
  import type { Snippet } from "svelte";

  let { text, disabled = false, delayMs = 350, children }: {
    text: string;
    disabled?: boolean;
    delayMs?: number;
    children: Snippet<[string | undefined]>;
  } = $props();

  const tipId = $props.id();
  let open = $state(false);
  let dismissed = $state(false);
  let hovering = false;
  let focused = false;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  function clearTimers() {
    if (openTimer !== undefined) { clearTimeout(openTimer); openTimer = undefined; }
    if (closeTimer !== undefined) { clearTimeout(closeTimer); closeTimer = undefined; }
  }

  function hideNow() {
    clearTimers();
    open = false;
    if (closeActive === hideNow) closeActive = null;
  }

  function showNow() {
    if (disabled || dismissed || !text) return;
    clearTimers();
    if (closeActive && closeActive !== hideNow) closeActive();
    closeActive = hideNow;
    open = true;
  }

  function scheduleOpen() {
    if (disabled || dismissed || !text) return;
    clearTimers();
    if (delayMs <= 0) { showNow(); return; }
    openTimer = setTimeout(showNow, delayMs);
  }

  function scheduleClose() {
    clearTimers();
    closeTimer = setTimeout(() => {
      if (!hovering && !focused) hideNow();
    }, 120);
  }

  function onPointerEnter(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    hovering = true;
    clearTimers();
    if (!open && !dismissed && !disabled) scheduleOpen();
  }

  function onPointerLeave(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    hovering = false;
    if (!focused) dismissed = false;
    scheduleClose();
  }

  function onFocusIn(e: FocusEvent) {
    // Only keyboard focus holds a tooltip open: a tap or click also focuses, and would leave it stuck.
    focused = !!(e.target as Element | null)?.matches?.(":focus-visible");
    if (focused && !disabled && !dismissed) showNow();
  }

  function onFocusOut(e: FocusEvent) {
    const wrap = e.currentTarget as HTMLElement | null;
    if (wrap && e.relatedTarget instanceof Node && wrap.contains(e.relatedTarget)) return;
    focused = false;
    if (!hovering) dismissed = false;
    if (!hovering) hideNow();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      dismissed = true;
      hideNow();
    }
  }

  let wrap: HTMLDivElement | undefined = $state();

  $effect(() => {
    const el = wrap;
    if (!el) return;
    el.addEventListener("pointerenter", onPointerEnter);
    el.addEventListener("pointerleave", onPointerLeave);
    return () => {
      el.removeEventListener("pointerenter", onPointerEnter);
      el.removeEventListener("pointerleave", onPointerLeave);
    };
  });

  $effect(() => {
    if (disabled) {
      dismissed = false;
      hideNow();
    }
  });

  $effect(() => () => hideNow());

  const shown = $derived(open && !disabled && !!text);
</script>

<svelte:window onkeydowncapture={onKeyDown} />

<div
  class="tip-wrap"
  bind:this={wrap}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
>
  {@render children(shown ? tipId : undefined)}
  {#if shown}
    <div class="tip-bridge">
      <span id={tipId} role="tooltip" class="tip">{text}</span>
    </div>
  {/if}
</div>

<style>
  .tip-wrap {
    position: relative;
    display: flex;
  }
  .tip-bridge {
    position: absolute;
    right: 100%;
    top: 50%;
    translate: 0 -50%;
    padding-right: 10px;
    z-index: 10;
  }
  .tip {
    display: block;
    width: max-content;
    max-width: 220px;
    padding: 6px 9px;
    border-radius: 8px;
    background: var(--panel);
    color: var(--fg);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
    font-size: 12px;
    line-height: 1.35;
    white-space: normal;
    text-align: left;
    pointer-events: auto;
  }
</style>
