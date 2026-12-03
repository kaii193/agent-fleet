import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: true,
    target: "node24",
    outDir: "out/services",
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      input: {
        daemon: resolve(import.meta.dirname, "../daemon/src/main.ts"),
        mcp: resolve(import.meta.dirname, "../mcp/src/main.ts"),
      },
      output: { format: "es", entryFileNames: "[name].mjs", chunkFileNames: "[name]-[hash].mjs" },
    },
  },
});
