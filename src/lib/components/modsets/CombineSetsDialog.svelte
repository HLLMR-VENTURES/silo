<script lang="ts">
  // Mod sets → Combine sets: tick the saved sets to have on together. Ticking only changes the
  // draft; the preview under the list shows what Apply would turn on and park, and Cancel throws
  // the draft away. Mount it while open (the draft starts from `initial` once).
  //   <CombineSetsDialog bind:open initial={setStore.draft()} sets={setStore.sets}
  //     preview={setStore.preview} onapply={setStore.applyCombination} ... />
  import { untrack } from "svelte";
  import Dialog from "../../ui/Dialog.svelte";
  import Button from "../../ui/Button.svelte";
  import EmptyState from "../../ui/EmptyState.svelte";
  import TextField from "../../ui/TextField.svelte";
  import VirtualList from "../library/VirtualList.svelte";
  import { formatCount, plural } from "../../plural";
  import type { Combination, Loadout } from "../../types";
  import { andList, combinableSets, type SourceSet } from "../../modsets/combine";
  import type { CombinePreview, CombineResult } from "../../modsets/modSetsStore.svelte";

  interface Props {
    open?: boolean;
    /** Every saved set. */
    sets: Loadout[];
    /** The draft to start from. */
    initial: Combination;
    preview: (draft: Combination) => CombinePreview | null;
    /** Tech names active now, and in the library (undefined before the first scan). */
    active: ReadonlySet<string>;
    library: ReadonlySet<string> | undefined;
    title: (techName: string) => string;
    /** The active mods aren't a saved set or a combination: offer to save them first. */
    unsaved?: boolean;
    /** Why nothing can be applied now (a library change runs), or "". */
    lockReason?: string;
    onsavecurrent: () => void;
    onapply: (draft: Combination, key: string) => Promise<CombineResult>;
  }

  let {
    open = $bindable(false),
    sets,
    initial,
    preview,
    active,
    library,
    title,
    unsaved = false,
    lockReason = "",
    onsavecurrent,
    onapply,
  }: Props = $props();

  const uid = $props.id();
  /** What it opened with: the draft starts there, and "stays on" is judged against it. */
  const start = untrack(() => ({ sets: [...initial.sets], on: [...initial.on], off: [...initial.off] }));
  let ticked = $state(new Set<number>(start.sets));
  let on = $state<string[]>(start.on);
  let off = $state<string[]>(start.off);
  let search = $state("");
  let applying = $state(false);
  let stale = $state(false);
  let showAll = $state(new Set<string>());

  const userSets = $derived(combinableSets(sets));
  const shown = $derived.by(() => {
    const q = search.trim().toLocaleLowerCase();
    return q ? userSets.filter((s) => s.name.toLocaleLowerCase().includes(q)) : userSets;
  });
  const draft = $derived<Combination>({ sets: [...ticked], on, off });
  const p = $derived(preview(draft));
  const r = $derived(p?.resolution);

  const count = (n: number) => `${formatCount(n)} ${plural(n, { one: "mod", other: "mods" })}`;
  const missingIn = (s: Loadout) => (library ? s.mods.filter((t) => !library.has(t)).length : 0);
  const includedBy = (from: readonly SourceSet[]) => `Included by ${andList(from.map((s) => s.name))}`;

  /** Mods that stay on and are worth saying so: in two ticked sets, or kept by another set after
   *  one that held them was unticked. */
  const keptShared = $derived.by(() => {
    if (!r) return [];
    const dropped = new Set(
      userSets.filter((s) => start.sets.includes(s.id) && !ticked.has(s.id)).flatMap((s) => s.mods),
    );
    return r.target.filter((t) => active.has(t) && ((r.sources.get(t)?.length ?? 0) > 1 || dropped.has(t)));
  });

  interface Row {
    techName: string;
    why: string;
    action?: { label: string; run: () => void };
  }

  const sections = $derived.by((): { id: string; heading: string; rows: Row[] }[] => {
    if (!r) return [];
    const from = (t: string) => r.sources.get(t) ?? [];
    const parkedByHand = new Set(r.overridden.map((o) => o.techName));
    return [
      {
        id: "blocked",
        heading: "Fix these first",
        rows: p!.blocked.map((b) => ({ techName: b.techName, why: b.reason })),
      },
      {
        id: "on",
        heading: "Turns on",
        rows: r.turnOn.map((t) => ({
          techName: t,
          why: from(t).length ? includedBy(from(t)) : "Turned on by you",
          action: { label: "Keep parked", run: () => keepParked(t) },
        })),
      },
      {
        id: "park",
        heading: "Gets parked",
        rows: r.park.map((t) => ({
          techName: t,
          why: parkedByHand.has(t) ? "You parked it" : "No ticked set includes it",
          action: parkedByHand.has(t) ? undefined : { label: "Keep on", run: () => keepOn(t) },
        })),
      },
      {
        id: "kept",
        heading: "Shared, stays on",
        rows: keptShared.map((t) => ({ techName: t, why: includedBy(from(t)) })),
      },
      {
        id: "exceptions",
        heading: "Changed by you",
        rows: [
          ...r.overridden.map((o) => ({
            techName: o.techName,
            why: `Stays parked, overriding ${andList(o.from.map((s) => s.name))}`,
            action: { label: "Follow sets", run: () => follow(o.techName) },
          })),
          ...r.extras.map((t) => ({
            techName: t,
            why: "Stays on beside the ticked sets",
            action: { label: "Follow sets", run: () => follow(t) },
          })),
        ],
      },
      {
        id: "missing",
        heading: "Not in your library",
        rows: r.missing.map((m) => ({
          techName: m.techName,
          why: m.from.length ? includedBy(m.from) : "Turned on by you",
        })),
      },
      {
        id: "pinned",
        heading: "Stays on: Silo can't park unzipped folder mods",
        rows: r.pinnedOn.map((t) => ({ techName: t, why: "Not in a ticked set" })),
      },
    ].filter((s) => s.rows.length > 0);
  });

  /** Why Apply is off, or "". */
  const whyNot = $derived(
    lockReason ||
      (!p
        ? "Silo is still reading your library."
        : r!.selected.length === 0
          ? "Tick at least one set."
          : r!.target.length === 0
            ? userSets.every((s) => !ticked.has(s.id) || s.mods.length === 0)
              ? "The ticked sets are empty. Add mods to them first."
              : r!.overridden.length > 0
                ? "You're keeping the mods in the ticked sets parked."
                : "None of the mods in the ticked sets are in your library."
            : p.blocked.length > 0
              ? "Some mods have two builds. Fix them in Diagnose → Problems first."
              : ""),
  );

  /** Rows a long list shows before "Show all", which then scrolls in a virtualized list. */
  const CAP = 50;
  /** A row's height in that list, px. */
  const ROW_HEIGHT = 40;

  function toggle(id: number) {
    const next = new Set(ticked);
    if (!next.delete(id)) next.add(id);
    ticked = next;
    stale = false;
  }
  function follow(t: string) {
    on = on.filter((x) => x !== t);
    off = off.filter((x) => x !== t);
  }
  function keepOn(t: string) {
    off = off.filter((x) => x !== t);
    on = [...on.filter((x) => x !== t), t];
  }
  function keepParked(t: string) {
    on = on.filter((x) => x !== t);
    // Only a mod a ticked set holds needs an exception to stay parked.
    if (r?.sources.has(t)) off = [...off.filter((x) => x !== t), t];
  }
  function resetExceptions() {
    on = [];
    off = [];
  }

  async function apply() {
    if (applying || whyNot || !p) return;
    applying = true;
    stale = false;
    try {
      const result = await onapply(draft, p.key);
      if (result === "stale") stale = true;
      else if (result !== "refused") open = false;
    } finally {
      applying = false;
    }
  }
