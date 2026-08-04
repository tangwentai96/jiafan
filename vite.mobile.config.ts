import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "mobile-web",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist-mobile",
    emptyOutDir: true,
    sourcemap: false,
  },
});

