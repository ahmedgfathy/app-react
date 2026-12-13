import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The API runs on port 3001. During development Vite forwards API calls to it.
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3001",
      "/media": "http://127.0.0.1:3001",
    },
  },
  build: {
    outDir: "dist",
  },
});
