import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// The frontend imports the off-chain library straight from its sources
// (../off-chain/src), so the browser builds exactly the transactions the CLI
// and the devnet tests build. MeshJS needs Buffer/process/stream in the browser.

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [
    react(),
    wasm(),
    nodePolyfills({
      include: ["buffer", "process", "stream", "util", "crypto", "events"],
      globals: { Buffer: true, process: true, global: true },
    }),
  ],
  resolve: {
    alias: [
      { find: "@unlockd", replacement: resolve(__dirname, "../off-chain/src") },
    ],
    // ../off-chain/src imports MeshJS too: resolve every copy from this folder,
    // so the browser bundle has one MeshJS and the polyfill shims resolve.
    dedupe: ["@meshsdk/core", "@meshsdk/core-cst", "@contracts-library/meshjs"],
  },
  server: {
    port: 5173,
    fs: { allow: [resolve(__dirname, "..")] },
    // Koios' public tier answers browsers without an Access-Control-Allow-Origin
    // header, so `just frontend` reaches it through this same-origin proxy.
    proxy: {
      "/koios": {
        target: "https://preprod.koios.rest",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/koios/, "/api/v1"),
        configure: (proxy) => {
          proxy.on("proxyReq", (req) => {
            // Koios rejects an empty bearer token; keep a real one if set.
            const auth = req.getHeader("authorization");
            if (typeof auth === "string" && /Bearer (undefined)?$/.test(auth)) req.removeHeader("authorization");
          });
        },
      },
    },
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 8000,
  },
});
