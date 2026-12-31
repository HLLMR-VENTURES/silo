// Copy a short value and say so. For long details that are worth saving to a file when the
// clipboard fails, use copyOrSave (clipboard.ts).
import { copyText } from "./api";
import { toast } from "./ui/toasts.svelte";

/**
 * @param text what to copy
 * @param done the toast when it's copied, e.g. "Mod ID copied"
 * @param failed the toast when the clipboard can't be used
 */
export async function copyWithToast(text: string, done: string, failed: string): Promise<void> {
  try {
    await copyText(text);
    toast({ message: done, tone: "success" });
  } catch {
    toast({ message: failed, tone: "warn" });
  }
}
