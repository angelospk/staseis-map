<script lang="ts" module>
  import type { Snippet } from "svelte";

  export interface RadioOption<T extends string = string> {
    value: T;
    label: string;
    extra?: Snippet;
  }
</script>

<script lang="ts" generics="T extends string">

  let {
    options,
    value,
    label,
    onchange,
    class: className = "",
  }: {
    options: readonly RadioOption<T>[];
    value: T;
    label: string;
    onchange: (value: T) => void;
    class?: string;
  } = $props();

  let groupEl: HTMLDivElement | undefined = $state();
  const activeIndex = $derived(Math.max(0, options.findIndex(o => o.value === value)));

  // Arrow keys, Home and End move and select within the radiogroup; the newly checked radio gets focus.
  function onKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || !options.length) return;
    const len = options.length;
    const to = {
      ArrowLeft: -1,
      ArrowUp: -1,
      ArrowRight: 1,
      ArrowDown: 1,
      Home: -len,
      End: len,
    }[e.key];
    if (to == null) return;
    e.preventDefault();
    const nextIdx = Math.abs(to) === len
      ? (to < 0 ? 0 : len - 1)
      : (activeIndex + to + len) % len;
    const next = options[nextIdx];
    if (!next) return;
    onchange(next.value);
    groupEl?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus();
  }
</script>

<div bind:this={groupEl} class={className ? `seg ${className}` : "seg"} role="radiogroup" aria-label={label}>
  {#each options as opt, i (opt.value)}
    {#if opt.extra}
      <span class={value === opt.value ? "seg-item on" : "seg-item"}>
        <button
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          tabindex={i === activeIndex ? 0 : -1}
          onclick={() => onchange(opt.value)}
          onkeydown={onKey}
        >{opt.label}</button>
        {@render opt.extra()}
      </span>
    {:else}
      <button
        type="button"
        role="radio"
        aria-checked={value === opt.value}
        tabindex={i === activeIndex ? 0 : -1}
        onclick={() => onchange(opt.value)}
        onkeydown={onKey}
      >{opt.label}</button>
    {/if}
  {/each}
</div>

<style>
  .seg { display: flex; padding: 2px; border-radius: 9px; background: var(--control); }
  .seg button { flex: 1; min-height: 30px; border: 0; border-radius: 7px; background: none; color: inherit; cursor: pointer; font: inherit; font-size: 12px; }
  .seg button[aria-checked="true"] { background: var(--panel); box-shadow: 0 1px 3px rgba(0, 0, 0, .2); font-weight: 600; }
  .seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .seg-item { display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
</style>
