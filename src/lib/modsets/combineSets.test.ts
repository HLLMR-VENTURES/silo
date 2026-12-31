// @vitest-environment jsdom
// Combine sets through the mod sets store: apply, Undo (the real switch toast), manual changes,
// editing and deleting sets, restart and folder switches. The database and the mods folder are
// in-memory; no player files are involved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Combination, Loadout } from "../types";

const db = vi.hoisted(() => ({
  sets: [] as Loadout[],
  combos: new Map<string, unknown>(),
  nextId: 100,
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  getLoadouts: vi.fn(async () => structuredClone(db.sets)),
  saveLoadout: vi.fn(async (id: number | null, name: string, mods: string[]) => {
    if (id === null) {
      db.sets.push({ id: ++db.nextId, name, mods: [...mods], kind: "user", createdAt: null });
      return db.nextId;
    }
    Object.assign(db.sets.find((s) => s.id === id)!, { name, mods: [...mods] });
    return id;
  }),
  replaceLoadoutMods: vi.fn(async (edits: { id: number; mods: string[] }[]) => {
    for (const e of edits) db.sets.find((s) => s.id === e.id)!.mods = [...e.mods];
  }),
  deleteLoadout: vi.fn(async (id: number) => {
    db.sets = db.sets.filter((s) => s.id !== id);
  }),
  saveAutoSnapshot: vi.fn(async (name: string, mods: string[]) => {
    db.sets.push({ id: ++db.nextId, name, mods: [...mods], kind: "auto", createdAt: null });
    return db.nextId;
  }),
  getCombination: vi.fn(async (root: string) => structuredClone(db.combos.get(root) ?? null)),
  setCombination: vi.fn(async (root: string, value: unknown) => {
    if (value === null) db.combos.delete(root);
    else db.combos.set(root, structuredClone(value));
  }),
  logFrontendError: vi.fn(async () => {}),
}));
vi.mock("../ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui")>()),
  ask: vi.fn(async () => true),
  askText: vi.fn(async () => null),
  toast: vi.fn(() => ({ id: 1, dismiss: vi.fn() })),
}));

import { getLoadouts, saveAutoSnapshot, setCombination } from "../api";
import { ask, askText, toast } from "../ui";
import type { ToastOptions } from "../ui/toasts.svelte";
import { sameMods } from "../loadoutSafety";
import { setSwitchOutcome } from "../state/switchOutcome";
import { createSwitchUndo } from "../state/switchUndo";
import { createCombinationStore } from "./combineStore.svelte";
import { createModSets } from "./modSetsStore.svelte";
import { membershipEdits, membershipRows, type Membership } from "./membership";

const set = (id: number, name: string, mods: string[]): Loadout => ({ id, name, mods, kind: "user", createdAt: null });
const BASE = 1;
const TRUCKS = 2;
const GAUGE = 3;
const PANHANDLE = 4;
const fixtureSets = () => [
  set(BASE, "Base", ["GPS", "AutoDrive"]),
  set(TRUCKS, "Trucks", ["Peterbilt", "Flatbed"]),
  set(GAUGE, "Gauge", ["GaugeMap", "AutoDrive", "Peterbilt"]),
  set(PANHANDLE, "Panhandle", ["PanhandleMap", "GPS"]),
];
const ALL = ["GPS", "AutoDrive", "Peterbilt", "Flatbed", "GaugeMap", "PanhandleMap", "Extra"];
const draft = (...sets: number[]): Combination => ({ sets, on: [], off: [] });

/** The toasts shown, and the Undo of the newest one. */
function lastUndo() {
  const shown = vi.mocked(toast).mock.calls.map((c) => c[0] as ToastOptions);
  const found = [...shown].reverse().find((t) => t.action?.label === "Undo");
  if (!found) throw new Error("no Undo was offered");
  return found;
}
const messages = () => vi.mocked(toast).mock.calls.map((c) => (c[0] as ToastOptions).message);

