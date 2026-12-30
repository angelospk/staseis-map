<script lang="ts">
  // A card's service disruptions (disruptions.ts), one short row each: «(warn icon) Εκτροπή 724 · 2/11–3/11   ΟΑΣΑ ›».
  // The whole row opens the notice: the title alone does not say what changes (contract). lines: the card's lines;
  // a stop card names which of them the notice is about.
  import { alertImpact, alertSafeUrl, dateRange, shortTitle, type Disruption } from "../disruptions";
  import Icon from "./Icon.svelte";

  let { alerts, lines = [] }: { alerts: Disruption[]; lines?: string[] } = $props();
  const native = (id: string) => id.slice(id.indexOf(":") + 1);
</script>

{#if alerts.length}
  <ul class="dis" aria-label="Ανακοινώσεις">
    {#each alerts as a (a.id)}
      {@const which = a.lines.filter(l => lines.includes(l)).map(native).join(", ")}
      {@const when = dateRange(a)}
      {@const href = alertSafeUrl(a.url)}
      {@const impact = alertImpact(a)}
      <li><details><summary><span class="t"><Icon name="warn" size={13} /> <b class="tag">{shortTitle(a)}</b>{which ? ` ${which}` : ""}{when ? ` · ${when}` : ""}</span>
        <span class="src" aria-hidden="true">›</span></summary>
        <p>{a.title}{#if href} <a href={href} target="_blank" rel="noopener">{a.source === "oasa" ? "ΟΑΣΑ" : "Πηγή"} ›</a>{/if}</p>
        {#if impact === "diversion"}
          <small class="hint">Ο χάρτης δείχνει την κανονική διαδρομή — ο ΟΑΣΑ δεν παρέχει γεωμετρία εκτροπής.</small>
        {/if}
      </details></li>
    {/each}
  </ul>
{/if}

<style>
  .dis { list-style: none; margin: 0 0 8px; padding: 0; }
  .dis li + li { margin-top: 4px; }
  details { border-radius: 8px; background: var(--warn-bg); }
  summary { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 10px; cursor: pointer; }
  .tag { font-weight: 700; }
  details p { margin: 0; padding: 0 10px 9px 31px; color: var(--muted); font-size: 12px; }
  details .hint { display: block; margin: -4px 0 0; padding: 0 10px 9px 31px; color: var(--muted); font-size: 12px; }
  details p a { color: var(--accent); }
  a { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 10px; border-radius: 8px; background: var(--warn-bg);
    color: var(--fg); font-size: 13px; text-decoration: none; }
  .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .src { flex: none; color: var(--accent); font-size: 12px; font-weight: 600; }
  summary:hover .t { text-decoration: underline; text-underline-offset: 3px; }
  a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) { a { min-height: 44px; } }
</style>
