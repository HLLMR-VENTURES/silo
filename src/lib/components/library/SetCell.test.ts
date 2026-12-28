// @vitest-environment jsdom
// The Library's Mod sets column: what a row says it's in, and that a click asks to edit that rather
// than opening the mod's details.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/svelte";
import SetCell from "./SetCell.svelte";

describe("SetCell", () => {
  const show = (names: string[]) => {
    const onopen = vi.fn();
    render(SetCell, { names, title: "Peterbilt", onopen });
    return onopen;
  };

  it("offers to add a mod that's in no set", async () => {
    const onopen = show([]);
    await fireEvent.click(screen.getByRole("button", { name: "Add to set: Peterbilt" }));
    expect(onopen).toHaveBeenCalled();
    expect(screen.getByRole("button").textContent?.trim()).toBe("Add to set");
  });

  it("names two sets and counts the rest, all of them in its label", () => {
    show(["Gauge", "Trucks", "Winter", "MP"]);
    expect(screen.getByRole("button").textContent?.trim()).toBe("Gauge, Trucks +2");
    expect(screen.getByRole("button", { name: "Mod sets for Peterbilt: Gauge, Trucks, Winter, MP" })).toBeTruthy();
  });
});