async function setup(opts: { active?: string[]; library?: string[]; root?: string } = {}) {
  const state = {
    active: new Set(opts.active ?? []),
    root: opts.root ?? "/mods",
    ambiguous: new Map<string, string>(),
    pinned: new Set<string>(),
  };
  const library = new Set(opts.library ?? ALL);
  const writes: { target: string[]; on: string[]; off: string[] }[] = [];
  // As App's switchActiveSet: mods Silo can't park stay on, and then it never says "clean".
  const setActiveSetTo = vi.fn(async (target: string[], _label?: string) => {
    const was = state.active;
    const stay = [...was].filter((t) => state.pinned.has(t) && !target.includes(t));
    const next = new Set([...target, ...stay]);
    writes.push({
      target: [...next].sort(),
      on: [...next].filter((t) => !state.active.has(t)).sort(),
      off: [...state.active].filter((t) => !next.has(t)).sort(),
    });
    state.active = next;
    return setSwitchOutcome(true, stay.length === 0, was, next);
  });
  const revalidate = vi.fn(async () => true);
  const editRefused = vi.fn(() => false);
  const undo = createSwitchUndo({
    toast: (o) => toast(o),
    blocked: (expected) => (sameMods(expected, state.active) ? null : "Can't undo: your active mods changed."),
    reapply: (previous) => setActiveSetTo(previous, "Switching back"),
  });
  const combos = createCombinationStore(() => state.root);
  const store = createModSets({
    active: () => state.active,
    library: () => library,
    title: (t) => t,
    setActiveSetTo,
    settle: async () => true,
    undo,
    editRefused,
    refuse: vi.fn(),
    activeUndoBlocked: (expected) => (sameMods(expected, state.active) ? null : "changed"),
    park: vi.fn(),
    combine: {
      store: combos,
      pinned: () => state.pinned,
      ambiguous: () => state.ambiguous,
      revalidate,
    },
  });
  await store.load();
  await store.loadCombination();

  /** A toggle by hand, recorded the way App does it. */
  function byHand(change: { on?: string[]; off?: string[] }) {
    const previous = [...state.active];
    const next = new Set(previous);
    for (const t of change.on ?? []) next.add(t);
    for (const t of change.off ?? []) next.delete(t);
    state.active = next;
    const note = store.noteManual(previous, [...next]);
    undo.offer({
      message: `Changed.${note?.suffix ?? ""}`,
      previous,
      expected: [...next],
      blocked: note?.blocked,
      restore: note?.restore,
    });
  }

  async function apply(d: Combination) {
    return store.applyCombination(d, store.preview(d)!.key);
  }
  const active = () => [...state.active].sort();
  return { store, state, library, writes, setActiveSetTo, revalidate, editRefused, byHand, apply, active };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  db.sets = fixtureSets();
  db.combos.clear();
  db.nextId = 100;
  vi.mocked(ask).mockResolvedValue(true);
});

