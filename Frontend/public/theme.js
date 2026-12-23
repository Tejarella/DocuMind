// Runs before anything is drawn, so a dark page never flashes white. The app itself keeps the choice (src/prefs.ts).
try {
  const { theme } = JSON.parse(localStorage.getItem("documind.prefs") ?? "{}");
  if (theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)) document.documentElement.dataset.theme = "dark";
} catch { /* the light theme stays */ }
