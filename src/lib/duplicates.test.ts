// Two copies of one mod (#423): which tech names Problems lists.
import { describe, expect, it } from "vitest";
import {
  copyPlace,
  duplicateCopies,
  loadNotSame,
  loadedCopy,
  namesLost,
  NOT_SAME_KEY,
  possiblySameMod,
  sameModKey,
  saveNotSame,
  savesUsing,
} from "./duplicates";

const row = (techName: string, path: string) => ({ techName, path });

describe("duplicateCopies", () => {
  it("groups every tech name found more than once, compared exactly as the scan does", () => {
    const zip = row("FS25_Foo", "C:/mods/archive/Vehicles/FS25_Foo.zip");
    const folder = row("FS25_Foo", "C:/mods/FS25_Foo");
    const single = row("FS25_Bar", "C:/mods/FS25_Bar.zip");
    expect(duplicateCopies([zip, single, folder])).toEqual([{ techName: "FS25_Foo", copies: [zip, folder] }]);
    // Differing only in case: possibly Silo's own link to the copy, not a second copy.
    expect(duplicateCopies([zip, row("fs25_foo", "C:/mods/fs25_foo.zip")])).toEqual([]);
  });

  it("says where each copy is", () => {
    expect(copyPlace({ path: "C:/mods/archive/Vehicles/FS25_Foo.zip", organized: true })).toBe(
      "in your library, Vehicles",
    );
    expect(copyPlace({ path: "C:\\mods\\FS25_Foo", organized: false })).toBe("in your mods folder");
  });

  it("names the loaded copy only when exactly one is on", () => {
    const a = row("FS25_Foo", "a");
    const b = row("FS25_Foo", "b");
    expect(loadedCopy([a, b], (m) => m === b)).toBe(b);
    expect(loadedCopy([a, b], () => true)).toBeNull();
    expect(loadedCopy([a, b], () => false)).toBeNull();
  });

  it("finds two library copies in different categories", () => {
    const a = row("FS25_Foo", "C:/mods/archive/Vehicles/FS25_Foo.zip");
    const b = row("FS25_Foo", "C:/mods/archive/Tools/FS25_Foo.zip");
    expect(duplicateCopies([a, b])).toHaveLength(1);
  });

  it("leaves a different build at the mod's name to its own section", () => {
    const archived = row("FS25_Foo", "C:/mods/archive/Vehicles/FS25_Foo.zip");
    const theirs = row("FS25_Foo", "C:/mods/FS25_Foo.zip");
    expect(duplicateCopies([archived, theirs], ["FS25_Foo.zip"])).toEqual([]);
    expect(duplicateCopies([archived, theirs])).toHaveLength(1);
  });

  it("is empty with one copy of each", () => {
    expect(duplicateCopies([row("FS25_A", "a"), row("FS25_B", "b")])).toEqual([]);
  });
});