describe("applying a combination", () => {
  it("runs the worked example and undoes the last step", async () => {
    const t = await setup();
    const steps: [number[], string[], string[], number][] = [
      [[BASE, TRUCKS, GAUGE], ["AutoDrive", "Flatbed", "GPS", "GaugeMap", "Peterbilt"], [], 5],
      [[BASE, GAUGE], [], ["Flatbed"], 4],
      [[BASE, PANHANDLE], ["PanhandleMap"], ["GaugeMap", "Peterbilt"], 3],
      [[BASE, TRUCKS, PANHANDLE], ["Flatbed", "Peterbilt"], [], 5],
    ];
    for (const [ids, on, off, count] of steps) {
      expect(await t.apply(draft(...ids))).toBe("applied");
      expect(t.writes.at(-1)).toMatchObject({ on, off });
      expect(t.state.active.size).toBe(count);
      // Peterbilt is never parked and linked again while another ticked set holds it.
      if (ids.includes(GAUGE)) {
        expect(t.writes.at(-1)!.off).not.toContain("Peterbilt");
      }
      if (ids.join() === [BASE, GAUGE].join()) {
        const sources = t.store.combined!.resolution!.sources;
        expect(sources.get("Peterbilt")!.map((s) => s.name)).toEqual(["Gauge"]);
        expect(sources.get("AutoDrive")!.map((s) => s.name)).toEqual(["Base", "Gauge"]);
        expect(t.store.combined!.line).toBe("Base + Gauge · 4 active · 1 shared");
      }
    }

    await lastUndo().action!.run();
    expect(t.active()).toEqual(["AutoDrive", "GPS", "PanhandleMap"]);
    expect(t.store.combination!.sets).toEqual([BASE, PANHANDLE]);
  });

  it("combines from zero active mods and keeps a state to go back to", async () => {
    const t = await setup();
    await t.apply(draft(BASE));
    expect(saveAutoSnapshot).toHaveBeenCalledWith("Before Base", []);
    await lastUndo().action!.run();
    expect(t.active()).toEqual([]);
    expect(t.store.combination).toBeNull();
    expect(db.combos.size).toBe(0);
  });

  it("works with 662 mods, all parked, no sets: make one from rows, apply it, undo to zero", async () => {
    db.sets = [];
    const library = Array.from({ length: 662 }, (_, i) => `FS25_Mod${String(i).padStart(3, "0")}`);
    const t = await setup({ library });
    const chosen = library.filter((_, i) => i % 3 === 0);
    vi.mocked(askText).mockResolvedValueOnce("Trucks");
    expect(await t.store.saveSelectionAsSet(chosen)).toBe(true);
    // Saving a set from parked rows turns nothing on.
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
    expect(db.sets.map((s) => s.name)).toEqual(["Trucks"]);
    expect(t.store.draft()).toEqual(draft());

    await t.apply(draft(db.sets[0].id));
    expect(t.state.active.size).toBe(chosen.length);
    await lastUndo().action!.run();
    expect(t.state.active.size).toBe(0);
  });

  it("only stores the ticks when no file needs to change, with no snapshot", async () => {
    db.sets.push(set(9, "Base twin", ["GPS", "AutoDrive"]));
    const t = await setup({ active: ["GPS", "AutoDrive"] });
    await t.apply(draft(BASE));
    await t.apply(draft(BASE, 9));
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
    expect(saveAutoSnapshot).not.toHaveBeenCalled();
    expect(t.store.combination!.sets).toEqual([BASE, 9]);
    await lastUndo().action!.run();
    expect(t.store.combination!.sets).toEqual([BASE]);

    vi.mocked(setCombination).mockClear();
    expect(await t.apply(draft(BASE))).toBe("nothing");
    expect(setCombination).not.toHaveBeenCalled();
  });

  it("refuses a preview that went stale: a set edited, a mod changed or the folder switched", async () => {
    const t = await setup();
    const d = draft(BASE);
    let key = t.store.preview(d)!.key;
    db.sets[0].mods = ["GPS"];
    expect(await t.store.applyCombination(d, key)).toBe("stale");

    key = t.store.preview(d)!.key;
    t.revalidate.mockImplementationOnce(async () => {
      t.state.active = new Set(["Extra"]);
      return true;
    });
    expect(await t.store.applyCombination(d, key)).toBe("stale");

    key = t.store.preview(d)!.key;
    t.revalidate.mockImplementationOnce(async () => {
      t.state.root = "/other";
      await t.store.loadCombination();
      return true;
    });
    expect(await t.store.applyCombination(d, key)).toBe("stale");
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
  });

  it("changes nothing when the folder can't be read, or the switch is refused or fails", async () => {
    const t = await setup();
    t.revalidate.mockResolvedValueOnce(false);
    expect(await t.apply(draft(BASE))).toBe("refused");
    expect(t.setActiveSetTo).not.toHaveBeenCalled();

    t.setActiveSetTo.mockResolvedValueOnce(null);
    expect(await t.apply(draft(BASE))).toBe("refused");
    expect(t.store.combination).toBeNull();
    expect(saveAutoSnapshot).not.toHaveBeenCalled();
  });

  it("never calls a partial switch a success, and shows what differs", async () => {
    const t = await setup();
    t.setActiveSetTo.mockImplementationOnce(async () => {
      t.state.active = new Set(["GPS"]); // AutoDrive couldn't be linked (a locked file)
      return false;
    });
    await t.apply(draft(BASE));
    expect(messages()).toContain("Combining Base finished with problems.");
    expect(messages()).not.toContain("Combined Base.");
    expect(t.store.combined!.drift).toEqual({ extra: [], lacking: ["AutoDrive"] });
  });

  it("waits for mods with two builds to be settled", async () => {
    const t = await setup();
    t.state.ambiguous.set("GPS", "Two copies");
    expect(t.store.preview(draft(BASE))!.blocked).toEqual([{ techName: "GPS", reason: "Two copies" }]);
    expect(await t.apply(draft(BASE))).toBe("refused");
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
    // A set that doesn't touch it goes through.
    expect(await t.apply(draft(TRUCKS))).toBe("applied");
  });

  it("skips missing mods but keeps them in the sets", async () => {
    const t = await setup({ library: ["GPS"] });
    await t.apply(draft(BASE));
    expect(t.active()).toEqual(["GPS"]);
    expect(t.store.preview(draft(BASE))!.resolution.missing.map((m) => m.techName)).toEqual(["AutoDrive"]);
    expect(db.sets[0].mods).toEqual(["GPS", "AutoDrive"]);
    expect(await t.apply(draft(TRUCKS))).toBe("refused"); // nothing of it is in the library
  });
});

