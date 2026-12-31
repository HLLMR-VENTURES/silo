// @vitest-environment jsdom
// LibraryToolbar (#242): the All / Active / Parked segment, the Favorites and Needs attention
// chips, and the Filters popover's checkboxes and tag select. App owns the filters, so each
// control calls onchange with the next filters (Needs update goes through onneedsupdate).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import LibraryToolbar from "./LibraryToolbar.svelte";
import { NO_FILTERS, type LibraryFilters } from "../library/filters";

function setup(filters: LibraryFilters = { ...NO_FILTERS }, extra: Record<string, unknown> = {}) {
  const onchange = vi.fn();
  const onneedsupdate = vi.fn();
  const user = userEvent.setup();
  render(LibraryToolbar, {
    filters,
    onchange,
    onneedsupdate,
    shownCount: 10,
    libView: "list" as const,
    counts: { attention: 3, maps: 2, conflicted: 0 },
    ...extra,
  });
  return { user, onchange, onneedsupdate };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("LibraryToolbar", () => {
  it("offers All / Active / Parked and reports the choice", async () => {
    const { user, onchange } = setup();
    const group = screen.getByRole("radiogroup", { name: "Show" });
    expect([...group.querySelectorAll("[role=radio]")].map((r) => r.textContent?.trim())).toEqual([
      "All",
      "Active",
      "Parked",
    ]);
    await user.click(screen.getByRole("radio", { name: "Parked" }));
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, status: "parked" });
  });

  it("toggles the Favorites and Needs attention chips (aria-pressed)", async () => {
    const { user, onchange } = setup({ ...NO_FILTERS, favorites: true });
    const fav = screen.getByRole("button", { name: "Favorites" });
    expect(fav).toHaveAttribute("aria-pressed", "true");
    await user.click(fav);
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, favorites: false });
    const attention = screen.getByRole("button", { name: "Needs attention (3)" });
    expect(attention).toHaveAttribute("aria-pressed", "false");
    await user.click(attention);
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, favorites: true, attention: true });
  });

  it("opens the Filters popover with the old toggles as checkboxes", async () => {
    const { user, onchange, onneedsupdate } = setup({ ...NO_FILTERS, hidden: true }, { tags: ["harvest"] });
    expect(screen.getByRole("button", { name: "Filters (1)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Filters (1)" }));
    const panel = await screen.findByRole("dialog", { name: "Filters" });
    for (const name of ["Include hidden mods", "Flagged", "In conflict", "Has settings", "Needs update", "Maps (2)", "Script mods"]) {
      expect(screen.getByRole("checkbox", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("checkbox", { name: "Include hidden mods" })).toBeChecked();
    // No conflicts: In conflict can't narrow anything.
    expect(screen.getByRole("checkbox", { name: "In conflict" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Maps (2)" }));
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, hidden: true, maps: true });
    await user.click(screen.getByRole("checkbox", { name: "Needs update" }));
    expect(onneedsupdate).toHaveBeenCalledWith(true);
    await user.selectOptions(panel.querySelector("select")!, "harvest");
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, hidden: true, tag: "harvest" });
  });

  it("offers Source only when some mod has one, and reports the choice", async () => {
    const { user, onchange } = setup(
      { ...NO_FILTERS },
      { sources: [{ value: "modhub", label: "ModHub (2)" }, { value: "none", label: "Not specified (8)" }] },
    );
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const pick = await screen.findByRole("combobox", { name: "Source" });
    expect(screen.queryByRole("combobox", { name: "Tag" })).toBeNull();
    await user.selectOptions(pick, "ModHub (2)");
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, source: "modhub" });
  });

  it("clears the Source filter with Any source, and leaves the picker out with no sources", async () => {
    const { user, onchange } = setup(
      { ...NO_FILTERS, source: "none" },
      { sources: [{ value: "none", label: "Not specified (8)" }] },
    );
    await user.click(screen.getByRole("button", { name: "Filters (1)" }));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Source" }), "Any source");
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, source: null });
    document.body.innerHTML = "";
    const again = setup();
    await again.user.click(screen.getByRole("button", { name: "Filters" }));
    await screen.findByRole("dialog", { name: "Filters" });
    expect(screen.queryByRole("combobox", { name: "Source" })).toBeNull();
  });

  it("keeps a checkbox showing what's in effect when App doesn't switch it on", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const box = await screen.findByRole("checkbox", { name: "Needs update" });
    await user.click(box);
    // onneedsupdate found nothing to update, so the filters stay as they were: unchecked.
    expect(box).not.toBeChecked();
  });
});

describe("LibraryToolbar: Mod sets", () => {
  const sets = [
    { id: 1, name: "Base", count: 2 },
    { id: 2, name: "Trucks", count: 5 },
  ];

  it("has no picker until a set exists", () => {
    setup();
    expect(screen.queryByRole("button", { name: /Mod sets/ })).toBeNull();
  });

  it("ticks several sets and In no set", async () => {
    const { user, onchange } = setup({ ...NO_FILTERS, sets: [1] }, { sets, noSetCount: 7 });
    await user.click(screen.getByRole("button", { name: "Mod sets (1)" }));
    expect(screen.getByRole("checkbox", { name: /Base/ })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /Trucks 5/ }));
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, sets: [1, 2] });
    await user.click(screen.getByRole("checkbox", { name: /In no set 7/ }));
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, sets: [1, "none"] });
    await user.click(screen.getByRole("checkbox", { name: /Base/ }));
    expect(onchange).toHaveBeenLastCalledWith({ ...NO_FILTERS, sets: [] });
  });
});