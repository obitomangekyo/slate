import { cwd } from "node:process";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import svgr from "vite-plugin-svgr";

export default defineConfig(({ mode }) => {
  const { VITE_API_URL } = loadEnv(mode, cwd(), "VITE_");
  if (!VITE_API_URL) {
    throw new Error("VITE_API_URL is required to proxy API and Socket.IO requests.");
  }
  const apiOrigin = new URL(VITE_API_URL).origin;

  return {
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: "react-vendor",
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 20,
              },
              {
                name: "collaboration-vendor",
                test: /node_modules[\\/](?:yjs|y-protocols|lib0)[\\/]/,
                priority: 18,
              },
              {
                name: "editor-vendor",
                test: /node_modules[\\/](?:@tiptap|prosemirror)[\\/]/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    optimizeDeps: {
      include: ["html-react-parser"],
    },
    resolve: { tsconfigPaths: true },
    server: {
      proxy: {
        "/api": { target: apiOrigin, changeOrigin: true },
        "/socket.io": { target: apiOrigin, changeOrigin: true, ws: true },
      },
    },
    plugins: [
      devtools(),
      tailwindcss(),
      tanstackStart({
        spa: {
          enabled: true,
          prerender: {
            enabled: true,
            outputPath: "/index.html",
          },
        },
      }),
      viteReact(),
      svgr(),
      babel({
        presets: [reactCompilerPreset()],
      }),
    ],
  };
});
