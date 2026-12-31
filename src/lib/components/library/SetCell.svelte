<script lang="ts">
  // The saved sets holding a mod (the list's Mod sets column, and the card's footer). A click opens
  // "Mod sets…" for it, to tick or untick sets. Like a row's other controls it's tabindex -1: from
  // the keyboard, the row's menu has "Mod sets…".
  //   <SetCell names={["Harvest", "MP"]} title="Courseplay" onopen={() => ...} />
  import Icon from "../../ui/Icon.svelte";

  interface Props {
    names: readonly string[];
    /** The mod's title, for the button's name. */
    title: string;
    onopen: () => void;
  }

  let { names, title, onopen }: Props = $props();

  /** Two names, then how many more. */
  const shown = $derived(
    names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", "),
  );
  const label = $derived(names.length > 0 ? `Mod sets for ${title}: ${names.join(", ")}` : `Add to set: ${title}`);
</script>

<button
  type="button"
  class="set-cell"
  class:empty={names.length === 0}
  tabindex={-1}
  aria-label={label}
  title={label}
  onclick={onopen}
>
  <Icon name="modSets" size={13} />
  <span class="names">{names.length > 0 ? shown : "Add to set"}</span>
</button>

<style>
  .set-cell {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    max-width: 100%;
    min-width: 0;
    min-height: 1.5rem;
    padding: 0 var(--sp-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--fs-xs);
    cursor: pointer;
  }
  .set-cell:hover {
    border-color: color-mix(in srgb, var(--primary) 45%, var(--border));
  }
  .set-cell.empty {
    border-color: transparent;
    color: var(--text-muted);
  }
  .set-cell.empty:hover {
    border-color: var(--border);
    color: var(--text);
  }
  .set-cell :global(svg) {
    flex: none;
  }
  .names {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
