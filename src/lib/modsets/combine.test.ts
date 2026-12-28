// The Combine sets resolver: the worked example, shared mods, missing mods and manual changes.
import { describe, expect, it } from "vitest";
import type { Combination, Loadout } from "../types";
import {
  combinationLine,
  followSetsFor,
  initialDraft,
  manualNote,
  netChange,
  normalizeCombination,
  previewKey,
  recordManual,
  resolveCombination,
  sameCombination,
} from "./combine";

const set = (id: number, name: string, mods: string[], kind: Loadout["kind"] = "user"): Loadout => ({
  id,
  name,
  mods,
  kind,
  createdAt: null,
});
const base = set(1, "Base", ["GPS", "AutoDrive"]);
const trucks = set(2, "Trucks", ["Peterbilt", "Flatbed"]);
const gauge = set(3, "Gauge", ["GaugeMap", "AutoDrive", "Peterbilt"]);
const panhandle = set(4, "Panhandle", ["PanhandleMap", "GPS"]);
const sets = [base, trucks, gauge, panhandle];
const library = new Set(sets.flatMap((s) => s.mods));

const combo = (ids: number[], on: string[] = [], off: string[] = []): Combination => ({ sets: ids, on, off });
const resolve = (c: Combination, active: string[] = [], from = sets, lib = library) =>
  resolveCombination({ sets: from, combination: c, active: new Set(active), library: lib });
const sorted = (xs: Iterable<string>) => [...xs].sort();
const names = (xs: { name: string }[] | undefined) => (xs ?? []).map((s) => s.name);

describe("resolveCombination", () => {
  it("follows the worked example: a shared mod stays until its last ticked set goes", () => {
    let active: string[] = [];
    const steps: [number[], string[], string[], number][] = [
      [[1, 2, 3], ["AutoDrive", "Flatbed", "GPS", "GaugeMap", "Peterbilt"], [], 5],
      [[1, 3], [], ["Flatbed"], 4],
      [[1, 4], ["PanhandleMap"], ["GaugeMap", "Peterbilt"], 3],
      [[1, 2, 4], ["Flatbed", "Peterbilt"], [], 5],
    ];
    for (const [ids, on, park, count] of steps) {
      const r = resolve(combo(ids), active);
      expect(sorted(r.turnOn)).toEqual(on);
      expect(sorted(r.park)).toEqual(park);
      active = r.target;
      expect(active).toHaveLength(count);
    }
  });

  it("says which sets include each mod and counts a shared mod once", () => {
    const r = resolve(combo([1, 3]), ["GPS", "AutoDrive", "Peterbilt", "Flatbed", "GaugeMap"]);
    expect(names(r.sources.get("Peterbilt"))).toEqual(["Gauge"]);
    expect(names(r.sources.get("AutoDrive"))).toEqual(["Base", "Gauge"]);
    expect(r.shared).toEqual(["AutoDrive"]);
    expect(combinationLine(r, r.target.length)).toBe("Base + Gauge · 4 active · 1 shared");
  });

  it("doesn't care about the order sets were ticked in, or about two identical sets", () => {
    const a = resolve(combo([3, 1]), ["GPS"]);
    const b = resolve(combo([1, 3]), ["GPS"]);
    expect(sorted(a.target)).toEqual(sorted(b.target));
    const twin = set(9, "Base again", base.mods);
    const r = resolve(combo([1, 9]), [], [...sets, twin]);
    expect(sorted(r.target)).toEqual(["AutoDrive", "GPS"]);
    expect(r.shared).toHaveLength(2);
    // Dropping one of the twins parks nothing.
    expect(resolve(combo([9]), r.target, [...sets, twin]).park).toEqual([]);
  });

  it("reports missing mods with their sets and leaves the sets alone", () => {
    const lib = new Set([...library].filter((t) => t !== "Peterbilt"));
    const r = resolve(combo([2, 3]), [], sets, lib);
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0].techName).toBe("Peterbilt");
    expect(names(r.missing[0].from)).toEqual(["Trucks", "Gauge"]);
    expect(r.turnOn).not.toContain("Peterbilt");
    expect(trucks.mods).toContain("Peterbilt");
  });

  it("never combines an automatic snapshot or a set that no longer exists", () => {
    const snap = set(8, "Before Base", ["Flatbed"], "auto");
    const r = resolve(combo([1, 8, 99]), [], [...sets, snap]);
    expect(names(r.selected)).toEqual(["Base"]);
    expect(r.target).not.toContain("Flatbed");
  });

  it("leaves mods Silo can't park on, and says so", () => {
    const r = resolveCombination({
      sets,
      combination: combo([1]),
      active: new Set(["FolderMod", "Flatbed"]),
      library,
      pinned: new Set(["FolderMod"]),
    });
    expect(r.park).toEqual(["Flatbed"]);
    expect(r.pinnedOn).toEqual(["FolderMod"]);
  });

  it("applies manual changes over the sets: parked by hand wins, extras stay", () => {
    const r = resolve(combo([1, 3], ["Flatbed"], ["AutoDrive"]));
    expect(sorted(r.target)).toEqual(["Flatbed", "GPS", "GaugeMap", "Peterbilt"]);
    expect(r.overridden.map((o) => [o.techName, names(o.from)])).toEqual([["AutoDrive", ["Base", "Gauge"]]]);
    expect(r.extras).toEqual(["Flatbed"]);
  });
});

