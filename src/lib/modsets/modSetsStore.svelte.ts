// The mod sets App holds: the saved sets, the remembered last-applied set, and every action the
// Mod sets page, the Play menu and the Savegames tab run. Switching goes through App's guarded
// `setActiveSetTo` and its switch Undo toast; App passes those in.
//   const setStore = createModSets({ active: () => activeSet, setActiveSetTo, undo: switchUndo, ... });
//   await setStore.load();
//   setStore.state           // { kind: "custom", name: "Harvest 2026", changes: 3, ... }
//   await setStore.switchTo(set);
import { ask, askText, toast, type ConfirmFact } from "../ui";
import { reportError } from "../state/notify.svelte";
import { deleteLoadout, getLoadouts, replaceLoadoutMods, saveAutoSnapshot, saveLoadout } from "../api";
import { activeSetDiff, findLoadoutByName, loadoutNameCheck, sameMods, type ActiveSetDiff } from "../loadoutSafety";
import { formatCount, plural } from "../plural";
import { switchMessage, type SwitchUndo, type SwitchUndoOffer } from "../state/switchUndo";
import type { Combination, Loadout, Savegame } from "../types";
import {
  combinationExtras,
  combinationLine,
  combinationName,
  followSetsFor,
  initialDraft,
  isCombining,
  manualNote,
  netChange,
  normalizeCombination,
  previewKey,
  recordManual,
  resolveCombination,
  sameCombination,
  type Resolution,
} from "./combine";
import type { CombinationStore } from "./combineStore.svelte";
import {
  activeSetState,
  afterSwitch,
  loadLastApplied,
  savedAs,
  saveModStats,
  snapshotNameFor,
  storeLastApplied,
  type ActiveSetState,
  type LastApplied,
} from "./modSets";
import { activeChange, membershipMessage, type MembershipEdit } from "./membership";

export interface ModSetsDeps {
  /** Tech names active now. */
  active: () => ReadonlySet<string>;
  /** Tech names in the library, or undefined before the first scan (nothing counts as missing). */
  library: () => ReadonlySet<string> | undefined;
  /** A mod's display title. */
  title: (techName: string) => string;
  /** App's guarded switch: true = clean, false = finished with problems (reported), null =
   *  nothing changed: refused because another write or a scan runs (said so), cancelled, or it
   *  failed (reported) and the mods folder still holds the old set. */
  setActiveSetTo: (mods: string[], label: string) => Promise<boolean | null>;
  /** Wait briefly for a running library scan, so the active mods read next aren't about to be
   *  replaced by it. False when it still runs (refused, said why). */
  settle: () => Promise<boolean>;
  /** App's switch Undo toast (one at a time, with the staleness guard). */
  undo: SwitchUndo;
  /** Saving, replacing and deleting sets wait for a foreground library change. True when it
   *  refused (and said why). */
  editRefused: () => boolean;
  /** Say why something can't happen (a warn toast). */
  refuse: (why: string) => void;
  /** Why an Undo that puts the active mods back can't run now (App's activeUndoBlocked), or null.
   *  @param expected the active mods the change left */
  activeUndoBlocked: (expected: string[]) => string | null;
  /** Park these mods through the normal Park path (the "Mod sets…" toast's "Park them too"). */
  park: (techNames: string[]) => unknown;
  /** Combine sets. Left out, sets are only ever switched one at a time. */
  combine?: CombineDeps;
}

export interface CombineDeps {
  /** The saved combination of the mods folder shown. */
  store: CombinationStore;
  /** Active mods Silo can't park (unzipped folder mods). */
  pinned: () => ReadonlySet<string>;
  /** Mods with builds competing for one file name in the mods folder: tech name → what to say. */
  ambiguous: () => ReadonlyMap<string, string>;
  /** Read the mods folder again before committing. False when it couldn't (said why). */
  revalidate: () => Promise<boolean>;
}

/** What the checklist shows for a draft combination. */
export interface CombinePreview {
  resolution: Resolution;
  /** Mods this draft includes or parks that have competing builds: Apply waits for them. */
  blocked: { techName: string; reason: string }[];
  /** Hand back to applyCombination: it refuses when anything behind the preview changed. */
  key: string;
}

/** The combination the mods are on, for the Library, My sets and Play. */
export interface CombinedState {
  /** "Base + Gauge", or "Custom" after a ticked set was deleted. */
  name: string;
  /** "Base + Gauge · 4 active · 1 shared". */
  line: string;
  /** For the Library status strip, which already counts the active mods. */
  strip: string;
  /** Null before the first scan, and for a detached ("Custom") combination. */
  resolution: Resolution | null;
  /** How the active mods differ from the combination, or null when they match. */
  drift: { extra: string[]; lacking: string[] } | null;
}

/** How applyCombination went: "stale" = the preview is out of date, review it again. */
export type CombineResult = "applied" | "nothing" | "stale" | "refused";

/** What a manual change did to the combination, for its Undo toast. */
export type ManualNote = Required<Pick<SwitchUndoOffer, "blocked" | "restore">> & { suffix: string };

