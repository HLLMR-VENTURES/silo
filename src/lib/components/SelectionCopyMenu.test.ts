// @vitest-environment jsdom
// Right-click on highlighted text offers Copy (#513); anywhere else it shows nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { tick } from "svelte";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  copyText: vi.fn(() => Promise.resolve()),
}));
vi.mock("../ui/toasts.svelte", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/toasts.svelte")>()),
  toast: vi.fn(() => ({ id: 1, dismiss: vi.fn() })),
}));

import { copyText } from "../api";
import { toast } from "../ui/toasts.svelte";
import SelectionCopyMenu from "./SelectionCopyMenu.svelte";

function page() {
  const p = document.createElement("p");
  p.textContent = "Field Mulcher Extended";
  const other = document.createElement("p");
  other.textContent = "Something else";
  document.body.append(p, other);
  return { p, other };
}
function highlight(el: Element) {
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.selectAllChildren(el);
}
const rightClick = (target: Element) =>
  ({ target, clientX: 10, clientY: 10 }) as unknown as MouseEvent;

beforeEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
});

describe("SelectionCopyMenu", () => {
  it("copies the highlighted text", async () => {
    const { p } = page();
    const { component } = render(SelectionCopyMenu);
    highlight(p);
    expect(component.openFor(rightClick(p))).toBe(true);
    await tick();
    await userEvent.setup().click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(copyText).toHaveBeenCalledWith("Field Mulcher Extended");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: "Copied", tone: "success" }));
  });

  it("stays closed with nothing highlighted, or away from the highlighted text", async () => {
    const { p, other } = page();
    const { component } = render(SelectionCopyMenu);
    expect(component.openFor(rightClick(p))).toBe(false);
    highlight(p);
    expect(component.openFor(rightClick(other))).toBe(false);
    await tick();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });

  it("says so when the clipboard can't be used", async () => {
    vi.mocked(copyText).mockRejectedValueOnce(new Error("no clipboard"));
    const { p } = page();
    const { component } = render(SelectionCopyMenu);
    highlight(p);
    component.openFor(rightClick(p));
    await tick();
    await userEvent.setup().click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "warn" }));
  });
});