describe("manual changes", () => {
  const sources = resolve(combo([1, 3])).sources;

  it("parking an included mod and turning on an extra one become exceptions", () => {
    const next = recordManual(combo([1, 3]), sources, ["GPS", "AutoDrive"], ["GPS", "Flatbed"]);
    expect(next).toEqual(combo([1, 3], ["Flatbed"], ["AutoDrive"]));
  });

  it("going back to what the sets say drops the exception", () => {
    const changed = combo([1, 3], ["Flatbed"], ["AutoDrive"]);
    const back = recordManual(changed, sources, ["GPS", "Flatbed"], ["GPS", "AutoDrive"]);
    expect(back).toEqual(combo([1, 3]));
  });

  it("parking a mod no ticked set holds records nothing", () => {
    expect(recordManual(combo([1]), sources, ["Other"], [])).toEqual(combo([1]));
  });

  it("keeps exceptions across checklist changes", () => {
    const c = combo([3], [], ["GPS"]);
    expect(resolve(c).target).not.toContain("GPS");
    expect(resolve({ ...c, sets: [1, 3] }).target).not.toContain("GPS");
  });

  it("keeps on and off apart (off wins) and ignores order when comparing", () => {
    expect(normalizeCombination(combo([2, 1, 2], ["B", "A"], ["B"]))).toEqual(combo([1, 2], ["A"], ["B"]));
    expect(sameCombination(combo([2, 1]), combo([1, 2]))).toBe(true);
    expect(sameCombination(combo([1]), null)).toBe(false);
    expect(followSetsFor(combo([1], ["X"], ["Y"]), "Y")).toEqual(combo([1], ["X"], []));
  });

  it("says which sets a park overrides", () => {
    const before = combo([1, 3]);
    const after = recordManual(before, sources, ["AutoDrive"], []);
    expect(manualNote(before, after, sources, (t) => t)).toBe(" AutoDrive stays parked, overriding Base and Gauge.");
  });
});

describe("netChange", () => {
  it("never parks a mod another ticked set still holds", () => {
    const active = new Set(["GPS", "AutoDrive", "Peterbilt", "Flatbed", "GaugeMap"]);
    const before = resolve(combo([1, 2, 3]), [...active]);
    const edited = [base, { ...trucks, mods: ["Flatbed"] }, gauge, panhandle];
    expect(netChange(before, resolve(combo([1, 2, 3]), [...active], edited), active)).toEqual({ on: [], off: [] });
  });

  it("leaves a difference that was already there alone", () => {
    const active = new Set(["GPS"]);
    const before = resolve(combo([1]), [...active]);
    const edited = [{ ...base, mods: ["GPS", "AutoDrive", "Flatbed"] }];
    // AutoDrive was already off; only the newly added Flatbed turns on.
    expect(netChange(before, resolve(combo([1]), [...active], edited), active)).toEqual({ on: ["Flatbed"], off: [] });
  });
});

describe("initialDraft and previewKey", () => {
  it("ticks the combination, else the set switched to, else nothing", () => {
    expect(initialDraft(combo([1, 3]), 2).sets).toEqual([1, 3]);
    expect(initialDraft(null, 2)).toEqual(combo([2]));
    expect(initialDraft(combo([]), null)).toEqual(combo([]));
  });

  it("changes with a ticked set's members, the active mods and the folder", () => {
    const key = (root: string, from: Loadout[], active: string[]) =>
      previewKey(root, from, combo([1]), resolve(combo([1]), active, from), []);
    const k = key("/a", sets, []);
    expect(key("/a", sets, [])).toBe(k);
    expect(key("/b", sets, [])).not.toBe(k);
    expect(key("/a", sets, ["GPS"])).not.toBe(k);
    expect(key("/a", [{ ...base, mods: ["GPS"] }, trucks], [])).not.toBe(k);
    // An unticked set's edit doesn't matter.
    expect(key("/a", [base, { ...trucks, mods: [] }], [])).toBe(k);
  });
});
