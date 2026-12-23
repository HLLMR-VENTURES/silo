// Where a mod came from (#196): pure helpers for saved source pages. Silo never requests these
// pages; the user's browser opens them.
import type { SourceRow, UpdateRow } from "./types";

/** A mod the update check couldn't answer, which the user can check on its page instead. */
export interface CheckYourselfRow {
  techName: string;
  title: string;
  url: string;
  host: string;
  lastChecked: number | null;
  /** The version you have, to compare with the page (#457); null when the mod names none. */
  version: string | null;
}

/**
 * The site name to show for a saved page ("www." dropped).
 * @param url a saved page address
 * @returns the host, or the text itself when it doesn't parse
 */
export function sourceHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

/**
 * Where a mod came from, for the Library's Source filter: "modhub", "github", "site:<host>" for
 * any other saved page, or "none". The saved page decides; a mod with no page but a linked
 * GitHub repo counts as GitHub.
 */
export type ModOrigin = "modhub" | "github" | "none" | `site:${string}`;
/** The Source filter's choices: one origin, or "other" for every site but ModHub and GitHub. */
export type OriginFilter = ModOrigin | "other";

/**
 * Where a mod came from (see ModOrigin).
 * @param url its saved source page, if any
 * @param hasRepo whether it has a linked GitHub repo
 */
export function modOrigin(url: string | null | undefined, hasRepo: boolean): ModOrigin {
  if (!url) return hasRepo ? "github" : "none";
  const host = sourceHost(url).toLowerCase();
  if (host === "farming-simulator.com") return "modhub";
  if (host === "github.com") return "github";
  return `site:${host}`;
}

/** Whether a mod's origin passes the Source filter. */
export function originMatches(origin: ModOrigin, filter: OriginFilter): boolean {
  return filter === "other" ? origin.startsWith("site:") : origin === filter;
}

/** What a Source choice is called: "ModHub", "GitHub", "Other sites", "Not specified" or the site. */
export function originLabel(filter: OriginFilter): string {
  if (filter === "modhub") return "ModHub";
  if (filter === "github") return "GitHub";
  if (filter === "other") return "Other sites";
  if (filter === "none") return "Not specified";
  return filter.slice("site:".length);
}

/**
 * The Source picker's choices with their mod counts: ModHub, GitHub, all other sites together
 * (when there are at least two), each site A to Z, then Not specified. Only those some mod has,
 * plus the one in effect so it can be seen. Empty when no mod has a source.
 * @param origins every listed mod's origin
 * @param current the Source filter in effect
 */
export function originChoices(
  origins: readonly ModOrigin[],
  current: OriginFilter | null = null,
): { value: OriginFilter; label: string }[] {
  const counts = new Map<OriginFilter, number>();
  for (const o of origins) counts.set(o, (counts.get(o) ?? 0) + 1);
  const known = origins.length - (counts.get("none") ?? 0);
  if (known === 0 && !current) return [];
  const sites = [...counts.keys()].filter((o) => o.startsWith("site:"));
  if (current?.startsWith("site:") && !counts.has(current)) sites.push(current);
  sites.sort((a, b) => a.localeCompare(b));
  counts.set("other", origins.filter((o) => o.startsWith("site:")).length);
  const order: OriginFilter[] = ["modhub", "github", "other", ...sites, "none"];
  return order
    .filter((v) => v === current || (v === "other" ? sites.length > 1 : (counts.get(v) ?? 0) > 0))
    .map((v) => ({ value: v, label: `${originLabel(v)} (${counts.get(v) ?? 0})` }));
}

/**
 * A unix-seconds date as the user's local short date, e.g. "Oct 17, 2026".
 * @param secs unix seconds
 */
export function checkedDate(secs: number): string {
  return new Date(secs * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * The "Check these yourself" list: library mods that have a saved source page but got no
 * automatic answer in this check (no catalog match and no GitHub result). Never-checked
 * pages come first, then the longest since checked, then by title.
 * @param mods the library
 * @param sources saved pages by tech name
 * @param autoResults rows from the automatic update check
 */
export function checkYourselfList(
  mods: { techName: string; title?: string | null; version?: string | null }[],
  sources: Record<string, SourceRow>,
  autoResults: UpdateRow[],
): CheckYourselfRow[] {
  const answered = new Set(
    autoResults.filter((r) => typeof r.hasUpdate === "boolean").map((r) => r.techName),
  );
  // One row per mod: with more than one copy, the last one, as the update check reads it
  // (runUpdateCheck), so its version is the one compared and the rows' keys stay unique.
  const byTech = new Map(mods.map((m) => [m.techName, m]));
  const out: CheckYourselfRow[] = [];
  for (const m of byTech.values()) {
    const s = sources[m.techName];
    if (!s || answered.has(m.techName)) continue;
    out.push({
      techName: m.techName,
      title: m.title || m.techName,
      url: s.url,
      host: sourceHost(s.url),
      lastChecked: s.lastChecked ?? null,
      version: m.version?.trim() || null,
    });
  }
  const when = (r: CheckYourselfRow) => r.lastChecked ?? -1;
  return out.sort((a, b) => when(a) - when(b) || a.title.localeCompare(b.title));
}
