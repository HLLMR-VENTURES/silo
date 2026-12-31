// Combine sets, pure: several saved sets on at once. The one resolver behind both the preview and
// Apply, so what the checklist shows is what gets written.
//
//   sources[mod] = the ticked sets that hold it
//   wanted       = (sources' mods + turned on by hand) − parked by hand
//   missing      = wanted − library
//   target       = wanted ∩ library
//   turnOn       = target − active
//   park         = active − target   (less the mods Silo can't park)
//
// Everything is worked out from scratch each time: sets are never applied one after another, and an
// unticked set is never subtracted. So a mod two sets share stays on until its last ticked set goes.
//   const r = resolveCombination({ sets, combination, active, library });
//   r.turnOn, r.park, r.sources.get("FS25_Peterbilt")   // what changes, and who includes it
import { formatCount, plural } from "../plural";
import type { Combination, Loadout } from "../types";

export type { Combination };

/** A ticked set that holds a mod. */
export interface SourceSet {
  id: number;
  name: string;
}

export interface CombineInput {
  /** Every saved set. */
  sets: readonly Loadout[];
  combination: Combination;
  /** Tech names active now. */
  active: ReadonlySet<string>;
  /** Tech names in the library. */
  library: ReadonlySet<string>;
  /** Active mods Silo can't park (unzipped folder mods): they stay on whatever is ticked. */
  pinned?: ReadonlySet<string>;
}

export interface Resolution {
  /** The ticked sets that still exist, in the order saved sets are listed. */
  selected: SourceSet[];
  /** Each mod of a ticked set, with the sets that include it. */
  sources: Map<string, SourceSet[]>;
  /** What should be on, and can be: in the library. */
  target: string[];
  /** Wanted but not in the library, with the sets that name it. They stay in those sets. */
  missing: { techName: string; from: SourceSet[] }[];
  turnOn: string[];
  park: string[];
  /** On, not wanted, and left on because Silo can't park them. */
  pinnedOn: string[];
  /** Target mods two or more ticked sets include. */
  shared: string[];
  /** Parked by hand although a ticked set includes them. */
  overridden: { techName: string; from: SourceSet[] }[];
  /** Turned on by hand and in no ticked set. */
  extras: string[];
}

/** Saved sets the user made: automatic "Before …" snapshots can't be combined. */
export function combinableSets(sets: readonly Loadout[]): Loadout[] {
  return sets.filter((s) => s.kind === "user");
}

/** Whether several sets are being combined. A combination with no sets is a detached one. */
export function isCombining(c: Combination | null): c is Combination {
  return !!c && c.sets.length > 0;
}

/** A copy with each list free of repeats and no mod both on and off (off wins). */
export function normalizeCombination(c: Combination): Combination {
  const off = [...new Set(c.off)].sort();
  const parked = new Set(off);
  const on = [...new Set(c.on)].filter((t) => !parked.has(t)).sort();
  return { sets: [...new Set(c.sets)].sort((a, b) => a - b), on, off };
}

/** Whether two combinations tick the same sets with the same manual changes (order ignored). */
export function sameCombination(a: Combination | null, b: Combination | null): boolean {
  if (a === null || b === null) return a === b;
  return JSON.stringify(normalizeCombination(a)) === JSON.stringify(normalizeCombination(b));
}

/**
 * What a combination means now.
 * @param input the saved sets, the combination and what is active and in the library
 */
export function resolveCombination(input: CombineInput): Resolution {
  const { sets, combination, active, library } = input;
  const pinned = input.pinned ?? new Set<string>();
  const ticked = new Set(combination.sets);
  const chosen = combinableSets(sets).filter((s) => ticked.has(s.id));
  const sources = new Map<string, SourceSet[]>();
  for (const s of chosen) {
    for (const t of new Set(s.mods)) {
      const list = sources.get(t);
      if (list) list.push({ id: s.id, name: s.name });
      else sources.set(t, [{ id: s.id, name: s.name }]);
    }
  }
  const off = new Set(combination.off);
  const wanted = new Set([...sources.keys(), ...combination.on].filter((t) => !off.has(t)));
  const target = [...wanted].filter((t) => library.has(t));
  const targetSet = new Set(target);
  const leaving = [...active].filter((t) => !targetSet.has(t));
  return {
    selected: chosen.map((s) => ({ id: s.id, name: s.name })),
    sources,
    target,
    missing: [...wanted].filter((t) => !library.has(t)).map((t) => ({ techName: t, from: sources.get(t) ?? [] })),
    turnOn: target.filter((t) => !active.has(t)),
    park: leaving.filter((t) => !pinned.has(t)),
    pinnedOn: leaving.filter((t) => pinned.has(t)),
    shared: target.filter((t) => (sources.get(t)?.length ?? 0) > 1),
    overridden: combination.off.filter((t) => sources.has(t)).map((t) => ({ techName: t, from: sources.get(t)! })),
    extras: combination.on.filter((t) => !off.has(t) && !sources.has(t)),
  };
}

/**
 * The combination after the user turned mods on or parked them by hand. Turning on a mod no ticked
 * set holds, or parking one a ticked set holds, becomes a visible exception; going back to what the
 * sets say drops it. Saved sets are never touched.
 * @param sources from resolveCombination
 * @param before the active mods before the change
 * @param after the active mods after it
 */
