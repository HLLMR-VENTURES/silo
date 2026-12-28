// @vitest-environment jsdom
// The Combine sets checklist: ticking only changes the preview, Cancel writes nothing, Apply is off
// with a reason when there's nothing to apply, and it works from the keyboard.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { tick } from "svelte";
import type { Combination, Loadout } from "../../types";
import { previewKey, resolveCombination } from "../../modsets/combine";
import type { CombineResult } from "../../modsets/modSetsStore.svelte";
import CombineSetsDialog from "./CombineSetsDialog.svelte";

const set = (id: number, name: string, mods: string[], kind: Loadout["kind"] = "user"): Loadout => ({
  id,
  name,
  mods,
  kind,
  createdAt: null,
});
const sets = [
  set(1, "Base", ["GPS", "AutoDrive"]),
  set(2, "Trucks", ["Peterbilt", "Flatbed"]),
  set(3, "Gauge", ["GaugeMap", "AutoDrive", "Peterbilt"]),
  set(9, "Before Base", ["GPS"], "auto"),
];
const library = new Set(sets.flatMap((s) => s.mods));
const five = ["GPS", "AutoDrive", "Peterbilt", "Flatbed", "GaugeMap"];

function setup(
  opts: {
    initial?: Combination;
    active?: string[];
    result?: CombineResult;
    blocked?: { techName: string; reason: string }[];
    unsaved?: boolean;
  } = {},
) {
  const active = new Set(opts.active ?? five);
  const onapply = vi.fn(async (_d: Combination, _k: string) => opts.result ?? ("applied" as CombineResult));
  const onsavecurrent = vi.fn();
  const preview = (draft: Combination) => {
    const resolution = resolveCombination({ sets, combination: draft, active, library });
    const blocked = opts.blocked ?? [];
    return { resolution, blocked, key: previewKey("/mods", sets, draft, resolution, []) };
  };
  render(CombineSetsDialog, {
    props: {
      open: true,
      sets,
      initial: opts.initial ?? { sets: [1, 2, 3], on: [], off: [] },
      preview,
      active,
      library,
      title: (t: string) => t,
      unsaved: opts.unsaved,
      onsavecurrent,
      onapply,
    },
  });
  const box = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });
  const section = (heading: RegExp) => screen.getByRole("region", { name: heading });
  const apply = () => screen.getByRole("button", { name: "Apply" });
  return { onapply, onsavecurrent, box, section, apply, user: userEvent.setup() };
}

describe("CombineSetsDialog", () => {
  it("lists your sets with counts, ticked as the combination is, without snapshots", () => {
    const t = setup();
    expect(t.box("Base")).toBeChecked();
    expect(t.box("Gauge")).toHaveAccessibleName("Gauge 3 mods");
    expect(screen.queryByRole("checkbox", { name: /Before Base/ })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("After Apply: 5 mods active (2 shared)");
  });

  it("previews unticking Trucks: Flatbed is parked and Peterbilt stays for Gauge", async () => {
    const t = setup();
    await t.user.click(t.box("Trucks"));
    expect(within(t.section(/Gets parked/)).getByText("Flatbed")).toBeInTheDocument();
    expect(within(t.section(/Gets parked/)).queryByText("Peterbilt")).not.toBeInTheDocument();
    const kept = within(t.section(/Shared, stays on/));
    expect(kept.getByText("Peterbilt").closest("li")).toHaveTextContent("Included by Gauge");
    expect(kept.getByText("AutoDrive").closest("li")).toHaveTextContent("Included by Base and Gauge");
    expect(t.onapply).not.toHaveBeenCalled();
  });

  it("toggles from the keyboard and applies the draft with its preview key", async () => {
    const t = setup();
    await tick(); // the dialog's own first focus
    t.box("Trucks").focus();
    await t.user.keyboard(" ");
    expect(t.box("Trucks")).not.toBeChecked();
    await t.user.click(t.apply());
    expect(t.onapply).toHaveBeenCalledTimes(1);
    const [draft, key] = t.onapply.mock.calls[0];
    expect(draft.sets).toEqual([1, 3]);
    expect(key).toContain('"park":["Flatbed"]');
  });

  it("Cancel throws the draft away", async () => {
    const t = setup();
    await t.user.click(t.box("Trucks"));
    await t.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(t.onapply).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is off with a reason when nothing is ticked or a build needs settling", async () => {
    const t = setup({ initial: { sets: [], on: [], off: [] } });
    expect(t.apply()).toBeDisabled();
    expect(screen.getByText("Tick at least one set.")).toBeInTheDocument();
    await t.user.click(t.box("Base"));
    expect(t.apply()).toBeEnabled();
  });

  it("blocks competing builds and says why", () => {
    const t = setup({ blocked: [{ techName: "GPS", reason: "Two copies of this mod." }] });
    expect(t.apply()).toBeDisabled();
    expect(within(t.section(/Fix these first/)).getByText("Two copies of this mod.")).toBeInTheDocument();
  });

  it("stays open and says so when the preview went stale", async () => {
    const t = setup({ result: "stale" });
    await t.user.click(t.apply());
    expect(screen.getByRole("alert")).toHaveTextContent("Something changed since this preview");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("shows manual changes with Follow sets and Reset all exceptions", async () => {
    const t = setup({ initial: { sets: [1, 3], on: ["Flatbed"], off: ["GPS"] } });
    const changed = within(t.section(/Changed by you/));
    expect(changed.getByText("Stays parked, overriding Base")).toBeInTheDocument();
    await t.user.click(changed.getByRole("button", { name: "Follow sets: GPS" }));
    expect(screen.queryByText("Stays parked, overriding Base")).not.toBeInTheDocument();
    await t.user.click(screen.getByRole("button", { name: "Reset all exceptions" }));
    expect(screen.queryByRole("region", { name: /Changed by you/ })).not.toBeInTheDocument();
    await t.user.click(t.apply());
    expect(t.onapply.mock.calls[0][0]).toMatchObject({ on: [], off: [] });
  });

  it("offers to save a custom setup before replacing it, and searches the sets", async () => {
    const t = setup({ unsaved: true, active: ["Flatbed"], initial: { sets: [], on: [], off: [] } });
    await t.user.click(screen.getByRole("button", { name: "Save current mods as a set" }));
    expect(t.onsavecurrent).toHaveBeenCalled();
    await t.user.type(screen.getByRole("searchbox", { name: "Search your sets" }), "gau");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  });
});
