// @vitest-environment jsdom
// New empty set: created with no mods, never counted as the set you're on, and filled later without
// turning anything on. The database is in-memory; no player files are involved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Loadout } from "../types";

const db = vi.hoisted(() => ({ sets: [] as Loadout[], nextId: 0 }));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  getLoadouts: vi.fn(async () => structuredClone(db.sets)),
  saveLoadout: vi.fn(async (_id: number | null, name: string, mods: string[]) => {
    db.sets.push({ id: ++db.nextId, name, mods: [...mods], kind: "user", createdAt: null });
    return db.nextId;
  }),
  replaceLoadoutMods: vi.fn(async (edits: { id: number; mods: string[] }[]) => {
    for (const e of edits) db.sets.find((s) => s.id === e.id)!.mods = [...e.mods];
  }),
}));
vi.mock("../ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui")>()),
  askText: vi.fn(async () => null),
  toast: vi.fn(() => ({ id: 1, dismiss: vi.fn() })),
}));

import { saveLoadout } from "../api";
import { askText } from "../ui";
import { createSwitchUndo } from "../state/switchUndo";
import { createModSets } from "./modSetsStore.svelte";
import { membershipEdits, membershipRows, type Membership } from "./membership";

async function setup() {
  const active = new Set<string>();
  const setActiveSetTo = vi.fn(async () => true);
  const store = createModSets({
    active: () => active,
    library: () => new Set(["A", "B"]),
    title: (t) => t,
    setActiveSetTo,
    settle: async () => true,
    undo: createSwitchUndo({ toast: vi.fn(), blocked: () => null, reapply: async () => true }),
    editRefused: () => false,
    refuse: vi.fn(),
    activeUndoBlocked: () => null,
    park: vi.fn(),
  });
  await store.load();
  return { store, setActiveSetTo };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  db.sets = [];
  db.nextId = 0;
});

describe("New empty set", () => {
  it("creates a set with no mods that isn't the one you're on", async () => {
    const t = await setup();
    vi.mocked(askText).mockResolvedValueOnce("  Winter  ");
    await t.store.createEmptySet();
    expect(db.sets).toMatchObject([{ name: "Winter", mods: [] }]);
    // Nothing is active and the set is empty, but nobody switched to it.
    expect(t.store.state).toEqual({ kind: "none" });
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
  });

  it("takes mods later without turning them on", async () => {
    const t = await setup();
    vi.mocked(askText).mockResolvedValueOnce("Winter");
    await t.store.createEmptySet();
    const chosen = new Map<number, Membership>([[1, "all"]]);
    const edits = membershipEdits(membershipRows(t.store.sets, ["A", "B"]), ["A", "B"], chosen);
    expect(await t.store.applyMembership(["A", "B"], edits)).toBe(true);
    expect(db.sets[0].mods).toEqual(["A", "B"]);
    expect(t.setActiveSetTo).not.toHaveBeenCalled();
  });

  it("refuses a name you already use, and creates nothing when cancelled", async () => {
    db.sets = [{ id: 1, name: "Winter", mods: ["A"], kind: "user", createdAt: null }];
    const t = await setup();
    await t.store.createEmptySet();
    const { validate } = vi.mocked(askText).mock.calls[0][0];
    expect(validate!("winter")).toEqual({ error: "You already have a set called Winter." });
    expect(validate!("  ")).toEqual({ error: "Give the set a name" });
    expect(validate!("Summer")).toBeNull();
    expect(saveLoadout).not.toHaveBeenCalled();
  });
});