export interface ModSets {
  readonly sets: Loadout[];
  /** Silo couldn't read the sets (and hasn't yet), so an empty `sets` doesn't mean none. */
  readonly unread: boolean;
  readonly lastApplied: LastApplied | null;
  /** Which set the active mods are on. */
  readonly state: ActiveSetState;
  /** The set `state` names (the matching or last-applied set), if it still exists. */
  readonly current: Loadout | undefined;
  load(): Promise<void>;
  /** Confirm with the diff, switch, save a "Before …" snapshot, offer Undo. */
  switchTo(set: Loadout): Promise<void>;
  /** "Save current mods as a set" (name prompt; a duplicate name offers Replace). */
  saveCurrent(): Promise<void>;
  /** "Update from current mods": replace a set's mods with the active ones, with Undo. */
  updateFromCurrent(set: Loadout): Promise<void>;
  /** Delete a set, with Undo. */
  remove(set: Loadout): Promise<void>;
  /** "Use this save's mods": the same switch confirmation, saving a set named after the save. */
  useSave(save: Savegame): Promise<void>;
  /** Save a shared set's mods as a new set without downloading anything. Returns its id. */
  saveShared(name: string, mods: string[]): Promise<number | null>;
  /**
   * The Library's "Mod sets…" Save (#323): write every edited set at once. When the set you're on
   * is edited, its added mods turn on (or its removed ones are parked) first, so you stay on it.
   * The toast offers Undo, and "Park them too" when mods removed from sets are still on.
   * @param techNames the chosen mods
   * @param edits what to write (membership.ts)
   * @returns false when nothing was saved (refused, cancelled or failed): the dialog stays open
   */
  applyMembership(techNames: string[], edits: MembershipEdit[]): Promise<boolean>;
  /** "Mod sets…" → New set from selection: saves the mods as a set without turning any on. */
  saveSelectionAsSet(techNames: string[]): Promise<boolean>;
  /** My sets → New empty set: a named set with no mods, to fill later from the Library. */
  createEmptySet(): Promise<void>;

  /** The saved combination while several sets are combined, or null. */
  readonly combination: Combination | null;
  /** The combination as the app shows it, or null when sets aren't combined. */
  readonly combined: CombinedState | null;
  /** Read the combination of the mods folder shown (on start and when the folder changes). */
  loadCombination(): Promise<void>;
  /** The checklist's starting ticks. */
  draft(): Combination;
  /** What a draft would do, or null before the first scan. */
  preview(draft: Combination): CombinePreview | null;
  /** What saving these membership edits also does to a combination, for the dialog. */
  membershipNote(edits: MembershipEdit[]): string;
  /** Apply a previewed draft in one switch, with a "Before …" snapshot and Undo. */
  applyCombination(draft: Combination, key: string): Promise<CombineResult>;
  /** Stop combining, leaving the mods as they are ("Custom"), with Undo. */
  stopCombining(): Promise<void>;
  /** Record a change made by hand while combined. Null when the combination is unaffected. */
  noteManual(previous: readonly string[], expected: readonly string[]): ManualNote | null;
  /** Drop the manual change to one mod, turning it on or parking it to match the sets. */
  followSets(techName: string): Promise<void>;
}

/** "1 mod" / "1,204 mods". */
function modsCount(n: number): string {
  return `${formatCount(n)} ${plural(n, { one: "mod", other: "mods" })}`;
}

/**
 * Body, facts and list for a "switch the active set" confirmation.
 * @param diff what the switch changes
 * @param title display title for a tech name
 * @param missingCount mods the target names that aren't in the library
 * @param snapshotName the "Before …" snapshot Silo saves, or null when it won't save one
 */
export function switchSummary(
  diff: ActiveSetDiff,
  title: (t: string) => string,
  missingCount = diff.missing.length,
  snapshotName: string | null = null,
): { body: string; facts: ConfirmFact[]; list: string[] } {
  const on = diff.on.length;
  const off = diff.off.length;
  const facts: ConfirmFact[] = [
    { label: "Turn on", value: modsCount(on) },
    { label: "Park", value: modsCount(off) },
    ...(missingCount ? [{ label: "Not in your library", value: modsCount(missingCount) }] : []),
  ];
  const changed = [...diff.on.map((t) => `Turn on: ${title(t)}`), ...diff.off.map((t) => `Park: ${title(t)}`)];
  const list = changed.slice(0, 50);
  if (changed.length > 50) list.push(`…and ${changed.length - 50} more`);
  // "693 mods turn on." / "5 mods are parked." / "2 mods turn on and 2 are parked." (no "0 are").
  const onPart = on > 0 ? `${modsCount(on)} ${plural(on, { one: "turns", other: "turn" })} on` : "";
  const offPart =
    off > 0 ? `${on > 0 ? formatCount(off) : modsCount(off)} ${plural(off, { one: "is", other: "are" })} parked` : "";
  let body = `${[onPart, offPart].filter(Boolean).join(" and ")}. Nothing is deleted.`;
  if (missingCount)
    body += plural(missingCount, {
      one: " 1 mod in this set isn't in your library, so it stays off until you get it.",
      other: ` ${modsCount(missingCount)} in this set aren't in your library, so they stay off until you get them.`,
    });
  if (snapshotName) body += ` Silo saves your current mods as “${snapshotName}” so you can switch back.`;
  return { body, facts, list };
}

/**
 * The mod sets store.
 * @param deps App's state and guarded paths
 */
