// Small, pure formatting helpers shared across components.

/** Human-readable byte size (e.g. "1.2 GB", "512 MB"). */
export function fmtSize(b: number): string {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + " GB";
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(0) + " MB";
  if (b >= 1024) return (b / 1024).toFixed(0) + " KB";
  return b + " B";
}

/**
 * A version as Silo shows it: catalogs and GitHub tags may carry "v", "V", "V." or "Ver" in front
 * ("V.1.6.4.0", "Ver 2.1"); scan entries don't. Silo shows the bare number everywhere and never
 * adds a "v". Updates compares versions in this form too (normVersion), so shown and compared agree.
 *   displayVersion("V.1.6.4.0") -> "1.6.4.0"
 * @param v the version as stored or received ("" when there is none)
 */
export function displayVersion(v: string | null | undefined): string {
  return (v ?? "").trim().replace(/^(v|ver|version)\.?\s*(?=\d)/i, "");
}

/**
 * A mod's size for display, or null when there's nothing to show: Silo doesn't measure folder
 * (unpacked) mods, whose scan size is 0, and "0 B" would be wrong.
 * @param m the mod's kind and scanned size in bytes
 */
export function modSizeLabel(m: { kind: string; size: number }): string | null {
  if (m.kind !== "zip" && m.size <= 0) return null;
  return fmtSize(m.size);
}

/**
 * Whether the game skips a mod for its name (#484). FS25's log gives the rule: "Characters
 * allowed: (_, A-Z, a-z, 0-9). The first character must not be a digit". So a second download
 * Windows saved as `FS25_Foo (1).zip` is skipped, as is `07_Foo.zip`.
 * @param techName the mod's file name without `.zip`
 */
export function gameSkipsName(techName: string): boolean {
  return !/^[A-Za-z_][A-Za-z0-9_]*$/.test(techName);
}

/**
 * A mod file's date for display, "Nov 29, 2026, 4:47 PM" in the user's locale: the zip's or
 * folder's own modified time, what Windows Explorer shows as Date modified (#482). Null when the
 * scan couldn't read it (0).
 * @param ms the scan's mtimeMs (epoch ms)
 * @param locale for tests; the user's locale by default
 * @param timeZone for tests; the user's time zone by default
 */
export function fileDateLabel(ms: number, locale?: string, timeZone?: string): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(ms));
}

/**
 * A path as the OS spells it, for display: a Windows path (drive letter or `\\server\share`) gets
 * backslashes throughout, since Steam and Silo can build one with mixed slashes
 * ("E:/SteamLibrary\steamapps/common\..."). Any other path is shown as it is (#385).
 *   displayPath("E:/SteamLibrary\\steamapps/common") -> "E:\\SteamLibrary\\steamapps\\common"
 * @param p the path as stored or received
 */
export function displayPath(p: string): string {
  const windows = /^[A-Za-z]:([\\/]|$)/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
  return windows ? p.replace(/\//g, "\\") : p;
}
