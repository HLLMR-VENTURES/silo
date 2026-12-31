<script lang="ts">
  // Right-click on highlighted text: a one-item menu, Copy (#513). App turns the WebView's own
  // menu off outside editable fields, and that menu was the only mouse way to copy.
  //   <SelectionCopyMenu bind:this={copyMenu} />
  //   oncontextmenu: copyMenu.openFor(e)   // false: nothing highlighted there, no menu
  import Menu from "../ui/Menu.svelte";
  import { copyWithToast } from "../copyWithToast";

  let open = $state(false);
  let point = $state<{ x: number; y: number } | null>(null);
  let text = "";

  /**
   * Open the menu when the click is on highlighted text.
   * @param e the contextmenu event
   * @returns whether it opened
   */
  export function openFor(e: MouseEvent): boolean {
    const s = window.getSelection();
    const target = e.target;
    if (!s || s.rangeCount === 0 || !(target instanceof Node)) return false;
    // Kept now: the menu taking focus mustn't change what's copied.
    text = s.toString().trim();
    if (!text || !s.getRangeAt(0).intersectsNode(target)) return false;
    point = { x: e.clientX, y: e.clientY };
    open = true;
    return true;
  }
</script>

<Menu
  bind:open
  {point}
  items={[{ id: "copy", label: "Copy", icon: "copy" }]}
  label="Highlighted text"
  onselect={() => void copyWithToast(text, "Copied", "Silo couldn't copy the text.")}
/>
