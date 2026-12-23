import { useSyncExternalStore } from "react";

/** Display choices, kept in this browser. */
export type Theme = "light" | "dark" | "system";
export interface Prefs { theme: Theme; reduceMotion: boolean; docView: "grid" | "list"; showChats: boolean }

const KEY = "documind.prefs", DEFAULTS: Prefs = { theme: "light", reduceMotion: false, docView: "grid", showChats: true };
const dark = matchMedia("(prefers-color-scheme: dark)"), calm = matchMedia("(prefers-reduced-motion: reduce)");
const listeners = new Set<() => void>();
let prefs: Prefs = load();

function load(): Prefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return DEFAULTS; }
}
export function applyPrefs() {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme === "system" ? (dark.matches ? "dark" : "light") : prefs.theme;
  root.toggleAttribute("data-still", prefs.reduceMotion);
}
export function setPrefs(change: Partial<Prefs>) {
  prefs = { ...prefs, ...change };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private window: lasts until the tab closes */ }
  applyPrefs();
  listeners.forEach((f) => f());
}
dark.addEventListener("change", applyPrefs);

const listen = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const usePrefs = () => useSyncExternalStore(listen, () => prefs);

/** True when things shouldn't move: chosen in the settings here, or on the computer. */
export const isStill = () => prefs.reduceMotion || calm.matches;

/** Follows a screen size, such as "(min-width: 1180px)". */
export function useMedia(query: string) {
  return useSyncExternalStore((f) => {
    const m = matchMedia(query);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, () => matchMedia(query).matches);
}
