import { cwd } from "node:process";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import svgr from "vite-plugin-svgr";

const config = defineConfig(({ mode }) => {
  // Keep the workspace-root .env authoritative and use its API origin for both proxies.
  const environment = loadEnv(mode, cwd(), "VITE_");
  // Use a local default so a new checkout can proxy to the local API immediately.
  const apiServerUrl = environment.VITE_API_URL || "http://localhost:3001";

  return {
    resolve: { tsconfigPaths: true },
    server: {
      proxy: {
        // Forward browser API calls during development to the separate API process.
        "/api": {
          target: apiServerUrl,
          changeOrigin: true,
        },
        // Proxy Socket.IO's upgrade request to the same API as board HTTP calls.
        "/socket.io": {
          target: apiServerUrl,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    plugins: [
      devtools(),
      nitro({
        serverDir: "./server",
        routeRules: { "/api/**": { proxy: `${apiServerUrl}/api/**` } },
        rollupConfig: { external: [/^@sentry\//] },
      }),
      tailwindcss(),
      tanstackStart({
        spa: {
          enabled: true,
        },
      }),
      viteReact(),
      svgr(),
    ],
  };
});

export default config;
