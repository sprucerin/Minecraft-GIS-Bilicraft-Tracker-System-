import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { version } from "./package.json";
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __VISITOR__: mode === "visitor", __MGIS_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: mode === "visitor" ? [
      { find: "./App.tsx", replacement: fileURLToPath(new URL("./src/VisitorApp.tsx", import.meta.url)) },
      { find: /^(?:\.\/(?:TravelFilter|TeleportInfo)|\.\.\/map\/sampleOverlay)$/, replacement: fileURLToPath(new URL("./src/visitorOnly.ts", import.meta.url)) }
    ] : undefined
  },
  build: {
    outDir: mode === "visitor" ? "dist/visitor" : "dist/public",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(ol|rbush|quickselect)\//.test(id)) return "openlayers";
        }
      }
    }
  },
  server: {
    watch: {
      ignored: ["**/data/**"]
    },
    fs: {
      deny: ["**/.env*", "**/data/**", "**/*.sqlite*", "**/.git/**"]
    }
  }
}));
