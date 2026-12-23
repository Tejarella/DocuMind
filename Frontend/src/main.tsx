import "@fontsource-variable/figtree";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { ApiError } from "./api";
import { App } from "./App";
import { ToastProvider } from "./overlays";
import { applyPrefs, usePrefs } from "./prefs";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/frame.css";
import "./styles/documents.css";
import "./styles/ask.css";
import "./styles/widgets.css";
import "./styles/pages.css";
import "./styles/more.css";

applyPrefs();
const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) } },
});

function Root() {
  const { reduceMotion } = usePrefs();
  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
      <ToastProvider><BrowserRouter><App /></BrowserRouter></ToastProvider>
    </MotionConfig>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode><QueryClientProvider client={client}><Root /></QueryClientProvider></StrictMode>,
);