describe("possiblySameMod (#484)", () => {
  const mod = (techName: string, title: string | null, author: string | null, over: Record<string, unknown> = {}) => ({
    techName,
    path: `C:/mods/${techName}.zip`,
    title,
    author,
    dependencies: [] as string[],
    ...over,
  });

  it("groups mods with one title and author under different tech names, ignoring case and spacing", () => {
    const a = mod("FS25_Foo", "Foo Loader", "Jane");
    const b = mod("FS25_Foo_v2", " foo  loader ", "JANE");
    const other = mod("FS25_Bar", "Bar", "Jane");
    expect(possiblySameMod([a, other, b])).toEqual([{ key: "FS25_Foo|FS25_Foo_v2", copies: [a, b], scanned: [a, b] }]);
  });

  it("leaves out one tech name found twice (that's More than one copy), and different authors", () => {
    const zip = mod("FS25_Foo", "Foo", "Jane");
    const folder = mod("FS25_Foo", "Foo", "Jane", { path: "C:/mods/FS25_Foo" });
    const otherAuthor = mod("FS25_Foo2", "Foo", "John");
    expect(possiblySameMod([zip, folder, otherAuthor])).toEqual([]);
  });

  it("keeps every copy when one of the names is also found twice", () => {
    const zip = mod("FS25_Foo", "Foo", "Jane");
    const folder = mod("FS25_Foo", "Foo", "Jane", { path: "C:/mods/FS25_Foo" });
    const renamed = mod("FS25_Foo (1)", "Foo", "Jane");
    expect(possiblySameMod([zip, folder, renamed])).toEqual([
      { key: "FS25_Foo|FS25_Foo (1)", copies: [zip, folder, renamed], scanned: [zip, folder, renamed] },
    ]);
  });

  it("leaves out mods with no title or author, unreadable ones, and an add-on that needs its base mod", () => {
    expect(possiblySameMod([mod("FS25_A", null, "Jane"), mod("FS25_B", null, "Jane")])).toEqual([]);
    expect(possiblySameMod([mod("FS25_A", "Foo", ""), mod("FS25_B", "Foo", " ")])).toEqual([]);
    expect(possiblySameMod([mod("FS25_A", "Foo", "Jane", { error: "invalid zip" }), mod("FS25_B", "Foo", "Jane")])).toEqual([]);
    const base = mod("FS25_Pack", "Shed Pack", "Jane");
    const addon = mod("FS25_PackExtra", "Shed Pack", "Jane", { dependencies: ["FS25_Pack"] });
    expect(possiblySameMod([base, addon])).toEqual([]);
  });

  it("lists every copy of the group's tech names, a differently titled one included", () => {
    const oldA = mod("FS25_A", "Foo", "Jane", { path: "C:/lib/old/FS25_A.zip" });
    const newA = mod("FS25_A", "Foo Deluxe", "Jane", { path: "C:/lib/new/FS25_A.zip" });
    const b = mod("FS25_B", "Foo", "Jane");
    const broken = mod("FS25_A", null, null, { path: "C:/lib/bad/FS25_A.zip", error: "invalid zip" });
    expect(possiblySameMod([oldA, newA, b, broken])).toEqual([{ key: "FS25_A|FS25_B", copies: [oldA, newA, b], scanned: [oldA, newA, b, broken] }]);
  });

  it("leaves out the group when a differently titled copy needs another of its mods", () => {
    const oldA = mod("FS25_A", "Foo", "Jane", { path: "C:/lib/old/FS25_A.zip" });
    const b = mod("FS25_B", "Foo", "Jane");
    const newA = mod("FS25_A", "Foo Deluxe", "Jane", { path: "C:/lib/new/FS25_A.zip", dependencies: ["FS25_B"] });
    expect(possiblySameMod([oldA, b, newA])).toEqual([]);
  });

  it("lists one set of tech names once, even when its copies carry two titles", () => {
    const oldA = mod("FS25_A", "Foo", "Jane", { path: "C:/lib/old/FS25_A.zip" });
    const oldB = mod("FS25_B", "Foo", "Jane", { path: "C:/lib/old/FS25_B.zip" });
    const newA = mod("FS25_A", "Foo Deluxe", "Jane", { path: "C:/lib/new/FS25_A.zip" });
    const newB = mod("FS25_B", "Foo Deluxe", "Jane", { path: "C:/lib/new/FS25_B.zip" });
    expect(possiblySameMod([oldA, oldB, newA, newB])).toEqual([
      { key: "FS25_A|FS25_B", copies: [oldA, oldB, newA, newB], scanned: [oldA, oldB, newA, newB] },
    ]);
  });

  it("lists a copy the game skips for its name (it's often the one to remove)", () => {
    const a = mod("FS25_Foo", "Foo", "Jane");
    const again = mod("FS25_Foo (1)", "Foo", "Jane", { ignoredDigitPrefix: true });
    expect(possiblySameMod([a, again]).map((g) => g.copies)).toEqual([[a, again]]);
  });

  it("leaves out a group with a different build in the mods folder", () => {
    const a = mod("FS25_Foo", "Foo", "Jane");
    const b = mod("FS25_Foo_v2", "Foo", "Jane");
    expect(possiblySameMod([a, b], new Set(), ["fs25_foo.ZIP"])).toEqual([]);
  });

  it("leaves out a set the user called Not the same mod, until a copy under a new name joins it", () => {
    const a = mod("FS25_Foo", "Foo", "Jane");
    const b = mod("FS25_Foo_v2", "Foo", "Jane");
    const notSame = new Set([sameModKey(["FS25_Foo_v2", "FS25_Foo"])]);
    expect(possiblySameMod([a, b], notSame)).toEqual([]);
    const c = mod("FS25_Foo_v3", "Foo", "Jane");
    expect(possiblySameMod([a, b, c], notSame).map((g) => g.key)).toEqual(["FS25_Foo|FS25_Foo_v2|FS25_Foo_v3"]);
  });
});

