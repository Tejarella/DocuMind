import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The server's security rules refuse inlined (data:) fonts, so keep every asset a separate file.
  build: { assetsInlineLimit: 0 },
  // `npm run dev` shows changes at once and passes API calls to the running backend. `npm run preview` does too.
  server: { proxy: { "/api": process.env.DOCUMIND_API ?? "http://127.0.0.1:8000" } },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
});
