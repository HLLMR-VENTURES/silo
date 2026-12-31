// The combination of the mods folder shown: which saved sets are on together, and what was
// changed by hand. Kept in the database per mods folder (so an FS25 profile's folder has its own).
// Saving changes no mod files.
//   const combos = createCombinationStore(() => roots[0] ?? null);
//   await combos.load();                 // after the folder is known, and when it changes
//   await combos.save({ sets: [1, 3], on: [], off: [] });
import { getCombination, setCombination } from "../api";
import { reportError } from "../state/notify.svelte";
import type { Combination } from "../types";
import { normalizeCombination } from "./combine";

export interface CombinationStore {
  /** The saved combination of the folder loaded, or null. */
  readonly value: Combination | null;
  /** The folder `value` was read from, or null before a read worked. */
  readonly root: string | null;
  /** Read the folder shown now. Drops the old folder's value at once. */
  load(): Promise<void>;
  /** Show `next` at once and write it. False when the write failed (reported; put back). */
  save(next: Combination | null): Promise<boolean>;
}

/** @param folder the mods folder shown now, or null */
export function createCombinationStore(folder: () => string | null): CombinationStore {
  // Raw: `save` tells its own value from a newer one by identity, which a state proxy would break.
  let value = $state.raw<Combination | null>(null);
  let root = $state<string | null>(null);
  /** Only the newest read lands: an older one may be another folder's. */
  let reads = 0;

  async function load() {
    const read = ++reads;
    const want = folder();
    if (want !== root) {
      value = null;
      root = null;
    }
    if (want === null) return;
    try {
      const got = await getCombination(want);
      if (read !== reads) return;
      root = want;
      value = got ? normalizeCombination(got) : null;
    } catch (e) {
      if (read === reads) reportError(e, "Loading your combined sets", { retry: load, background: true });
    }
  }

  async function save(next: Combination | null): Promise<boolean> {
    const at = folder();
    if (at === null) return false;
    const before = root === at ? value : null;
    const written = next ? normalizeCombination(next) : null;
    reads++; // a read still running would put the old value back
    root = at;
    value = written;
    try {
      await setCombination(at, written);
      return true;
    } catch (e) {
      if (root === at && value === written) value = before;
      reportError(e, "Saving your combined sets");
      return false;
    }
  }

  return {
    get value() {
      return root !== null && root === folder() ? value : null;
    },
    get root() {
      return root;
    },
    load,
    save,
  };
}