describe("changes by hand while combined", () => {
  it("records exceptions, keeps them across ticks and leaves the sets alone", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    t.byHand({ off: ["AutoDrive"], on: ["Extra"] });
    expect(t.store.combination).toEqual({ sets: [BASE, GAUGE], on: ["Extra"], off: ["AutoDrive"] });
    expect(t.store.combined!.drift).toBeNull();
    expect(t.store.combined!.line).toContain("2 exceptions");

    await t.apply({ ...t.store.draft(), sets: [BASE] });
    expect(t.active()).toEqual(["Extra", "GPS"]);
    expect(db.sets).toEqual(expect.arrayContaining(fixtureSets()));
  });

  it("Undo of a change by hand takes the exception back too", async () => {
    const t = await setup();
    await t.apply(draft(BASE));
    t.byHand({ off: ["GPS"] });
    expect(lastUndo().message).toContain("overriding Base");
    await lastUndo().action!.run();
    expect(t.active()).toEqual(["AutoDrive", "GPS"]);
    expect(t.store.combination!.off).toEqual([]);
  });

  it("Follow sets drops one exception and puts the mod back", async () => {
    const t = await setup();
    await t.apply(draft(BASE));
    t.byHand({ off: ["GPS"] });
    await t.store.followSets("GPS");
    expect(t.active()).toEqual(["AutoDrive", "GPS"]);
    expect(t.store.combination!.off).toEqual([]);
  });

  it("a switch to one set ends Combine mode and its exceptions, and Undo brings both back", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    t.byHand({ off: ["GPS"] });
    const before = t.active();
    await t.store.switchTo(db.sets.find((s) => s.id === TRUCKS)!);
    expect(t.store.combination).toBeNull();
    expect(t.store.state).toMatchObject({ kind: "set", name: "Trucks" });

    await lastUndo().action!.run();
    expect(t.active()).toEqual(before);
    expect(t.store.combination).toEqual({ sets: [BASE, GAUGE], on: [], off: ["GPS"] });
  });
});

describe("leaving Combine mode", () => {
  const named = (name: string) => db.sets.find((s) => s.name === name)!;

  it("a switch to one set ends it with an unzipped folder mod left on, and Undo brings it back", async () => {
    const t = await setup({ active: ["Extra"] });
    t.state.pinned.add("Extra");
    await t.apply(draft(BASE, GAUGE));
    const before = t.active();
    await t.store.switchTo(named("Trucks"));
    expect(t.active()).toEqual(["Extra", "Flatbed", "Peterbilt"]);
    expect(t.store.combination).toBeNull();
    expect(db.combos.size).toBe(0);
    await lastUndo().action!.run();
    expect(t.active()).toEqual(before);
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
  });

  it("ends when only a folder mod differs from the set switched to: nothing to switch", async () => {
    const t = await setup({ active: ["Extra"] });
    t.state.pinned.add("Extra");
    await t.apply(draft(BASE));
    t.setActiveSetTo.mockClear();
    await t.store.switchTo(named("Base"));
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(t.store.combination).toBeNull();
    expect(messages()).toContain("Already using Base. Stopped combining sets.");
  });

  it("keeps combining when the switch really fell short", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    t.setActiveSetTo.mockImplementationOnce(async () => {
      t.state.active = new Set(["Peterbilt", "GPS"]); // Flatbed didn't link, GPS didn't park
      return false;
    });
    await t.store.switchTo(named("Trucks"));
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
  });

  it("Stop combining leaves the mods alone, and Undo combines again", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    t.byHand({ off: ["Peterbilt"] });
    const before = t.active();
    const writes = t.writes.length;
    await t.store.stopCombining();
    expect(t.store.combination).toBeNull();
    expect(t.store.combined!.line).toBe("Custom");
    await lastUndo().action!.run();
    expect(t.store.combination).toEqual({ sets: [BASE, GAUGE], on: [], off: ["Peterbilt"] });
    expect(t.active()).toEqual(before);
    expect(t.writes.length).toBe(writes);
  });

  it("Stop combining waits for a library change", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    t.editRefused.mockReturnValue(true);
    await t.store.stopCombining();
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
  });

  it("Undo after a combined set was deleted puts the mods back as Custom", async () => {
    const t = await setup();
    await t.apply(draft(BASE, TRUCKS));
    const before = t.active();
    await t.store.switchTo(named("Gauge"));
    const undo = lastUndo();
    await t.store.remove(named("Trucks"));
    await undo.action!.run();
    expect(t.active()).toEqual(before);
    expect(t.store.combination).toBeNull();
    expect(t.store.combined!.line).toBe("Custom");
    expect(db.combos.get("/mods")).toEqual({ sets: [], on: [], off: [] });
  });
});