</script>

{#snippet cells(row: Row)}
  <span class="mod" title={title(row.techName)}>{title(row.techName)}</span>
  <span class="why" title={row.why}>{row.why}</span>
  {#if row.action}
    <Button
      size="sm"
      variant="ghost"
      disabled={applying}
      aria-label="{row.action.label}: {title(row.techName)}"
      onclick={row.action.run}>{row.action.label}</Button
    >
  {/if}
{/snippet}

<Dialog
  bind:open
  title="Combine sets"
  description="Tick the sets you want on together. Nothing changes until you press Apply, which parks every mod no ticked set includes."
  size="lg"
  dismissible={!applying}
>
  {#if userSets.length === 0}
    <EmptyState
      icon="modSets"
      title="No mod sets yet"
      body="Save a set first: from your active mods, or in the Library select mods, then Mod sets… → New set from selection."
      level={3}
    />
  {:else}
    {#if unsaved && active.size > 0}
      <div class="unsaved">
        <span>Your current mods aren't saved as a set.</span>
        <Button size="sm" disabled={!!lockReason || applying} onclick={onsavecurrent}>Save current mods as a set</Button>
      </div>
    {/if}

    <TextField type="search" aria-label="Search your sets" placeholder="Search your sets" bind:value={search} />
    <fieldset class="sets" disabled={applying}>
      <legend class="sr-only">Sets to combine</legend>
      <ul>
        {#each shown as s (s.id)}
          {@const missing = missingIn(s)}
          <li class:ticked={ticked.has(s.id)}>
            <label>
              <input type="checkbox" checked={ticked.has(s.id)} onchange={() => toggle(s.id)} />
              <span class="name">{s.name}</span>
              <span class="count tnum"
                >{count(s.mods.length)}{missing > 0 ? `, ${formatCount(missing)} not in your library` : ""}</span
              >
            </label>
          </li>
        {:else}
          <li class="none">No set matches “{search}”.</li>
        {/each}
      </ul>
    </fieldset>

    {#if stale}
      <p class="stale" role="alert">Something changed since this preview. Check it again, then Apply.</p>
    {/if}

    {#if r}
      <p class="summary tnum" role="status">
        <strong>After Apply: {count(r.target.length + r.pinnedOn.length)} active</strong>
        ({formatCount(r.shared.length)} shared). {formatCount(r.turnOn.length)}
        {plural(r.turnOn.length, { one: "turns", other: "turn" })} on, {formatCount(r.park.length)}
        {plural(r.park.length, { one: "is", other: "are" })} parked. Now {count(active.size)} active.
      </p>

      {#each sections as s (s.id)}
        {@const all = showAll.has(s.id)}
        <section aria-labelledby="{uid}-{s.id}">
          <div class="head">
            <h3 id="{uid}-{s.id}">{s.heading} <span class="tnum">({formatCount(s.rows.length)})</span></h3>
            {#if s.id === "exceptions"}
              <Button size="sm" variant="ghost" disabled={applying} onclick={resetExceptions}>Reset all exceptions</Button>
            {/if}
          </div>
          {#if all && s.rows.length > CAP}
            <div class="long">
              <VirtualList
                items={s.rows}
                getKey={(row) => row.techName}
                rowHeight={ROW_HEIGHT}
                label={s.heading}
                itemLabel={(row) => `${title(row.techName)}, ${row.why}`}
              >
                {#snippet row(row)}<div class="row">{@render cells(row)}</div>{/snippet}
              </VirtualList>
            </div>
          {:else}
            <ul class="rows">
              {#each s.rows.slice(0, CAP) as row (row.techName)}
                <li class="row">{@render cells(row)}</li>
              {/each}
            </ul>
          {/if}
          {#if !all && s.rows.length > CAP}
            <Button size="sm" variant="ghost" onclick={() => (showAll = new Set(showAll).add(s.id))}
              >Show all {formatCount(s.rows.length)}</Button
            >
          {/if}
        </section>
      {/each}
    {/if}
  {/if}

  {#snippet footer()}
    {#if whyNot && userSets.length > 0}
      <span class="why-not" id="{uid}-why">{whyNot}</span>
    {/if}
    <Button disabled={applying} onclick={() => (open = false)}>Cancel</Button>
    <Button
      variant="primary"
      disabled={!!whyNot || applying}
      title={whyNot || undefined}
      aria-describedby={whyNot ? `${uid}-why` : undefined}
      onclick={apply}>Apply</Button
    >
  {/snippet}
</Dialog>

<style>
  .unsaved {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    font-size: var(--fs-sm);
  }
  .sets {
    margin: var(--sp-2) 0 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sets ul {
    display: grid;
    gap: 2px;
    max-height: 13rem;
    overflow-y: auto;
  }
  .sets li {
    padding: var(--sp-1) var(--sp-2);
    border-radius: var(--r-sm);
  }
  .sets li.ticked {
    background: color-mix(in srgb, var(--primary) 8%, transparent);
  }
  label {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 1.75rem;
    cursor: pointer;
  }
  input[type="checkbox"] {
    flex: none;
    width: 1rem;
    height: 1rem;
    margin: 0;
    accent-color: var(--primary);
    cursor: inherit;
  }
  .name,
  .mod {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .count {
    margin-left: auto;
    color: var(--muted);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }
  .none,
  .why,
  .why-not {
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .why-not {
    align-self: center;
    margin-right: auto;
  }
  .summary {
    margin: var(--sp-4) 0 0;
    font-size: var(--fs-sm);
  }
  .stale {
    margin: var(--sp-3) 0 0;
    color: var(--warn-text, var(--text));
    font-weight: 600;
  }
  section {
    margin-top: var(--sp-3);
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  h3 {
    margin: 0 0 var(--sp-1);
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--sp-3);
    min-height: 1.75rem;
    border-bottom: 1px solid var(--border);
    font-size: var(--fs-sm);
  }
  .row .why {
    margin-left: auto;
    text-align: right;
  }
  /* Rows here have one height, so long text is cut short instead of wrapping. */
  .long {
    height: 22rem;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .long .row {
    flex-wrap: nowrap;
    height: 100%;
    padding: 0 var(--sp-2);
  }
  .long .mod,
  .long .why {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .long .mod {
    flex: 0 1 auto;
  }
  .long .why {
    flex: 0 1 auto;
    min-width: 0;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
