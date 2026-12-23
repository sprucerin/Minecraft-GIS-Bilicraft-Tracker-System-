import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist/public",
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
});
