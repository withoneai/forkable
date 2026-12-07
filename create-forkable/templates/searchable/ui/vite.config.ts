import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { serverPort, uiPort as uiPortOf } from "../scripts/ports.mjs";

// SEARCHABLE_PORT and SEARCHABLE_UI_PORT move a second Searchable (a test copy) off the default ports (audit A-29)
// (scripts/ports.mjs: the UI moves by the same step as SEARCHABLE_PORT unless SEARCHABLE_UI_PORT is set, E-48)
const target = process.env.VITE_API_TARGET ?? `http://127.0.0.1:${serverPort()}`;
const uiPort = uiPortOf();
// E-08: the dev server listens on this computer only. SEARCHABLE_DEV_HOST=0.0.0.0 opts in to the
// local network (a phone on the same Wi-Fi) for someone who knows they want that.
const host = process.env.SEARCHABLE_DEV_HOST || "127.0.0.1";
// E-08: Vite serves only the UI, the core sources it imports and installed packages, never the
// rest of the repo (docs, server code, research notes, .env).
const allow = [__dirname, path.resolve(__dirname, "../packages/core/src"), path.resolve(__dirname, "../node_modules"), path.resolve(__dirname, "node_modules")];
// E-37: the dev UI cannot be framed either, the same headers as the server
const headers = { "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const proxied = ["/api", "/mcp", "/oauth", "/.well-known", "/authorize", "/token", "/register", "/revoke", "/start.md", "/skill.md", "/llms.txt"];

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src"), "@searchable/core": path.resolve(__dirname, "../packages/core/src") } },
  server: {
    port: uiPort,
    // a taken port is an error, never a silent move to the next one (E-48)
    strictPort: true,
    host,
    allowedHosts: ["localhost", "127.0.0.1"],
    fs: { strict: true, allow },
    headers,
    // In mock mode (--mode mock or VITE_MOCK=1) the browser answers /api itself, so nothing is proxied.
    proxy: process.env.VITE_MOCK === "1" || mode === "mock" ? undefined : Object.fromEntries(proxied.map((p) => [p, { target, ws: p === "/api" }])),
  },
  preview: { port: uiPort, strictPort: true, host, allowedHosts: ["localhost", "127.0.0.1"], headers },
  build: { outDir: "dist", emptyOutDir: true },
}));
