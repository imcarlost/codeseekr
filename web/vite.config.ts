import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Dev-only API target. In production the same Node process serves both. */
const DEV_API = process.env.CODESEEKR_SERVE_PORT ?? "7337";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.join(here, "src"),
      // Type-only bridge to the engine. Nothing here is imported at runtime —
      // the app only ever does `import type ... from "@core/..."`, which is
      // erased at build time, so the React bundle stays free of any Node
      // dependency (better-sqlite3 et al. would not survive bundling).
      "@core": path.join(here, "..", "src"),
    },
  },
  build: {
    // Emitted directly as a sibling of the compiled serve module, which is how
    // src/serve/server.ts resolves it (`new URL("./web/", import.meta.url)`).
    // sync-bin copies this same directory to bin/web for the bundled CLI.
    outDir: path.join(here, "..", "dist", "serve", "web"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": { target: `http://127.0.0.1:${DEV_API}`, changeOrigin: true },
    },
  },
});
