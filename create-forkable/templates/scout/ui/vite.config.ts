import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5690, strictPort: true, proxy: { "/api": { target: "http://127.0.0.1:52390", changeOrigin: false } } },
});
