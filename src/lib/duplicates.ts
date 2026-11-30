// Two copies of one mod (#423): the game loads only one copy of a tech name, so Diagnose →
// Problems lists every tech name the scan found more than once, with "Keep this one". Pure.

/** What the grouping needs to know about a scanned row. */
export interface CopyLike {
  techName: string;
  path: string;
}

/** One mod found more than once. */
export interface DuplicateGroup<M extends CopyLike> {
  techName: string;
  /** Every copy, in scan order. */
  copies: M[];
}

/** The file or folder name at the end of a path. */
export function entryName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * The tech names the scan found more than once, each with its copies. Compared exactly, as the
 * scan tells mods apart (a name differing only in case can be Silo's own link to a copy, which
 * is no second copy). A tech name with a file at its name that isn't Silo's copy is left out:
 * Problems lists that under "A different build" with its own choices.
 * @param mods the scanned rows
 * @param foreignFiles file names in the mods folder that aren't Silo's copy of their mod
 */
export function duplicateCopies<M extends CopyLike>(
  mods: readonly M[],
  foreignFiles: readonly string[] = [],
): DuplicateGroup<M>[] {
  const foreign = new Set(foreignFiles.map((f) => f.toLowerCase()));
  const groups = new Map<string, M[]>();
  for (const m of mods) {
    const list = groups.get(m.techName);
    if (list) list.push(m);
    else groups.set(m.techName, [m]);
  }
  const out: DuplicateGroup<M>[] = [];
  for (const copies of groups.values()) {
    if (copies.length < 2) continue;
    if (copies.some((c) => foreign.has(entryName(c.path).toLowerCase()))) continue;
    out.push({ techName: copies[0].techName, copies });
  }
  return out;
}

/** Where a copy is, in words: its category folder in the library, or the mods folder. */
export function copyPlace(m: { path: string; organized: boolean }): string {
  if (!m.organized) return "in your mods folder";
  const parts = m.path.split(/[\\/]/);
  const folder = parts.length >= 2 ? parts[parts.length - 2] : "";
  return folder ? `in your library, ${folder}` : "in your library";
}

/**
 * The copy the game loads now, when exactly one of them shows as on; otherwise none (the scan can
 * mark two library copies of one name active, and then it can't be told which one loads).
 */
export function loadedCopy<M extends CopyLike>(copies: readonly M[], isOn: (m: M) => boolean): M | null {
  const on = copies.filter(isOn);
  return on.length === 1 ? on[0] : null;
}

// Possibly the same mod (#484): a mod saved again under another file name (FS25_Foo.zip, then
// FS25_Foo_v2.zip) has another tech name, so the game loads both and duplicateCopies can't see it.
// The scan's modDesc title and author are the signal: equal on both, with different tech names.
// It's a guess (a mod's packs can share a title), so Problems shows it as a note the user can
// answer with "Not the same mod".

/** What possiblySameMod needs to know about a scanned row. */
export interface SameModLike extends CopyLike {
  title: string | null;
  author: string | null;
  dependencies: readonly string[];
  error?: string | null;
  /** The game skips it for its name: listed, but never offered as the copy to keep. */
  ignoredDigitPrefix?: boolean;
}

/** Mods with one title and author under different tech names. */
export interface PossibleGroup<M extends SameModLike> {
  /** The sorted tech names, joined: what "Not the same mod" remembers. */
  key: string;
  /** Every readable scanned copy of those tech names, in scan order, whatever its title: what
   *  the note lists and Keep this one chooses from. */
  copies: M[];
  /** Every scanned copy of those tech names, unreadable ones too: which copy of a name loads is
   *  judged across all of them. */
  scanned: M[];
}

