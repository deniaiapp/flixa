import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/renderer",
  // Relative asset URLs so the built page loads from file://.
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../../dist/renderer",
    // Fonts stay files: the pages' CSP takes fonts from the app itself, not data: URLs.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    emptyOutDir: true,
    // Two pages: the app's window, and the one a paired device opens (remote access).
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "src/renderer/index.html"),
        remote: resolve(import.meta.dirname, "src/renderer/remote.html"),
      },
    },
  },
  server: {
    port: 5317,
    strictPort: true,
  },
});