describe("when something fails", () => {
  it("a failed read of the sets doesn't detach the combination", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    vi.mocked(getLoadouts).mockRejectedValueOnce(new Error("database is locked"));
    await t.store.load();
    await t.store.loadCombination();
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
    expect((db.combos.get("/mods") as Combination).sets).toEqual([BASE, GAUGE]);
  });

  it("a failed save puts the old combination back, and the mods can still be undone", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    const before = t.active();
    vi.mocked(setCombination).mockRejectedValueOnce(new Error("database is locked"));
    t.byHand({ on: ["Extra"] });
    await vi.waitFor(() => expect(t.store.combination!.on).toEqual([]));
    expect(t.store.combined!.drift).toEqual({ extra: ["Extra"], lacking: [] });
    await lastUndo().action!.run();
    expect(t.active()).toEqual(before);
  });

  it("doesn't say Combined when the combination wasn't saved", async () => {
    const t = await setup();
    vi.mocked(setCombination).mockRejectedValueOnce(new Error("database is locked"));
    await t.apply(draft(BASE, GAUGE));
    expect(t.store.combination).toBeNull();
    expect(messages()).toContain("Your mods changed, but combining Base + Gauge wasn't saved.");
  });

  it("Follow sets keeps the exception and says so when the mod couldn't be parked", async () => {
    const t = await setup();
    await t.apply(draft(BASE));
    t.byHand({ on: ["Extra"] });
    t.setActiveSetTo.mockResolvedValueOnce(false); // locked: still on
    await t.store.followSets("Extra");
    expect(t.store.combination!.on).toEqual(["Extra"]);
    expect(messages().at(-1)).toBe("Parking Extra finished with problems.");
  });
});

describe("what the toasts say", () => {
  it("a folder mod the preview said stays on isn't a problem", async () => {
    const t = await setup({ active: ["Extra"] });
    t.state.pinned.add("Extra");
    await t.apply(draft(BASE));
    expect(messages()).toContain("Combined Base.");
  });

  it("replacing a set from a selection names the selection, not the current mods", async () => {
    const t = await setup();
    vi.mocked(askText).mockResolvedValueOnce("Trucks");
    await t.store.saveSelectionAsSet(["Extra"]);
    expect(messages().at(-1)).toBe("Replaced Trucks with the 1 mod you selected. No mods were turned on.");
    vi.mocked(askText).mockResolvedValueOnce("Trucks");
    await t.store.saveCurrent();
    expect(messages().at(-1)).toBe("Saved your current mods to Trucks.");
  });
});

describe("Find the problem mod while combined", () => {
  it("keeps the culprit it parked as an exception, so Apply doesn't turn it back on", async () => {
    const t = await setup();
    await t.apply(draft(BASE, TRUCKS));
    t.state.active = new Set(t.active().filter((x) => x !== "Flatbed"));
    t.store.noteManual(["Flatbed"], []); // as App does when the search ends
    expect(t.store.combination!.off).toEqual(["Flatbed"]);
    expect(t.store.combined!.drift).toBeNull();
    await t.apply({ ...t.store.draft(), sets: [BASE, TRUCKS, GAUGE] });
    expect(t.active()).not.toContain("Flatbed");
  });
});