describe("Not the same mod answers (#484)", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };

  it("round-trips, and reads nothing from missing, broken or failing storage", () => {
    const s = store();
    saveNotSame(new Set(["b|c", "a|b"]), s);
    expect(s.m.get(NOT_SAME_KEY)).toBe('["a|b","b|c"]');
    expect(loadNotSame(s)).toEqual(new Set(["a|b", "b|c"]));
    expect(loadNotSame(null)).toEqual(new Set());
    s.m.set(NOT_SAME_KEY, "{not json");
    expect(loadNotSame(s)).toEqual(new Set());
    s.m.set(NOT_SAME_KEY, '["a|b", 3]');
    expect(loadNotSame(s)).toEqual(new Set(["a|b"]));
    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(loadNotSame(throwing)).toEqual(new Set());
    expect(() => saveNotSame(new Set(["a|b"]), throwing)).not.toThrow();
  });
});

describe("namesLost (#484)", () => {
  const c = (techName: string, path: string) => ({ techName, path });
  const saves = [
    { index: 1, name: "My Farm", mods: [{ modName: "FS25_B" }] },
    { index: 2, name: "Broken", mods: [], error: "cut off" },
  ];

  it("names a tech name with no copy left, with its saves, and says when a save couldn't be read", () => {
    const a = c("FS25_A", "C:/mods/FS25_A.zip");
    const b = c("FS25_B", "C:/lib/FS25_B.zip");
    expect(namesLost([b], [a, b], saves)).toEqual([{ techName: "FS25_B", saves: ["My Farm (slot 1)"], unknown: true, neededBy: [] }]);
    expect(namesLost([b], [a, b], saves.slice(0, 1))).toEqual([{ techName: "FS25_B", saves: ["My Farm (slot 1)"], unknown: false, neededBy: [] }]);
    expect(namesLost([b], [a, b], null)).toEqual([{ techName: "FS25_B", saves: [], unknown: true, neededBy: [] }]);
  });

  it("an unreadable copy left behind keeps no name", () => {
    const a = c("FS25_A", "C:/mods/FS25_A.zip");
    const b = c("FS25_B", "C:/lib/FS25_B.zip");
    const brokenB = { ...c("FS25_B", "C:/lib/bad/FS25_B.zip"), error: "invalid zip" };
    expect(namesLost([b], [a, b, brokenB], saves.slice(0, 1))).toEqual([
      { techName: "FS25_B", saves: ["My Farm (slot 1)"], unknown: false, neededBy: [] },
    ]);
  });

  it("names the mods staying that need a name with no copy left", () => {
    const a = c("FS25_A", "C:/mods/FS25_A.zip");
    const b = c("FS25_B", "C:/lib/FS25_B.zip");
    const addon = { ...c("FS25_Addon", "C:/mods/FS25_Addon.zip"), title: "Add-on", dependencies: ["FS25_B"] };
    const goingToo = { ...c("FS25_Other", "C:/mods/FS25_Other.zip"), title: "Other", dependencies: ["FS25_B"] };
    expect(namesLost([b, goingToo], [a, b, addon, goingToo], []).find((l) => l.techName === "FS25_B")?.neededBy).toEqual(["Add-on"]);
  });

  it("leaves out a name another copy keeps, outside the removal or the kept one", () => {
    const a = c("FS25_A", "C:/mods/FS25_A.zip");
    const bArchived = c("FS25_B", "C:/lib/FS25_B.zip");
    const bFolder = c("FS25_B", "C:/mods/FS25_B");
    expect(namesLost([bArchived], [a, bArchived, bFolder], saves)).toEqual([]);
    expect(namesLost([bArchived, bFolder], [a, bArchived, bFolder], saves).map((l) => l.techName)).toEqual(["FS25_B"]);
  });
});

describe("savesUsing (#484)", () => {
  it("names the saves that list a tech name, as Mod sets names them", () => {
    const saves = [
      { index: 1, name: "My Farm", mods: [{ modName: "FS25_Foo" }] },
      { index: 2, name: "Second", mods: [{ modName: "FS25_Foo_v2" }] },
      { index: 3, name: "Third", mods: [{ modName: "FS25_Foo" }, { modName: "FS25_Bar" }] },
    ];
    expect(savesUsing("FS25_Foo", saves)).toEqual(["My Farm (slot 1)", "Third (slot 3)"]);
    expect(savesUsing("FS25_None", saves)).toEqual([]);
  });
});