export function recordManual(
  c: Combination,
  sources: ReadonlyMap<string, unknown>,
  before: Iterable<string>,
  after: Iterable<string>,
): Combination {
  const was = new Set(before);
  const now = new Set(after);
  const on = new Set(c.on);
  const off = new Set(c.off);
  for (const t of now) {
    if (was.has(t)) continue;
    off.delete(t);
    if (!sources.has(t)) on.add(t);
  }
  for (const t of was) {
    if (now.has(t)) continue;
    on.delete(t);
    if (sources.has(t)) off.add(t);
  }
  return normalizeCombination({ sets: c.sets, on: [...on], off: [...off] });
}

/**
 * What editing combined sets does to the active mods: only the difference between what the
 * combination wanted before and after, so a mod another set still holds is never parked and a
 * difference that was already there isn't quietly applied.
 * @param before the resolution with the sets as they were
 * @param after the resolution with the edited sets
 */
export function netChange(
  before: Resolution,
  after: Resolution,
  active: ReadonlySet<string>,
  pinned: ReadonlySet<string> = new Set(),
): { on: string[]; off: string[] } {
  const was = new Set(before.target);
  const now = new Set(after.target);
  return {
    on: after.target.filter((t) => !was.has(t) && !active.has(t)),
    off: before.target.filter((t) => !now.has(t) && active.has(t) && !pinned.has(t)),
  };
}

/** The combination without any manual change to `techName`: it follows the ticked sets again. */
export function followSetsFor(c: Combination, techName: string): Combination {
  return { sets: [...c.sets], on: c.on.filter((t) => t !== techName), off: c.off.filter((t) => t !== techName) };
}

/**
 * The checklist's starting state: the current combination; else the set you switched to, when your
 * mods still match it; else nothing. Which sets are ticked is never guessed from their mods.
 * @param combination the saved combination, or null
 * @param explicitSet the id of the set last switched to and unchanged since, or null
 */
export function initialDraft(combination: Combination | null, explicitSet: number | null): Combination {
  if (isCombining(combination)) return normalizeCombination(combination);
  return { sets: explicitSet === null ? [] : [explicitSet], on: [], off: [] };
}

/**
 * Everything a preview was worked out from that could change under it. Apply refuses when this
 * differs from what the user saw.
 */
export function previewKey(
  root: string | null,
  sets: readonly Loadout[],
  draft: Combination,
  r: Resolution,
  blocked: readonly string[],
): string {
  const ticked = new Set(draft.sets);
  const sorted = (xs: Iterable<string>) => [...xs].sort();
  return JSON.stringify({
    root,
    sets: combinableSets(sets)
      .filter((s) => ticked.has(s.id))
      .map((s) => [s.id, s.name, sorted(s.mods)]),
    draft: normalizeCombination(draft),
    turnOn: sorted(r.turnOn),
    park: sorted(r.park),
    target: sorted(r.target),
    missing: sorted(r.missing.map((m) => m.techName)),
    blocked: sorted(blocked),
  });
}

/** "Base + Gauge", or "Base + Gauge + Trucks + 2 more" for a long combination. */
export function combinationName(selected: readonly { name: string }[]): string {
  const names = selected.map((s) => s.name);
  if (names.length <= 4) return names.join(" + ");
  return `${names.slice(0, 3).join(" + ")} + ${formatCount(names.length - 3)} more`;
}

/** The shared and manually changed counts, each only when there are any. */
export function combinationExtras(r: Resolution): string[] {
  const parts: string[] = [];
  if (r.shared.length > 0) parts.push(`${formatCount(r.shared.length)} shared`);
  const n = r.overridden.length + r.extras.length;
  if (n > 0) parts.push(`${formatCount(n)} ${plural(n, { one: "exception", other: "exceptions" })}`);
  return parts;
}

/** "Base + Gauge · 4 active · 1 shared". */
export function combinationLine(r: Resolution, activeCount: number): string {
  return [combinationName(r.selected), `${formatCount(activeCount)} active`, ...combinationExtras(r)].join(" · ");
}

/** "Base and Gauge" / "Base, Trucks and Gauge". */
export function andList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * What a manual change did to the combination, for its toast: which sets a park overrides, or that
 * a mod is now kept on beside them. "" when the change just went back to what the sets say.
 * @param before the combination before
 * @param after after recordManual
 * @param sources from resolveCombination
 * @param title a mod's display title
 */
export function manualNote(
  before: Combination,
  after: Combination,
  sources: ReadonlyMap<string, readonly SourceSet[]>,
  title: (t: string) => string,
): string {
  const newOff = after.off.filter((t) => !before.off.includes(t));
  const newOn = after.on.filter((t) => !before.on.includes(t));
  if (newOff.length === 1) {
    const from = sources.get(newOff[0]) ?? [];
    return ` ${title(newOff[0])} stays parked, overriding ${andList(from.map((s) => s.name))}.`;
  }
  if (newOff.length > 1) return ` ${formatCount(newOff.length)} mods now override your combined sets.`;
  if (newOn.length === 1) return ` ${title(newOn[0])} stays on beside your combined sets.`;
  if (newOn.length > 1) return ` ${formatCount(newOn.length)} mods stay on beside your combined sets.`;
  return "";
}