/** Title or author, compared without case, spacing or Unicode-form differences. */
function same(s: string | null): string {
  return (s ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The key "Not the same mod" keeps for a set of tech names: sorted, distinct, joined by "|". A new
 * copy under a third name makes another key, so the note comes back for the new set.
 * @param techNames the group's tech names
 */
export function sameModKey(techNames: readonly string[]): string {
  return [...new Set(techNames)].sort().join("|");
}

/**
 * Mods that share a modDesc title and author but not a tech name, as Problems' "Possibly the same
 * mod" lists them. A copy the game skips for its name (a second download saved as
 * `FS25_Foo (1).zip`) is listed like any other; Problems just never offers it as the one to keep.
 * Left out: rows that couldn't be read, mods with no title or no author, a group where
 * one mod needs another (an add-on that names its base mod isn't a copy of it), a group with a
 * different build in the mods folder (Problems has its own choices for that, as duplicateCopies
 * leaves it out), and groups the user said aren't the same mod.
 * @param mods the scanned rows
 * @param notSame keys (sameModKey) the user answered "Not the same mod" for
 * @param foreignFiles file names in the mods folder that aren't Silo's copy of their mod
 */
export function possiblySameMod<M extends SameModLike>(
  mods: readonly M[],
  notSame: ReadonlySet<string> = new Set(),
  foreignFiles: readonly string[] = [],
): PossibleGroup<M>[] {
  const foreign = new Set(foreignFiles.map((f) => f.toLowerCase()));
  const groups = new Map<string, M[]>();
  for (const m of mods) {
    if (m.error) continue;
    const title = same(m.title);
    const author = same(m.author);
    if (!title || !author) continue;
    const k = `${title}\u0000${author}`;
    const list = groups.get(k);
    if (list) list.push(m);
    else groups.set(k, [m]);
  }
  // Two title groups can hold the same tech names (old copies titled one way, newer ones
  // another): they're one set of mods, listed once under its key, with every copy of each name.
  const byKey = new Map<string, Set<string>>();
  for (const copies of groups.values()) {
    const names = new Set(copies.map((c) => c.techName));
    if (names.size < 2) continue;
    const key = sameModKey([...names]);
    if (!notSame.has(key)) byKey.set(key, names);
  }
  const out: PossibleGroup<M>[] = [];
  for (const [key, names] of byKey) {
    const scanned = mods.filter((m) => names.has(m.techName));
    if (scanned.some((c) => foreign.has(entryName(c.path).toLowerCase()))) continue;
    const copies = scanned.filter((m) => !m.error);
    // An add-on that names its base mod isn't a copy of it: checked over every copy listed, a
    // differently titled one included, so Keep this one never offers to remove a needed mod.
    if (copies.some((c) => c.dependencies.some((d) => d !== c.techName && names.has(d)))) continue;
    out.push({ key, copies, scanned });
  }
  return out;
}

/** Where "Not the same mod" answers are kept, in localStorage. */
export const NOT_SAME_KEY = "silo.problems.notSameMod";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The "Not the same mod" answers kept so far; empty when nothing valid is kept or storage fails.
 * @param storage where to read (defaults to localStorage)
 */
export function loadNotSame(storage: StorageLike | null = defaultStorage()): Set<string> {
  try {
    const raw = storage?.getItem(NOT_SAME_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Keep the answers; a storage failure is ignored (the note just comes back next time).
 * @param storage where to write (defaults to localStorage)
 */
export function saveNotSame(keys: ReadonlySet<string>, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(NOT_SAME_KEY, JSON.stringify([...keys].sort()));
  } catch {
    // Not kept: harmless.
  }
}

/** Something a savegame says about one of its mods. */
interface SaveLike {
  index: number;
  name: string;
  mods: readonly { modName: string }[];
  /** Set when the save couldn't be read: its mods are unknown. */
  error?: string | null;
}

/** A tech name Keep this one leaves with no copy, and what that means for the saves. */
export interface LostName {
  techName: string;
  /** The saves that use it ("My Farm (slot 2)"). */
  saves: string[];
  /** Some save couldn't be read (or none could be listed), so others may use it too. */
  unknown: boolean;
  /** Mods staying in the library that need it (title, or tech name): they won't load without it. */
  neededBy: string[];
}

/**
 * The tech names Keep this one takes out of the library (#484): those of the copies going whose
 * name no other readable copy keeps (the kept one, or any copy outside the removal). A save names its mods
 * by tech name, so each comes with the saves that use it.
 * @param removing the copies the removal plan takes out
 * @param all every scanned copy
 * @param saves the savegames, read just before confirming; null when they couldn't be read
 */
export function namesLost(
  removing: readonly CopyLike[],
  all: readonly (CopyLike & { error?: string | null; title?: string | null; dependencies?: readonly string[] })[],
  saves: readonly SaveLike[] | null,
): LostName[] {
  const going = new Set(removing.map((m) => m.path));
  const names = [...new Set(removing.map((m) => m.techName))];
  // A copy that couldn't be read keeps no name: the game can't load it either.
  return names
    .filter((t) => !all.some((m) => m.techName === t && !going.has(m.path) && !m.error))
    .map((techName) => ({
      techName,
      saves: savesUsing(techName, (saves ?? []).filter((s) => !s.error)),
      unknown: saves === null || saves.some((s) => !!s.error),
      neededBy: [
        ...new Set(
          all
            .filter((m) => !going.has(m.path) && (m.dependencies ?? []).includes(techName))
            .map((m) => m.title ?? m.techName),
        ),
      ],
    }));
}

/**
 * The savegames that use a tech name, as "My Farm (slot 2)", the way Mod sets → Savegames names
 * them. A save names its mods by tech name, so keeping a copy under another name leaves these
 * saves without the one they use.
 * @param techName the mod's tech name
 * @param saves the savegames Silo read
 */
export function savesUsing(techName: string, saves: readonly SaveLike[]): string[] {
  return saves.filter((s) => s.mods.some((m) => m.modName === techName)).map((s) => `${s.name} (slot ${s.index})`);
}
