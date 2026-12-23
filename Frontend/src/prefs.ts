import { useSyncExternalStore } from "react";

/** Display choices, kept in this browser. */
export type Theme = "light" | "dark" | "system";
export interface Prefs { theme: Theme; reduceMotion: boolean; docView: "grid" | "list" }

const KEY = "documind.prefs", DEFAULTS: Prefs = { theme: "light", reduceMotion: false, docView: "grid" };
const dark = matchMedia("(prefers-color-scheme: dark)");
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

export const usePrefs = () =>
  useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => prefs);
