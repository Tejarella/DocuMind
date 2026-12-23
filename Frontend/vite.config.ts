import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The backend runs on its own, on port 8000. Calls to /api are passed on to it, so the browser only ever sees one address.
const proxy = { "/api": process.env.DOCUMIND_API ?? "http://127.0.0.1:8000" };

export default defineConfig({
  plugins: [react()],
  // The rule below refuses fonts and pictures written into the code, so every one stays a separate file.
  build: { assetsInlineLimit: 0 },
  server: { host: "127.0.0.1", port: 4173, strictPort: true, proxy },            // npm run dev: shows changes at once
  preview: {                                                                     // npm run preview: the finished page
    host: "127.0.0.1", port: 4173, strictPort: true, proxy,
    headers: {
      // The page may only load its own files, and no other site may show it in a frame.
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    },
  },
});