describe("editing sets while combined", () => {
  const edit = (name: string, techNames: string[], to: Membership) => {
    const rows = membershipRows(db.sets, techNames);
    const row = rows.find((r) => r.set.name === name)!;
    return membershipEdits(structuredClone(rows), techNames, new Map([[row.set.id, to]]));
  };

  it("doesn't park a mod another ticked set still holds; Undo restores both", async () => {
    const t = await setup();
    await t.apply(draft(BASE, TRUCKS, GAUGE));
    const writes = t.writes.length;
    const edits = edit("Trucks", ["Peterbilt"], "none");
    expect(t.store.membershipNote(edits)).toBe("");
    await t.store.applyMembership(["Peterbilt"], edits);
    expect(t.writes.length).toBe(writes);
    expect(t.state.active.has("Peterbilt")).toBe(true);
    expect((vi.mocked(toast).mock.calls.at(-1)![0] as ToastOptions).secondaryAction).toBeUndefined();
    await lastUndo().action!.run();
    expect(db.sets.find((s) => s.name === "Trucks")!.mods).toEqual(["Flatbed", "Peterbilt"].sort().reverse());
  });

  it("previews and applies the net change across the ticked sets", async () => {
    const t = await setup();
    await t.apply(draft(BASE, TRUCKS));
    const edits = edit("Trucks", ["Flatbed"], "none");
    expect(t.store.membershipNote(edits)).toBe("Your combined sets: saving also parks 1 mod.");
    await t.store.applyMembership(["Flatbed"], edits);
    expect(t.active()).toEqual(["AutoDrive", "GPS", "Peterbilt"]);
    await lastUndo().action!.run();
    expect(t.state.active.has("Flatbed")).toBe(true);
    expect(db.sets.find((s) => s.name === "Trucks")!.mods).toContain("Flatbed");
  });

  it("won't overwrite a combined set with the whole combination", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    await t.store.updateFromCurrent(db.sets[0]);
    expect(db.sets[0].mods).toEqual(["GPS", "AutoDrive"]);

    vi.mocked(askText).mockImplementationOnce(async (o) => {
      expect(o.validate!("Base")).toMatchObject({ error: expect.stringContaining("combining") });
      return "Saved copy";
    });
    await t.store.saveCurrent();
    expect(db.sets.at(-1)!.name).toBe("Saved copy");
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
  });

  it("deleting a ticked set leaves the files and drops to Custom; Undo ticks it again", async () => {
    const t = await setup();
    await t.apply(draft(BASE, GAUGE));
    const writes = t.writes.length;
    await t.store.remove(db.sets.find((s) => s.id === GAUGE)!);
    expect(t.writes.length).toBe(writes);
    expect(t.store.combination).toBeNull();
    expect(t.store.combined!.line).toBe("Custom");
    await lastUndo().action!.run();
    const restored = db.sets.find((s) => s.name === "Gauge")!;
    expect(t.store.combination!.sets).toEqual([BASE, restored.id].sort((a, b) => a - b));
  });
});

describe("restart and mods folders", () => {
  it("remembers the combination and never rewrites links to match it", async () => {
    const first = await setup();
    await first.apply(draft(BASE, GAUGE));

    // Restarted, with one mod parked and another turned on outside Silo.
    const t = await setup({ active: ["GPS", "AutoDrive", "GaugeMap", "Extra"] });
    expect(t.store.combination!.sets).toEqual([BASE, GAUGE]);
    expect(t.store.combined!.drift).toEqual({ extra: ["Extra"], lacking: ["Peterbilt"] });
    expect(t.setActiveSetTo).not.toHaveBeenCalled();

    // Reviewing and applying the same ticks is what puts it right.
    expect(await t.apply(t.store.draft())).toBe("applied");
    expect(t.store.combined!.drift).toBeNull();
  });

  it("keeps each mods folder's combination apart", async () => {
    const t = await setup();
    await t.apply(draft(BASE));
    t.state.root = "/profile/mods";
    t.state.active = new Set();
    expect(t.store.combination).toBeNull(); // at once, before the read
    await t.store.loadCombination();
    await t.apply(draft(TRUCKS));
    t.state.root = "/mods";
    await t.store.loadCombination();
    expect(t.store.combination!.sets).toEqual([BASE]);
    expect((db.combos.get("/profile/mods") as Combination).sets).toEqual([TRUCKS]);
  });

  it("an install with nothing saved starts as before", async () => {
    const t = await setup({ active: ["GPS", "AutoDrive"] });
    expect(t.store.combination).toBeNull();
    expect(t.store.combined).toBeNull();
    expect(t.store.state).toMatchObject({ kind: "set", name: "Base" });
    // Base merely matches: it isn't ticked until you've switched to it yourself.
    expect(t.store.draft()).toEqual(draft());
  });
});