export function createModSets(deps: ModSetsDeps): ModSets {
  let sets = $state<Loadout[]>([]);
  let last = $state<LastApplied | null>(loadLastApplied());

  function setLast(v: LastApplied | null) {
    last = v;
    storeLastApplied(v);
  }

  /** `sets` has been read, so a set missing from it is really gone. */
  let setsRead = $state(false);
  /** The sets have never been read and the last try failed: "no sets" isn't known to be true. */
  let unread = $state(false);

  function currentState(): ActiveSetState {
    // Combined sets are their own state: no single set is the one you're on.
    if (combining()) return { kind: "none" };
    return activeSetState(sets, deps.active(), last, deps.library());
  }

  async function load() {
    try {
      sets = await getLoadouts();
      setsRead = true;
      unread = false;
    } catch (e) {
      unread = !setsRead;
      reportError(e, "Loading your mod sets", { retry: load, background: true });
      return;
    }
    await detachIfSetGone();
  }

  // ── Combine sets ──

  const saved = (): Combination | null => deps.combine?.store.value ?? null;

  function combining(): Combination | null {
    const c = saved();
    return isCombining(c) ? c : null;
  }

  const inCombination = (id: number) => combining()?.sets.includes(id) ?? false;

  const pinned = (): ReadonlySet<string> => deps.combine?.pinned() ?? new Set<string>();

  function resolve(c: Combination, from: readonly Loadout[] = sets): Resolution {
    return resolveCombination({
      sets: from,
      combination: c,
      active: deps.active(),
      library: deps.library() ?? new Set<string>(),
      pinned: pinned(),
    });
  }

  /** No longer combining, with the mods left as they are: "Custom". */
  const DETACHED: Combination = { sets: [], on: [], off: [] };

  /** A combination ticks a set that no longer exists. */
  function setGone(c: Combination | null): boolean {
    if (!c || !setsRead) return false;
    const have = new Set(sets.map((s) => s.id));
    return !c.sets.every((id) => have.has(id));
  }

  /**
   * After a switch: every mod of `target` that's in the library is on, and nothing else is but
   * mods Silo can't park. (A mod missing from the library may still be listed as active.)
   */
  function reached(target: readonly string[]): boolean {
    const want = new Set(target);
    const active = deps.active();
    const library = deps.library();
    const pin = pinned();
    return (
      target.every((t) => active.has(t) || (library && !library.has(t))) &&
      [...active].every((t) => want.has(t) || pin.has(t))
    );
  }

  /** A ticked set that no longer exists: leave the files alone and drop to "Custom". */
  async function detachIfSetGone() {
    if (!deps.combine || !setGone(combining())) return;
    if (await deps.combine.store.save(DETACHED))
      toast({
        message: "A set you were combining no longer exists. Your mods are unchanged and now Custom.",
        tone: "warn",
      });
  }

  async function loadCombination() {
    await deps.combine?.store.load();
    await detachIfSetGone();
  }

  /**
   * The Undo of a change that also changed the combination: refused once it changed again, and
   * puts the old one (and the set you were on) back after the mods. When a set the old one ticked
   * was deleted meanwhile, the mods come back as "Custom" instead.
   */
  function combinationUndo(before: Combination | null, lastBefore: LastApplied | null) {
    const store = deps.combine!.store;
    const after = store.value;
    const root = store.root;
    return {
      blocked: () =>
        // (Still, or back at, `before`: its save failed, so there's only the mods to put back.)
        store.root === root && (sameCombination(store.value, after) || sameCombination(store.value, before))
          ? null
          : "Can't undo: your combined sets changed since.",
      restore: async () => {
        const gone = setGone(before);
        await store.save(gone ? DETACHED : before);
        setLast(lastBefore);
        if (gone)
          toast({
            message: "A set you were combining was deleted since, so your mods are now Custom.",
            tone: "warn",
          });
      },
    };
  }

  /** An Undo toast for a change that only changed which sets are combined: no mods move. */
  function offerCombinationUndo(message: string, before: Combination | null, lastBefore: LastApplied | null) {
    const undo = combinationUndo(before, lastBefore);
    toast({
      message,
      action: {
        label: "Undo",
        run: async () => {
          const why = undo.blocked();
          if (why) toast({ message: why, tone: "warn" });
          else await undo.restore();
        },
      },
    });
  }

  /** A set was saved from the active mods: they match it now (unless sets are combined). */
  function nowOn(set: { id: number; name: string }) {
    if (combining()) return;
    if (saved()) void deps.combine!.store.save(null);
    setLast(savedAs(set));
  }

  function preview(draft: Combination): CombinePreview | null {
    const library = deps.library();
    if (!deps.combine || !library) return null;
    const r = resolve(draft);
    const ambiguous = deps.combine.ambiguous();
    const blocked = [...new Set([...r.target, ...r.park])]
      .filter((t) => ambiguous.has(t))
      .map((techName) => ({ techName, reason: ambiguous.get(techName)! }));
    return {
      resolution: r,
      blocked,
      key: previewKey(
        deps.combine.store.root,
        sets,
        draft,
        r,
        blocked.map((b) => b.techName),
      ),
    };
  }

  async function applyCombination(draft: Combination, key: string): Promise<CombineResult> {
    const c = deps.combine;
    if (!c || deps.editRefused()) return "refused";
    deps.undo.dismiss();
    // The folder, the sets and the active mods as they are now, not as the preview saw them.
    if (!(await c.revalidate())) return "refused";
    await reload();
    if (deps.editRefused()) return "refused";
    const p = preview(draft);
    if (!p || p.key !== key) return "stale";
    const r = p.resolution;
    if (p.blocked.length > 0 || r.selected.length === 0 || r.target.length === 0) return "refused";
    const next = normalizeCombination({ ...draft, sets: r.selected.map((s) => s.id) });
    const before = c.store.value;
    const lastBefore = last;
    const name = combinationName(r.selected);

    if (r.turnOn.length + r.park.length === 0) {
      if (sameCombination(before, next)) return "nothing";
      if (!(await c.store.save(next))) return "refused";
      setLast(null);
      offerCombinationUndo(`Now combining ${name}. Your mods didn't need to change.`, before, lastBefore);
      return "applied";
    }

    const previous = [...deps.active()];
    const applied = await deps.setActiveSetTo(r.target, `Combining ${name}`);
    if (applied === null) return "refused";
    // Unzipped folder mods stay on, as the preview said: that's no problem to report.
    const clean = applied || reached(r.target);
    const left = [...deps.active()];
    // The combination first, so nothing compares the new mods with the old one.
    const kept = await c.store.save(next);
    if (kept) setLast(null);
    const undo = combinationUndo(before, lastBefore);
    try {
      // Saved even with nothing active before: there's always a state to switch back to.
      await saveAutoSnapshot(`Before ${name}`, previous);
    } catch (e) {
      reportError(e, "Saving your mods before the switch");
    }
    await reload();
    deps.undo.offer({
      message: !kept
        ? `Your mods changed, but combining ${name} wasn't saved.`
        : clean
          ? `Combined ${name}.`
          : `Combining ${name} finished with problems.`,
      tone: clean && kept ? "neutral" : "warn",
      previous,
      expected: left,
      ...undo,
    });
    return "applied";
  }

  function noteManual(previous: readonly string[], expected: readonly string[]): ManualNote | null {
    const c = combining();
    if (!c || !deps.combine) return null;
    const { sources } = resolve(c);
    const next = recordManual(c, sources, previous, expected);
    if (sameCombination(c, next)) return null;
    const lastBefore = last;
    void deps.combine.store.save(next);
    return {
      suffix: manualNote(c, next, sources, deps.title),
      ...combinationUndo(c, lastBefore),
    };
  }

  async function followSets(techName: string) {
    const c = combining();
    if (!c || !deps.combine || deps.editRefused()) return;
    if (!(await deps.settle()) || deps.editRefused()) return;
    const next = followSetsFor(c, techName);
    const want = resolve(next).target.includes(techName);
    const has = deps.active().has(techName);
    const message = `${deps.title(techName)} follows your combined sets again.`;
    if (want === has || (!want && pinned().has(techName))) {
      if (await deps.combine.store.save(next)) offerCombinationUndo(message, c, last);
      return;
    }
    deps.undo.dismiss();
    const previous = [...deps.active()];
    const target = want ? [...previous, techName] : previous.filter((t) => t !== techName);
    const clean = await deps.setActiveSetTo(target, want ? "Turning on mods" : "Parking mods");
    if (clean === null) return;
    const expected = [...deps.active()];
    const lastBefore = last;
    // It couldn't be turned on or parked: it doesn't follow the sets, so the exception stays.
    const followed = deps.active().has(techName) === want;
    const saved = followed && (await deps.combine.store.save(next));
    deps.undo.offer({
      message: clean && saved ? message : switchMessage([deps.title(techName)], want, false),
      tone: clean && saved ? "neutral" : "warn",
      previous,
      expected,
      ...(saved ? combinationUndo(c, lastBefore) : {}),
    });
  }

  async function stopCombining() {
    const c = combining();
    if (!c || !deps.combine || deps.editRefused()) return;
    const lastBefore = last;
    if (await deps.combine.store.save(DETACHED))
      offerCombinationUndo("Stopped combining sets. Your mods are unchanged.", c, lastBefore);
  }

  function combinedState(): CombinedState | null {
    const c = saved();
    if (!c) return null;
    if (!isCombining(c)) {
      // Detached: "Custom", unless the mods happen to be exactly on a saved set.
      if (activeSetState(sets, deps.active(), last, deps.library()).kind !== "none") return null;
      return { name: "Custom", line: "Custom", strip: "Custom", resolution: null, drift: null };
    }
    if (!deps.library() || !setsRead) {
      const ids = new Set(c.sets);
      const name = combinationName(sets.filter((s) => ids.has(s.id))) || "Combined sets";
      return { name, line: name, strip: name, resolution: null, drift: null };
    }
    const r = resolve(c);
    const name = combinationName(r.selected);
    return {
      name,
      line: combinationLine(r, deps.active().size),
      strip: [name, ...combinationExtras(r)].join(" · "),
      resolution: r,
      drift: r.turnOn.length + r.park.length > 0 ? { extra: r.park, lacking: r.turnOn } : null,
    };
  }

  /** The net change membership edits make to the combination, or null when none. */
  function combinedChange(edits: readonly MembershipEdit[]) {
    const c = combining();
    if (!c) return null;
    const edited = sets.map((s) => {
      const e = edits.find((x) => x.set.id === s.id);
      return e ? { ...s, mods: e.mods } : s;
    });
    const after = resolve(c, edited);
    return { ...netChange(resolve(c), after, deps.active(), pinned()), wanted: new Set(after.target) };
  }

  function membershipNote(edits: MembershipEdit[]): string {
    const change = combinedChange(edits);
    if (!change || change.on.length + change.off.length === 0) return "";
    const parts = [
      change.on.length > 0 ? `turns on ${modsCount(change.on.length)}` : "",
      change.off.length > 0 ? `parks ${modsCount(change.off.length)}` : "",
    ].filter(Boolean);
    return `Your combined sets: saving also ${parts.join(" and ")}.`;
  }

  /** Reload, and say so if it fails (after a change the user made). */
  async function reload() {
    try {
      sets = await getLoadouts();
      unread = false;
    } catch (e) {
      reportError(e, "Loading your mod sets", { retry: load });
    }
  }

  /**
   * Switch the active set (already confirmed): apply, then save the "Before …" snapshot of what
   * was active, remember the new set, and offer Undo. Nothing is saved when the write was refused.
   * @param name what the toast calls it
   * @param mods the mods to make active
   * @param snapshotName the snapshot's name
   * @param target resolves the set switched to, after the switch applied (a savegame's set is
   *   saved only then)
   */
  async function perform(
    name: string,
    mods: string[],
    snapshotName: string,
    target: () => Promise<{ id: number; name: string; kind: Loadout["kind"] } | null>,
  ) {
    deps.undo.dismiss();
    // The snapshot and Undo keep the active mods from before: not while a scan may replace them.
    if (!(await deps.settle())) return;
    const previous = [...deps.active()];
    const was = currentState();
    const comboBefore = saved();
    const lastBefore = last;
    const applied = await deps.setActiveSetTo(mods, `Switching to ${name}`);
    // Refused, or failed with nothing changed (said so): no snapshot, not remembered, no Undo.
    if (applied === null) return;
    // Unzipped folder mods stay on, and App names them: that's no problem to report.
    const clean = applied || reached(mods);
    // What the switch left (mods Silo couldn't park stay on), so Undo's staleness check holds.
    // Kept now: a scan landing during the saves below could bring changes made since.
    const left = [...deps.active()];
    // Switching to one set ends Combine mode and its manual changes, once the switch got there
    // (apart from mods Silo can't park, which stay on whatever is switched to).
    let comboUndo: Partial<SwitchUndoOffer> = {};
    if (comboBefore && clean && (await deps.combine!.store.save(null)))
      comboUndo = combinationUndo(comboBefore, lastBefore);
    let snapshotId: number | null = null;
    if (previous.length > 0) {
      try {
        snapshotId = await saveAutoSnapshot(snapshotName, previous);
      } catch (e) {
        reportError(e, "Saving your mods before the switch");
      }
    }
    try {
      const t = await target();
      if (t) setLast(afterSwitch(last, t, snapshotId, was));
    } catch (e) {
      reportError(e, `Saving ${name} as a set`);
    }
    await reload();
    deps.undo.offer({
      message: clean ? `Switched to ${name}.` : `Switch to ${name} finished with problems.`,
      tone: clean ? "neutral" : "warn",
      previous,
      expected: left,
      ...comboUndo,
    });
  }

  /**
   * A switch has nothing to do. While sets are combined, mods Silo can't park don't count: they'd
   * stay on anyway, and mustn't keep you from leaving Combine mode.
   */
  function alreadyOn(diff: ActiveSetDiff): boolean {
    if (diff.on.length > 0) return false;
    const pin = saved() ? pinned() : new Set<string>();
    return diff.off.every((t) => pin.has(t));
  }

  /** A switch to mods that are already on: still ends Combine mode, with Undo. */
  async function leaveCombination(message: string, lastBefore: LastApplied | null): Promise<boolean> {
    const before = saved();
    if (!before || !(await deps.combine!.store.save(null))) return false;
    offerCombinationUndo(message, before, lastBefore);
    return true;
  }

  async function switchTo(set: Loadout) {
    // The confirmation's diff is from the active mods: not while a scan may replace them.
    if (!(await deps.settle())) return;
    const library = deps.library();
    const diff = activeSetDiff([...deps.active()], set.mods, library);
    if (alreadyOn(diff)) {
      const lastBefore = last;
      setLast(afterSwitch(last, set, null, currentState()));
      if (!(await leaveCombination(`Already using ${set.name}. Stopped combining sets.`, lastBefore)))
        toast({ message: `Already using ${set.name}.` });
      return;
    }
    const snapshotName = snapshotNameFor(set);
    const sum = switchSummary(diff, deps.title, diff.missing.length, deps.active().size ? snapshotName : null);
    if (
      !(await ask({
        title: set.kind === "auto" ? `Switch back to ${set.name}?` : `Switch to ${set.name}?`,
        body: sum.body,
        facts: sum.facts,
        list: sum.list,
        confirm: set.kind === "auto" ? "Switch back" : "Switch",
      }))
    )
      return;
    await perform(set.name, set.mods, snapshotName, async () => set);
  }

  /**
   * After a set was replaced, offer to put its previous mods back.
   * @param message what was saved
   * @param prev the set as it was
   * @param written the mods it was replaced with; Undo refuses if it changed again since
   */
  function offerReplaceUndo(
    message: string,
    prev: { id: number; name: string; mods: string[] },
    written: string[],
  ) {
    toast({
      message,
      action: {
        label: "Undo",
        run: async () => {
          const now = sets.find((l) => l.id === prev.id);
          if (!now || !sameMods(now.mods, written)) {
            toast({ message: `Can't undo: ${prev.name} changed since.`, tone: "warn" });
            return;
          }
          if (deps.editRefused()) return;
          try {
            await saveLoadout(prev.id, prev.name, prev.mods);
            await reload();
          } catch (e) {
            reportError(e, "Undoing the change to the set");
            // The set may be gone (deleted, or pruned): show the list as it is now.
            await reload();
          }
        },
      },
    });
  }

  const userSets = () => sets.filter((l) => l.kind !== "auto");

  /**
   * Ask for a set name, refusing a combined set's: replacing one with a whole selection would
   * quietly change what the combination means.
   */
  async function askSetName(title: string): Promise<string | null> {
    const name = await askText({
      title,
      label: "Name",
      confirm: "Save",
      validate: (v) => {
        const hit = findLoadoutByName(v, userSets());
        if (hit && inCombination(hit.id))
          return { error: `${hit.name} is one of the sets you're combining. Choose another name.` };
        return loadoutNameCheck(
          v,
          userSets().map((l) => l.name),
        );
      },
    });
    return name === null || !name.trim() ? null : name.trim();
  }

  /**
   * Save `mods` under a name the user gave (a duplicate name they accepted replaces that set).
   * @param created what to say for a new set
   * @param replaced what to say when it replaced a set, given that set's name
   * @param onSaved told which set holds the mods now
   */
  async function writeSet(
    name: string,
    mods: string[],
    created: string,
    replaced: (name: string) => string,
    onSaved: (set: { id: number; name: string }) => void,
  ): Promise<boolean> {
    const existing = findLoadoutByName(name, userSets());
    try {
      if (existing) {
        const prev = { id: existing.id, name: existing.name, mods: [...existing.mods] };
        await saveLoadout(existing.id, existing.name, mods);
        onSaved(existing);
        await reload();
        offerReplaceUndo(replaced(prev.name), prev, mods);
      } else {
        const id = await saveLoadout(null, name, mods);
        onSaved({ id, name });
        await reload();
        toast({ message: created });
      }
      return true;
    } catch (e) {
      reportError(e, "Saving the set");
      // The set may be gone (deleted, or pruned): show the list as it is now.
      await reload();
      return false;
    }
  }

  const savedCurrentTo = (name: string) => `Saved your current mods to ${name}.`;

  async function saveCurrent() {
    if (deps.editRefused()) return;
    const name = await askSetName("Save current mods as a set");
    if (name === null || deps.editRefused()) return;
    const current = [...deps.active()];
    await writeSet(name, current, `Saved your ${modsCount(current.length)} as ${name}.`, savedCurrentTo, nowOn);
  }

  async function saveSelectionAsSet(techNames: string[]): Promise<boolean> {
    if (techNames.length === 0 || deps.editRefused()) return false;
    const name = await askSetName("New set from selection");
    if (name === null || deps.editRefused()) return false;
    const mods = [...new Set(techNames)];
    // Nothing is turned on, so which set you're on doesn't change.
    return writeSet(
      name,
      mods,
      `Saved ${modsCount(mods.length)} as ${name}. No mods were turned on.`,
      (existing) => `Replaced ${existing} with the ${modsCount(mods.length)} you selected. No mods were turned on.`,
      () => {},
    );
  }

  async function createEmptySet() {
    if (deps.editRefused()) return;
    const name = (
      await askText({
        title: "New empty set",
        label: "Name",
        confirm: "Create",
        // No "Replace" here: that would empty a set you already have.
        validate: (v) => {
          if (!v.trim()) return { error: "Give the set a name" };
          const hit = findLoadoutByName(v, userSets());
          return hit ? { error: `You already have a set called ${hit.name}.` } : null;
        },
      })
    )?.trim();
    if (!name || deps.editRefused()) return;
    try {
      await saveLoadout(null, name, []);
      await reload();
      toast({ message: `Created ${name}. To fill it, select mods in the Library, then use Mod sets…` });
    } catch (e) {
      reportError(e, "Saving the set");
      await reload();
    }
  }

  async function updateFromCurrent(set: Loadout) {
    // Automatic snapshots are pruned after five more switches: keep edits in a set of your own.
    if (set.kind === "auto") {
      deps.refuse(`${set.name} is an automatic set. Save your current mods as a new set instead.`);
      return;
    }
    if (inCombination(set.id)) {
      deps.refuse(`${set.name} is one of the sets you're combining. Save your current mods as a new set instead.`);
      return;
    }
    if (deps.editRefused()) return;
    const current = [...deps.active()];
    const d = activeSetDiff(set.mods, current);
    const added = d.on.length === 0 ? "None" : formatCount(d.on.length);
    const removed = d.off.length === 0 ? "none" : formatCount(d.off.length);
    if (
      !(await ask({
        title: `Replace ${set.name} with your current ${modsCount(current.length)}?`,
        body:
          `It had ${formatCount(set.mods.length)}. ${added} ${plural(d.on.length, { one: "is", other: "are" })} added and ${removed} removed. ` +
          "Your active mods aren't changed.",
        confirm: "Replace",
      }))
    )
      return;
    if (deps.editRefused()) return;
    const prev = { id: set.id, name: set.name, mods: [...set.mods] };
    try {
      await saveLoadout(set.id, set.name, current);
      nowOn(set);
      await reload();
      offerReplaceUndo(savedCurrentTo(prev.name), prev, current);
    } catch (e) {
      reportError(e, "Saving the set");
      // The set may be gone (deleted, or pruned): show the list as it is now.
      await reload();
    }
  }

  async function remove(set: Loadout) {
    if (deps.editRefused()) return;
    const combined = inCombination(set.id) ? combining() : null;
    if (
      !(await ask({
        title: `Delete ${set.name}?`,
        body: combined
          ? "It's one of the sets you're combining. Your mods aren't affected: they stay as they are, and Silo calls them Custom."
          : "Your mods aren't affected.",
        confirm: "Delete",
        tone: "danger",
      }))
    )
      return;
    if (deps.editRefused()) return;
    // Kept for Undo: saving it again recreates it with the same name, kind and mods (new id).
    const copy = { name: set.name, mods: [...set.mods], kind: set.kind };
    const wasLast = last?.id === set.id ? last : null;
    try {
      // (`combined` was read before the delete: the combination it belonged to.)
      await deleteLoadout(set.id);
      if (wasLast) setLast(null);
      if (combined) {
        await deps.combine!.store.save(DETACHED);
        setLast(null);
      }
      await reload();
      toast({
        message: combined
          ? `Deleted ${copy.name}. Your mods are unchanged and now Custom.`
          : `Deleted ${copy.name}.`,
        action: {
          label: "Undo",
          run: async () => {
            if (deps.editRefused()) return;
            try {
              const id =
                copy.kind === "auto"
                  ? await saveAutoSnapshot(copy.name, copy.mods)
                  : await saveLoadout(null, copy.name, copy.mods);
              if (wasLast && last === null) setLast({ ...wasLast, id });
              await reload();
              // Still the detached combination the delete left: tick the restored set again.
              const now = saved();
              if (combined && now && !isCombining(now))
                await deps.combine!.store.save({
                  ...combined,
                  sets: combined.sets.map((x) => (x === set.id ? id : x)),
                });
            } catch (e) {
              reportError(e, "Restoring the set");
            }
          },
        },
      });
    } catch (e) {
      reportError(e, "Deleting the set");
    }
  }

  async function useSave(s: Savegame) {
    // Which of the save's mods are in the library, and the diff, are read from the last scan:
    // not while a scan may replace it.
    if (!(await deps.settle())) return;
    const library = deps.library();
    if (!library) {
      deps.refuse("Wait for Silo to finish reading your library.");
      return;
    }
    const { present, missing } = saveModStats(s, library);
    if (present.length === 0) {
      deps.refuse(`None of ${s.name}'s mods are in your library yet.`);
      return;
    }
    if (deps.editRefused()) return;
    const target = present.map((m) => m.modName);
    // Reuse a set of the same name only when it already holds exactly these mods.
    const reuse = () =>
      sets.find((l) => l.kind !== "auto" && l.name.trim() === s.name.trim() && sameMods(l.mods, target));
    const saveSet = async () => {
      const hit = reuse();
      if (hit) return hit;
      const id = await saveLoadout(null, s.name, target);
      return { id, name: s.name, kind: "user" as const };
    };
    const diff = activeSetDiff([...deps.active()], target, library);
    if (alreadyOn(diff)) {
      try {
        const t = await saveSet();
        const lastBefore = last;
        setLast(savedAs(t));
        await reload();
        const message = `You're already using ${s.name}'s mods. Saved them as a set.`;
        if (!(await leaveCombination(message, lastBefore))) toast({ message });
      } catch (e) {
        reportError(e, `Saving ${s.name}'s mods as a set`);
      }
      return;
    }
    const snapshotName = `Before ${s.name}`;
    // The missing mods are said once, in `note` (they aren't saved into the set, so the summary's
    // "stays off until you get it" would be wrong here).
    const sum = switchSummary(diff, deps.title, 0, deps.active().size ? snapshotName : null);
    const note =
      missing.length > 0
        ? plural(missing.length, {
            one: " 1 mod the save used isn't in your library and is left out.",
            other: ` ${modsCount(missing.length)} the save used aren't in your library and are left out.`,
          })
        : "";
    if (
      !(await ask({
        title: `Use ${s.name}'s mods?`,
        body: `Silo saves ${modsCount(present.length)} from this save as a set called ${s.name} and switches to it.${note} ${sum.body}`,
        facts: sum.facts,
        list: sum.list,
        confirm: "Switch",
      }))
    )
      return;
    await perform(s.name, target, snapshotName, saveSet);
  }

  async function saveShared(name: string, mods: string[]): Promise<number | null> {
    if (deps.editRefused()) return null;
    try {
      const id = await saveLoadout(null, name.trim() || "Shared set", mods);
      await reload();
      return id;
    } catch (e) {
      reportError(e, "Saving the shared set");
      return null;
    }
  }

  async function applyMembership(techNames: string[], edits: MembershipEdit[]): Promise<boolean> {
    if (edits.length === 0) return true;
    if (deps.editRefused()) return false;
    if (!(await deps.settle())) return false;
    if (deps.editRefused()) return false; // a write that started during the wait
    const st = currentState();
    // Combined: only the net change across the ticked sets, so a mod another one holds stays on.
    const combined = combinedChange(edits);
    const change = combined ?? activeChange(edits, st.kind === "none" ? null : st.id, deps.active());
    const previous = [...deps.active()];
    // null: the active mods didn't need to change; else whether that switch was clean.
    let switched: boolean | null = null;
    if (change.on.length + change.off.length > 0) {
      const target = new Set(previous);
      for (const t of change.on) target.add(t);
      for (const t of change.off) target.delete(t);
      deps.undo.dismiss();
      const label = change.on.length > 0 ? "Turning on mods" : "Parking mods";
      switched = await deps.setActiveSetTo([...target], label);
      if (switched === null) return false; // refused, cancelled or failed: nothing changed
    }
    // What the switch left, kept now for Undo's staleness check: a scan landing during the save
    // below could bring changes made since.
    const expected = [...deps.active()];
    const before = edits.map((e) => ({ id: e.set.id, name: e.set.name, mods: [...e.set.mods] }));
    const written = new Map(edits.map((e) => [e.set.id, e.mods]));
    try {
      await replaceLoadoutMods(edits.map((e) => ({ id: e.set.id, mods: e.mods })));
    } catch (e) {
      reportError(e, "Saving your mod sets");
      await reload();
      // The mods were switched for a save that didn't happen: offer to put them back.
      if (switched !== null)
        deps.undo.offer({
          message: "Your mod sets weren't saved, but your active mods changed.",
          tone: "warn",
          previous,
          expected,
        });
      return false;
    }
    await reload();
    const names = techNames.map(deps.title);
    let message = membershipMessage(names, edits);
    if (switched !== null) {
      const changed = [...change.on, ...change.off].map(deps.title);
      message += ` ${switchMessage(changed, change.on.length > 0, switched)}`;
    }
    // Never offer to park a mod the combined sets still hold.
    const removed = [...new Set(edits.flatMap((e) => e.removed))].filter((t) => !combined?.wanted.has(t));
    const offer = () => {
      const stillOn = removed.filter((t) => deps.active().has(t));
      toast({
        message,
        tone: switched === false ? "warn" : "neutral",
        secondaryAction:
          stillOn.length > 0
            ? { label: stillOn.length === 1 ? "Park it too" : "Park them too", run: () => void deps.park(removed.filter((t) => deps.active().has(t))) }
            : undefined,
        action: { label: "Undo", run: undo },
      });
    };
    const undo = async () => {
      // A running scan first (it may change the active mods, and saving sets can go on meanwhile):
      // every check below must still hold when the write starts.
      if (switched !== null && !(await deps.settle())) return offer();
      const stale = before.find((b) => {
        const now = sets.find((l) => l.id === b.id);
        return !now || !sameMods(now.mods, written.get(b.id) ?? []);
      });
      if (stale) {
        toast({ message: `Can't undo: ${stale.name} changed since.`, tone: "warn" });
        return;
      }
      if (deps.editRefused()) return;
      if (switched !== null) {
        const why = deps.activeUndoBlocked(expected);
        if (why) {
          toast({ message: why, tone: "warn" });
          return;
        }
        // Refused (Silo is busy, and said so): offer the same Undo again.
        if ((await deps.setActiveSetTo(previous, "Switching back")) === null) return offer();
      }
      try {
        await replaceLoadoutMods(before.map((b) => ({ id: b.id, mods: b.mods })));
        await reload();
      } catch (e) {
        reportError(e, "Undoing the change to your mod sets");
      }
    };
    offer();
    return true;
  }

  return {
    get sets() {
      return sets;
    },
    get unread() {
      return unread;
    },
    get lastApplied() {
      return last;
    },
    get state() {
      return currentState();
    },
    get current() {
      const s = currentState();
      return s.kind === "none" ? undefined : sets.find((l) => l.id === s.id);
    },
    load,
    switchTo,
    saveCurrent,
    updateFromCurrent,
    remove,
    useSave,
    saveShared,
    applyMembership,
    saveSelectionAsSet,
    createEmptySet,
    get combination() {
      return combining();
    },
    get combined() {
      return combinedState();
    },
    loadCombination,
    draft() {
      const st = activeSetState(sets, deps.active(), last, deps.library());
      // Only a set you switched to (or saved) yourself, not one that merely matches.
      const explicit =
        st.kind === "set" &&
        (last?.id === st.id || last?.before?.id === st.id) &&
        userSets().some((s) => s.id === st.id)
          ? st.id
          : null;
      return initialDraft(saved(), explicit);
    },
    preview,
    membershipNote,
    applyCombination,
    noteManual,
    followSets,
    stopCombining,
  };
}
